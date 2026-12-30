<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
  fetchWeReadBookNotes,
  formatWeReadDurationLong,
  normalizeWeReadCoverUrl,
  openWeReadBook,
  resolveWeReadReaderUrl,
  shareWeReadQuote,
  type WeReadBook,
  type WeReadBookNotes,
  type WeReadNoteItem,
} from '@/api/weread'
import { inbox, type Participant, type Room } from '@/api/conversations'
import { useWeReadStore } from '@/stores/weread'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { toast } from '@/composables/toast'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoEmptyState from '@/components/ui/WaoEmptyState.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import { vScrollIndicator } from '@/utils/scrollbar'

const router = useRouter()
const weread = useWeReadStore()
const data = useDataStore()
const session = useSessionStore()

const searchQuery = ref('')
const shelfFilter = ref<'shelf' | 'notes'>('shelf')
const selectedBookId = ref('')
const notesData = ref<WeReadBookNotes | null>(null)
const loadingNotes = ref(false)
const notesError = ref('')
const actionBusyKey = ref('')
const failedCovers = ref<Record<string, boolean>>({})
const nowMs = ref(Date.now())
let ticker: ReturnType<typeof setInterval> | null = null
let notesReqSeq = 0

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

const filteredBooks = computed(() => {
  const kw = searchQuery.value.trim().toLowerCase()
  return books.value.filter(book => {
    if (shelfFilter.value === 'notes' && book.totalNoteCount <= 0) return false
    if (!kw) return true
    return (
      book.title.toLowerCase().includes(kw)
      || book.author.toLowerCase().includes(kw)
      || book.category.toLowerCase().includes(kw)
    )
  })
})

const selectedBook = computed<WeReadBook | null>(() => {
  if (!selectedBookId.value) return filteredBooks.value[0] ?? books.value[0] ?? null
  return books.value.find(b => b.bookId === selectedBookId.value) ?? filteredBooks.value[0] ?? null
})

const isSelectedBookSecret = computed(() =>
  selectedBook.value?.secret === 1 || notesData.value?.book?.secret === 1,
)

const activeReaderLink = computed(() =>
  selectedBook.value
    ? resolveWeReadReaderUrl(selectedBook.value, notesData.value?.book?.readerLink)
    : '',
)

const selectedBookCover = computed(() => {
  const book = selectedBook.value
  if (!book || failedCovers.value[book.bookId]) return ''
  return normalizeWeReadCoverUrl(book.cover || notesData.value?.book?.cover)
})

function bookCoverSrc(book: WeReadBook): string {
  if (failedCovers.value[book.bookId]) return ''
  return normalizeWeReadCoverUrl(book.cover)
}

function markCoverFailed(bookId: string) {
  if (!bookId || failedCovers.value[bookId]) return
  failedCovers.value = { ...failedCovers.value, [bookId]: true }
}

