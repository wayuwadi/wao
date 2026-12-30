<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { fetchCodexMemberships } from '@/api/codexMemberships'
import { fetchAgyQuotas, type AgyQuotaAccount } from '@/api/agyQuota'
import type { CodexQuotaAccount } from '@/api/ai'
import {
  formatWeReadDelta,
  formatWeReadDurationLong,
  formatWeReadHoursShort,
  normalizeWeReadCoverUrl,
  openWeReadBook,
  resolveWeReadReaderUrl,
  type WeReadBook,
} from '@/api/weread'
import CodexBenefitsPanel from '@/components/ai/CodexBenefitsPanel.vue'
import HomeTianrenGlance from './HomeTianrenGlance.vue'
import { createVisibilityPoller } from '@/composables/visibilityPolling'
import { desktopHost, type OrcaNeedsYouSnapshot } from '@/utils/desktopHost'
import { plainPreview } from '@/utils/plainPreview'
import { clearHomeSummaries, readHomeSummary, saveHomeSummary } from '@/utils/homeReadSummary'
import { readAccessDenied } from '@/utils/readRecovery'
import { useSessionStore } from '@/stores/session'
import { useWeReadStore } from '@/stores/weread'

const router = useRouter()
const session = useSessionStore()
const weread = useWeReadStore()
const owner = computed(() => session.readOwner)
const codexReady = ref(false)
const agyReady = ref(false)
const cachedCodex = ref<Record<string, string>>({})
const cachedAgy = ref<Record<string, string>>({})
const region = ref<HTMLElement>()
const overviewStrip = ref<HTMLElement>()
const stripFadeLeft = ref(false)
const stripFadeRight = ref(false)
const codexPanel = ref<HTMLElement>()
const agyPanel = ref<HTMLElement>()
const orcaPanel = ref<HTMLElement>()
const wereadPanel = ref<HTMLElement>()
const closeButton = ref<HTMLButtonElement>()
const agyCloseButton = ref<HTMLButtonElement>()
const orcaCloseButton = ref<HTMLButtonElement>()
const wereadCloseButton = ref<HTMLButtonElement>()
const open = ref(false)
const agyOpen = ref(false)
const orcaOpen = ref(false)
const wereadOpen = ref(false)
const orcaSnapshot = ref<OrcaNeedsYouSnapshot | null>(null)
const orcaLoading = ref(false)
const orcaError = ref('')
const tianren = ref<InstanceType<typeof HomeTianrenGlance>>()
const accounts = ref<CodexQuotaAccount[]>([])
const loading = ref(false)
const error = ref('')
const attention = ref('')
const agyAccounts = ref<AgyQuotaAccount[]>([])
const agyLoading = ref(false)
const agyError = ref('')
const now = ref(Date.now())
let version = 0
let agyVersion = 0
let opener: HTMLElement | null = null
let agyOpener: HTMLElement | null = null
let orcaOpener: HTMLElement | null = null
let wereadOpener: HTMLElement | null = null

const wereadCooldownSec = computed(() =>
  Math.max(0, Math.ceil((weread.cooldownUntil - now.value) / 1000)),
)
const wereadPillDuration = computed(() => {
  if (!weread.overview) return weread.overviewLoading ? '…' : '0m'
  return formatWeReadHoursShort(weread.overview.weeklyDurationSec)
})
const wereadMaxBarSec = computed(() => {
  const bars = weread.overview?.dailyBars ?? []
  return Math.max(60, ...bars.map(b => b.durationSec || 0))
})
function wereadBarHeightPercent(durationSec: number) {
  if (!durationSec || durationSec <= 0) return 8
  return Math.max(14, Math.min(100, Math.round((durationSec / wereadMaxBarSec.value) * 100)))
}
const todayDateStr = computed(() => {
  const d = new Date(now.value)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
})
async function loadWeRead(refresh = false) {
  if (!owner.value) return
  await weread.loadBinding()
  if (weread.bound) {
    await weread.loadOverview(refresh)
  }
}
const failedWeReadCovers = ref<Record<string, boolean>>({})
watch(() => weread.overview, () => {
  failedWeReadCovers.value = {}
})
function wereadCoverUrl(book: WeReadBook): string {
  if (failedWeReadCovers.value[book.bookId]) return ''
  return normalizeWeReadCoverUrl(book.cover)
}
function markWeReadCoverFailed(bookId: string) {
  if (!bookId || failedWeReadCovers.value[bookId]) return
  failedWeReadCovers.value = { ...failedWeReadCovers.value, [bookId]: true }
}
function handleOpenWeReadBook(book: WeReadBook) {
  void openWeReadBook(book)
}
function goWeReadStudy() {
  closeWeRead(false)
  void router?.push('/reading')
}
function goWeReadSettings() {
  closeWeRead(false)
  void router?.push({ path: '/settings', query: { tab: 'management', field: 'weread' } })
}

const hasOrcaMonitor = computed(() =>
  typeof window !== 'undefined' && typeof window.waoOrcaBridge?.getNeedsYouSnapshot === 'function',
)
const orcaPillStatus = computed(() => {
  const snap = orcaSnapshot.value
  if (!snap) return { label: '—', alert: false, muted: true }
  if (!snap.installed) return { label: '未安装', alert: false, muted: true }
  if (!snap.running) return { label: '未运行', alert: false, muted: true }
  if (snap.needsYouCount > 0) return { label: `待决 ${snap.needsYouCount}`, alert: true, muted: false }
  if (snap.workingCount > 0) return { label: `工作中 ${snap.workingCount}`, alert: false, muted: false }
  return { label: '空闲', alert: false, muted: false }
})
const orcaTooltip = computed(() => {
  const snap = orcaSnapshot.value
  if (!snap) return 'Orca 待我决定（正在读取本机状态）'
  if (!snap.installed) return '未检测到本机 Orca'
  if (!snap.running) return 'Orca 当前未运行'
  if (snap.needsYouCount > 0) return `Orca 有 ${snap.needsYouCount} 条待决定问题（⌘ ⇧ ? 直达）`
  if (snap.workingCount > 0) return `Orca 有 ${snap.workingCount} 个 Bot 工作中`
  return 'Orca 空闲 · 暂无待决定问题'
})

function isRecentSync(lastSyncedAt: string, isFresh: boolean, hasError: boolean) {
  const synced = Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(lastSyncedAt) ? lastSyncedAt : `${lastSyncedAt}+08:00`)
  return !hasError && isFresh && Number.isFinite(synced) && now.value - synced < 15 * 60_000
}
function fresh(account: CodexQuotaAccount) {
  return isRecentSync(account.lastSyncedAt, account.fresh, Boolean(error.value))
}
function freshAgy(account: AgyQuotaAccount) {
  return isRecentSync(account.lastSyncedAt, account.fresh, Boolean(agyError.value))
}
/** 品牌统一大写为 AGY，兼容服务端历史 `Agy` 标签。 */
function brandLabel(label: string) {
  return label.replace(/\bAgy\b/g, 'AGY')
}
function agyGroupLabel(name: string) {
  const lower = name.trim().toLowerCase()
  if (lower === 'gemini models') return 'Gemini'
  if (lower.includes('claude') && lower.includes('gpt')) return 'Claude / GPT'
  return name.trim() || 'AGY'
}
function agyWindowLabel(window: string | null, name: string | null) {
  if (window === 'weekly') return '周额度'
  if (window === '5h') return '5 小时'
  return name?.trim() || window?.trim() || '额度'
}

