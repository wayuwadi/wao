<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { fetchOrcaNodes } from '@/api/orcaRelay'
import { useOrcaHub } from '@/composables/useOrcaHub'
import { toast } from '@/composables/toast'
import {
  adaptOrcaNodesToRegiaSnapshot,
  createRegiaOfflineSnapshot,
  formatRegiaElapsed,
  formatRegiaHostShort,
  formatRegiaModelShort,
  formatRegiaRelativeTime,
  formatRegiaSyncAge,
  groupRegiaBotsByHost,
  hasDesktopRegiaBridge,
  normalizeRegiaSnapshot,
  openSafeRegiaPrUrl,
  REGIA_POLL_INTERVAL_MS,
  regiaBotStateLabel,
  regiaItemStatusLabel,
  type RegiaBotDto,
  type RegiaItemDto,
  type RegiaOpenPrDto,
  type RegiaQueueFilter,
  type RegiaSnapshotDto,
  type RegiaSourceMode,
  type RegiaSummaryDto,
  type RegiaWorkerDto,
} from '@/utils/regiaDeck'

interface RegiaHoverState {
  kind: 'bot' | 'worker'
  key: string
  bot: RegiaBotDto
  worker?: RegiaWorkerDto
  hostLabel: string
  x: number
  y: number
}

const HOVER_SHOW_DELAY_MS = 80
const HOVER_HIDE_DELAY_MS = 110
const HOVER_CARD_WIDTH = 312
const HOVER_CARD_ESTIMATED_HEIGHT = 228

const props = withDefaults(
  defineProps<{
    rootLabel?: string
  }>(),
  {
    rootLabel: '我（决策节点）',
  },
)

const emit = defineEmits<{
  close: []
  'summary-change': [summary: RegiaSummaryDto, running: boolean]
}>()

const orcaHub = useOrcaHub()

const activeTab = ref<'topology' | 'queue'>('topology')
const queueFilter = ref<RegiaQueueFilter>('all')
const selectedBotId = ref<string | null>(null)
const sourceMode = ref<RegiaSourceMode>(hasDesktopRegiaBridge() ? 'desktop' : 'browser-relay')
const relayOnlineCount = ref(0)
const snapshot = shallowRef<RegiaSnapshotDto | null>(null)
const hovered = shallowRef<RegiaHoverState | null>(null)
const loading = ref(false)
const nowMs = ref(Date.now())

let pollTimer: ReturnType<typeof setInterval> | null = null
let clockTimer: ReturnType<typeof setInterval> | null = null
let hoverShowTimer: ReturnType<typeof setTimeout> | null = null
let hoverHideTimer: ReturnType<typeof setTimeout> | null = null
let requestGen = 0
let disposed = false
let windowBlurred = false

const emptySummary: RegiaSummaryDto = {
  needsYou: 0,
  workingBots: 0,
  activeWorkers: 0,
  openPrs: 0,
}

const summary = computed<RegiaSummaryDto>(() => snapshot.value?.summary ?? emptySummary)
const hostGroups = computed(() => (snapshot.value ? groupRegiaBotsByHost(snapshot.value) : []))
const onlineHostCount = computed(() => hostGroups.value.filter((g) => g.online).length)
const openPrs = computed<RegiaOpenPrDto[]>(() => snapshot.value?.openPrs ?? [])

const botNameById = computed(() => {
  const map = new Map<string, string>()
  for (const bot of snapshot.value?.bots ?? []) {
    map.set(bot.id, bot.name)
  }
  return map
})

const workerLabelById = computed(() => {
  const map = new Map<string, string>()
  for (const w of snapshot.value?.workers ?? []) {
    map.set(w.id, w.branch || w.label)
  }
  return map
})

const syncAgeLabel = computed(() => {
  if (!snapshot.value) return loading.value ? '同步中…' : '等待同步'
  return formatRegiaSyncAge(snapshot.value.fetchedAt, nowMs.value)
})

const filteredItems = computed<RegiaItemDto[]>(() => {
  const items = snapshot.value?.items ?? []
  if (queueFilter.value === 'all') return items
  return items.filter((item) => item.status === queueFilter.value)
})

const queueFilterCounts = computed(() => {
  const items = snapshot.value?.items ?? []
  return {
    all: items.length,
    needs_you: items.filter((item) => item.status === 'needs_you').length,
    in_progress: items.filter((item) => item.status === 'in_progress').length,
    waiting: items.filter((item) => item.status === 'waiting').length,
  }
})

function isPageInactive(): boolean {
  return (typeof document !== 'undefined' && document.hidden) || windowBlurred
}

function clearHoverTimers() {
  if (hoverShowTimer) {
    clearTimeout(hoverShowTimer)
    hoverShowTimer = null
  }
  if (hoverHideTimer) {
    clearTimeout(hoverHideTimer)
    hoverHideTimer = null
  }
}

function clearHoverCard() {
  clearHoverTimers()
  hovered.value = null
}

function computeClampedHoverPosition(targetEl: HTMLElement | null): { x: number; y: number } {
  if (!targetEl || typeof window === 'undefined') return { x: 24, y: 120 }
  const rect = targetEl.getBoundingClientRect()
  const vw = window.innerWidth || 1280
  const vh = window.innerHeight || 800
  const pad = 12

  let x = rect.left
  if (x + HOVER_CARD_WIDTH + pad > vw) {
    x = Math.max(pad, vw - HOVER_CARD_WIDTH - pad)
  }
  x = Math.max(pad, x)

  let y = rect.bottom + 8
  if (y + HOVER_CARD_ESTIMATED_HEIGHT + pad > vh) {
    y = Math.max(pad, rect.top - HOVER_CARD_ESTIMATED_HEIGHT - 8)
  }
  return { x: Math.round(x), y: Math.round(y) }
}

