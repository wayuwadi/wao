import { defineStore } from 'pinia'
import { computed, ref, shallowReactive, shallowRef, watch } from 'vue'
import type { Activity, MemberPresence, PresenceChangedEvent } from '@/api/presence'
import { PRESENCE_WAKE_EVENT } from './presence'
import { normalizeMemberPresence } from '@/utils/presenceClient'
import { useSessionStore } from './session'
import { toast } from '@/composables/toast'
import {
  acknowledgeUrgent,
  avatarUrl,
  clearConversationEtags,
  clearInboxEtag,
  clearRoomMessageEtags,
  deleteMessages as apiDeleteMessages,
  fetchConversions,
  fileUrl,
  hasMessageEtag,
  inbox,
  markThreadRead as apiMarkThreadRead,
  NOT_MODIFIED,
  organizeRoom,
  organizeThread as apiOrganizeThread,
  read,
  recordConversionsBatch,
  messages as fetchMessages,
  profileAvatar,
  updateThreadMeta as apiUpdateThreadMeta,
  withConversationEtag,
  type DeleteMessagesResult,
  type Inbox,
  type Message,
  type MessageConversion,
  type NotModified,
  type Page,
  type Room,
  type ThreadInboxItem,
  type ThreadMessageEvent,
  type ThreadOrganizationPatch,
  type ThreadOrganizedEvent,
  type ThreadReadEvent,
  type ThreadSummary,
  type ThreadSummaryEvent,
  type TypingEvent,
  type TypingMember,
} from '@/api/conversations'
import { connectConversationEvents } from '@/api/conversationEvents'
import { TYPING_LOCAL_EXPIRY_MS } from '@/utils/chatTyping'
import { dispatchDirectMediaEvent } from '@/api/directMedia'
import { recordOrcaConversion, type OrcaConversionStatus } from '@/utils/chatOrcaHandoff'
import { chatImageType, detectImageMime, parseChatFileUrl } from '@/utils/chatImage'
import {
  clearConversationCache,
  deleteChatImageCache,
  deletePageCache,
  deleteRoomChatImages,
  deleteRoomSeqChatImages,
  isConversationCacheAvailable,
  loadChatImageCache,
  loadConversationCache,
  loadRoomChatImagesCache,
  pruneRoomPages,
  saveAvatarCache,
  saveChatImageCache,
  saveInboxCache,
  savePageCache,
  touchChatImageCache,
} from '@/utils/conversationCache'
import {
  clearOptimisticConversions,
  hasMigratedOptimisticBridge,
  loadOptimisticConversions,
  markMigratedOptimisticBridge,
  mergeConversionsWithOptimistic,
  optimisticConversionsStorageKey,
  parseOptimisticConversionRecords,
  recordIdentity,
  reconcileOptimisticRecords,
  removeOptimisticRecords,
  saveOptimisticConversions,
  upsertOptimisticRecords,
  type OptimisticConversionKind,
  type OptimisticConversionRecord,
} from '@/utils/chatOptimisticConversions'

const CONVERSION_BATCH_LIMIT = 60
const CONVERSION_SIGNAL_PREFIX = 'wao.im.convSignal.v1.'
const conversionSignalKey = (scope: string) => CONVERSION_SIGNAL_PREFIX + scope

const MAX_RECENT_PAGES = 20
const MAX_VIEWPORT_STATES = 20
const MAX_RECENT_RECALLS = 50
const MAX_AVATAR_BYTES = 512 * 1024
const MAX_CHAT_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_MEMORY_IMAGE_URLS = 24
const PREFETCH_CANDIDATES = 5
const PREFETCH_BATCH_LIMIT = 3
const PREFETCH_CONCURRENCY = 2
const AVATAR_CONCURRENCY = 4
const IMAGE_WARM_CONCURRENCY = 3
const ACTIVE_ROOM_WARM_LIMIT = 20
const PREFETCH_ROOM_WARM_LIMIT = 8
const IMAGE_RECENT_USE_GRACE_MS = 5_000

export function initialRoom(rooms: Room[], saved: string | null) {
  return rooms.find((r) => r.id === saved) ?? rooms.find((r) => r.direct) ?? rooms[0]
}

export function latestUnreadRoom(rooms: Room[]) {
  let latest: Room | undefined
  for (const room of rooms) {
    if (room.muted || (room.unread <= 0 && !room.manualUnread)) continue
    if (!latest || (room.unread > 0 && latest.unread <= 0) ||
      ((room.unread > 0) === (latest.unread > 0) && room.updatedAt > latest.updatedAt)) {
      latest = room
    }
  }
  return latest
}

function unreadRoomTarget(room?: Room): { room: string; message?: number } | undefined {
  if (!room) return
  return room.unread > 0 && room.latestUnreadSeq
    ? { room: room.id, message: room.latestUnreadSeq }
    : { room: room.id }
}

export function communicationQuickTarget(action: string, rooms: Room[]) {
  if (action !== 'tray-click' && action !== 'communication' && !action.startsWith('communication/')) return
  const room = action.split('/')[1]
  const target = room ? { room } : unreadRoomTarget(latestUnreadRoom(rooms))
  if (action === 'tray-click' && !target) return
  const query: { room?: string; message?: number } = target ?? {}
  return { path: '/communication', query }
}

export interface RoomReadTarget {
  id: string
  joinedSeq: number
  through: number
  manual: boolean
}

export function roomReadTarget(room: Room, through = room.lastSeq): RoomReadTarget {
  return {
    id: room.id,
    joinedSeq: room.joinedSeq,
    through,
    manual: !!room.manualUnread,
  }
}

function applyRoomRead(room: Room, target: RoomReadTarget): Room {
  if (room.id !== target.id || room.joinedSeq !== target.joinedSeq) return room
  const readSeq = Math.max(room.readSeq, target.through)
  const covered = (room.latestUnreadSeq ?? room.lastSeq) <= readSeq
  return {
    ...room,
    readSeq,
    manualUnread: target.manual ? false : room.manualUnread,
    unread: covered ? 0 : room.unread,
    firstUnreadSeq: covered ? null : room.firstUnreadSeq,
    latestUnreadSeq: covered ? null : room.latestUnreadSeq,
  }
}

interface RecentPageEntry {
  joinedSeq: number
  lastSeq: number
  page: Page
  fetchedAt: number
}

export interface RoomViewportSnapshot {
  page: Page
  hasOlder: boolean
  pageEnd?: number
}

export type RoomViewportState =
  | {
      joinedSeq: number
      mode: 'bottom'
      updatedAt: number
    }
  | {
      joinedSeq: number
      mode: 'anchor'
      seq: number
      offsetTop: number
      scrollTop: number
      pageEnd?: number
      snapshot?: RoomViewportSnapshot
      updatedAt: number
    }

export type RoomViewportInput =
  | { mode: 'bottom' }
  | {
      mode: 'anchor'
      seq: number
      offsetTop: number
      scrollTop: number
      pageEnd?: number
      snapshot?: RoomViewportSnapshot
    }

function isLegacyTopicRoom(room: Room): boolean {
  return room.roomKind === 'topic' || Boolean(room.topic)
}

function normalizeInbox(value: Inbox): { inbox: Inbox; strippedTopics: boolean } {
  const hasTopicRooms = value.rooms.some(isLegacyTopicRoom)
  if (!hasTopicRooms) return { inbox: value, strippedTopics: false }
  const rooms = value.rooms.filter((room) => !isLegacyTopicRoom(room))
  const validRoomIds = new Set(rooms.map((room) => room.id))
  const people = value.people.filter((person) => validRoomIds.has(person.roomId))
  const threads = value.threads?.filter((thread) => validRoomIds.has(thread.roomId))
  const urgent = value.urgent?.filter((item) => validRoomIds.has(item.roomId))
  return {
    inbox: {
      ...value,
      rooms,
      people,
      ...(threads ? { threads } : {}),
      ...(value.urgent ? { urgent } : {}),
    },
    strippedTopics: true,
  }
}

function stripLegacyTopicConversions(page: Page): { page: Page; stripped: boolean } {
  if (!page.conversions?.some((item) => item.kind === 'topic')) {
    return { page, stripped: false }
  }
  return {
    page: {
      ...page,
      conversions: page.conversions.filter((item) => item.kind !== 'topic'),
    },
    stripped: true,
  }
}

function roomsSignature(rooms: Inbox['rooms']): string {
  let out = ''
  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i]!
    out += `${r.id}\x01${r.lastSeq}\x01${r.readSeq}\x01${r.unread}\x01${r.latestUnreadSeq ?? ''}\x01${r.firstUnreadSeq ?? ''}\x01${r.joinedSeq}\x01${r.pinned ? 1 : 0}\x01${r.muted ? 1 : 0}\x01${r.completed ? 1 : 0}\x01${r.flagged ? 1 : 0}\x01${r.manualUnread ? 1 : 0}\x01${r.label ?? ''}\x01${r.updatedAt ?? ''}\x01${r.title}\x01${r.preview ?? ''}\x01${r.description ?? ''}\x01${r.avatarVersion ?? ''}\x01${r.avatarText ?? ''}\x01${r.avatarColor ?? ''}\x01${r.avatarOutline ? 1 : 0}\x02`
  }
  return out
}

function peopleSignature(people: Inbox['people']): string {
  let out = ''
  for (let i = 0; i < people.length; i++) {
    const p = people[i]!
    out += `${p.roomId}\x01${p.memberId}\x01${p.name}\x01${p.groupAdmin ? 1 : 0}\x01${p.joinedSeq}\x01${p.readSeq}\x01${p.avatarVersion ?? ''}\x01${p.clientVersion ?? ''}\x01${p.clientPlatform ?? ''}\x01${p.clientOutdated ? 1 : 0}\x01${p.lastWaterAt ?? ''}\x01${p.lastReadyAt ?? ''}\x01${p.lastOfflineAt ?? ''}\x01${p.lastMeditateAt ?? ''}\x01${p.meditateTodayCount ?? ''}\x02`
  }
  return out
}

function recordSignature(rec: Record<string, unknown> | undefined | null): string {
  if (!rec) return ''
  const keys = Object.keys(rec).sort()
  let out = ''
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!
    const v = rec[k]
    if (v && typeof v === 'object') {
      const obj = v as Record<string, unknown>
      out += `${k}=${obj.state ?? ''}\x03${obj.activity ?? ''}\x03${obj.updatedAt ?? ''}\x03${obj.lastActiveAt ?? ''}\x03${obj.device ?? ''}\x03${obj.online ?? ''}\x03${obj.hidden ?? ''}\x01`
    } else {
      out += `${k}=${String(v ?? '')}\x01`
    }
  }
  return out
}

function threadsSignature(threads: Inbox['threads']): string {
  if (!threads?.length) return ''
  let out = ''
  for (let i = 0; i < threads.length; i++) {
    const t = threads[i]!
    out += `${t.roomId}\x01${t.rootSeq}\x01${t.lastSeq}\x01${t.replyCount}\x01${t.readSeq}\x01${t.unread}\x01${t.manualUnread ? 1 : 0}\x01${t.pinned ? 1 : 0}\x01${t.muted ? 1 : 0}\x01${t.flagged ? 1 : 0}\x01${t.completed ? 1 : 0}\x01${t.archived ? 1 : 0}\x01${t.relatedToMe ? 1 : 0}\x01${t.generating ? 1 : 0}\x01${t.title ?? ''}\x01${t.latestPreview ?? ''}\x01${t.updatedAt ?? ''}\x02`
  }
  return out
}

function inboxSignature(value: Inbox): string {
  return `${roomsSignature(value.rooms)}|${threadsSignature(value.threads)}|${peopleSignature(value.people)}|${value.latestClientVersion ?? ''}`
}