function formatResetShort(seconds: number | null) {
  if (seconds === null) return ''
  return `${new Date(seconds * 1000).toLocaleString('zh-CN',
    { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })} 重置`
}
function formatSyncedAt(raw: string) {
  const parsed = Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(raw) ? raw : `${raw}+08:00`)
  if (!Number.isFinite(parsed)) return raw
  return new Date(parsed).toLocaleString('zh-CN', { hour12: false })
}
function agyPercent(value: number) {
  return Math.max(0, Math.min(100, Math.round(value)))
}
function isGeminiGroup(group: AgyQuotaAccount['groups'][number]) {
  return group.name.toLowerCase().includes('gemini')
    || group.buckets.some(bucket => bucket.id?.toLowerCase().startsWith('gemini-'))
}
function isClaudeGptGroup(group: AgyQuotaAccount['groups'][number]) {
  const lower = group.name.toLowerCase()
  return (lower.includes('claude') && lower.includes('gpt'))
    || lower.includes('claude')
    || lower.includes('gpt')
    || group.buckets.some(bucket => bucket.id?.toLowerCase().startsWith('3p-'))
}
function isAgyBucketCurrent(account: AgyQuotaAccount, resetsAt: number | null) {
  return freshAgy(account) && (resetsAt === null || resetsAt * 1000 > now.value)
}

// 使用通用 Codex 周窗口；模型专属窗口不能冒充通用额度。
const weekly = computed(() => accounts.value.flatMap(account => {
  const window = account.limits.find(limit => limit.id === 'codex')?.windows.find(item => item.windowDurationMinutes === 10_080)
  if (!window || !Number.isFinite(window.usedPercent)) return []
  return [{ account, window, remaining: Math.max(0, Math.min(100, Math.round(100 - window.usedPercent))),
    current: fresh(account) && (window.resetsAt === null || window.resetsAt * 1000 > now.value) }]
}))
const quotaValue = computed(() => weekly.value.length > 1 ? `${weekly.value.length} 个账号`
  : weekly.value[0] ? `${weekly.value[0].remaining}%` : '暂无快照')
const quotaHint = computed(() => {
  if (weekly.value.some(item => !item.current)) return '历史快照'
  if (weekly.value.length > 1) return '分别查看'
  if (weekly.value[0]?.window.resetsAt) return formatResetShort(weekly.value[0].window.resetsAt)
  return weekly.value.length ? '最近同步' : '点击查看'
})
const quotaDetails = computed(() => accounts.value.map(account => ({ account, current: fresh(account),
  windows: account.limits.flatMap(limit => limit.windows.map(window => ({ ...window,
    label: `${limit.id === 'codex' ? 'Codex' : (limit.label || limit.id || 'Codex')} · ${window.windowDurationMinutes === 10080 ? '周额度' : window.windowDurationMinutes === 300 ? '5 小时' : window.windowDurationMinutes ? `${window.windowDurationMinutes} 分钟` : '额度'}`,
    remaining: Math.max(0, Math.min(100, Math.round(100 - window.usedPercent))),
    current: fresh(account) && (window.resetsAt === null || window.resetsAt * 1000 > now.value),
  }))),
})))

function buildAgySummary(
  pickBucket: (account: AgyQuotaAccount) => AgyQuotaAccount['groups'][number]['buckets'][number] | undefined,
  fallbackGroup = false,
) {
  const entries = agyAccounts.value.flatMap(account => {
    const bucket = pickBucket(account)
      ?? (fallbackGroup ? account.groups.flatMap(group => group.buckets).find(item => item.window === 'weekly') : undefined)
    if (!bucket || !Number.isFinite(bucket.remainingPercent)) return []
    const remaining = agyPercent(bucket.remainingPercent)
    return [{
      account,
      bucket,
      remaining,
      current: isAgyBucketCurrent(account, bucket.resetsAt),
    }]
  })
  const value = entries.length > 1 ? `${entries.length} 个账号`
    : entries[0] ? `${entries[0].remaining}%` : '暂无快照'
  let hint = '点击查看'
  if (entries.some(item => !item.current)) hint = '历史快照'
  else if (entries.length > 1) hint = '分别查看'
  else if (entries[0]) {
    const first = entries[0]
    if (first.bucket.resetsAt) hint = formatResetShort(first.bucket.resetsAt)
    else hint = first.remaining === 100 ? '满额待用' : '最近同步'
  }
  return { entries, value, hint }
}

const agyWeeklySummary = computed(() => buildAgySummary(
  account => account.groups.find(isGeminiGroup)?.buckets.find(item => item.window === 'weekly'),
  true,
))
const agyFiveHourSummary = computed(() => buildAgySummary(
  account => account.groups.find(isGeminiGroup)?.buckets.find(item => item.window === '5h'),
))
const agyClaudeGptSummary = computed(() => {
  const entries = agyAccounts.value.flatMap(account => {
    const group = account.groups.find(isClaudeGptGroup)
    if (!group) return []
    const weeklyBucket = group.buckets.find(item => item.window === 'weekly')
    const fiveHourBucket = group.buckets.find(item => item.window === '5h')
    const bucket = weeklyBucket ?? fiveHourBucket ?? group.buckets[0]
    if (!bucket || !Number.isFinite(bucket.remainingPercent)) return []
    const remaining = agyPercent(bucket.remainingPercent)
    const fiveHourRemaining = fiveHourBucket && Number.isFinite(fiveHourBucket.remainingPercent)
      ? agyPercent(fiveHourBucket.remainingPercent)
      : null
    return [{
      account,
      bucket,
      remaining,
      fiveHourRemaining,
      current: isAgyBucketCurrent(account, bucket.resetsAt),
    }]
  })
  const value = entries.length > 1 ? `${entries.length} 个账号`
    : entries[0] ? `${entries[0].remaining}%` : '暂无快照'
  let hint = '点击查看'
  if (entries.some(item => !item.current)) hint = '历史快照'
  else if (entries.length > 1) hint = '分别查看'
  else if (entries[0]) {
    const first = entries[0]
    if (first.fiveHourRemaining !== null && first.fiveHourRemaining < 100) {
      hint = `5h 剩 ${first.fiveHourRemaining}%`
    } else if (first.bucket.resetsAt) {
      hint = formatResetShort(first.bucket.resetsAt)
    } else {
      hint = first.remaining === 100 ? '满额待用' : '最近同步'
    }
  }
  return { entries, value, hint }
})
const agyDetails = computed(() => agyAccounts.value.map(account => {
  const currentAccount = freshAgy(account)
  return {
    account,
    current: currentAccount,
    buckets: account.groups.flatMap(group => group.buckets.map(bucket => {
      const remaining = agyPercent(bucket.remainingPercent)
      return {
        label: `${agyGroupLabel(group.name)} · ${agyWindowLabel(bucket.window, bucket.name)}`,
        remaining,
        resetsAt: bucket.resetsAt,
        current: currentAccount && (bucket.resetsAt === null || bucket.resetsAt * 1000 > now.value),
      }
    })),
  }
}))

const codexRemaining = computed(() => codexReady.value ? quotaValue.value : cachedCodex.value.remaining || (error.value ? '暂不可用' : '—'))
const agyWeeklyValue = computed(() => agyReady.value ? agyWeeklySummary.value.value : cachedAgy.value.weekly || cachedAgy.value.remaining || (agyError.value ? '暂不可用' : '—'))
const agyFiveHourValue = computed(() => agyReady.value ? agyFiveHourSummary.value.value : cachedAgy.value.fiveHour || (agyError.value ? '暂不可用' : '—'))
const agyClaudeGptValue = computed(() => agyReady.value ? agyClaudeGptSummary.value.value : cachedAgy.value.claudeGpt || (agyError.value ? '暂不可用' : '—'))
const showCodexCache = computed(() => !codexReady.value && !!cachedCodex.value.remaining)
const showAgyCache = computed(() => !agyReady.value && !!(cachedAgy.value.weekly || cachedAgy.value.remaining || cachedAgy.value.fiveHour || cachedAgy.value.claudeGpt))

