import { defineStore } from 'pinia'
import { computed, ref, shallowReactive, watch } from 'vue'
import { useSessionStore } from './session'
import {
  acknowledgeUrgent,
  avatarUrl,
  inbox,
  messages as fetchMessages,
  profileAvatar,
  type Inbox,
  type Message,
  type Page,
  type Room,
} from '@/api/conversations'
import { chatImageType } from '@/utils/chatImage'
import {
  clearConversationCache,
  deletePageCache,
  loadConversationCache,
  pruneRoomPages,
  saveAvatarCache,
  saveInboxCache,
  savePageCache,
} from '@/utils/conversationCache'

const MAX_RECENT_PAGES = 20
const MAX_RECENT_RECALLS = 50
const MAX_AVATAR_BYTES = 512 * 1024
const PREFETCH_CANDIDATES = 5
const PREFETCH_BATCH_LIMIT = 3
const PREFETCH_CONCURRENCY = 2
const AVATAR_CONCURRENCY = 4

export function initialRoom(rooms: Room[], saved: string | null) {
  return rooms.find((r) => r.id === saved) ?? rooms.find((r) => r.direct) ?? rooms[0]
}

export function communicationQuickTarget(action: string, rooms: Room[]) {
  if (action !== 'tray-click' && action !== 'communication' && !action.startsWith('communication/')) return
  const room = action.split('/')[1] || rooms.find(r => (r.unread > 0 || r.manualUnread) && !r.muted)?.id
  if (action === 'tray-click' && !room) return
  return { path: '/communication', query: room ? { room } : {} }
}

interface RecentPageEntry {
  joinedSeq: number
  lastSeq: number
  page: Page
  fetchedAt: number
}

function inboxSignature(value: Inbox): string {
  return JSON.stringify([value.rooms, value.people, value.latestClientVersion ?? null])
}

function canFetchAssets(): boolean {
  if (typeof fetch !== 'function' || typeof URL?.createObjectURL !== 'function') return false
  if (typeof window === 'undefined') return false
  const { protocol, origin } = window.location ?? {}
  if (origin === 'null') return false
  return protocol === 'http:' || protocol === 'https:' || protocol === 'tauri:' || protocol === 'wao:'
}

