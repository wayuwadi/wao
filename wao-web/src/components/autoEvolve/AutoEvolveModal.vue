<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import AutoEvolveArchivePanel from '@/components/autoEvolve/AutoEvolveArchivePanel.vue'
import type {
  AutoEvolveConcurrency,
  AutoEvolveLaneId,
  AutoEvolveLaneMode,
  AutoEvolveLaneState,
  AutoEvolveLaneStatus,
  AutoEvolveRun,
  AutoEvolveScope,
} from '@/api/autoEvolve'
import {
  AUTO_EVOLVE_CONCURRENCY_OPTIONS,
  AUTO_EVOLVE_GUARDRAILS,
  AUTO_EVOLVE_LANE_MODE_OPTIONS,
  AUTO_EVOLVE_LANE_OPTIONS,
  AUTO_EVOLVE_SCOPE_OPTIONS,
  formatAutoEvolveConcurrencySummary,
  formatAutoEvolveEventStage,
  formatAutoEvolveLaneLabel,
  formatAutoEvolveLaneStatusLabel,
  formatAutoEvolveScope,
  formatQuotaResetCountdown,
  formatRemainingShort,
  normalizeAutoEvolveConcurrency,
  normalizeAutoEvolveLaneMode,
  normalizeAutoEvolveLanes,
  parseAutoEvolveSummaryMarkdown,
  parseAutoEvolveTime,
  resolveAutoEvolveAutoLanes,
  useAutoEvolve,
  type AutoEvolveLastConfig,
} from '@/composables/useAutoEvolve'
import { toast } from '@/composables/toast'

const autoEvolve = useAutoEvolve()

type ActiveTab = 'control' | 'archive'
type DurationPreset = '60' | '120' | '240' | 'midnight' | 'custom'
const DURATION_OPTIONS: Array<{ value: DurationPreset; label: string }> = [
  { value: '60', label: '1h' },
  { value: '120', label: '2h' },
  { value: '240', label: '4h' },
  { value: 'midnight', label: '今晚 24:00' },
  { value: 'custom', label: '自定义' },
]
const QUOTA_FLOOR_OPTIONS = [10, 15, 20] as const
const MAX_ROUND_OPTIONS = [3, 5, 8] as const

const activeTab = ref<ActiveTab>('control')
const durationPreset = ref<DurationPreset>('120')
const customMinutes = ref(180)
const minQuotaPct = ref<number>(15)
const maxRounds = ref<number>(5)
const scope = ref<AutoEvolveScope>('all')
const maxConcurrency = ref<AutoEvolveConcurrency>(2)
const laneMode = ref<AutoEvolveLaneMode>('auto')
const selectedLanes = ref<AutoEvolveLaneId[]>(resolveAutoEvolveAutoLanes(2))
const focusPrompt = ref('')
const autoDecide = ref(true)

const showLaneConvergenceHint = computed(
  () =>
    laneMode.value === 'custom' &&
    selectedLanes.value.length > 0 &&
    selectedLanes.value.length < maxConcurrency.value,
)

function selectLaneMode(mode: AutoEvolveLaneMode) {
  laneMode.value = mode
  if (mode === 'custom' && selectedLanes.value.length === 0) {
    selectedLanes.value = resolveAutoEvolveAutoLanes(maxConcurrency.value)
  }
}

function toggleLane(laneId: AutoEvolveLaneId) {
  const exists = selectedLanes.value.includes(laneId)
  if (exists) {
    if (selectedLanes.value.length <= 1) return
    selectedLanes.value = selectedLanes.value.filter((id) => id !== laneId)
  } else {
    const next = [...selectedLanes.value, laneId]
    // 按 6 泳道标准顺序保序展示
    selectedLanes.value = AUTO_EVOLVE_LANE_OPTIONS.map((opt) => opt.id).filter((id) => next.includes(id))
  }
}

const scrollBodyRef = ref<HTMLElement | null>(null)
const scrollInnerRef = ref<HTMLElement | null>(null)
const hasTopFade = ref(false)
const hasBottomFade = ref(false)
let scrollResizeObserver: ResizeObserver | null = null

function updateScrollFade(event?: Event) {
  const el = (event?.currentTarget as HTMLElement | null) ?? scrollBodyRef.value
  if (!el) {
    hasTopFade.value = false
    hasBottomFade.value = false
    return
  }
  const maxScroll = el.scrollHeight - el.clientHeight
  hasTopFade.value = el.scrollTop > 2
  hasBottomFade.value = maxScroll > 2 && maxScroll - el.scrollTop > 2
}

function disconnectScrollObserver() {
  scrollResizeObserver?.disconnect()
  scrollResizeObserver = null
}

function bindScrollObserver() {
  disconnectScrollObserver()
  const el = scrollBodyRef.value
  if (!el) return
  updateScrollFade()
  if (typeof ResizeObserver === 'undefined') return
  scrollResizeObserver = new ResizeObserver(() => {
    updateScrollFade()
  })
  scrollResizeObserver.observe(el)
  if (scrollInnerRef.value) {
    scrollResizeObserver.observe(scrollInnerRef.value)
  }
}

watch(
  () => autoEvolve.modalOpen.value,
  (open) => {
    if (open) {
      activeTab.value = 'control'
      void nextTick(() => {
        if (scrollBodyRef.value) {
          scrollBodyRef.value.scrollTop = 0
        }
        bindScrollObserver()
      })
    } else {
      disconnectScrollObserver()
      hasTopFade.value = false
      hasBottomFade.value = false
    }
  },
)

watch(activeTab, (tab) => {
  if (tab === 'archive') {
    void autoEvolve.loadArchive(20)
  }
  void nextTick(() => {
    if (scrollBodyRef.value) {
      scrollBodyRef.value.scrollTop = 0
    }
    updateScrollFade()
  })
})

onMounted(() => {
  if (autoEvolve.modalOpen.value) {
    void nextTick(bindScrollObserver)
  }
})

onBeforeUnmount(() => {
  disconnectScrollObserver()
})

const activeRun = computed(() => autoEvolve.activeRun.value)
const activeRunSummaryBlocks = computed(() =>
  parseAutoEvolveSummaryMarkdown(activeRun.value?.summaryMarkdown),
)