const codexHintText = computed(() => showCodexCache.value ? '历史快照' : codexReady.value ? quotaHint.value : '')
const agyWeeklyHintText = computed(() => showAgyCache.value ? '历史快照' : agyReady.value ? agyWeeklySummary.value.hint : '')
const agyFiveHourHintText = computed(() => showAgyCache.value ? '历史快照' : agyReady.value ? agyFiveHourSummary.value.hint : '')
const agyClaudeGptHintText = computed(() => showAgyCache.value ? '历史快照' : agyReady.value ? agyClaudeGptSummary.value.hint : '')

const agyWeeklyLow = computed(() => Boolean(agyError.value) || agyWeeklySummary.value.entries.some(item => item.remaining < 20))
const agyFiveHourLow = computed(() => Boolean(agyError.value) || agyFiveHourSummary.value.entries.some(item => item.remaining < 20))
const agyClaudeGptLow = computed(() => Boolean(agyError.value) || agyClaudeGptSummary.value.entries.some(item => item.remaining < 20))
const agyAnyLow = computed(() => Boolean(agyError.value) || agyWeeklyLow.value || agyFiveHourLow.value || agyClaudeGptLow.value)
const agyAnyStale = computed(() =>
  agyWeeklyHintText.value === '历史快照'
  || agyFiveHourHintText.value === '历史快照'
  || agyClaudeGptHintText.value === '历史快照',
)
const agyShowDualMetrics = computed(() => {
  if (agyReady.value) {
    return agyWeeklySummary.value.entries.length === 1 && agyFiveHourSummary.value.entries.length === 1
  }
  return Boolean(cachedAgy.value.weekly?.endsWith('%') && cachedAgy.value.fiveHour?.endsWith('%'))
})
const agySingleDisplay = computed(() => {
  if (agyReady.value) {
    if (agyWeeklySummary.value.entries.length === 1) return `周 ${agyWeeklyValue.value}`
    if (agyFiveHourSummary.value.entries.length === 1) return `5h ${agyFiveHourValue.value}`
  }
  return agyWeeklyValue.value
})
const agyTooltip = computed(() => {
  const parts = [`AGY：Gemini 周 ${agyWeeklyValue.value} · 5h ${agyFiveHourValue.value}`]
  if (agyClaudeGptValue.value && agyClaudeGptValue.value !== '—' && agyClaudeGptValue.value !== '暂无快照') {
    parts.push(`Claude / GPT ${agyClaudeGptValue.value}`)
  }
  const hint = agyAnyStale.value
    ? '历史快照'
    : agyWeeklyHintText.value || agyFiveHourHintText.value || agyClaudeGptHintText.value
  return hint ? `${parts.join(' · ')}（${hint}）` : parts.join(' · ')
})
const codexLow = computed(() => Boolean(error.value) || weekly.value.some(item => item.remaining < 20))

