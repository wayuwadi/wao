<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  buildWeReadMobileRelayLink,
  fetchWeReadBookNotes,
  formatWeReadDurationLong,
  normalizeWeReadCoverUrl,
  openWeReadBook,
  resolveWeReadReaderUrl,
  shareWeReadQuote,
  type WeReadAlbum,
  type WeReadBook,
  type WeReadBookNotes,
  type WeReadNoteItem,
} from '@/api/weread'
import { inbox, type Participant, type Room } from '@/api/conversations'
import { useWeReadStore } from '@/stores/weread'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { useSpeechReaderStore } from '@/stores/speechReader'
import { buildWeReadNoteSegments } from '@/utils/speechSegments'
import { copyToClipboard } from '@/utils/clipboard'
import { toast } from '@/composables/toast'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoEmptyState from '@/components/ui/WaoEmptyState.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import ContextActionMenu from '@/components/ui/ContextActionMenu.vue'
import type { ContextAction } from '@/types/contextAction'
import { vScrollIndicator } from '@/utils/scrollbar'

type ShelfFilter = 'all' | 'ebooks' | 'audiobooks' | 'notes'

type ShelfListItem =
  | { kind: 'book'; id: string; book: WeReadBook; readUpdateTime: number }
  | { kind: 'album'; id: string; album: WeReadAlbum; readUpdateTime: number }

const route = useRoute()
const router = useRouter()
const weread = useWeReadStore()
const data = useDataStore()
const session = useSessionStore()
const ui = useUiStore()
const speech = useSpeechReaderStore()

const EXCERPT_JUMP_HIGHLIGHT_MS = 1800

const searchQuery = ref('')
const noteSearchQuery = ref('')
const shelfFilter = ref<ShelfFilter>('all')
const WEREAD_LAST_SHARE_ROOM_KEY = 'wao.weread.lastShareRoomId.v1'
const selectedKind = ref<'book' | 'album'>('book')
const selectedBookId = ref('')
const selectedAlbumId = ref('')
const notesData = ref<WeReadBookNotes | null>(null)
const loadingNotes = ref(false)
const notesError = ref('')
const actionBusyKey = ref('')
const activeExcerptKey = ref<string | null>(null)
const highlightedNoteId = ref('')
const excerptContextMenuRef = ref<InstanceType<typeof ContextActionMenu> | null>(null)
const failedCovers = ref<Record<string, boolean>>({})
const detailPaneRef = ref<HTMLElement | null>(null)
const nowMs = ref(Date.now())
let ticker: ReturnType<typeof setInterval> | null = null
let windowBlurred = false
let highlightTimer: ReturnType<typeof setTimeout> | null = null
let notesReqSeq = 0
let loadingNotesBookId = ''
let pendingJumpNoteId = ''
let lastHandledRouteJumpKey = ''
let lastFocusHandledAt = 0
let lastFocusHandledId = ''

// 金句分享弹窗状态
const shareDialogOpen = ref(false)
const shareRooms = ref<Array<{ id: string; label: string; kind: string }>>([])
const shareLoadingRooms = ref(false)
const shareSelectedRoomId = ref('')
const shareThoughtDraft = ref('')
const shareSubmitting = ref(false)
const shareTarget = ref<{
  bookId: string
  bookTitle: string
  chapterTitle: string
  quote: string
} | null>(null)

const cooldownRemainingSec = computed(() =>
  Math.max(0, Math.ceil((weread.cooldownUntil - nowMs.value) / 1000)),
)

const books = computed<WeReadBook[]>(() => weread.overview?.books ?? [])
const albums = computed<WeReadAlbum[]>(() => weread.overview?.albums ?? [])

const filteredShelfItems = computed<ShelfListItem[]>(() => {
  const kw = searchQuery.value.trim().toLowerCase()
  const matchBook = (book: WeReadBook) => {
    if (!kw) return true
    return (
      book.title.toLowerCase().includes(kw)
      || book.author.toLowerCase().includes(kw)
      || book.category.toLowerCase().includes(kw)
    )
  }
  const matchAlbum = (album: WeReadAlbum) => {
    if (!kw) return true
    return (
      album.title.toLowerCase().includes(kw)
      || album.author.toLowerCase().includes(kw)
    )
  }

  if (shelfFilter.value === 'ebooks') {
    return books.value
      .filter(matchBook)
      .map(book => ({ kind: 'book' as const, id: book.bookId, book, readUpdateTime: book.readUpdateTime }))
  }
  if (shelfFilter.value === 'audiobooks') {
    return albums.value
      .filter(matchAlbum)
      .map(album => ({ kind: 'album' as const, id: album.albumId, album, readUpdateTime: album.readUpdateTime }))
  }
  if (shelfFilter.value === 'notes') {
    return books.value
      .filter(book => book.totalNoteCount > 0 && matchBook(book))
      .map(book => ({ kind: 'book' as const, id: book.bookId, book, readUpdateTime: book.readUpdateTime }))
  }

  const combined: ShelfListItem[] = [
    ...books.value
      .filter(matchBook)
      .map(book => ({ kind: 'book' as const, id: book.bookId, book, readUpdateTime: book.readUpdateTime })),
    ...albums.value
      .filter(matchAlbum)
      .map(album => ({ kind: 'album' as const, id: album.albumId, album, readUpdateTime: album.readUpdateTime })),
  ]
  return combined.sort((a, b) => (b.readUpdateTime || 0) - (a.readUpdateTime || 0))
})

const selectedAlbum = computed<WeReadAlbum | null>(() => {
  if (selectedKind.value !== 'album') return null
  if (selectedAlbumId.value) {
    const found = albums.value.find(a => a.albumId === selectedAlbumId.value)
    if (found) return found
  }
  const firstAlbum = filteredShelfItems.value.find(item => item.kind === 'album')
  return firstAlbum?.kind === 'album' ? firstAlbum.album : albums.value[0] ?? null
})

const selectedBook = computed<WeReadBook | null>(() => {
  if (selectedKind.value === 'album' && selectedAlbum.value) return null
  if (selectedBookId.value) {
    const found = books.value.find(b => b.bookId === selectedBookId.value)
    if (found) return found
  }
  const firstBook = filteredShelfItems.value.find(item => item.kind === 'book')
  if (firstBook?.kind === 'book') return firstBook.book
  return books.value[0] ?? null
})

const isSelectedBookSecret = computed(() =>
  selectedBook.value?.secret === 1 || notesData.value?.book?.secret === 1,
)

const activeReaderLink = computed(() =>
  selectedBook.value
    ? resolveWeReadReaderUrl(selectedBook.value, notesData.value?.book?.readerLink)
    : '',
)

const activeAlbumLink = computed(() =>
  selectedAlbum.value
    ? resolveWeReadReaderUrl({
        bookId: selectedAlbum.value.albumId,
        title: selectedAlbum.value.title,
        readerLink: selectedAlbum.value.readerLink,
        deepLink: selectedAlbum.value.deepLink,
      })
    : '',
)

const selectedBookCover = computed(() => {
  const book = selectedBook.value
  if (!book || failedCovers.value[`book:${book.bookId}`]) return ''
  return normalizeWeReadCoverUrl(book.cover || notesData.value?.book?.cover)
})

const selectedAlbumCover = computed(() => {
  const album = selectedAlbum.value
  if (!album || failedCovers.value[`album:${album.albumId}`]) return ''
  return normalizeWeReadCoverUrl(album.cover)
})

const currentBookSegments = computed(() =>
  buildWeReadNoteSegments(notesData.value?.chapters ?? []),
)

const isSpeakingCurrentBook = computed(() =>
  Boolean(selectedBook.value && speech.isReadingSource('weread-notes', selectedBook.value.bookId)),
)

function bookCoverSrc(book: WeReadBook): string {
  if (failedCovers.value[`book:${book.bookId}`]) return ''
  return normalizeWeReadCoverUrl(book.cover)
}

function albumCoverSrc(album: WeReadAlbum): string {
  if (failedCovers.value[`album:${album.albumId}`]) return ''
  return normalizeWeReadCoverUrl(album.cover)
}

function markCoverFailed(key: string) {
  if (!key || failedCovers.value[key]) return
  failedCovers.value = { ...failedCovers.value, [key]: true }
}

function isNoteSpeaking(noteId: string): boolean {
  return Boolean(
    isSpeakingCurrentBook.value
    && speech.activeSegment?.noteId === noteId,
  )
}

function handleOpenBook(book: WeReadBook, extraLink?: string | null) {
  void openWeReadBook(book, extraLink, { mode: 'read' })
}

function handleOpenAlbum(album: WeReadAlbum) {
  void openWeReadBook(
    {
      bookId: album.albumId,
      title: album.title,
      readerLink: album.readerLink,
      deepLink: album.deepLink,
    },
    undefined,
    { mode: 'audio' },
  )
}

