import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { fileUrl, send, type Draft, type Message, type Room } from '@/api/conversations'
import { chatImageType } from '@/utils/chatImage'
import { useSessionStore } from './session'
import { useConversations } from './conversations'

export interface OutgoingAttachment {
  fileName: string
  mediaType: string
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
}

export const useConversationOutbox = defineStore('conversation-outbox', () => {
  const session = useSessionStore()
  const inbox = useConversations()
  const entries = ref<Outgoing[]>([])
  const running = new Set<string>()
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
  watch(
    () => session.account?.accountId,
    (account) => {
      generation++
      entries.value = []
      running.clear()
      if (!account) return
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
  async function drain(roomId: string) {
    if (running.has(roomId)) return
    const account = generation
    running.add(roomId)
    try {
      while (account === generation) {
        const entry = entries.value.find((e) => e.roomId === roomId && e.status === 'queued')
        if (!entry) break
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
          entry.files?.forEach((file, idx) => {
            if (chatImageType(file.name, file.type)) {
              inbox.seedChatImage(fileUrl(roomId, seq, idx), file)
            }
          })
          saveText()
        } catch (e) {
          if (account !== generation) return
          entry.status = 'failed'
          entry.error = e instanceof Error ? e.message : '连接失败'
        }
      }
    } finally {
      if (account === generation) {
        running.delete(roomId)
        void inbox.refresh()
      }
    }
  }
  function enqueue(room: Room, draft: Draft, files?: File | File[]) {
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
    })
    saveText()
    void drain(room.id)
  }
  function retry(entry: Outgoing) {
    if (entry.status !== 'failed') return
    entry.progress = undefined
    entry.error = undefined
    entry.status = 'queued'
    void drain(entry.roomId)
  }
  function reconcile(roomId: string, messages: Message[]) {
    if (!entries.value.some((e) => e.roomId === roomId)) return
    const count = entries.value.length
    const delivered = new Set(messages.map((m) => m.nonce).filter(Boolean))
    const sequences = new Set(messages.map((m) => m.seq))
    entries.value = entries.value.filter(
      (e) =>
        e.roomId !== roomId ||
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
  return { entries, enqueue, retry, reconcile, discard }
})