function scheduleHoverBot(bot: RegiaBotDto, hostLabel: string, event: Event) {
  if (disposed) return
  clearHoverTimers()
  const targetEl = event.currentTarget as HTMLElement | null
  const key = `bot:${bot.id}`
  hoverShowTimer = setTimeout(() => {
    hoverShowTimer = null
    if (disposed) return
    const pos = computeClampedHoverPosition(targetEl)
    hovered.value = {
      kind: 'bot',
      key,
      bot,
      hostLabel,
      x: pos.x,
      y: pos.y,
    }
  }, HOVER_SHOW_DELAY_MS)
}

function scheduleHoverWorker(worker: RegiaWorkerDto, bot: RegiaBotDto, hostLabel: string, event: Event) {
  if (disposed) return
  clearHoverTimers()
  const targetEl = event.currentTarget as HTMLElement | null
  const key = `worker:${worker.id}`
  hoverShowTimer = setTimeout(() => {
    hoverShowTimer = null
    if (disposed) return
    const pos = computeClampedHoverPosition(targetEl)
    hovered.value = {
      kind: 'worker',
      key,
      bot,
      worker,
      hostLabel,
      x: pos.x,
      y: pos.y,
    }
  }, HOVER_SHOW_DELAY_MS)
}

function scheduleHoverHide() {
  if (hoverShowTimer) {
    clearTimeout(hoverShowTimer)
    hoverShowTimer = null
  }
  if (hoverHideTimer) clearTimeout(hoverHideTimer)
  hoverHideTimer = setTimeout(() => {
    hoverHideTimer = null
    hovered.value = null
  }, HOVER_HIDE_DELAY_MS)
}

function keepHoverOpen() {
  if (hoverHideTimer) {
    clearTimeout(hoverHideTimer)
    hoverHideTimer = null
  }
}

function hoverCardPr(state: RegiaHoverState): RegiaOpenPrDto | null {
  if (state.kind === 'worker' && state.worker) {
    if (state.worker.prNumber && state.worker.prUrl) {
      return {
        number: state.worker.prNumber,
        title: state.worker.recentSummary || state.worker.label,
        url: state.worker.prUrl,
        branch: state.worker.branch,
        botId: state.bot.id,
        workerId: state.worker.id,
        state: 'OPEN',
      }
    }
    return openPrs.value.find((pr) => pr.workerId === state.worker?.id) ?? null
  }
  return openPrs.value.find((pr) => pr.botId === state.bot.id) ?? null
}

function toggleSelectBot(botId: string) {
  selectedBotId.value = selectedBotId.value === botId ? null : botId
}

async function handleOpenBot(bot: RegiaBotDto) {
  clearHoverCard()
  const ok = await orcaHub.openBot({
    botId: bot.id,
    ...(bot.environment ? { environment: bot.environment } : {}),
  })
  if (ok) {
    toast(`已在 Orca 打开 ${bot.name}`)
  }
}

async function handleOpenBotPending(bot: RegiaBotDto, items: RegiaItemDto[]) {
  clearHoverCard()
  const firstPending = items.find((item) => item.status === 'needs_you')
  const ok = await orcaHub.openBot({
    botId: bot.id,
    ...(firstPending ? { botItem: firstPending.number } : {}),
    ...(firstPending?.environment || bot.environment
      ? { environment: firstPending?.environment || bot.environment }
      : {}),
  })
  if (ok) {
    toast(firstPending ? `已在 Orca 打开 ${bot.name} #${firstPending.number}` : `已在 Orca 打开 ${bot.name}`)
  }
}

async function handleOpenWorker(worker: RegiaWorkerDto, bot: RegiaBotDto) {
  clearHoverCard()
  const env = worker.environment || bot.environment
  const ok = await orcaHub.openWorker({
    ...(worker.dispatchId ? { dispatchId: worker.dispatchId } : {}),
    ...(worker.chatId ? { chatId: worker.chatId } : {}),
    ...(worker.worktree ? { worktree: worker.worktree } : {}),
    botId: worker.botId,
    ...(env ? { environment: env } : {}),
  })
  if (ok) {
    toast(`已在 Orca 打开 ${worker.branch || worker.label}`)
  }
}

async function handleOpenItem(item: RegiaItemDto) {
  clearHoverCard()
  const ok = await orcaHub.openBot({
    botId: item.botId,
    botItem: item.number,
    ...(item.environment ? { environment: item.environment } : {}),
  })
  if (ok) {
    toast(`已在 Orca 打开 ${item.botName} #${item.number}`)
  }
}

function handleOpenPr(url?: string | null) {
  clearHoverCard()
  openSafeRegiaPrUrl(url)
}

function prOwnerLabel(pr: RegiaOpenPrDto): string {
  if (pr.workerId && workerLabelById.value.has(pr.workerId)) {
    return workerLabelById.value.get(pr.workerId)!
  }
  if (pr.botId && botNameById.value.has(pr.botId)) {
    return botNameById.value.get(pr.botId)!
  }
  return pr.branch || ''
}