function handleOpenReaderLink() {
  if (!selectedBook.value) return
  handleOpenBook(selectedBook.value, notesData.value?.book?.readerLink)
}

function handleOpenSelectedAlbum() {
  if (!selectedAlbum.value) return
  handleOpenAlbum(selectedAlbum.value)
}

function setFilter(next: ShelfFilter) {
  shelfFilter.value = next
  if (next === 'audiobooks') {
    if (albums.value.length > 0) {
      selectedKind.value = 'album'
      if (!selectedAlbumId.value) selectedAlbumId.value = albums.value[0]!.albumId
    }
  } else if (next === 'ebooks' || next === 'notes') {
    selectedKind.value = 'book'
  }
}

watch(
  () => weread.overview,
  () => {
    failedCovers.value = {}
  },
)

const totalNotesInCurrentBook = computed(() =>
  (notesData.value?.chapters ?? []).reduce((sum, ch) => sum + ch.items.length, 0),
)

const filteredChapters = computed(() => {
  const chapters = notesData.value?.chapters ?? []
  const kw = noteSearchQuery.value.trim().toLowerCase()
  if (!kw) return chapters
  return chapters
    .map(ch => {
      const titleMatched = (ch.chapterTitle || '').toLowerCase().includes(kw)
      if (titleMatched) return ch
      const items = ch.items.filter(item =>
        (item.markText || '').toLowerCase().includes(kw)
        || (item.thoughtText || '').toLowerCase().includes(kw),
      )
      return items.length ? { ...ch, items } : null
    })
    .filter((ch): ch is NonNullable<typeof ch> => ch !== null)
})

const matchedNotesCount = computed(() =>
  filteredChapters.value.reduce((sum, ch) => sum + ch.items.length, 0),
)

interface HighlightSegment {
  text: string
  hit: boolean
}

function splitHighlightSegments(text: string | null | undefined, rawQuery: string): HighlightSegment[] {
  if (!text) return []
  const query = rawQuery.trim()
  if (!query) return [{ text, hit: false }]
  const lowerText = text.toLowerCase()
  const lowerQuery = query.toLowerCase()
  const segments: HighlightSegment[] = []
  let cursor = 0
  while (cursor < text.length) {
    const idx = lowerText.indexOf(lowerQuery, cursor)
    if (idx === -1) {
      segments.push({ text: text.slice(cursor), hit: false })
      break
    }
    if (idx > cursor) {
      segments.push({ text: text.slice(cursor, idx), hit: false })
    }
    segments.push({ text: text.slice(idx, idx + query.length), hit: true })
    cursor = idx + query.length
  }
  return segments
}

function readQueryParam(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) {
    const first = value.find((item): item is string => typeof item === 'string' && item.trim().length > 0)
    return first ? first.trim() : ''
  }
  return ''
}

function buildExcerptJumpPath(bookId: string, excerptId: string): string {
  const params = new URLSearchParams()
  if (bookId) params.set('book', bookId)
  if (excerptId) params.set('note', excerptId)
  const qs = params.toString()
  return qs ? `/reading?${qs}` : '/reading'
}

function escapeAttrSelectorValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function clearJumpHighlightTimer() {
  if (highlightTimer !== null) {
    clearTimeout(highlightTimer)
    highlightTimer = null
  }
}

async function locateAndHighlightNote(noteId: string): Promise<boolean> {
  const targetId = noteId.trim()
  if (!targetId) return false
  if (noteSearchQuery.value.trim()) {
    noteSearchQuery.value = ''
  }
  await nextTick()
  const container = detailPaneRef.value
  if (!container) return false
  const card = container.querySelector<HTMLElement>(
    `[data-note-id="${escapeAttrSelectorValue(targetId)}"]`,
  )
  if (!card) return false
  if (typeof card.scrollIntoView === 'function') {
    try {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' })
    } catch {
      card.scrollIntoView()
    }
  }
  clearJumpHighlightTimer()
  highlightedNoteId.value = targetId
  highlightTimer = setTimeout(() => {
    if (highlightedNoteId.value === targetId) {
      highlightedNoteId.value = ''
    }
    highlightTimer = null
  }, EXCERPT_JUMP_HIGHLIGHT_MS)
  return true
}

async function applyRouteJumpQuery(rawBookId: string, rawNoteId: string) {
  const bookId = rawBookId.trim()
  const noteId = rawNoteId.trim()
  if (!bookId && !noteId) return

  const jumpKey = `${bookId}::${noteId}`
  if (jumpKey === lastHandledRouteJumpKey && (!noteId || highlightedNoteId.value === noteId)) {
    return
  }
  lastHandledRouteJumpKey = jumpKey
  pendingJumpNoteId = noteId

  if (!weread.bindingLoaded) {
    await weread.loadBinding()
  }
  if (!weread.bound) return
  if (!weread.overview) {
    await weread.loadOverview(false)
  }

  if (bookId) {
    if (shelfFilter.value === 'audiobooks') {
      shelfFilter.value = 'all'
    }
    selectedKind.value = 'book'
    selectedBookId.value = bookId
    if (notesData.value?.book?.bookId !== bookId) {
      await loadBookNotes(bookId, false)
    }
  }

  if (pendingJumpNoteId && pendingJumpNoteId === noteId) {
    const found = await locateAndHighlightNote(noteId)
    if (found) {
      pendingJumpNoteId = ''
    }
  }
}

function activateExcerpt(noteId: string) {
  activeExcerptKey.value = noteId
}

function deactivateExcerpt(noteId: string, event?: FocusEvent) {
  if (event && event.currentTarget instanceof HTMLElement) {
    const next = event.relatedTarget as Node | null
    if (next && event.currentTarget.contains(next)) return
  }
  if (activeExcerptKey.value === noteId) {
    activeExcerptKey.value = null
  }
}

function buildExcerptContextActions(chapterTitle: string, item: WeReadNoteItem): ContextAction[] {
  const speaking = isNoteSpeaking(item.id)
  return [
    {
      id: 'save-note',
      label: '存小记',
      icon: 'ri-quill-pen-line',
      disabled: actionBusyKey.value === `note:${item.id}`,
      run: () => saveHighlightToNote(chapterTitle, item),
    },
    {
      id: 'convert-todo',
      label: '转待办',
      icon: 'ri-checkbox-circle-line',
      disabled: actionBusyKey.value === `todo:${item.id}`,
      run: () => convertHighlightToTodo(chapterTitle, item),
    },
    {
      id: 'share-quote',
      label: isSelectedBookSecret.value ? '私密书籍不可分享' : '发金句',
      icon: isSelectedBookSecret.value ? 'ri-lock-line' : 'ri-chat-forward-line',
      disabled: isSelectedBookSecret.value,
      run: () => openShareQuoteDialog(chapterTitle, item),
    },
    {
      id: 'ask-ai',
      label: '问 AI',
      icon: 'ri-sparkling-2-line',
      separatorBefore: true,
      run: () => askAiAboutHighlight(chapterTitle, item),
    },
    {
      id: 'speak-note',
      label: speaking ? (speech.isPlaying ? '暂停朗读' : '继续朗读') : '朗读',
      icon: speaking
        ? (speech.isPlaying ? 'ri-pause-circle-line' : 'ri-play-circle-line')
        : 'ri-headphone-line',
      run: () => handleReadBookNotes(item.id),
    },
  ]
}

function openExcerptMenu(
  event: MouseEvent | KeyboardEvent,
  chapterTitle: string,
  item: WeReadNoteItem,
  anchor?: HTMLElement,
) {
  activeExcerptKey.value = item.id
  const preview = quoteTextOf(item)
  const label = preview.length > 18 ? `${preview.slice(0, 18)}…` : (preview || '书摘操作')
  void excerptContextMenuRef.value?.openAt(
    event,
    label,
    buildExcerptContextActions(chapterTitle, item),
    anchor,
  )
}

function openExcerptMenuFromButton(event: MouseEvent, chapterTitle: string, item: WeReadNoteItem) {
  const anchor = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined
  openExcerptMenu(event, chapterTitle, item, anchor)
}

async function initLoad() {
  await weread.loadBinding()
  if (weread.bound) {
    await weread.loadOverview(false)
    const pendingId = weread.consumeFocusNotes()
    if (pendingId !== null) {
      await applyFocusNotes(pendingId)
    }
    const queryBook = readQueryParam(route.query?.book)
    const queryNote = readQueryParam(route.query?.note)
    if (queryBook || queryNote) {
      await applyRouteJumpQuery(queryBook, queryNote)
    }
  }
}

async function handleRefreshOverview() {
  if (weread.overviewLoading || cooldownRemainingSec.value > 0) return
  await weread.loadOverview(true)
  if (weread.overviewError) {
    toast(weread.overviewError, 'ri-error-warning-line')
  } else {
    toast('已刷新微信读书书架与阅读进度', 'ri-book-open-line')
  }
}

