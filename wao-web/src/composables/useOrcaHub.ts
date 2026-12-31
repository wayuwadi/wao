import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { createVisibilityPoller } from '@/composables/visibilityPolling'
import { isApplePlatform } from '@/utils/platform'
import type {
  OrcaBotRuntime,
  OrcaNeedsYouItem,
  OrcaNeedsYouSnapshot,
  OrcaOpenBotRequest,
  OrcaPickerTipKind,
} from '@/utils/desktopHost'

export type BellBadgePriority = 'P1' | 'P2' | 'P3' | 'P4' | 'P5'

export interface BellBadgeState {
  priority: BellBadgePriority
  indicator: 'count' | 'dot' | 'none'
  tone: 'amber' | 'blue' | 'standard' | 'muted' | 'none'
  label: string
  tooltip: string
  ariaLabel: string
  pulse: boolean
}

export interface BellBadgeInput {
  isDesktopBridgeAvailable: boolean
  needsYouCount: number
  workingCount: number
  unreadCount: number
  hasUnreadUpdate: boolean
  isApple?: boolean
}

export interface OrcaTriggerResult {
  action: 'noop' | 'tip' | 'opened' | 'picker'
  tipKind?: OrcaPickerTipKind
  count: number
  botId?: string
  botItem?: number
}

const DEBOUNCE_REFRESH_MS = 160
const GLOBAL_SHORTCUT_DEDUPE_MS = 320

const bridgeProbeTick = ref(0)
const snapshot = ref<OrcaNeedsYouSnapshot | null>(null)
const loading = ref(false)
const error = ref('')

let activeConsumers = 0
let listenersAttached = false
let inFlightRefresh: Promise<OrcaNeedsYouSnapshot | null> | null = null
let debounceTimer: ReturnType<typeof setTimeout> | undefined

function hasOrcaBridge(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.waoOrcaBridge?.getNeedsYouSnapshot === 'function'
  )
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

export function orcaShortcutLabel(isApple = isApplePlatform()): string {
  return isApple ? '⌘⇧?' : 'Ctrl+Shift+?'
}

export function formatBellCount(count: number): string {
  if (count <= 0) return ''
  return count > 99 ? '99+' : String(count)
}

/**
 * 左下角铃铛黄金位 5 级严格互斥角标优先级解析：
 * P1 Orca 待决 > P2 Bot 工作中 > P3 未读通知/消息动态 > P4 新版本更新 > P5 全部已处理
 */
export function resolveNotificationBellState(input: BellBadgeInput): BellBadgeState {
  const needsYou = input.isDesktopBridgeAvailable ? Math.max(0, Math.floor(input.needsYouCount || 0)) : 0
  const working = input.isDesktopBridgeAvailable ? Math.max(0, Math.floor(input.workingCount || 0)) : 0
  const unread = Math.max(0, Math.floor(input.unreadCount || 0))

  if (needsYou > 0) {
    const shortcut = orcaShortcutLabel(input.isApple)
    const tooltip = `Orca 有 ${needsYou} 条待决定（${shortcut} 直达）`
    return {
      priority: 'P1',
      indicator: 'count',
      tone: 'amber',
      label: formatBellCount(needsYou),
      tooltip,
      ariaLabel: tooltip,
      pulse: true,
    }
  }

  if (working > 0) {
    const tooltip = `${working} 个 Orca Bot 正在执行`
    return {
      priority: 'P2',
      indicator: 'dot',
      tone: 'blue',
      label: '',
      tooltip,
      ariaLabel: tooltip,
      pulse: true,
    }
  }

  if (unread > 0) {
    const tooltip = `通知与动态 · ${unread} 条未读`
    return {
      priority: 'P3',
      indicator: 'count',
      tone: 'standard',
      label: formatBellCount(unread),
      tooltip,
      ariaLabel: tooltip,
      pulse: false,
    }
  }

  if (input.hasUnreadUpdate) {
    const tooltip = '有新的版本更新记录'
    return {
      priority: 'P4',
      indicator: 'dot',
      tone: 'muted',
      label: '',
      tooltip,
      ariaLabel: tooltip,
      pulse: false,
    }
  }

  const tooltip = '通知与动态（暂无待处理）'
  return {
    priority: 'P5',
    indicator: 'none',
    tone: 'none',
    label: '',
    tooltip,
    ariaLabel: tooltip,
    pulse: false,
  }
}