async function fetchSnapshot(force: boolean) {
  if (disposed) return
  const gen = ++requestGen
  loading.value = true
  try {
    const bridge = typeof window !== 'undefined' ? window.waoOrcaBridge : undefined
    let next: RegiaSnapshotDto
    if (typeof bridge?.getRegiaSnapshot === 'function') {
      sourceMode.value = 'desktop'
      relayOnlineCount.value = 0
      const raw = force
        ? await bridge.getRegiaSnapshot({ force: true })
        : await bridge.getRegiaSnapshot({ force: false })
      if (disposed || gen !== requestGen) return
      next = normalizeRegiaSnapshot(raw, Date.now())
    } else {
      sourceMode.value = 'browser-relay'
      activeTab.value = 'topology'
      const nodesResp = await fetchOrcaNodes()
      if (disposed || gen !== requestGen) return
      const nodes = Array.isArray(nodesResp?.nodes) ? nodesResp.nodes : []
      relayOnlineCount.value = nodes.filter(
        (node) => node.onlineState === 'online' && node.orcaRunning,
      ).length
      next = adaptOrcaNodesToRegiaSnapshot(nodesResp, Date.now())
    }

    snapshot.value = next
    nowMs.value = Date.now()
    if (selectedBotId.value && !next.bots.some((b) => b.id === selectedBotId.value)) {
      selectedBotId.value = null
    }
    emit('summary-change', next.summary, next.running)
  } catch (cause) {
    if (disposed || gen !== requestGen) return
    const fallback = createRegiaOfflineSnapshot(
      cause instanceof Error ? cause.message : '读取 Orca 实时状态失败',
      hasDesktopRegiaBridge(),
      Date.now(),
    )
    if (!snapshot.value) {
      snapshot.value = fallback
    }
    emit('summary-change', snapshot.value.summary, snapshot.value.running)
  } finally {
    if (!disposed && gen === requestGen) {
      loading.value = false
    }
  }
}

function stopPollTimer() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

function startPollTimer() {
  stopPollTimer()
  if (disposed || isPageInactive()) return
  pollTimer = setInterval(() => {
    if (disposed || isPageInactive()) return
    void fetchSnapshot(false)
  }, REGIA_POLL_INTERVAL_MS)
}

function stopClockTimer() {
  if (clockTimer) {
    clearInterval(clockTimer)
    clockTimer = null
  }
}

function startClockTimer() {
  stopClockTimer()
  if (disposed || isPageInactive()) return
  clockTimer = setInterval(() => {
    if (disposed || isPageInactive()) return
    nowMs.value = Date.now()
  }, 5_000)
}

function onVisibilityChange() {
  if (disposed) return
  if (document.hidden) {
    stopPollTimer()
    stopClockTimer()
    clearHoverCard()
  } else if (!windowBlurred) {
    nowMs.value = Date.now()
    startPollTimer()
    startClockTimer()
    void fetchSnapshot(false)
  }
}

function onWindowBlur() {
  windowBlurred = true
  stopPollTimer()
  stopClockTimer()
  clearHoverCard()
}

function onWindowFocus() {
  windowBlurred = false
  if (disposed || (typeof document !== 'undefined' && document.hidden)) return
  nowMs.value = Date.now()
  startPollTimer()
  startClockTimer()
  void fetchSnapshot(false)
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    if (hovered.value) {
      event.preventDefault()
      event.stopPropagation()
      clearHoverCard()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  }
}

function onScrollClearHover() {
  if (hovered.value) clearHoverCard()
}

function cleanupResources() {
  disposed = true
  requestGen++
  stopPollTimer()
  stopClockTimer()
  clearHoverCard()
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('blur', onWindowBlur)
  window.removeEventListener('focus', onWindowFocus)
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('scroll', onScrollClearHover, true)
  snapshot.value = null
  relayOnlineCount.value = 0
  selectedBotId.value = null
  loading.value = false
}

onMounted(() => {
  disposed = false
  windowBlurred = false
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('focus', onWindowFocus)
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('scroll', onScrollClearHover, true)
  void fetchSnapshot(false)
  startPollTimer()
  startClockTimer()
})

onBeforeUnmount(() => {
  cleanupResources()
})
</script>

