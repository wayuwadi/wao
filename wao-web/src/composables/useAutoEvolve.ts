import { computed, getCurrentScope, onScopeDispose, ref } from 'vue'
import {
  fetchAutoEvolveCurrent,
  startAutoEvolveRun,
  stopAutoEvolveRun,
  type AutoEvolveCurrentResponse,
  type AutoEvolveQuotaHint,
  type AutoEvolveRun,
  type AutoEvolveScope,
  type StartAutoEvolvePayload,
} from '@/api/autoEvolve'
import { connectConversationEvents } from '@/api/conversationEvents'

export const AUTO_EVOLVE_GUARDRAILS = [
  '仅限个人 WAO',
  '必过单测与视觉门禁',
  '截止前 20–30 分钟自动收口',
  '随时一键急停与自动战报',
] as const

export const AUTO_EVOLVE_SCOPE_OPTIONS: Array<{ value: AutoEvolveScope; label: string; hint: string }> = [
  { value: 'all', label: 'WAO 全端（PC + iOS）', hint: '全仓库个人域协同演进' },
  { value: 'pc', label: '仅 PC', hint: 'wao-server / wao-web / Mac 客户端' },
  { value: 'ios', label: '仅 iOS', hint: 'wao-ios 浅色锁定与 5 Tab 护栏内' },
  { value: 'polish', label: '仅体验抛光与 Bug 清零', hint: '聚焦达芬奇留档 P1/P2 与测试债' },
]

export function formatAutoEvolveStopReason(reason: string | null | undefined): string {
  switch (reason) {
    case 'MANUAL_STOP':
      return '手动一键急停'
    case 'DEADLINE_REACHED':
      return '到达截止时刻自动收口'
    case 'MAX_ROUNDS_REACHED':
      return '达到最大演进轮次'
    case 'QUOTA_FLOOR_REACHED':
      return '触及剩余额度保护底线'
    case 'ORCA_OFFLINE':
      return '本机 Orca 桌面端离线'
    default:
      return reason || ''
  }
}

export function formatAutoEvolveScope(scope: AutoEvolveScope | string): string {
  return AUTO_EVOLVE_SCOPE_OPTIONS.find((item) => item.value === scope)?.label ?? 'WAO 全端（PC + iOS）'
}

export function formatAutoEvolveEventStage(stage: string | null | undefined): string {
  const clean = (stage ?? '').trim()
  if (!clean) return '进度更新'
  const roundMatch = clean.match(/^ROUND_(\d+)$/i)
  if (roundMatch) return `第 ${roundMatch[1]} 轮`
  switch (clean.toUpperCase()) {
    case 'STARTED':
      return '已启动'
    case 'HEARTBEAT':
      return '心跳上报'
    case 'STOPPING':
      return '正在停止'
    case 'STOPPED':
      return '已停止'
    case 'COMPLETED':
      return '已完成'
    case 'FAILED':
      return '异常中止'
    case 'MANUAL_STOP':
      return '一键急停'
    case 'DEADLINE_REACHED':
      return '到时收口'
    case 'MAX_ROUNDS_REACHED':
      return '满轮收口'
    case 'QUOTA_FLOOR_REACHED':
      return '额度刹车'
    case 'ORCA_OFFLINE':
      return '桌面离线'
    case 'BRAKE_STATUS':
      return '状态刹车'
    default:
      return clean
  }
}

export function parseAutoEvolveTime(raw: string | null | undefined): number {
  if (!raw) return Number.NaN
  const normalized = /(?:Z|[+-]\d{2}:\d{2})$/.test(raw) ? raw : `${raw}+08:00`
  return Date.parse(normalized)
}

export function formatRemainingShort(stopAt: string | null | undefined, nowMs: number): string {
  const end = parseAutoEvolveTime(stopAt)
  if (!Number.isFinite(end)) return '--'
  const diffMin = Math.max(0, Math.ceil((end - nowMs) / 60_000))
  if (diffMin >= 60) {
    const h = Math.floor(diffMin / 60)
    const m = diffMin % 60
    return m > 0 ? `${h}h${m}m` : `${h}h`
  }
  return `${diffMin}m`
}

const modalOpen = ref(false)
const activeRun = ref<AutoEvolveRun | null>(null)
const recentRuns = ref<AutoEvolveRun[]>([])
const quotaHint = ref<AutoEvolveQuotaHint>({
  agyWeeklyRemainPct: null,
  agyFiveHourRemainPct: null,
  codexRemainPct: null,
})
const orcaOnline = ref(false)
const loading = ref(false)
const loaded = ref(false)
const submitting = ref(false)
const stopping = ref(false)
const error = ref('')
const notice = ref('')
const nowMs = ref(Date.now())

let activeConsumers = 0
let tickTimer: ReturnType<typeof setInterval> | null = null
let sseCleanup: (() => void) | null = null
let inflightRefresh: Promise<AutoEvolveCurrentResponse | null> | null = null

function teardownRuntime() {
  if (tickTimer) {
    clearInterval(tickTimer)
    tickTimer = null
  }
  if (sseCleanup) {
    sseCleanup()
    sseCleanup = null
  }
}

function ensureClockRunning() {
  if (tickTimer || typeof window === 'undefined') return
  tickTimer = setInterval(() => {
    nowMs.value = Date.now()
  }, 15_000)
}

