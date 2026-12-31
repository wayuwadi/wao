<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { fetchAssistantStatus, type AssistantStatus } from '@/api/assistant'
import {
  fetchLifeReview,
  fetchLifeReviewHistory,
  generateLifeReview,
  type LifeReview,
  type LifeReviewHistory,
  type LifeReviewPeriod,
} from '@/api/lifeReview'
import { copyText } from '@/utils/clipboard'
import { renderMarkdown } from '@/utils/markdown'

const PERIODS: Array<{ id: LifeReviewPeriod; label: string; hint: string }> = [
  { id: 'WEEK', label: '周回顾', hint: '最近一个完整自然周' },
  { id: 'MONTH', label: '月回顾', hint: '最近一个完整自然月' },
  { id: 'YEAR', label: '年回顾', hint: '最近一个完整自然年' },
  { id: 'LIFE', label: '至今回顾', hint: '从最早真实记录到今天' },
]

const SECTIONS = [
  { key: 'pastActions' as const, title: '过去做了什么', icon: 'ri-footprint-line' },
  { key: 'meaningfulTopics' as const, title: '有意义的话题', icon: 'ri-chat-heart-line' },
  { key: 'trajectory' as const, title: '轨迹趋势假设', icon: 'ri-route-line' },
  { key: 'nextFocus' as const, title: '下次回顾时问自己', icon: 'ri-compass-discover-line' },
]

const period = ref<LifeReviewPeriod>('WEEK')
const anchorDate = ref('')
const review = ref<LifeReview | null>(null)
const history = ref<LifeReviewHistory[]>([])
const loading = ref(true)
const generating = ref(false)
const error = ref('')
const historyError = ref('')
const historyLoading = ref(false)
const generationError = ref('')
const generationTarget = ref<LifeReview | null>(null)
let viewVersion = 0
let historyVersion = 0
const assistant = ref<AssistantStatus>({ configured: false, message: '正在检查本地 Codex…' })

const hasEvidence = computed(() => (review.value?.sources.length ?? 0) > 0)
const canGenerate = computed(() => hasEvidence.value && assistant.value.configured && !generating.value && !loading.value)
const canGoNext = computed(() => {
  if (!review.value || period.value === 'LIFE') return false
  return review.value.endDate < new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
})

async function loadHistory() {
  const version = ++historyVersion
  historyLoading.value = true
  historyError.value = ''
  try {
    const result = await fetchLifeReviewHistory()
    if (version === historyVersion) history.value = result
  } catch (cause) {
    if (version === historyVersion) historyError.value = cause instanceof Error ? cause.message : '历史档案读取失败'
  } finally {
    if (version === historyVersion) historyLoading.value = false
  }
}
async function load(includeHistory = false) {
  const version = ++viewVersion
  loading.value = true
  error.value = ''
  review.value = null
  if (includeHistory) void loadHistory()
  try {
    const loaded = await fetchLifeReview(period.value, anchorDate.value || undefined)
    if (version !== viewVersion) return
    review.value = loaded
    anchorDate.value = loaded.startDate
  } catch (cause) {
    if (version === viewVersion) error.value = cause instanceof Error ? cause.message : '回顾读取失败，请重试'
  } finally {
    if (version === viewVersion) loading.value = false
  }
}

async function selectPeriod(value: LifeReviewPeriod) {
  if (period.value === value && review.value) return
  period.value = value
  anchorDate.value = ''
  await load()
}

