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
  AUTO_EVOLVE_LANE_OPTIONS,
  formatAutoEvolveConcurrencySummary,
  formatAutoEvolveEventStage,
  formatAutoEvolveLaneLabel,
  formatAutoEvolveLaneStatusLabel,
  formatQuotaResetClock,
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
const COMPACT_SCOPE_OPTIONS: Array<{ value: AutoEvolveScope; label: string }> = [
  { value: 'all', label: '全端' },
  { value: 'pc', label: '仅 Web' },
  { value: 'ios', label: '仅 iOS' },
  { value: 'polish', label: '体验抛光' },
]
const COMPACT_LANE_LABELS: Record<AutoEvolveLaneId, string> = {
  web_ux: 'Web 体验',
  perf_stability: '性能稳定',
  ios_native: 'iOS 端',
  mac_desktop: 'Mac 桌面',
  server_sync: '服务端',
  knowledge_tools: '知识库效率',
}

const activeTab = ref<ActiveTab>('control')
const advancedOpen = ref(false)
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
const userTouchedConfig = ref(false)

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
  laneMode.value =
    normalizeAutoEvolveLaneMode(cfg.laneMode) === 'custom' && normalizedLanes.length > 0 ? 'custom' : 'auto'
  selectedLanes.value =
    laneMode.value === 'custom' ? normalizedLanes : resolveAutoEvolveAutoLanes(maxConcurrency.value)
}

function silentPrefillLastConfig() {
  if (userTouchedConfig.value) return
  const cfg = autoEvolve.lastReusableConfig.value
  if (!cfg) return
  applyConfig(cfg)
}