const activeLaneStates = computed<AutoEvolveLaneState[]>(() => {
  const run = activeRun.value
  if (!run) return []
  if (Array.isArray(run.laneStates) && run.laneStates.length > 0) {
    return run.laneStates
  }
  const laneIds = normalizeAutoEvolveLanes(run.lanes)
  if (laneIds.length > 0) {
    const fallbackStatus: AutoEvolveLaneStatus = run.status === 'STOPPING' ? 'STOPPING' : 'RUNNING'
    return laneIds.map((lane) => ({
      lane,
      label: formatAutoEvolveLaneLabel(lane),
      exclusivePaths: [],
      status: fallbackStatus,
      currentTask: null,
      mergedPrCount: 0,
      updatedAt: run.updatedAt,
    }))
  }
  return []
})

function laneStatusClass(status: AutoEvolveLaneStatus | string): string {
  switch (status) {
    case 'RUNNING':
      return 'is-running'
    case 'QUEUED':
      return 'is-queued'
    case 'STOPPING':
      return 'is-stopping'
    case 'COMPLETED':
      return 'is-completed'
    case 'STOPPED':
      return 'is-stopped'
    case 'FAILED':
      return 'is-failed'
    default:
      return 'is-queued'
  }
}

function laneTaskSummary(lane: AutoEvolveLaneState): string {
  const task = (lane.currentTask ?? '').trim()
  if (task) return task
  switch (lane.status) {
    case 'STOPPING':
      return '正在安全收口…'
    case 'STOPPED':
      return '已停止'
    case 'COMPLETED':
      return '已完成本泳道任务'
    case 'FAILED':
      return '泳道执行异常'
    case 'RUNNING':
      return '执行中…'
    default:
      return '等待派单'
  }
}

const archiveDisplayRuns = computed<AutoEvolveRun[]>(() => {
  if (autoEvolve.archiveRuns.value.length) return autoEvolve.archiveRuns.value
  return autoEvolve.recentRuns.value
})

const archiveCount = computed(() => archiveDisplayRuns.value.length)

const quotaSummaryItems = computed(() => {
  const hint = autoEvolve.quotaHint.value
  const now = autoEvolve.nowMs.value
  const items: Array<{ label: string; value: string; countdown: string; low: boolean }> = []
  if (hint.agyWeeklyRemainPct !== null && hint.agyWeeklyRemainPct !== undefined) {
    items.push({
      label: 'AGY 周余量',
      value: `${hint.agyWeeklyRemainPct}%`,
      countdown: formatQuotaResetCountdown(hint.agyWeeklyResetAt, now),
      low: hint.agyWeeklyRemainPct <= minQuotaPct.value,
    })
  }
  if (hint.agyFiveHourRemainPct !== null && hint.agyFiveHourRemainPct !== undefined) {
    items.push({
      label: 'AGY 5h',
      value: `${hint.agyFiveHourRemainPct}%`,
      countdown: formatQuotaResetCountdown(hint.agyFiveHourResetAt, now),
      low: hint.agyFiveHourRemainPct <= minQuotaPct.value,
    })
  }
  if (hint.codexRemainPct !== null && hint.codexRemainPct !== undefined) {
    items.push({
      label: 'Codex 周余量',
      value: `${hint.codexRemainPct}%`,
      countdown: formatQuotaResetCountdown(hint.codexResetAt, now),
      low: hint.codexRemainPct <= minQuotaPct.value,
    })
  }
  return items
})

const recommendedMinQuotaPct = computed<number | null>(() => {
  const raw = autoEvolve.quotaHint.value.recommendedMinQuotaPct
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null
})

const recommendReason = computed(() => (autoEvolve.quotaHint.value.recommendReason ?? '').trim())

const lastConfig = computed(() => autoEvolve.lastReusableConfig.value)

function formatDurationShortLabel(minutes: number): string {
  if (minutes >= 60) {
    const h = Math.floor(minutes / 60)
    const m = minutes % 60
    return m > 0 ? `${h}h ${m}m` : `${h}h`
  }
  return `${minutes}m`
}

function formatScopeShortLabel(val: AutoEvolveScope): string {
  switch (val) {
    case 'pc':
      return '仅 PC'
    case 'ios':
      return '仅 iOS'
    case 'polish':
      return '体验抛光'
    default:
      return 'WAO 全端'
  }
}

const lastConfigPreview = computed(() => {
  const cfg = lastConfig.value
  if (!cfg) return ''
  const concurrencySummary = formatAutoEvolveConcurrencySummary(cfg.maxConcurrency, cfg.laneMode, cfg.lanes)
  return `${concurrencySummary} · ${formatScopeShortLabel(cfg.scope)} · ${formatDurationShortLabel(cfg.durationMinutes)} · ${cfg.maxRounds} 轮 · ≤${cfg.minQuotaPct}%`
})

function applyConfig(cfg: Omit<AutoEvolveLastConfig, 'source'>) {
  scope.value = cfg.scope
  if (cfg.durationMinutes === 60 || cfg.durationMinutes === 120 || cfg.durationMinutes === 240) {
    durationPreset.value = String(cfg.durationMinutes) as DurationPreset
  } else {
    durationPreset.value = 'custom'
    customMinutes.value = Math.max(15, Math.min(720, cfg.durationMinutes))
  }
  maxRounds.value = Math.max(1, Math.min(10, cfg.maxRounds))
  minQuotaPct.value = Math.max(0, Math.min(80, cfg.minQuotaPct))
  focusPrompt.value = cfg.focusPrompt
  autoDecide.value = cfg.autoDecide
  maxConcurrency.value = normalizeAutoEvolveConcurrency(cfg.maxConcurrency)
  const normalizedLanes = normalizeAutoEvolveLanes(cfg.lanes)
  laneMode.value = normalizeAutoEvolveLaneMode(cfg.laneMode) === 'custom' && normalizedLanes.length > 0 ? 'custom' : 'auto'
  selectedLanes.value =
    laneMode.value === 'custom' ? normalizedLanes : resolveAutoEvolveAutoLanes(maxConcurrency.value)
}

function handleReuseLastConfig() {
  if (!lastConfig.value) return
  applyConfig(lastConfig.value)
  toast('已一键回填上次自进化配置', 'ri-history-line')
}

