<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { fetchCodexMemberships } from '@/api/codexMemberships'
import { fetchAgyQuotas, type AgyQuotaAccount } from '@/api/agyQuota'
import type { CodexQuotaAccount } from '@/api/ai'
import CodexBenefitsPanel from '@/components/ai/CodexBenefitsPanel.vue'
import HomeTianrenGlance from './HomeTianrenGlance.vue'
import { createVisibilityPoller } from '@/composables/visibilityPolling'
import { desktopHost } from '@/utils/desktopHost'
import { clearHomeSummaries, readHomeSummary, saveHomeSummary } from '@/utils/homeReadSummary'
import { readAccessDenied } from '@/utils/readRecovery'
import { useSessionStore } from '@/stores/session'

const session = useSessionStore()
const owner = computed(() => session.readOwner)
const codexReady = ref(false)
const agyReady = ref(false)
const cachedCodex = ref<Record<string, string>>({})
const cachedAgy = ref<Record<string, string>>({})
const region = ref<HTMLElement>()
const closeButton = ref<HTMLButtonElement>()
const agyCloseButton = ref<HTMLButtonElement>()
const open = ref(false)
const agyOpen = ref(false)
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
function agyGroupLabel(name: string) {
  const lower = name.trim().toLowerCase()
  if (lower === 'gemini models') return 'Gemini'
  if (lower.includes('claude') && lower.includes('gpt')) return 'Claude / GPT'
  return name.trim() || 'Agy'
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
    label: `${limit.id === 'codex' ? 'Codex' : limit.label} · ${window.windowDurationMinutes === 10080 ? '周额度' : window.windowDurationMinutes === 300 ? '5 小时' : window.windowDurationMinutes ? `${window.windowDurationMinutes} 分钟` : '额度'}`,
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
          localSyncError = cause instanceof Error ? cause.message : String(cause || '本机 Agy 采集失败')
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
    agyError.value = cause instanceof Error ? cause.message : (localSyncError || 'Agy 额度读取失败，请重试')
  } finally {
    if (request === agyVersion) agyLoading.value = false
  }
}
function refreshAgy() {
  return loadAgy(true)
}
function loadAll() {
  return Promise.all([load(), loadAgy()])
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
  void load()
  void loadAgy()
}, { immediate: true, flush: 'sync' })
// The home scene clips its animation. Keep long details scrollable within the same bounds.
watch(() => open.value || agyOpen.value, (visible, _, onCleanup) => {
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
async function showDetails(event: MouseEvent) {
  tianren.value?.close()
  agyOpen.value = false
  if (open.value) { close(); return }
  opener = event.currentTarget as HTMLElement
  open.value = true
  await nextTick()
  closeButton.value?.focus()
}
async function showAgyDetails(event: MouseEvent) {
  tianren.value?.close()
  open.value = false
  if (agyOpen.value) { closeAgy(); return }
  agyOpener = event.currentTarget as HTMLElement
  agyOpen.value = true
  await nextTick()
  agyCloseButton.value?.focus()
}
function close(restoreFocus = true) {
  open.value = false
  if (restoreFocus) opener?.focus()
}
function closeAgy(restoreFocus = true) {
  agyOpen.value = false
  if (restoreFocus) agyOpener?.focus()
}
function closeAll(restoreFocus = true) {
  if (open.value) close(restoreFocus)
  if (agyOpen.value) closeAgy(restoreFocus)
}
function onPointer(event: PointerEvent) {
  if ((open.value || agyOpen.value) && event.target instanceof Node && !region.value?.contains(event.target)) closeAll(false)
}
function onKey(event: KeyboardEvent) {
  if ((open.value || agyOpen.value) && event.key === 'Escape') {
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
let clock: ReturnType<typeof setInterval>
onMounted(() => {
  poller.start(false)
  clock = setInterval(() => { now.value = Date.now() }, 60_000)
  document.addEventListener('pointerdown', onPointer)
  document.addEventListener('keydown', onKey, true)
  window.addEventListener('wao-agy-quota-synced', onAgySynced)
})
onBeforeUnmount(() => {
  version++
  agyVersion++
  poller.stop()
  clearInterval(clock)
  document.removeEventListener('pointerdown', onPointer)
  document.removeEventListener('keydown', onKey, true)
  window.removeEventListener('wao-agy-quota-synced', onAgySynced)
})
</script>

<template>
  <div ref="region" class="home-overview">
    <section class="overview-card" aria-label="今日卦象与 AI 额度统计">
      <HomeTianrenGlance :key="owner" ref="tianren" integrated @preview="closeAll(false)" />
      <button class="overview-metric" type="button" :aria-expanded="agyOpen" aria-controls="home-agy-details" @click="showAgyDetails">
        <span class="metric-label"><i class="ri-sparkling-2-line" aria-hidden="true"></i>Gemini 周剩余</span>
        <span class="metric-value" :class="{ attention: agyError || agyWeeklySummary.entries.some(item => item.remaining < 20) }">{{ agyWeeklyValue }}</span>
        <small>{{ showAgyCache ? '历史快照' : agyReady ? agyWeeklySummary.hint : '' }}</small>
      </button>
      <button class="overview-metric" type="button" :aria-expanded="agyOpen" aria-controls="home-agy-details" @click="showAgyDetails">
        <span class="metric-label"><i class="ri-time-line" aria-hidden="true"></i>Gemini 5 小时</span>
        <span class="metric-value" :class="{ attention: agyError || agyFiveHourSummary.entries.some(item => item.remaining < 20) }">{{ agyFiveHourValue }}</span>
        <small>{{ showAgyCache ? '历史快照' : agyReady ? agyFiveHourSummary.hint : '' }}</small>
      </button>
      <button class="overview-metric" type="button" :aria-expanded="agyOpen" aria-controls="home-agy-details" @click="showAgyDetails">
        <span class="metric-label"><i class="ri-cpu-line" aria-hidden="true"></i>Claude / GPT</span>
        <span class="metric-value" :class="{ attention: agyError || agyClaudeGptSummary.entries.some(item => item.remaining < 20) }">{{ agyClaudeGptValue }}</span>
        <small>{{ showAgyCache ? '历史快照' : agyReady ? agyClaudeGptSummary.hint : '' }}</small>
      </button>
      <button class="overview-metric" type="button" :aria-expanded="open" aria-controls="home-codex-details" @click="showDetails">
        <span class="metric-label"><i class="ri-pie-chart-2-line" aria-hidden="true"></i>Codex 周剩余</span>
        <span class="metric-value" :class="{ attention: error || weekly.some(item => item.remaining < 20) }">{{ codexRemaining }}</span>
        <small>{{ showCodexCache ? '历史快照' : codexReady ? quotaHint : '' }}</small>
      </button>
    </section>
    <p v-if="attention" class="overview-attention" role="status">{{ attention }}</p>
    <section v-show="open" id="home-codex-details" class="overview-details" aria-label="Codex 额度与权益详情">
      <header><strong>Codex 额度与权益</strong><button ref="closeButton" type="button" aria-label="关闭额度详情" @click="close()"><i class="ri-close-line" aria-hidden="true"></i></button></header>
      <p v-if="error" class="attention" role="alert">{{ error }}；已有快照仅供参考。</p>
      <button type="button" :disabled="loading" :aria-busy="loading" @click="load">{{ error ? '重试读取额度' : '刷新额度快照' }}</button>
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
    </section>
    <section v-show="agyOpen" id="home-agy-details" class="overview-details" aria-label="Agy 额度详情">
      <header><strong>Agy 额度</strong><button ref="agyCloseButton" type="button" aria-label="关闭 Agy 额度详情" @click="closeAgy()"><i class="ri-close-line" aria-hidden="true"></i></button></header>
      <p v-if="agyError" class="attention" role="alert">{{ agyError }}；已有快照仅供参考。</p>
      <button type="button" :disabled="agyLoading" :aria-busy="agyLoading" @click="refreshAgy">{{ agyError ? '重试读取额度' : '刷新 Agy 快照' }}</button>
      <p v-if="agyReady && !agyAccounts.length && !agyError">暂无可用的 Agy 额度快照。</p>
      <article v-for="item in agyDetails" :key="item.account.key" class="agy-quota-account">
        <strong>{{ item.account.accountLabel }}</strong>
        <p>{{ item.current ? '最近同步' : '历史快照' }} · {{ formatSyncedAt(item.account.lastSyncedAt) }}</p>
        <p v-if="item.account.sources.length">采集来源：{{ item.account.sources.join('、') }} · 同账号取最新</p>
        <div v-for="(bucket, index) in item.buckets" :key="index" class="quota-window">
          <span>{{ bucket.label }} · 剩余 {{ bucket.remaining }}% <small v-if="!bucket.current">（历史快照）</small></span>
          <p>{{ resetTime(bucket.resetsAt, bucket.remaining) }}</p>
        </div>
      </article>
    </section>
  </div>
</template>

<style scoped>
.home-overview { position: relative; width: 760px; max-width: 100%; min-width: 0; }
.overview-card { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); border: 1px solid var(--wao-line-control); border-radius: 10px; background: var(--wao-bg-card); padding: 9px 0; }
.overview-metric { display: flex; flex-direction: column; align-items: flex-start; justify-content: center; gap: 5px; min-width: 0; padding: 1px 14px; border: 0; background: transparent; color: var(--wao-text); font: inherit; text-align: left; cursor: pointer; }
.overview-card > * + * { border-left: 1px solid var(--wao-line); }
.overview-metric:hover, .overview-metric[aria-expanded="true"] { background: var(--wao-primary-soft); }
.overview-metric:focus-visible, .overview-details button:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 2px; }
.metric-label { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; color: var(--wao-text-3); font-size: 11px; letter-spacing: .01em; }
.metric-value { font-size: 17px; font-weight: 650; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.overview-metric > small { min-block-size: 1lh; }
.metric-value.expiry { font-size: 14px; }
small { font-size: 10px; line-height: 1.4; color: var(--wao-text-3); overflow-wrap: anywhere; }
.attention, .overview-attention { color: var(--wao-warning-text, var(--wao-primary-text)); }
.overview-attention { font-size: 11px; margin: 5px 0 0; }
.overview-details {
  --room: var(--overview-room, 100dvh);
  --offset: min(calc(100% + var(--wao-space-1)), max(0px, calc(var(--room) - 200px)));
  position: absolute;
  z-index: 1;
  top: var(--offset);
  left: 0;
  width: 100%;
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
.overview-details button { border: 1px solid var(--wao-line-control); border-radius: 6px; padding: 5px 8px; background: var(--wao-bg-card); color: var(--wao-primary-text); font: inherit; font-size: 12px; cursor: pointer; }
.overview-details button:disabled { opacity: .6; cursor: default; }
.overview-details p { font-size: 12px; line-height: 1.6; }
.quota-account, .agy-quota-account { border-top: 1px solid var(--wao-line); margin-top: 12px; padding-top: 12px; font-size: 13px; }
.quota-account p, .agy-quota-account p { color: var(--wao-text-3); margin: 5px 0; }
.quota-window { padding-top: 8px; }
.manual-benefits { margin-top: 12px; font-size: 12px; }
.manual-benefits summary { cursor: pointer; color: var(--wao-text-3); }
@media (max-width: 600px) {
  .overview-card { grid-template-columns: repeat(2, minmax(0, 1fr)); padding: 0; }
  .overview-card > :nth-child(3) { border-left: 0; }
  .overview-card > :nth-child(5) { grid-column: 1 / -1; border-left: 0; }
  .overview-card > :nth-child(n+3) { border-top: 1px solid var(--wao-line); }
  .overview-metric { padding: 12px 14px; }
  .overview-metric small { font-size: 11px; }
}
</style>