async function loadBookNotes(bookId: string, refresh = false) {
  if (!bookId || !weread.bound) return
  const seq = ++notesReqSeq
  loadingNotesBookId = bookId
  loadingNotes.value = true
  notesError.value = ''
  try {
    const res = await fetchWeReadBookNotes(bookId, refresh)
    if (seq !== notesReqSeq) return
    notesData.value = res
    if (res.error) notesError.value = res.error
    if (
      pendingJumpNoteId
      && res.chapters?.some(ch => ch.items.some(it => it.id === pendingJumpNoteId))
    ) {
      const target = pendingJumpNoteId
      pendingJumpNoteId = ''
      void locateAndHighlightNote(target)
    }
  } catch (cause) {
    if (seq !== notesReqSeq) return
    notesError.value = cause instanceof Error ? cause.message : '拉取划线与想法失败，请稍后重试'
  } finally {
    if (seq === notesReqSeq) {
      loadingNotes.value = false
      loadingNotesBookId = ''
    }
  }
}

function selectBook(book: WeReadBook) {
  selectedKind.value = 'book'
  selectedBookId.value = book.bookId
}

function selectAlbum(album: WeReadAlbum) {
  selectedKind.value = 'album'
  selectedAlbumId.value = album.albumId
}

async function applyFocusNotes(rawBookId?: string) {
  const targetId = (rawBookId || '').trim()
  const now = Date.now()
  if (targetId === lastFocusHandledId && now - lastFocusHandledAt < 350) return
  lastFocusHandledId = targetId
  lastFocusHandledAt = now

  if (!weread.bound) {
    await weread.loadBinding()
  }
  if (!weread.bound) return
  if (!weread.overview) {
    await weread.loadOverview(false)
  }

  if (targetId) {
    if (shelfFilter.value === 'audiobooks') {
      shelfFilter.value = 'all'
    }
    const matched = books.value.find(b => b.bookId === targetId)
    if (matched) {
      selectedKind.value = 'book'
      selectedBookId.value = matched.bookId
      await loadBookNotes(matched.bookId, true)
      toast(`已定位《${matched.title}》并同步最新笔记`, 'ri-book-read-line')
      return
    }
    selectedKind.value = 'book'
    selectedBookId.value = targetId
    await loadBookNotes(targetId, true)
    toast('已同步最新划线与想法笔记', 'ri-book-read-line')
    return
  }

  const currentId = selectedBook.value?.bookId
  if (currentId) {
    await loadBookNotes(currentId, true)
    toast('已同步本书最新划线与想法笔记', 'ri-book-read-line')
  }
}

function onFocusNotesEvent(event: Event) {
  const detail = (event as CustomEvent<{ bookId?: string }>).detail
  const bookId = typeof detail?.bookId === 'string' ? detail.bookId : ''
  void applyFocusNotes(bookId)
}

watch(
  () => weread.pendingFocusVersion,
  () => {
    const pendingId = weread.consumeFocusNotes()
    if (pendingId !== null) {
      void applyFocusNotes(pendingId)
    }
  },
)

watch(
  () => selectedBook.value?.bookId,
  bookId => {
    noteSearchQuery.value = ''
    activeExcerptKey.value = null
    excerptContextMenuRef.value?.close()
    if (bookId && weread.bound) {
      if (loadingNotesBookId !== bookId) {
        void loadBookNotes(bookId, false)
      }
    } else {
      notesData.value = null
    }
  },
  { immediate: true },
)

watch(
  () => [readQueryParam(route.query?.book), readQueryParam(route.query?.note)] as const,
  ([bookId, noteId]) => {
    if (!bookId && !noteId) {
      lastHandledRouteJumpKey = ''
      pendingJumpNoteId = ''
      return
    }
    if (!weread.bindingLoaded || !weread.bound) return
    void applyRouteJumpQuery(bookId, noteId)
  },
)

watch(
  () => [isSpeakingCurrentBook.value, speech.activeSegment?.noteId] as const,
  ([active, noteId]) => {
    if (!active || !noteId) return
    void nextTick(() => {
      const container = detailPaneRef.value
      if (!container) return
      const card = container.querySelector<HTMLElement>(`[data-note-id="${noteId}"]`)
      if (card && typeof card.scrollIntoView === 'function') {
        try {
          card.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
        } catch {
          card.scrollIntoView()
        }
      }
    })
  },
)

watch(
  () => session.readOwner,
  () => {
    selectedBookId.value = ''
    selectedAlbumId.value = ''
    selectedKind.value = 'book'
    notesData.value = null
    void initLoad()
  },
)

function isStudyActive(): boolean {
  return (typeof document === 'undefined' || !document.hidden) && !windowBlurred
}

function syncNowIfActive() {
  if (!isStudyActive()) return
  nowMs.value = Date.now()
}

function onWindowBlur() {
  windowBlurred = true
}

function onWindowFocus() {
  windowBlurred = false
  syncNowIfActive()
}

function onVisibilityChange() {
  syncNowIfActive()
}

watch(
  () => weread.cooldownUntil,
  (until) => {
    if (until > 0 && isStudyActive()) {
      nowMs.value = Date.now()
    }
  },
)

onMounted(() => {
  void initLoad()
  window.addEventListener('wao-weread-focus-notes', onFocusNotesEvent)
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('focus', onWindowFocus)
  document.addEventListener('visibilitychange', onVisibilityChange)
  ticker = setInterval(() => {
    if (!isStudyActive()) return
    if (weread.cooldownUntil <= nowMs.value) return
    nowMs.value = Date.now()
  }, 1000)
})

onBeforeUnmount(() => {
  window.removeEventListener('wao-weread-focus-notes', onFocusNotesEvent)
  window.removeEventListener('blur', onWindowBlur)
  window.removeEventListener('focus', onWindowFocus)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  if (ticker) {
    clearInterval(ticker)
    ticker = null
  }
  clearJumpHighlightTimer()
  excerptContextMenuRef.value?.close()
})

function quoteTextOf(item: WeReadNoteItem): string {
  return (item.markText || item.thoughtText || '').trim()
}

function handleReadBookNotes(startNoteId?: string) {
  const book = selectedBook.value
  if (!book) return
  const segments = currentBookSegments.value
  if (!segments.length) {
    toast('当前书籍暂无可朗读的划线或想法笔记', 'ri-volume-mute-line')
    return
  }

  if ((!startNoteId && isSpeakingCurrentBook.value) || (startNoteId && isNoteSpeaking(startNoteId))) {
    speech.togglePlayPause()
    return
  }

  const startIndex = startNoteId
    ? Math.max(0, segments.findIndex(seg => seg.noteId === startNoteId))
    : 0
  speech.startQueue({
    sourceType: 'weread-notes',
    sourceId: book.bookId,
    sourceTitle: `《${book.title}》划线笔记`,
    sourceRoute: '/reading',
    segments,
    startIndex,
  })
}

async function copyMobileRelayLink(
  target: { bookId?: string; title?: string; readerLink?: string; deepLink?: string } | null,
  extraLink?: string | null,
) {
  if (!target) return
  const link = buildWeReadMobileRelayLink(target, extraLink)
  const copied = await copyToClipboard(link)
  toast(
    copied
      ? '已复制手机微信读书接力链接，在手机微信读书打开即可使用原版 AI 朗读'
      : '复制接力链接失败，请手动打开链接',
    copied ? 'ri-smartphone-line' : 'ri-error-warning-line',
  )
}

function askAiAboutHighlight(chapterTitle: string, item: WeReadNoteItem) {
  const book = selectedBook.value
  if (!book) return
  const quote = item.markText?.trim()
  const thought = item.thoughtText?.trim()
  const lines = [
    `请帮我结合《${book.title}》${chapterTitle ? `（${chapterTitle}）` : ''}的这条读书笔记做延展思考，并提炼 2-3 条可落地的实践建议：`,
    quote ? `原句：「${quote}」` : '',
    thought ? `我的想法：${thought}` : '',
  ].filter(Boolean)
  ui.openAssistant(lines.join('\n'))
}

async function saveHighlightToNote(chapterTitle: string, item: WeReadNoteItem) {
  const book = selectedBook.value
  if (!book) return
  const key = `note:${item.id}`
  if (actionBusyKey.value) return
  actionBusyKey.value = key
  try {
    const quote = item.markText?.trim()
    const thought = item.thoughtText?.trim()
    const lines: string[] = []
    if (quote) lines.push(`> ${quote}`, '')
    if (thought) lines.push(thought, '')
    const jumpPath = buildExcerptJumpPath(book.bookId, item.id)
    const sourceLabel = `《${book.title}》${chapterTitle ? ` · ${chapterTitle}` : ''}`
    lines.push(`——摘自[${sourceLabel}](${jumpPath})`)
    const createdId = await data.addNote(
      lines.join('\n'),
      `书摘 · 《${book.title}》`,
      undefined,
      undefined,
      ['阅读'],
    )
    if (createdId) {
      toast(`已存入小记（附《${book.title}》章节出处）`, 'ri-quill-pen-line')
    } else {
      toast('存入小记失败，请重试', 'ri-error-warning-line')
    }
  } catch {
    toast('存入小记失败，请重试', 'ri-error-warning-line')
  } finally {
    if (actionBusyKey.value === key) actionBusyKey.value = ''
  }
}