<template>
  <section
    id="home-regia-deck"
    class="regia-deck"
    aria-label="Bot 与 Worker 全景细粒度拓扑监控台"
    data-testid="home-regia-deck"
  >
    <!-- 第一层：顶部中枢行「我（决策节点）」+ 全局在线概览 -->
    <header class="regia-hub-row">
      <div class="regia-hub-left">
        <div class="regia-root-node" data-testid="regia-root-node">
          <span class="regia-root-dot" :class="{ 'is-online': snapshot?.running }" aria-hidden="true"></span>
          <strong class="regia-root-label">{{ props.rootLabel }}</strong>
          <span class="regia-root-role">决策中枢</span>
        </div>

        <div
          v-if="sourceMode === 'desktop'"
          class="regia-tabs"
          role="tablist"
          aria-label="全景监控视图切换"
          data-testid="regia-tablist"
        >
          <button
            type="button"
            role="tab"
            class="regia-tab"
            :class="{ active: activeTab === 'topology' }"
            :aria-selected="activeTab === 'topology'"
            data-testid="regia-tab-topology"
            @click="activeTab = 'topology'"
          >
            拓扑全景
          </button>
          <button
            type="button"
            role="tab"
            class="regia-tab"
            :class="{ active: activeTab === 'queue' }"
            :aria-selected="activeTab === 'queue'"
            data-testid="regia-tab-queue"
            @click="activeTab = 'queue'"
          >
            任务队列
            <span v-if="summary.needsYou > 0" class="regia-tab-badge wao-tabular">{{ summary.needsYou }}</span>
          </button>
        </div>
      </div>

      <div class="regia-scoreboard wao-tabular" aria-label="全局在线概览" data-testid="regia-scoreboard">
        <template v-if="sourceMode === 'desktop'">
          <span class="score-item" data-testid="regia-hosts-online">
            主机在线 <strong>{{ onlineHostCount }}</strong>
          </span>
          <span class="score-sep" aria-hidden="true">·</span>
          <span class="score-item" :class="{ 'is-amber': summary.needsYou > 0 }">
            待决定 <strong>{{ summary.needsYou }}</strong>
          </span>
          <span class="score-sep" aria-hidden="true">·</span>
          <span class="score-item" :class="{ 'is-working': summary.workingBots > 0 }">
            工作中 <strong>{{ summary.workingBots }}</strong>
          </span>
          <span class="score-sep" aria-hidden="true">·</span>
          <span class="score-item">
            Worker <strong>{{ summary.activeWorkers }}</strong>
          </span>
          <span class="score-sep" aria-hidden="true">·</span>
          <span class="score-item">
            未合并 PR <strong>{{ openPrs.length || summary.openPrs }}</strong>
          </span>
        </template>
        <span
          v-else
          class="score-item"
          :class="{ 'is-working': relayOnlineCount > 0 }"
          data-testid="regia-relay-online-count"
        >
          中继在线 <strong>{{ relayOnlineCount }}</strong>
        </span>
      </div>

      <div class="regia-head-actions">
        <span class="regia-sync-age wao-tabular" data-testid="regia-sync-age">{{ syncAgeLabel }}</span>
        <button
          type="button"
          class="regia-icon-btn"
          :disabled="loading"
          aria-label="强制刷新拓扑监控"
          title="强制刷新"
          data-testid="regia-refresh-btn"
          @click="fetchSnapshot(true)"
        >
          <i class="ri-refresh-line" :class="{ 'is-spinning': loading }" aria-hidden="true"></i>
        </button>
        <button
          type="button"
          class="regia-icon-btn"
          aria-label="收起拓扑监控台"
          title="收起"
          data-testid="regia-close-btn"
          @click="emit('close')"
        >
          <i class="ri-close-line" aria-hidden="true"></i>
        </button>
      </div>
    </header>

    <p v-if="sourceMode === 'browser-relay'" class="regia-browser-note" data-testid="regia-browser-note">
      <i class="ri-information-line" aria-hidden="true"></i>
      <span>在 Mac/Windows 桌面端打开 WAO 可查看实时 Bot 拓扑指挥台（当前显示远程中继在线状态）</span>
    </p>

    <!-- 加载初态 -->
    <div v-if="!snapshot && loading" class="regia-empty-state" aria-busy="true">
      <span>正在连接 Orca 拓扑状态…</span>
    </div>

    <!-- 离线 / 未运行态 -->
    <div v-else-if="snapshot && !snapshot.running && snapshot.bots.length === 0" class="regia-empty-state" data-testid="regia-offline-state">
      <p class="regia-empty-title">{{ snapshot.error || '本机 Orca 暂未运行' }}</p>
      <p class="regia-empty-sub">启动桌面端 Orca 后，此处将按主机展示 Bot、下挂 Worker 与未合并 PR。</p>
      <button type="button" class="regia-action-btn" @click="fetchSnapshot(true)">重试连接</button>
    </div>

    <!-- 第二层：按主机分组 Bot 卡片区（每个 Bot 下挂具体 Worker 子节点胶囊） -->
    <div v-else-if="snapshot && activeTab === 'topology'" class="regia-topology-body" data-testid="regia-topology-view">
      <div class="regia-hosts-list">
        <section
          v-for="group in hostGroups"
          :key="group.key"
          class="regia-host-group"
          :data-testid="`regia-host-group-${group.key}`"
          :aria-label="`主机 ${group.hostLabel}`"
        >
          <header class="regia-host-head">
            <div class="regia-host-title">
              <i class="ri-macbook-line regia-host-icon" aria-hidden="true"></i>
              <strong>{{ group.hostLabel }}</strong>
              <span class="regia-host-status" :class="{ 'is-online': group.online }">
                {{ group.online ? '在线' : '离线' }}
              </span>
            </div>
            <div class="regia-host-meta wao-tabular">
              <span>{{ group.bots.length }} Bot</span>
              <template v-if="sourceMode === 'desktop'">
                <span aria-hidden="true">·</span>
                <span>{{ group.workerCount }} Worker</span>
                <template v-if="group.needsYouCount > 0">
                  <span aria-hidden="true">·</span>
                  <span class="is-amber-text">待决 {{ group.needsYouCount }}</span>
                </template>
              </template>
            </div>
          </header>

          <div class="regia-bot-grid">
            <article
              v-for="entry in group.bots"
              :key="entry.bot.id"
              class="regia-bot-card"
              :class="[
                `state-${entry.bot.state}`,
                {
                  'is-selected': selectedBotId === entry.bot.id,
                  'is-muted': selectedBotId !== null && selectedBotId !== entry.bot.id,
                },
              ]"
              :data-testid="`regia-bot-card-${entry.bot.id}`"
            >
              <div class="regia-bot-card-top">
                <button
                  type="button"
                  class="regia-bot-main-btn"
                  :data-testid="`regia-bot-open-${entry.bot.id}`"
                  @click="handleOpenBot(entry.bot)"
                  @pointerenter="scheduleHoverBot(entry.bot, group.hostLabel, $event)"
                  @pointerleave="scheduleHoverHide"
                  @focus="scheduleHoverBot(entry.bot, group.hostLabel, $event)"
                  @blur="scheduleHoverHide"
                >
                  <span class="regia-bot-identity">
                    <span class="regia-state-dot" :class="`is-${entry.bot.state}`" aria-hidden="true"></span>
                    <strong class="regia-bot-name">{{ entry.bot.name }}</strong>
                    <span
                      v-if="formatRegiaModelShort(entry.bot.model)"
                      class="regia-model-tag"
                      data-testid="regia-model-tag"
                    >
                      {{ formatRegiaModelShort(entry.bot.model) }}
                    </span>
                  </span>
                  <span class="regia-bot-task">
                    {{ entry.bot.currentTask || regiaBotStateLabel(entry.bot.state) }}
                  </span>
                </button>

                <div class="regia-bot-right-actions">
                  <button
                    v-if="entry.bot.needsYouCount > 0"
                    type="button"
                    class="regia-needs-badge wao-tabular"
                    :data-testid="`regia-bot-needs-${entry.bot.id}`"
                    title="直达该 Bot 待决定卡片"
                    @click="handleOpenBotPending(entry.bot, entry.items)"
                  >
                    待决 {{ entry.bot.needsYouCount }} ↗
                  </button>
                  <button
                    v-else
                    type="button"
                    class="regia-state-pill"
                    :class="`is-${entry.bot.state}`"
                    :aria-pressed="selectedBotId === entry.bot.id"
                    title="聚焦此 Bot"
                    @click="toggleSelectBot(entry.bot.id)"
                  >
                    {{ regiaBotStateLabel(entry.bot.state) }}
                  </button>
                </div>
              </div>

              <!-- 每个 Bot 下直接挂靠具体 Worker 子节点胶囊 -->
              <div
                v-if="entry.workers.length > 0"
                class="regia-worker-rail"
                :data-testid="`regia-workers-of-${entry.bot.id}`"
              >
                <div
                  v-for="worker in entry.workers"
                  :key="worker.id"
                  class="regia-worker-pill-wrap"
                >
                  <button
                    type="button"
                    class="regia-worker-pill"
                    :class="{ 'is-running': worker.state === 'running' }"
                    :data-testid="`regia-worker-${worker.id}`"
                    @click="handleOpenWorker(worker, entry.bot)"
                    @pointerenter="scheduleHoverWorker(worker, entry.bot, group.hostLabel, $event)"
                    @pointerleave="scheduleHoverHide"
                    @focus="scheduleHoverWorker(worker, entry.bot, group.hostLabel, $event)"
                    @blur="scheduleHoverHide"
                  >
                    <span class="regia-worker-dot" :class="`is-${worker.state}`" aria-hidden="true"></span>
                    <span class="regia-worker-label">
                      {{ worker.branch || worker.label }}
                    </span>
                    <span
                      v-if="formatRegiaElapsed(worker.elapsedSec, worker.startedAt, nowMs)"
                      class="regia-worker-elapsed wao-tabular"
                    >
                      {{ formatRegiaElapsed(worker.elapsedSec, worker.startedAt, nowMs) }}
                    </span>
                  </button>
                  <button
                    v-if="worker.prNumber && worker.prUrl"
                    type="button"
                    class="regia-inline-pr-chip wao-tabular"
                    :data-testid="`regia-worker-pr-${worker.prNumber}`"
                    :title="`在浏览器打开 PR #${worker.prNumber}`"
                    @click="handleOpenPr(worker.prUrl)"
                  >
                    PR #{{ worker.prNumber }} ↗
                  </button>
                </div>
              </div>
            </article>
          </div>
        </section>
      </div>

      <!-- 第四层：底部「未合并 Pull Request」汇总条 -->
      <footer
        v-if="sourceMode === 'desktop' && openPrs.length > 0"
        class="regia-pr-bar"
        aria-label="未合并 Pull Request"
        data-testid="regia-pr-bar"
      >
        <div class="regia-pr-bar-head">
          <i class="ri-git-pull-request-line" aria-hidden="true"></i>
          <span>未合并 Pull Request</span>
          <strong class="wao-tabular">{{ openPrs.length }}</strong>
        </div>
        <div class="regia-pr-chips">
          <button
            v-for="pr in openPrs"
            :key="`${pr.repo || ''}-${pr.number}-${pr.url}`"
            type="button"
            class="regia-pr-chip"
            :data-testid="`regia-pr-chip-${pr.number}`"
            :title="`打开 GitHub PR #${pr.number}：${pr.title}`"
            @click="handleOpenPr(pr.url)"
          >
            <span class="regia-pr-num wao-tabular">#{{ pr.number }}</span>
            <span class="regia-pr-title">{{ pr.title }}</span>
            <span class="regia-pr-state">{{ pr.state }}</span>
            <span v-if="prOwnerLabel(pr)" class="regia-pr-owner">{{ prOwnerLabel(pr) }}</span>
            <i class="ri-external-link-line" aria-hidden="true"></i>
          </button>
        </div>
      </footer>
    </div>

    <!-- 任务队列 Tab（仅桌面端显示） -->
    <div v-else-if="snapshot && sourceMode === 'desktop'" class="regia-queue-panel" data-testid="regia-queue-view">
      <div class="regia-queue-filters" role="group" aria-label="任务队列状态筛选">
        <button
          type="button"
          class="regia-filter-pill"
          :class="{ active: queueFilter === 'all' }"
          data-testid="regia-filter-all"
          @click="queueFilter = 'all'"
        >
          全部 <span class="wao-tabular">{{ queueFilterCounts.all }}</span>
        </button>
        <button
          type="button"
          class="regia-filter-pill"
          :class="{ active: queueFilter === 'needs_you' }"
          data-testid="regia-filter-needs_you"
          @click="queueFilter = 'needs_you'"
        >
          待我决定 <span class="wao-tabular">{{ queueFilterCounts.needs_you }}</span>
        </button>
        <button
          type="button"
          class="regia-filter-pill"
          :class="{ active: queueFilter === 'in_progress' }"
          data-testid="regia-filter-in_progress"
          @click="queueFilter = 'in_progress'"
        >
          进行中 <span class="wao-tabular">{{ queueFilterCounts.in_progress }}</span>
        </button>
        <button
          type="button"
          class="regia-filter-pill"
          :class="{ active: queueFilter === 'waiting' }"
          data-testid="regia-filter-waiting"
          @click="queueFilter = 'waiting'"
        >
          等待中 <span class="wao-tabular">{{ queueFilterCounts.waiting }}</span>
        </button>
      </div>

      <div v-if="filteredItems.length > 0" class="regia-queue-scroll">
        <button
          v-for="item in filteredItems"
          :key="item.uid"
          type="button"
          class="regia-queue-row"
          :data-testid="`regia-queue-item-${item.uid}`"
          @click="handleOpenItem(item)"
        >
          <span
            class="regia-tag regia-queue-status"
            :class="{
              'is-needs': item.status === 'needs_you',
              'is-working': item.status === 'in_progress',
              'is-waiting': item.status === 'waiting' || item.status === 'planned',
            }"
          >
            {{ regiaItemStatusLabel(item.status) }}
          </span>
          <span class="regia-queue-info">
            <strong class="regia-queue-title">{{ item.title }}</strong>
            <span class="regia-queue-meta wao-tabular">
              {{ item.botName }} · {{ formatRegiaHostShort(item.hostName, item.environment) }} · #{{ item.number }}
              <template v-if="item.updatedAt"> · {{ formatRegiaRelativeTime(item.updatedAt, nowMs) }}</template>
            </span>
          </span>
          <i class="ri-arrow-right-up-line regia-queue-arrow" aria-hidden="true"></i>
        </button>
      </div>

      <p v-else class="regia-queue-empty">当前筛选条件下暂无任务</p>
    </div>

    <!-- 第三层：80ms 轻量纯 CSS/JS Hover 详情浮卡（无重阴影、无 backdrop-filter） -->
    <aside
      v-if="hovered"
      class="regia-hover-card"
      role="tooltip"
      data-testid="regia-hover-card"
      :style="{ left: `${hovered.x}px`, top: `${hovered.y}px` }"
      @pointerenter="keepHoverOpen"
      @pointerleave="scheduleHoverHide"
    >
      <header class="hover-head">
        <div class="hover-title-wrap">
          <span
            class="regia-state-dot"
            :class="
              hovered.kind === 'worker'
                ? hovered.worker?.state === 'running'
                  ? 'is-working'
                  : 'is-idle'
                : `is-${hovered.bot.state}`
            "
            aria-hidden="true"
          ></span>
          <strong class="hover-title">
            {{ hovered.kind === 'worker' ? hovered.worker?.label : hovered.bot.name }}
          </strong>
        </div>
        <span class="hover-host">{{ hovered.hostLabel }}</span>
      </header>

      <dl class="hover-meta-grid">
        <template v-if="hovered.kind === 'worker' && hovered.worker">
          <div class="hover-row">
            <dt>所属 Bot</dt>
            <dd>{{ hovered.bot.name }}</dd>
          </div>
          <div class="hover-row">
            <dt>当前阶段</dt>
            <dd>{{ hovered.worker.state === 'running' ? '运行中' : '待命' }}</dd>
          </div>
          <div v-if="formatRegiaElapsed(hovered.worker.elapsedSec, hovered.worker.startedAt, nowMs)" class="hover-row">
            <dt>已运行时长</dt>
            <dd class="wao-tabular">
              {{ formatRegiaElapsed(hovered.worker.elapsedSec, hovered.worker.startedAt, nowMs) }}
            </dd>
          </div>
          <div v-if="hovered.worker.branch" class="hover-row">
            <dt>分支</dt>
            <dd class="hover-mono">{{ hovered.worker.branch }}</dd>
          </div>
          <div v-if="hovered.worker.worktree" class="hover-row">
            <dt>Worktree</dt>
            <dd class="hover-mono">{{ hovered.worker.worktree }}</dd>
          </div>
          <div v-if="hovered.worker.recentSummary" class="hover-row">
            <dt>任务目标</dt>
            <dd>{{ hovered.worker.recentSummary }}</dd>
          </div>
          <div v-if="hoverCardPr(hovered)" class="hover-row">
            <dt>关联 PR</dt>
            <dd class="wao-tabular">
              #{{ hoverCardPr(hovered)!.number }} · {{ hoverCardPr(hovered)!.state }}
            </dd>
          </div>
        </template>

        <template v-else>
          <div class="hover-row">
            <dt>当前阶段</dt>
            <dd>{{ regiaBotStateLabel(hovered.bot.state) }}</dd>
          </div>
          <div v-if="hovered.bot.model" class="hover-row">
            <dt>模型</dt>
            <dd class="hover-mono">{{ hovered.bot.model }}</dd>
          </div>
          <div v-if="hovered.bot.currentTask" class="hover-row">
            <dt>任务目标</dt>
            <dd>{{ hovered.bot.currentTask }}</dd>
          </div>
          <div class="hover-row">
            <dt>活跃 Worker</dt>
            <dd class="wao-tabular">{{ hovered.bot.workerCount }}</dd>
          </div>
          <div v-if="hoverCardPr(hovered)" class="hover-row">
            <dt>关联 PR</dt>
            <dd class="wao-tabular">
              #{{ hoverCardPr(hovered)!.number }} · {{ hoverCardPr(hovered)!.state }}
            </dd>
          </div>
          <div v-if="hovered.bot.updatedAt" class="hover-row">
            <dt>最近更新</dt>
            <dd class="wao-tabular">{{ formatRegiaRelativeTime(hovered.bot.updatedAt, nowMs) }}</dd>
          </div>
        </template>
      </dl>

      <p class="hover-foot">
        {{ hovered.kind === 'worker' ? '点击穿透直达 Worker 会话 / 终端 ↗' : '点击穿透直达 Orca Bot 主对话 ↗' }}
      </p>
    </aside>
  </section>