async function load() {
  if (!owner.value || loading.value) return
  const request = version
  loading.value = true
  error.value = ''
  try {
    const result = await fetchCodexMemberships()
    if (request !== version) return
    accounts.value = result.map(entry => entry.account)
    codexReady.value = true
    cachedCodex.value = { remaining: quotaValue.value }
    saveHomeSummary('codex', owner.value, cachedCodex.value)
  } catch (cause) {
    if (request !== version) return
    if (readAccessDenied(cause)) {
      accounts.value = []
      codexReady.value = false
      cachedCodex.value = {}
      clearHomeSummaries('codex')
    }
    error.value = cause instanceof Error ? cause.message : '额度读取失败，请重试'
  } finally {
    if (request === version) loading.value = false
  }
}
async function loadAgy(localCollect = false) {
  if (!owner.value || agyLoading.value) return
  const request = agyVersion
  agyLoading.value = true
  agyError.value = ''
  let localSyncError = ''
  try {
    if (localCollect) {
      const syncAgyQuota = desktopHost()?.syncAgyQuota
      if (syncAgyQuota) {
        try {
          await syncAgyQuota()
        } catch (cause) {
          localSyncError = cause instanceof Error ? cause.message : String(cause || '本机 AGY 采集失败')
        }
      }
    }
    if (request !== agyVersion) return
    const result = await fetchAgyQuotas()
    if (request !== agyVersion) return
    agyAccounts.value = result
    agyReady.value = true
    cachedAgy.value = {
      weekly: agyWeeklySummary.value.value,
      fiveHour: agyFiveHourSummary.value.value,
      claudeGpt: agyClaudeGptSummary.value.value,
    }
    saveHomeSummary('agy', owner.value, cachedAgy.value)
    if (localSyncError && !result.some(freshAgy)) {
      agyError.value = localSyncError
    }
  } catch (cause) {
    if (request !== agyVersion) return
    if (readAccessDenied(cause)) {
      agyAccounts.value = []
      agyReady.value = false
      cachedAgy.value = {}
      clearHomeSummaries('agy')
    }
    agyError.value = cause instanceof Error ? cause.message : (localSyncError || 'AGY 额度读取失败，请重试')
  } finally {
    if (request === agyVersion) agyLoading.value = false
  }
}
function refreshAgy() {
  return loadAgy(true)
}
async function loadOrca(forceRefresh = false, includeWorktrees = false) {
  const getSnapshot = window.waoOrcaBridge?.getNeedsYouSnapshot
  if (!getSnapshot || orcaLoading.value) return
  orcaLoading.value = true
  orcaError.value = ''
  try {
    orcaSnapshot.value = await getSnapshot({ forceRefresh, includeWorktrees })
  } catch (cause) {
    orcaError.value = cause instanceof Error ? cause.message : '读取 Orca 状态失败'
  } finally {
    orcaLoading.value = false
  }
}
async function openOrcaItem(botId: string, botItem?: number) {
  const openBot = window.waoOrcaBridge?.openBot
  if (!openBot) return
  try {
    await openBot(botItem ? { botId, botItem } : { botId })
    closeOrca(false)
  } catch (cause) {
    orcaError.value = cause instanceof Error ? cause.message : '打开 Orca 失败'
  }
}
function orcaPlain(text?: string | null) {
  return plainPreview(text)
}
function orcaBotStateLabel(state: string) {
  if (state === 'working') return '工作中'
  if (state === 'paused') return '已暂停'
  if (state === 'offline') return '离线'
  return '空闲'
}
function onOrcaUpdated(event: Event) {
  const detail = (event as CustomEvent<OrcaNeedsYouSnapshot | undefined>).detail
  if (detail) orcaSnapshot.value = detail
}
function loadAll() {
  return Promise.all([load(), loadAgy(), loadWeRead(false), ...(hasOrcaMonitor.value ? [loadOrca()] : [])])
}
const poller = createVisibilityPoller(loadAll, () => 5 * 60_000)
watch(owner, identity => {
  version++
  agyVersion++
  accounts.value = []
  agyAccounts.value = []
  codexReady.value = false
  agyReady.value = false
  cachedCodex.value = readHomeSummary('codex', identity)
  cachedAgy.value = readHomeSummary('agy', identity)
  loading.value = false
  agyLoading.value = false
  error.value = ''
  agyError.value = ''
  open.value = false
  agyOpen.value = false
  orcaOpen.value = false
  wereadOpen.value = false
  void load()
  void loadAgy()
  void loadWeRead(false)
  if (hasOrcaMonitor.value) void loadOrca()
}, { immediate: true, flush: 'sync' })
// The home scene clips its animation. Keep long details scrollable within the same bounds.
watch(() => open.value || agyOpen.value || orcaOpen.value || wereadOpen.value, (visible, _, onCleanup) => {
  const anchor = region.value
  const scene = anchor?.closest('.home-rest-welcome')
  if (!visible || !anchor || !scene) return
  const measure = () => {
    const room = Math.min(scene.getBoundingClientRect().bottom, window.innerHeight) - anchor.getBoundingClientRect().top
    anchor.style.setProperty('--overview-room', Math.max(0, room - 12) + 'px')
  }
  measure()
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
  observer?.observe(scene)
  observer?.observe(anchor)
  window.addEventListener('resize', measure)
  onCleanup(() => {
    observer?.disconnect()
    window.removeEventListener('resize', measure)
    anchor.style.removeProperty('--overview-room')
  })
}, { flush: 'post' })
function syncStripFade() {
  const el = overviewStrip.value
  if (!el) return
  const overflow = el.scrollWidth - el.clientWidth
  stripFadeLeft.value = overflow > 2 && el.scrollLeft > 2
  stripFadeRight.value = overflow > 2 && el.scrollLeft < overflow - 2
}
let stripResizeObserver: ResizeObserver | null = null
let pendingStripScrollLeft: number | null = null
function rememberStripScroll() {
  pendingStripScrollLeft = overviewStrip.value?.scrollLeft ?? null
}
function preserveStripScroll(byKeyboard: boolean) {
  const el = overviewStrip.value
  const saved = pendingStripScrollLeft
  pendingStripScrollLeft = null
  if (byKeyboard || !el || saved === null) return
  if (el.scrollLeft !== saved) el.scrollLeft = saved
  syncStripFade()
}
async function showDetails(event: MouseEvent) {
  tianren.value?.close()
  agyOpen.value = false
  orcaOpen.value = false
  wereadOpen.value = false
  const byKeyboard = event.detail === 0
  if (open.value) { close(); preserveStripScroll(byKeyboard); return }
  opener = event.currentTarget as HTMLElement
  open.value = true
  await nextTick()
  if (byKeyboard) closeButton.value?.focus()
  else codexPanel.value?.focus({ preventScroll: true })
  preserveStripScroll(byKeyboard)
}
async function showAgyDetails(event: MouseEvent) {
  tianren.value?.close()
  open.value = false
  orcaOpen.value = false
  wereadOpen.value = false
  const byKeyboard = event.detail === 0
  if (agyOpen.value) { closeAgy(); preserveStripScroll(byKeyboard); return }
  agyOpener = event.currentTarget as HTMLElement
  agyOpen.value = true
  await nextTick()
  if (byKeyboard) agyCloseButton.value?.focus()
  else agyPanel.value?.focus({ preventScroll: true })
  preserveStripScroll(byKeyboard)
}
async function showOrcaDetails(event: MouseEvent) {
  tianren.value?.close()
  open.value = false
  agyOpen.value = false
  wereadOpen.value = false
  const byKeyboard = event.detail === 0
  if (orcaOpen.value) { closeOrca(); preserveStripScroll(byKeyboard); return }
  orcaOpener = event.currentTarget as HTMLElement
  orcaOpen.value = true
  void loadOrca(false, true)
  await nextTick()
  if (byKeyboard) orcaCloseButton.value?.focus()
  else orcaPanel.value?.focus({ preventScroll: true })
  preserveStripScroll(byKeyboard)
}
async function showWeReadDetails(event: MouseEvent) {
  tianren.value?.close()
  open.value = false
  agyOpen.value = false
  orcaOpen.value = false
  const byKeyboard = event.detail === 0
  if (wereadOpen.value) { closeWeRead(); preserveStripScroll(byKeyboard); return }
  wereadOpener = event.currentTarget as HTMLElement
  wereadOpen.value = true
  if (!weread.overview && !weread.overviewLoading) {
    void loadWeRead(false)
  }
  await nextTick()
  if (byKeyboard) wereadCloseButton.value?.focus()
  else wereadPanel.value?.focus({ preventScroll: true })
  preserveStripScroll(byKeyboard)
}
function close(restoreFocus = true) {
  open.value = false
  if (restoreFocus) opener?.focus()
}
function closeAgy(restoreFocus = true) {
  agyOpen.value = false
  if (restoreFocus) agyOpener?.focus()
}
function closeOrca(restoreFocus = true) {
  orcaOpen.value = false
  if (restoreFocus) orcaOpener?.focus()
}
function closeWeRead(restoreFocus = true) {
  wereadOpen.value = false
  if (restoreFocus) wereadOpener?.focus()
}
function closeAll(restoreFocus = true) {
  if (open.value) close(restoreFocus)
  if (agyOpen.value) closeAgy(restoreFocus)
  if (orcaOpen.value) closeOrca(restoreFocus)
  if (wereadOpen.value) closeWeRead(restoreFocus)
}
function onPointer(event: PointerEvent) {
  if ((open.value || agyOpen.value || orcaOpen.value || wereadOpen.value) && event.target instanceof Node && !region.value?.contains(event.target)) closeAll(false)
}
function onKey(event: KeyboardEvent) {
  if ((open.value || agyOpen.value || orcaOpen.value || wereadOpen.value) && event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeAll(true)
  }
}
function resetTime(seconds: number | null, remaining?: number) {
  if (seconds === null) return remaining === 100 ? '满额待用' : '重置时间未知'
  return `${new Date(seconds * 1000).toLocaleString('zh-CN', { hour12: false })} 重置`
}
function onAgySynced() {
  void loadAgy()
}
watch([codexReady, agyReady, error, agyError, hasOrcaMonitor, orcaSnapshot, () => weread.bound, () => weread.overview], () => {
  void nextTick(syncStripFade)
})
let clock: ReturnType<typeof setInterval>
onMounted(() => {
  poller.start(false)
  clock = setInterval(() => { now.value = Date.now() }, 1000)
  document.addEventListener('pointerdown', onPointer)
  document.addEventListener('keydown', onKey, true)
  window.addEventListener('wao-agy-quota-synced', onAgySynced)
  window.addEventListener('wao-orca-needs-you-updated', onOrcaUpdated)
  window.addEventListener('resize', syncStripFade)
  if (typeof ResizeObserver !== 'undefined' && overviewStrip.value) {
    stripResizeObserver = new ResizeObserver(syncStripFade)
    stripResizeObserver.observe(overviewStrip.value)
  }
  void nextTick(syncStripFade)
})
onBeforeUnmount(() => {
  version++
  agyVersion++
  poller.stop()
  clearInterval(clock)
  stripResizeObserver?.disconnect()
  stripResizeObserver = null
  document.removeEventListener('pointerdown', onPointer)
  document.removeEventListener('keydown', onKey, true)
  window.removeEventListener('wao-agy-quota-synced', onAgySynced)
  window.removeEventListener('wao-orca-needs-you-updated', onOrcaUpdated)
  window.removeEventListener('resize', syncStripFade)
})
</script>