function buildStructuredNotesMarkdown(
  bookTitle: string,
  chapters: NonNullable<WeReadBookNotes['chapters']>,
): string {
  const lines: string[] = [`# 《${bookTitle}》书摘汇总`, '']
  for (const ch of chapters) {
    if (!ch.items.length) continue
    if (ch.chapterTitle) {
      lines.push(`## ${ch.chapterTitle}`, '')
    }
    for (const item of ch.items) {
      const quote = item.markText?.trim()
      const thought = item.thoughtText?.trim()
      if (quote) lines.push(`> ${quote}`, '')
      if (thought) lines.push(`想法：${thought}`, '')
    }
  }
  lines.push(`——整理自微信读书《${bookTitle}》`)
  return lines.join('\n').trim()
}

async function saveChapterNotesToNote(chapter: NonNullable<WeReadBookNotes['chapters']>[number]) {
  const book = selectedBook.value
  if (!book || !chapter.items.length) return
  const key = `chapter:${chapter.chapterUid}`
  if (actionBusyKey.value) return
  actionBusyKey.value = key
  try {
    const content = buildStructuredNotesMarkdown(book.title, [chapter])
    const title = chapter.chapterTitle
      ? `书摘 · 《${book.title}》· ${chapter.chapterTitle}`
      : `书摘 · 《${book.title}》`
    const createdId = await data.addNote(content, title, undefined, undefined, ['阅读'])
    if (createdId) {
      toast(`已汇总本章 ${chapter.items.length} 条笔记存入小记`, 'ri-quill-pen-line')
    } else {
      toast('整章汇总存小记失败，请重试', 'ri-error-warning-line')
    }
  } catch {
    toast('整章汇总存小记失败，请重试', 'ri-error-warning-line')
  } finally {
    if (actionBusyKey.value === key) actionBusyKey.value = ''
  }
}

async function saveWholeBookNotesToNote() {
  const book = selectedBook.value
  const chapters = notesData.value?.chapters ?? []
  if (!book || !chapters.length || totalNotesInCurrentBook.value === 0) return
  const key = `book:${book.bookId}`
  if (actionBusyKey.value) return
  actionBusyKey.value = key
  try {
    const content = buildStructuredNotesMarkdown(book.title, chapters)
    const createdId = await data.addNote(
      content,
      `全书书摘 · 《${book.title}》`,
      undefined,
      undefined,
      ['阅读'],
    )
    if (createdId) {
      toast(`已汇总全书 ${totalNotesInCurrentBook.value} 条笔记存入小记`, 'ri-quill-pen-line')
    } else {
      toast('全书汇总存小记失败，请重试', 'ri-error-warning-line')
    }
  } catch {
    toast('全书汇总存小记失败，请重试', 'ri-error-warning-line')
  } finally {
    if (actionBusyKey.value === key) actionBusyKey.value = ''
  }
}

async function convertHighlightToTodo(chapterTitle: string, item: WeReadNoteItem) {
  const book = selectedBook.value
  if (!book) return
  const key = `todo:${item.id}`
  if (actionBusyKey.value) return
  actionBusyKey.value = key
  try {
    const raw = (item.thoughtText?.trim() || item.markText?.trim() || '').replace(/\s+/g, ' ')
    const title = raw.length > 48 ? `${raw.slice(0, 48)}…` : raw
    const jumpPath = buildExcerptJumpPath(book.bookId, item.id)
    const sourceLabel = `《${book.title}》${chapterTitle ? ` · ${chapterTitle}` : ''}`
    const desc = [
      item.markText?.trim() ? `原句：「${item.markText.trim()}」` : '',
      item.thoughtText?.trim() ? `想法：${item.thoughtText.trim()}` : '',
      `来源：[${sourceLabel}](${jumpPath})`,
    ].filter(Boolean).join('\n')
    await data.addTask({
      title: `[阅读] ${title || book.title}`,
      project: '',
      pr: 'P2',
      owner: session.currentUser.id,
      due: '',
      desc,
      images: [],
    })
    toast('已转为个人待办并收进收集箱', 'ri-checkbox-circle-line')
  } catch {
    toast('转成待办失败，请重试', 'ri-error-warning-line')
  } finally {
    if (actionBusyKey.value === key) actionBusyKey.value = ''
  }
}

function resolveRoomDisplayTitle(room: Room, people: Participant[]): string {
  if (!room.direct) return room.title || '未命名群聊'
  if (room.isSelfChat) return '我自己'
  const peer = people.find(p => p.roomId === room.id && p.memberId !== session.currentUser.id)
  return peer?.name || room.title || '私聊'
}

async function openShareQuoteDialog(chapterTitle: string, item: WeReadNoteItem) {
  const book = selectedBook.value
  if (!book) return
  if (isSelectedBookSecret.value) {
    toast('私密书籍不可分享至聊天', 'ri-lock-line')
    return
  }
  shareTarget.value = {
    bookId: book.bookId,
    bookTitle: book.title,
    chapterTitle,
    quote: quoteTextOf(item),
  }
  shareThoughtDraft.value = item.thoughtText?.trim() || ''
  shareDialogOpen.value = true
  shareLoadingRooms.value = true
  try {
    const res = await inbox()
    const list = (res.rooms ?? [])
      .filter(room => !room.isSelfChat)
      .map(room => ({
        id: room.id,
        label: resolveRoomDisplayTitle(room, res.people ?? []),
        kind: room.direct ? '私聊' : '群聊',
      }))
    shareRooms.value = list
    let remembered = ''
    try {
      remembered = window.localStorage?.getItem(WEREAD_LAST_SHARE_ROOM_KEY) || ''
    } catch {
      remembered = ''
    }
    const matchedRemembered = remembered && list.some(r => r.id === remembered)
    shareSelectedRoomId.value = matchedRemembered ? remembered : (list[0]?.id ?? '')
  } catch {
    shareRooms.value = []
    shareSelectedRoomId.value = ''
  } finally {
    shareLoadingRooms.value = false
  }
}

async function submitShareQuote() {
  if (!shareTarget.value || !shareSelectedRoomId.value || shareSubmitting.value) return
  shareSubmitting.value = true
  try {
    await shareWeReadQuote({
      roomId: shareSelectedRoomId.value,
      bookId: shareTarget.value.bookId,
      bookTitle: shareTarget.value.bookTitle,
      chapterTitle: shareTarget.value.chapterTitle || undefined,
      quote: shareTarget.value.quote,
      thought: shareThoughtDraft.value.trim() || undefined,
    })
    try {
      window.localStorage?.setItem(WEREAD_LAST_SHARE_ROOM_KEY, shareSelectedRoomId.value)
    } catch {
      /* ignore */
    }
    shareDialogOpen.value = false
    toast('已发送书摘金句卡到聊天', 'ri-chat-forward-line')
  } catch (cause) {
    const msg = cause instanceof Error ? cause.message : '发送金句卡失败'
    toast(msg, 'ri-error-warning-line')
  } finally {
    shareSubmitting.value = false
  }
}

function goSettings() {
  void router.push({ path: '/settings', query: { tab: 'management', field: 'weread' } })
}

function bookInitials(title: string): string {
  const clean = (title || '').trim()
  return clean.slice(0, 2) || '书'
}
</script>