async function move(direction: -1 | 1) {
  if (!review.value || period.value === 'LIFE' || loading.value || (direction === 1 && !canGoNext.value)) return
  const base = new Date(`${direction < 0 ? review.value.startDate : review.value.endDate}T12:00:00+08:00`)
  base.setUTCDate(base.getUTCDate() + direction)
  anchorDate.value = base.toISOString().slice(0, 10)
  await load()
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

function handleKeydown(event: KeyboardEvent) {
  if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return
  if (isEditableTarget(event.target)) return
  if (event.key === '[') {
    if (!review.value || period.value === 'LIFE' || loading.value) return
    event.preventDefault()
    void move(-1)
  } else if (event.key === ']') {
    if (!review.value || period.value === 'LIFE' || !canGoNext.value || loading.value) return
    event.preventDefault()
    void move(1)
  }
}

async function generate() {
  if (!canGenerate.value || !review.value) return
  await runGeneration(review.value)
}
async function runGeneration(target: LifeReview) {
  if (generating.value || !assistant.value.configured || !target.sources.length) return
  const version = viewVersion
  generating.value = true
  generationError.value = ''
  generationTarget.value = target
  try {
    const generated = await generateLifeReview(target.period, target.startDate)
    if (version === viewVersion && review.value?.period === target.period && review.value?.startDate === target.startDate) review.value = generated
    await loadHistory()
  } catch (cause) {
    generationError.value = cause instanceof Error ? cause.message : '回顾生成失败，现有记录没有被修改'
  } finally {
    generating.value = false
  }
}

async function openHistory(item: LifeReviewHistory) {
  period.value = item.period
  anchorDate.value = item.startDate
  await load()
  window.scrollTo({ top: 0, behavior: 'smooth' })
}

function fullText() {
  if (!review.value?.report) return ''
  return SECTIONS.map((section) =>
    `## ${section.title}\n\n${review.value!.report![section.key]}`,
  ).join('\n\n')
}

function formatTime(value: string | null) {
  if (!value) return ''
  return new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
}

onMounted(async () => {
  window.addEventListener('keydown', handleKeydown)
  void load(true)
  const [status] = await Promise.allSettled([fetchAssistantStatus()])
  assistant.value = status.status === 'fulfilled'
    ? status.value
    : { configured: false, message: 'AI 状态读取失败，请刷新重试' }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <main class="review-page wao-page-frame">
    <header class="hero">
      <h1>人生回顾</h1>
      <button v-if="review?.report" class="copy-button" @click="copyText(fullText(), '回顾全文已复制')">
        <i class="ri-file-copy-line"></i>复制全文
      </button>
    </header>

    <nav class="period-tabs" aria-label="回顾周期">
      <button v-for="item in PERIODS" :key="item.id" :class="{ active: period === item.id }" :aria-pressed="period === item.id" @click="selectPeriod(item.id)">
        <b>{{ item.label }}</b><small>{{ item.hint }}</small>
      </button>
    </nav>

    <div v-if="generating" class="inline-error generation-progress" role="status">正在生成 {{ generationTarget?.periodLabel }} 的回顾；你可以继续浏览其他周期。</div>
    <div v-if="generationError" class="inline-error" role="alert"><span>{{ generationTarget?.periodLabel }}：{{ generationError }}</span><button :disabled="generating" @click="generationTarget && runGeneration(generationTarget)">保留记录并重试</button></div>

    <section v-if="review" class="scope-bar">
      <button :disabled="period === 'LIFE' || loading" title="上一个周期 ([)" aria-label="上一个周期" @click="move(-1)"><i class="ri-arrow-left-s-line"></i></button>
      <div><b>{{ review.periodLabel }}</b><small>{{ review.coverageMessage }}</small></div>
      <button :disabled="!canGoNext || loading" title="下一个周期 (])" aria-label="下一个周期" @click="move(1)"><i class="ri-arrow-right-s-line"></i></button>
    </section>

    <div v-if="loading" class="state-card"><i class="ri-loader-4-line spin"></i><b>正在核对这段时间的真实记录…</b></div>
    <div v-else-if="error && !review" class="state-card error"><i class="ri-error-warning-line"></i><b>{{ error }}</b><button @click="load(true)">重新读取</button></div>

    <template v-else-if="review">
      <section class="coverage-grid">
        <article><i class="ri-checkbox-circle-line"></i><div><strong>{{ review.taskCount }}</strong><span>已完成任务</span></div></article>
        <article><i class="ri-message-3-line"></i><div><strong>{{ review.assistantConversationCount }}</strong><span>WAO AI 对话</span></div></article>
        <article><i class="ri-chat-3-line"></i><div><strong>{{ review.chatDayCount }}</strong><span>飞书聊天日</span></div></article>
      </section>

      <section v-if="review.report" class="report-card">
        <header><div><span>已生成存档</span><h2>{{ review.periodLabel }}</h2></div><time>{{ formatTime(review.generatedAt) }}</time></header>
        <div class="report-sections">
          <article v-for="section in SECTIONS" :key="section.key">
            <h3><i :class="section.icon"></i>{{ section.title }}</h3>
            <div class="markdown" v-html="renderMarkdown(review.report[section.key])"></div>
          </article>
        </div>
        <button class="generate-button secondary" :disabled="!canGenerate" @click="generate">
          <i :class="generating ? 'ri-loader-4-line spin' : 'ri-refresh-line'"></i>{{ generating ? '正在重新核对证据…' : '按当前记录重新生成' }}
        </button>
      </section>

      <section v-else class="empty-report">
        <span><i class="ri-route-line"></i></span>
        <h2>{{ hasEvidence ? '真实资料已就绪' : '这个周期还没有可回顾的记录' }}</h2>
        <p>{{ hasEvidence ? '生成后会保存为这个自然周期的长期档案，重新打开仍可阅读。' : '完成任务或与 WAO AI 对话后再来，不会用演示内容填空。' }}</p>
        <button class="generate-button" :disabled="!canGenerate" @click="generate">
          <i :class="generating ? 'ri-loader-4-line spin' : 'ri-sparkling-2-line'"></i>{{ generating ? '正在阅读记录并形成回顾…' : '生成这段时间的回顾' }}
        </button>
        <small v-if="!assistant.configured && hasEvidence" class="assistant-state">{{ assistant.message }}</small>
      </section>


      <section class="sources-card">
        <header><div><span>证据清单</span><h2>报告引用了什么</h2></div><em>{{ review.sources.length }} 条</em></header>
        <div v-if="review.sources.length" class="source-list">
          <component :is="source.url ? 'a' : 'div'" v-for="source in review.sources" :key="source.id" :href="source.url || undefined" class="source-row">
            <b>{{ source.id }}</b><span><strong>{{ source.title }}</strong><small>{{ source.type }}{{ source.date ? ` · ${source.date}` : '' }}</small></span><i v-if="source.url" class="ri-arrow-right-up-line"></i>
          </component>
        </div>
        <p v-else>当前周期没有真实来源。</p>
      </section>

    </template>
      <section class="history-card">
        <header><div><span>回顾档案</span><h2>过去生成的周期</h2></div></header>
        <div v-if="historyLoading" aria-busy="true"></div>
        <div v-else-if="historyError" class="inline-error" role="alert"><span>{{ historyError }}</span><button @click="loadHistory">重试读取档案</button></div>
        <p v-else-if="!history.length">还没有已生成的回顾档案。</p>
        <div v-else class="history-list">
          <button v-for="item in history" :key="`${item.period}:${item.periodKey}`" @click="openHistory(item)">
            <span><b>{{ PERIODS.find((periodItem) => periodItem.id === item.period)?.label }}</b><time>{{ item.periodLabel }}</time></span>
            <p>{{ item.excerpt }}</p><i class="ri-arrow-right-s-line"></i>
          </button>
        </div>
      </section>
  </main>
</template>

<style scoped>
.generation-progress{background:var(--wao-primary-soft)!important;color:var(--wao-text)!important}

.review-page { max-width: none; margin: 0 auto; padding: 24px 28px 60px; color: var(--wao-text); }
.hero { display: flex; align-items: center; justify-content: space-between; gap: 18px; }.hero h1 { margin: 0; font-size: var(--wao-font-title); font-weight: var(--wao-weight-heading); line-height: var(--wao-line-heading); }.copy-button { display: inline-flex; align-items: center; gap: 6px; padding: 0 13px; border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); color: var(--wao-text); cursor: pointer; font-weight: 600; }.copy-button:hover { background: var(--wao-bg-hover); }.generate-button { display: inline-flex; align-items: center; gap: 6px; border: 0; border-radius: var(--wao-radius-control); background: var(--wao-primary); color: var(--wao-on-primary); cursor: pointer; font-weight: 600; }.generate-button:hover:not(:disabled) { background: var(--wao-primary-hover); }.period-tabs { margin-top: 14px; display: grid; grid-template-columns: repeat(4,1fr); gap: 8px; }.period-tabs button { min-width: 0; padding: 11px; border: 1px solid var(--wao-line); border-radius: 10px; background: var(--wao-bg-card); color: var(--wao-text-3); cursor: pointer; text-align: left; }.period-tabs button:hover { background: var(--wao-bg-hover); color: var(--wao-text); }.period-tabs b,.period-tabs small { display: block; }.period-tabs small { margin-top: 3px; color: var(--wao-text-3); font-size: var(--wao-font-help); }.period-tabs button.active { border-color: var(--wao-line-strong); background: var(--wao-bg-hover); color: var(--wao-text); }.period-tabs button.active small { color: var(--wao-text-2); }.scope-bar { margin-top: 12px; display: grid; grid-template-columns: 44px minmax(0,1fr) 44px; align-items: center; gap: 8px; text-align: center; }.scope-bar button { width: 44px; height: 44px; border: 1px solid var(--wao-line); border-radius: 9px; background: var(--wao-bg-card); color: var(--wao-text); cursor: pointer; }.scope-bar button:hover:not(:disabled) { background: var(--wao-bg-hover); }.scope-bar button:disabled { opacity: .35; cursor: default; }.scope-bar b,.scope-bar small { display: block; }.scope-bar b { font-size: var(--wao-font-help); }.scope-bar small { margin-top: 2px; color: var(--wao-text-3); font-size: var(--wao-font-help); }.state-card { min-height: 220px; display: grid; place-items: center; align-content: center; gap: 10px; color: var(--wao-text-weak); }.state-card i { font-size: 25px; }.coverage-grid { margin-top: 16px; display: grid; grid-template-columns: repeat(3,1fr); gap: 9px; }.coverage-grid article { padding: 13px; border: 1px solid var(--wao-line); border-radius: 10px; background: var(--wao-bg-card); display: flex; align-items: center; gap: 10px; }.coverage-grid i { color: var(--wao-text-3); font-size: 21px; }.coverage-grid strong,.coverage-grid span { display: block; }.coverage-grid strong { font-size: 19px; }.coverage-grid span { color: var(--wao-text-weak); font-size: var(--wao-font-caption); }.report-card,.empty-report,.sources-card,.history-card { margin-top: 12px; border: 1px solid var(--wao-line); border-radius: 13px; background: var(--wao-bg-card); }.report-card,.sources-card,.history-card { padding: 18px; }.report-card > header,.sources-card > header,.history-card > header { display: flex; justify-content: space-between; gap: 12px; }.report-card header span,.sources-card header span,.history-card header span { color: var(--wao-text-3); font-size: var(--wao-font-caption); font-weight: 600; }.report-card h2,.sources-card h2,.history-card h2 { margin: 3px 0 0; font-size: var(--wao-font-body); }.report-card time { color: var(--wao-text-3); font-size: var(--wao-font-caption); }.report-sections { margin-top: 14px; display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 10px; }.report-sections article { padding: 14px; border-radius: 10px; background: var(--wao-bg-sub); overflow-wrap: anywhere; }.report-sections h3 { margin: 0 0 8px; font-size: var(--wao-font-caption); }.report-sections h3 i { margin-right: 6px; color: var(--wao-text-3); }.markdown { color: var(--wao-text-2); font-size: var(--wao-font-body); line-height: 1.7; }.markdown :deep(p),.markdown :deep(ul) { margin: 0 0 7px; }.markdown :deep(ul) { padding-left: 18px; }.generate-button { min-height: 40px; padding: 0 17px; }.generate-button:disabled { opacity: .45; cursor: default; }.generate-button.secondary { margin-top: 14px; border: 1px solid var(--wao-line-control); background: var(--wao-bg-card); color: var(--wao-text); }.generate-button.secondary:hover:not(:disabled) { background: var(--wao-bg-hover); }.empty-report { min-height: 235px; padding: 30px; display: grid; justify-items: center; align-content: center; text-align: center; }.empty-report > span { width: 44px; height: 44px; border-radius: 13px; display: grid; place-items: center; background: var(--wao-bg-sub); color: var(--wao-text-3); font-size: 23px; }.empty-report h2 { margin: 11px 0 4px; font-size: var(--wao-font-body); }.empty-report p { max-width: 500px; margin: 0 0 14px; color: var(--wao-text-3); font-size: var(--wao-font-help); }.assistant-state { margin-top: 8px; color: var(--wao-text-weak); }.inline-error { margin-top: 10px; padding: 10px 12px; border-radius: 9px; background: var(--wao-danger-bg); color: var(--wao-danger-strong); display: flex; align-items: center; gap: 8px; font-size: var(--wao-font-help); }.inline-error span { flex: 1; }.inline-error button { border: 0; background: transparent; color: inherit; cursor: pointer; }.sources-card em { font-style: normal; color: var(--wao-text-weak); font-size: var(--wao-font-caption); }.source-list { margin-top: 12px; display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 7px; }.source-row { min-width: 0; padding: 9px; border: 1px solid var(--wao-line); border-radius: 8px; display: flex; align-items: center; gap: 8px; color: inherit; text-decoration: none; }.source-row > b { color: var(--wao-primary-text); font-size: var(--wao-font-caption); }.source-row span { min-width: 0; flex: 1; }.source-row strong,.source-row small { display: block; overflow-wrap: anywhere; }.source-row strong { font-size: var(--wao-font-caption); }.source-row small { margin-top: 2px; color: var(--wao-text-3); font-size: var(--wao-font-help); }.history-list { margin-top: 12px; display: grid; gap: 6px; }.history-list button { padding: 10px; border: 1px solid var(--wao-line); border-radius: 8px; background: var(--wao-bg-sub); display: grid; grid-template-columns: minmax(0,145px) minmax(0,1fr) 20px; align-items: center; gap: 9px; color: inherit; cursor: pointer; text-align: left; }.history-list b,.history-list time { display: block; }.history-list b { font-size: var(--wao-font-caption); color: var(--wao-text); }.history-list time { margin-top: 2px; color: var(--wao-text-3); font-size: var(--wao-font-caption); }.history-list p { margin: 0; overflow-wrap: anywhere; color: var(--wao-text-3); font-size: var(--wao-font-caption); }.spin { animation: spin 1s linear infinite; }@keyframes spin { to { transform: rotate(360deg); } }
.review-page { line-height: 1.6; }
.review-page button { min-height: 44px; }
.review-page button:focus-visible,.source-row:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 3px; }
.hero,.report-card > header,.inline-error { flex-wrap: wrap; }
.source-row > b { flex: 0 0 auto; }
.history-list button > span { min-width: 0; overflow-wrap: anywhere; }
@media (max-width: 720px) { .review-page { padding: 16px 14px 46px; }.hero { align-items: flex-start; }.period-tabs { grid-template-columns: repeat(2,minmax(0,1fr)); }.coverage-grid { grid-template-columns: 1fr; }.report-sections,.source-list { grid-template-columns: 1fr; }.history-list button { grid-template-columns: minmax(0,1fr) 16px; }.history-list button > span,.history-list button > p { grid-column: 1; }.history-list button > i { grid-column: 2; grid-row: 1 / 3; }.scope-bar small { padding: 0 4px; }.copy-button { font-size: var(--wao-font-body); }.copy-button i { font-size: 14px; } }
</style>
