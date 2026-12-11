import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import {
  change,
  fileUrl,
  makeUrgent,
  pinMessage,
  react,
  send,
  type Draft,
  type Message,
  type Reaction,
  type Room,
} from '@/api/conversations'
import { toast } from '@/composables/toast'
import { chatImageType } from '@/utils/chatImage'
import { useSessionStore } from './session'
import { roomReadTarget, useConversations, type RoomReadTarget } from './conversations'

export interface OutgoingAttachment {
  fileName: string
  mediaType: string
}

export interface PendingReaction {
  memberId: string
  emoji: string
}

export interface ReactionOverride {
  roomId: string
  seq: number
  memberId: string
  emoji: string
  active: boolean
  inFlight: boolean
  desiredActive: boolean
  settledAt?: number
}

export interface Outgoing {
  roomId: string
  joinedSeq: number
  draft: Draft
  files?: File[]
  attachments?: OutgoingAttachment[]
  fileName?: string
  mediaType?: string
  queuedAt?: number
  status: 'queued' | 'sending' | 'confirmed' | 'failed'
  progress?: number
  seq?: number
  error?: string
  pendingReactions?: PendingReaction[]
  pendingRecall?: boolean
  recallInFlight?: boolean
  pendingPin?: boolean
  pendingUrgent?: string[]
  readAfterSend?: RoomReadTarget
}