<template>
  <div ref="region" class="home-overview">
    <section
      ref="overviewStrip"
      class="overview-card"
      :class="{ 'fade-left': stripFadeLeft, 'fade-right': stripFadeRight }"
      aria-label="今日卦象与 AI 额度统计"
      @scroll.passive="syncStripFade"
    >
      <HomeTianrenGlance :key="owner" ref="tianren" integrated @preview="closeAll(false)" />
      <div class="overview-quota-group" role="group" aria-label="AI 额度统计">
        <button
          class="overview-pill overview-pill-segment"
          type="button"
          :aria-expanded="agyOpen"
          aria-controls="home-agy-details"
          :title="agyTooltip"
          @pointerdown="rememberStripScroll"
          @click="showAgyDetails"
        >
          <i class="ri-sparkling-2-line pill-icon" aria-hidden="true"></i>
          <span class="pill-label">AGY</span>
          <template v-if="agyShowDualMetrics">
            <span class="pill-metric">
              <span class="pill-sublabel">周</span>
              <strong class="pill-value wao-tabular" :class="{ attention: agyWeeklyLow }">{{ agyWeeklyValue }}</strong>
            </span>
            <span class="pill-sep" aria-hidden="true">·</span>
            <span class="pill-metric">
              <span class="pill-sublabel">5h</span>
              <strong class="pill-value wao-tabular" :class="{ attention: agyFiveHourLow }">{{ agyFiveHourValue }}</strong>
            </span>
          </template>
          <strong v-else class="pill-value wao-tabular" :class="{ attention: agyAnyLow }">{{ agySingleDisplay }}</strong>
          <span v-if="agyAnyLow" class="pill-dot alert" aria-hidden="true"></span>
          <span v-else-if="agyAnyStale" class="pill-dot muted" title="历史快照"></span>
        </button>
        <span class="overview-pill-divider" aria-hidden="true"></span>
        <button
          class="overview-pill overview-pill-segment"
          type="button"
          :aria-expanded="open"
          aria-controls="home-codex-details"
          :title="`Codex 周剩余：${codexRemaining}${codexHintText ? `（${codexHintText}）` : ''}`"
          @pointerdown="rememberStripScroll"
          @click="showDetails"
        >
          <i class="ri-pie-chart-2-line pill-icon" aria-hidden="true"></i>
          <span class="pill-label">Codex</span>
          <strong class="pill-value wao-tabular" :class="{ attention: codexLow }">{{ codexRemaining }}</strong>
          <span v-if="codexLow" class="pill-dot alert" aria-hidden="true"></span>
          <span v-else-if="codexHintText === '历史快照'" class="pill-dot muted" title="历史快照"></span>
        </button>
      </div>
      <button
        v-if="hasOrcaMonitor"
        class="overview-pill"
        type="button"
        :aria-expanded="orcaOpen"
        aria-controls="home-orca-details"
        :title="orcaTooltip"
        @pointerdown="rememberStripScroll"
        @click="showOrcaDetails"
      >
        <i class="ri-robot-2-line pill-icon" aria-hidden="true"></i>
        <span class="pill-label">Orca</span>
        <strong class="pill-value wao-tabular" :class="{ attention: orcaPillStatus.alert }">{{ orcaPillStatus.label }}</strong>
        <span v-if="orcaPillStatus.alert" class="pill-dot alert" aria-hidden="true"></span>
        <span v-else-if="orcaPillStatus.muted" class="pill-dot muted" aria-hidden="true"></span>
      </button>
      <button
        v-if="weread.bound"
        class="overview-pill weread-pill"
        :class="{ 'is-open': wereadOpen }"
        type="button"
        :aria-expanded="wereadOpen"
        aria-controls="home-weread-details"
        :title="`微信读书 · 本周阅读 ${wereadPillDuration}`"
        data-testid="home-weread-pill"
        @pointerdown="rememberStripScroll"
        @click="showWeReadDetails"
      >
        <i class="ri-book-open-line pill-icon weread-pill-icon" aria-hidden="true"></i>
        <span class="pill-label">阅读</span>
        <span class="pill-sep" aria-hidden="true">·</span>
        <span class="pill-sublabel">本周</span>
        <strong class="pill-value wao-tabular weread-pill-value">{{ wereadPillDuration }}</strong>
        <span v-if="weread.overview?.stale" class="pill-dot muted" title="历史快照"></span>
      </button>
    </section>
    <p v-if="attention" class="overview-attention" role="status">{{ attention }}</p>
    <section ref="codexPanel" v-show="open" id="home-codex-details" tabindex="-1" class="overview-details orca-details" aria-label="Codex 额度与权益详情">
      <header class="orca-head">
        <strong class="orca-title">Codex 额度与权益</strong>
        <div class="orca-head-actions">
          <button type="button" class="orca-icon-btn" :disabled="loading" :aria-busy="loading" :aria-label="error ? '重试读取额度' : '刷新额度快照'" :title="error ? '重试读取额度' : '刷新额度快照'" @click="load">
            <i class="ri-refresh-line" :class="{ 'is-spinning': loading }" aria-hidden="true"></i>
          </button>
          <button ref="closeButton" type="button" class="orca-icon-btn" aria-label="关闭额度详情" title="关闭" @click="close()"><i class="ri-close-line" aria-hidden="true"></i></button>
        </div>
      </header>
      <div class="orca-body">
      <p v-if="error" class="attention overview-alert" role="alert">{{ error }}；已有快照仅供参考。</p>
      <p v-if="codexReady && !accounts.length && !error">暂无可用的 Codex 额度快照。</p>
      <article v-for="item in quotaDetails" :key="item.account.key" class="quota-account">
        <strong>{{ item.account.accountEmail || item.account.key }} · {{ item.account.plan }}</strong>
        <p>{{ item.current ? '最近同步' : '历史快照' }} · {{ formatSyncedAt(item.account.lastSyncedAt) }}</p>
        <p v-if="item.account.runnerNames.length">采集来源：{{ item.account.runnerNames.join('、') }} · 同账号取最新</p>
        <div v-for="(window, index) in item.windows" :key="index" class="quota-window">
          <span>{{ window.label }} · 剩余 {{ window.remaining }}% <small v-if="!window.current">（历史快照）</small></span>
          <p>{{ resetTime(window.resetsAt) }}</p>
        </div>
        <p>重置卡：{{ item.account.resetCredits ? `${item.account.resetCredits.availableCount} 张` : '官方尚未返回' }}{{ item.current ? '' : '（历史快照）' }}</p>
      </article>
      <details class="manual-benefits"><summary>手工补充记录（不参与上方统计）</summary>
        <CodexBenefitsPanel neutral @attention="attention = $event" />
      </details>
      </div>
    </section>
    <section ref="agyPanel" v-show="agyOpen" id="home-agy-details" tabindex="-1" class="overview-details orca-details" aria-label="AGY 额度详情">
      <header class="orca-head">
        <strong class="orca-title">AGY 额度</strong>
        <div class="orca-head-actions">
          <button type="button" class="orca-icon-btn" :disabled="agyLoading" :aria-busy="agyLoading" :aria-label="agyError ? '重试读取额度' : '刷新 AGY 快照'" :title="agyError ? '重试读取额度' : '刷新 AGY 快照'" @click="refreshAgy">
            <i class="ri-refresh-line" :class="{ 'is-spinning': agyLoading }" aria-hidden="true"></i>
          </button>
          <button ref="agyCloseButton" type="button" class="orca-icon-btn" aria-label="关闭 AGY 额度详情" title="关闭" @click="closeAgy()"><i class="ri-close-line" aria-hidden="true"></i></button>
        </div>
      </header>
      <div class="orca-body">
      <p v-if="agyError" class="attention overview-alert" role="alert">{{ brandLabel(agyError) }}；已有快照仅供参考。</p>
      <p v-if="agyReady && !agyAccounts.length && !agyError">暂无可用的 AGY 额度快照。</p>
      <article v-for="item in agyDetails" :key="item.account.key" class="agy-quota-account">
        <strong>{{ brandLabel(item.account.accountLabel) }}</strong>
        <p>{{ item.current ? '最近同步' : '历史快照' }} · {{ formatSyncedAt(item.account.lastSyncedAt) }}</p>
        <p v-if="item.account.sources.length">采集来源：{{ item.account.sources.join('、') }} · 同账号取最新</p>
        <div v-for="(bucket, index) in item.buckets" :key="index" class="quota-window">
          <span>{{ bucket.label }} · 剩余 {{ bucket.remaining }}% <small v-if="!bucket.current">（历史快照）</small></span>
          <p>{{ resetTime(bucket.resetsAt, bucket.remaining) }}</p>
        </div>
      </article>
      </div>
    </section>
    <section v-if="hasOrcaMonitor" ref="orcaPanel" v-show="orcaOpen" id="home-orca-details" tabindex="-1" class="overview-details orca-details" aria-label="Orca 待我决定与 Bot 状态">
      <header class="orca-head">
        <strong class="orca-title">Orca · 待我决定</strong>
        <div class="orca-head-actions">
          <button type="button" class="orca-icon-btn" :disabled="orcaLoading" :aria-busy="orcaLoading" aria-label="刷新 Orca 状态" title="刷新 Orca 状态" @click="loadOrca(true, true)">
            <i class="ri-refresh-line" :class="{ 'is-spinning': orcaLoading }" aria-hidden="true"></i>
          </button>
          <button ref="orcaCloseButton" type="button" class="orca-icon-btn" aria-label="关闭 Orca 详情" title="关闭" @click="closeOrca()"><i class="ri-close-line" aria-hidden="true"></i></button>
        </div>
      </header>
      <div class="orca-body">
        <p v-if="orcaError" class="attention" role="alert">{{ orcaError }}</p>
        <template v-if="orcaSnapshot && orcaSnapshot.running">
          <div v-if="orcaSnapshot.items.length" class="orca-section">
            <p class="orca-section-title">待决定（{{ orcaSnapshot.items.length }}）</p>
            <article v-for="item in orcaSnapshot.items" :key="item.uid" class="orca-item-card">
              <div class="orca-item-head">
                <strong class="orca-item-name">{{ item.botName }} · #{{ item.number }}</strong>
                <button type="button" class="orca-action-btn" @click="openOrcaItem(item.botId, item.number)">去 Orca 处理</button>
              </div>
              <p class="orca-item-title">{{ orcaPlain(item.title) }}</p>
              <p v-if="orcaPlain(item.questionGist)" class="orca-item-gist">{{ orcaPlain(item.questionGist) }}</p>
              <div v-if="item.decisions[0]?.replies.length" class="orca-item-options">
                <span
                  v-for="opt in item.decisions[0].replies.slice(0, 4)"
                  :key="opt.label"
                  class="orca-option-chip"
                  :class="{ recommended: opt.recommended }"
                >{{ opt.label }}{{ opt.recommended ? ' · 推荐' : '' }}</span>
              </div>
            </article>
          </div>
          <p v-else class="orca-empty-hint">当前没有待决定问题。</p>
          <div v-if="orcaSnapshot.bots.length" class="orca-section">
            <p class="orca-section-title">Bot 运行状态</p>
            <article v-for="bot in orcaSnapshot.bots" :key="bot.id" class="orca-bot-row">
              <div class="orca-bot-main">
                <div class="orca-bot-line">
                  <strong class="orca-bot-name">{{ bot.name }}</strong>
                  <span class="orca-state" :class="`is-${bot.state}`"><i class="orca-state-dot" aria-hidden="true"></i>{{ orcaBotStateLabel(bot.state) }}</span>
                  <span v-if="bot.needsYouCount" class="orca-badge is-need">待决 {{ bot.needsYouCount }}</span>
                  <span v-if="bot.unread" class="orca-badge is-unread">未读</span>
                </div>
                <p v-if="orcaPlain(bot.lastSummary)" class="orca-bot-summary">{{ orcaPlain(bot.lastSummary) }}</p>
              </div>
              <button type="button" class="orca-action-btn orca-open-btn" :aria-label="`打开 ${bot.name} 对话`" :title="`打开 ${bot.name} 对话`" @click="openOrcaItem(bot.id)">
                <i class="ri-chat-3-line" aria-hidden="true"></i><span class="orca-action-label">打开对话</span>
              </button>
            </article>
          </div>
        </template>
        <p v-else-if="orcaSnapshot && !orcaSnapshot.installed" class="orca-empty-hint">未检测到本机 Orca 桌面端。</p>
        <p v-else class="orca-empty-hint">Orca 当前未运行。</p>
      </div>
    </section>
    <section
      v-if="weread.bound"
      ref="wereadPanel"
      v-show="wereadOpen"
      id="home-weread-details"
      tabindex="-1"
      class="overview-details orca-details weread-details"
      aria-label="微信读书本周阅读节奏"
      data-testid="home-weread-popover"
    >
      <header class="orca-head">
        <strong class="orca-title">📖 我的微信读书 · 本周节奏</strong>
        <div class="orca-head-actions">
          <button
            type="button"
            class="orca-action-btn weread-refresh-btn"
            :disabled="weread.overviewLoading || wereadCooldownSec > 0"
            :title="wereadCooldownSec > 0 ? `${wereadCooldownSec}s 防连点冷却` : '刷新本周阅读与书架快照'"
            @click="loadWeRead(true)"
          >
            <i class="ri-refresh-line" :class="{ 'is-spinning': weread.overviewLoading }" aria-hidden="true" />
            <span class="wao-tabular">{{ wereadCooldownSec > 0 ? `${wereadCooldownSec}s` : '刷新' }}</span>
          </button>
          <button type="button" class="orca-action-btn weread-study-btn" @click="goWeReadStudy">
            进入阅读书房 →
          </button>
          <button ref="wereadCloseButton" type="button" class="orca-icon-btn" aria-label="关闭微信读书详情" title="关闭" @click="closeWeRead()">
            <i class="ri-close-line" aria-hidden="true"></i>
          </button>
        </div>
      </header>
      <div class="orca-body weread-pop-body">
        <p v-if="weread.overview?.stale || weread.overviewError" class="weread-stale-tip" role="alert">
          <span>{{ weread.overviewError || '当前展示历史快照，仅供参考。' }}</span>
          <button type="button" class="weread-inline-link" @click="goWeReadSettings">更新 Key</button>
        </p>
        <div v-if="weread.overview" class="weread-kpi-grid">
          <div class="weread-kpi-card">
            <span class="weread-kpi-label">本周阅读时长</span>
            <strong class="weread-kpi-val wao-tabular">{{ formatWeReadHoursShort(weread.overview.weeklyDurationSec) }}</strong>
            <span class="weread-kpi-sub">{{ formatWeReadDelta(weread.overview.weeklyCompareSec) }}</span>
          </div>
          <div class="weread-kpi-card">
            <span class="weread-kpi-label">连续阅读</span>
            <strong class="weread-kpi-val wao-tabular">{{ weread.overview.streakDays }} 天</strong>
            <span class="weread-kpi-sub">本周有效 {{ weread.overview.weeklyActiveDays }} 天</span>
          </div>
          <div class="weread-kpi-card">
            <span class="weread-kpi-label">书架总数</span>
            <strong class="weread-kpi-val wao-tabular">{{ weread.overview.shelfTotalCount }} 本</strong>
            <span class="weread-kpi-sub wao-tabular">{{ weread.overview.ebookCount }} 电子 · {{ weread.overview.albumCount }} 有声<template v-if="weread.overview.mpCount > 0"> · {{ weread.overview.mpCount }} 公众号</template></span>
          </div>
        </div>
        <div v-if="weread.overview?.dailyBars?.length" class="weread-bars" aria-label="近 7 天阅读时长分布">
          <div
            v-for="bar in weread.overview.dailyBars"
            :key="bar.date"
            class="weread-bar-col"
            :class="{ 'is-today': bar.date === todayDateStr }"
            :title="`${bar.date} · ${formatWeReadDurationLong(bar.durationSec)}`"
          >
            <div class="weread-bar-slot">
              <span class="weread-bar-tooltip wao-tabular" aria-hidden="true">{{ formatWeReadDurationLong(bar.durationSec) }}</span>
              <div class="weread-bar-fill" :style="{ height: `${wereadBarHeightPercent(bar.durationSec)}%` }" />
            </div>
            <span class="weread-bar-day">{{ bar.date === todayDateStr ? '今' : bar.label }}</span>
          </div>
        </div>
        <div v-if="weread.overview?.topBooks?.length" class="weread-top-books">
          <div v-for="book in weread.overview.topBooks" :key="book.bookId" class="weread-book-row">
            <img
              v-if="wereadCoverUrl(book)"
              :src="wereadCoverUrl(book)"
              :alt="book.title"
              class="weread-book-cover"
              referrerpolicy="no-referrer"
              loading="lazy"
              @error="markWeReadCoverFailed(book.bookId)"
            />
            <span v-else class="weread-book-cover-fallback" aria-hidden="true">{{ book.title.slice(0, 2) || '书' }}</span>
            <div class="weread-book-info">
              <div class="weread-book-title">{{ book.title }}</div>
              <div class="weread-book-meta wao-tabular">
                <span>已读 {{ book.progress }}%<template v-if="book.readingTimeSec > 0"> · 累计 {{ formatWeReadDurationLong(book.readingTimeSec) }}</template></span>
                <span>{{ book.totalNoteCount }} 条笔记</span>
              </div>
              <div class="weread-prog-track" aria-hidden="true">
                <div class="weread-prog-fill" :style="{ width: `${book.progress}%` }" />
              </div>
            </div>
            <a
              class="weread-read-link"
              :href="resolveWeReadReaderUrl(book)"
              target="_blank"
              rel="noopener noreferrer"
              :data-testid="`home-weread-read-link-${book.bookId}`"
              @click.prevent="handleOpenWeReadBook(book)"
            >
              继续读 ↗
            </a>
          </div>
        </div>
        <p v-else-if="weread.overviewLoading" class="orca-empty-hint">正在读取微信读书本周概览…</p>
        <p v-else class="orca-empty-hint">书架暂无在读书目，打开微信读书开始阅读吧。</p>
      </div>
    </section>
  </div>
