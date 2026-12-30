import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { useConversations } from '@/stores/conversations'
import { useWeReadStore } from '@/stores/weread'
import { useSessionStore } from '@/stores/session'
import { messages as fetchConversationMessages, type Message, type Room } from '@/api/conversations'
import {
  fetchVoiceRecordingFolders,
  fetchVoiceRecordings,
  type VoiceRecordingFolder,
  type VoiceRecordingSummary,
} from '@/api/voiceRecordings'
import { fetchWeReadBookNotes, type WeReadBook, type WeReadBookNotes } from '@/api/weread'
import { searchWords, type Word } from '@/api/lookup'
import { contentHit } from '@/utils/contentSearch'

export interface SourceHitSnippet {
  before: string
  match: string
  after: string
}

export interface ChatSearchItem {
  key: string
  kind: 'room' | 'message'
  roomId: string
  roomTitle: string
  seq?: number
  author?: string
  summary: string
  badge: string
  locationPath: string
  snippet?: SourceHitSnippet
}

export interface VoiceSearchItem {
  key: string
  id: string
  title: string
  folderName: string
  summary: string
  badge: string
  locationPath: string
  snippet?: SourceHitSnippet
}

export interface WeReadSearchItem {
  key: string
  bookId: string
  title: string
  author: string
  summary: string
  badge: string
  locationPath: string
  snippet?: SourceHitSnippet
}

export interface LookupSearchItem {
  key: string
  id: string
  term: string
  meaning: string
  hits: number
  mastered: boolean
  badge: string
  locationPath: string
  snippet?: SourceHitSnippet
}

const CACHE_TTL_MS = 60_000
const REMOTE_DEBOUNCE_MS = 200
const MAX_CHAT_REMOTE_ROOMS = 3
const MAX_WEREAD_NOTE_BOOKS = 3

interface TimedCache<T> {
  identity: string
  fetchedAt: number
  value: T
}

interface QueryCacheEntry<T> {
  fetchedAt: number
  value: T
}

let voiceCache: TimedCache<{
  recordings: VoiceRecordingSummary[]
  folders: VoiceRecordingFolder[]
}> | null = null
let lookupBaseCache: TimedCache<Word[]> | null = null
const lookupQueryCache = new Map<string, QueryCacheEntry<Word[]>>()
const chatQueryCache = new Map<string, QueryCacheEntry<Array<{ room: Room; message: Message }>>>()
const wereadNotesCache = new Map<string, QueryCacheEntry<WeReadBookNotes>>()
let chatInboxFetched: { identity: string; fetchedAt: number } | null = null
let wereadOverviewFetched: { identity: string; fetchedAt: number } | null = null

export function clearGlobalSearchSourcesCache() {
  voiceCache = null
  lookupBaseCache = null
  lookupQueryCache.clear()
  chatQueryCache.clear()
  wereadNotesCache.clear()
  chatInboxFetched = null
  wereadOverviewFetched = null
}

function compactSnippet(hit: ReturnType<typeof contentHit>): SourceHitSnippet | undefined {
  if (!hit) return undefined
  return {
    before: hit.before.replace(/\s+/g, ' '),
    match: hit.match.replace(/\s+/g, ' '),
    after: hit.after.replace(/\s+/g, ' '),
  }
}

function isFresh(fetchedAt: number, now = Date.now()): boolean {
  return now - fetchedAt < CACHE_TTL_MS
}

function messageSearchText(msg: Message): string {
  const parts = [
    msg.body || '',
    msg.fileName || '',
    msg.meta?.bookTitle || '',
    msg.meta?.quote || '',
    msg.meta?.thought || '',
    msg.meta?.cardTitle || '',
    msg.meta?.cardSummary || '',
  ]
  return parts.filter(Boolean).join(' ').trim()
}