</template>

<style scoped>
.regia-deck {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px var(--wao-space-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-modal);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
}

.regia-hub-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px var(--wao-space-2);
  padding-bottom: 10px;
  border-bottom: 1px solid var(--wao-divider);
}

.regia-hub-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  min-width: 0;
}

.regia-root-node {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 4px 10px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.regia-root-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--wao-bell-muted-dot);
  flex: none;
}

.regia-root-dot.is-online {
  background: var(--wao-success);
}

.regia-root-label {
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  white-space: nowrap;
}

.regia-root-role {
  font-size: var(--wao-font-caption);
  color: var(--wao-primary-text);
  white-space: nowrap;
}

.regia-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-hub-tab-track);
}

.regia-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 26px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}

.regia-tab.active {
  background: var(--wao-hub-tab-active-bg);
  border-color: var(--wao-hub-tab-active-border);
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}

.regia-tab-badge {
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-orca-amber-badge-bg);
  color: var(--wao-orca-amber-badge-fg);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.regia-scoreboard {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.score-item strong {
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}

.score-item.is-amber,
.score-item.is-amber strong {
  color: var(--wao-orca-amber-fg);
}

.score-item.is-working,
.score-item.is-working strong {
  color: var(--wao-orca-working-fg);
}

.score-sep {
  color: var(--wao-text-weak);
}

.regia-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.regia-sync-age {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  margin-right: 4px;
  white-space: nowrap;
}

.regia-icon-btn {
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
}

.regia-icon-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.regia-icon-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.is-spinning {
  animation: regiaSpin 0.85s linear infinite;
}

@keyframes regiaSpin {
  to {
    transform: rotate(360deg);
  }
}

.regia-browser-note {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 10px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.regia-empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 24px var(--wao-space-2);
  text-align: center;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}

.regia-empty-title {
  margin: 0;
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
}

.regia-empty-sub {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.regia-action-btn {
  margin-top: 4px;
  min-height: 30px;
  padding: 0 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.regia-action-btn:hover {
  background: var(--wao-bg-hover);
}

.regia-topology-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.regia-hosts-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.regia-host-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 0;
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
  min-width: 0;
}

.regia-host-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
}

.regia-host-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-help);
  color: var(--wao-text);
}