watch(
  () => autoEvolve.modalOpen.value,
  (open) => {
    if (open) {
      activeTab.value = 'control'
      advancedOpen.value = false
      userTouchedConfig.value = false
      silentPrefillLastConfig()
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

watch(
  () => autoEvolve.lastReusableConfig.value,
  (cfg) => {
    if (autoEvolve.modalOpen.value && cfg && !userTouchedConfig.value) {
      applyConfig(cfg)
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
    silentPrefillLastConfig()
    void nextTick(bindScrollObserver)
  }
})

onBeforeUnmount(() => {
  disconnectScrollObserver()
})

const activeRun = computed(() => autoEvolve.activeRun.value)
const activeRunSummaryBlocks = computed(() => parseAutoEvolveSummaryMarkdown(activeRun.value?.summaryMarkdown))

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

const archiveDisplayRuns = computed<AutoEvolveRun[]>(() => {
  if (autoEvolve.archiveRuns.value.length) return autoEvolve.archiveRuns.value
  return autoEvolve.recentRuns.value
})

const archiveCount = computed(() => archiveDisplayRuns.value.length)

const showOfflineBadge = computed(() => autoEvolve.loaded.value && !autoEvolve.orcaOnline.value)

const compactQuotaParts = computed(() => {
  const hint = autoEvolve.quotaHint.value
  const parts: Array<{ key: string; label: string; value: string; low: boolean }> = []
  if (hint.agyWeeklyRemainPct !== null && hint.agyWeeklyRemainPct !== undefined) {
    parts.push({
      key: 'weekly',
      label: 'Gemini 周余',
      value: `${hint.agyWeeklyRemainPct}%`,
      low: hint.agyWeeklyRemainPct <= minQuotaPct.value,
    })
  }
  if (hint.agyFiveHourRemainPct !== null && hint.agyFiveHourRemainPct !== undefined) {
    parts.push({
      key: 'fiveHour',
      label: '5h',
      value: `${hint.agyFiveHourRemainPct}%`,
      low: hint.agyFiveHourRemainPct <= minQuotaPct.value,
    })
  }
  if (!parts.length && hint.codexRemainPct !== null && hint.codexRemainPct !== undefined) {
    parts.push({
      key: 'codex',
      label: 'Codex 周余',
      value: `${hint.codexRemainPct}%`,
      low: hint.codexRemainPct <= minQuotaPct.value,
    })
  }
  return parts
})

const compactQuotaResetLabel = computed(() => {
  const hint = autoEvolve.quotaHint.value
  const now = autoEvolve.nowMs.value
  const primaryReset = hint.agyWeeklyResetAt ?? hint.agyFiveHourResetAt ?? hint.codexResetAt
  return formatQuotaResetClock(primaryReset, now)
})

const recommendedMinQuotaPct = computed<number | null>(() => {
  const raw = autoEvolve.quotaHint.value.recommendedMinQuotaPct
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null
})

const showLaneConvergenceHint = computed(
  () =>
    laneMode.value === 'custom' &&
    selectedLanes.value.length > 0 &&
    selectedLanes.value.length < maxConcurrency.value,
)

function formatCompactScopeLabel(val: AutoEvolveScope | string): string {
  return COMPACT_SCOPE_OPTIONS.find((item) => item.value === val)?.label ?? '全端'
}

const advancedSummaryText = computed(() => {
  const laneText = laneMode.value === 'auto' ? '智能分轨' : `自选 ${selectedLanes.value.length} 个方向`
  return `高级设置 · ${laneText} · 留底 ${minQuotaPct.value}% · 最多 ${maxRounds.value} 轮 · ${formatCompactScopeLabel(scope.value)}`
})

function setDurationPreset(val: DurationPreset) {
  userTouchedConfig.value = true
  durationPreset.value = val
}

function setMaxConcurrency(val: AutoEvolveConcurrency) {
  userTouchedConfig.value = true
  maxConcurrency.value = val
}

function setMinQuotaPct(val: number) {
  userTouchedConfig.value = true
  minQuotaPct.value = val
}

function setMaxRounds(val: number) {
  userTouchedConfig.value = true
  maxRounds.value = val
}

function setScope(val: AutoEvolveScope) {
  userTouchedConfig.value = true
  scope.value = val
}

function selectLaneMode(mode: AutoEvolveLaneMode) {
  userTouchedConfig.value = true
  laneMode.value = mode
  if (mode === 'custom' && selectedLanes.value.length === 0) {
    selectedLanes.value = resolveAutoEvolveAutoLanes(maxConcurrency.value)
  }
}

function toggleLane(laneId: AutoEvolveLaneId) {
  userTouchedConfig.value = true
  const exists = selectedLanes.value.includes(laneId)
  if (exists) {
    if (selectedLanes.value.length <= 1) return
    selectedLanes.value = selectedLanes.value.filter((id) => id !== laneId)
  } else {
    const next = [...selectedLanes.value, laneId]
    selectedLanes.value = AUTO_EVOLVE_LANE_OPTIONS.map((opt) => opt.id).filter((id) => next.includes(id))
  }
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
  userTouchedConfig.value = true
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
  toast('已回填该次战报配置', 'ri-history-line')
}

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
      return '进行中…'
    default:
      return '等待派单'
  }
}

const reversedEvents = computed(() => {
  const list = activeRun.value?.events ?? []
  return [...list].reverse()
})

const livePrMetricLabel = computed(() => {
  const count = activeRun.value?.deliveredPrs?.length ?? 0
  return count > 0 ? `${count} PR` : '进行中'
})

function formatClock(raw: string | null | undefined): string {
  if (!raw) return '--'
  const ms = parseAutoEvolveTime(raw)
  if (!Number.isFinite(ms)) return raw
  return new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
}

function formatDateTimeShort(raw: string | null | undefined): string {
  if (!raw) return '--'
  const ms = parseAutoEvolveTime(raw)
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
    toast(created.orcaOnline ? '自进化已启动' : '自进化已创建，等待本机 Orca 上线')
  }
}

async function handleStop() {
  const stopped = await autoEvolve.stop()
  if (stopped) {
    toast(stopped.status === 'STOPPED' ? '自进化已停止并生成战报' : '已触发急停，正在安全收口')
  }
}
</script>