function handleReuseArchiveRun(run: AutoEvolveRun) {
  const startMs = parseAutoEvolveTime(run.startedAt)
  const stopMs = parseAutoEvolveTime(run.stopAt)
  const minutes =
    Number.isFinite(startMs) && Number.isFinite(stopMs) && stopMs > startMs
      ? Math.max(15, Math.min(720, Math.round((stopMs - startMs) / 60_000)))
      : 120
  const normalizedConcurrency = normalizeAutoEvolveConcurrency(run.maxConcurrency)
  const normalizedLanes = normalizeAutoEvolveLanes(run.lanes)
  const normalizedMode: AutoEvolveLaneMode =
    normalizeAutoEvolveLaneMode(run.laneMode) === 'custom' && normalizedLanes.length > 0 ? 'custom' : 'auto'
  applyConfig({
    scope: run.scope,
    durationMinutes: minutes,
    maxRounds: run.maxRounds,
    minQuotaPct: run.minQuotaPct,
    focusPrompt: (run.focusPrompt ?? '').trim(),
    autoDecide: Boolean(run.autoDecide),
    maxConcurrency: normalizedConcurrency,
    laneMode: normalizedMode,
    lanes: normalizedMode === 'custom' ? normalizedLanes : [],
  })
  activeTab.value = 'control'
  toast('已回填该次战报的配置参数', 'ri-history-line')
}

function handleAdoptRecommendation() {
  if (recommendedMinQuotaPct.value === null) return
  minQuotaPct.value = recommendedMinQuotaPct.value
  toast(`已采纳智能推荐保护底线 ≤${recommendedMinQuotaPct.value}%`, 'ri-sparkling-2-line')
}

function handleToolbarRefresh() {
  if (activeTab.value === 'archive') {
    void autoEvolve.loadArchive(20)
  } else {
    void autoEvolve.refresh()
  }
}

const reversedEvents = computed(() => {
  const list = activeRun.value?.events ?? []
  return [...list].reverse()
})

function formatClock(raw: string | null | undefined): string {
  if (!raw) return '--'
  const normalized = /(?:Z|[+-]\d{2}:\d{2})$/.test(raw) ? raw : `${raw}+08:00`
  const ms = Date.parse(normalized)
  if (!Number.isFinite(ms)) return raw
  return new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
}