.regia-host-icon {
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
}

.regia-host-status {
  padding: 1px 7px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-hover);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.regia-host-status.is-online {
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
}

.regia-host-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.is-amber-text {
  color: var(--wao-orca-amber-fg);
  font-weight: var(--wao-weight-heading);
}

.regia-bot-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: 10px;
  min-width: 0;
}

/* 单个 Bot 卡片：单层表面，0 嵌套框中框；非活跃态保持 ≥ 4.5:1 可读对比度 */
.regia-bot-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  min-width: 0;
  transition: border-color 0.14s ease, background-color 0.14s ease;
}

.regia-bot-card.state-needs_you {
  border-color: var(--wao-orca-amber-border);
  background: var(--wao-orca-amber-bg);
}

.regia-bot-card.state-working {
  border-color: var(--wao-orca-working-border);
}

.regia-bot-card.is-selected {
  border-color: var(--wao-primary);
}

/* 非活跃节点绝不使用低 opacity 导致浅色文本低于 4.5:1，仅轻微降低边框强调 */
.regia-bot-card.is-muted {
  border-color: var(--wao-divider);
}

.regia-bot-card-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.regia-bot-main-btn {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.regia-bot-identity {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.regia-state-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: var(--wao-bell-muted-dot);
}

.regia-state-dot.is-needs_you {
  background: var(--wao-orca-amber-badge-bg);
}

.regia-state-dot.is-working {
  background: var(--wao-orca-working-dot);
}

.regia-state-dot.is-paused {
  background: var(--wao-warning);
}

.regia-bot-name {
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.regia-model-tag {
  padding: 1px 6px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}

.regia-bot-task {
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.45;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.regia-bot-right-actions {
  flex: none;
  display: inline-flex;
  align-items: center;
}

.regia-needs-badge {
  min-height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-orca-amber-badge-bg);
  color: var(--wao-orca-amber-badge-fg);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
  cursor: pointer;
}

.regia-needs-badge:hover {
  background: var(--wao-orca-amber-badge-hover);
}

.regia-state-pill {
  min-height: 22px;
  padding: 0 7px;
  border: 0;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
  cursor: pointer;
}

.regia-state-pill.is-working {
  background: var(--wao-orca-working-bg);
  color: var(--wao-orca-working-fg);
  font-weight: var(--wao-weight-heading);
}

/* 下挂具体 Worker 子节点胶囊（细树线连接，0 外层嵌套边框） */
.regia-worker-rail {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-left: 10px;
  border-left: 2px solid var(--wao-line-strong);
  min-width: 0;
}

.regia-worker-pill-wrap {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.regia-worker-pill {
  flex: 1;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 26px;
  padding: 3px 8px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.regia-worker-pill:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.regia-worker-pill.is-running {
  background: var(--wao-orca-working-bg);
  color: var(--wao-orca-working-fg);
}

.regia-worker-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  background: var(--wao-bell-muted-dot);
}

.regia-worker-dot.is-running {
  background: var(--wao-orca-working-dot);
}

.regia-worker-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--wao-font-mono);
}

.regia-worker-elapsed {
  flex: none;
  color: var(--wao-text-3);
  white-space: nowrap;
}

.regia-inline-pr-chip {
  flex: none;
  min-height: 24px;
  padding: 0 7px;
  border: 0;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
  cursor: pointer;
}

.regia-inline-pr-chip:hover {
  background: var(--wao-primary-soft-2);
}

/* 第四层：底部未合并 Pull Request 汇总条 */
.regia-pr-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 9px 12px;
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
  min-width: 0;
}