<template>
  <SettingsDialogShell
    v-if="autoEvolve.modalOpen.value"
    title="自进化"
    appearance="compact"
    :show-icon="false"
    width="560px"
    height="auto"
    data-testid="auto-evolve-modal"
    @close="autoEvolve.closeModal()"
  >
    <div class="ae-shell">
      <!-- 顶部极简行：左侧中性分段切换，右侧仅离线轻提示 -->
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
            控制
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
            <span>战报</span>
            <span v-if="archiveCount > 0" class="ae-seg-count wao-tabular">{{ archiveCount }}</span>
          </button>
        </div>

        <span
          v-if="showOfflineBadge"
          class="ae-offline-pill"
          data-testid="ae-orca-offline-badge"
        >
          本机 Orca 离线
        </span>
      </div>

      <!-- 可滚动主体 -->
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

            <!-- 控制视图 -->
            <template v-else>
              <!-- 1 行紧凑额度余量条（单层浅底、0 嵌套边框） -->
              <div
                v-if="compactQuotaParts.length"
                class="ae-quota-line wao-tabular"
                data-testid="ae-quota-strip"
              >
                <span class="ae-quota-values">
                  <template v-for="(item, idx) in compactQuotaParts" :key="item.key">
                    <span v-if="idx > 0" class="ae-quota-sep" aria-hidden="true">·</span>
                    <span :class="{ 'is-low': item.low }">
                      {{ item.label }}
                      <strong>{{ item.value }}</strong>
                    </span>
                  </template>
                </span>
                <span
                  v-if="compactQuotaResetLabel"
                  class="ae-quota-reset"
                  data-testid="ae-quota-countdown"
                >
                  {{ compactQuotaResetLabel }}
                </span>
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
                        <span class="ae-status-dot" aria-hidden="true"></span>
                        <span>{{ activeRun.status === 'STOPPING' ? '正在收口…' : '运行中' }}</span>
                      </span>
                      <span class="ae-meta-text wao-tabular" data-testid="ae-live-concurrency-chip">
                        {{ formatAutoEvolveConcurrencySummary(activeRun.maxConcurrency, activeRun.laneMode, activeRun.lanes) }}
                        · {{ formatCompactScopeLabel(activeRun.scope) }}
                      </span>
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
                      <span class="ae-kpi-sub wao-tabular">留底 {{ activeRun.minQuotaPct }}%</span>
                    </div>
                    <div class="ae-kpi-card">
                      <span class="ae-kpi-label">产出进度</span>
                      <strong class="ae-kpi-val wao-tabular" data-testid="ae-pr-count">
                        {{ livePrMetricLabel }}
                      </strong>
                      <span class="ae-kpi-sub wao-tabular">始于 {{ formatClock(activeRun.startedAt) }}</span>
                    </div>
                  </div>

                  <p v-if="activeRun.focusPrompt" class="ae-focus-summary">
                    <span class="ae-focus-tag">焦点</span>
                    <span>{{ activeRun.focusPrompt }}</span>
                  </p>

                  <!-- 并行泳道紧凑清单（静态语义微点、0 阴影脉冲） -->
                  <div v-if="activeLaneStates.length" class="ae-section" data-testid="ae-lanes-section">
                    <h3 class="ae-section-title">并行泳道（{{ activeLaneStates.length }}）</h3>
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
                        <span
                          v-if="lane.mergedPrCount > 0"
                          class="ae-lane-pr wao-tabular"
                          :data-testid="`ae-lane-pr-${lane.lane}`"
                        >
                          {{ lane.mergedPrCount }} PR
                        </span>
                      </li>
                    </ul>
                  </div>

                  <!-- 已交付 PR 列表（有产出才展示） -->
                  <div v-if="activeRun.deliveredPrs.length" class="ae-section">
                    <h3 class="ae-section-title">已交付 PR</h3>
                    <ul class="ae-pr-list" data-testid="ae-pr-list">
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
                  </div>

                  <!-- 实时事件时间线 -->
                  <div v-if="reversedEvents.length" class="ae-section">
                    <h3 class="ae-section-title">最近动态</h3>
                    <ul class="ae-timeline" data-testid="ae-event-timeline">
                      <li v-for="(ev, idx) in reversedEvents" :key="`${ev.at}-${idx}`" class="ae-timeline-item">
                        <span class="ae-timeline-time wao-tabular">{{ formatClock(ev.at) }}</span>
                        <span class="ae-timeline-stage">{{ formatAutoEvolveEventStage(ev.stage) }}</span>
                        <span class="ae-timeline-text">{{ ev.summary }}</span>
                      </li>
                    </ul>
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

              <!-- 极简单焦点空闲配置态 -->
              <template v-else>
                <div class="ae-form" data-testid="ae-config-panel">
                  <!-- 高频决策 1：时长 -->
                  <div class="ae-field">
                    <label class="ae-label">运行时长</label>
                    <div class="ae-pill-row" role="radiogroup" aria-label="运行时长" data-testid="ae-duration-group">
                      <button
                        v-for="opt in DURATION_OPTIONS"
                        :key="opt.value"
                        type="button"
                        class="ae-choice-pill wao-tabular"
                        :class="{ 'is-selected': durationPreset === opt.value }"
                        :aria-pressed="durationPreset === opt.value"
                        :data-testid="`ae-duration-${opt.value}`"
                        @click="setDurationPreset(opt.value)"
                      >
                        {{ opt.label }}
                      </button>
                    </div>
                    <div v-if="durationPreset === 'custom'" class="ae-custom-row">
                      <label class="ae-custom-label" for="ae-custom-minutes">时长（分钟）</label>
                      <input
                        id="ae-custom-minutes"
                        v-model.number="customMinutes"
                        type="number"
                        min="15"
                        max="720"
                        step="15"
                        class="ae-number-input wao-tabular"
                        @input="userTouchedConfig = true"
                      />
                    </div>
                  </div>

                  <!-- 高频决策 2：并发线程 -->
                  <div class="ae-field">
                    <label class="ae-label">并发线程</label>
                    <div
                      class="ae-pill-row"
                      role="radiogroup"
                      aria-label="并发线程"
                      data-testid="ae-concurrency-group"
                    >
                      <button
                        v-for="opt in AUTO_EVOLVE_CONCURRENCY_OPTIONS"
                        :key="opt.value"
                        type="button"
                        class="ae-choice-pill wao-tabular"
                        :class="{ 'is-selected': maxConcurrency === opt.value }"
                        :aria-pressed="maxConcurrency === opt.value"
                        :data-testid="`ae-concurrency-${opt.value}`"
                        @click="setMaxConcurrency(opt.value)"
                      >
                        {{ opt.shortLabel }}
                      </button>
                    </div>
                  </div>

                  <!-- 1 行轻盈可选备注 -->
                  <div class="ae-field">
                    <input
                      id="ae-focus-input"
                      v-model="focusPrompt"
                      type="text"
                      maxlength="500"
                      class="ae-text-input"
                      aria-label="补充想优先优化的方向"
                      placeholder="补充想优先优化的方向（可选）"
                      @input="userTouchedConfig = true"
                    />
                  </div>

                  <!-- 默认严格收起的「高级设置」摘要行 -->
                  <div class="ae-adv-wrap">
                    <button
                      type="button"
                      class="ae-adv-toggle"
                      :aria-expanded="advancedOpen"
                      data-testid="ae-advanced-toggle"
                      @click="advancedOpen = !advancedOpen"
                    >
                      <span class="ae-adv-summary wao-tabular">{{ advancedSummaryText }}</span>
                      <span class="ae-adv-arrow" aria-hidden="true">{{ advancedOpen ? '▾' : '▸' }}</span>
                    </button>

                    <div v-if="advancedOpen" class="ae-adv-panel" data-testid="ae-advanced-panel">
                      <!-- ① 演进方向 -->
                      <div class="ae-adv-row">
                        <span class="ae-adv-key">演进方向</span>
                        <div class="ae-pill-row" role="radiogroup" aria-label="演进方向" data-testid="ae-lane-mode-group">
                          <button
                            type="button"
                            class="ae-choice-pill is-compact"
                            :class="{ 'is-selected': laneMode === 'auto' }"
                            :aria-pressed="laneMode === 'auto'"
                            data-testid="ae-lane-mode-auto"
                            @click="selectLaneMode('auto')"
                          >
                            智能分轨
                          </button>
                          <button
                            type="button"
                            class="ae-choice-pill is-compact"
                            :class="{ 'is-selected': laneMode === 'custom' }"
                            :aria-pressed="laneMode === 'custom'"
                            data-testid="ae-lane-mode-custom"
                            @click="selectLaneMode('custom')"
                          >
                            自选方向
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
                          class="ae-choice-pill is-compact"
                          :class="{ 'is-selected': selectedLanes.includes(lane.id) }"
                          :aria-pressed="selectedLanes.includes(lane.id)"
                          :data-testid="`ae-lane-chip-${lane.id}`"
                          @click="toggleLane(lane.id)"
                        >
                          {{ COMPACT_LANE_LABELS[lane.id] }}
                        </button>
                      </div>

                      <p
                        v-if="showLaneConvergenceHint"
                        class="ae-soft-hint"
                        data-testid="ae-lane-convergence-hint"
                      >
                        已按所选 {{ selectedLanes.length }} 个方向收敛并发，确保零冲突
                      </p>

                      <!-- ② 额度留底 -->
                      <div class="ae-adv-row">
                        <span class="ae-adv-key">额度留底</span>
                        <div class="ae-pill-row" role="radiogroup" aria-label="额度留底">
                          <button
                            v-for="pct in QUOTA_FLOOR_OPTIONS"
                            :key="pct"
                            type="button"
                            class="ae-choice-pill is-compact wao-tabular"
                            :class="{ 'is-selected': minQuotaPct === pct }"
                            :aria-pressed="minQuotaPct === pct"
                            :data-testid="`ae-quota-floor-${pct}`"
                            @click="setMinQuotaPct(pct)"
                          >
                            <span>{{ pct }}%</span>
                            <span
                              v-if="recommendedMinQuotaPct === pct"
                              class="ae-suggest-tag"
                              data-testid="ae-recommend-hint"
                            >
                              建议
                            </span>
                          </button>
                        </div>
                      </div>

                      <!-- ③ 最大轮次 -->
                      <div class="ae-adv-row">
                        <span class="ae-adv-key">最大轮次</span>
                        <div class="ae-pill-row" role="radiogroup" aria-label="最大轮次">
                          <button
                            v-for="cnt in MAX_ROUND_OPTIONS"
                            :key="cnt"
                            type="button"
                            class="ae-choice-pill is-compact wao-tabular"
                            :class="{ 'is-selected': maxRounds === cnt }"
                            :aria-pressed="maxRounds === cnt"
                            :data-testid="`ae-max-rounds-${cnt}`"
                            @click="setMaxRounds(cnt)"
                          >
                            {{ cnt }} 轮
                          </button>
                        </div>
                      </div>

                      <!-- ④ 端侧范围 -->
                      <div class="ae-adv-row">
                        <span class="ae-adv-key">端侧范围</span>
                        <div class="ae-pill-row" role="radiogroup" aria-label="端侧范围">
                          <button
                            v-for="opt in COMPACT_SCOPE_OPTIONS"
                            :key="opt.value"
                            type="button"
                            class="ae-choice-pill is-compact"
                            :class="{ 'is-selected': scope === opt.value }"
                            :aria-pressed="scope === opt.value"
                            :data-testid="`ae-scope-${opt.value}`"
                            @click="setScope(opt.value)"
                          >
                            {{ opt.label }}
                          </button>
                        </div>
                      </div>

                      <!-- 自动决策轻开关 -->
                      <label class="ae-auto-decide-row">
                        <input
                          v-model="autoDecide"
                          type="checkbox"
                          class="ae-checkbox"
                          data-testid="ae-auto-decide-toggle"
                          @change="userTouchedConfig = true"
                        />
                        <span>常规决策自动采用首推方案</span>
                      </label>
                    </div>
                  </div>
                </div>
              </template>
            </template>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="ae-footer">
        <template v-if="activeTab === 'archive'">
          <button type="button" class="ae-text-btn" @click="activeTab = 'control'">返回控制</button>
          <WaoButton variant="secondary" @click="autoEvolve.closeModal()">关闭</WaoButton>
        </template>
        <template v-else-if="activeRun">
          <button type="button" class="ae-text-btn" @click="autoEvolve.closeModal()">先收起</button>
          <button
            type="button"
            class="ae-kill-btn"
            :disabled="autoEvolve.stopping.value"
            data-testid="ae-kill-switch-btn"
            @click="handleStop"
          >
            <i class="ri-stop-circle-line" aria-hidden="true"></i>
            <span>{{ activeRun.status === 'STOPPING' ? '再次确认急停' : '一键急停' }}</span>
          </button>
        </template>
        <template v-else>
          <button type="button" class="ae-text-btn" @click="autoEvolve.closeModal()">取消</button>
          <WaoButton
            variant="primary"
            :loading="autoEvolve.submitting.value"
            data-testid="ae-start-btn"
            @click="handleStart"
          >
            开始自进化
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
  gap: 10px;
  padding: 10px 20px 8px;
  background: var(--wao-bg-card);
}