</template>

<style scoped>
.home-overview { position: relative; max-width: 100%; min-width: 0; }
.overview-card {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wao-space-1);
}
.overview-quota-group {
  display: inline-flex;
  align-items: stretch;
  min-height: var(--wao-home-pill-height);
  border: 1px solid var(--wao-home-pill-border);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-home-pill-bg);
  box-shadow: var(--wao-home-pill-shadow);
  backdrop-filter: blur(12px);
  transition: border-color 0.2s ease, background-color 0.2s ease;
}
.overview-quota-group:hover {
  border-color: var(--wao-line-strong);
}
.overview-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: var(--wao-home-pill-height);
  padding: 5px 12px;
  border: 1px solid var(--wao-home-pill-border);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-home-pill-bg);
  box-shadow: var(--wao-home-pill-shadow);
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-caption);
  white-space: nowrap;
  cursor: pointer;
  backdrop-filter: blur(12px);
  transition: background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease;
}
.overview-pill-segment {
  min-height: 100%;
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  backdrop-filter: none;
}
.overview-pill-segment:first-child {
  border-top-left-radius: var(--wao-radius-pill);
  border-bottom-left-radius: var(--wao-radius-pill);
  padding: 5px 12px 5px 13px;
}
.overview-pill-segment:last-child {
  border-top-right-radius: var(--wao-radius-pill);
  border-bottom-right-radius: var(--wao-radius-pill);
  padding: 5px 13px 5px 12px;
}
.overview-pill:hover,
.overview-pill[aria-expanded='true'] {
  background: var(--wao-home-pill-hover);
  border-color: var(--wao-line-strong);
}
.overview-pill-segment:hover,
.overview-pill-segment[aria-expanded='true'] {
  background: var(--wao-home-pill-hover);
}
.overview-pill:focus-visible,
.overview-details button:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.overview-pill-segment:focus-visible {
  position: relative;
  z-index: 1;
  outline: 2px solid var(--wao-primary);
  outline-offset: -2px;
}
.overview-pill-divider {
  width: 1px;
  height: 14px;
  align-self: center;
  background: var(--wao-home-pill-divider);
  flex-shrink: 0;
}
.pill-icon {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
.pill-label {
  color: var(--wao-text-2);
}
.pill-metric {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
}
.pill-sublabel {
  color: var(--wao-text-3);
}
.pill-sep {
  color: var(--wao-text-3);
  opacity: 0.7;
}
.pill-value {
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.pill-value.attention {
  color: var(--wao-home-alert-dot);
}
.pill-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}
.pill-dot.alert {
  background: var(--wao-home-alert-dot);
}
.pill-dot.muted {
  background: var(--wao-home-muted-dot);
}
.attention, .overview-attention { color: var(--wao-danger-strong); }
@media (max-width: 760px) {
  .overview-card {
    flex-wrap: nowrap;
    overflow-x: auto;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
    margin-inline: calc(var(--wao-space-2) * -1);
    padding-inline: var(--wao-space-2);
  }
  .overview-card.fade-right {
    -webkit-mask-image: linear-gradient(to right, var(--wao-text) calc(100% - 32px), transparent 100%);
    mask-image: linear-gradient(to right, var(--wao-text) calc(100% - 32px), transparent 100%);
  }
  .overview-card.fade-left {
    -webkit-mask-image: linear-gradient(to right, transparent 0, var(--wao-text) 24px, var(--wao-text) 100%);
    mask-image: linear-gradient(to right, transparent 0, var(--wao-text) 24px, var(--wao-text) 100%);
  }
  .overview-card.fade-left.fade-right {
    -webkit-mask-image: linear-gradient(to right, transparent 0, var(--wao-text) 24px, var(--wao-text) calc(100% - 32px), transparent 100%);
    mask-image: linear-gradient(to right, transparent 0, var(--wao-text) 24px, var(--wao-text) calc(100% - 32px), transparent 100%);
  }
  .overview-card::-webkit-scrollbar {
    display: none;
  }
  .overview-card > * {
    flex: none;
  }
}
.overview-details .overview-alert {
  margin: 0 0 var(--wao-space-1);
  padding: 6px 10px;
  border: 1px solid var(--wao-danger-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
}
.overview-attention { font-size: var(--wao-font-caption); margin: 6px 0 0; }
.overview-details {
  --room: var(--overview-room, 100dvh);
  --offset: min(calc(100% + var(--wao-space-1)), max(0px, calc(var(--room) - 200px)));
  position: absolute;
  z-index: 6;
  top: var(--offset);
  left: 0;
  width: min(460px, 100%, calc(100vw - 32px));
  box-sizing: border-box;
  max-height: min(60dvh, 520px, calc(var(--room) - var(--offset)));
  overflow: auto;
  overscroll-behavior: contain;
  overflow-wrap: anywhere;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-card);
  padding: var(--wao-space-2);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  box-shadow: var(--wao-shadow-pop);
}
.overview-details header { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 12px; }
.overview-details button { flex-shrink: 0; border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); padding: 5px 8px; background: var(--wao-bg-card); color: var(--wao-primary-text); font: inherit; font-size: var(--wao-font-caption); white-space: nowrap; cursor: pointer; }
.overview-details button:disabled { opacity: .6; cursor: default; }
.overview-details p { font-size: var(--wao-font-caption); line-height: 1.6; }
.quota-account, .agy-quota-account { border-top: 1px solid var(--wao-line); margin-top: 12px; padding-top: 12px; font-size: var(--wao-font-help); }
.quota-account p, .agy-quota-account p { color: var(--wao-text-3); margin: 5px 0; }
.quota-window { padding-top: 8px; }
.manual-benefits { margin-top: 12px; font-size: var(--wao-font-caption); }
.manual-benefits summary { cursor: pointer; color: var(--wao-text-3); }
.overview-details:focus {
  outline: none;
}
.orca-section { border-top: 1px solid var(--wao-line); margin-top: 12px; padding-top: 12px; }
.orca-section-title { margin: 0 0 8px; color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.orca-empty-hint { margin: 4px 0 2px; color: var(--wao-text-3); }
/* Orca 面板：标题栏固定，内容区独立滚动；操作按钮永不换行、永不被正文挤压 */
.orca-details {
  display: flex;
  flex-direction: column;
  padding: 0;
  overflow: hidden;
  container-type: inline-size;
}
.orca-details .orca-head {
  flex-shrink: 0;
  margin: 0;
  padding: var(--wao-space-1) var(--wao-space-2);
  border-bottom: 1px solid var(--wao-line);
}
.orca-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.orca-head-actions { display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0; }
.orca-details .orca-icon-btn {
  display: inline-grid;
  place-items: center;
  flex-shrink: 0;
  width: 32px;
  height: 32px;
  padding: 0;
  border-color: transparent;
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-section);
}
.orca-details .orca-icon-btn:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: -2px; }
.orca-details .orca-icon-btn:hover:not(:disabled) { border-color: var(--wao-line-control); background: var(--wao-bg-hover); color: var(--wao-primary-text); }
.orca-details .orca-icon-btn:active:not(:disabled) { background: var(--wao-bg-hover-2); }
.orca-icon-btn .is-spinning { animation: orcaSpin 0.9s linear infinite; }
@keyframes orcaSpin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .orca-icon-btn .is-spinning { animation: none; opacity: 0.6; } }
.orca-body {
  flex: 1 1 auto;
  min-height: 0;
  padding: var(--wao-space-1) var(--wao-space-2) var(--wao-space-2);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--wao-line-strong) transparent;
}
.orca-details .orca-section:first-child { border-top: 0; margin-top: 0; padding-top: 0; }
.orca-details .orca-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  flex-shrink: 0;
  min-height: 32px;
  padding: 0 var(--wao-space-1);
  white-space: nowrap;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}