.regia-pr-bar-head {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-2);
  white-space: nowrap;
  flex: none;
}

.regia-pr-chips {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
  flex: 1;
}

.regia-pr-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  min-height: 26px;
  padding: 2px 9px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
  min-width: 0;
}

.regia-pr-chip:hover {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.regia-pr-num {
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
  flex: none;
}

.regia-pr-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 200px;
}

.regia-pr-state {
  padding: 0 5px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
  font-size: var(--wao-font-caption);
  flex: none;
}

.regia-pr-owner {
  color: var(--wao-text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 120px;
}

/* 任务队列面板 */
.regia-queue-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.regia-queue-filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.regia-filter-pill {
  min-height: 26px;
  padding: 0 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.regia-filter-pill.active {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.regia-queue-scroll {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 360px;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--wao-hub-scroll-thumb) transparent;
}

.regia-queue-scroll::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}

.regia-queue-scroll::-webkit-scrollbar-track {
  background: transparent;
}

.regia-queue-scroll::-webkit-scrollbar-thumb {
  background: var(--wao-hub-scroll-thumb);
  border-radius: var(--wao-radius-pill);
}

.regia-queue-scroll::-webkit-scrollbar-button {
  display: none;
  width: 0;
  height: 0;
}

.regia-queue-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  text-align: left;
  cursor: pointer;
  min-width: 0;
}