/* 中性分段 Tab（0 品牌蓝） */
.ae-segment {
  display: inline-flex;
  align-items: center;
  padding: 3px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  gap: 2px;
}

.ae-seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 28px;
  padding: 4px 12px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  font: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}

.ae-seg-btn:hover:not(.is-active) {
  color: var(--wao-text);
}

.ae-seg-btn.is-active {
  background: var(--wao-bg-card);
  color: var(--wao-text);
  border-color: var(--wao-divider);
  font-weight: var(--wao-weight-heading);
}

.ae-seg-count {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-weight: 500;
}

.ae-offline-pill {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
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
  height: 16px;
  pointer-events: none;
  z-index: 2;
  opacity: 0;
  transition: opacity 0.14s ease;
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
  padding: 6px 20px 18px;
}

.ae-body-inner {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

/* 1 行紧凑额度余量条（单层极浅底、0 嵌套边框） */
.ae-quota-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 10px;
  padding: 9px 12px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
}

.ae-quota-values {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.ae-quota-values strong {
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}

.ae-quota-values .is-low,
.ae-quota-values .is-low strong {
  color: var(--wao-warning-strong);
}

.ae-quota-sep {
  color: var(--wao-text-weak);
}

.ae-quota-reset {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-alert {
  margin: 0;
  display: flex;
  align-items: flex-start;
  gap: var(--wao-space-1);
  padding: 9px 12px;
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-caption);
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
  gap: 15px;
}

.ae-field {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.ae-label {
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
}

.ae-pill-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/* 克制中性选中胶囊（绝不使用高饱和品牌蓝） */
.ae-choice-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 32px;
  padding: 0 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-help);
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}

