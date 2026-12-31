<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { fetchAutomationJob } from '@/api/board'
import WaoPagination from '@/components/ui/WaoPagination.vue'
import type { AutomationJob, JobRun } from '@/types'

const emit = defineEmits<{ close: [] }>()

const JOB_ID = 'job-http-performance-ai-run'
const PAGE_SIZE = 10
const job = ref<AutomationJob | null>(null)
const loading = ref(true)
const error = ref('')
const page = ref(1)
const keyword = ref('')
const statusFilter = ref<'all' | 'success' | 'failed' | 'skipped'>('all')
const dialogElement = ref<HTMLElement | null>(null)
const searchInput = ref<HTMLInputElement | null>(null)
const selected = ref<JobRun | null>(null)

const runs = computed(() =>
  (job.value?.runs ?? [])
    .map((run, order) => ({ run, order }))
    .sort((left, right) => {
      const byTime = Date.parse(right.run.runAt ?? '') - Date.parse(left.run.runAt ?? '')
      return Number.isNaN(byTime) || byTime === 0 ? left.order - right.order : byTime
    })
    .map(({ run }) => run),
)

const filteredRuns = computed(() => {
  const query = keyword.value.trim().toLowerCase()
  return runs.value.filter((run) => {
    if (statusFilter.value !== 'all' && tone(run.result) !== statusFilter.value) return false
    if (!query) return true
    const haystack = `${run.executor ?? ''} ${run.result ?? ''} ${displayTime(run)}`.toLowerCase()
    return haystack.includes(query)
  })
})

const pageCount = computed(() => Math.max(1, Math.ceil(filteredRuns.value.length / PAGE_SIZE)))
const visibleRuns = computed(() =>
  filteredRuns.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE),
)

watch([keyword, statusFilter], () => {
  page.value = 1
})

const statistics = computed(() => {
  const values = runs.value
  const measured = values.filter((run) => run.durationMs != null).map((run) => run.durationMs!)
  return {
    total: values.length,
    created: values.filter((run) => tone(run.result) === 'success').length,
    failed: values.filter((run) => tone(run.result) === 'failed').length,
    skipped: values.filter((run) => tone(run.result) === 'skipped').length,
    averageMs: measured.length
      ? Math.round(measured.reduce((sum, value) => sum + value, 0) / measured.length)
      : null,
  }
})

async function load() {
  loading.value = true
  error.value = ''
  try {
    job.value = await fetchAutomationJob(JOB_ID)
    page.value = 1
    selected.value = null
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '巡检历史读取失败，请重试'
  } finally {
    loading.value = false
  }
  if (!error.value) {
    await nextTick()
    if (searchInput.value) searchInput.value.focus()
    else dialogElement.value?.focus()
  }
}

async function openDetail(run: JobRun) {
  selected.value = run
  await nextTick()
  dialogElement.value?.scrollTo?.({ top: 0 })
}

function duration(run: JobRun) {
  return formatDurationMs(run.durationMs)
}

function formatDurationMs(milliseconds: number | null | undefined) {
  if (milliseconds == null) return '未记录'
  if (milliseconds < 1_000) return `${milliseconds} ms`
  return `${Math.max(1, Math.round(milliseconds / 1_000))} 秒`
}

function formatLocalTimestamp(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function displayTime(run: JobRun): string {
  const rawTime = run.time?.trim() ?? ''
  if (rawTime && !/^\d{4}-\d{2}-\d{2}T/.test(rawTime)) return rawTime
  if (run.runAt) return formatLocalTimestamp(run.runAt)
  if (rawTime) return formatLocalTimestamp(rawTime)
  return '未记录'
}

function tone(result: string) {
  if (result.includes('失败')) return 'failed'
  if (result.includes('跳过')) return 'skipped'
  return 'success'
}

function onWindowKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.defaultPrevented) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  }
}

onMounted(() => {
  window.addEventListener('keydown', onWindowKeydown)
  void load()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKeydown)
})
</script>