<template>
  <div class="weread-study" data-testid="weread-study-view">
    <div v-if="!weread.bindingLoaded && weread.bindingLoading" class="study-loading" aria-busy="true">
      正在连接微信读书…
    </div>

    <div v-else-if="!weread.bound" class="study-unbound">
      <WaoEmptyState
        icon="ri-book-open-line"
        title="连接你的微信读书书房"
        description="绑定微信读书官方 Skill API Key 后，即可在此浏览书架、官方有声书与章节划线、一键转小记/待办/问 AI、分享书摘金句卡，并开启语音朗读。"
      >
        <template #actions>
          <WaoButton variant="primary" @click="goSettings">前往设置绑定微信读书</WaoButton>
        </template>
      </WaoEmptyState>
    </div>

    <div v-else class="study-layout">
      <!-- 左栏：书架与轻筛选胶囊 -->
      <aside class="study-shelf" aria-label="微信读书书架">
        <header class="shelf-head">
          <div class="shelf-head-top">
            <h2 class="shelf-title">阅读书房</h2>
            <button
              type="button"
              class="shelf-icon-btn"
              :disabled="weread.overviewLoading || cooldownRemainingSec > 0"
              :title="cooldownRemainingSec > 0 ? `${cooldownRemainingSec}s 后可再次刷新` : '刷新书架与阅读进度'"
              aria-label="刷新书架与阅读进度"
              @click="handleRefreshOverview"
            >
              <i class="ri-refresh-line" :class="{ 'is-spinning': weread.overviewLoading }" aria-hidden="true" />
              <span v-if="cooldownRemainingSec > 0" class="wao-tabular">{{ cooldownRemainingSec }}s</span>
            </button>
          </div>

          <label class="shelf-search">
            <i class="ri-search-line" aria-hidden="true" />
            <input
              v-model="searchQuery"
              type="search"
              placeholder="搜索书名、有声书或作者"
              aria-label="搜索书架书籍与有声书"
            />
          </label>

          <div class="shelf-tabs" role="tablist" aria-label="书架筛选">
            <button
              type="button"
              role="tab"
              class="shelf-tab"
              :class="{ active: shelfFilter === 'all' }"
              :aria-selected="shelfFilter === 'all'"
              data-testid="weread-filter-all"
              @click="setFilter('all')"
            >
              全部
            </button>
            <button
              type="button"
              role="tab"
              class="shelf-tab"
              :class="{ active: shelfFilter === 'ebooks' }"
              :aria-selected="shelfFilter === 'ebooks'"
              data-testid="weread-filter-ebooks"
              @click="setFilter('ebooks')"
            >
              电子书
            </button>
            <button
              type="button"
              role="tab"
              class="shelf-tab"
              :class="{ active: shelfFilter === 'audiobooks' }"
              :aria-selected="shelfFilter === 'audiobooks'"
              data-testid="weread-filter-audiobooks"
              @click="setFilter('audiobooks')"
            >
              有声书
            </button>
            <button
              type="button"
              role="tab"
              class="shelf-tab"
              :class="{ active: shelfFilter === 'notes' }"
              :aria-selected="shelfFilter === 'notes'"
              data-testid="weread-filter-notes"
              @click="setFilter('notes')"
            >
              有笔记
            </button>
          </div>

          <div v-if="weread.overview" class="shelf-stats" data-testid="weread-shelf-count">
            <strong class="wao-tabular">书架共 {{ weread.overview.shelfTotalCount }} 个条目</strong>
            <span class="shelf-stats-sub wao-tabular">
              {{ weread.overview.ebookCount }} 电子 · {{ weread.overview.albumCount }} 有声<template v-if="weread.overview.mpCount > 0"> · {{ weread.overview.mpCount }} 公众号</template>
            </span>
          </div>
        </header>

        <div v-if="weread.overview?.stale || weread.overviewError" class="study-stale-banner" role="status">
          <span>{{ weread.overviewError || '当前展示历史快照' }}</span>
          <button type="button" class="link-btn" @click="goSettings">更新 Key</button>
        </div>

        <div v-scroll-indicator class="shelf-list" role="listbox" aria-label="书目与有声书列表">
          <div v-if="weread.overviewLoading && !books.length && !albums.length" class="shelf-empty">正在读取书架…</div>
          <div v-else-if="!filteredShelfItems.length" class="shelf-empty">
            {{
              searchQuery.trim()
                ? '未找到匹配的书籍或有声书'
                : shelfFilter === 'audiobooks'
                  ? '书架暂无官方有声书专辑'
                  : shelfFilter === 'notes'
                    ? '暂无带划线笔记的书籍'
                    : '书架暂无书籍'
            }}
          </div>

          <template v-for="item in filteredShelfItems" :key="`${item.kind}:${item.id}`">
            <div
              v-if="item.kind === 'book'"
              class="shelf-card-wrap"
              :class="{ active: selectedKind === 'book' && selectedBook?.bookId === item.book.bookId }"
            >
              <button
                type="button"
                role="option"
                class="shelf-book-card"
                :class="{ active: selectedKind === 'book' && selectedBook?.bookId === item.book.bookId }"
                :aria-selected="selectedKind === 'book' && selectedBook?.bookId === item.book.bookId"
                :data-testid="`weread-book-${item.book.bookId}`"
                @click="selectBook(item.book)"
              >
                <img
                  v-if="bookCoverSrc(item.book)"
                  :src="bookCoverSrc(item.book)"
                  :alt="item.book.title"
                  class="book-cover-img"
                  referrerpolicy="no-referrer"
                  loading="lazy"
                  @error="markCoverFailed(`book:${item.book.bookId}`)"
                />
                <span v-else class="book-cover-fallback" aria-hidden="true">{{ bookInitials(item.book.title) }}</span>
                <div class="book-card-main">
                  <div class="book-card-title-row">
                    <span class="book-card-title">{{ item.book.title }}</span>
                    <span
                      v-if="item.book.secret === 1"
                      class="secret-chip"
                      title="私密阅读书籍，仅本人可见且不可外部分享"
                      aria-label="私密阅读书籍"
                      data-testid="weread-secret-badge"
                    ><i class="ri-lock-line" aria-hidden="true" /></span>
                  </div>
                  <div class="book-card-meta">
                    <span class="book-card-author">{{ item.book.author || '未知作者' }}</span>
                    <span class="wao-tabular">{{ item.book.progress }}% · {{ item.book.totalNoteCount }} 笔记</span>
                  </div>
                  <div class="book-progress-track" aria-hidden="true">
                    <div class="book-progress-fill" :style="{ width: `${item.book.progress}%` }" />
                  </div>
                </div>
              </button>
              <button
                type="button"
                class="shelf-quick-open"
                :title="`打开《${item.book.title}》阅读`"
                :aria-label="`打开《${item.book.title}》阅读`"
                :data-testid="`weread-quick-open-book-${item.book.bookId}`"
                @click.stop="handleOpenBook(item.book)"
              >
                <i class="ri-external-link-line" aria-hidden="true" />
              </button>
            </div>

            <div
              v-else
              class="shelf-card-wrap"
              :class="{ active: selectedKind === 'album' && selectedAlbum?.albumId === item.album.albumId }"
            >
              <button
                type="button"
                role="option"
                class="shelf-book-card is-album"
                :class="{ active: selectedKind === 'album' && selectedAlbum?.albumId === item.album.albumId }"
                :aria-selected="selectedKind === 'album' && selectedAlbum?.albumId === item.album.albumId"
                :data-testid="`weread-album-${item.album.albumId}`"
                @click="selectAlbum(item.album)"
              >
                <img
                  v-if="albumCoverSrc(item.album)"
                  :src="albumCoverSrc(item.album)"
                  :alt="item.album.title"
                  class="book-cover-img"
                  referrerpolicy="no-referrer"
                  loading="lazy"
                  @error="markCoverFailed(`album:${item.album.albumId}`)"
                />
                <span v-else class="book-cover-fallback is-album-cover" aria-hidden="true">
                  <i class="ri-headphone-line" />
                </span>
                <div class="book-card-main">
                  <div class="book-card-title-row">
                    <span class="book-card-title">{{ item.album.title }}</span>
                    <span class="audio-chip" data-testid="weread-album-badge">有声</span>
                  </div>
                  <div class="book-card-meta">
                    <span class="book-card-author">{{ item.album.author || '官方有声书专辑' }}</span>
                    <span>微信听书</span>
                  </div>
                </div>
              </button>
              <button
                type="button"
                class="shelf-quick-open is-audio"
                :title="`播放有声书《${item.album.title}》`"
                :aria-label="`播放有声书《${item.album.title}》`"
                :data-testid="`weread-quick-open-album-${item.album.albumId}`"
                @click.stop="handleOpenAlbum(item.album)"
              >
                <i class="ri-headphone-line" aria-hidden="true" />
              </button>
            </div>
          </template>
        </div>
      </aside>

      <!-- 右栏：沉浸式划线消化台 / 官方有声书直达台 -->
      <section
        ref="detailPaneRef"
        v-scroll-indicator
        class="study-detail"
        :class="{ 'has-speech-bar': speech.active }"
        aria-label="书籍划线与官方听书"
      >
        <!-- 官方有声书专辑详情视图 -->
        <template v-if="selectedKind === 'album' && selectedAlbum">
          <header class="book-header-card is-album-header" data-testid="weread-album-detail">
            <img
              v-if="selectedAlbumCover"
              :src="selectedAlbumCover"
              :alt="selectedAlbum.title"
              class="head-cover-img"
              referrerpolicy="no-referrer"
              @error="markCoverFailed(`album:${selectedAlbum.albumId}`)"
            />
            <div v-else class="head-cover-fallback is-album-cover" aria-hidden="true">
              <i class="ri-headphone-line" />
            </div>
            <div class="book-header-main">
              <div class="book-header-title-row">
                <h1 class="book-header-title">《{{ selectedAlbum.title }}》</h1>
                <span class="audio-pill">
                  <i class="ri-headphone-line" aria-hidden="true" />
                  <span>官方微信听书专辑</span>
                </span>
                <span v-if="selectedAlbum.secret === 1" class="secret-pill">
                  <i class="ri-lock-line" aria-hidden="true" />
                  <span>私密专辑</span>
                </span>
              </div>
              <div class="book-header-meta">
                <span>{{ selectedAlbum.author || '微信读书官方有声书' }}</span>
                <span>复用官方播放链接</span>
                <span>切回消息与待办音频不断流</span>
              </div>
            </div>
            <div class="book-header-actions">
              <a
                class="reader-link-btn is-audio"
                :href="activeAlbumLink"
                target="_blank"
                rel="noopener noreferrer"
                data-testid="weread-album-play-btn"
                @click.prevent="handleOpenSelectedAlbum"
              >
                <i class="ri-headphone-line" aria-hidden="true" />
                <span>播放官方有声书 ↗</span>
              </a>
              <WaoButton
                variant="secondary"
                size="small"
                data-testid="weread-album-relay-btn"
                @click="copyMobileRelayLink({ bookId: selectedAlbum.albumId, title: selectedAlbum.title, readerLink: selectedAlbum.readerLink, deepLink: selectedAlbum.deepLink })"
              >
                <i class="ri-smartphone-line" aria-hidden="true" />手机接力
              </WaoButton>
            </div>
          </header>

          <div class="album-compliance-card">
            <div class="album-compliance-head">
              <i class="ri-headphone-line" aria-hidden="true" />
              <strong>官方微信听书说明</strong>
            </div>
            <p class="album-compliance-text">
              在 Mac 桌面端点击「播放官方有声书」将通过独立原生阅读窗（<code>weread.qq.com</code>）播放，切回【消息】或【待办】时音频持续不断流，并支持 <code>⌘⇧B</code> 老板键一键隐匿/唤回；纯浏览器环境将优雅在新标签直达微信读书官方网页播放器。
            </p>
          </div>
        </template>

        <!-- 无选中项 -->
        <WaoEmptyState
          v-else-if="!selectedBook"
          icon="ri-book-read-line"
          title="选择一本书开始整理划线"
          description="从左侧书架选择任意电子书或有声书，查看按章节整理的划线原文与个人想法。"
        />

        <!-- 电子书划线与行动闭环视图 -->
        <template v-else>
          <header class="book-header-card">
            <img
              v-if="selectedBookCover"
              :src="selectedBookCover"
              :alt="selectedBook.title"
              class="head-cover-img"
              referrerpolicy="no-referrer"
              @error="markCoverFailed(`book:${selectedBook.bookId}`)"
            />
            <div v-else class="head-cover-fallback" aria-hidden="true">{{ bookInitials(selectedBook.title) }}</div>
            <div class="book-header-main">
              <div class="book-header-title-row">
                <h1 class="book-header-title">《{{ selectedBook.title }}》</h1>
                <span v-if="isSelectedBookSecret" class="secret-pill" data-testid="weread-detail-secret-pill">
                  <i class="ri-lock-line" aria-hidden="true" />
                  <span>私密书籍 · 禁止分享</span>
                </span>
              </div>
              <div class="book-header-meta wao-tabular">
                <span>{{ selectedBook.author || '未知作者' }}</span>
                <span>已读 {{ selectedBook.progress }}%</span>
                <span v-if="selectedBook.readingTimeSec > 0">累计 {{ formatWeReadDurationLong(selectedBook.readingTimeSec) }}</span>
                <span>{{ totalNotesInCurrentBook }} 条可导出划线与想法</span>
              </div>
              <div class="book-header-progress" aria-hidden="true">
                <div class="book-header-progress-fill" :style="{ width: `${selectedBook.progress}%` }" />
              </div>
            </div>
            <div class="book-header-actions">
              <button
                type="button"
                class="tts-entry-btn"
                :class="{ active: isSpeakingCurrentBook && speech.isPlaying }"
                :disabled="totalNotesInCurrentBook === 0"
                data-testid="weread-tts-notes-btn"
                @click="handleReadBookNotes()"
              >
                <i :class="isSpeakingCurrentBook && speech.isPlaying ? 'ri-pause-circle-line' : 'ri-headphone-line'" aria-hidden="true" />
                <span>{{ isSpeakingCurrentBook && speech.isPlaying ? '暂停朗读' : '朗读笔记' }}</span>
              </button>
              <a
                v-if="activeReaderLink"
                class="reader-link-btn"
                :href="activeReaderLink"
                target="_blank"
                rel="noopener noreferrer"
                data-testid="weread-detail-reader-link"
                @click.prevent="handleOpenReaderLink"
              >
                继续阅读 ↗
              </a>
              <button
                type="button"
                class="relay-link-btn"
                title="复制手机微信读书原版 AI 朗读接力深链"
                data-testid="weread-mobile-relay-btn"
                @click="copyMobileRelayLink(selectedBook, notesData?.book?.readerLink)"
              >
                <i class="ri-smartphone-line" aria-hidden="true" />
                <span>手机 AI 朗读</span>
              </button>
              <button
                type="button"
                class="relay-link-btn"
                :disabled="totalNotesInCurrentBook === 0 || actionBusyKey === `book:${selectedBook.bookId}`"
                title="将本书全部划线与想法汇总为 1 条结构化 Markdown 小记"
                data-testid="weread-save-book-notes-btn"
                @click="saveWholeBookNotesToNote"
              >
                <i class="ri-quill-pen-line" aria-hidden="true" />
                <span>全书存小记</span>
              </button>
              <WaoButton
                variant="secondary"
                size="small"
                :loading="loadingNotes"
                @click="loadBookNotes(selectedBook.bookId, true)"
              >
                刷新划线
              </WaoButton>
            </div>
          </header>

          <div v-if="notesError" class="study-stale-banner" role="alert">
            <span>{{ notesError }}</span>
          </div>

          <div v-if="loadingNotes && !notesData" class="notes-loading">正在同步本书划线与想法…</div>
          <WaoEmptyState
            v-else-if="!notesData?.chapters?.length"
            icon="ri-mark-pen-line"
            title="本书暂无可导出的划线或想法"
            description="在微信读书中对喜欢的内容划线或写下想法，点击右上角「刷新划线」即可同步到这里。"
          />
          <div v-else class="chapters-stream">
            <div class="notes-search-bar" data-testid="weread-note-search-bar">
              <label class="notes-search-field">
                <i class="ri-search-line" aria-hidden="true" />
                <input
                  v-model="noteSearchQuery"
                  type="search"
                  placeholder="搜索本书划线正文、想法或章节名…"
                  aria-label="搜索本书笔记"
                  data-testid="weread-note-search-input"
                />
              </label>
              <span
                v-if="noteSearchQuery.trim()"
                class="notes-search-count wao-tabular"
                data-testid="weread-note-search-count"
              >
                命中 {{ matchedNotesCount }} / {{ totalNotesInCurrentBook }} 条
              </span>
              <button
                v-if="noteSearchQuery.trim()"
                type="button"
                class="notes-search-clear"
                data-testid="weread-note-search-clear"
                @click="noteSearchQuery = ''"
              >
                清空
              </button>
            </div>

            <div v-if="noteSearchQuery.trim() && !filteredChapters.length" class="notes-search-empty">
              <span>未找到包含「{{ noteSearchQuery.trim() }}」的划线或想法</span>
              <button type="button" class="notes-search-clear" @click="noteSearchQuery = ''">清空搜索</button>
            </div>

            <section v-for="chapter in filteredChapters" :key="chapter.chapterUid" class="chapter-group">
              <div class="chapter-head">
                <h3 class="chapter-title">{{ chapter.chapterTitle }}</h3>
                <button
                  type="button"
                  class="chapter-save-btn"
                  :disabled="actionBusyKey === `chapter:${chapter.chapterUid}`"
                  :title="`将《${chapter.chapterTitle}》的 ${chapter.items.length} 条笔记汇总存为 1 条小记`"
                  data-testid="weread-save-chapter-notes-btn"
                  @click="saveChapterNotesToNote(chapter)"
                >
                  <i class="ri-quill-pen-line" aria-hidden="true" />
                  <span>整章存小记</span>
                </button>
              </div>
              <article
                v-for="item in chapter.items"
                :key="item.id"
                class="note-card"
                :class="{
                  'is-speaking': isNoteSpeaking(item.id),
                  'is-active': activeExcerptKey === item.id,
                  'is-jump-highlighted': highlightedNoteId === item.id,
                }"
                :data-note-id="item.id"
                :data-jump-highlighted="highlightedNoteId === item.id ? 'true' : undefined"
                data-testid="weread-note-item"
                tabindex="0"
                @mouseenter="activateExcerpt(item.id)"
                @mouseleave="deactivateExcerpt(item.id)"
                @focusin="activateExcerpt(item.id)"
                @focusout="deactivateExcerpt(item.id, $event)"
                @contextmenu="openExcerptMenu($event, chapter.chapterTitle, item)"
              >
                <div v-if="isNoteSpeaking(item.id)" class="note-speaking-indicator" data-testid="weread-note-speaking-badge">
                  <i :class="speech.isPlaying ? 'ri-volume-up-line' : 'ri-pause-circle-line'" aria-hidden="true" />
                  <span>{{ speech.isPlaying ? '正在朗读此条笔记' : '朗读已暂停' }}</span>
                </div>
                <blockquote v-if="item.markText" class="note-quote" data-testid="weread-note-quote">
                  「<template v-for="(seg, idx) in splitHighlightSegments(item.markText, noteSearchQuery)" :key="idx"><mark v-if="seg.hit" class="note-search-mark" data-testid="weread-note-mark">{{ seg.text }}</mark><template v-else>{{ seg.text }}</template></template>」
                </blockquote>
                <div v-if="item.thoughtText" class="note-thought" data-testid="weread-note-thought">
                  <span class="note-thought-label"><i class="ri-chat-quote-line" aria-hidden="true" />我的想法：</span><template v-for="(seg, idx) in splitHighlightSegments(item.thoughtText, noteSearchQuery)" :key="idx"><mark v-if="seg.hit" class="note-search-mark" data-testid="weread-note-mark">{{ seg.text }}</mark><template v-else>{{ seg.text }}</template></template>
                </div>
                <footer class="note-card-foot">
                  <span class="note-date wao-tabular">{{ item.createdAt || '' }}</span>
                  <div
                    v-if="activeExcerptKey === item.id"
                    class="note-actions"
                    data-testid="weread-excerpt-hover-bar"
                  >
                    <button
                      type="button"
                      class="note-act-btn is-primary"
                      :disabled="actionBusyKey === `note:${item.id}`"
                      data-testid="weread-action-note"
                      @click="saveHighlightToNote(chapter.chapterTitle, item)"
                    >
                      <i class="ri-quill-pen-line" aria-hidden="true" />存小记
                    </button>
                    <button
                      type="button"
                      class="note-act-btn"
                      :disabled="actionBusyKey === `todo:${item.id}`"
                      data-testid="weread-action-todo"
                      @click="convertHighlightToTodo(chapter.chapterTitle, item)"
                    >
                      <i class="ri-checkbox-circle-line" aria-hidden="true" />转待办
                    </button>
                    <button
                      type="button"
                      class="note-act-btn"
                      :class="{ 'is-speaking-btn': isNoteSpeaking(item.id) }"
                      :title="
                        isNoteSpeaking(item.id)
                          ? (speech.isPlaying ? '暂停朗读' : '继续朗读')
                          : '从本条开始朗读'
                      "
                      data-testid="weread-action-speak"
                      @click="handleReadBookNotes(item.id)"
                    >
                      <i
                        :class="
                          isNoteSpeaking(item.id)
                            ? (speech.isPlaying ? 'ri-pause-circle-line' : 'ri-play-circle-line')
                            : 'ri-headphone-line'
                        "
                        aria-hidden="true"
                      />{{
                        isNoteSpeaking(item.id)
                          ? (speech.isPlaying ? '暂停' : '继续')
                          : '朗读'
                      }}
                    </button>
                    <button
                      type="button"
                      class="note-act-btn note-act-more"
                      aria-haspopup="menu"
                      aria-label="更多书摘操作"
                      title="更多书摘操作（发金句、问 AI 等）"
                      data-testid="weread-action-more"
                      @click="openExcerptMenuFromButton($event, chapter.chapterTitle, item)"
                    >
                      <i class="ri-more-fill" aria-hidden="true" />更多
                    </button>
                  </div>
                </footer>
              </article>
            </section>
          </div>
        </template>
      </section>
    </div>

    <ContextActionMenu ref="excerptContextMenuRef" />

    <SettingsDialogShell
      v-if="shareDialogOpen && shareTarget"
      title="发送书摘金句卡到聊天"
      description="将这段公开书摘与个人短评分享至私聊或群聊，对方可一键收藏为小记。"
      width="520px"
      @close="shareDialogOpen = false"
    >
      <div class="share-dialog-body">
        <div class="share-preview">
          <div class="share-preview-book">《{{ shareTarget.bookTitle }}》<span v-if="shareTarget.chapterTitle"> · {{ shareTarget.chapterTitle }}</span></div>
          <blockquote class="note-quote">「{{ shareTarget.quote }}」</blockquote>
        </div>

        <div class="share-field">
          <label class="share-field-label" for="weread-share-room">选择接收会话</label>
          <div v-if="shareLoadingRooms" class="share-hint">正在读取会话列表…</div>
          <select
            v-else
            id="weread-share-room"
            v-model="shareSelectedRoomId"
            class="share-select"
          >
            <option v-if="!shareRooms.length" value="">暂无可发送会话</option>
            <option v-for="room in shareRooms" :key="room.id" :value="room.id">
              [{{ room.kind }}] {{ room.label }}
            </option>
          </select>
        </div>

        <div class="share-field">
          <label class="share-field-label" for="weread-share-thought">附一句短评（可选）</label>
          <textarea
            id="weread-share-thought"
            v-model="shareThoughtDraft"
            class="share-textarea"
            rows="3"
            maxlength="500"
            placeholder="写下你的共鸣或想法…"
          />
        </div>
      </div>

      <template #footer>
        <WaoButton variant="ghost" size="small" :disabled="shareSubmitting" @click="shareDialogOpen = false">
          取消
        </WaoButton>
        <WaoButton
          variant="primary"
          size="small"
          :loading="shareSubmitting"
          :disabled="!shareSelectedRoomId"
          @click="submitShareQuote"
        >
          发送金句卡
        </WaoButton>
      </template>
    </SettingsDialogShell>
  </div>