.ae-choice-pill.is-compact {
  min-height: 28px;
  padding: 0 10px;
  font-size: var(--wao-font-caption);
}

.ae-choice-pill:hover:not(.is-selected) {
  border-color: var(--wao-text-3);
  color: var(--wao-text);
}

.ae-choice-pill.is-selected {
  background: var(--wao-bg-sub);
  border-color: var(--wao-text);
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}

.ae-choice-pill:focus-visible,
.ae-seg-btn:focus-visible,
.ae-adv-toggle:focus-visible,
.ae-text-btn:focus-visible,
.ae-kill-btn:focus-visible,
.ae-refresh-btn:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.ae-suggest-tag {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-weight: 400;
}

.ae-custom-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ae-custom-label {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-number-input,
.ae-text-input {
  width: 100%;
  min-height: 36px;
  padding: 6px 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-help);
  box-sizing: border-box;
}

.ae-number-input {
  width: 104px;
}

.ae-number-input:focus-visible,
.ae-text-input:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}

/* 折叠高级设置区 */
.ae-adv-wrap {
  border-top: 1px solid var(--wao-divider);
  padding-top: 11px;
}

.ae-adv-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 2px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  font: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  transition: color 0.14s ease;
}

.ae-adv-toggle:hover {
  color: var(--wao-text);
}