function inboxFullSignature(value: Inbox): string {
  const callsSig = value.calls.map(c => `${c.roomId}:${c.video ? 1 : 0}:${c.count}`).join(',')
  const urgentSig = (value.urgent ?? []).map(u => `${u.roomId}:${u.seq}`).join(',')
  return `${inboxSignature(value)}|${callsSig}|${urgentSig}|${recordSignature(value.onlineByMember as Record<string, unknown> | undefined)}|${recordSignature(value.activityByMember as Record<string, unknown> | undefined)}|${recordSignature(value.presenceByMember as Record<string, unknown> | undefined)}`
}

function pageSignature(page: Page): string {
  return JSON.stringify([page.messages, page.reactions, page.attachments ?? [], page.conversions ?? [], page.aiAsks ?? []])
}

function usesNativeChatScheme(): boolean {
  const protocol = typeof window === 'undefined' ? '' : window.location.protocol
  return protocol === 'tauri:' || protocol === 'wao:' || protocol === 'waochat:'
}

function canFetchAssets(): boolean {
  if (typeof fetch !== 'function' || typeof URL?.createObjectURL !== 'function') return false
  if (typeof window === 'undefined') return false
  const { protocol, origin } = window.location ?? {}
  return origin !== 'null' && (protocol === 'http:' || protocol === 'https:' || usesNativeChatScheme())
}