</template>

<style scoped>
.weread-study {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--wao-bg-page);
  color: var(--wao-text);
}

.study-loading,
.study-unbound {
  flex: 1;
  display: grid;
  place-items: center;
  padding: var(--wao-space-4);
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
}

.study-layout {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 308px minmax(0, 1fr);
}

.study-shelf {
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
}

.shelf-head {
  display: grid;
  gap: 10px;
  padding: 14px 14px 10px;
  border-bottom: 1px solid var(--wao-divider);
}

.shelf-head-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.shelf-title {
  margin: 0;
  font-size: var(--wao-font-section);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}

.shelf-icon-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.shelf-icon-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.shelf-search {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  height: 34px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
}

.shelf-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-help);
}

.shelf-search input:focus {
  outline: none;
}

.shelf-tabs {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 3px;
  padding: 3px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-segment-track);
  border: 1px solid var(--wao-divider);
}

.shelf-tab {
  border: 0;
  border-radius: var(--wao-radius-pill);
  background: transparent;
  color: var(--wao-text-3);
  padding: 5px 4px;
  font: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}

.shelf-tab.active {
  background: var(--wao-segment-active);
  color: var(--wao-weread-accent);
  font-weight: 600;
}

.shelf-stats {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
}

.shelf-stats-sub {
  color: var(--wao-text-3);
}