.regia-queue-row:hover {
  background: var(--wao-bg-hover);
}

.regia-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: var(--wao-radius-pill);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
  flex: none;
}

.regia-queue-status {
  min-width: 52px;
  justify-content: center;
  text-align: center;
}

.regia-tag.is-needs {
  background: var(--wao-orca-amber-bg);
  color: var(--wao-orca-amber-fg);
}

.regia-tag.is-working {
  background: var(--wao-orca-working-bg);
  color: var(--wao-orca-working-fg);
}

.regia-tag.is-waiting {
  background: var(--wao-bg-hover);
  color: var(--wao-text-3);
}

.regia-queue-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.regia-queue-title {
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.regia-queue-meta {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.regia-queue-arrow {
  flex: none;
  color: var(--wao-text-3);
}

.regia-queue-empty {
  margin: 0;
  padding: 16px;
  text-align: center;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

/* 第三层：80ms 轻悬浮详情卡（实色不透明表面、无 backdrop-filter、无重阴影） */
.regia-hover-card {
  position: fixed;
  z-index: var(--wao-z-popover);
  width: min(312px, calc(100vw - 24px));
  padding: 11px 13px;
  border: 1px solid var(--wao-line-strong);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-pop);
  color: var(--wao-text);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.hover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--wao-divider);
}

.hover-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.hover-title {
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hover-host {
  flex: none;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  white-space: nowrap;
}

.hover-meta-grid {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.hover-row {
  display: grid;
  grid-template-columns: 68px minmax(0, 1fr);
  gap: 8px;
  font-size: var(--wao-font-caption);
  line-height: 1.45;
}

.hover-row dt {
  color: var(--wao-text-3);
  white-space: nowrap;
}

.hover-row dd {
  margin: 0;
  color: var(--wao-text);
  overflow-wrap: anywhere;
}

.hover-mono {
  font-family: var(--wao-font-mono);
}

.hover-foot {
  margin: 0;
  padding-top: 6px;
  border-top: 1px solid var(--wao-divider);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
}

.regia-bot-main-btn:focus-visible,
.regia-worker-pill:focus-visible,
.regia-inline-pr-chip:focus-visible,
.regia-pr-chip:focus-visible,
.regia-needs-badge:focus-visible,
.regia-icon-btn:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

/* 1024×820 中屏适配：紧凑 2 列、零粗滚动条、自然高度不压迫首页页脚 */
@media (max-width: 1199px) {
  .regia-deck {
    gap: 10px;
    padding: 12px var(--wao-space-2);
  }
  .regia-bot-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--wao-space-1);
  }
  .regia-bot-card {
    padding: 9px 11px;
  }
}

@media (max-width: 760px) {
  .regia-bot-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .regia-pr-title {
    max-width: 140px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .is-spinning {
    animation: none;
  }
  .regia-bot-card,
  .regia-worker-pill {
    transition: none;
  }
}
</style>