function ensureSseSubscribed() {
  if (sseCleanup || typeof window === 'undefined') return
  sseCleanup = connectConversationEvents(
    () => undefined,
    () => {
      if (loaded.value || modalOpen.value) {
        void refresh(true)
      }
    },
    {
      onAutoEvolveUpdated: () => {
        void refresh(true)
      },
    },
  )
}

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object') {
    const responseMsg = (err as { response?: { data?: { message?: string } } }).response?.data?.message
    if (typeof responseMsg === 'string' && responseMsg.trim()) return responseMsg.trim()
    const msg = (err as { message?: string }).message
    if (typeof msg === 'string' && msg.trim()) return msg.trim()
  }
  return fallback
}

async function refresh(silent = false): Promise<AutoEvolveCurrentResponse | null> {
  if (inflightRefresh) return inflightRefresh
  if (!silent) loading.value = true
  error.value = ''
  const task = fetchAutoEvolveCurrent()
    .then((res) => {
      activeRun.value = res.active ?? null
      recentRuns.value = Array.isArray(res.recent) ? res.recent : []
      quotaHint.value = res.quotaHint ?? {
        agyWeeklyRemainPct: null,
        agyFiveHourRemainPct: null,
        codexRemainPct: null,
      }
      orcaOnline.value = Boolean(res.orcaOnline)
      if (res.active?.notice) {
        notice.value = res.active.notice
      } else if (!res.active) {
        notice.value = ''
      }
      loaded.value = true
      nowMs.value = Date.now()
      return res
    })
    .catch((err) => {
      error.value = extractErrorMessage(err, '读取自进化状态失败，请稍后重试')
      return null
    })
    .finally(() => {
      loading.value = false
      inflightRefresh = null
    })
  inflightRefresh = task
  return task
}

async function start(payload: StartAutoEvolvePayload): Promise<AutoEvolveRun | null> {
  if (submitting.value) return null
  submitting.value = true
  error.value = ''
  notice.value = ''
  try {
    const run = await startAutoEvolveRun(payload)
    activeRun.value = run
    orcaOnline.value = Boolean(run.orcaOnline)
    notice.value = run.notice ?? ''
    loaded.value = true
    nowMs.value = Date.now()
    return run
  } catch (err) {
    error.value = extractErrorMessage(err, '启动自进化失败，请稍后重试')
    return null
  } finally {
    submitting.value = false
  }
}

async function stop(): Promise<AutoEvolveRun | null> {
  const current = activeRun.value
  if (!current || stopping.value) return null
  stopping.value = true
  error.value = ''
  try {
    const updated = await stopAutoEvolveRun(current.id)
    if (updated.status === 'RUNNING' || updated.status === 'STOPPING') {
      activeRun.value = updated
    } else {
      activeRun.value = null
      recentRuns.value = [updated, ...recentRuns.value.filter((item) => item.id !== updated.id)].slice(0, 10)
    }
    notice.value = updated.notice ?? ''
    nowMs.value = Date.now()
    return updated
  } catch (err) {
    error.value = extractErrorMessage(err, '触发一键急停失败，请立即重试')
    return null
  } finally {
    stopping.value = false
  }
}

function openModal() {
  ensureClockRunning()
  ensureSseSubscribed()
  modalOpen.value = true
  void refresh(loaded.value)
}

function closeModal() {
  modalOpen.value = false
}

function resetAutoEvolveStateForTest() {
  modalOpen.value = false
  activeRun.value = null
  recentRuns.value = []
  quotaHint.value = { agyWeeklyRemainPct: null, agyFiveHourRemainPct: null, codexRemainPct: null }
  orcaOnline.value = false
  loading.value = false
  loaded.value = false
  submitting.value = false
  stopping.value = false
  error.value = ''
  notice.value = ''
  nowMs.value = Date.now()
  activeConsumers = 0
  teardownRuntime()
  inflightRefresh = null
}

const isActive = computed(
  () => activeRun.value !== null && (activeRun.value.status === 'RUNNING' || activeRun.value.status === 'STOPPING'),
)
const isStopping = computed(() => activeRun.value?.status === 'STOPPING')
const deliveredPrCount = computed(() => activeRun.value?.deliveredPrs?.length ?? 0)
const remainingLabel = computed(() =>
  activeRun.value ? formatRemainingShort(activeRun.value.stopAt, nowMs.value) : '',
)
const compactCapsuleLabel = computed(() => {
  if (!isActive.value || !activeRun.value) return '自进化'
  if (isStopping.value) return '自进化 · 收口中'
  const prCount = deliveredPrCount.value
  return `自进化 · 剩 ${remainingLabel.value} · ${prCount} PR`
})

export function useAutoEvolve() {
  ensureClockRunning()
  ensureSseSubscribed()
  if (getCurrentScope()) {
    activeConsumers += 1
    onScopeDispose(() => {
      activeConsumers = Math.max(0, activeConsumers - 1)
      if (activeConsumers === 0) {
        teardownRuntime()
      }
    })
  }
  return {
    modalOpen,
    activeRun,
    recentRuns,
    quotaHint,
    orcaOnline,
    loading,
    loaded,
    submitting,
    stopping,
    error,
    notice,
    nowMs,
    isActive,
    isStopping,
    deliveredPrCount,
    remainingLabel,
    compactCapsuleLabel,
    openModal,
    closeModal,
    refresh,
    start,
    stop,
  }
}

export { resetAutoEvolveStateForTest }
