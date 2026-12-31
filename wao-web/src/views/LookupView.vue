<script setup lang="ts">
import { computed, ref, shallowRef, onMounted, onBeforeUnmount, watch, onActivated, nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useSessionStore } from '@/stores/session'
import { searchWords, updateWord, type Word, type Language } from '@/api/lookup'
import { invalidateWordbook, wordbookCache } from '@/composables/wordbookCache'
import { parseLookupDefinition, shortEnglish, type LookupInput } from '@/composables/lookup'
import { stripLookupMarkdown } from '@/utils/lookupMarkdown'
import { isSameLookupWord } from '@/utils/lookupTokens'
import LookupCard from '@/components/lookup/LookupCard.vue'
import LookupIpa from '@/components/lookup/LookupIpa.vue'
import LookupFlashcardReview from '@/components/lookup/LookupFlashcardReview.vue'
import { useLookupVoice } from '@/composables/lookupVoice'
import {
  buildReviewQueue,
  fetchReviewWordPool,
  readVocabReviewStore,
} from '@/utils/vocabReview'
import WaoCard from '@/components/ui/WaoCard.vue'
import WaoEmptyState from '@/components/ui/WaoEmptyState.vue'
import WaoButton from '@/components/ui/WaoButton.vue'

const route = useRoute()
const router = useRouter()
const session = useSessionStore()
const draft = ref(''),
  target = ref<Language | ''>('')
const highlightedTerm = ref('')
const inlineLookup = shallowRef<LookupInput>()
const inlineGeneration = ref(0)
const inlineResultRef = ref<HTMLElement>()
let lastConsumedRouteQ = ''
const search = ref(''),
  sort = ref<'recent' | 'frequent'>('recent'),
  state = ref('all'),
  page = ref(0)
const rows = ref<Word[]>([]),
  loading = ref(false),
  saving = ref(''),
  error = ref(''),
  saveError = ref('')
const removing = ref<Word>()
const loaded = ref(false)
const reviewOpen = ref(false)
const reviewPool = ref<Word[]>([])
const reviewPoolLoading = ref(false)
const reviewVersion = ref(0)
const owner = computed(() => session.readOwner)
const dueReviewCount = computed(() => {
  void reviewVersion.value
  if (!owner.value) return 0
  const pool = reviewPool.value.length ? reviewPool.value : rows.value
  if (!pool.length) return 0
  return buildReviewQueue(pool, readVocabReviewStore(owner.value), { mode: 'due' }).dueCount
})
const reviewWords = computed(() => (reviewPool.value.length ? reviewPool.value : rows.value))
const pageKey = computed(() =>
  JSON.stringify([search.value.trim(), state.value, sort.value, page.value]),
)
function preview() {
  const cached = wordbookCache(owner.value).read(pageKey.value)
  rows.value = cached ?? []
  loaded.value = !!cached
  loading.value = !!owner.value
  error.value = ''
}
function changed() {
  wordbookCache(owner.value).clear()
  void refresh()
}
const editor = ref<HTMLTextAreaElement>()
const { voice, pronounce } = useLookupVoice()
const states = [
  { value: 'all', label: '全部' },
  { value: 'learning', label: '学习中' },
  { value: 'done', label: '已掌握' },
] as const
const filtered = computed(() => !!search.value.trim() || state.value !== 'all')
const overLimit = computed(() => draft.value.length > 4000)

// 只拆出明确的词性和搭配标记，并剥离原始 Markdown 符号避免列表裸露。
const entries = computed(() =>
  rows.value.map((word) => {
    const parsed = parseLookupDefinition(word.meaning)
    return {
      word,
      ipa: parsed.ipa,
      part: parsed.part,
      meaning: stripLookupMarkdown(parsed.meaning),
      explain: stripLookupMarkdown(parsed.explain),
      example: stripLookupMarkdown(parsed.example),
    }
  }),
)
function clearDraft() {
  draft.value = ''
  editor.value?.focus()
}
function resetFilters() {
  search.value = ''
  state.value = 'all'
}
let generation = 0,
  timer: ReturnType<typeof setTimeout> | undefined