export const useConversations = defineStore('conversations', () => {
  const session = useSessionStore()
  const state = ref<Inbox>({ rooms: [], people: [], calls: [] })
  const ready = ref(false),
    error = ref('')
  // 按房间保留最近一页消息，供切换房间或跨组件挂载时秒开复用。
  const recent = shallowReactive(new Map<string, RecentPageEntry>())
  const avatarUrls = shallowReactive(new Map<string, string>())
  const loadingAvatars = new Set<string>()
  const prefetching = new Set<string>()
  const confirmedRecalls = shallowReactive(new Map<string, { revision: number; body: string }>())
  let lastSavedInboxSignature = ''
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
    // Discard an inbox read started before the recall was committed.
    ++request
    state.value = {
      ...state.value,
      rooms: state.value.rooms.map(item => (
        item.id === room.id && item.joinedSeq === room.joinedSeq && item.lastSeq === message.seq
          ? { ...item, preview: '消息已撤回' }
          : item
      )),
    }
    void saveInboxCache(scope, state.value)
  }

  function rememberPage(room: Room, page: Page) {
    if (!state.value.rooms.some(r => r.id === room.id && r.joinedSeq === room.joinedSeq)) return
    page = applyRecalls(room, page)
    const lastSeq = Math.max(room.lastSeq ?? 0, page.messages[page.messages.length - 1]?.seq ?? 0)
    const fetchedAt = Date.now()
    recent.delete(room.id)
    recent.set(room.id, { joinedSeq: room.joinedSeq, lastSeq, page, fetchedAt })
    if (recent.size > MAX_RECENT_PAGES) recent.delete(recent.keys().next().value!)
    const scope = currentScope()
    if (scope) {
      void savePageCache(scope, room.id, { joinedSeq: room.joinedSeq, lastSeq, page, fetchedAt })
    }
  }

  function forgetPage(id: string) {
    recent.delete(id)
    const scope = currentScope()
    if (scope) void deletePageCache(scope, id)
  }

  function roomPreview(room: Room) {
    const messages = recentPage(room)?.page.messages
    const last = messages?.[messages.length - 1]
    if (last?.seq === room.lastSeq && !last.recalled && last.fileName && last.fileName === room.preview &&
        chatImageType(last.fileName, last.mediaType)) return last.body || '[图片]'
    return room.preview
  }

  const unread = computed(() => state.value.rooms.reduce((n, r) => n + (r.muted ? 0 : r.unread || Number(!!r.manualUnread)), 0))

  function clearAvatars() {
    if (typeof URL?.revokeObjectURL === 'function') {
      for (const objectUrl of avatarUrls.values()) {
        try {
          URL.revokeObjectURL(objectUrl)
        } catch {
          /* 忽略清理异常 */
        }
      }
    }
    avatarUrls.clear()
    loadingAvatars.clear()
  }

  function clearRooms() {
    recent.clear()
    confirmedRecalls.clear()
    state.value = { rooms: [], people: [], calls: [], urgent: [] }
    ready.value = false
  }

  async function ensureAvatar(rawUrl: string) {
    const scope = currentScope()
    if (
      !scope ||
      !rawUrl.startsWith('/api/conversations/') ||
      avatarUrls.has(rawUrl) ||
      loadingAvatars.has(rawUrl) ||
      !canFetchAssets()
    ) return
    loadingAvatars.add(rawUrl)
    try {
      const response = await fetch(rawUrl, { credentials: 'same-origin' })
      if (!response.ok || scope !== currentScope()) return
      const contentType = response.headers?.get?.('content-type') || ''
      if (contentType && !contentType.toLowerCase().startsWith('image/')) return
      const blob = await response.blob()
      if (
        scope !== currentScope() ||
        !blob ||
        blob.size <= 0 ||
        blob.size > MAX_AVATAR_BYTES ||
        (blob.type && !blob.type.toLowerCase().startsWith('image/'))
      ) return
      if (!avatarUrls.has(rawUrl)) {
        avatarUrls.set(rawUrl, URL.createObjectURL(blob))
      }
      void saveAvatarCache(scope, rawUrl, blob)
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
    if (!currentScope() || !canFetchAssets()) return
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
      .filter((room) => !room.completed && room.lastSeq > 0)
      .slice()
      .sort((a, b) => score(b) - score(a))
      .slice(0, PREFETCH_CANDIDATES)
      .filter((room) => {
        const cached = recentPage(room)
        return (!cached || cached.lastSeq < room.lastSeq) && !prefetching.has(room.id)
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
          const page = await fetchMessages(room.id)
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
    if (cached.inbox && request === key && !ready.value) {
      state.value = { ...cached.inbox, calls: [], urgent: [] }
      ready.value = true
      lastSavedInboxSignature = inboxSignature(state.value)
    }
    const knownRooms = state.value.rooms.length ? state.value.rooms : (cached.inbox?.rooms ?? [])
    const validJoined = new Map(knownRooms.map((r) => [r.id, r.joinedSeq]))
    for (const entry of cached.pages) {
      if (validJoined.get(entry.roomId) !== entry.joinedSeq) continue
      if (recent.has(entry.roomId)) continue
      recent.set(entry.roomId, {
        joinedSeq: entry.joinedSeq,
        lastSeq: entry.lastSeq,
        page: entry.page,
        fetchedAt: entry.fetchedAt,
      })
      if (recent.size > MAX_RECENT_PAGES) recent.delete(recent.keys().next().value!)
    }
    if (typeof URL?.createObjectURL === 'function') {
      for (const item of cached.avatars) {
        if (!avatarUrls.has(item.url)) {
          try {
            avatarUrls.set(item.url, URL.createObjectURL(item.blob))
          } catch {
            /* 忽略异常头像缓存 */
          }
        }
      }
    }
  }

  watch(
    [() => session.account?.accountId, () => session.userId, () => session.recoveryRequired],
    ([, , recovery], oldValues) => {
      const [prevAccount, prevUser] = oldValues ?? []
      ++request
      clearRooms()
      clearAvatars()
      prefetching.clear()
      error.value = ''
      lastSavedInboxSignature = ''
      if (recovery && prevAccount && prevUser) {
        void clearConversationCache(JSON.stringify([prevAccount, prevUser]))
      }
      const scope = currentScope()
      if (scope) void hydrate(scope, request)
    },
    { immediate: true, flush: 'sync' },
  )

  async function refresh() {
    const key = ++request
    const scope = currentScope()
    if (!session.userId || session.recoveryRequired) return
    try {
      const value = await inbox()
      if (request !== key) return
      const validJoinedSeqs = new Map(value.rooms.map((r) => [r.id, r.joinedSeq]))
      for (const [id, entry] of recent) {
        if (validJoinedSeqs.get(id) !== entry.joinedSeq) recent.delete(id)
      }
      state.value = value
      ready.value = true
      error.value = ''
      if (scope && scope === currentScope()) {
        void pruneRoomPages(scope, validJoinedSeqs)
        const signature = inboxSignature(value)
        if (signature !== lastSavedInboxSignature) {
          lastSavedInboxSignature = signature
          void saveInboxCache(scope, value)
        }
        warmAvatars(value)
        void prefetchRecent(value, scope)
      }
    } catch (e) {
      if (request !== key) return
      const failure = e as { status?: number; response?: { status?: number } }
      const status = failure?.status ?? failure?.response?.status
      if (status === 401 || status === 403) {
        clearRooms()
        clearAvatars()
        prefetching.clear()
        lastSavedInboxSignature = ''
        if (scope) void clearConversationCache(scope)
      }
      error.value = e instanceof Error ? e.message : '连接失败'
    }
  }

  const receiptKey = () => JSON.stringify(['wao.im.read', session.account?.accountId, session.userId])
  function receiptConfirmed() {
    try {
      localStorage.setItem(receiptKey(), crypto.randomUUID())
    } catch { /* Background polling also picks up confirmed reads. */ }
    void refresh()
  }
  async function confirmUrgent(room: string, seq: number) {
    const scope = receiptKey()
    await acknowledgeUrgent(room, seq)
    if (scope !== receiptKey()) return
    state.value = { ...state.value, urgent: state.value.urgent?.filter(item => item.roomId !== room || item.seq !== seq) }
    receiptConfirmed()
  }

  return {
    state,
    ready,
    error,
    refresh,
    confirmUrgent,
    confirmRecall,
    applyRecalls,
    recalledText,
    unread,
    recentPage,
    rememberPage,
    forgetPage,
    roomPreview,
    receiptKey,
    receiptConfirmed,
    resolveAvatar,
  }
})