.study-stale-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 10px 14px 0;
  padding: 8px 10px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-warning-bg);
  border: 1px solid var(--wao-warning-line);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-caption);
}

.link-btn {
  border: 0;
  background: transparent;
  color: var(--wao-primary-text);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  padding: 0;
}

.shelf-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.shelf-empty {
  padding: var(--wao-space-3);
  text-align: center;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}

.shelf-card-wrap {
  position: relative;
  display: flex;
  align-items: center;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.shelf-card-wrap:hover {
  background: var(--wao-bg-hover);
}

.shelf-card-wrap.active {
  background: var(--wao-weread-accent-soft);
  border-color: var(--wao-weread-accent-line);
}

.shelf-book-card {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 8px 9px 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  text-align: left;
  cursor: pointer;
  font: inherit;
}

.shelf-quick-open {
  width: 28px;
  height: 28px;
  margin-right: 6px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
  cursor: pointer;
}

.shelf-quick-open:hover {
  background: var(--wao-bg-card);
  border-color: var(--wao-line-control);
  color: var(--wao-weread-accent);
}

.shelf-quick-open.is-audio {
  color: var(--wao-speech-audio-fg);
}

.book-cover-img,
.book-cover-fallback {
  width: 34px;
  height: 46px;
  border-radius: var(--wao-radius-checkbox);
  flex-shrink: 0;
  object-fit: cover;
}

.book-cover-fallback {
  display: grid;
  place-items: center;
  background: var(--wao-weread-cover-bg);
  color: var(--wao-weread-cover-fg);
  font-size: var(--wao-font-caption);
  font-weight: 600;
}

.book-cover-fallback.is-album-cover,
.head-cover-fallback.is-album-cover {
  background: var(--wao-speech-audio-bg);
  color: var(--wao-speech-audio-fg);
  border: 1px solid var(--wao-speech-audio-line);
}

.book-card-main {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 3px;
}

.book-card-title-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.book-card-title {
  font-size: var(--wao-font-help);
  font-weight: 600;
  color: var(--wao-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.secret-chip {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--wao-font-caption);
  padding: 2px 5px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.audio-chip {
  flex-shrink: 0;
  font-size: var(--wao-font-caption);
  padding: 0 6px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-speech-audio-bg);
  border: 1px solid var(--wao-speech-audio-line);
  color: var(--wao-speech-audio-fg);
  font-weight: 600;
}

.book-card-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.book-card-author {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.book-progress-track {
  height: 4px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-divider);
  overflow: hidden;
}

.book-progress-fill {
  height: 100%;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-weread-accent);
}

.study-detail {
  min-height: 0;
  overflow-y: auto;
  padding: var(--wao-space-3);
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
}

.study-detail.has-speech-bar {
  padding-bottom: 92px;
}

.book-header-card {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wao-space-2);
  padding: var(--wao-space-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
}

.head-cover-img,
.head-cover-fallback {
  width: 48px;
  height: 64px;
  border-radius: var(--wao-radius-control);
  flex-shrink: 0;
  object-fit: cover;
}

.head-cover-fallback {
  display: grid;
  place-items: center;
  background: var(--wao-weread-cover-bg);
  color: var(--wao-weread-cover-fg);
  font-size: var(--wao-font-body);
  font-weight: 600;
}

.book-header-main {
  flex: 1;
  min-width: 200px;
  display: grid;
  gap: 6px;
}

.book-header-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.book-header-title {
  margin: 0;
  font-size: var(--wao-font-section);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  text-wrap: balance;
}

.secret-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-warning-bg);
  border: 1px solid var(--wao-warning-line);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-caption);
  font-weight: 500;
}