export const useConversationOutbox = defineStore('conversation-outbox', () => {
  const session = useSessionStore()
  const inbox = useConversations()
  const entries = ref<Outgoing[]>([])
  const running = new Set<string>()
  const stagedReads = new Map<string, ReturnType<typeof inbox.stageRoomRead>>()
  let generation = 0
  const storageKey = (account: string) => 'wao.im.pending.' + account
  function saveText() {
    const account = session.account?.accountId
    if (!account) return
    try {
      const outstanding = entries.value.filter(
        (e) => !e.attachments?.length && !e.fileName && e.status !== 'confirmed',
      )
      if (outstanding.length)
        sessionStorage.setItem(storageKey(account), JSON.stringify(outstanding))
      else sessionStorage.removeItem(storageKey(account))
    } catch {
      /* 当前标签页仍保留完整的待发送气泡。 */
    }
  }
  let syncClock = 0
  const reactionOverrides = ref<ReactionOverride[]>([])
  const reactionRunning = new Set<string>()

  function nextSyncMark() {
    return ++syncClock
  }

  const overrideKey = (roomId: string, seq: number, memberId: string, emoji: string) =>
    `${roomId}\0${seq}\0${memberId}\0${emoji}`

  function findOverride(roomId: string, seq: number, memberId: string, emoji: string) {
    return reactionOverrides.value.find(
      (o) => o.roomId === roomId && o.seq === seq && o.memberId === memberId && o.emoji === emoji,
    )
  }

  async function flushReactionOverride(
    roomId: string,
    seq: number,
    memberId: string,
    emoji: string,
    onError?: (message: string) => void,
  ) {
    const key = overrideKey(roomId, seq, memberId, emoji)
    if (reactionRunning.has(key)) return
    reactionRunning.add(key)
    const account = generation
    try {
      while (account === generation) {
        const current = findOverride(roomId, seq, memberId, emoji)
        if (!current) break
        const target = current.desiredActive
        current.inFlight = true
        current.settledAt = undefined
        try {
          await react(roomId, seq, emoji, target)
          if (account !== generation) return
          const after = findOverride(roomId, seq, memberId, emoji)
          if (!after) break
          if (after.desiredActive !== target) continue
          after.inFlight = false
          after.active = target
          after.settledAt = nextSyncMark()
          break
        } catch (e) {
          if (account !== generation) return
          const after = findOverride(roomId, seq, memberId, emoji)
          if (!after) break
          if (after.desiredActive !== target) continue
          after.inFlight = false
          after.active = !target
          after.desiredActive = !target
          after.settledAt = nextSyncMark()
          onError?.(e instanceof Error ? e.message : '操作失败')
          break
        }
      }
    } finally {
      if (account === generation) {
        reactionRunning.delete(key)
      }
    }
  }

  function toggleReaction(
    roomId: string,
    seq: number,
    memberId: string,
    emoji: string,
    nextActive: boolean,
    onError?: (message: string) => void,
  ) {
    const existing = findOverride(roomId, seq, memberId, emoji)
    if (existing) {
      existing.active = nextActive
      existing.desiredActive = nextActive
      existing.settledAt = undefined
    } else {
      reactionOverrides.value.push({
        roomId,
        seq,
        memberId,
        emoji,
        active: nextActive,
        inFlight: false,
        desiredActive: nextActive,
      })
    }
    return flushReactionOverride(roomId, seq, memberId, emoji, onError)
  }

  function applyReactions(roomId: string, base: Reaction[]): Reaction[] {
    const scoped = reactionOverrides.value.filter((o) => o.roomId === roomId)
    if (!scoped.length) return base
    const covered = new Set(scoped.map((o) => overrideKey(o.roomId, o.seq, o.memberId, o.emoji)))
    const next = base.filter((r) => !covered.has(overrideKey(roomId, r.seq, r.memberId, r.emoji)))
    for (const o of scoped) {
      if (o.active) {
        next.push({ seq: o.seq, memberId: o.memberId, emoji: o.emoji })
      }
    }
    return next
  }

  function reconcileReactions(
    roomId: string,
    snapshotMark: number,
    serverReactions: Reaction[],
    coveredRange?: { minSeq?: number; maxSeq?: number; isLatest?: boolean },
  ): Reaction[] {
    const minSeq = coveredRange?.minSeq ?? 0
    const maxSeq = coveredRange?.isLatest ? Number.POSITIVE_INFINITY : coveredRange?.maxSeq
    reactionOverrides.value = reactionOverrides.value.filter((o) => {
      if (o.roomId !== roomId) return true
      if (o.inFlight || o.settledAt === undefined || snapshotMark < o.settledAt) return true
      if (o.seq < minSeq || (maxSeq !== undefined && o.seq > maxSeq)) return true
      return false
    })
    return applyReactions(roomId, serverReactions)
  }

  watch(
    [() => session.account?.accountId, () => session.userId, () => session.recoveryRequired],
    ([account, member, recovery]) => {
      generation++
      entries.value = []
      running.clear()
      for (const staged of stagedReads.values()) staged.cancel()
      stagedReads.clear()
      reactionOverrides.value = []
      reactionRunning.clear()
      if (!account || !member || recovery) return
      try {
        const saved: Outgoing[] = JSON.parse(sessionStorage.getItem(storageKey(account)) || '[]')
        entries.value = saved
          .filter(
            (e) => e?.roomId && typeof e.draft?.body === 'string' && e.draft.nonce && !e.fileName,
          )
          .map((e) => ({ ...e, status: 'failed', error: '上次发送未确认，可用原编号重试' }))
      } catch {
        /* 忽略损坏的本地记录。 */
      }
    },
    { flush: 'sync', immediate: true },
  )
  watch(
    () => inbox.state.rooms,
    (rooms) => {
      if (!inbox.ready) return
      const count = entries.value.length
      entries.value = entries.value.filter((e) =>
        rooms.some((r) => r.id === e.roomId && r.joinedSeq === e.joinedSeq),
      )
      if (entries.value.length !== count) saveText()
    },
  )
  async function runQueuedActions(
    account: number,
    roomId: string,
    entry: Outgoing,
    seq: number,
    shouldRecall: boolean,
    pendingPin: boolean | undefined,
    pendingUrgent: string[] | undefined,
  ) {
    if (shouldRecall) {
      entry.recallInFlight = true
      const snapshot: Message = {
        seq,
        senderId: session.userId,
        author: session.account?.member.name || '我',
        body: entry.draft.body,
        richBody: entry.draft.richBody ?? null,
        urgent: false,
        recalled: false,
        revision: 0,
        replySeq: entry.draft.reply ?? null,
        quote: null,
        quoteAuthor: null,
        quoteFileName: null,
        quoteMediaType: null,
        fileName: entry.fileName ?? null,
        mediaType: entry.mediaType ?? null,
        createdAt: new Date(entry.queuedAt ?? Date.now()).toISOString(),
        nonce: entry.draft.nonce,
      }
      try {
        await change(roomId, snapshot, '', true)
        if (account !== generation) return
        const room = inbox.state.rooms.find((r) => r.id === roomId && r.joinedSeq === entry.joinedSeq)
        if (room) inbox.confirmRecall(room, snapshot)
      } catch (e) {
        if (account !== generation) return
        entry.pendingRecall = false
        toast(e instanceof Error ? e.message : '撤回失败')
      } finally {
        if (account === generation) {
          entry.recallInFlight = false
          void inbox.refresh()
        }
      }
      return
    }
    let changed = false
    if (pendingPin !== undefined) {
      try {
        await pinMessage(roomId, seq, pendingPin)
        changed = true
      } catch (e) {
        if (account === generation) toast(e instanceof Error ? e.message : '置顶操作失败')
      }
    }
    if (pendingUrgent?.length) {
      try {
        await makeUrgent(roomId, seq, pendingUrgent)
        changed = true
      } catch (e) {
        if (account === generation) toast(e instanceof Error ? e.message : '加急通知失败')
      }
    }
    if (changed && account === generation) {
      void inbox.refresh()
    }
  }

  function startStagedRead(entry: Outgoing) {
    if (entry.readAfterSend) {
      stagedReads.set(entry.draft.nonce, inbox.stageRoomRead(entry.readAfterSend))
    }
  }

  function takeStagedRead(nonce: string) {
    const staged = stagedReads.get(nonce)
    stagedReads.delete(nonce)
    return staged
  }

  async function drain(roomId: string) {
    if (running.has(roomId)) return
    const account = generation
    running.add(roomId)
    try {
      while (account === generation) {
        const entry = entries.value.find((e) => e.roomId === roomId && e.status === 'queued')
        if (!entry) break
        if (entry.pendingRecall) {
          takeStagedRead(entry.draft.nonce)?.cancel()
          entries.value = entries.value.filter((e) => e.draft.nonce !== entry.draft.nonce)
          saveText()
          continue
        }
        entry.status = 'sending'
        try {
          const seq = entry.files?.length
            ? await send(roomId, entry.draft, entry.files, (event) => {
                if (account === generation && entry.status === 'sending' && event.total) {
                  entry.progress = Math.max(entry.progress ?? 0, Math.min(100, Math.floor(100 * event.loaded / event.total)))
                }
              })
            : await send(roomId, entry.draft, entry.files)
          if (account !== generation) return
          entry.seq = seq
          entry.status = 'confirmed'
          const staged = takeStagedRead(entry.draft.nonce)
          const target = entry.readAfterSend
          if (staged && target) {
            void staged.commit().catch(() => {
              if (account === generation) inbox.reportRoomReadFailure(target)
            })
          }
          entry.files?.forEach((file, idx) => {
            if (chatImageType(file.name, file.type)) {
              inbox.seedChatImage(fileUrl(roomId, seq, idx), file)
            }
          })
          const queuedReactions = entry.pendingReactions?.slice() ?? []
          for (const r of queuedReactions) {
            void toggleReaction(roomId, seq, r.memberId, r.emoji, true, (msg) => toast(msg))
          }
          if (queuedReactions.length) {
            entry.pendingReactions = undefined
          }
          const shouldRecall = !!entry.pendingRecall
          const pendingPin = entry.pendingPin
          const pendingUrgent = entry.pendingUrgent?.slice()
          entry.pendingPin = undefined
          entry.pendingUrgent = undefined
          saveText()
          if (shouldRecall || pendingPin !== undefined || pendingUrgent?.length) {
            void runQueuedActions(account, roomId, entry, seq, shouldRecall, pendingPin, pendingUrgent)
          }
        } catch (e) {
          if (account !== generation) return
          takeStagedRead(entry.draft.nonce)?.cancel()
          entry.status = 'failed'
          entry.error = e instanceof Error ? e.message : '连接失败'
          saveText()
          if (entry.readAfterSend && entries.value.includes(entry)) {
            toast('快捷回复发送失败：' + entry.error, 'ri-error-warning-line', {
              action: {
                label: '重试发送',
                run: () => { if (account === generation && entries.value.includes(entry)) retry(entry) },
              },
            })
          }
        }
      }
    } finally {
      if (account === generation) {
        running.delete(roomId)
        void inbox.refresh()
      }
    }
  }
  function enqueue(room: Room, draft: Draft, files?: File | File[], readAfterSend?: RoomReadTarget) {
    const list = Array.isArray(files) ? files : files ? [files] : []
    entries.value.push({
      queuedAt: Date.now(),
      roomId: room.id,
      joinedSeq: room.joinedSeq,
      draft,
      files: list.length ? list : undefined,
      attachments: list.length
        ? list.map((f) => ({ fileName: f.name, mediaType: f.type }))
        : undefined,
      fileName: list[0]?.name,
      mediaType: list[0]?.type,
      status: 'queued',
      readAfterSend,
    })
    if (readAfterSend) startStagedRead(entries.value[entries.value.length - 1]!)
    saveText()
    void drain(room.id)
  }
  function enqueueQuickReply(room: Room, body: string) {
    enqueue(room, { nonce: crypto.randomUUID(), body }, undefined, roomReadTarget(room))
  }
  function retry(entry: Outgoing) {
    if (entry.status !== 'failed') return
    entry.progress = undefined
    entry.error = undefined
    entry.status = 'queued'
    startStagedRead(entry)
    saveText()
    void drain(entry.roomId)
  }
  function togglePendingReaction(nonce: string, memberId: string, emoji: string) {
    const entry = entries.value.find((e) => e.draft.nonce === nonce)
    if (!entry || entry.status === 'failed') return
    if (entry.seq) {
      const existing = findOverride(entry.roomId, entry.seq, memberId, emoji)
      void toggleReaction(
        entry.roomId,
        entry.seq,
        memberId,
        emoji,
        !(existing?.active ?? false),
        (msg) => toast(msg),
      )
      return
    }
    const list = entry.pendingReactions ?? []
    const exists = list.some((r) => r.memberId === memberId && r.emoji === emoji)
    entry.pendingReactions = exists
      ? list.filter((r) => !(r.memberId === memberId && r.emoji === emoji))
      : [...list, { memberId, emoji }]
  }
  function queuePendingRecall(nonce: string): 'cancelled' | 'queued' | 'missing' {
    const entry = entries.value.find((e) => e.draft.nonce === nonce)
    if (!entry || entry.status === 'failed') return 'missing'
    if (entry.status === 'queued') {
      takeStagedRead(nonce)?.cancel()
      entries.value = entries.value.filter((e) => e.draft.nonce !== nonce)
      saveText()
      return 'cancelled'
    }
    entry.pendingRecall = true
    return 'queued'
  }
  function clearPendingRecall(nonce: string) {
    const entry = entries.value.find((e) => e.draft.nonce === nonce)
    if (entry) entry.pendingRecall = false
  }
  function queuePendingPin(nonce: string, pinned: boolean) {
    const entry = entries.value.find((e) => e.draft.nonce === nonce)
    if (!entry || entry.status === 'failed') return
    entry.pendingPin = pinned
  }
  function queuePendingUrgent(nonce: string, recipients: string[]) {
    const entry = entries.value.find((e) => e.draft.nonce === nonce)
    if (!entry || entry.status === 'failed') return
    entry.pendingUrgent = recipients.slice()
  }
  function reconcile(roomId: string, messages: Message[]) {
    if (!entries.value.some((e) => e.roomId === roomId)) return
    const count = entries.value.length
    const delivered = new Set(messages.map((m) => m.nonce).filter(Boolean))
    const sequences = new Set(messages.map((m) => m.seq))
    entries.value = entries.value.filter(
      (e) =>
        e.roomId !== roomId ||
        !!e.recallInFlight ||
        (!delivered.has(e.draft.nonce) &&
          !(e.seq && (sequences.has(e.seq) || e.seq < (messages[0]?.seq ?? 0)))),
    )
    if (entries.value.length < count) saveText()
  }
  function discard(entry: Outgoing) {
    if (entry.status !== 'failed') return
    entries.value = entries.value.filter((e) => e.draft.nonce !== entry.draft.nonce)
    saveText()
  }
  return {
    entries,
    enqueue,
    enqueueQuickReply,
    retry,
    reconcile,
    discard,
    nextSyncMark,
    toggleReaction,
    applyReactions,
    reconcileReactions,
    togglePendingReaction,
    queuePendingRecall,
    clearPendingRecall,
    queuePendingPin,
    queuePendingUrgent,
  }
})