<template>
  <div class="mask" @click.self="emit('close')">
    <section
      ref="dialogElement"
      class="dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="inspection-history-title"
      tabindex="-1"
    >
      <header>
        <h2 id="inspection-history-title">AI 巡检历史</h2>
        <button
          type="button"
          class="close-btn"
          aria-label="关闭"
          title="关闭（Esc）"
          @click="emit('close')"
        >
          <i class="ri-close-line" aria-hidden="true"></i>
        </button>
      </header>

      <div class="history-content">
        <div v-if="loading" class="state" aria-busy="true"></div>
        <div v-else-if="error" class="state error" role="alert">
          <i class="ri-error-warning-line" aria-hidden="true"></i>
          <b>巡检历史暂时不可用</b>
          <span>{{ error }}</span>
          <button type="button" @click="load">重新读取</button>
        </div>
        <div v-else-if="!runs.length" class="state empty">
          <i class="ri-history-line" aria-hidden="true"></i>
          <b>还没有巡检记录</b>
          <span>首次自动巡检到期或手动启动后，真实结果会出现在这里。</span>
        </div>
        <template v-else-if="selected">
          <button type="button" class="back-button" @click="selected = null">
            <i class="ri-arrow-left-line" aria-hidden="true"></i>返回巡检历史
          </button>
          <section class="run-detail" :class="tone(selected.result)">
            <header>
              <div>
                <span>触发时间</span>
                <b>{{ displayTime(selected) }}</b>
              </div>
              <strong :class="tone(selected.result)">
                {{
                  tone(selected.result) === 'success'
                    ? '已创建 AI Run'
                    : tone(selected.result) === 'failed'
                      ? '启动失败'
                      : '已跳过'
                }}
              </strong>
            </header>
            <dl>
              <div><dt>执行方式</dt><dd>{{ selected.executor }}</dd></div>
              <div><dt>启动耗时</dt><dd>{{ duration(selected) }}</dd></div>
              <div><dt>记录编号</dt><dd>{{ selected.id || '旧记录未提供' }}</dd></div>
              <div><dt>AI Run</dt><dd>{{ selected.aiRunId || '本次未创建' }}</dd></div>
            </dl>
            <section class="result-block">
              <b>自动化结果</b>
              <p>{{ selected.result }}</p>
            </section>
          </section>

          <div class="detail-state muted">
            <i class="ri-information-line" aria-hidden="true"></i>执行功能已下线，历史触发记录保留。
          </div>
        </template>
        <template v-else>
          <div class="statistics" aria-label="AI 巡检统计">
            <div><span>总次数</span><b>{{ statistics.total }}</b></div>
            <div><span>已创建</span><b>{{ statistics.created }}</b></div>
            <div><span>启动失败</span><b>{{ statistics.failed }}</b></div>
            <div><span>已跳过</span><b>{{ statistics.skipped }}</b></div>
            <div><span>平均启动</span><b>{{ formatDurationMs(statistics.averageMs) }}</b></div>
          </div>

          <div class="filter-bar">
            <div class="status-seg" role="tablist" aria-label="结果筛选">
              <button
                type="button"
                class="seg-btn"
                :class="{ active: statusFilter === 'all' }"
                :aria-selected="statusFilter === 'all'"
                @click="statusFilter = 'all'"
              >
                全部
              </button>
              <button
                type="button"
                class="seg-btn"
                :class="{ active: statusFilter === 'success' }"
                :aria-selected="statusFilter === 'success'"
                @click="statusFilter = 'success'"
              >
                已创建
              </button>
              <button
                type="button"
                class="seg-btn"
                :class="{ active: statusFilter === 'failed' }"
                :aria-selected="statusFilter === 'failed'"
                @click="statusFilter = 'failed'"
              >
                失败
              </button>
              <button
                type="button"
                class="seg-btn"
                :class="{ active: statusFilter === 'skipped' }"
                :aria-selected="statusFilter === 'skipped'"
                @click="statusFilter = 'skipped'"
              >
                已跳过
              </button>
            </div>
            <input
              ref="searchInput"
              v-model="keyword"
              type="search"
              class="filter-input"
              placeholder="筛选执行方式或结果…"
              aria-label="筛选巡检记录"
              autofocus
            />
          </div>

          <div v-if="!filteredRuns.length" class="state empty-filter">
            <span>没有匹配的巡检记录</span>
            <button
              type="button"
              @click="
                keyword = '';
                statusFilter = 'all';
              "
            >
              重置筛选
            </button>
          </div>
          <template v-else>
            <div class="run-list">
              <button
                v-for="(run, index) in visibleRuns"
                :key="run.id || `${run.runAt ?? run.time}-${index}`"
                type="button"
                :class="tone(run.result)"
                @click="openDetail(run)"
              >
                <div>
                  <time>{{ displayTime(run) }}</time>
                  <span>{{ run.executor }}</span>
                  <span>{{ duration(run) }}</span>
                </div>
                <p>{{ run.result }}</p>
                <i class="ri-arrow-right-s-line" aria-hidden="true"></i>
              </button>
            </div>
            <WaoPagination
              v-if="filteredRuns.length > PAGE_SIZE"
              v-model:page="page"
              class="history-pagination"
              :page-count="pageCount"
              :total="filteredRuns.length"
              aria-label="AI 巡检历史分页"
            />
          </template>
        </template>
      </div>
      <footer><button type="button" class="close-foot" @click="emit('close')">关闭</button></footer>
    </section>
  </div>
</template>