function formatDateTimeShort(raw: string | null | undefined): string {
  if (!raw) return '--'
  const normalized = /(?:Z|[+-]\d{2}:\d{2})$/.test(raw) ? raw : `${raw}+08:00`
  const ms = Date.parse(normalized)
  if (!Number.isFinite(ms)) return raw
  return new Date(ms).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

function resolveMidnightIso(): string {
  const now = new Date()
  const target = new Date(now)
  target.setHours(24, 0, 0, 0)
  if (target.getTime() - now.getTime() < 20 * 60_000) {
    target.setDate(target.getDate() + 1)
  }
  return target.toISOString()
}

async function handleStart() {
  const customLanes = laneMode.value === 'custom' ? [...selectedLanes.value] : undefined
  const payload =
    durationPreset.value === 'midnight'
      ? {
          stopAt: resolveMidnightIso(),
          maxRounds: maxRounds.value,
          minQuotaPct: minQuotaPct.value,
          scope: scope.value,
          focusPrompt: focusPrompt.value.trim() || undefined,
          autoDecide: autoDecide.value,
          maxConcurrency: maxConcurrency.value,
          laneMode: laneMode.value,
          lanes: customLanes,
        }
      : {
          durationMinutes:
            durationPreset.value === 'custom'
              ? Math.max(15, Math.min(720, Number(customMinutes.value) || 120))
              : Number(durationPreset.value),
          maxRounds: maxRounds.value,
          minQuotaPct: minQuotaPct.value,
          scope: scope.value,
          focusPrompt: focusPrompt.value.trim() || undefined,
          autoDecide: autoDecide.value,
          maxConcurrency: maxConcurrency.value,
          laneMode: laneMode.value,
          lanes: customLanes,
        }

  const created = await autoEvolve.start(payload)
  if (created) {
    toast(created.orcaOnline ? '自进化已启动，已通过 Orca 中继下发' : '自进化会话已创建（待本机 Orca 上线承接）')
  }
}

async function handleStop() {
  const stopped = await autoEvolve.stop()
  if (stopped) {
    toast(stopped.status === 'STOPPED' ? '自进化已立即停止并生成收口战报' : '已触发一键急停，正在安全收口')
  }
}
</script>

<template>
  <SettingsDialogShell
    v-if="autoEvolve.modalOpen.value"
    title="自进化（Auto-Evolve）"
    description="在额度盈余窗口内，按安全护栏自动编排个人域 WAO 持续深化迭代"
    icon="ri-sparkling-2-line"
    width="720px"
    height="min(820px, calc(100dvh - 36px))"
    data-testid="auto-evolve-modal"
    @close="autoEvolve.closeModal()"
  >
    <div class="ae-shell">
      <!-- 顶部固定双段切换与 Orca 状态栏（不随正文滚出视口） -->
      <div class="ae-toolbar" data-testid="ae-toolbar">
        <div class="ae-segment" role="tablist" aria-label="自进化视图切换">
          <button
            type="button"
            role="tab"
            class="ae-seg-btn"
            :class="{ 'is-active': activeTab === 'control' }"
            :aria-selected="activeTab === 'control'"
            data-testid="ae-tab-control"
            @click="activeTab = 'control'"
          >
            当前控制
          </button>
          <button
            type="button"
            role="tab"
            class="ae-seg-btn"
            :class="{ 'is-active': activeTab === 'archive' }"
            :aria-selected="activeTab === 'archive'"
            data-testid="ae-tab-archive"
            @click="activeTab = 'archive'"
          >
            <span>战报档案</span>
            <span v-if="archiveCount > 0" class="ae-seg-count wao-tabular">{{ archiveCount }}</span>
          </button>
        </div>

        <div class="ae-toolbar-right">
          <span
            class="ae-node-pill"
            :class="autoEvolve.orcaOnline.value ? 'is-online' : 'is-offline'"
            data-testid="ae-orca-online-badge"
          >
            <span class="ae-dot" aria-hidden="true"></span>
            <span>{{ autoEvolve.orcaOnline.value ? '本机 Orca 在线' : '本机 Orca 离线' }}</span>
          </span>
          <button
            type="button"
            class="ae-icon-btn"
            :disabled="autoEvolve.loading.value || autoEvolve.archiveLoading.value"
            aria-label="刷新自进化数据"
            title="刷新自进化数据"
            @click="handleToolbarRefresh"
          >
            <i
              class="ri-refresh-line"
              :class="{ 'is-spinning': autoEvolve.loading.value || autoEvolve.archiveLoading.value }"
              aria-hidden="true"
            ></i>
          </button>
        </div>
      </div>

      <!-- 可滚动主体（带顶部/底部渐隐遮罩，头/体/尾统一 26px 水平对齐） -->
      <div
        class="ae-scroll-wrap"
        :class="{ 'has-top-fade': hasTopFade, 'has-bottom-fade': hasBottomFade }"
        data-testid="ae-scroll-wrap"
      >
        <div ref="scrollBodyRef" class="ae-body" @scroll.passive="updateScrollFade">
          <div ref="scrollInnerRef" class="ae-body-inner">
            <!-- 战报档案视图 -->
            <AutoEvolveArchivePanel
              v-if="activeTab === 'archive'"
              :runs="archiveDisplayRuns"
              :loading="autoEvolve.archiveLoading.value"
              :now-ms="autoEvolve.nowMs.value"
              @close-modal="autoEvolve.closeModal()"
              @reuse-config="handleReuseArchiveRun"
            />

            <!-- 当前控制视图 -->
            <template v-else>
              <!-- 实时额度与精确刷新倒计时条 -->
              <div class="ae-status-strip" data-testid="ae-quota-strip">
                <div class="ae-quota-chips">
                  <span v-if="!quotaSummaryItems.length" class="ae-quota-chip is-muted">
                    <i class="ri-pie-chart-2-line" aria-hidden="true"></i>
                    <span>AI 额度快照待同步</span>
                  </span>
                  <div
                    v-for="item in quotaSummaryItems"
                    :key="item.label"
                    class="ae-quota-card"
                    :class="{ 'is-low': item.low }"
                  >
                    <div class="ae-quota-card-top">
                      <span class="ae-quota-label">{{ item.label }}</span>
                      <strong class="ae-quota-val wao-tabular">{{ item.value }}</strong>
                    </div>
                    <span v-if="item.countdown" class="ae-quota-countdown wao-tabular" data-testid="ae-quota-countdown">
                      {{ item.countdown }}
                    </span>
                  </div>
                </div>
              </div>

              <p v-if="autoEvolve.error.value" class="ae-alert is-danger" role="alert" data-testid="ae-error-banner">
                <i class="ri-error-warning-line" aria-hidden="true"></i>
                <span>{{ autoEvolve.error.value }}</span>
              </p>
              <p v-if="autoEvolve.notice.value" class="ae-alert is-warning" role="status" data-testid="ae-notice-banner">
                <i class="ri-information-line" aria-hidden="true"></i>
                <span>{{ autoEvolve.notice.value }}</span>
              </p>

              <!-- 运行中 / 收口中实时态 -->
              <template v-if="activeRun">
                <section class="ae-live-card" data-testid="ae-live-panel">
                  <div class="ae-live-head">
                    <div class="ae-live-title-group">
                      <span
                        class="ae-live-badge"
                        :class="activeRun.status === 'STOPPING' ? 'is-stopping' : 'is-running'"
                      >
                        <span class="ae-pulse-dot" aria-hidden="true"></span>
                        <span>{{ activeRun.status === 'STOPPING' ? '正在安全收口…' : '自进化运行中' }}</span>
                      </span>
                      <span class="ae-meta-chip">{{ formatAutoEvolveScope(activeRun.scope) }}</span>
                      <span class="ae-meta-chip wao-tabular" data-testid="ae-live-concurrency-chip">
                        {{ formatAutoEvolveConcurrencySummary(activeRun.maxConcurrency, activeRun.laneMode, activeRun.lanes) }}
                      </span>
                      <span v-if="activeRun.autoDecide" class="ae-meta-chip">首推自动拍板</span>
                    </div>
                    <button
                      type="button"
                      class="ae-refresh-btn"
                      :disabled="autoEvolve.loading.value"
                      aria-label="刷新实时进度"
                      @click="autoEvolve.refresh()"
                    >
                      <i class="ri-refresh-line" aria-hidden="true"></i>
                      <span>刷新</span>
                    </button>
                  </div>

                  <div class="ae-kpi-grid">
                    <div class="ae-kpi-card">
                      <span class="ae-kpi-label">剩余时长</span>
                      <strong class="ae-kpi-val wao-tabular" data-testid="ae-remaining-time">
                        {{ formatRemainingShort(activeRun.stopAt, autoEvolve.nowMs.value) }}
                      </strong>
                      <span class="ae-kpi-sub wao-tabular">截止 {{ formatDateTimeShort(activeRun.stopAt) }}</span>
                    </div>
                    <div class="ae-kpi-card">
                      <span class="ae-kpi-label">当前轮次</span>
                      <strong class="ae-kpi-val wao-tabular" data-testid="ae-round-progress">
                        {{ activeRun.currentRound }} / {{ activeRun.maxRounds }} 轮
                      </strong>
                      <span class="ae-kpi-sub wao-tabular">额度底线 ≤{{ activeRun.minQuotaPct }}%</span>
                    </div>
                    <div class="ae-kpi-card">
                      <span class="ae-kpi-label">已交付 PR</span>
                      <strong class="ae-kpi-val wao-tabular" data-testid="ae-pr-count">
                        {{ activeRun.deliveredPrs.length }} 个
                      </strong>
                      <span class="ae-kpi-sub">启动于 {{ formatClock(activeRun.startedAt) }}</span>
                    </div>
                  </div>

                  <p v-if="activeRun.focusPrompt" class="ae-focus-summary">
                    <span class="ae-focus-tag">本次焦点</span>
                    <span>{{ activeRun.focusPrompt }}</span>
                  </p>

                  <!-- 并行泳道实时清单 -->
                  <div v-if="activeLaneStates.length" class="ae-section" data-testid="ae-lanes-section">
                    <div class="ae-section-head">
                      <h3 class="ae-section-title">并行泳道（{{ activeLaneStates.length }} 条）</h3>
                      <span class="ae-field-hint">目录互斥 · 零冲突并行</span>
                    </div>
                    <ul class="ae-lane-list" data-testid="ae-lane-list">
                      <li
                        v-for="lane in activeLaneStates"
                        :key="lane.lane"
                        class="ae-lane-row"
                        :data-testid="`ae-lane-row-${lane.lane}`"
                      >
                        <span
                          class="ae-lane-dot"
                          :class="laneStatusClass(lane.status)"
                          aria-hidden="true"
                        ></span>
                        <span class="ae-lane-label">{{ lane.label || formatAutoEvolveLaneLabel(lane.lane) }}</span>
                        <span
                          class="ae-lane-status"
                          :class="laneStatusClass(lane.status)"
                          :data-testid="`ae-lane-status-${lane.lane}`"
                        >
                          {{ formatAutoEvolveLaneStatusLabel(lane.status) }}
                        </span>
                        <span class="ae-lane-task" :title="laneTaskSummary(lane)">
                          {{ laneTaskSummary(lane) }}
                        </span>
                        <span class="ae-lane-pr wao-tabular" :data-testid="`ae-lane-pr-${lane.lane}`">
                          {{ lane.mergedPrCount }} PR
                        </span>
                      </li>
                    </ul>
                  </div>

                  <!-- 已交付 PR 列表 -->
                  <div class="ae-section">
                    <h3 class="ae-section-title">已交付 PR</h3>
                    <ul v-if="activeRun.deliveredPrs.length" class="ae-pr-list" data-testid="ae-pr-list">
                      <li v-for="pr in activeRun.deliveredPrs" :key="pr.number" class="ae-pr-row">
                        <span class="ae-pr-num wao-tabular">#{{ pr.number }}</span>
                        <span class="ae-pr-title">{{ pr.title }}</span>
                        <code v-if="pr.sha" class="ae-pr-sha">{{ pr.sha.slice(0, 7) }}</code>
                        <a
                          v-if="pr.url"
                          class="ae-pr-link"
                          :href="pr.url"
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          查看 ↗
                        </a>
                      </li>
                    </ul>
                    <p v-else class="ae-empty-copy">暂未合入新 PR，Orca 正在编排执行中…</p>
                  </div>

                  <!-- 实时事件时间线 -->
                  <div class="ae-section">
                    <h3 class="ae-section-title">事件时间线</h3>
                    <ul v-if="reversedEvents.length" class="ae-timeline" data-testid="ae-event-timeline">
                      <li v-for="(ev, idx) in reversedEvents" :key="`${ev.at}-${idx}`" class="ae-timeline-item">
                        <span class="ae-timeline-time wao-tabular">{{ formatClock(ev.at) }}</span>
                        <span class="ae-timeline-stage">{{ formatAutoEvolveEventStage(ev.stage) }}</span>
                        <span class="ae-timeline-text">{{ ev.summary }}</span>
                      </li>
                    </ul>
                    <p v-else class="ae-empty-copy">等待首条心跳事件…</p>
                  </div>

                  <div v-if="activeRunSummaryBlocks.length" class="ae-section">
                    <h3 class="ae-section-title">收口战报</h3>
                    <div class="ae-summary-box" data-testid="ae-live-summary">
                      <template v-for="(block, bIdx) in activeRunSummaryBlocks" :key="bIdx">
                        <p v-if="block.type === 'heading'" class="ae-summary-heading">
                          <template v-for="(seg, sIdx) in block.segments" :key="sIdx">
                            <strong v-if="seg.bold">{{ seg.text }}</strong>
                            <code v-else-if="seg.code" class="ae-summary-code">{{ seg.text }}</code>
                            <span v-else>{{ seg.text }}</span>
                          </template>
                        </p>
                        <p v-else-if="block.type === 'bullet'" class="ae-summary-bullet">
                          <span class="ae-summary-dot" aria-hidden="true">•</span>
                          <span>
                            <template v-for="(seg, sIdx) in block.segments" :key="sIdx">
                              <strong v-if="seg.bold">{{ seg.text }}</strong>
                              <code v-else-if="seg.code" class="ae-summary-code">{{ seg.text }}</code>
                              <span v-else>{{ seg.text }}</span>
                            </template>
                          </span>
                        </p>
                        <p v-else class="ae-summary-para">
                          <template v-for="(seg, sIdx) in block.segments" :key="sIdx">
                            <strong v-if="seg.bold">{{ seg.text }}</strong>
                            <code v-else-if="seg.code" class="ae-summary-code">{{ seg.text }}</code>
                            <span v-else>{{ seg.text }}</span>
                          </template>
                        </p>
                      </template>
                    </div>
                  </div>
                </section>
              </template>

              <!-- 3 秒配置态 -->
              <template v-else>
                <div class="ae-form" data-testid="ae-config-panel">
                  <!-- 一键沿用上次配置极轻胶囊 -->
                  <div v-if="lastConfig" class="ae-reuse-row">
                    <button
                      type="button"
                      class="ae-reuse-pill"
                      data-testid="ae-reuse-last-config-btn"
                      @click="handleReuseLastConfig"
                    >
                      <i class="ri-history-line" aria-hidden="true"></i>
                      <strong>沿用上次配置</strong>
                      <span class="ae-reuse-preview wao-tabular">{{ lastConfigPreview }}</span>
                    </button>
                  </div>

                  <!-- 并发线程：1 行分段胶囊 -->
                  <div class="ae-field">
                    <div class="ae-field-head">
                      <label class="ae-label">并发线程</label>
                      <span class="ae-field-hint">正交分轨 · 物理互斥零冲突</span>
                    </div>
                    <div
                      class="ae-concurrency-seg"
                      role="radiogroup"
                      aria-label="并发线程"
                      data-testid="ae-concurrency-group"
                    >
                      <button
                        v-for="opt in AUTO_EVOLVE_CONCURRENCY_OPTIONS"
                        :key="opt.value"
                        type="button"
                        class="ae-concurrency-btn wao-tabular"
                        :class="{ 'is-active': maxConcurrency === opt.value }"
                        :aria-pressed="maxConcurrency === opt.value"
                        :data-testid="`ae-concurrency-${opt.value}`"
                        @click="maxConcurrency = opt.value"
                      >
                        {{ opt.label }}
                      </button>
                    </div>
                  </div>

                  <!-- 演进方向：1 行模式切换 + 原地展开 6 枚多选胶囊 -->
                  <div class="ae-field">
                    <div class="ae-lane-mode-row">
                      <label class="ae-label">演进方向</label>
                      <div
                        class="ae-mode-seg"
                        role="radiogroup"
                        aria-label="演进方向模式"
                        data-testid="ae-lane-mode-group"
                      >
                        <button
                          v-for="opt in AUTO_EVOLVE_LANE_MODE_OPTIONS"
                          :key="opt.value"
                          type="button"
                          class="ae-mode-btn"
                          :class="{ 'is-active': laneMode === opt.value }"
                          :aria-pressed="laneMode === opt.value"
                          :data-testid="`ae-lane-mode-${opt.value}`"
                          @click="selectLaneMode(opt.value)"
                        >
                          {{ opt.label }}
                        </button>
                      </div>
                    </div>

                    <div
                      v-if="laneMode === 'custom'"
                      class="ae-lane-picker"
                      role="group"
                      aria-label="自选演进方向"
                      data-testid="ae-lane-picker"
                    >
                      <button
                        v-for="lane in AUTO_EVOLVE_LANE_OPTIONS"
                        :key="lane.id"
                        type="button"
                        class="ae-lane-chip"
                        :class="{ 'is-selected': selectedLanes.includes(lane.id) }"
                        :aria-pressed="selectedLanes.includes(lane.id)"
                        :data-testid="`ae-lane-chip-${lane.id}`"
                        @click="toggleLane(lane.id)"
                      >
                        <i
                          :class="selectedLanes.includes(lane.id) ? 'ri-check-line' : 'ri-add-line'"
                          aria-hidden="true"
                        ></i>
                        <span>{{ lane.label }}</span>
                      </button>
                    </div>

                    <p
                      v-if="showLaneConvergenceHint"
                      class="ae-lane-convergence-hint"
                      data-testid="ae-lane-convergence-hint"
                    >
                      已按所选 {{ selectedLanes.length }} 个方向收敛并发，确保零冲突
                    </p>
                  </div>

                  <div class="ae-field">
                    <div class="ae-field-head">
                      <label class="ae-label">时长 / 截止时刻</label>
                      <span class="ae-field-hint">先触发先停 · 截止前自动收口</span>
                    </div>
                    <div class="ae-chip-group" role="radiogroup" aria-label="自进化时长">
                      <button
                        v-for="opt in DURATION_OPTIONS"
                        :key="opt.value"
                        type="button"
                        class="ae-choice-chip"
                        :class="{ active: durationPreset === opt.value }"
                        :aria-pressed="durationPreset === opt.value"
                        @click="durationPreset = opt.value"
                      >
                        {{ opt.label }}
                      </button>
                    </div>
                    <div v-if="durationPreset === 'custom'" class="ae-custom-row">
                      <label class="ae-custom-label" for="ae-custom-minutes">自定义时长（分钟，15–720）</label>
                      <input
                        id="ae-custom-minutes"
                        v-model.number="customMinutes"
                        type="number"
                        min="15"
                        max="720"
                        step="15"
                        class="ae-number-input wao-tabular"
                      />
                    </div>
                  </div>

                  <div class="ae-two-col">
                    <div class="ae-field">
                      <div class="ae-field-head">
                        <label class="ae-label">剩余额度保护底线</label>
                        <button
                          v-if="recommendedMinQuotaPct !== null"
                          type="button"
                          class="ae-recommend-pill wao-tabular"
                          :class="{ 'is-adopted': minQuotaPct === recommendedMinQuotaPct }"
                          :title="recommendReason || `点击一键采纳推荐底线 ${recommendedMinQuotaPct}%`"
                          data-testid="ae-recommend-quota-btn"
                          @click="handleAdoptRecommendation"
                        >
                          <i class="ri-sparkling-2-line" aria-hidden="true"></i>
                          <span>推荐 {{ recommendedMinQuotaPct }}%</span>
                        </button>
                        <span v-else class="ae-field-hint">留足白天保底额度</span>
                      </div>
                      <div class="ae-chip-group" role="radiogroup" aria-label="剩余额度保护底线">
                        <button
                          v-for="pct in QUOTA_FLOOR_OPTIONS"
                          :key="pct"
                          type="button"
                          class="ae-choice-chip wao-tabular"
                          :class="{ active: minQuotaPct === pct }"
                          :aria-pressed="minQuotaPct === pct"
                          @click="minQuotaPct = pct"
                        >
                          ≤{{ pct }}%
                        </button>
                      </div>
                      <p v-if="recommendReason" class="ae-recommend-reason" data-testid="ae-recommend-reason">
                        {{ recommendReason }}
                      </p>
                    </div>

                    <div class="ae-field">
                      <div class="ae-field-head">
                        <label class="ae-label">最大演进轮次</label>
                        <span class="ae-field-hint">服务端硬上限 10 轮</span>
                      </div>
                      <div class="ae-chip-group" role="radiogroup" aria-label="最大演进轮次">
                        <button
                          v-for="cnt in MAX_ROUND_OPTIONS"
                          :key="cnt"
                          type="button"
                          class="ae-choice-chip wao-tabular"
                          :class="{ active: maxRounds === cnt }"
                          :aria-pressed="maxRounds === cnt"
                          @click="maxRounds = cnt"
                        >
                          {{ cnt }} 轮
                        </button>
                      </div>
                    </div>
                  </div>

                  <div class="ae-field">
                    <div class="ae-field-head">
                      <label class="ae-label">进化范围（硬锁仅限个人域 WAO）</label>
                    </div>
                    <div class="ae-scope-grid" role="radiogroup" aria-label="进化范围">
                      <button
                        v-for="opt in AUTO_EVOLVE_SCOPE_OPTIONS"
                        :key="opt.value"
                        type="button"
                        class="ae-scope-card"
                        :class="{ active: scope === opt.value }"
                        :aria-pressed="scope === opt.value"
                        @click="scope = opt.value"
                      >
                        <span class="ae-scope-title">{{ opt.label }}</span>
                        <span class="ae-scope-hint">{{ opt.hint }}</span>
                      </button>
                    </div>
                  </div>

                  <div class="ae-field">
                    <div class="ae-field-head">
                      <label class="ae-label" for="ae-focus-input">可选焦点（选填）</label>
                      <span class="ae-field-hint">留空则由 Orca 自主挑选高优短板</span>
                    </div>
                    <input
                      id="ae-focus-input"
                      v-model="focusPrompt"
                      type="text"
                      maxlength="500"
                      class="ae-text-input"
                      placeholder="留空由 Orca 自主挑选未完 Batch 2、达芬奇留档 P1/P2、测试债与体验短板"
                    />
                  </div>

                  <label class="ae-toggle-row">
                    <input v-model="autoDecide" type="checkbox" class="ae-checkbox" />
                    <span class="ae-toggle-copy">
                      <strong>按首推方案自动拍板（跳过人工等待）</strong>
                      <small>遇到常规设计与实现抉择时直接采用首推方案推进，保留高风险人工门禁</small>
                    </span>
                  </label>
                </div>
              </template>

              <!-- 底部固定 4 条不可关闭安全护栏徽章 -->
              <section class="ae-guardrails" aria-label="不可关闭安全护栏" data-testid="ae-guardrails">
                <span class="ae-guardrails-title">
                  <i class="ri-shield-check-line" aria-hidden="true"></i>
                  <span>内置不可关闭安全护栏</span>
                </span>
                <div class="ae-guardrail-badges">
                  <span v-for="rule in AUTO_EVOLVE_GUARDRAILS" :key="rule" class="ae-guardrail-badge">
                    <i class="ri-lock-2-line" aria-hidden="true"></i>
                    <span>{{ rule }}</span>
                  </span>
                </div>
              </section>
            </template>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="ae-footer">
        <template v-if="activeTab === 'archive'">
          <WaoButton variant="secondary" @click="activeTab = 'control'">返回当前控制</WaoButton>
          <WaoButton variant="primary" @click="autoEvolve.closeModal()">关闭</WaoButton>
        </template>
        <template v-else-if="activeRun">
          <WaoButton variant="secondary" @click="autoEvolve.closeModal()">先收起面板</WaoButton>
          <WaoButton
            variant="danger"
            :loading="autoEvolve.stopping.value"
            :disabled="activeRun.status === 'STOPPING' && autoEvolve.stopping.value"
            data-testid="ae-kill-switch-btn"
            @click="handleStop"
          >
            <i class="ri-stop-circle-line" aria-hidden="true"></i>
            <span>{{ activeRun.status === 'STOPPING' ? '再次确认急停' : '一键紧急停止' }}</span>
          </WaoButton>
        </template>
        <template v-else>
          <WaoButton variant="secondary" @click="autoEvolve.closeModal()">取消</WaoButton>
          <WaoButton
            variant="primary"
            :loading="autoEvolve.submitting.value"
            data-testid="ae-start-btn"
            @click="handleStart"
          >
            <i class="ri-sparkling-2-line" aria-hidden="true"></i>
            <span>立即启动自进化</span>
          </WaoButton>
        </template>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.ae-shell {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}

.ae-toolbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding: 12px 26px;
  background: var(--wao-bg-card);
  border-bottom: 1px solid var(--wao-divider);
  z-index: 3;
}