.orca-details .orca-action-btn:hover:not(:disabled) { border-color: var(--wao-primary-line); background: var(--wao-primary-soft); }
.orca-details .orca-action-btn:active:not(:disabled) { background: var(--wao-bg-hover-2); }
@container (max-width: 340px) {
  .orca-open-btn { width: 32px; padding: 0; }
  .orca-open-btn .orca-action-label { display: none; }
}
.orca-item-card { padding: 8px 0; }
.orca-item-card + .orca-item-card { border-top: 1px solid var(--wao-divider); }
.orca-item-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
.orca-item-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.orca-item-title { margin: 4px 0 0; color: var(--wao-text); font-weight: var(--wao-weight-heading); overflow-wrap: anywhere; }
.orca-item-gist, .orca-bot-summary {
  margin: 4px 0 0;
  color: var(--wao-text-3);
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.orca-item-options { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.orca-option-chip { padding: 2px 6px; border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-pill); background: var(--wao-bg-sub); color: var(--wao-text-2); font-size: var(--wao-font-caption); }
.orca-option-chip.recommended { border-color: var(--wao-success-line); background: var(--wao-success-bg); color: var(--wao-success-strong); }
.orca-bot-row { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--wao-space-1); padding: 10px 0; }
.orca-bot-row + .orca-bot-row { border-top: 1px solid var(--wao-divider); }
.orca-bot-main { flex: 1 1 auto; min-width: 0; }
.orca-bot-line { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; min-width: 0; }
.orca-bot-name { min-width: 0; overflow-wrap: anywhere; }
.orca-state { display: inline-flex; align-items: center; gap: 5px; color: var(--wao-text-2); font-size: var(--wao-font-caption); white-space: nowrap; }
.orca-state-dot { flex-shrink: 0; box-sizing: border-box; width: 8px; height: 8px; border: 2px solid var(--wao-text-3); border-radius: var(--wao-radius-pill); background: transparent; }
.orca-state.is-working { color: var(--wao-primary-text); }
.orca-state.is-working .orca-state-dot { border-color: var(--wao-primary-text); background: var(--wao-primary-text); }
.orca-state.is-paused .orca-state-dot { border-color: var(--wao-warning-strong); background: var(--wao-warning-strong); }
.orca-state.is-offline { color: var(--wao-text-3); }
.orca-state.is-offline .orca-state-dot { border-style: dotted; }
.orca-badge { display: inline-flex; align-items: center; flex-shrink: 0; padding: 0 6px; border-radius: var(--wao-radius-pill); font-size: var(--wao-font-caption); font-weight: var(--wao-weight-heading); line-height: 1.6; white-space: nowrap; }
.orca-badge.is-unread { background: var(--wao-primary-soft); color: var(--wao-primary-text); }
.orca-badge.is-need { background: var(--wao-danger-bg); color: var(--wao-danger-strong); }
.weread-pill {
  background: var(--wao-weread-accent-soft);
  border-color: var(--wao-weread-accent-line);
  color: var(--wao-weread-accent);
}
.weread-pill.is-open {
  box-shadow: var(--wao-weread-accent-ring);
}
.weread-pill-icon,
.weread-pill-value {
  color: var(--wao-weread-accent);
}
.weread-details {
  width: min(600px, calc(100vw - 24px));
  max-height: none;
  overflow: visible;
}
.weread-details .orca-head {
  gap: 10px;
}
.weread-study-btn {
  border-color: var(--wao-weread-accent-line);
  background: var(--wao-weread-accent-soft);
  color: var(--wao-weread-accent);
  font-weight: 600;
}
.weread-pop-body {
  display: grid;
  gap: 10px;
  padding: 12px 16px 14px;
  overflow: visible;
}
.weread-stale-tip {
  margin: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-warning-bg);
  border: 1px solid var(--wao-warning-line);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-caption);
}
.weread-inline-link {
  border: 0;
  background: transparent;
  color: var(--wao-primary-text);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  padding: 0;
}
.weread-kpi-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.35fr);
  gap: 8px;
}
.weread-kpi-card {
  display: grid;
  gap: 2px;
  min-width: 0;
  padding: 9px 10px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-divider);
}
.weread-kpi-label {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.weread-kpi-val {
  font-size: var(--wao-font-section);
  font-weight: 700;
  color: var(--wao-text);
}
.weread-kpi-sub {
  font-size: var(--wao-font-caption);
  color: var(--wao-weread-accent);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.weread-bars {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 8px;
  padding: 24px 10px 8px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-divider);
}
.weread-bar-col {
  position: relative;
  display: grid;
  justify-items: center;
  gap: 4px;
}
.weread-bar-slot {
  position: relative;
  width: 100%;
  height: 44px;
  display: flex;
  align-items: flex-end;
  justify-content: center;
}
.weread-bar-tooltip {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 6px);
  transform: translateX(-50%);
  padding: 2px 6px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line-control);
  box-shadow: var(--wao-shadow-pop);
  color: var(--wao-text);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.14s ease;
  z-index: 2;
}
.weread-bar-col:hover .weread-bar-tooltip,
.weread-bar-col:focus-within .weread-bar-tooltip {
  opacity: 1;
}
.weread-bar-fill {
  width: 100%;
  max-width: 20px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-weread-bar-muted);
}
.weread-bar-col.is-today .weread-bar-fill {
  background: var(--wao-weread-accent);
}
.weread-bar-day {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.weread-top-books {
  display: grid;
  gap: 8px;
}
.weread-book-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-divider);
  background: var(--wao-bg-sub);
}
.weread-book-cover,
.weread-book-cover-fallback {
  width: 32px;
  height: 44px;
  border-radius: var(--wao-radius-checkbox);
  flex-shrink: 0;
  object-fit: cover;
}
.weread-book-cover-fallback {
  display: grid;
  place-items: center;
  background: var(--wao-weread-cover-bg);
  color: var(--wao-weread-cover-fg);
  font-size: var(--wao-font-caption);
  font-weight: 600;
}
.weread-book-info {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 3px;
}
.weread-book-title {
  font-size: var(--wao-font-help);
  font-weight: 600;
  color: var(--wao-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.weread-book-meta {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.weread-prog-track {
  height: 4px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-divider);
  overflow: hidden;
}
.weread-prog-fill {
  height: 100%;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-weread-accent);
}
.weread-read-link {
  flex-shrink: 0;
  padding: 4px 8px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  text-decoration: none;
  white-space: nowrap;
}
.weread-read-link:hover {
  border-color: var(--wao-weread-accent-line);
  color: var(--wao-weread-accent);
}
</style>