export const useConversations = defineStore('conversations', () => {
  const session = useSessionStore()
  const state = shallowRef<Inbox>({ rooms: [], threads: [], people: [], calls: [] })
  const ready = ref(false),
    error = ref('')
  // 按房间保留最近一页消息，供切换房间或跨组件挂载时秒开复用。
  const recent = shallowReactive(new Map<string, RecentPageEntry>())
  // 按房间记忆离开聊天时的阅读视口状态（贴底或历史锚点），避免切菜单/切房间后重置到顶部或强跳底部。
  const viewportStates = new Map<string, RoomViewportState>()
  const avatarUrls = shallowReactive(new Map<string, string>())
  const loadingAvatars = new Set<string>()
  const imageUrls = shallowReactive(new Map<string, string>())
  const pinnedImageUrls = new Map<string, number>()
  const imageUrlLastUsed = new Map<string, number>()
  const imageFallback = shallowReactive(new Set<string>())
  const imageInFlight = new Map<string, Promise<void>>()
  const warmedRooms = new Set<string>()
  const warmingRooms = new Map<string, Promise<void>>()
  const prefetching = new Set<string>()
  const latestPageRequests = new Map<string, Promise<Page | NotModified>>()
  const confirmedRecalls = shallowReactive(new Map<string, { revision: number; body: string }>())
  const optimisticConversions = ref<OptimisticConversionRecord[]>([])
  const conversionSignal = ref<{ roomId: string; seqs: number[]; items: MessageConversion[]; tick: number } | null>(null)
  const conversionRefreshHint = ref<{ roomId: string; seqs: number[]; tick: number } | null>(null)
  const messageRefreshHint = ref<{ roomId: string; seqs: number[]; tick: number } | null>(null)
  const messageDeleteSignal = ref<{ roomId: string; seqs: number[]; tick: number } | null>(null)
  const threadMessageHint = ref<(ThreadMessageEvent & { tick: number }) | null>(null)
  const threadSummaryHint = ref<(ThreadSummaryEvent & { tick: number }) | null>(null)
  const threadReadHint = ref<(ThreadReadEvent & { tick: number }) | null>(null)
  const threadOrganizedHint = ref<(ThreadOrganizedEvent & { tick: number }) | null>(null)
  const typingByRoom = ref<Record<string, TypingMember[]>>({})
  const typingTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const typingReceivedAt = new Map<string, number>()
  let conversionTick = 0
  let conversionHintTick = 0
  let messageHintTick = 0
  let messageDeleteTick = 0
  let threadMessageTick = 0
  let threadSummaryTick = 0
  let threadReadTick = 0
  let threadOrganizedTick = 0
  let optimisticVersion = 0
  let optimisticBridgeQueue: Promise<void> = Promise.resolve()
  let closeConversionEvents: (() => void) | undefined
  let stopCrossWindowConversions: (() => void) | undefined
  const lastSavedPageSignatures = new Map<string, string>()
  let lastSavedInboxSignature = ''
  let lastAppliedInboxSignature = ''
  let request = 0

  function currentScope(): string {
    const accountId = session.account?.accountId
    const userId = session.userId
    if (!accountId || !userId || session.recoveryRequired) return ''
    return JSON.stringify([accountId, userId])
  }

  function recentPage(room: Room): RecentPageEntry | undefined {
    const entry = recent.get(room.id)
    return entry?.joinedSeq === room.joinedSeq ? entry : undefined
  }

  function getRoomViewport(room: Pick<Room, 'id' | 'joinedSeq'>): RoomViewportState | undefined {
    const entry = viewportStates.get(room.id)
    return entry?.joinedSeq === room.joinedSeq ? entry : undefined
  }

  function saveRoomViewport(room: Pick<Room, 'id' | 'joinedSeq'>, input: RoomViewportInput) {
    const updatedAt = Date.now()
    const next: RoomViewportState =
      input.mode === 'bottom'
        ? { joinedSeq: room.joinedSeq, mode: 'bottom', updatedAt }
        : {
            joinedSeq: room.joinedSeq,
            mode: 'anchor',
            seq: input.seq,
            offsetTop: input.offsetTop,
            scrollTop: input.scrollTop,
            ...(input.pageEnd !== undefined ? { pageEnd: input.pageEnd } : {}),
            ...(input.snapshot ? { snapshot: input.snapshot } : {}),
            updatedAt,
          }
    viewportStates.delete(room.id)
    viewportStates.set(room.id, next)
    if (viewportStates.size > MAX_VIEWPORT_STATES) {
      const oldest = viewportStates.keys().next().value
      if (oldest !== undefined) viewportStates.delete(oldest)
    }
  }

  function clearRoomViewport(roomId: string) {
    viewportStates.delete(roomId)
  }

  function fetchLatestPage(room: Room): Promise<Page>
  function fetchLatestPage(room: Room, conditional: false, options?: { force?: boolean }): Promise<Page>
  function fetchLatestPage(room: Room, conditional: boolean, options?: { force?: boolean }): Promise<Page | NotModified>
  function fetchLatestPage(
    room: Room,
    conditional = false,
    options?: { force?: boolean },
  ): Promise<Page | NotModified> {
    const scope = currentScope()
    const force = Boolean(options?.force)
    const useConditional = !force && conditional && Boolean(scope) && hasMessageEtag(scope, room.id)
    const unconditionalKey = JSON.stringify([false, room.id, room.joinedSeq, room.lastSeq])
    const key = JSON.stringify([useConditional, room.id, room.joinedSeq, room.lastSeq])
    if (!force) {
      const existingUnconditional = latestPageRequests.get(unconditionalKey)
      if (existingUnconditional) return existingUnconditional
      const existing = latestPageRequests.get(key)
      if (existing) return existing
    }
    if (force && scope) {
      clearRoomMessageEtags(scope, room.id)
    }
    const loading = withConversationEtag(
      scope,
      useConditional ? 'conditional' : 'capture',
      () => fetchMessages(room.id),
    ).finally(() => {
      if (latestPageRequests.get(key) === loading) latestPageRequests.delete(key)
    })
    latestPageRequests.set(key, loading)
    return loading
  }

  const recallKey = (room: Room, seq: number) => JSON.stringify([room.id, room.joinedSeq, seq])

  function recalledText(room: Room, seq: number) {
    return confirmedRecalls.get(recallKey(room, seq))?.body
  }

  function applyRecalls(room: Room, page: Page): Page {
    if (!confirmedRecalls.size) return page
    const isRecalled = (seq: number) => confirmedRecalls.has(recallKey(room, seq))
    return {
      messages: page.messages.map(message => {
        const recall = confirmedRecalls.get(recallKey(room, message.seq))
        if (recall && !message.recalled) return {
          ...message, recalled: true, revision: recall.revision, body: '', richBody: null, urgent: false,
          fileName: null, mediaType: null, replySeq: null, quote: null, quoteAuthor: null,
          quoteFileName: null, quoteMediaType: null,
        }
        if (message.replySeq && isRecalled(message.replySeq)) return {
          ...message, quote: '消息已撤回', quoteFileName: null, quoteMediaType: null,
        }
        return message
      }),
      reactions: page.reactions.filter(reaction => !isRecalled(reaction.seq)),
      attachments: page.attachments?.filter(attachment => !isRecalled(attachment.seq)),
      conversions: page.conversions?.filter(conversion => !isRecalled(conversion.seq)),
    }
  }

  function confirmRecall(room: Room, message: Message) {
    const scope = currentScope()
    if (!scope || message.senderId !== session.userId) return
    confirmedRecalls.set(recallKey(room, message.seq), { revision: message.revision + 1, body: message.body })
    if (confirmedRecalls.size > MAX_RECENT_RECALLS) {
      confirmedRecalls.delete(confirmedRecalls.keys().next().value!)
    }

    const cached = recentPage(room)
    if (cached) rememberPage(room, cached.page)
    clearOptimisticForSeq(room.id, room.joinedSeq, message.seq)
    // Discard an inbox read started before the recall was committed.
    ++request
    clearInboxEtag(scope)
    clearRoomMessageEtags(scope, room.id)
    state.value = {
      ...state.value,
      rooms: state.value.rooms.map(item => (
        item.id === room.id && item.joinedSeq === room.joinedSeq && item.lastSeq === message.seq
          ? { ...item, preview: '消息已撤回' }
          : item
      )),
    }
    lastAppliedInboxSignature = inboxFullSignature(state.value)
    lastSavedInboxSignature = inboxSignature(state.value)
    void saveInboxCache(scope, state.value)
  }

  function pruneDeletedFromPage(page: Page, seqSet: Set<number>): Page {
    return {
      messages: page.messages
        .filter((m) => !seqSet.has(m.seq))
        .map((m) =>
          m.replySeq && seqSet.has(m.replySeq)
            ? {
                ...m,
                quoteDeleted: true,
                quote: '原消息已删除',
                quoteFileName: null,
                quoteMediaType: null,
                quoteFileIdx: null,
              }
            : m,
        ),
      reactions: page.reactions.filter((r) => !seqSet.has(r.seq)),
      attachments: page.attachments?.filter((a) => !seqSet.has(a.seq)),
      conversions: page.conversions?.filter((c) => !seqSet.has(c.seq)),
      aiAsks: page.aiAsks?.filter((a) => !seqSet.has(a.answerSeq)),
    }
  }

  function applyDeletedMessages(roomId: string, seqs: number[], latestVisibleSeq?: number) {
    const scope = currentScope()
    const cleanSeqs = [...new Set(seqs.filter((seq) => Number.isSafeInteger(seq) && seq > 0))].sort(
      (a, b) => a - b,
    )
    if (!cleanSeqs.length) return
    const seqSet = new Set(cleanSeqs)
    const roomObj = state.value.rooms.find((r) => r.id === roomId)
    const joinedSeq = roomObj?.joinedSeq ?? recent.get(roomId)?.joinedSeq

    for (const seq of seqSet) {
      evictMessageImages(roomId, seq)
      if (joinedSeq !== undefined) {
        clearOptimisticForSeq(roomId, joinedSeq, seq)
      }
    }

    for (const key of [...latestPageRequests.keys()]) {
      try {
        const parsed = JSON.parse(key) as [boolean, string]
        if (parsed[1] === roomId) latestPageRequests.delete(key)
      } catch {
        /* 忽略异常键 */
      }
    }
    if (scope) {
      clearInboxEtag(scope)
      clearRoomMessageEtags(scope, roomId)
    }

    let prevCachedLastSeq: number | undefined
    let nextCachedLastSeq: number | undefined
    const cached = recent.get(roomId)
    if (cached) {
      prevCachedLastSeq = cached.lastSeq
      const nextPage = pruneDeletedFromPage(cached.page, seqSet)
      nextCachedLastSeq = nextPage.messages[nextPage.messages.length - 1]?.seq ?? cached.joinedSeq
      const fetchedAt = Date.now()
      const nextEntry: RecentPageEntry = {
        joinedSeq: cached.joinedSeq,
        lastSeq: nextCachedLastSeq,
        page: nextPage,
        fetchedAt,
      }
      recent.delete(roomId)
      recent.set(roomId, nextEntry)
      if (scope) {
        const sig = JSON.stringify([cached.joinedSeq, pageSignature(nextPage)])
        lastSavedPageSignatures.set(roomId, sig)
        void savePageCache(scope, roomId, nextEntry)
      }
    }

    const vp = viewportStates.get(roomId)
    if (vp && vp.mode === 'anchor') {
      const nextSnapshot = vp.snapshot
        ? {
            ...vp.snapshot,
            page: pruneDeletedFromPage(vp.snapshot.page, seqSet),
          }
        : undefined
      if (seqSet.has(vp.seq)) {
        const pool = nextSnapshot?.page.messages ?? recent.get(roomId)?.page.messages ?? []
        const replacement =
          pool.find((m) => m.seq > vp.seq) ??
          [...pool].reverse().find((m) => m.seq < vp.seq)
        if (replacement) {
          viewportStates.set(roomId, {
            ...vp,
            seq: replacement.seq,
            ...(nextSnapshot ? { snapshot: nextSnapshot } : {}),
            updatedAt: Date.now(),
          })
        } else {
          viewportStates.delete(roomId)
        }
      } else if (nextSnapshot) {
        viewportStates.set(roomId, {
          ...vp,
          snapshot: nextSnapshot,
          updatedAt: Date.now(),
        })
      }
    }

    if (roomObj) {
      let targetLastSeq: number | undefined
      if (typeof latestVisibleSeq === 'number' && Number.isSafeInteger(latestVisibleSeq)) {
        targetLastSeq = Math.max(roomObj.joinedSeq, latestVisibleSeq)
      } else if (
        seqSet.has(roomObj.lastSeq) &&
        prevCachedLastSeq === roomObj.lastSeq &&
        nextCachedLastSeq !== undefined
      ) {
        targetLastSeq = Math.max(roomObj.joinedSeq, nextCachedLastSeq)
      }
      if (targetLastSeq !== undefined && targetLastSeq !== roomObj.lastSeq) {
        const empty = targetLastSeq <= roomObj.joinedSeq
        ++request
        state.value = {
          ...state.value,
          rooms: state.value.rooms.map((item) =>
            item.id === roomId && item.joinedSeq === roomObj.joinedSeq
              ? {
                  ...item,
                  lastSeq: targetLastSeq,
                  ...(empty
                    ? { preview: null, unread: 0, firstUnreadSeq: null, latestUnreadSeq: null }
                    : {}),
                }
              : item,
          ),
        }
        lastAppliedInboxSignature = inboxFullSignature(state.value)
        lastSavedInboxSignature = inboxSignature(state.value)
        if (scope) void saveInboxCache(scope, state.value)
      }
    }

    messageDeleteSignal.value = { roomId, seqs: cleanSeqs, tick: ++messageDeleteTick }
  }

  async function deleteMessages(room: string, seqs: number[]): Promise<DeleteMessagesResult> {
    const scope = currentScope()
    const cleanSeqs = [...new Set(seqs.filter((seq) => Number.isSafeInteger(seq) && seq > 0))].sort(
      (a, b) => a - b,
    )
    const result = await apiDeleteMessages(room, cleanSeqs)
    if (scope !== currentScope()) return result
    const removed = [
      ...new Set([...(result.deletedSeqs ?? []), ...(result.alreadyDeletedSeqs ?? [])]),
    ]
    applyDeletedMessages(room, removed.length ? removed : cleanSeqs, result.latestVisibleSeq)
    void refresh()
    return result
  }

  function rememberPage(room: Room, page: Page) {
    if (!state.value.rooms.some(r => r.id === room.id && r.joinedSeq === room.joinedSeq)) return
    const prevLastSeq = recentPage(room)?.lastSeq ?? room.joinedSeq
    page = applyRecalls(room, page)
    for (const msg of page.messages) {
      if (msg.seq > prevLastSeq && msg.senderId && msg.senderId !== session.userId) {
        clearMemberTyping(room.id, msg.senderId)
      }
    }
    const lastSeq = page.messages[page.messages.length - 1]?.seq ?? room.joinedSeq
    const fetchedAt = Date.now()
    recent.delete(room.id)
    recent.set(room.id, { joinedSeq: room.joinedSeq, lastSeq, page, fetchedAt })
    if (recent.size > MAX_RECENT_PAGES) recent.delete(recent.keys().next().value!)
    const scope = currentScope()
    if (scope) {
      const sig = JSON.stringify([room.joinedSeq, pageSignature(page)])
      if (lastSavedPageSignatures.get(room.id) !== sig) {
        lastSavedPageSignatures.set(room.id, sig)
        void savePageCache(scope, room.id, { joinedSeq: room.joinedSeq, lastSeq, page, fetchedAt })
      }
    }
    void warmRoomImages(room.id, page, PREFETCH_ROOM_WARM_LIMIT)
  }

  function forgetPage(id: string) {
    recent.delete(id)
    viewportStates.delete(id)
    lastSavedPageSignatures.delete(id)
    warmedRooms.delete(id)
    evictRoomMemoryImages(id)
    const scope = currentScope()
    if (scope) {
      clearRoomMessageEtags(scope, id)
      void deletePageCache(scope, id)
      void deleteRoomChatImages(scope, id)
    }
  }

  function roomPreview(room: Room) {
    const messages = recentPage(room)?.page.messages
    const last = messages?.[messages.length - 1]
    if (last?.seq === room.lastSeq && !last.recalled && last.fileName && last.fileName === room.preview &&
        chatImageType(last.fileName, last.mediaType)) return last.body || '[图片]'
    return room.preview
  }

  const pendingReads = shallowReactive(new Set<RoomReadTarget>())
  const readRequests = new Map<RoomReadTarget, Promise<void>>()
  const visibleRooms = computed(() =>
    pendingReads.size
      ? state.value.rooms.map((room) => {
          // Keep the server cursor intact for the thread's own read and unread-history logic.
          const visible = [...pendingReads].reduce(applyRoomRead, room)
          return visible === room ? room : { ...visible, readSeq: room.readSeq }
        })
      : state.value.rooms,
  )
  const unread = computed(() => {
    const roomUnread = visibleRooms.value.reduce(
      (n, r) => n + (r.muted || r.completed ? 0 : r.unread || Number(!!r.manualUnread)),
      0,
    )
    const threadUnread = (state.value.threads ?? []).reduce(
      (n, t) => n + (t.muted || t.completed || t.archived ? 0 : t.unread || Number(!!t.manualUnread)),
      0,
    )
    return roomUnread + threadUnread
  })
  const unreadTarget = computed(() => unreadRoomTarget(latestUnreadRoom(visibleRooms.value)))

  function clearAvatars() {
    if (typeof URL?.revokeObjectURL === 'function') {
      for (const objectUrl of avatarUrls.values()) {
        try {
          if (objectUrl.startsWith('blob:')) URL.revokeObjectURL(objectUrl)
        } catch {
          /* 忽略清理异常 */
        }
      }
    }
    avatarUrls.clear()
    loadingAvatars.clear()
  }

  function revokeUrlSafe(objectUrl?: string) {
    if (!objectUrl || typeof URL?.revokeObjectURL !== 'function') return
    try {
      URL.revokeObjectURL(objectUrl)
    } catch {
      /* 忽略清理异常 */
    }
  }

  function pruneUnpinnedMemoryImages(respectGrace = true) {
    if (imageUrls.size <= MAX_MEMORY_IMAGE_URLS) return
    const now = Date.now()
    for (const key of [...imageUrls.keys()]) {
      if (imageUrls.size <= MAX_MEMORY_IMAGE_URLS) break
      if ((pinnedImageUrls.get(key) ?? 0) > 0) continue
      if (respectGrace && now - (imageUrlLastUsed.get(key) ?? 0) < IMAGE_RECENT_USE_GRACE_MS) continue
      const oldestVal = imageUrls.get(key)
      imageUrls.delete(key)
      imageUrlLastUsed.delete(key)
      revokeUrlSafe(oldestVal)
    }
  }

  function pinChatImage(rawUrl: string) {
    if (!rawUrl || !parseChatFileUrl(rawUrl)) return
    pinnedImageUrls.set(rawUrl, (pinnedImageUrls.get(rawUrl) ?? 0) + 1)
    imageUrlLastUsed.set(rawUrl, Date.now())
  }

  function unpinChatImage(rawUrl: string) {
    if (!rawUrl) return
    const count = pinnedImageUrls.get(rawUrl) ?? 0
    if (count <= 1) {
      pinnedImageUrls.delete(rawUrl)
      pruneUnpinnedMemoryImages(false)
    } else {
      pinnedImageUrls.set(rawUrl, count - 1)
    }
  }

  function rememberMemoryImageUrl(url: string, blob: Blob): string | undefined {
    if (typeof URL?.createObjectURL !== 'function') return undefined
    imageUrlLastUsed.set(url, Date.now())
    const existing = imageUrls.get(url)
    if (existing) {
      imageUrls.delete(url)
      imageUrls.set(url, existing)
      imageFallback.delete(url)
      return existing
    }
    let objectUrl: string
    try {
      objectUrl = URL.createObjectURL(blob)
    } catch {
      return undefined
    }
    imageUrls.set(url, objectUrl)
    imageFallback.delete(url)
    pruneUnpinnedMemoryImages(true)
    return objectUrl
  }

  function clearChatImages() {
    for (const objectUrl of imageUrls.values()) {
      revokeUrlSafe(objectUrl)
    }
    imageUrls.clear()
    imageUrlLastUsed.clear()
    imageFallback.clear()
    imageInFlight.clear()
    warmedRooms.clear()
    warmingRooms.clear()
  }

  function evictRoomMemoryImages(roomId: string, maxJoinedSeq?: number) {
    for (const [url, objectUrl] of [...imageUrls.entries()]) {
      const parsed = parseChatFileUrl(url)
      if (!parsed || parsed.roomId !== roomId) continue
      if (maxJoinedSeq !== undefined && parsed.seq > maxJoinedSeq) continue
      imageUrls.delete(url)
      imageUrlLastUsed.delete(url)
      imageFallback.delete(url)
      revokeUrlSafe(objectUrl)
    }
  }

  function pruneChatImagesExcept(keepRoomId?: string) {
    if (imageUrls.size <= 12) return
    for (const [url, objectUrl] of [...imageUrls.entries()]) {
      if ((pinnedImageUrls.get(url) ?? 0) > 0) continue
      const parsed = parseChatFileUrl(url)
      if (keepRoomId && parsed?.roomId === keepRoomId) continue
      imageUrls.delete(url)
      imageUrlLastUsed.delete(url)
      imageFallback.delete(url)
      revokeUrlSafe(objectUrl)
    }
  }

  function evictMessageImage(roomId: string, seq: number, idx: number) {
    const rawUrl = fileUrl(roomId, seq, idx)
    const objectUrl = imageUrls.get(rawUrl)
    if (objectUrl !== undefined) {
      imageUrls.delete(rawUrl)
      imageUrlLastUsed.delete(rawUrl)
      revokeUrlSafe(objectUrl)
    }
    imageFallback.delete(rawUrl)
    const scope = currentScope()
    if (scope) void deleteChatImageCache(scope, rawUrl)
  }

  function evictMessageImages(roomId: string, seq: number) {
    for (const [url, objectUrl] of [...imageUrls.entries()]) {
      const parsed = parseChatFileUrl(url)
      if (parsed && parsed.roomId === roomId && parsed.seq === seq) {
        imageUrls.delete(url)
        imageUrlLastUsed.delete(url)
        imageFallback.delete(url)
        revokeUrlSafe(objectUrl)
      }
    }
    const scope = currentScope()
    if (scope) void deleteRoomSeqChatImages(scope, roomId, seq)
  }

  function chatImageCacheEnabled(): boolean {
    return (
      isConversationCacheAvailable() &&
      typeof URL?.createObjectURL === 'function' &&
      Boolean(currentScope())
    )
  }

  async function normalizeImageBlob(blob: Blob): Promise<Blob> {
    if (blob.type && blob.type.toLowerCase().startsWith('image/')) return blob
    if (typeof blob.slice !== 'function' || typeof blob.arrayBuffer !== 'function') return blob
    try {
      const header = new Uint8Array(await blob.slice(0, 12).arrayBuffer())
      const mime = detectImageMime(header)
      return mime ? new Blob([blob], { type: mime }) : blob
    } catch {
      return blob
    }
  }

  async function ensureChatImage(rawUrl: string): Promise<void> {
    const scope = currentScope()
    const parsed = parseChatFileUrl(rawUrl)
    if (!scope || !parsed || !chatImageCacheEnabled()) return
    if (imageUrls.has(rawUrl) || imageFallback.has(rawUrl)) return
    const pending = imageInFlight.get(rawUrl)
    if (pending) return pending
    const task = (async () => {
      try {
        const rawCachedBlob = await loadChatImageCache(scope, rawUrl)
        if (scope !== currentScope()) return
        if (rawCachedBlob && rawCachedBlob.size > 0) {
          const cachedBlob = await normalizeImageBlob(rawCachedBlob)
          if (scope !== currentScope()) return
          if (rememberMemoryImageUrl(rawUrl, cachedBlob)) {
            void touchChatImageCache(scope, rawUrl)
            return
          }
        }
        if (!canFetchAssets()) {
          imageFallback.add(rawUrl)
          return
        }
        const response = await fetch(rawUrl, { credentials: 'same-origin' })
        if (scope !== currentScope()) return
        if (!response.ok) {
          if (response.status === 403 || response.status === 404) {
            void deleteChatImageCache(scope, rawUrl)
          }
          imageFallback.add(rawUrl)
          return
        }
        const rawBlob = await response.blob()
        if (scope !== currentScope()) return
        if (!rawBlob || rawBlob.size <= 0) {
          imageFallback.add(rawUrl)
          return
        }
        const blob = await normalizeImageBlob(rawBlob)
        if (scope !== currentScope()) return
        if (rememberMemoryImageUrl(rawUrl, blob)) {
          if (blob.size <= MAX_CHAT_IMAGE_BYTES) {
            void saveChatImageCache(scope, { url: rawUrl, roomId: parsed.roomId, seq: parsed.seq, blob })
          }
        } else {
          imageFallback.add(rawUrl)
        }
      } catch {
        if (scope === currentScope()) imageFallback.add(rawUrl)
      } finally {
        imageInFlight.delete(rawUrl)
      }
    })()
    imageInFlight.set(rawUrl, task)
    return task
  }

  function resolveChatImage(rawUrl: string): string {
    const parsed = parseChatFileUrl(rawUrl)
    if (!parsed || !chatImageCacheEnabled()) return rawUrl
    const cached = imageUrls.get(rawUrl)
    if (cached) {
      imageUrlLastUsed.set(rawUrl, Date.now())
      return cached
    }
    if (imageFallback.has(rawUrl)) return rawUrl
    void ensureChatImage(rawUrl)
    return ''
  }

  async function readCachedChatImageBlob(rawUrl: string): Promise<Blob | undefined> {
    const scope = currentScope()
    const parsed = parseChatFileUrl(rawUrl)
    if (!scope || !parsed || !chatImageCacheEnabled()) return undefined
    const blob = await loadChatImageCache(scope, rawUrl)
    if (!blob || blob.size <= 0) return undefined
    return normalizeImageBlob(blob)
  }

  function seedChatImage(rawUrl: string, blob: Blob) {
    const scope = currentScope()
    const parsed = parseChatFileUrl(rawUrl)
    if (!scope || !parsed || !blob || blob.size <= 0 || !chatImageCacheEnabled()) return
    rememberMemoryImageUrl(rawUrl, blob)
    if (blob.size <= MAX_CHAT_IMAGE_BYTES) {
      void saveChatImageCache(scope, { url: rawUrl, roomId: parsed.roomId, seq: parsed.seq, blob })
    }
  }

  async function hydrateRoomImagesFromDb(scope: string, roomId: string) {
    if (!scope || !roomId || warmedRooms.has(roomId) || !chatImageCacheEnabled()) return
    const existing = warmingRooms.get(roomId)
    if (existing) return existing
    const task = (async () => {
      try {
        const items = await loadRoomChatImagesCache(scope, roomId)
        if (scope !== currentScope()) return
        const ordered = [...items]
          .sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0))
          .slice(0, ACTIVE_ROOM_WARM_LIMIT)
        for (const item of ordered) {
          if (imageUrls.size >= MAX_MEMORY_IMAGE_URLS) break
          if (!imageUrls.has(item.url)) {
            rememberMemoryImageUrl(item.url, item.blob)
          }
        }
        warmedRooms.add(roomId)
      } finally {
        warmingRooms.delete(roomId)
      }
    })()
    warmingRooms.set(roomId, task)
    return task
  }

  function collectPageImageUrls(roomId: string, page: Page, limit: number): string[] {
    const attachmentsBySeq = new Map<number, Page['attachments']>()
    for (const att of page.attachments ?? []) {
      const list = attachmentsBySeq.get(att.seq) ?? []
      list.push(att)
      attachmentsBySeq.set(att.seq, list)
    }
    const urls: string[] = []
    const seen = new Set<string>()
    const add = (url: string) => {
      if (seen.has(url)) return
      seen.add(url)
      urls.push(url)
    }
    // 从最新消息倒序采集，优先保障首屏和最近图片。
    for (let i = page.messages.length - 1; i >= 0 && urls.length < limit; i--) {
      const m = page.messages[i]!
      if (m.recalled) continue
      if (m.fileName && chatImageType(m.fileName, m.mediaType)) {
        add(fileUrl(roomId, m.seq, 0))
      }
      for (const att of attachmentsBySeq.get(m.seq) ?? []) {
        if (chatImageType(att.fileName, att.mediaType)) {
          add(fileUrl(roomId, m.seq, att.idx))
        }
      }
      if (m.replySeq && m.quoteFileName && chatImageType(m.quoteFileName, m.quoteMediaType)) {
        add(fileUrl(roomId, m.replySeq, m.quoteFileIdx ?? 0))
      }
    }
    return urls.slice(0, limit)
  }

  async function warmRoomImages(
    roomId: string,
    page: Page,
    limit = ACTIVE_ROOM_WARM_LIMIT,
  ): Promise<void> {
    const scope = currentScope()
    if (!scope || !roomId || !chatImageCacheEnabled()) return
    const attachmentsBySeq = new Map<number, Page['attachments']>()
    for (const att of page.attachments ?? []) {
      const list = attachmentsBySeq.get(att.seq) ?? []
      list.push(att)
      attachmentsBySeq.set(att.seq, list)
    }
    for (const m of page.messages) {
      if (m.recalled) {
        evictMessageImages(roomId, m.seq)
        continue
      }
      const activeIndices = new Set<number>()
      if (m.fileName) activeIndices.add(0)
      for (const att of attachmentsBySeq.get(m.seq) ?? []) {
        activeIndices.add(att.idx)
      }
      const staleIndices = new Set<number>()
      for (const url of imageUrls.keys()) {
        const parsed = parseChatFileUrl(url)
        if (parsed && parsed.roomId === roomId && parsed.seq === m.seq && !activeIndices.has(parsed.idx)) {
          staleIndices.add(parsed.idx)
        }
      }
      for (const idx of staleIndices) {
        evictMessageImage(roomId, m.seq, idx)
      }
    }
    await hydrateRoomImagesFromDb(scope, roomId)
    if (scope !== currentScope() || !canFetchAssets()) return
    const candidates = collectPageImageUrls(roomId, page, limit).filter(
      (url) => !imageUrls.has(url) && !imageFallback.has(url) && !imageInFlight.has(url),
    )
    if (!candidates.length) return
    const queue = [...candidates]
    const workers = Array.from(
      { length: Math.min(IMAGE_WARM_CONCURRENCY, queue.length) },
      async () => {
        while (queue.length && scope === currentScope()) {
          const next = queue.shift()
          if (next) await ensureChatImage(next)
        }
      },
    )
    await Promise.all(workers)
  }

  // Presence is only valid on a fresh network snapshot, never an offline inbox.
  const presenceFresh = ref(false)
  let expiry: ReturnType<typeof setTimeout> | undefined
  function expirePresence() {
    clearTimeout(expiry)
    presenceFresh.value = false
  }
  function presenceFor(id?: string): Activity | undefined {
    if (!id || !presenceFresh.value || error.value) return
    const detail = presenceDetailFor(id)
    if (detail) return detail.activity
    const online = state.value.onlineByMember?.[id]
    return state.value.activityByMember?.[id] ??
      (typeof online === 'boolean' ? (online ? 'ONLINE' : 'OFFLINE') : undefined)
  }

  function presenceDetailFor(id?: string): MemberPresence | undefined {
    if (!id || !presenceFresh.value || error.value) return
    return normalizeMemberPresence(state.value.presenceByMember?.[id])
  }

  function applyPresenceEvent(event: PresenceChangedEvent) {
    if (!event?.memberId || !currentScope()) return
    const memberId = event.memberId
    const nextOnline = { ...(state.value.onlineByMember ?? {}) }
    const nextActivity = { ...(state.value.activityByMember ?? {}) }
    const nextPresence = { ...(state.value.presenceByMember ?? {}) }
    const normalized = !event.hidden ? normalizeMemberPresence(event.presence) : undefined
    if (event.hidden || !normalized) {
      delete nextOnline[memberId]
      delete nextActivity[memberId]
      delete nextPresence[memberId]
    } else {
      nextOnline[memberId] = normalized.online
      nextActivity[memberId] = normalized.activity
      nextPresence[memberId] = normalized
    }
    state.value = {
      ...state.value,
      onlineByMember: nextOnline,
      activityByMember: nextActivity,
      presenceByMember: nextPresence,
    }
    lastAppliedInboxSignature = inboxFullSignature(state.value)
    clearTimeout(expiry)
    presenceFresh.value = true
    expiry = setTimeout(expirePresence, 60_000)
  }

  function updateOptimisticConversions(next: OptimisticConversionRecord[]) {
    if (next === optimisticConversions.value) return
    optimisticConversions.value = next
    const scope = currentScope()
    if (scope) saveOptimisticConversions(scope, next)
  }

  function enqueueOptimisticBridge(scope: string, task: () => Promise<unknown>): Promise<void> {
    if (!scope || typeof window === 'undefined' || !window.waoChatConversions) {
      return Promise.resolve()
    }
    const next = optimisticBridgeQueue
      .catch(() => {})
      .then(async () => {
        if (scope !== currentScope() || !window.waoChatConversions) return
        await task()
      })
      .catch(() => {})
    optimisticBridgeQueue = next
    return next
  }

  function syncOptimisticConversionsFromBridge(seedIfNeeded = false): Promise<void> {
    const scope = currentScope()
    if (!scope || typeof window === 'undefined' || !window.waoChatConversions) {
      return Promise.resolve()
    }
    return enqueueOptimisticBridge(scope, async () => {
      const bridge = window.waoChatConversions
      if (!bridge || scope !== currentScope()) return
      const startVersion = optimisticVersion
      const shouldSeed = seedIfNeeded && !hasMigratedOptimisticBridge(scope)
      const seed = shouldSeed ? loadOptimisticConversions(scope) : []
      const raw = await bridge({
        scope,
        op: 'sync',
        notify: true,
        ...(seed.length ? { seed } : {}),
      })
      if (scope !== currentScope() || !Array.isArray(raw)) return
      if (seedIfNeeded) markMigratedOptimisticBridge(scope)
      if (optimisticVersion !== startVersion) return
      const parsed = parseOptimisticConversionRecords(raw)
      optimisticConversions.value = parsed
      saveOptimisticConversions(scope, parsed)
    })
  }

  function notifyPeerConversionsChanged(roomId: string, seqs: number[]) {
    const scope = currentScope()
    if (!scope || !roomId) return
    const cleanSeqs = [...new Set(seqs.filter((seq) => Number.isInteger(seq) && seq > 0))]
      .sort((a, b) => a - b)
      .slice(0, CONVERSION_BATCH_LIMIT)
    if (typeof window !== 'undefined' && window.waoChatConversions) {
      void enqueueOptimisticBridge(scope, () =>
        window.waoChatConversions!({
          scope,
          op: 'notify',
          notify: true,
          roomId,
          seqs: cleanSeqs,
        }),
      )
    }
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(
          conversionSignalKey(scope),
          JSON.stringify({ roomId, seqs: cleanSeqs, nonce: crypto.randomUUID() }),
        )
      } catch {
        /* 同源多标签广播失败时仍交由轮询或 SSE 兜底。 */
      }
    }
  }

  function handlePeerConversionNotice(detail: { roomId?: unknown; seqs?: unknown } | null | undefined) {
    const scope = currentScope()
    if (!scope) return
    const roomId = typeof detail?.roomId === 'string' ? detail.roomId.trim() : ''
    const seqs = Array.isArray(detail?.seqs)
      ? [...new Set(detail.seqs.filter((seq): seq is number => typeof seq === 'number' && Number.isSafeInteger(seq) && seq > 0))]
      : []
    void syncOptimisticConversionsFromBridge(false)
    if (roomId) {
      clearRoomMessageEtags(scope, roomId)
      const cached = recent.get(roomId)
      if (cached) recent.set(roomId, { ...cached, fetchedAt: 0 })
      if (seqs.length) void refreshRoomConversions(roomId, seqs)
    } else {
      clearRoomMessageEtags(scope)
      for (const [rid, cached] of recent) {
        recent.set(rid, { ...cached, fetchedAt: 0 })
      }
    }
    conversionRefreshHint.value = { roomId, seqs, tick: ++conversionHintTick }
  }

  function stageOptimisticConversions(
    room: Pick<Room, 'id' | 'joinedSeq'>,
    seqs: number[],
    input: Omit<OptimisticConversionRecord, 'roomId' | 'joinedSeq' | 'seq' | 'createdAt' | 'pendingSync'>,
  ) {
    const scope = currentScope()
    if (!scope) return
    const validSeqs = [...new Set(seqs.filter((seq) => Number.isInteger(seq) && seq > room.joinedSeq))]
    if (!validSeqs.length) return
    const now = new Date().toISOString()
    const incoming: OptimisticConversionRecord[] = validSeqs.map((seq) => ({
      ...input,
      roomId: room.id,
      joinedSeq: room.joinedSeq,
      seq,
      createdAt: now,
      pendingSync: true,
    }))
    ++optimisticVersion
    updateOptimisticConversions(upsertOptimisticRecords(optimisticConversions.value, incoming))
    void enqueueOptimisticBridge(scope, () =>
      window.waoChatConversions!({
        scope,
        op: 'upsert',
        notify: true,
        records: incoming,
      }),
    )
  }

  function resolveOptimisticConversions(
    roomId: string,
    joinedSeq: number,
    seqs: number[],
    kind: OptimisticConversionKind,
    targetId: string,
  ) {
    const scope = currentScope()
    const prev = optimisticConversions.value
    const next = removeOptimisticRecords(prev, {
      roomId,
      joinedSeq,
      seqs,
      kind,
      targetId,
    })
    if (next === prev) return
    ++optimisticVersion
    updateOptimisticConversions(next)
    if (scope) {
      void enqueueOptimisticBridge(scope, () =>
        window.waoChatConversions!({
          scope,
          op: 'remove',
          notify: true,
          roomId,
          joinedSeq,
          seqs,
          kind,
          targetId,
        }),
      )
    }
  }

  function reconcileOptimisticWithServer(
    roomId: string,
    joinedSeq: number,
    serverItems: MessageConversion[],
  ) {
    const scope = currentScope()
    const prev = optimisticConversions.value
    const next = reconcileOptimisticRecords(prev, roomId, joinedSeq, serverItems)
    if (next === prev) return
    ++optimisticVersion
    const remaining = new Set(next.map(recordIdentity))
    const removed = prev.filter((item) => !remaining.has(recordIdentity(item)))
    updateOptimisticConversions(next)
    if (scope && removed.length) {
      const grouped = new Map<string, { kind: OptimisticConversionKind; targetId: string; seqs: number[] }>()
      for (const item of removed) {
        const key = `${item.kind}:${item.targetId}`
        const group = grouped.get(key)
        if (group) group.seqs.push(item.seq)
        else grouped.set(key, { kind: item.kind, targetId: item.targetId, seqs: [item.seq] })
      }
      for (const group of grouped.values()) {
        void enqueueOptimisticBridge(scope, () =>
          window.waoChatConversions!({
            scope,
            op: 'remove',
            notify: false,
            roomId,
            joinedSeq,
            seqs: group.seqs,
            kind: group.kind,
            targetId: group.targetId,
          }),
        )
      }
    }
  }

  function clearOptimisticForSeq(roomId: string, joinedSeq: number, seq: number) {
    const scope = currentScope()
    const prev = optimisticConversions.value
    const next = removeOptimisticRecords(prev, {
      roomId,
      joinedSeq,
      seqs: [seq],
    })
    if (next === prev) return
    ++optimisticVersion
    updateOptimisticConversions(next)
    if (scope) {
      void enqueueOptimisticBridge(scope, () =>
        window.waoChatConversions!({
          scope,
          op: 'remove',
          notify: true,
          roomId,
          joinedSeq,
          seqs: [seq],
        }),
      )
    }
  }

  function effectiveConversionsFor(
    roomId: string,
    joinedSeq: number,
    serverItems: MessageConversion[],
  ): MessageConversion[] {
    return mergeConversionsWithOptimistic(roomId, joinedSeq, serverItems, optimisticConversions.value)
  }

  function pendingOptimisticForRoom(roomId: string, joinedSeq: number): OptimisticConversionRecord[] {
    return optimisticConversions.value.filter(
      (rec) => rec.roomId === roomId && rec.joinedSeq === joinedSeq && rec.pendingSync,
    )
  }

  function applyRoomConversions(roomId: string, seqs: number[], items: MessageConversion[]) {
    const scope = currentScope()
    const seqSet = new Set(seqs.filter((seq) => seq > 0))
    if (!seqSet.size) return
    const knownJoinedSeq =
      state.value.rooms.find((r) => r.id === roomId)?.joinedSeq ?? recent.get(roomId)?.joinedSeq
    if (knownJoinedSeq !== undefined) {
      reconcileOptimisticWithServer(roomId, knownJoinedSeq, items)
    }
    const cached = recent.get(roomId)
    if (cached) {
      const merged = [
        ...(cached.page.conversions ?? []).filter((item) => !seqSet.has(item.seq)),
        ...items.filter((item) => seqSet.has(item.seq)),
      ]
      const nextPage: Page = { ...cached.page, conversions: merged }
      recent.set(roomId, { ...cached, page: nextPage })
      if (scope) {
        const sig = JSON.stringify([cached.joinedSeq, pageSignature(nextPage)])
        lastSavedPageSignatures.set(roomId, sig)
        void savePageCache(scope, roomId, { ...cached, page: nextPage })
      }
    }
    if (scope) clearRoomMessageEtags(scope, roomId)
    conversionSignal.value = { roomId, seqs: [...seqSet], items, tick: ++conversionTick }
  }

  async function refreshRoomConversions(roomId: string, seqs: number[]): Promise<boolean> {
    const scope = currentScope()
    if (!scope || !seqs.length) return false
    const room = state.value.rooms.find((r) => r.id === roomId)
    const unique = [...new Set(seqs.filter((seq) => Number.isInteger(seq) && seq > 0))]
    const visibleSeqs = room ? unique.filter((seq) => seq > room.joinedSeq) : unique
    if (!visibleSeqs.length) return true
    for (let i = 0; i < visibleSeqs.length; i += CONVERSION_BATCH_LIMIT) {
      const chunk = visibleSeqs.slice(i, i + CONVERSION_BATCH_LIMIT)
      try {
        const items = await fetchConversions(roomId, chunk)
        if (scope !== currentScope()) return false
        applyRoomConversions(roomId, chunk, items)
      } catch (err) {
        const failure = err as { status?: number; response?: { status?: number } }
        const status = failure?.response?.status ?? failure?.status
        if (status === 404 || status === 405 || status === 501) return false
        // 实时事件拉取失败时交由后续 ETag 轮询兜底。
        return false
      }
    }
    return true
  }

  async function syncOrcaConversion(
    room: Pick<Room, 'id' | 'joinedSeq'>,
    seqs: number[],
    targetId: string,
    botName: string,
    status: OrcaConversionStatus = 'succeeded',
  ): Promise<{ synced: boolean; degraded: boolean; invalid?: boolean }> {
    const scope = currentScope()
    const cleanSeqs = [...new Set(seqs.filter((seq) => Number.isInteger(seq) && seq > 0))].sort((a, b) => a - b)
    if (!scope || !cleanSeqs.length) return { synced: false, degraded: true }
    const res = await recordOrcaConversion({
      roomId: room.id,
      seqs: cleanSeqs,
      targetId,
      botName,
      status,
    })
    if (scope !== currentScope()) return { synced: res.synced, degraded: res.degraded, invalid: res.invalid }
    if (res.invalid) {
      resolveOptimisticConversions(room.id, room.joinedSeq, cleanSeqs, 'orca', targetId)
      return { synced: false, degraded: false, invalid: true }
    }
    if (res.degraded) return { synced: false, degraded: true }
    if (!res.synced) return { synced: false, degraded: false }
    if (res.conversions?.length) {
      applyRoomConversions(room.id, cleanSeqs, res.conversions)
    } else {
      await refreshRoomConversions(room.id, cleanSeqs)
    }
    if (scope === currentScope()) {
      resolveOptimisticConversions(room.id, room.joinedSeq, cleanSeqs, 'orca', targetId)
      notifyPeerConversionsChanged(room.id, cleanSeqs)
    }
    return { synced: true, degraded: false }
  }

  async function syncTodoConversion(
    room: Pick<Room, 'id' | 'joinedSeq'>,
    seqs: number[],
    taskId: string,
    waitForDesktopSync: boolean,
  ): Promise<boolean> {
    const scope = currentScope()
    const cleanSeqs = [...new Set(seqs.filter((seq) => Number.isInteger(seq) && seq > 0))].sort((a, b) => a - b)
    if (!scope || !cleanSeqs.length) return false
    if (waitForDesktopSync && typeof window !== 'undefined' && typeof window.waoDesktop?.sync === 'function') {
      await window.waoDesktop.sync('conversion').catch(() => {})
      if (scope !== currentScope()) return false
    }
    try {
      const updated = await recordConversionsBatch(room.id, { seqs: cleanSeqs, kind: 'todo', targetId: taskId })
      if (scope !== currentScope()) return false
      resolveOptimisticConversions(room.id, room.joinedSeq, cleanSeqs, 'todo', taskId)
      applyRoomConversions(room.id, cleanSeqs, updated)
      notifyPeerConversionsChanged(room.id, cleanSeqs)
      return true
    } catch (err) {
      console.debug('[chat-conversions] todo conversion deferred:', err)
      return false
    }
  }

  async function syncNoteConversion(
    room: Pick<Room, 'id' | 'joinedSeq'>,
    seqs: number[],
    docId: string,
    waitForDesktopSync: boolean,
  ): Promise<boolean> {
    const scope = currentScope()
    const cleanSeqs = [...new Set(seqs.filter((seq) => Number.isInteger(seq) && seq > 0))].sort((a, b) => a - b)
    if (!scope || !cleanSeqs.length) return false
    if (waitForDesktopSync && typeof window !== 'undefined' && typeof window.waoDesktop?.sync === 'function') {
      await window.waoDesktop.sync('conversion').catch(() => {})
      if (scope !== currentScope()) return false
    }
    await refreshRoomConversions(room.id, cleanSeqs)
    if (scope !== currentScope()) return false
    const stillPending = pendingOptimisticForRoom(room.id, room.joinedSeq).some(
      (rec) => rec.kind === 'note' && rec.targetId === docId && cleanSeqs.includes(rec.seq),
    )
    if (!stillPending) {
      notifyPeerConversionsChanged(room.id, cleanSeqs)
      return true
    }
    try {
      const updated = await recordConversionsBatch(room.id, { seqs: cleanSeqs, kind: 'note', targetId: docId })
      if (scope !== currentScope()) return false
      resolveOptimisticConversions(room.id, room.joinedSeq, cleanSeqs, 'note', docId)
      applyRoomConversions(room.id, cleanSeqs, updated)
      notifyPeerConversionsChanged(room.id, cleanSeqs)
      return true
    } catch (err) {
      console.debug('[chat-conversions] note conversion deferred:', err)
      return false
    }
  }

  function typingKey(roomId: string, memberId: string): string {
    return `${roomId}\0${memberId}`
  }

  function resolveTypingMemberName(roomId: string, memberId: string, fallback?: string): string {
    const cleaned = fallback?.trim()
    if (cleaned) return cleaned
    const person = state.value.people.find((p) => p.roomId === roomId && p.memberId === memberId)
    return person?.name?.trim() || memberId
  }

  function clearMemberTyping(roomId: string, memberId: string) {
    if (!roomId || !memberId) return
    const key = typingKey(roomId, memberId)
    const timer = typingTimers.get(key)
    if (timer !== undefined) {
      clearTimeout(timer)
      typingTimers.delete(key)
    }
    typingReceivedAt.delete(key)
    const existing = typingByRoom.value[roomId]
    if (!existing?.length) return
    const nextList = existing.filter((item) => item.memberId !== memberId)
    if (nextList.length === existing.length) return
    const nextMap = { ...typingByRoom.value }
    if (nextList.length) nextMap[roomId] = nextList
    else delete nextMap[roomId]
    typingByRoom.value = nextMap
  }

  function clearAllTyping() {
    for (const timer of typingTimers.values()) clearTimeout(timer)
    typingTimers.clear()
    typingReceivedAt.clear()
    if (Object.keys(typingByRoom.value).length) {
      typingByRoom.value = {}
    }
  }

  function upsertTypingMember(roomId: string, item: TypingMember, receivedAt = Date.now()) {
    if (!roomId || !item.memberId || item.memberId === session.userId) return
    const key = typingKey(roomId, item.memberId)
    const prevTimer = typingTimers.get(key)
    if (prevTimer !== undefined) clearTimeout(prevTimer)
    typingReceivedAt.set(key, receivedAt)
    const memberName = resolveTypingMemberName(roomId, item.memberId, item.memberName)
    const entry: TypingMember = {
      memberId: item.memberId,
      memberName,
      expiresAt: item.expiresAt,
    }
    const existing = typingByRoom.value[roomId] ?? []
    const idx = existing.findIndex((t) => t.memberId === item.memberId)
    const prev = idx >= 0 ? existing[idx] : undefined
    if (!prev || prev.memberName !== memberName) {
      const nextList = idx >= 0
        ? existing.map((t, i) => (i === idx ? entry : t))
        : [...existing, entry]
      typingByRoom.value = { ...typingByRoom.value, [roomId]: nextList }
    }
    const timer = setTimeout(() => {
      typingTimers.delete(key)
      clearMemberTyping(roomId, item.memberId)
    }, TYPING_LOCAL_EXPIRY_MS)
    typingTimers.set(key, timer)
  }

  function applyTypingEvent(event: TypingEvent) {
    if (!event.roomId || !event.memberId) return
    if (event.memberId === session.userId) return
    if (!event.typing) {
      clearMemberTyping(event.roomId, event.memberId)
      return
    }
    upsertTypingMember(event.roomId, {
      memberId: event.memberId,
      memberName: event.memberName,
      expiresAt: event.expiresAt,
    })
  }

  function applyRoomTypingSnapshot(roomId: string, typers: TypingMember[]) {
    if (!roomId) return
    const filtered = typers.filter((item) => item.memberId && item.memberId !== session.userId)
    const nextIds = new Set(filtered.map((item) => item.memberId))
    const existing = typingByRoom.value[roomId] ?? []
    for (const prev of existing) {
      if (!nextIds.has(prev.memberId)) {
        clearMemberTyping(roomId, prev.memberId)
      }
    }
    const now = Date.now()
    for (const item of filtered) {
      upsertTypingMember(roomId, item, now)
    }
  }

  function hydrateTypingFromInbox(
    snapshot: Record<string, TypingMember[]> | undefined,
    requestStartedAt: number,
  ) {
    if (!snapshot || typeof snapshot !== 'object') return
    const now = Date.now()
    const seen = new Set<string>()
    for (const [roomId, list] of Object.entries(snapshot)) {
      if (!roomId || !Array.isArray(list)) continue
      for (const item of list) {
        if (!item?.memberId || item.memberId === session.userId) continue
        seen.add(typingKey(roomId, item.memberId))
        upsertTypingMember(roomId, item, now)
      }
    }
    for (const [roomId, list] of Object.entries(typingByRoom.value)) {
      for (const item of list) {
        const key = typingKey(roomId, item.memberId)
        if (seen.has(key)) continue
        const lastReceived = typingReceivedAt.get(key) ?? 0
        if (lastReceived < requestStartedAt) {
          clearMemberTyping(roomId, item.memberId)
        }
      }
    }
  }

  function typingForRoom(roomId: string): TypingMember[] {
    const list = typingByRoom.value[roomId]
    if (!list?.length) return []
    return list.filter((item) => item.memberId !== session.userId)
  }

  function clearRooms() {
    expirePresence()
    clearAllTyping()
    closeConversionEvents?.()
    closeConversionEvents = undefined
    stopCrossWindowConversions?.()
    stopCrossWindowConversions = undefined
    conversionSignal.value = null
    conversionRefreshHint.value = null
    messageRefreshHint.value = null
    messageDeleteSignal.value = null
    threadMessageHint.value = null
    threadSummaryHint.value = null
    threadReadHint.value = null
    threadOrganizedHint.value = null
    ++optimisticVersion
    recent.clear()
    viewportStates.clear()
    latestPageRequests.clear()
    confirmedRecalls.clear()
    optimisticConversions.value = []
    lastSavedPageSignatures.clear()
    pendingReads.clear()
    readRequests.clear()
    state.value = { rooms: [], threads: [], people: [], calls: [], urgent: [] }
    ready.value = false
    lastAppliedInboxSignature = ''
  }

  async function displayAvatar(scope: string, rawUrl: string, blob: Blob) {
    if (!blob.size || blob.size > MAX_AVATAR_BYTES) return
    let url: string
    if (usesNativeChatScheme()) {
      // Validate the raster bytes before displaying a cached or generic-type bridge response.
      const signature = await new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result as ArrayBuffer)
        reader.onerror = () => reject(reader.error)
        reader.readAsArrayBuffer(blob.slice(0, 8))
      })
      if (detectImageMime(new Uint8Array(signature)) !== 'image/png') return
      url = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(new Blob([blob], { type: 'image/png' }))
      })
    } else {
      if (typeof URL?.createObjectURL !== 'function') return
      url = URL.createObjectURL(blob)
    }
    if (scope === currentScope() && !avatarUrls.has(rawUrl)) {
      avatarUrls.set(rawUrl, url)
    } else if (url.startsWith('blob:')) revokeUrlSafe(url)
  }

  async function ensureAvatar(rawUrl: string) {
    const scope = currentScope()
    if (
      !scope ||
      !rawUrl.startsWith('/api/conversations/') ||
      avatarUrls.has(rawUrl) ||
      loadingAvatars.has(rawUrl) ||
      !(canFetchAssets() || usesNativeChatScheme())
    ) return
    loadingAvatars.add(rawUrl)
    try {
      const response = await fetch(rawUrl, { credentials: 'same-origin' })
      if (!response.ok || scope !== currentScope()) return
      const contentType = response.headers?.get?.('content-type') || ''
      if (!usesNativeChatScheme() && contentType && !contentType.toLowerCase().startsWith('image/')) return
      const blob = await response.blob()
      if (
        scope !== currentScope() ||
        !blob ||
        blob.size <= 0 ||
        blob.size > MAX_AVATAR_BYTES ||
        (!usesNativeChatScheme() && blob.type && !blob.type.toLowerCase().startsWith('image/'))
      ) return
      if (!avatarUrls.has(rawUrl)) await displayAvatar(scope, rawUrl, blob)
      if (scope === currentScope() && avatarUrls.has(rawUrl)) void saveAvatarCache(scope, rawUrl, blob)
    } catch {
      /* 头像预热失败时保持原始 URL 展示。 */
    } finally {
      loadingAvatars.delete(rawUrl)
    }
  }

  function resolveAvatar(rawUrl?: string): string | undefined {
    if (!rawUrl) return undefined
    const cached = avatarUrls.get(rawUrl)
    if (cached) return cached
    void ensureAvatar(rawUrl)
    return rawUrl
  }

  function warmAvatars(value: Inbox) {
    if (!currentScope() || !(canFetchAssets() || usesNativeChatScheme())) return
    const urls = new Set<string>()
    for (const person of value.people) {
      if (person.avatarVersion && person.avatarVersion > 0) {
        urls.add(avatarUrl(person.memberId, person.avatarVersion))
      }
    }
    for (const room of value.rooms) {
      if (!room.direct && room.avatarVersion && room.avatarVersion > 0) {
        urls.add(profileAvatar(room.id, room.avatarVersion))
      }
    }
    const queue = [...urls].filter((url) => !avatarUrls.has(url) && !loadingAvatars.has(url))
    if (!queue.length) return
    const workerCount = Math.min(AVATAR_CONCURRENCY, queue.length)
    for (let i = 0; i < workerCount; i++) {
      void (async () => {
        while (queue.length && currentScope()) {
          const next = queue.shift()
          if (next) await ensureAvatar(next)
        }
      })()
    }
  }

  async function prefetchRecent(value: Inbox, scope: string) {
    if (!scope || scope !== currentScope()) return
    let lastRoomId: string | null = null
    try {
      lastRoomId = session.userId ? localStorage.getItem('wao.im.' + session.userId + '.last') : null
    } catch {
      lastRoomId = null
    }
    const score = (room: Room) =>
      (room.id === lastRoomId ? 2 : 0) + (room.unread > 0 || room.manualUnread ? 1 : 0)
    const candidates = value.rooms
      .filter((room) => !room.completed && (room.lastSeq > 0 || (recentPage(room)?.lastSeq ?? 0) > room.joinedSeq))
      .slice()
      .sort((a, b) => score(b) - score(a))
      .slice(0, PREFETCH_CANDIDATES)
      .filter((room) => {
        const cached = recentPage(room)
        return (!cached || cached.lastSeq !== room.lastSeq) && !prefetching.has(room.id)
      })
      .slice(0, PREFETCH_BATCH_LIMIT)
    if (!candidates.length) return
    const queue = [...candidates]
    const workers = Array.from({ length: Math.min(PREFETCH_CONCURRENCY, queue.length) }, async () => {
      while (queue.length) {
        if (scope !== currentScope()) return
        const room = queue.shift()
        if (!room || prefetching.has(room.id)) continue
        prefetching.add(room.id)
        try {
          const page = await fetchLatestPage(room)
          if (scope !== currentScope()) return
          const currentRoom = state.value.rooms.find(
            (item) => item.id === room.id && item.joinedSeq === room.joinedSeq,
          )
          if (currentRoom) rememberPage(currentRoom, page)
        } catch (e) {
          if (scope !== currentScope()) return
          const failure = e as { status?: number; response?: { status?: number } }
          const status = failure?.status ?? failure?.response?.status
          if (status === 403 || status === 404) forgetPage(room.id)
        } finally {
          prefetching.delete(room.id)
        }
      }
    })
    await Promise.all(workers)
  }

  async function hydrate(scope: string, key: number) {
    const cached = await loadConversationCache(scope)
    if (scope !== currentScope()) return
    let needsRefresh = false
    if (cached.inbox && request === key && !ready.value) {
      const { inbox: normalized, strippedTopics } = normalizeInbox({ ...cached.inbox, calls: [], urgent: [] })
      state.value = normalized
      ready.value = true
      lastSavedInboxSignature = inboxSignature(state.value)
      lastAppliedInboxSignature = inboxFullSignature(state.value)
      if (strippedTopics) {
        needsRefresh = true
        void saveInboxCache(scope, normalized)
      }
    }
    const knownRooms = state.value.rooms.length
      ? state.value.rooms
      : (cached.inbox?.rooms.filter((r) => !isLegacyTopicRoom(r)) ?? [])
    const validJoined = new Map(knownRooms.map((r) => [r.id, r.joinedSeq]))
    for (const entry of cached.pages) {
      if (validJoined.get(entry.roomId) !== entry.joinedSeq) continue
      if (recent.has(entry.roomId)) continue
      const { page: cleanPage, stripped } = stripLegacyTopicConversions(entry.page)
      if (stripped) needsRefresh = true
      recent.set(entry.roomId, {
        joinedSeq: entry.joinedSeq,
        lastSeq: entry.lastSeq,
        page: cleanPage,
        fetchedAt: entry.fetchedAt,
      })
      lastSavedPageSignatures.set(entry.roomId, JSON.stringify([entry.joinedSeq, pageSignature(cleanPage)]))
      if (recent.size > MAX_RECENT_PAGES) recent.delete(recent.keys().next().value!)
    }
    if (needsRefresh) {
      clearInboxEtag(scope)
      clearRoomMessageEtags(scope)
      void pruneRoomPages(scope, validJoined)
      void refresh()
    }
    await Promise.allSettled(
      cached.avatars.filter(item => !avatarUrls.has(item.url))
        .map(item => displayAvatar(scope, item.url, item.blob)),
    )
    // 聊天图片改为按打开房间按需加载，不再在启动 hydrate 阶段预建整房 ObjectURL。
  }

  watch(
    [() => session.account?.accountId, () => session.userId, () => session.recoveryRequired],
    ([, , recovery], oldValues) => {
      const [prevAccount, prevUser] = oldValues ?? []
      ++request
      clearRooms()
      clearAvatars()
      clearChatImages()
      prefetching.clear()
      error.value = ''
      lastSavedInboxSignature = ''
      lastAppliedInboxSignature = ''
      if (prevAccount && prevUser) {
        clearConversationEtags(JSON.stringify([prevAccount, prevUser]))
      }
      if (recovery && prevAccount && prevUser) {
        const prevScope = JSON.stringify([prevAccount, prevUser])
        clearOptimisticConversions(prevScope)
        if (typeof window !== 'undefined' && window.waoChatConversions) {
          void window.waoChatConversions({ scope: prevScope, op: 'clear', notify: true }).catch(() => {})
        }
        void clearConversationCache(prevScope)
      }
      const scope = currentScope()
      if (scope) {
        optimisticConversions.value = loadOptimisticConversions(scope)
        void syncOptimisticConversionsFromBridge(true)
        if (typeof window !== 'undefined') {
          const onBridgeNotice = (event: Event) => {
            if (scope !== currentScope()) return
            const detail = (event as CustomEvent<{ roomId?: unknown; seqs?: unknown } | null>).detail
            handlePeerConversionNotice(detail)
          }
          const optKey = optimisticConversionsStorageKey(scope)
          const sigKey = conversionSignalKey(scope)
          const onStorageEvent = (event: StorageEvent) => {
            if (scope !== currentScope()) return
            if (event.key === optKey) {
              ++optimisticVersion
              optimisticConversions.value = loadOptimisticConversions(scope)
            } else if (event.key === sigKey && event.newValue) {
              try {
                const parsed = JSON.parse(event.newValue) as { roomId?: unknown; seqs?: unknown }
                handlePeerConversionNotice(parsed)
              } catch {
                /* 忽略损坏的同源广播。 */
              }
            }
          }
          const onWakeSync = () => {
            if (scope !== currentScope()) return
            clearInboxEtag(scope)
            void refresh()
          }
          window.addEventListener('wao-chat-conversions-changed', onBridgeNotice)
          window.addEventListener('storage', onStorageEvent)
          window.addEventListener(PRESENCE_WAKE_EVENT, onWakeSync)
          stopCrossWindowConversions = () => {
            window.removeEventListener('wao-chat-conversions-changed', onBridgeNotice)
            window.removeEventListener('storage', onStorageEvent)
            window.removeEventListener(PRESENCE_WAKE_EVENT, onWakeSync)
          }
        }
        void hydrate(scope, request)
        if (!usesNativeChatScheme()) {
          closeConversionEvents = connectConversationEvents(
            ({ roomId, seqs }) => {
              if (scope === currentScope()) void refreshRoomConversions(roomId, seqs)
            },
            () => {
              if (scope !== currentScope()) return
              // 保留 304 ETag 缓存，避免 SSE 断线重连后自毁缓存引发全量重拉。
              conversionRefreshHint.value = { roomId: '', seqs: [], tick: ++conversionHintTick }
              void refresh()
            },
            {
              onMessagesDeleted: ({ roomId, seqs }) => {
                if (scope !== currentScope()) return
                applyDeletedMessages(roomId, seqs)
                void refresh()
              },
              onMessageUpdated: ({ roomId, seqs, action }) => {
                if (scope !== currentScope()) return
                if (action === 'deleted') return
                clearInboxEtag(scope)
                clearRoomMessageEtags(scope, roomId)
                messageRefreshHint.value = { roomId, seqs, tick: ++messageHintTick }
              },
              onThreadMessage: (event) => {
                if (scope !== currentScope()) return
                // 严格隔离：仅推送给已打开的分支抽屉，绝不写入主聊消息流。
                threadMessageHint.value = { ...event, tick: ++threadMessageTick }
              },
              onThreadSummary: (event) => {
                if (scope !== currentScope()) return
                clearInboxEtag(scope)
                clearRoomMessageEtags(scope, event.roomId)
                applyThreadSummaryToCache(event.roomId, event.rootSeq, event.threadSummary)
                applyThreadSummaryToInbox(event)
                threadSummaryHint.value = { ...event, tick: ++threadSummaryTick }
              },
              onThreadRead: (event) => {
                if (scope !== currentScope()) return
                clearInboxEtag(scope)
                applyThreadReadToInbox(event)
                threadReadHint.value = { ...event, tick: ++threadReadTick }
              },
              onThreadOrganized: (event) => {
                if (scope !== currentScope()) return
                clearInboxEtag(scope)
                applyThreadOrganizedToInbox(event)
                threadOrganizedHint.value = { ...event, tick: ++threadOrganizedTick }
              },
              onPresenceChanged: (event) => {
                if (scope !== currentScope()) return
                applyPresenceEvent(event)
              },
              onDirectMedia: (event) => {
                if (scope !== currentScope()) return
                dispatchDirectMediaEvent(event)
              },
              onTyping: (event) => {
                if (scope !== currentScope()) return
                applyTypingEvent(event)
              },
            },
          )
        }
      }
    },
    { immediate: true, flush: 'sync' },
  )

  async function refresh() {
    const key = ++request
    const scope = currentScope()
    if (!session.userId || session.recoveryRequired) return
    const refreshStartedAt = Date.now()
    try {
      const raw = await withConversationEtag(
        scope,
        ready.value ? 'conditional' : 'capture',
        () => inbox(),
      )
      if (request !== key) return
      if ((raw as unknown) === NOT_MODIFIED) {
        clearTimeout(expiry)
        presenceFresh.value = true
        expiry = setTimeout(expirePresence, 60_000)
        ready.value = true
        error.value = ''
        return
      }
      let inboxCandidate: Inbox = raw
      if (raw.typingByRoom !== undefined) {
        hydrateTypingFromInbox(raw.typingByRoom, refreshStartedAt)
        const { typingByRoom: _transientTyping, ...rawWithoutTyping } = raw
        inboxCandidate = rawWithoutTyping
      }
      const { inbox: value } = normalizeInbox(inboxCandidate)
      const fullSignature = inboxFullSignature(value)
      if (ready.value && fullSignature === lastAppliedInboxSignature) {
        clearTimeout(expiry)
        presenceFresh.value = true
        expiry = setTimeout(expirePresence, 60_000)
        error.value = ''
        return
      }
      const validJoinedSeqs = new Map(value.rooms.map((r) => [r.id, r.joinedSeq]))
      for (const [id, entry] of recent) {
        if (validJoinedSeqs.get(id) !== entry.joinedSeq) {
          recent.delete(id)
          lastSavedPageSignatures.delete(id)
          if (scope) clearRoomMessageEtags(scope, id)
        }
      }
      for (const [id, entry] of viewportStates) {
        if (validJoinedSeqs.get(id) !== entry.joinedSeq) {
          viewportStates.delete(id)
        }
      }
      const prevOptimistic = optimisticConversions.value
      const filteredOptimistic = prevOptimistic.filter(
        (rec) => validJoinedSeqs.get(rec.roomId) === rec.joinedSeq,
      )
      if (filteredOptimistic.length !== prevOptimistic.length) {
        const stalePairs = new Map<string, { roomId: string; joinedSeq: number }>()
        for (const rec of prevOptimistic) {
          if (validJoinedSeqs.get(rec.roomId) !== rec.joinedSeq) {
            stalePairs.set(`${rec.roomId}:${rec.joinedSeq}`, {
              roomId: rec.roomId,
              joinedSeq: rec.joinedSeq,
            })
          }
        }
        ++optimisticVersion
        updateOptimisticConversions(filteredOptimistic)
        if (scope) {
          for (const pair of stalePairs.values()) {
            void enqueueOptimisticBridge(scope, () =>
              window.waoChatConversions!({
                scope,
                op: 'remove',
                notify: false,
                roomId: pair.roomId,
                joinedSeq: pair.joinedSeq,
              }),
            )
          }
        }
      }
      for (const url of imageUrls.keys()) {
        const parsed = parseChatFileUrl(url)
        if (!parsed) continue
        const joinedSeq = validJoinedSeqs.get(parsed.roomId)
        if (joinedSeq === undefined || parsed.seq <= joinedSeq) {
          const objectUrl = imageUrls.get(url)
          imageUrls.delete(url)
          imageUrlLastUsed.delete(url)
          imageFallback.delete(url)
          revokeUrlSafe(objectUrl)
        }
      }
      state.value = value
      lastAppliedInboxSignature = fullSignature
      clearTimeout(expiry)
      presenceFresh.value = true
      expiry = setTimeout(expirePresence, 60_000)
      ready.value = true
      error.value = ''
      if (scope && scope === currentScope()) {
        const signature = inboxSignature(value)
        if (signature !== lastSavedInboxSignature) {
          lastSavedInboxSignature = signature
          void pruneRoomPages(scope, validJoinedSeqs)
          void saveInboxCache(scope, value)
          warmAvatars(value)
          void prefetchRecent(value, scope)
        }
      }
    } catch (e) {
      if (request !== key) return
      const failure = e as { status?: number; response?: { status?: number } }
      const status = failure?.status ?? failure?.response?.status
      if (status === 401 || status === 403) {
        clearRooms()
        clearAvatars()
        clearChatImages()
        prefetching.clear()
        lastSavedInboxSignature = ''
        lastAppliedInboxSignature = ''
        if (scope) {
          clearConversationEtags(scope)
          void clearConversationCache(scope)
        }
      }
      error.value = e instanceof Error ? e.message : '连接失败'
    }
  }

  const receiptKey = () => JSON.stringify(['wao.im.read', session.account?.accountId, session.userId])
  function receiptConfirmed() {
    try {
      localStorage.setItem(receiptKey(), crypto.randomUUID())
    } catch { /* Background polling also picks up confirmed reads. */ }
    if (typeof window !== 'undefined' && window.location?.protocol === 'waochat:') {
      void fetch('/_wao_bridge/receipt_confirmed', { method: 'POST' }).catch(() => {})
    }
    void refresh()
  }
  function stageRoomRead(target: RoomReadTarget) {
    const scope = currentScope()
    const staged = { ...target }
    pendingReads.add(staged)
    const cancel = () => { pendingReads.delete(staged) }
    async function writeReceipt() {
      const room = state.value.rooms.find(
        (item) => item.id === target.id && item.joinedSeq === target.joinedSeq,
      )
      if (target.manual && room?.manualUnread) {
        await organizeRoom(target.id, { unread: false })
      } else if (target.through > (room?.readSeq ?? 0)) {
        await read(target.id, target.through)
      } else {
        return
      }
      if (!pendingReads.has(staged) || scope !== currentScope()) return
      clearInboxEtag(scope)
      state.value = {
        ...state.value,
        rooms: state.value.rooms.map((item) => applyRoomRead(item, target)),
      }
      lastAppliedInboxSignature = inboxFullSignature(state.value)
      receiptConfirmed()
    }
    function commit() {
      if (!pendingReads.has(staged) || scope !== currentScope()) return Promise.resolve()
      const existing = readRequests.get(staged)
      if (existing) return existing
      const request = writeReceipt().finally(() => {
        cancel()
        readRequests.delete(staged)
      })
      readRequests.set(staged, request)
      return request
    }
    return { commit, cancel }
  }

  function confirmRoomRead(target: RoomReadTarget) {
    for (const [current, request] of readRequests) {
      if (current.id === target.id && current.joinedSeq === target.joinedSeq &&
          current.through >= target.through && (!target.manual || current.manual)) {
        return request
      }
    }
    return stageRoomRead(target).commit()
  }

  function reportRoomReadFailure(target: RoomReadTarget) {
    const scope = currentScope()
    toast('已读状态同步失败', 'ri-error-warning-line', {
      action: {
        label: '重试',
        run: () => scope === currentScope() ? confirmRoomRead(target) : undefined,
      },
    })
  }

  function markRoomRead(room: Room) {
    const target = roomReadTarget(room)
    const scope = currentScope()
    void confirmRoomRead(target).catch(() => {
      if (scope === currentScope()) reportRoomReadFailure(target)
    })
  }

  async function confirmUrgent(room: string, seq: number) {
    const scope = receiptKey()
    await acknowledgeUrgent(room, seq)
    if (scope !== receiptKey()) return
    clearInboxEtag(currentScope())
    state.value = { ...state.value, urgent: state.value.urgent?.filter(item => item.roomId !== room || item.seq !== seq) }
    lastAppliedInboxSignature = inboxFullSignature(state.value)
    receiptConfirmed()
  }

  const threads = computed<ThreadInboxItem[]>(() => state.value.threads ?? [])

  function patchThreadInboxItem(
    roomId: string,
    rootSeq: number,
    updater: (item: ThreadInboxItem) => ThreadInboxItem,
  ) {
    const list = state.value.threads
    if (!list?.length) return
    let changed = false
    const nextThreads = list.map((item) => {
      if (item.roomId !== roomId || item.rootSeq !== rootSeq) return item
      const updated = updater(item)
      if (updated !== item) changed = true
      return updated
    })
    if (!changed) return
    state.value = { ...state.value, threads: nextThreads }
    lastAppliedInboxSignature = inboxFullSignature(state.value)
  }

  function applyThreadSummaryToInbox(event: ThreadSummaryEvent) {
    const summary = event.threadSummary
    const hasTitle = Object.prototype.hasOwnProperty.call(event, 'title')
    patchThreadInboxItem(event.roomId, event.rootSeq, (item) => ({
      ...item,
      ...(hasTitle ? { title: event.title ?? null } : {}),
      ...(summary
        ? {
            replyCount: summary.replyCount,
            generating: Boolean(summary.generating),
            ...(typeof summary.latestSeq === 'number' && summary.latestSeq > 0
              ? { lastSeq: Math.max(item.lastSeq, summary.latestSeq) }
              : {}),
            ...(typeof summary.unread === 'number' ? { unread: Math.max(0, summary.unread) } : {}),
            ...(typeof summary.completed === 'boolean' ? { completed: summary.completed } : {}),
            ...(typeof summary.archived === 'boolean' ? { archived: summary.archived } : {}),
          }
        : {}),
    }))
  }

  function applyThreadReadToInbox(event: ThreadReadEvent) {
    if (event.memberId !== session.userId) return
    patchThreadInboxItem(event.roomId, event.rootSeq, (item) => {
      const readSeq = Math.max(item.readSeq, event.readSeq)
      const covered = readSeq >= item.lastSeq
      return {
        ...item,
        readSeq,
        manualUnread: false,
        unread: covered ? 0 : item.unread,
      }
    })
  }

  function applyThreadOrganizedToInbox(event: ThreadOrganizedEvent) {
    if (event.memberId !== session.userId) return
    patchThreadInboxItem(event.roomId, event.rootSeq, (item) => {
      const readSeq = Math.max(item.readSeq, event.readSeq)
      return {
        ...item,
        completed: event.completed,
        archived: event.archived,
        pinned: event.pinned,
        muted: event.muted,
        flagged: event.flagged,
        manualUnread: event.manualUnread,
        readSeq,
        unread: readSeq >= item.lastSeq ? 0 : item.unread,
      }
    })
  }

  async function markThreadRead(roomId: string, rootSeq: number, seq: number) {
    if (!roomId || !(rootSeq > 0) || !(seq > 0)) return
    const scope = currentScope()
    await apiMarkThreadRead(roomId, rootSeq, seq)
    if (scope !== currentScope()) return
    clearInboxEtag(scope)
    patchThreadInboxItem(roomId, rootSeq, (item) => {
      const readSeq = Math.max(item.readSeq, seq)
      return {
        ...item,
        readSeq,
        manualUnread: false,
        unread: readSeq >= item.lastSeq ? 0 : item.unread,
      }
    })
  }

  async function organizeThread(roomId: string, rootSeq: number, patch: ThreadOrganizationPatch) {
    if (!roomId || !(rootSeq > 0)) return
    const scope = currentScope()
    await apiOrganizeThread(roomId, rootSeq, patch)
    if (scope !== currentScope()) return
    clearInboxEtag(scope)
    patchThreadInboxItem(roomId, rootSeq, (item) => {
      const completingOrArchiving = Boolean(patch.completed || patch.archived)
      const readSeq = completingOrArchiving ? Math.max(item.readSeq, item.lastSeq) : item.readSeq
      return {
        ...item,
        ...(patch.completed !== undefined ? { completed: patch.completed } : {}),
        ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
        ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
        ...(patch.muted !== undefined ? { muted: patch.muted } : {}),
        ...(patch.flagged !== undefined ? { flagged: patch.flagged } : {}),
        ...(patch.unread !== undefined
          ? { manualUnread: patch.unread, unread: patch.unread ? item.unread : 0 }
          : {}),
        ...(completingOrArchiving ? { readSeq, manualUnread: false, unread: 0 } : {}),
      }
    })
  }

  async function updateThreadMeta(roomId: string, rootSeq: number, title: string | null) {
    if (!roomId || !(rootSeq > 0)) return
    const scope = currentScope()
    const trimmed = title === null ? null : title.trim()
    const normalized = trimmed ? trimmed : null
    await apiUpdateThreadMeta(roomId, rootSeq, { title: normalized })
    if (scope !== currentScope()) return
    clearInboxEtag(scope)
    patchThreadInboxItem(roomId, rootSeq, (item) => ({
      ...item,
      title: normalized,
    }))
  }

  function applyThreadSummaryToCache(roomId: string, rootSeq: number, summary: ThreadSummary | null) {
    const entry = recent.get(roomId)
    if (!entry) return
    let changed = false
    const normalized = summary && (summary.replyCount > 0 || summary.generating) ? summary : null
    const nextMessages = entry.page.messages.map((msg) => {
      if (msg.seq !== rootSeq) return msg
      changed = true
      return { ...msg, threadSummary: normalized }
    })
    if (!changed) return
    recent.set(roomId, { ...entry, page: { ...entry.page, messages: nextMessages } })
  }

  return {
    state,
    presenceFresh,
    presenceFor,
    presenceDetailFor,
    applyPresenceEvent,
    typingByRoom,
    typingForRoom,
    applyTypingEvent,
    applyRoomTypingSnapshot,
    hydrateTypingFromInbox,
    clearMemberTyping,
    clearAllTyping,
    ready,
    error,
    refresh,
    confirmUrgent,
    confirmRecall,
    applyRecalls,
    recalledText,
    deleteMessages,
    applyDeletedMessages,
    conversionSignal,
    conversionRefreshHint,
    messageRefreshHint,
    messageDeleteSignal,
    threadMessageHint,
    threadSummaryHint,
    threadReadHint,
    threadOrganizedHint,
    threads,
    markThreadRead,
    organizeThread,
    updateThreadMeta,
    applyThreadSummaryToCache,
    optimisticConversions,
    syncOptimisticConversionsFromBridge,
    notifyPeerConversionsChanged,
    stageOptimisticConversions,
    resolveOptimisticConversions,
    reconcileOptimisticWithServer,
    clearOptimisticForSeq,
    effectiveConversionsFor,
    pendingOptimisticForRoom,
    applyRoomConversions,
    refreshRoomConversions,
    syncOrcaConversion,
    syncTodoConversion,
    syncNoteConversion,
    unread,
    unreadTarget,
    visibleRooms,
    stageRoomRead,
    confirmRoomRead,
    markRoomRead,
    reportRoomReadFailure,
    recentPage,
    getRoomViewport,
    saveRoomViewport,
    clearRoomViewport,
    fetchLatestPage,
    rememberPage,
    forgetPage,
    roomPreview,
    receiptKey,
    receiptConfirmed,
    resolveAvatar,
    chatImageCacheEnabled,
    resolveChatImage,
    pinChatImage,
    unpinChatImage,
    readCachedChatImageBlob,
    seedChatImage,
    warmRoomImages,
    evictMessageImage,
    evictMessageImages,
    pruneChatImagesExcept,
  }
})