function openInlineLookup(input: LookupInput, scroll = false) {
  if (!input.text.trim() || !owner.value) return
  inlineGeneration.value++
  inlineLookup.value = { ...input, owner: owner.value }
  if (scroll) {
    void nextTick(() => {
      inlineResultRef.value?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
    })
  }
}
function closeInlineLookup() {
  inlineLookup.value = undefined
}
function locateInWordbook(term: string) {
  const trimmed = term.trim()
  if (!trimmed) return
  highlightedTerm.value = trimmed
  scrollHighlightedIntoView()
}
function query() {
  if (!draft.value.trim() || overLimit.value || !owner.value) return
  openInlineLookup({ text: draft.value.trim(), target: target.value || undefined })
}
async function refresh() {
  clearTimeout(timer)
  if (!owner.value) {
    loading.value = false
    return
  }
  const current = ++generation
  const key = pageKey.value
  loading.value = true
  error.value = ''
  try {
    const words = await searchWords({
      search: search.value.trim(),
      frequent: sort.value === 'frequent',
      mastered: state.value === 'all' ? undefined : state.value === 'done',
      page: page.value,
    })
    if (generation !== current || key !== pageKey.value) return
    if (!words.length && page.value > 0) {
      page.value--
      return
    }
    if (
      removing.value &&
      !words.some((w) => w.id === removing.value?.id && w.revision === removing.value.revision)
    )
      removing.value = undefined
    wordbookCache(owner.value).write(key, words)
    rows.value = words
    if (!search.value.trim() && state.value === 'all' && page.value === 0) {
      reviewPool.value = words
    }
    loaded.value = true
  } catch (e) {
    if (generation === current) error.value = e instanceof Error ? e.message : '单词本暂不可用'
  } finally {
    if (generation === current) loading.value = false
  }
}
async function change(word: Word, remove = false) {
  if (saving.value || !owner.value) return
  const account = owner.value
  saving.value = word.id
  saveError.value = ''
  try {
    await updateWord(word, remove ? undefined : !word.mastered)
    invalidateWordbook(account)
    if (owner.value === account) {
      rows.value = rows.value.flatMap((w) => {
        if (w.id !== word.id || w.revision !== word.revision) return [w]
        if (remove || state.value !== 'all') return []
        return [{ ...w, mastered: !w.mastered, revision: w.revision + 1 }]
      })
      reviewPool.value = reviewPool.value.flatMap((w) => {
        if (w.id !== word.id || w.revision !== word.revision) return [w]
        if (remove) return []
        return [{ ...w, mastered: !w.mastered, revision: w.revision + 1 }]
      })
      reviewVersion.value++
    }
  } catch (e) {
    if (owner.value === account)
      saveError.value = e instanceof Error ? e.message : '保存失败，请重试'
  } finally {
    if (owner.value === account) {
      saving.value = ''
      removing.value = undefined
      void refresh()
    }
  }
}
async function loadReviewPool() {
  if (!owner.value || reviewPoolLoading.value) return
  const account = owner.value
  reviewPoolLoading.value = true
  try {
    const words = await fetchReviewWordPool()
    if (owner.value === account) {
      reviewPool.value = words
      reviewVersion.value++
    }
  } catch {
    /* 失败时保留已有词池，不阻断页面 */
  } finally {
    if (owner.value === account) reviewPoolLoading.value = false
  }
}
function toggleFlashcardReview() {
  if (reviewOpen.value) {
    reviewOpen.value = false
    return
  }
  inlineLookup.value = undefined
  reviewOpen.value = true
  if (!reviewPool.value.length && owner.value && (filtered.value || !loaded.value)) {
    void loadReviewPool()
  }
}
function closeFlashcardReview() {
  reviewOpen.value = false
}
function onFlashcardWordMastered(synced: Word) {
  if (!owner.value) return
  invalidateWordbook(owner.value)
  reviewPool.value = reviewPool.value.map((w) => (w.id === synced.id ? synced : w))
  rows.value = rows.value.flatMap((w) => {
    if (w.id !== synced.id) return [w]
    if (state.value === 'learning') return []
    return [synced]
  })
  reviewVersion.value++
}
function onFlashcardStoreUpdated() {
  reviewVersion.value++
}
watch(
  owner,
  () => {
    generation++
    clearTimeout(timer)
    draft.value = target.value = search.value = saving.value = error.value = saveError.value = ''
    highlightedTerm.value = ''
    inlineLookup.value = undefined
    removing.value = undefined
    reviewOpen.value = false
    reviewPool.value = []
    reviewVersion.value++
    wordbookCache(owner.value).clear()
    state.value = 'all'
    sort.value = 'recent'
    rows.value = []
    page.value = 0
    loaded.value = loading.value = false
    void refresh()
  },
  { flush: 'sync' },
)
watch([search, state, sort], () => {
  removing.value = undefined
  generation++
  page.value = 0
  clearTimeout(timer)
  preview()
  timer = setTimeout(refresh, 220)
})
watch(page, () => {
  preview()
  removing.value = undefined
  void refresh()
})
function readRouteQueryTerm(): string {
  const raw = route?.query?.q
  const value = Array.isArray(raw) ? raw[0] : raw
  return typeof value === 'string' ? value.trim() : ''
}
function isHighlightedWord(term: string): boolean {
  return !!highlightedTerm.value && isSameLookupWord(term, highlightedTerm.value)
}
function scrollHighlightedIntoView() {
  if (!highlightedTerm.value) return
  void nextTick(() => {
    const targetEl = document.querySelector<HTMLElement>('.lookup-page .entry.is-highlighted')
    targetEl?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  })
}
function applyIncomingTerm(term: string) {
  const trimmed = term.trim()
  if (!trimmed) return
  draft.value = trimmed
  highlightedTerm.value = trimmed
  scrollHighlightedIntoView()
}
function consumeRouteQuery() {
  const q = readRouteQueryTerm()
  if (!q) {
    lastConsumedRouteQ = ''
    return
  }
  if (q === lastConsumedRouteQ) return
  lastConsumedRouteQ = q
  applyIncomingTerm(q)
  if (router && route?.query && 'q' in route.query) {
    const rest = { ...route.query }
    delete rest.q
    void Promise.resolve(router.replace({ path: route.path, query: rest })).catch(() => {
      /* 测试环境或未挂载完整路由时保留已消费记录即可 */
    })
  }
}
function onLocateEvent(event: Event) {
  const detail = (event as CustomEvent<{ text?: unknown }>).detail
  if (typeof detail?.text === 'string' && detail.text.trim()) {
    lastConsumedRouteQ = detail.text.trim()
    applyIncomingTerm(detail.text)
  }
}
function focusLookupInput() {
  editor.value?.focus()
}
function isEditableTarget(targetEl: EventTarget | null): boolean {
  const el = targetEl instanceof HTMLElement ? targetEl : document.activeElement
  if (!(el instanceof HTMLElement)) return false
  if (el.isContentEditable) return true
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}
function onSlashFocusKeydown(event: KeyboardEvent) {
  if (
    event.key !== '/' ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.isComposing ||
    reviewOpen.value
  ) {
    return
  }
  if (isEditableTarget(event.target)) return
  event.preventDefault()
  focusLookupInput()
}
watch(
  () => route?.query?.q,
  () => {
    consumeRouteQuery()
  },
)
watch(rows, () => {
  if (highlightedTerm.value) scrollHighlightedIntoView()
})
let firstActivation = true
onMounted(() => {
  preview()
  consumeRouteQuery()
  void refresh()
  window.addEventListener('focus', refresh)
  window.addEventListener('wao-wordbook-change', changed)
  window.addEventListener('wao-lookup-focus-input', focusLookupInput)
  window.addEventListener('wao-lookup-locate', onLocateEvent)
  window.addEventListener('keydown', onSlashFocusKeydown)
})
onActivated(() => {
  consumeRouteQuery()
  if (!firstActivation) void refresh()
  firstActivation = false
})
onBeforeUnmount(() => {
  generation++
  clearTimeout(timer)
  window.removeEventListener('focus', refresh)
  window.removeEventListener('wao-wordbook-change', changed)
  window.removeEventListener('wao-lookup-focus-input', focusLookupInput)
  window.removeEventListener('wao-lookup-locate', onLocateEvent)
  window.removeEventListener('keydown', onSlashFocusKeydown)
})
</script>
<template>
  <main class="lookup-page">
    <div class="content">
      <header class="page-head" data-tauri-drag-region="deep">
        <h1>查词</h1>
        <div class="page-head-actions">
          <button
            type="button"
            class="flashcard-trigger"
            :class="{ 'is-active': reviewOpen }"
            :aria-pressed="reviewOpen"
            aria-label="开启闪卡复习"
            @click="toggleFlashcardReview"
          >
            <i class="ri-stack-line" aria-hidden="true" />
            <span>闪卡复习</span>
            <span
              v-if="dueReviewCount > 0"
              class="flashcard-badge"
              :aria-label="`待复习 ${dueReviewCount} 词`"
              >{{ dueReviewCount }}</span
            >
          </button>
          <WaoButton
            variant="ghost"
            aria-label="查词与翻译设置"
            @click="$router.push('/settings?tab=lookup')"
          >
            <i class="ri-settings-3-line" aria-hidden="true" />设置
          </WaoButton>
        </div>
      </header>
      <LookupFlashcardReview
        v-if="reviewOpen"
        :owner="owner"
        :words="reviewWords"
        :loading="reviewPoolLoading || (!loaded && loading)"
        @close="closeFlashcardReview"
        @word-mastered="onFlashcardWordMastered"
        @store-updated="onFlashcardStoreUpdated"
        @reload-pool="loadReviewPool"
      />
      <template v-else>
      <form class="query" @submit.prevent="query">
        <div class="input-row">
          <textarea
            ref="editor"
            v-model="draft"
            rows="2"
            placeholder="输入单词、短语或句子"
            aria-label="查词或翻译"
            :aria-invalid="overLimit"
            aria-describedby="query-help"
            spellcheck="false"
            @keydown.enter.exact="!$event.isComposing && ($event.preventDefault(), query())"
          />
          <button
            v-if="draft"
            type="button"
            class="icon-action clear"
            title="清空输入"
            aria-label="清空输入"
            @click="clearDraft"
          >
            <i class="ri-close-line" aria-hidden="true" />
          </button>
        </div>
        <div class="query-actions">
          <label class="choice language">
            <i class="ri-translate-2" aria-hidden="true" />
            <select v-model="target" aria-label="目标语言">
              <option value="">中英自动互译</option>
              <option value="ZH">译成中文</option>
              <option value="EN">译成英语</option>
            </select>
            <i class="ri-arrow-down-s-line" aria-hidden="true" />
          </label>
          <span id="query-help" class="query-help" :class="{ invalid: overLimit }">
            <span v-if="overLimit" role="alert">超出 {{ draft.length - 4000 }} 字</span>
            <span v-else-if="draft">{{ draft.length }} / 4000</span>
            <span v-else class="keyboard">Shift + Enter 换行</span>
          </span>
          <WaoButton
            type="submit"
            variant="primary"
            :disabled="!draft.trim() || overLimit || !owner"
          >
            查询<i class="ri-corner-down-left-line" aria-hidden="true" />
          </WaoButton>
        </div>
      </form>
      <section
        v-if="inlineLookup"
        ref="inlineResultRef"
        class="inline-result"
        aria-label="查词结果"
      >
        <LookupCard
          :key="inlineGeneration"
          inline
          :input="inlineLookup"
          :pinned="false"
          @close="closeInlineLookup"
          @open-panel="locateInWordbook"
        />
      </section>
      <section class="book" aria-labelledby="wordbook-title">
        <header class="book-head">
          <h2 id="wordbook-title"><i class="ri-book-open-line" aria-hidden="true" />我的单词本</h2>
          <WaoButton
            variant="ghost"
            class="refresh"
            :loading="loading"
            aria-label="刷新单词本"
            @click="refresh"
          >
            <i v-if="!loading" class="ri-refresh-line" aria-hidden="true" />刷新
          </WaoButton>
        </header>
        <WaoCard class="book-panel">
          <div class="toolbar">
            <div class="states" role="group" aria-label="学习状态">
              <button
                v-for="item in states"
                :key="item.value"
                type="button"
                :aria-pressed="state === item.value"
                @click="state = item.value"
              >
                {{ item.label }}
              </button>
            </div>
            <label class="search">
              <i class="ri-search-line" aria-hidden="true" />
              <input
                v-model="search"
                type="search"
                maxlength="160"
                aria-label="搜索单词或释义"
                placeholder="搜索单词或释义"
              />
              <button
                v-if="search"
                type="button"
                class="search-clear"
                aria-label="清空搜索"
                title="清空搜索"
                @click="search = ''"
              >
                <i class="ri-close-line" aria-hidden="true" />
              </button>
            </label>
            <label class="choice sort">
              <i class="ri-sort-desc" aria-hidden="true" />
              <select v-model="sort" aria-label="排序">
                <option value="recent">最近查过</option>
                <option value="frequent">查询最多</option>
              </select>
              <i class="ri-arrow-down-s-line" aria-hidden="true" />
            </label>
          </div>
          <div v-if="error || saveError" role="alert" class="failure">
            {{ error || saveError }}
            <WaoButton v-if="error" variant="ghost" :loading="loading" @click="refresh"
              >重试</WaoButton
            >
          </div>
          <p v-if="!loaded && loading" role="status" class="initial">正在读取单词本…</p>
          <WaoEmptyState
            v-if="loaded && !error && !rows.length"
            class="empty"
            :icon="filtered ? 'ri-search-line' : 'ri-book-open-line'"
            :title="filtered ? '没有匹配的词条' : '还没有收录单词'"
            :description="
              filtered ? '换个关键词或学习状态试试。' : '在上方输入词句查询后，会自动收录到这里。'
            "
          >
            <template #actions>
              <WaoButton v-if="filtered" variant="ghost" @click="resetFilters">清除筛选</WaoButton>
              <WaoButton v-else variant="ghost" @click="focusLookupInput">开始查词</WaoButton>
            </template>
          </WaoEmptyState>
          <article
            v-for="{ word, ipa, part, meaning, explain, example } in entries"
            :key="word.id"
            class="entry"
            :class="{ 'is-highlighted': isHighlightedWord(word.term) }"
            :aria-label="word.term"
          >
            <div class="headword">
              <div class="spoken-word">
                <button
                  class="term"
                  type="button"
                  :lang="shortEnglish(word.term) ? 'en' : undefined"
                  @click="openInlineLookup({ text: word.term, word }, true)"
                >
                  {{ word.term }}
                </button>
                <button
                  v-if="voice && shortEnglish(word.term)"
                  type="button"
                  class="icon-action audio"
                  :aria-label="'朗读 ' + word.term"
                  title="朗读英文"
                  @click="pronounce(word.term)"
                >
                  <i class="ri-volume-up-line" aria-hidden="true" />
                </button>
              </div>
              <LookupIpa v-if="shortEnglish(word.term)" :term="word.term" :fallback="ipa" compact />
            </div>
            <button
              class="definition"
              type="button"
              @click="openInlineLookup({ text: word.term, word }, true)"
            >
              <span v-if="part" class="part">{{ part }}</span
              >{{ meaning }}<span v-if="explain" class="explain-inline">{{ explain }}</span><span v-if="example" class="example">{{ example }}</span>
            </button>
            <div class="metadata">
              <span>查过 {{ word.hits }} 次</span>
              <time
                :datetime="word.lastSeen"
                :title="word.lastSeen.replace('T', ' ').slice(0, 16)"
                >{{ word.lastSeen.slice(0, 10) }}</time
              >
            </div>
            <div class="entry-actions" @keydown.esc="removing = undefined">
              <template v-if="removing?.id === word.id">
                <WaoButton variant="ghost" :disabled="!!saving" @click="removing = undefined"
                  >取消</WaoButton
                >
                <WaoButton
                  variant="danger"
                  :loading="saving === word.id"
                  :disabled="!!saving"
                  @click="change(word, true)"
                  >确认移除</WaoButton
                >
              </template>
              <template v-else>
                <WaoButton
                  class="mastery"
                  :disabled="!!saving"
                  :loading="saving === word.id"
                  :aria-pressed="word.mastered"
                  :title="word.mastered ? '改为学习中' : '标记掌握'"
                  @click="change(word)"
                >
                  <i
                    v-if="saving !== word.id"
                    :class="word.mastered ? 'ri-checkbox-circle-fill' : 'ri-checkbox-circle-line'"
                    aria-hidden="true"
                  />
                  {{ word.mastered ? '已掌握' : '标记掌握' }}
                </WaoButton>
                <button
                  class="icon-action remove"
                  type="button"
                  :aria-label="'移除 ' + word.term"
                  title="移除"
                  :disabled="!!saving"
                  @click="removing = word"
                >
                  <i class="ri-delete-bin-line" aria-hidden="true" />
                </button>
              </template>
            </div>
          </article>
          <footer v-if="page || rows.length === 50" class="pages">
            <WaoButton :disabled="loading || !page" @click="page--">上一页</WaoButton>
            第 {{ page + 1 }} 页
            <WaoButton :disabled="loading || rows.length < 50" @click="page++">下一页</WaoButton>
          </footer>
        </WaoCard>
      </section>
      </template>
    </div>
  </main>