.ae-segment {
  display: inline-flex;
  align-items: center;
  padding: 3px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-divider);
  gap: 2px;
}

.ae-seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  padding: 4px 14px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-help);
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.ae-seg-btn:hover:not(.is-active) {
  color: var(--wao-text);
  background: var(--wao-bg-hover);
}

.ae-seg-btn.is-active {
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  font-weight: 600;
}

.ae-seg-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1;
}

.ae-seg-btn.is-active .ae-seg-count {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.ae-toolbar-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.ae-icon-btn {
  display: inline-grid;
  place-items: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-section);
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}

.ae-icon-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-primary-text);
  border-color: var(--wao-primary-line);
}

.ae-icon-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}

.ae-icon-btn .is-spinning {
  animation: aeSpin 0.9s linear infinite;
}

@keyframes aeSpin {
  to {
    transform: rotate(360deg);
  }
}

.ae-scroll-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.ae-scroll-wrap::before,
.ae-scroll-wrap::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  height: 20px;
  pointer-events: none;
  z-index: 2;
  opacity: 0;
  transition: opacity 0.16s ease;
}

.ae-scroll-wrap::before {
  top: 0;
  background: linear-gradient(to bottom, var(--wao-bg-card) 0%, transparent 100%);
}

.ae-scroll-wrap::after {
  bottom: 0;
  background: linear-gradient(to top, var(--wao-bg-card) 0%, transparent 100%);
}