<style scoped>
.mask {
  position: fixed;
  inset: 0;
  z-index: var(--wao-z-modal);
  display: grid;
  place-items: center;
  padding: 18px;
  background: var(--wao-mask-bg);
}
.dialog {
  width: min(720px, 100%);
  height: min(680px, calc(100dvh - 36px));
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 20px 22px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-modal);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  box-shadow: var(--wao-shadow-modal);
  outline: none;
}
.dialog > header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.dialog h2 {
  margin: 0;
  font-size: var(--wao-font-card-title);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.close-btn {
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.close-btn:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.history-content {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
}
.state {
  min-height: 240px;
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 8px;
  color: var(--wao-text-3);
  text-align: center;
  font-size: var(--wao-font-help);
}
.state.empty-filter {
  min-height: 160px;
}
.state > i {
  font-size: var(--wao-font-title);
}
.state.error {
  color: var(--wao-danger-strong);
}
.state button,
.close-foot {
  height: 34px;
  padding: 0 14px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  cursor: pointer;
}
.state button:hover,
.close-foot:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.statistics {
  margin-top: 16px;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
}
.statistics > div {
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-nav);
  background: var(--wao-bg-sub);
}
.statistics span,
.statistics b {
  display: block;
}
.statistics span {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.statistics b {
  margin-top: 4px;
  color: var(--wao-text);
  font-size: var(--wao-font-section);
  overflow-wrap: anywhere;
}
.filter-bar {
  margin-top: 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.status-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-segment-track);
  border: 1px solid var(--wao-line);
}
.seg-btn {
  height: 28px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.seg-btn:hover {
  color: var(--wao-text);
}
.seg-btn.active {
  background: var(--wao-segment-active);
  border-color: var(--wao-line-control);
  color: var(--wao-text);
  font-weight: 500;
}
.filter-input {
  flex: 1;
  min-width: 180px;
  max-width: 260px;
  height: 34px;
  padding: 0 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-caption);
  box-sizing: border-box;
}
.filter-input:focus {
  outline: none;
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
}
.run-list {
  margin-top: 12px;
  display: grid;
  gap: 8px;
}
.run-list > button {
  position: relative;
  width: 100%;
  padding: 11px 38px 11px 12px;
  text-align: left;
  border: 1px solid var(--wao-line);
  border-left: 3px solid var(--wao-success-strong);
  border-radius: var(--wao-radius-nav);
  background: var(--wao-bg-sub);
  cursor: pointer;
}
.run-list > button:hover {
  border-color: var(--wao-line-strong);
  background: var(--wao-bg-hover);
}
.run-list > button.failed {
  border-left-color: var(--wao-danger-strong);
}
.run-list > button.skipped {
  border-left-color: var(--wao-warning-strong);
}
.run-list > button > div {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.run-list time {
  color: var(--wao-text-2);
  font-weight: 600;
}
.run-list p {
  margin: 6px 0 0;
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.run-list > button > i {
  position: absolute;
  right: 12px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--wao-text-3);
}
.back-button {
  margin-top: 14px;
  padding: 4px 8px 4px 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}
.back-button:hover {
  color: var(--wao-text);
}
.run-detail {
  margin-top: 12px;
  padding: 16px;
  border: 1px solid var(--wao-line);
  border-left: 3px solid var(--wao-success-strong);
  border-radius: var(--wao-radius-nav);
  background: var(--wao-bg-sub);
}
.run-detail.failed {
  border-left-color: var(--wao-danger-strong);
}
.run-detail.skipped {
  border-left-color: var(--wao-warning-strong);
}
.run-detail > header {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  align-items: flex-start;
}
.run-detail header span {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.run-detail header b {
  display: block;
  margin: 3px 0 0;
  color: var(--wao-text);
  font-size: var(--wao-font-body);
}
.run-detail header strong {
  font-size: var(--wao-font-caption);
  color: var(--wao-success-strong);
}
.run-detail header strong.failed {
  color: var(--wao-danger-strong);
}
.run-detail header strong.skipped {
  color: var(--wao-warning-strong);
}
.run-detail dl {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin: 14px 0 0;
}
.run-detail dl > div {
  min-width: 0;
}
.run-detail dt {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.run-detail dd {
  margin: 3px 0 0;
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  overflow-wrap: anywhere;
}
.result-block {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--wao-line);
}
.result-block b {
  font-size: var(--wao-font-caption);
  color: var(--wao-text);
}
.result-block p {
  margin: 5px 0 0;
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.detail-state {
  min-height: 72px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  text-align: center;
}
.dialog > footer {
  flex-shrink: 0;
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--wao-divider);
}
.close-btn:focus-visible,
.seg-btn:focus-visible,
.close-foot:focus-visible,
.back-button:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
@media (max-width: 640px) {
  .statistics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .run-detail dl {
    grid-template-columns: 1fr;
  }
  .filter-input {
    max-width: none;
    width: 100%;
  }
}
</style>