</template>
<style scoped>
.lookup-page {
  height: 100%;
  overflow: auto;
  container-type: inline-size;
  background: var(--wao-bg-page);
  color: var(--wao-text);
  font-size: var(--wao-font-body);
}
.content {
  max-width: 1000px;
  margin: auto;
  padding: clamp(22px, 4cqi, 44px) clamp(16px, 4cqi, 40px) 72px;
}
h1,
h2 {
  margin: 0;
  line-height: 1.4;
  font-weight: 600;
}
h1 {
  font-size: var(--wao-font-title);
}
h2 {
  font-size: var(--wao-font-section);
  gap: 8px;
}
h2 i {
  font-size: 1.15em;
  color: var(--wao-text-2);
}
i {
  font-size: var(--wao-font-reading);
  line-height: 1;
  flex: none;
}
.page-head,
.page-head-actions,
.book-head,
.query-actions,
.choice,
.states,
.search,
.toolbar,
.entry-actions,
.headword,
.metadata,
.pages,
h2,
.failure {
  display: flex;
  align-items: center;
}
.page-head {
  justify-content: space-between;
  gap: 8px 16px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}
.page-head-actions {
  gap: 8px;
  margin-left: auto;
}
.flashcard-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  padding: 4px 12px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  font-weight: 500;
  white-space: nowrap;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;
}
.flashcard-trigger:hover,
.flashcard-trigger:focus-visible {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
  outline: none;
}
.flashcard-trigger.is-active {
  background: var(--wao-bg-sub-2);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
  font-weight: 600;
}
.flashcard-trigger.is-active:hover,
.flashcard-trigger.is-active:focus-visible {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong);
}
.flashcard-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub-2);
  color: var(--wao-text);
  border: 1px solid var(--wao-line-control);
  font-size: var(--wao-font-caption);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.flashcard-trigger.is-active .flashcard-badge {
  background: var(--wao-bg-card);
  color: var(--wao-text);
  border-color: var(--wao-line-strong);
}
.query-help,
.metadata,
.pages {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  gap: 5px;
}
button {
  cursor: pointer;
}
button:disabled {
  cursor: not-allowed;
}
.term,
.definition,
.states button,
.icon-action,
textarea,
input,
select {
  border: 0;
  padding: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  min-width: 0;
}
.query {
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  border-radius: var(--wao-radius-modal);
  padding: 18px 20px 14px;
  transition:
    border-color 0.15s,
    outline-color 0.15s;
}
.query:focus-within,
.search:focus-within,
.choice:focus-within {
  border-color: var(--wao-primary);
  outline: 3px solid var(--wao-primary-soft);
}
.input-row {
  position: relative;
}
textarea {
  display: block;
  width: 100%;
  resize: none;
  line-height: 1.65;
  min-height: 4.3em;
  max-height: 12em;
  field-sizing: content;
  padding-right: 32px;
  font-size: var(--wao-font-reading);
  outline: none;
}
textarea::placeholder,
input::placeholder {
  color: var(--wao-text-weak);
}
.clear {
  position: absolute;
  top: 0;
  right: 0;
}
.query-actions {
  gap: 16px;
  flex-wrap: wrap;
  padding-top: 12px;
  border-top: 1px solid var(--wao-divider);
}
.query-help {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
}
.query-actions .wao-button {
  padding: 7px 20px;
  min-height: 36px;
  gap: 10px;
  font-weight: 600;
}
.query-actions .wao-button i {
  opacity: 0.8;
}
.choice,
.search {
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-line);
  height: 34px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  background: var(--wao-bg-card);
}
.choice {
  position: relative;
  flex: none;
}
.choice i {
  position: absolute;
  left: 10px;
  pointer-events: none;
}
.choice i:last-child {
  left: auto;
  right: 8px;
}
.choice select {
  appearance: none;
  -webkit-appearance: none;
  width: 100%;
  height: 100%;
  padding: 0 30px 0 32px;
  cursor: pointer;
  outline: none;
}
.choice option {
  background: var(--wao-bg-card);
  color: var(--wao-text);
}
.language {
  background: var(--wao-bg-sub);
  border-color: var(--wao-line-control);
  color: var(--wao-text-2);
  font-weight: 500;
}
.choice:hover:not(:focus-within),
.search:hover:not(:focus-within) {
  border-color: var(--wao-line-strong);
}
.inline-result {
  margin-top: 16px;
}
.book {
  margin-top: 32px;
}
.inline-result + .book {
  margin-top: 24px;
}
.book-head {
  gap: 12px;
  margin-bottom: 10px;
}
.refresh.wao-button {
  min-height: 32px;
  padding: 4px 8px;
  gap: 5px;
  margin-left: auto;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
.refresh:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-primary-text);
}
.book-panel.wao-card {
  padding: 0;
}
.toolbar {
  padding: 10px 20px;
  gap: 12px;
  border-bottom: 1px solid var(--wao-line);
}
.states {
  gap: 6px;
  margin-right: auto;
}
.states button {
  min-height: 32px;
  padding: 0 12px;
  border-radius: var(--wao-radius-control);
  border: 1px solid transparent;
  position: relative;
  font-size: var(--wao-font-help);
  font-weight: 500;
  color: var(--wao-text-3);
  white-space: nowrap;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;
}
.states button:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.states button[aria-pressed='true'] {
  background: var(--wao-bg-sub-2);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
  font-weight: 600;
}
.search {
  flex: 0 1 248px;
  min-width: 0;
  padding: 0 8px 0 10px;
  gap: 7px;
  color: var(--wao-text-3);
}
.search input {
  width: 100%;
  color: var(--wao-text);
  outline: none;
  appearance: none;
}
.search-clear {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 22px;
  height: 22px;
  border: 0;
  padding: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-text-3);
}
.search-clear:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.entry {
  display: grid;
  grid-template-columns: minmax(155px, 23%) minmax(0, 1fr) 148px;
  grid-template-areas: 'word meaning actions' 'meta meaning actions';
  gap: 4px 24px;
  align-items: center;
  padding: 20px;
}
.entry + .entry {
  border-top: 1px solid var(--wao-divider);
}
.entry.is-highlighted {
  background: var(--wao-primary-tint);
  box-shadow: var(--wao-task-selected-shadow);
}
.headword {
  grid-area: word;
  flex-wrap: wrap;
  gap: 2px 8px;
  align-self: end;
}
.spoken-word {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.term {
  font-weight: 600;
  font-size: var(--wao-font-reading);
  line-height: 1.45;
  overflow-wrap: anywhere;
  text-align: left;
}
.term,
.definition {
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.term:hover,
.definition:hover {
  color: var(--wao-primary-text);
}
.metadata {
  grid-area: meta;
  gap: 8px;
  flex-wrap: wrap;
  align-self: start;
  font-variant-numeric: tabular-nums;
}
time::before {
  content: '·';
  margin-right: 8px;
}
.definition {
  grid-area: meaning;
  text-align: left;
  color: var(--wao-text);
  white-space: pre-wrap;
  line-height: 1.75;
  overflow-wrap: anywhere;
}
.part {
  display: inline-block;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
  background: var(--wao-bg-sub-2);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-checkbox);
  padding: 0 6px;
  margin-right: 7px;
  font-weight: 600;
}
.explain-inline {
  display: block;
  margin-top: 4px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
}
.example {
  display: block;
  margin-top: 4px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
.entry-actions {
  grid-area: actions;
  gap: 6px;
  justify-content: flex-end;
}
.entry-actions .wao-button {
  min-height: 32px;
  padding: 5px 10px;
  gap: 5px;
  font-size: var(--wao-font-help);
}
.mastery {
  color: var(--wao-text-2);
  border-color: var(--wao-line-control);
}
.mastery[aria-pressed='true'] {
  color: var(--wao-text);
  border-color: var(--wao-line-strong);
  background: var(--wao-bg-sub-2);
}
.icon-action {
  display: inline-grid;
  place-items: center;
  flex: none;
  border-radius: var(--wao-radius-control);
  width: 32px;
  height: 32px;
  color: var(--wao-text-3);
}
.audio {
  width: 26px;
  height: 26px;
  color: var(--wao-text-2);
}
.icon-action:hover:not(:disabled) {
  background: var(--wao-bg-hover);
}
.remove:hover:not(:disabled) {
  color: var(--wao-danger-strong);
  background: var(--wao-danger-bg);
}
.initial,
.empty {
  color: var(--wao-text-3);
  padding: 42px 16px;
  text-align: center;
}
.failure {
  gap: 12px;
  padding: 12px 20px;
}
.failure,
.invalid {
  color: var(--wao-danger-strong);
}
.pages {
  padding: 14px;
  justify-content: center;
  gap: 16px;
  border-top: 1px solid var(--wao-line);
}
@container (max-width:800px) {
  .entry {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas: 'word actions' 'meaning meaning' 'meta meta';
    gap: 8px 12px;
    padding: 16px 18px;
  }
  .headword {
    align-self: center;
  }
  .search {
    flex-basis: 200px;
  }
  .states {
    gap: 18px;
  }
}
@container (max-width:640px) {
  .flashcard-trigger {
    min-height: 44px;
    padding: 6px 14px;
  }
}
@container (max-width:620px) {
  .toolbar {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 12px 8px;
    padding: 12px 14px 14px;
  }
  .states {
    grid-column: 1/-1;
    gap: 8px;
    flex-wrap: wrap;
  }
  .states button {
    min-height: 40px;
    padding: 0 14px;
  }
  .search,
  .sort {
    height: 40px;
  }
  .query {
    padding: 14px;
  }
  .query-actions {
    gap: 6px;
  }
  .query-actions .wao-button {
    padding: 7px 12px;
    gap: 6px;
  }
  .keyboard {
    display: none;
  }
  .entry {
    padding: 14px;
  }
  .refresh.wao-button {
    min-height: 42px;
    padding: 0 12px;
  }
  .entry-actions .wao-button {
    min-height: 42px;
    padding: 6px 12px;
  }
  .icon-action.remove {
    width: 42px;
    height: 42px;
    min-width: 42px;
    min-height: 42px;
  }
  .book {
    margin-top: 24px;
  }
  .book-head {
    gap: 8px;
  }
}
@container (max-width:380px) {
  .content {
    padding-inline: 12px;
  }
  .query-actions {
    flex-wrap: wrap;
    justify-content: space-between;
  }
  .sort i:first-child {
    display: none;
  }
  .sort select {
    padding-left: 8px;
  }
  .query-help {
    order: 1;
  }
  .query-help:not(:has(.keyboard)) {
    flex-basis: 100%;
    text-align: right;
  }
  .query-help:has(.keyboard) {
    display: none;
  }
  .entry {
    grid-template-columns: 1fr;
    grid-template-areas: 'word' 'meaning' 'meta' 'actions';
  }
  .entry-actions {
    justify-content: flex-start;
  }
  .refresh.wao-button {
    padding-inline: 3px;
  }
}
</style>