.ae-scroll-wrap.has-top-fade::before,
.ae-scroll-wrap.has-bottom-fade::after {
  opacity: 1;
}

.ae-body {
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 14px 26px 24px;
}

.ae-body-inner {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.ae-status-strip {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}

.ae-quota-chips {
  display: flex;
  align-items: stretch;
  flex-wrap: wrap;
  gap: 8px;
}

.ae-quota-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
}

.ae-quota-chip.is-muted {
  color: var(--wao-text-3);
}

.ae-quota-card {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1 1 180px;
  min-width: 0;
  padding: 7px 10px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
}

.ae-quota-card.is-low {
  border-color: var(--wao-warning-line);
  background: var(--wao-warning-bg);
}

.ae-quota-card-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.ae-quota-label {
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
}

.ae-quota-val {
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
}

.ae-quota-card.is-low .ae-quota-label,
.ae-quota-card.is-low .ae-quota-val {
  color: var(--wao-warning-strong);
}

.ae-quota-countdown {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.35;
}

.ae-quota-card.is-low .ae-quota-countdown {
  color: var(--wao-warning-strong);
}

.ae-node-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: var(--wao-radius-pill);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
}

.ae-node-pill.is-online {
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
}

.ae-node-pill.is-offline {
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.ae-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.ae-alert {
  margin: 0;
  display: flex;
  align-items: flex-start;
  gap: var(--wao-space-1);
  padding: 10px 12px;
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-help);
  line-height: 1.5;
}