function handleOpenReaderLink() {
  if (!selectedBook.value) return
  void openWeReadBook(selectedBook.value, notesData.value?.book?.readerLink)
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

async function initLoad() {
  await weread.loadBinding()
  if (weread.bound) {
    await weread.loadOverview(false)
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
  loadingNotes.value = true
  notesError.value = ''
  try {
    const res = await fetchWeReadBookNotes(bookId, refresh)
    if (seq !== notesReqSeq) return
    notesData.value = res
    if (res.error) notesError.value = res.error
  } catch (cause) {
    if (seq !== notesReqSeq) return
    notesError.value = cause instanceof Error ? cause.message : '拉取划线与想法失败，请稍后重试'
  } finally {
    if (seq === notesReqSeq) loadingNotes.value = false
  }
}

function selectBook(book: WeReadBook) {
  selectedBookId.value = book.bookId
}

watch(
  () => selectedBook.value?.bookId,
  bookId => {
    if (bookId && weread.bound) {
      void loadBookNotes(bookId, false)
    } else {
      notesData.value = null
    }
  },
  { immediate: true },
)

watch(
  () => session.readOwner,
  () => {
    selectedBookId.value = ''
    notesData.value = null
    void initLoad()
  },
)

onMounted(() => {
  void initLoad()
  ticker = setInterval(() => {
    nowMs.value = Date.now()
  }, 1000)
})

onBeforeUnmount(() => {
  if (ticker) clearInterval(ticker)
})

function quoteTextOf(item: WeReadNoteItem): string {
  return (item.markText || item.thoughtText || '').trim()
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
    lines.push(`——摘自《${book.title}》${chapterTitle ? ` · ${chapterTitle}` : ''}`)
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

async function convertHighlightToTodo(chapterTitle: string, item: WeReadNoteItem) {
  const book = selectedBook.value
  if (!book) return
  const key = `todo:${item.id}`
  if (actionBusyKey.value) return
  actionBusyKey.value = key
  try {
    const raw = (item.thoughtText?.trim() || item.markText?.trim() || '').replace(/\s+/g, ' ')
    const title = raw.length > 48 ? `${raw.slice(0, 48)}…` : raw
    const desc = [
      item.markText?.trim() ? `原句：「${item.markText.trim()}」` : '',
      item.thoughtText?.trim() ? `想法：${item.thoughtText.trim()}` : '',
      `来源：《${book.title}》${chapterTitle ? ` · ${chapterTitle}` : ''}`,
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
    shareSelectedRoomId.value = list[0]?.id ?? ''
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
        description="绑定微信读书官方 Skill API Key 后，即可在此浏览书架与章节划线、一键转小记/待办、分享书摘金句卡，并将 WAO 长文与录音纪要推送至微信读书。"
      >
        <template #actions>
          <WaoButton variant="primary" @click="goSettings">前往设置绑定微信读书</WaoButton>
        </template>
      </WaoEmptyState>
    </div>

    <div v-else class="study-layout">
      <!-- 左栏：书架与筛选 -->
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
              placeholder="搜索书名或作者"
              aria-label="搜索书架书籍"
            />
          </label>

          <div class="shelf-tabs" role="tablist" aria-label="书架筛选">
            <button
              type="button"
              role="tab"
              class="shelf-tab"
              :class="{ active: shelfFilter === 'shelf' }"
              :aria-selected="shelfFilter === 'shelf'"
              @click="shelfFilter = 'shelf'"
            >
              在读书架
            </button>
            <button
              type="button"
              role="tab"
              class="shelf-tab"
              :class="{ active: shelfFilter === 'notes' }"
              :aria-selected="shelfFilter === 'notes'"
              @click="shelfFilter = 'notes'"
            >
              有划线笔记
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

        <div v-scroll-indicator class="shelf-list" role="listbox" aria-label="书目列表">
          <div v-if="weread.overviewLoading && !books.length" class="shelf-empty">正在读取书架…</div>
          <div v-else-if="!filteredBooks.length" class="shelf-empty">
            {{ searchQuery.trim() ? '未找到匹配的书籍' : shelfFilter === 'notes' ? '暂无带划线笔记的书籍' : '书架暂无书籍' }}
          </div>
          <button
            v-for="book in filteredBooks"
            :key="book.bookId"
            type="button"
            role="option"
            class="shelf-book-card"
            :class="{ active: selectedBook?.bookId === book.bookId }"
            :aria-selected="selectedBook?.bookId === book.bookId"
            :data-testid="`weread-book-${book.bookId}`"
            @click="selectBook(book)"
          >
            <img
              v-if="bookCoverSrc(book)"
              :src="bookCoverSrc(book)"
              :alt="book.title"
              class="book-cover-img"
              referrerpolicy="no-referrer"
              loading="lazy"
              @error="markCoverFailed(book.bookId)"
            />
            <span v-else class="book-cover-fallback" aria-hidden="true">{{ bookInitials(book.title) }}</span>
            <div class="book-card-main">
              <div class="book-card-title-row">
                <span class="book-card-title">{{ book.title }}</span>
                <span
                  v-if="book.secret === 1"
                  class="secret-chip"
                  title="私密阅读书籍，仅本人可见且不可外部分享"
                  data-testid="weread-secret-badge"
                >🔒</span>
              </div>
              <div class="book-card-meta">
                <span class="book-card-author">{{ book.author || '未知作者' }}</span>
                <span class="wao-tabular">{{ book.progress }}% · {{ book.totalNoteCount }} 笔记</span>
              </div>
              <div class="book-progress-track" aria-hidden="true">
                <div class="book-progress-fill" :style="{ width: `${book.progress}%` }" />
              </div>
            </div>
          </button>
        </div>
      </aside>

      <!-- 右栏：沉浸式划线与想法消化台 -->
      <section v-scroll-indicator class="study-detail" aria-label="书籍划线与想法">
        <WaoEmptyState
          v-if="!selectedBook"
          icon="ri-book-read-line"
          title="选择一本书开始整理划线"
          description="从左侧书架选择任意书籍，查看按章节整理的划线原文与个人想法。"
        />
        <template v-else>
          <header class="book-header-card">
            <img
              v-if="selectedBookCover"
              :src="selectedBookCover"
              :alt="selectedBook.title"
              class="head-cover-img"
              referrerpolicy="no-referrer"
              @error="markCoverFailed(selectedBook.bookId)"
            />
            <div v-else class="head-cover-fallback" aria-hidden="true">{{ bookInitials(selectedBook.title) }}</div>
            <div class="book-header-main">
              <div class="book-header-title-row">
                <h1 class="book-header-title">《{{ selectedBook.title }}》</h1>
                <span v-if="isSelectedBookSecret" class="secret-pill" data-testid="weread-detail-secret-pill">
                  🔒 私密书籍 · 禁止分享
                </span>
              </div>
              <div class="book-header-meta wao-tabular">
                <span>{{ selectedBook.author || '未知作者' }}</span>
                <span>·</span>
                <span>已读 {{ selectedBook.progress }}%</span>
                <template v-if="selectedBook.readingTimeSec > 0">
                  <span>·</span>
                  <span>累计 {{ formatWeReadDurationLong(selectedBook.readingTimeSec) }}</span>
                </template>
                <span>·</span>
                <span>{{ totalNotesInCurrentBook }} 条可导出划线与想法</span>
              </div>
              <div class="book-header-progress" aria-hidden="true">
                <div class="book-header-progress-fill" :style="{ width: `${selectedBook.progress}%` }" />
              </div>
            </div>
            <div class="book-header-actions">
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
            <section v-for="chapter in notesData.chapters" :key="chapter.chapterUid" class="chapter-group">
              <h3 class="chapter-title">{{ chapter.chapterTitle }}</h3>
              <article v-for="item in chapter.items" :key="item.id" class="note-card" data-testid="weread-note-item">
                <blockquote v-if="item.markText" class="note-quote">「{{ item.markText }}」</blockquote>
                <div v-if="item.thoughtText" class="note-thought">
                  <span class="note-thought-label">💭 我的想法：</span>{{ item.thoughtText }}
                </div>
                <footer class="note-card-foot">
                  <span class="note-date wao-tabular">{{ item.createdAt || '' }}</span>
                  <div class="note-actions">
                    <button
                      type="button"
                      class="note-act-btn is-primary"
                      :disabled="actionBusyKey === `note:${item.id}`"
                      data-testid="weread-action-note"
                      @click="saveHighlightToNote(chapter.chapterTitle, item)"
                    >
                      <i class="ri-quill-pen-line" aria-hidden="true" />存为小记
                    </button>
                    <button
                      type="button"
                      class="note-act-btn"
                      :disabled="actionBusyKey === `todo:${item.id}`"
                      data-testid="weread-action-todo"
                      @click="convertHighlightToTodo(chapter.chapterTitle, item)"
                    >
                      <i class="ri-checkbox-circle-line" aria-hidden="true" />转成待办
                    </button>
                    <button
                      type="button"
                      class="note-act-btn"
                      :class="{ 'is-locked': isSelectedBookSecret }"
                      :disabled="isSelectedBookSecret"
                      :title="isSelectedBookSecret ? '私密书籍不可分享' : '发送书摘金句卡到聊天'"
                      data-testid="weread-action-share"
                      @click="openShareQuoteDialog(chapter.chapterTitle, item)"
                    >
                      <i :class="isSelectedBookSecret ? 'ri-lock-line' : 'ri-chat-forward-line'" aria-hidden="true" />
                      {{ isSelectedBookSecret ? '私密书籍不可分享' : '发金句卡' }}
                    </button>
                  </div>
                </footer>
              </article>
            </section>
          </div>
        </template>
      </section>
    </div>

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
  grid-template-columns: 300px minmax(0, 1fr);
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
  grid-template-columns: repeat(2, 1fr);
  gap: 4px;
  padding: 3px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-segment-track);
  border: 1px solid var(--wao-divider);
}

.shelf-tab {
  border: 0;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text-3);
  padding: 5px 8px;
  font: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 500;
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

.shelf-book-card {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 10px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  text-align: left;
  cursor: pointer;
  font: inherit;
}

.shelf-book-card:hover {
  background: var(--wao-bg-hover);
}

.shelf-book-card.active {
  background: var(--wao-weread-accent-soft);
  border-color: var(--wao-weread-accent-line);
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

.book-card-main {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 3px;
}

.book-card-title-row {
  display: flex;
  align-items: center;
  gap: 4px;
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
  font-size: var(--wao-font-caption);
  padding: 0 4px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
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
}

.secret-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-warning-bg);
  border: 1px solid var(--wao-warning-line);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-caption);
  font-weight: 500;
}

.book-header-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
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

.reader-link-btn {
  display: inline-flex;
  align-items: center;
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

.chapter-group {
  display: grid;
  gap: 10px;
}

.chapter-title {
  margin: 0;
  font-size: var(--wao-font-help);
  font-weight: 600;
  color: var(--wao-text-3);
  padding-bottom: 4px;
  border-bottom: 1px solid var(--wao-divider);
}

.note-card {
  display: grid;
  gap: 10px;
  padding: 14px 16px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
}

.note-quote {
  margin: 0;
  padding-left: 12px;
  border-left: 3px solid var(--wao-weread-accent);
  font-size: var(--wao-font-body);
  line-height: var(--wao-line-body);
  color: var(--wao-text);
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
  font-weight: 600;
  color: var(--wao-text);
}

.note-card-foot {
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
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.note-act-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px 10px;
  border: 1px solid var(--wao-line-control);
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