export function useGlobalSearchSources(queryRef: Ref<string>, isCommandMode: Ref<boolean>) {
  const session = useSessionStore()
  const chats = useConversations()
  const weRead = useWeReadStore()

  const identity = computed(
    () => `${session.account?.accountId ?? ''}:${session.userId ?? ''}`,
  )
  const canQueryRemote = computed(() => Boolean(session.authed || session.readOwner))

  const voiceRecordings = ref<VoiceRecordingSummary[]>([])
  const voiceFolders = ref<VoiceRecordingFolder[]>([])
  const lookupWords = ref<Word[]>([])
  const remoteLookupWords = ref<Word[]>([])
  const remoteChatHits = ref<Array<{ room: Room; message: Message }>>([])
  const wereadNotesByBook = ref<Record<string, WeReadBookNotes>>({})

  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let generation = 0

  async function ensureVoiceLoaded() {
    const id = identity.value
    if (voiceCache && voiceCache.identity === id && isFresh(voiceCache.fetchedAt)) {
      voiceRecordings.value = voiceCache.value.recordings
      voiceFolders.value = voiceCache.value.folders
      return
    }
    if (!canQueryRemote.value) return
    const req = generation
    try {
      const [recs, foldersRes] = await Promise.all([
        fetchVoiceRecordings().catch(() => [] as VoiceRecordingSummary[]),
        fetchVoiceRecordingFolders().catch(() => ({ folders: [] as VoiceRecordingFolder[] })),
      ])
      if (req !== generation || identity.value !== id) return
      const recordings = Array.isArray(recs) ? recs : []
      const folders = Array.isArray(foldersRes?.folders) ? foldersRes.folders : []
      voiceCache = { identity: id, fetchedAt: Date.now(), value: { recordings, folders } }
      voiceRecordings.value = recordings
      voiceFolders.value = folders
    } catch {
      /* 静默容错，不阻断其他模块搜索 */
    }
  }

  async function ensureLookupBaseLoaded() {
    const id = identity.value
    if (lookupBaseCache && lookupBaseCache.identity === id && isFresh(lookupBaseCache.fetchedAt)) {
      lookupWords.value = lookupBaseCache.value
      return
    }
    if (!canQueryRemote.value) return
    const req = generation
    try {
      const list = await searchWords({ search: '', frequent: false, page: 0 })
      if (req !== generation || identity.value !== id) return
      const words = Array.isArray(list) ? list : []
      lookupBaseCache = { identity: id, fetchedAt: Date.now(), value: words }
      lookupWords.value = words
    } catch {
      /* 静默容错 */
    }
  }

  async function ensureChatInboxLoaded() {
    const id = identity.value
    if (!canQueryRemote.value) return
    if (chats.ready || (chatInboxFetched && chatInboxFetched.identity === id && isFresh(chatInboxFetched.fetchedAt))) {
      return
    }
    chatInboxFetched = { identity: id, fetchedAt: Date.now() }
    try {
      await chats.refresh()
    } catch {
      /* 静默容错 */
    }
  }

  async function ensureWeReadLoaded() {
    const id = identity.value
    if (!canQueryRemote.value) return
    const req = generation
    try {
      if (!weRead.bindingLoaded) {
        await weRead.loadBinding()
      }
      if (req !== generation || identity.value !== id) return
      if (!weRead.bound) return
      const overviewFresh =
        Boolean(weRead.overview) &&
        wereadOverviewFetched?.identity === id &&
        isFresh(wereadOverviewFetched.fetchedAt)
      if (!overviewFresh) {
        wereadOverviewFetched = { identity: id, fetchedAt: Date.now() }
        await weRead.loadOverview(false)
      }
      if (req !== generation || identity.value !== id) return
      const books = (weRead.overview?.books ?? []).filter((book) => (book.noteCount || book.totalNoteCount) > 0)
      const candidates = books.slice(0, MAX_WEREAD_NOTE_BOOKS)
      const nextNotes: Record<string, WeReadBookNotes> = { ...wereadNotesByBook.value }
      await Promise.all(
        candidates.map(async (book) => {
          const cacheKey = `${id}:${book.bookId}`
          const cached = wereadNotesCache.get(cacheKey)
          if (cached && isFresh(cached.fetchedAt)) {
            nextNotes[book.bookId] = cached.value
            return
          }
          try {
            const notes = await fetchWeReadBookNotes(book.bookId, false)
            if (req !== generation || identity.value !== id) return
            wereadNotesCache.set(cacheKey, { fetchedAt: Date.now(), value: notes })
            nextNotes[book.bookId] = notes
          } catch {
            /* 单本书划线拉取失败静默跳过 */
          }
        }),
      )
      if (req === generation && identity.value === id) {
        wereadNotesByBook.value = nextNotes
      }
    } catch {
      /* 未绑定或拉取失败静默跳过 */
    }
  }

  async function runDebouncedRemoteQueries(keyword: string) {
    const kw = keyword.trim()
    const id = identity.value
    if (!kw || !canQueryRemote.value) {
      remoteLookupWords.value = []
      remoteChatHits.value = []
      return
    }
    const req = generation

    // 1) 生词本按关键词检索（60s 缓存）
    const lookupKey = `${id}:${kw.toLowerCase()}`
    const cachedLookup = lookupQueryCache.get(lookupKey)
    if (cachedLookup && isFresh(cachedLookup.fetchedAt)) {
      remoteLookupWords.value = cachedLookup.value
    } else {
      try {
        const list = await searchWords({ search: kw, frequent: false, page: 0 })
        if (req !== generation || identity.value !== id) return
        const words = Array.isArray(list) ? list : []
        lookupQueryCache.set(lookupKey, { fetchedAt: Date.now(), value: words })
        remoteLookupWords.value = words
      } catch {
        /* 静默容错 */
      }
    }

    // 2) 聊天近期活跃会话按关键词检索（>= 2 字，60s 缓存）
    if (kw.length < 2) {
      remoteChatHits.value = []
      return
    }
    const chatKey = `${id}:${kw.toLowerCase()}`
    const cachedChat = chatQueryCache.get(chatKey)
    if (cachedChat && isFresh(cachedChat.fetchedAt)) {
      remoteChatHits.value = cachedChat.value
      return
    }
    const rooms = [...(chats.visibleRooms?.length ? chats.visibleRooms : chats.state.rooms)]
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
      .slice(0, MAX_CHAT_REMOTE_ROOMS)
    if (!rooms.length) {
      remoteChatHits.value = []
      return
    }
    const collected: Array<{ room: Room; message: Message }> = []
    await Promise.all(
      rooms.map(async (room) => {
        try {
          const page = await fetchConversationMessages(room.id, undefined, kw)
          if (req !== generation || identity.value !== id) return
          for (const msg of page?.messages ?? []) {
            if (!msg.recalled) {
              collected.push({ room, message: msg })
            }
          }
        } catch {
          /* 单房间搜索失败静默跳过 */
        }
      }),
    )
    if (req !== generation || identity.value !== id) return
    chatQueryCache.set(chatKey, { fetchedAt: Date.now(), value: collected })
    remoteChatHits.value = collected
  }

  function warmSources() {
    void ensureChatInboxLoaded()
    void ensureVoiceLoaded()
    void ensureWeReadLoaded()
    void ensureLookupBaseLoaded()
  }

  watch(
    identity,
    () => {
      generation += 1
      clearTimeout(debounceTimer)
      voiceRecordings.value = []
      voiceFolders.value = []
      lookupWords.value = []
      remoteLookupWords.value = []
      remoteChatHits.value = []
      wereadNotesByBook.value = {}
      warmSources()
    },
    { immediate: true },
  )

  watch([queryRef, isCommandMode], ([nextQuery, cmdMode]) => {
    clearTimeout(debounceTimer)
    if (cmdMode) {
      remoteLookupWords.value = []
      remoteChatHits.value = []
      return
    }
    const kw = nextQuery.trim()
    if (!kw) {
      remoteLookupWords.value = []
      remoteChatHits.value = []
      return
    }
    debounceTimer = setTimeout(() => {
      void runDebouncedRemoteQueries(kw)
    }, REMOTE_DEBOUNCE_MS)
  })

  onBeforeUnmount(() => {
    clearTimeout(debounceTimer)
  })

  const chatMatches = computed<ChatSearchItem[]>(() => {
    const kw = queryRef.value.trim()
    const rooms = chats.visibleRooms?.length ? chats.visibleRooms : chats.state.rooms
    if (!rooms.length) return []

    const peopleByRoom = new Map<string, string[]>()
    for (const person of chats.state.people ?? []) {
      const list = peopleByRoom.get(person.roomId) ?? []
      if (person.name) list.push(person.name)
      peopleByRoom.set(person.roomId, list)
    }

    const items: ChatSearchItem[] = []
    const seen = new Set<string>()

    if (!kw) {
      for (const room of rooms.slice(0, 6)) {
        const key = `chat:room:${room.id}`
        seen.add(key)
        items.push({
          key,
          kind: 'room',
          roomId: room.id,
          roomTitle: room.title || '未命名会话',
          summary: room.preview || (room.direct ? '私聊会话' : '群聊会话'),
          badge: room.direct ? '私聊会话' : '群聊会话',
          locationPath: `聊天 › ${room.title || '未命名会话'}`,
        })
      }
      return items
    }

    // 1) 命中会话名、群成员或预览
    for (const room of rooms) {
      const roomTitle = room.title || '未命名会话'
      const members = peopleByRoom.get(room.id) ?? []
      const titleHit = contentHit(roomTitle, kw, 18)
      const memberHit = contentHit(members.join('、'), kw, 18)
      const previewHit = room.preview ? contentHit(room.preview, kw, 18) : null
      if (titleHit || memberHit || previewHit) {
        const key = `chat:room:${room.id}`
        if (!seen.has(key)) {
          seen.add(key)
          items.push({
            key,
            kind: 'room',
            roomId: room.id,
            roomTitle,
            seq: previewHit && room.lastSeq ? room.lastSeq : undefined,
            summary: room.preview || (members.length ? `成员：${members.slice(0, 4).join('、')}` : '会话'),
            badge: titleHit ? (room.direct ? '私聊会话' : '群聊会话') : memberHit ? '会话 · 成员' : '会话 · 最近消息',
            locationPath: `聊天 › ${roomTitle}`,
            snippet: compactSnippet(previewHit || memberHit || titleHit),
          })
        }
      }

      // 2) 本地已缓存的近期消息
      const recent = chats.recentPage?.(room)
      for (const msg of recent?.page?.messages ?? []) {
        if (msg.recalled) continue
        const text = messageSearchText(msg)
        const hit = contentHit(text, kw, 22)
        if (!hit) continue
        const key = `chat:msg:${room.id}:${msg.seq}`
        if (seen.has(key)) continue
        seen.add(key)
        items.push({
          key,
          kind: 'message',
          roomId: room.id,
          roomTitle,
          seq: msg.seq,
          author: msg.author,
          summary: msg.author ? `${msg.author}：${text}` : text,
          badge: `消息 #${msg.seq}`,
          locationPath: `聊天 › ${roomTitle} › #${msg.seq}`,
          snippet: compactSnippet(hit),
        })
      }
    }

    // 3) 远程按关键词检索返回的聊天消息
    for (const { room, message } of remoteChatHits.value) {
      const key = `chat:msg:${room.id}:${message.seq}`
      if (seen.has(key)) continue
      const text = messageSearchText(message)
      const hit = contentHit(text, kw, 22)
      if (!hit) continue
      seen.add(key)
      const roomTitle = room.title || '未命名会话'
      items.push({
        key,
        kind: 'message',
        roomId: room.id,
        roomTitle,
        seq: message.seq,
        author: message.author,
        summary: message.author ? `${message.author}：${text}` : text,
        badge: `消息 #${message.seq}`,
        locationPath: `聊天 › ${roomTitle} › #${message.seq}`,
        snippet: compactSnippet(hit),
      })
    }

    return items
  })

  const voiceMatches = computed<VoiceSearchItem[]>(() => {
    const kw = queryRef.value.trim()
    const folderMap = new Map<string, string>()
    for (const folder of voiceFolders.value) {
      folderMap.set(folder.id, folder.name)
    }

    return voiceRecordings.value.flatMap<VoiceSearchItem>((rec) => {
      const folderName = rec.folderId ? folderMap.get(rec.folderId) ?? '' : ''
      const titleHit = kw ? contentHit(rec.title, kw, 18) : null
      const folderHit = kw && folderName ? contentHit(folderName, kw, 18) : null
      const excerptHit = kw && rec.excerpt ? contentHit(rec.excerpt, kw, 22) : null
      if (kw && !titleHit && !folderHit && !excerptHit) return []
      return [
        {
          key: `voice:${rec.id}`,
          id: rec.id,
          title: rec.title || '未命名录音',
          folderName,
          summary: rec.excerpt || (folderName ? `文件夹：${folderName}` : '录音纪要'),
          badge: folderName ? `录音 · ${folderName}` : '录音纪要',
          locationPath: folderName ? `知识库 › 录音纪要 › ${folderName}` : '知识库 › 录音纪要',
          snippet: kw ? compactSnippet(excerptHit || titleHit || folderHit) : undefined,
        },
      ]
    })
  })

  const wereadMatches = computed<WeReadSearchItem[]>(() => {
    if (!weRead.bound || !weRead.overview) return []
    const kw = queryRef.value.trim()
    const bookMap = new Map<string, WeReadBook>()
    for (const book of [...(weRead.overview.topBooks ?? []), ...(weRead.overview.books ?? [])]) {
      if (book.bookId && !bookMap.has(book.bookId)) {
        bookMap.set(book.bookId, book)
      }
    }
    const books = [...bookMap.values()]
    const items: WeReadSearchItem[] = []
    const seen = new Set<string>()

    for (const book of books) {
      const titleHit = kw ? contentHit(book.title, kw, 18) : null
      const authorHit = kw && book.author ? contentHit(book.author, kw, 18) : null
      const categoryHit = kw && book.category ? contentHit(book.category, kw, 18) : null

      // 检查已缓存的该书划线与想法
      let matchedNoteSnippet: SourceHitSnippet | undefined
      let matchedChapter = ''
      const bookNotes = wereadNotesByBook.value[book.bookId]
      if (kw && bookNotes?.chapters?.length) {
        for (const chapter of bookNotes.chapters) {
          for (const note of chapter.items ?? []) {
            const text = [note.markText, note.thoughtText].filter(Boolean).join(' · ')
            const hit = contentHit(text, kw, 22)
            if (hit) {
              matchedNoteSnippet = compactSnippet(hit)
              matchedChapter = chapter.chapterTitle || ''
              break
            }
          }
          if (matchedNoteSnippet) break
        }
      }

      if (kw && !titleHit && !authorHit && !categoryHit && !matchedNoteSnippet) continue
      const key = `weread:${book.bookId}`
      if (seen.has(key)) continue
      seen.add(key)
      const progressText = Number.isFinite(book.progress) ? `已读 ${Math.round(book.progress)}%` : ''
      const noteText = book.totalNoteCount > 0 ? `${book.totalNoteCount} 条划线` : ''
      const metaSummary = [book.author, progressText, noteText].filter(Boolean).join(' · ')
      items.push({
        key,
        bookId: book.bookId,
        title: book.title,
        author: book.author || '',
        summary: metaSummary || '微信读书书架',
        badge: matchedNoteSnippet ? '书房 · 划线命中' : '阅读书房',
        locationPath: matchedChapter
          ? `知识库 › 阅读书房 › ${book.title} › ${matchedChapter}`
          : `知识库 › 阅读书房 › ${book.title}`,
        snippet: kw ? matchedNoteSnippet || compactSnippet(authorHit || titleHit || categoryHit) : undefined,
      })
    }

    return items
  })

  const lookupMatches = computed<LookupSearchItem[]>(() => {
    const kw = queryRef.value.trim()
    const merged = new Map<string, Word>()
    for (const word of [...remoteLookupWords.value, ...lookupWords.value]) {
      if (word?.id && !merged.has(word.id)) {
        merged.set(word.id, word)
      }
    }

    return [...merged.values()].flatMap<LookupSearchItem>((word) => {
      const termHit = kw ? contentHit(word.term, kw, 18) : null
      const meaningHit = kw ? contentHit(word.meaning, kw, 22) : null
      if (kw && !termHit && !meaningHit) return []
      return [
        {
          key: `lookup:${word.id}`,
          id: word.id,
          term: word.term,
          meaning: word.meaning,
          hits: word.hits,
          mastered: word.mastered,
          badge: word.mastered ? '生词本 · 已掌握' : `生词本 · 查 ${word.hits} 次`,
          locationPath: `工具 › 查词生词本 › ${word.term}`,
          snippet: kw ? compactSnippet(meaningHit || termHit) : undefined,
        },
      ]
    })
  })

  return {
    chatMatches,
    voiceMatches,
    wereadMatches,
    lookupMatches,
    warmSources,
  }
}