.ae-alert.is-danger {
  border: 1px solid var(--wao-danger-line);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}

.ae-alert.is-warning {
  border: 1px solid var(--wao-warning-line);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.ae-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ae-reuse-row {
  display: flex;
  align-items: center;
}

.ae-reuse-pill {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  max-width: 100%;
  min-height: 30px;
  padding: 4px 12px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-tint);
  color: var(--wao-primary-text);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}

.ae-reuse-pill:hover {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft);
}

.ae-reuse-pill:focus-visible,
.ae-recommend-pill:focus-visible,
.ae-seg-btn:focus-visible,
.ae-icon-btn:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.ae-reuse-preview {
  color: var(--wao-text-2);
  font-weight: 400;
}

.ae-two-col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.ae-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ae-field-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px var(--wao-space-1);
}

.ae-two-col .ae-field-head {
  min-height: 26px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.ae-label {
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
}

.ae-field-hint {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-recommend-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 24px;
  padding: 2px 9px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font: inherit;
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.ae-recommend-pill:hover {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft-2);
}

.ae-recommend-pill.is-adopted {
  border-color: var(--wao-primary);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
}

.ae-recommend-reason {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
}

.ae-chip-group {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}

.ae-concurrency-seg {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 2px;
  padding: 3px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}

.ae-concurrency-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 30px;
  padding: 4px 8px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.ae-concurrency-btn:hover:not(.is-active) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.ae-concurrency-btn.is-active {
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  font-weight: 600;
}

.ae-concurrency-btn:focus-visible,
.ae-mode-btn:focus-visible,
.ae-lane-chip:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.ae-lane-mode-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}