export function formatOrcaRelativeTime(timestamp: number | null | undefined, nowMs = Date.now()): string {
  if (!timestamp || !Number.isFinite(timestamp)) return ''
  const diffSec = Math.max(0, Math.floor((nowMs - timestamp) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour} 小时前`
  return `${Math.floor(diffHour / 24)} 天前`
}

function applySnapshot(next: OrcaNeedsYouSnapshot | null | undefined) {
  if (!next || typeof next !== 'object') return
  snapshot.value = {
    installed: Boolean(next.installed),
    running: Boolean(next.running),
    updatedAt: Number(next.updatedAt) || Date.now(),
    worktreesUpdatedAt: Number(next.worktreesUpdatedAt) || 0,
    needsYouCount: Number(next.needsYouCount) || 0,
    workingCount: Number(next.workingCount) || 0,
    items: Array.isArray(next.items) ? next.items : [],
    bots: Array.isArray(next.bots) ? next.bots : [],
    error: next.error,
  }
  if (!next.error) error.value = ''
}

async function refreshInternal(
  options: { forceRefresh?: boolean; includeWorktrees?: boolean } = {},
): Promise<OrcaNeedsYouSnapshot | null> {
  bridgeProbeTick.value++
  const getSnapshot = typeof window !== 'undefined' ? window.waoOrcaBridge?.getNeedsYouSnapshot : undefined
  if (typeof getSnapshot !== 'function') {
    snapshot.value = null
    error.value = ''
    return null
  }
  if (inFlightRefresh && !options.forceRefresh) return inFlightRefresh
  loading.value = true
  error.value = ''
  const run = getSnapshot({
    forceRefresh: Boolean(options.forceRefresh),
    includeWorktrees: Boolean(options.includeWorktrees),
  })
    .then((result) => {
      applySnapshot(result)
      return snapshot.value
    })
    .catch((cause: unknown) => {
      error.value = cause instanceof Error ? cause.message : '读取 Orca 状态失败'
      return null
    })
    .finally(() => {
      loading.value = false
      if (inFlightRefresh === run) inFlightRefresh = null
    })
  inFlightRefresh = run
  return run
}

function scheduleDebouncedRefresh(includeWorktrees = false) {
  clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    debounceTimer = undefined
    void refreshInternal({ forceRefresh: false, includeWorktrees })
  }, DEBOUNCE_REFRESH_MS)
}

function onOrcaUpdatedEvent(event: Event) {
  bridgeProbeTick.value++
  const detail = (event as CustomEvent<OrcaNeedsYouSnapshot | undefined>).detail
  if (detail && typeof detail === 'object' && 'running' in detail) {
    clearTimeout(debounceTimer)
    debounceTimer = undefined
    applySnapshot(detail)
    return
  }
  scheduleDebouncedRefresh(true)
}

async function openBotInternal(
  request: OrcaOpenBotRequest | string,
  botItem?: number,
): Promise<boolean> {
  const openBot = typeof window !== 'undefined' ? window.waoOrcaBridge?.openBot : undefined
  if (typeof openBot !== 'function') return false
  const payload: OrcaOpenBotRequest =
    typeof request === 'string'
      ? botItem !== undefined
        ? { botId: request, botItem }
        : { botId: request }
      : request
  error.value = ''
  try {
    return await openBot(payload)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '打开 Orca 失败'
    return false
  }
}

async function triggerNeedsYouInternal(): Promise<OrcaTriggerResult | null> {
  const bridge = typeof window !== 'undefined' ? window.waoOrcaBridge : undefined
  if (!bridge) return null
  error.value = ''
  if (typeof bridge.triggerNeedsYou === 'function') {
    try {
      return await bridge.triggerNeedsYou()
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '唤起 Orca 待决定失败'
      return null
    }
  }
  const firstItem = snapshot.value?.items[0]
  if (firstItem && typeof bridge.openBot === 'function') {
    const ok = await openBotInternal({ botId: firstItem.botId, botItem: firstItem.number })
    if (ok) {
      return {
        action: 'opened',
        count: snapshot.value?.needsYouCount ?? 1,
        botId: firstItem.botId,
        botItem: firstItem.number,
      }
    }
  }
  return null
}

async function getItemDetailInternal(itemUid: string): Promise<Record<string, unknown> | null> {
  const getDetail = typeof window !== 'undefined' ? window.waoOrcaBridge?.getItemDetail : undefined
  if (typeof getDetail !== 'function' || !itemUid) return null
  try {
    return await getDetail(itemUid)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '读取 Orca 条目详情失败'
    return null
  }
}

function isOrcaNeedsYouShortcut(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.altKey) return false
  if (!(event.metaKey || event.ctrlKey) || !event.shiftKey) return false
  return event.key === '?' || event.key === '/' || event.code === 'Slash'
}

function onOrcaShortcutKeydown(event: KeyboardEvent) {
  if (!hasOrcaBridge()) return
  if (!isOrcaNeedsYouShortcut(event)) return
  if (isEditableTarget(event.target)) return
  const lastGlobal = window.__WAO_LAST_GLOBAL_SHORTCUT_AT__ ?? 0
  if (lastGlobal > 0 && Date.now() - lastGlobal < GLOBAL_SHORTCUT_DEDUPE_MS) return
  event.preventDefault()
  void triggerNeedsYouInternal()
}

const poller = createVisibilityPoller(
  async () => {
    if (hasOrcaBridge()) {
      await refreshInternal({ forceRefresh: false, includeWorktrees: false })
    }
  },
  () => (typeof document !== 'undefined' && document.hidden ? 180_000 : 60_000),
  document,
  () => false,
  () => 180_000,
)

function attachGlobalListeners() {
  if (listenersAttached || typeof window === 'undefined') return
  listenersAttached = true
  window.addEventListener('wao-orca-needs-you-updated', onOrcaUpdatedEvent)
  window.addEventListener('wao-orca-updated', onOrcaUpdatedEvent)
  window.addEventListener('keydown', onOrcaShortcutKeydown)
  poller.start(false)
}

function detachGlobalListeners() {
  if (!listenersAttached || typeof window === 'undefined') return
  listenersAttached = false
  clearTimeout(debounceTimer)
  debounceTimer = undefined
  window.removeEventListener('wao-orca-needs-you-updated', onOrcaUpdatedEvent)
  window.removeEventListener('wao-orca-updated', onOrcaUpdatedEvent)
  window.removeEventListener('keydown', onOrcaShortcutKeydown)
  poller.stop()
}

const isDesktopBridgeAvailable = computed(() => {
  void bridgeProbeTick.value
  return hasOrcaBridge()
})

const installed = computed(() => Boolean(snapshot.value?.installed))
const running = computed(() => Boolean(snapshot.value?.running))

const needsYouItems = computed<OrcaNeedsYouItem[]>(() => {
  if (!isDesktopBridgeAvailable.value || !snapshot.value?.running) return []
  return snapshot.value.items
})

const needsYouCount = computed(() => {
  if (!isDesktopBridgeAvailable.value || !snapshot.value?.running) return 0
  return Math.max(0, snapshot.value.needsYouCount)
})

const bots = computed<OrcaBotRuntime[]>(() => {
  if (!isDesktopBridgeAvailable.value || !snapshot.value?.running) return []
  return snapshot.value.bots
})

const workingCount = computed(() => {
  if (!isDesktopBridgeAvailable.value || !snapshot.value?.running) return 0
  return Math.max(0, snapshot.value.workingCount)
})

const unreadBotsCount = computed(() =>
  bots.value.filter((bot) => bot.unread).length,
)

/**
 * 全局共享 Orca 状态中心 Composable（单数据源零重复请求）。
 * 统一接管 window.waoOrcaBridge 与 wao-orca-updated / wao-orca-needs-you-updated 事件监听与防抖刷新。
 */
export function useOrcaHub() {
  bridgeProbeTick.value++

  onMounted(() => {
    bridgeProbeTick.value++
    activeConsumers++
    attachGlobalListeners()
    if (hasOrcaBridge() && !snapshot.value) {
      void refreshInternal({ forceRefresh: false, includeWorktrees: false })
    }
  })

  onBeforeUnmount(() => {
    activeConsumers = Math.max(0, activeConsumers - 1)
    if (activeConsumers === 0) {
      detachGlobalListeners()
    }
  })

  return {
    isDesktopBridgeAvailable,
    snapshot,
    installed,
    running,
    needsYouCount,
    needsYouItems,
    workingCount,
    bots,
    unreadBotsCount,
    loading,
    error,
    refresh: refreshInternal,
    openBot: openBotInternal,
    triggerNeedsYou: triggerNeedsYouInternal,
    getItemDetail: getItemDetailInternal,
  }
}

/** 仅用于 Vitest 隔离清理单例状态。 */
export function __resetOrcaHubForTest() {
  detachGlobalListeners()
  activeConsumers = 0
  inFlightRefresh = null
  snapshot.value = null
  loading.value = false
  error.value = ''
  bridgeProbeTick.value++
}