.ae-adv-summary {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ae-adv-arrow {
  flex: none;
  color: var(--wao-text-3);
}

.ae-adv-panel {
  margin-top: 10px;
  padding: 12px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.ae-adv-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.ae-adv-key {
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.ae-lane-picker {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ae-soft-hint {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
}

.ae-auto-decide-row {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding-top: 2px;
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.ae-checkbox {
  margin: 0;
  accent-color: var(--wao-text);
}

/* 运行态 */
.ae-live-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ae-live-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.ae-live-title-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.ae-live-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: var(--wao-radius-pill);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.ae-live-badge.is-running {
  background: var(--wao-bg-sub);
  color: var(--wao-text);
}

.ae-live-badge.is-stopping {
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.ae-status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--wao-success);
}

.ae-live-badge.is-stopping .ae-status-dot {
  background: var(--wao-warning-strong);
}

.ae-meta-text {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-refresh-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 26px;
  padding: 0 9px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font: inherit;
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
  gap: 8px;
}

.ae-kpi-card {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 9px 11px;
  border-radius: var(--wao-radius-control);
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
  gap: 8px;
  padding: 8px 11px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
}

.ae-focus-tag {
  flex: none;
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}

.ae-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ae-section-title {
  margin: 0;
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.ae-lane-list,
.ae-pr-list,
.ae-timeline {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.ae-lane-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 34px;
  padding: 5px 10px;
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
  background: var(--wao-success);
}

.ae-lane-dot.is-queued {
  background: var(--wao-text-weak);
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
  font-weight: 500;
  white-space: nowrap;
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
  color: var(--wao-text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ae-lane-pr {
  flex: none;
  color: var(--wao-text-2);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
}

.ae-pr-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  font-size: var(--wao-font-caption);
}

.ae-pr-num {
  flex: none;
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}

.ae-pr-title {
  flex: 1;
  min-width: 0;
  color: var(--wao-text-2);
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
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  text-decoration: none;
}

.ae-pr-link:hover {
  color: var(--wao-text);
  text-decoration: underline;
}

.ae-timeline-item {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 5px 9px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  font-size: var(--wao-font-caption);
}

.ae-timeline-time {
  flex: none;
  color: var(--wao-text-3);
}

.ae-timeline-stage {
  flex: none;
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}

.ae-timeline-text {
  color: var(--wao-text-2);
  overflow-wrap: anywhere;
}

.ae-summary-box {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--wao-font-caption);
  word-break: break-word;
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
  color: var(--wao-text-3);
}

.ae-summary-code {
  padding: 0 4px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
}

/* 底栏：左纯文字取消，右唯一实心焦点按钮 */
.ae-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  width: 100%;
}

.ae-text-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--wao-control-height);
  padding: 8px 14px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-body);
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.ae-text-btn:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.ae-kill-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: var(--wao-control-height);
  padding: 8px 16px;
  border: 1px solid var(--wao-cal-today-bg);
  border-radius: var(--wao-radius-control);
  background: var(--wao-cal-today-bg);
  color: var(--wao-cal-today-fg);
  font: inherit;
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
  cursor: pointer;
  transition: opacity 0.14s ease;
}

.ae-kill-btn:hover:not(:disabled) {
  opacity: 0.9;
}

.ae-kill-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}

@media (max-width: 600px) {
  .ae-toolbar {
    padding: 8px var(--wao-space-2);
  }
  .ae-body {
    padding: 6px var(--wao-space-2) 16px;
  }
  .ae-kpi-grid {
    grid-template-columns: 1fr;
  }
}
</style>