.ae-mode-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
}

.ae-mode-btn {
  min-height: 26px;
  padding: 2px 12px;
  border: 0;
  border-radius: var(--wao-radius-pill);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.ae-mode-btn:hover:not(.is-active) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.ae-mode-btn.is-active {
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  font-weight: 600;
}

.ae-lane-picker {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ae-lane-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 30px;
  padding: 0 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.ae-lane-chip:hover:not(.is-selected) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.ae-lane-chip.is-selected {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.ae-lane-convergence-hint {
  margin: 0;
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
}

.ae-choice-chip {
  min-height: 32px;
  padding: 0 11px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.ae-choice-chip:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.ae-choice-chip.active {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.ae-custom-row {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}

.ae-custom-label {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-number-input,
.ae-text-input {
  width: 100%;
  min-height: 38px;
  padding: 6px 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  box-sizing: border-box;
}

.ae-number-input {
  width: 112px;
}

.ae-number-input:focus-visible,
.ae-text-input:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}

.ae-scope-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wao-space-1);
}

.ae-scope-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 8px 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}

.ae-scope-card:hover {
  background: var(--wao-bg-hover);
}

.ae-scope-card.active {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft);
}

.ae-scope-title {
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
}

.ae-scope-card.active .ae-scope-title {
  color: var(--wao-primary-text);
}

.ae-scope-hint {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-toggle-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 8px 12px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  cursor: pointer;
}

.ae-checkbox {
  margin-top: 3px;
  accent-color: var(--wao-primary);
}

.ae-toggle-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ae-toggle-copy strong {
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
}

.ae-toggle-copy small {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-guardrails {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 12px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-tint);
}

.ae-guardrails-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.ae-guardrail-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ae-guardrail-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 3px 9px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
}

.ae-guardrail-badge span {
  min-width: 0;
  overflow-wrap: anywhere;
}

.ae-live-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ae-live-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}

.ae-live-title-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.ae-live-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: var(--wao-radius-pill);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.ae-live-badge.is-running {
  background: var(--wao-orca-working-bg);
  color: var(--wao-orca-working-fg);
}

.ae-live-badge.is-stopping {
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.ae-pulse-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--wao-orca-working-dot);
}

.ae-live-badge.is-stopping .ae-pulse-dot {
  background: var(--wao-warning-strong);
}

.ae-meta-chip {
  padding: 3px 9px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-refresh-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.ae-refresh-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.ae-kpi-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--wao-space-1);
}

.ae-kpi-card {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px 12px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
}

.ae-kpi-label {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-kpi-val {
  color: var(--wao-text);
  font-size: var(--wao-font-section);
  font-weight: var(--wao-weight-heading);
  line-height: 1.3;
}

.ae-kpi-sub {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-focus-summary {
  margin: 0;
  display: flex;
  align-items: baseline;
  gap: var(--wao-space-1);
  padding: 8px 12px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
}

.ae-focus-tag {
  flex: none;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.ae-section {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}

.ae-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}

.ae-section-title {
  margin: 0;
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
}

.ae-lane-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ae-lane-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  font-size: var(--wao-font-caption);
}

.ae-lane-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--wao-text-3);
}

.ae-lane-dot.is-running {
  background: var(--wao-orca-working-dot);
}

.ae-lane-dot.is-queued {
  background: var(--wao-text-3);
}

.ae-lane-dot.is-stopping,
.ae-lane-dot.is-stopped {
  background: var(--wao-warning-strong);
}

.ae-lane-dot.is-completed {
  background: var(--wao-success-strong);
}

.ae-lane-dot.is-failed {
  background: var(--wao-danger-strong);
}

.ae-lane-label {
  flex: none;
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
}

.ae-lane-status {
  flex: none;
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
}

.ae-lane-status.is-running {
  background: var(--wao-orca-working-bg);
  color: var(--wao-orca-working-fg);
}

.ae-lane-status.is-stopping,
.ae-lane-status.is-stopped {
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.ae-lane-status.is-completed {
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
}

.ae-lane-status.is-failed {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}

.ae-lane-task {
  flex: 1;
  min-width: 0;
  color: var(--wao-text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ae-lane-pr {
  flex: none;
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
}

.ae-pr-list,
.ae-timeline {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ae-pr-row {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding: 8px 10px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  font-size: var(--wao-font-help);
}

.ae-pr-num {
  flex: none;
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.ae-pr-title {
  flex: 1;
  min-width: 0;
  color: var(--wao-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ae-pr-sha {
  flex: none;
  padding: 1px 6px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-pr-link {
  flex: none;
  color: var(--wao-link);
  font-size: var(--wao-font-caption);
  text-decoration: none;
}

.ae-pr-link:hover {
  text-decoration: underline;
}

.ae-timeline-item {
  display: flex;
  align-items: baseline;
  gap: var(--wao-space-1);
  padding: 6px 10px;
  border-left: 2px solid var(--wao-primary-line);
  background: var(--wao-bg-sub);
  border-radius: var(--wao-radius-checkbox);
  font-size: var(--wao-font-caption);
}

.ae-timeline-time {
  flex: none;
  color: var(--wao-text-3);
}

.ae-timeline-stage {
  flex: none;
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.ae-timeline-text {
  color: var(--wao-text-2);
  overflow-wrap: anywhere;
}

.ae-empty-copy {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}

.ae-summary-heading,
.ae-summary-bullet,
.ae-summary-para {
  margin: 0;
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
}

.ae-summary-heading {
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}

.ae-summary-bullet {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.ae-summary-dot {
  flex: none;
  color: var(--wao-primary-text);
}

.ae-summary-code {
  padding: 0 4px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
}

.ae-summary-box {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--wao-font-caption);
  word-break: break-word;
}

.ae-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--wao-space-1);
  width: 100%;
}

@media (max-width: 650px) {
  .ae-toolbar {
    padding: 10px var(--wao-space-2);
  }
  .ae-body {
    padding: 12px var(--wao-space-2) 22px;
  }
  .ae-two-col,
  .ae-scope-grid,
  .ae-kpi-grid {
    grid-template-columns: 1fr;
  }
  .ae-concurrency-seg {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .ae-footer {
    flex-wrap: wrap;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ae-pulse-dot,
  .ae-icon-btn .is-spinning {
    animation: none;
  }
}
</style>