.audio-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 9px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-speech-audio-bg);
  border: 1px solid var(--wao-speech-audio-line);
  color: var(--wao-speech-audio-fg);
  font-size: var(--wao-font-caption);
  font-weight: 600;
}

.book-header-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.book-header-progress {
  height: 6px;
  max-width: 280px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub-2);
  overflow: hidden;
}

.book-header-progress-fill {
  height: 100%;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-weread-accent);
}

.book-header-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.tts-entry-btn,
.relay-link-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 10px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  cursor: pointer;
}

.tts-entry-btn:hover:not(:disabled),
.relay-link-btn:hover:not(:disabled) {
  border-color: var(--wao-speech-pill-active-line);
  background: var(--wao-speech-pill-active-bg);
  color: var(--wao-speech-pill-active-fg);
}

.tts-entry-btn.active {
  background: var(--wao-speech-pill-active-bg);
  border-color: var(--wao-speech-pill-active-line);
  color: var(--wao-speech-pill-active-fg);
}

.tts-entry-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.reader-link-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 11px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-weread-accent-line);
  background: var(--wao-weread-accent-soft);
  color: var(--wao-weread-accent);
  font-size: var(--wao-font-caption);
  font-weight: 600;
  text-decoration: none;
}

.reader-link-btn.is-audio {
  border-color: var(--wao-speech-audio-line);
  background: var(--wao-speech-audio-bg);
  color: var(--wao-speech-audio-fg);
}

.album-compliance-card {
  display: grid;
  gap: 8px;
  padding: var(--wao-space-2);
  border-radius: var(--wao-radius-card);
  border: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
}

.album-compliance-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-body);
  color: var(--wao-text);
}

.album-compliance-text {
  margin: 0;
  font-size: var(--wao-font-help);
  line-height: var(--wao-line-body);
  color: var(--wao-text-2);
}

.notes-loading {
  padding: var(--wao-space-3);
  text-align: center;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
}

.chapters-stream {
  display: grid;
  gap: var(--wao-space-3);
}

.notes-search-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
}

.notes-search-field {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--wao-text-3);
}

.notes-search-field input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-help);
}

.notes-search-field input:focus {
  outline: none;
}

.notes-search-count {
  flex: none;
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-weread-accent-soft);
  color: var(--wao-weread-accent);
  font-size: var(--wao-font-caption);
  font-weight: 600;
}

.notes-search-clear {
  flex: none;
  padding: 3px 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.notes-search-clear:hover {
  border-color: var(--wao-weread-accent-line);
  color: var(--wao-weread-accent);
}

.notes-search-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: var(--wao-space-3);
  border: 1px dashed var(--wao-line);
  border-radius: var(--wao-radius-card);
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}

.chapter-group {
  display: grid;
  gap: 10px;
}

.chapter-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 4px;
  border-bottom: 1px solid var(--wao-divider);
}

.chapter-title {
  margin: 0;
  font-size: var(--wao-font-help);
  font-weight: 600;
  color: var(--wao-text-3);
  min-width: 0;
}

.chapter-save-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.chapter-save-btn:hover:not(:disabled) {
  border-color: var(--wao-weread-accent-line);
  background: var(--wao-weread-accent-soft);
  color: var(--wao-weread-accent);
}

.chapter-save-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.note-card {
  display: grid;
  gap: 10px;
  padding: 14px 16px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  contain: layout style;
  transition: background-color 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
}

.note-card:focus-visible {
  outline: 2px solid var(--wao-weread-accent);
  outline-offset: 1px;
}

.note-card.is-active {
  border-color: var(--wao-line-control);
}

.note-card.is-jump-highlighted {
  background: var(--wao-weread-accent-soft);
  border-color: var(--wao-weread-accent-line);
  outline: 2px solid var(--wao-weread-accent-line);
  outline-offset: -1px;
}

.note-card.is-speaking {
  background: var(--wao-speech-highlight-bg);
  border-color: var(--wao-speech-highlight-line);
  box-shadow: var(--wao-speech-highlight-ring);
}

.note-speaking-indicator {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  width: fit-content;
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-speech-badge-bg);
  color: var(--wao-speech-badge-fg);
  font-size: var(--wao-font-caption);
  font-weight: 600;
}

.note-quote {
  margin: 0;
  padding-left: 12px;
  border-left: 3px solid var(--wao-weread-accent);
  font-size: var(--wao-font-body);
  line-height: var(--wao-line-body);
  color: var(--wao-text);
}

.note-card.is-speaking .note-quote {
  border-left-color: var(--wao-speech-highlight-accent);
}

.note-thought {
  padding: 9px 12px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-weread-thought-bg);
  border: 1px solid var(--wao-weread-thought-line);
  font-size: var(--wao-font-help);
  line-height: 1.6;
  color: var(--wao-text-2);
}

.note-thought-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-weight: 600;
  color: var(--wao-text);
}

.note-search-mark {
  padding: 0 3px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-weread-mark-bg);
  color: var(--wao-weread-mark-fg);
  font-weight: 600;
}

.note-card-foot {
  min-height: 28px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.note-date {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.note-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.note-act-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  cursor: pointer;
}

.note-act-btn:hover:not(:disabled) {
  border-color: var(--wao-weread-accent-line);
  color: var(--wao-weread-accent);
}

.note-act-btn.is-primary {
  background: var(--wao-weread-accent-soft);
  border-color: var(--wao-weread-accent-line);
  color: var(--wao-weread-accent);
}

.note-act-more {
  color: var(--wao-text-3);
}

.note-act-more:hover:not(:disabled) {
  color: var(--wao-text);
  border-color: var(--wao-line-control);
}

.note-card.is-speaking .note-act-btn {
  background: var(--wao-bg-card);
}

.note-card.is-speaking .note-act-btn.is-primary {
  background: var(--wao-bg-card);
  border-color: var(--wao-weread-accent-line);
  color: var(--wao-weread-accent);
}

.note-act-btn.is-speaking-btn {
  background: var(--wao-speech-pill-active-bg);
  border-color: var(--wao-speech-pill-active-line);
  color: var(--wao-speech-pill-active-fg);
}

.note-act-btn.is-locked,
.note-act-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.share-dialog-body {
  display: grid;
  gap: 14px;
}

.share-preview {
  display: grid;
  gap: 8px;
  padding: 12px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-divider);
}

.share-preview-book {
  font-size: var(--wao-font-caption);
  font-weight: 600;
  color: var(--wao-weread-accent);
}

.share-field {
  display: grid;
  gap: 6px;
}

.share-field-label {
  font-size: var(--wao-font-help);
  font-weight: 500;
  color: var(--wao-text-2);
}

.share-hint {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.share-select,
.share-textarea {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-input);
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-body);
}

.is-spinning {
  animation: wereadSpin 0.9s linear infinite;
}

@keyframes wereadSpin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

@media (max-width: 820px) {
  .study-layout {
    grid-template-columns: 1fr;
  }

  .study-shelf {
    border-right: 0;
    border-bottom: 1px solid var(--wao-line);
    max-height: 44vh;
  }
}
</style>
