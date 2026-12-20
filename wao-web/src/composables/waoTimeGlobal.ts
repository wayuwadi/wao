import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  formatWaoTimeRange,
  isWaoTimeActive,
  waoTimeWindowKey,
  type HomeWaoTimeSettings,
} from '@/components/home/waoTime'
import {
  applyExternalThemeSync,
  onExplicitThemeSet,
  setCyberThemeActive,
  useTheme,
  type ThemeMode,
  type ThemeSurface,
} from '@/composables/theme'
import { toast } from '@/composables/toast'
import { usePreferenceStore } from '@/stores/preferences'
import { useSessionStore } from '@/stores/session'
import type { DesktopAppearancePayload, WaoTimeManualOverride } from '@/utils/desktopHost'

const OVERRIDE_KEY = 'wao-time-override-v1'
const NOTIFIED_KEY = 'wao-time-notified-v1'
const CHANNEL_NAME = 'wao-time-appearance-v1'
const ENTRY_AURA_MS = 1200

const senderId =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `tab-${Math.random().toString(36).slice(2)}`

function loadSessionOverride(): WaoTimeManualOverride | null {
  if (typeof sessionStorage === 'undefined') return null
  try {
    const raw = sessionStorage.getItem(OVERRIDE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<WaoTimeManualOverride>
    if (parsed?.mode !== 'force-on' && parsed?.mode !== 'force-off') return null
    return {
      mode: parsed.mode,
      ...(typeof parsed.windowKey === 'string' && parsed.windowKey
        ? { windowKey: parsed.windowKey }
        : {}),
    }
  } catch {
    return null
  }
}

function saveSessionOverride(value: WaoTimeManualOverride | null) {
  if (typeof sessionStorage === 'undefined') return
  try {
    if (!value) sessionStorage.removeItem(OVERRIDE_KEY)
    else sessionStorage.setItem(OVERRIDE_KEY, JSON.stringify(value))
  } catch {
    /* 会话存储不可用时仅保留内存状态。 */
  }
}

function readNotifiedKey(): string {
  if (typeof sessionStorage === 'undefined') return ''
  try {
    return sessionStorage.getItem(NOTIFIED_KEY) ?? ''
  } catch {
    return ''
  }
}

function writeNotifiedKey(value: string) {
  if (typeof sessionStorage === 'undefined') return
  try {
    sessionStorage.setItem(NOTIFIED_KEY, value)
  } catch {
    /* ignore */
  }
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function readInitialAppearanceOverride(): WaoTimeManualOverride | null {
  if (typeof window === 'undefined') return null
  const seed = (window as Window & { __WAO_INITIAL_APPEARANCE__?: DesktopAppearancePayload })
    .__WAO_INITIAL_APPEARANCE__
  if (!seed?.manualOverride) return null
  if (seed.manualOverride.mode !== 'force-on' && seed.manualOverride.mode !== 'force-off') {
    return null
  }
  return {
    mode: seed.manualOverride.mode,
    ...(typeof seed.manualOverride.windowKey === 'string' && seed.manualOverride.windowKey
      ? { windowKey: seed.manualOverride.windowKey }
      : {}),
  }
}

function isBridgeChatWindow(): boolean {
  return typeof window !== 'undefined' && window.location?.protocol === 'waochat:'
}

function isDetachedChatWindow(): boolean {
  if (typeof window === 'undefined') return false
  return (
    window.location?.protocol === 'waochat:' ||
    window.location?.pathname === '/communication/window'
  )
}

function sameOverride(a: WaoTimeManualOverride | null, b: WaoTimeManualOverride | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.mode === b.mode && (a.windowKey ?? '') === (b.windowKey ?? '')
}

// 模块级单例状态
const now = ref(new Date())
const manualOverride = ref<WaoTimeManualOverride | null>(
  readInitialAppearanceOverride() ?? loadSessionOverride(),
)
const routeIsolated = ref(false)
const entryAuraActive = ref(false)

let clockTimer: ReturnType<typeof setTimeout> | undefined
let auraTimer: ReturnType<typeof setTimeout> | undefined
let clockConsumers = 0
let rootHostConsumers = 0
let initialized = false
let suppressBroadcast = false
let channel: BroadcastChannel | undefined
let stopExplicitTheme: (() => void) | undefined
let stopStoreWatches: Array<() => void> = []
let lastAppearanceSignature = ''
let boundPreferenceStore: ReturnType<typeof usePreferenceStore> | null = null
let boundSessionStore: ReturnType<typeof useSessionStore> | null = null

function syncClock() {
  if (clockTimer !== undefined) {
    clearTimeout(clockTimer)
    clockTimer = undefined
  }
  if (clockConsumers <= 0) return
  if (typeof document !== 'undefined' && document.hidden) return
  const current = new Date()
  now.value = current
  const period = 60_000
  clockTimer = setTimeout(syncClock, period - (current.getTime() % period))
}

function stopClock() {
  if (clockTimer !== undefined) {
    clearTimeout(clockTimer)
    clockTimer = undefined
  }
}

function stopAura() {
  if (auraTimer !== undefined) {
    clearTimeout(auraTimer)
    auraTimer = undefined
  }
  entryAuraActive.value = false
}

function triggerEntryAura() {
  if (prefersReducedMotion()) return
  stopAura()
  entryAuraActive.value = true
  auraTimer = setTimeout(() => {
    entryAuraActive.value = false
    auraTimer = undefined
  }, ENTRY_AURA_MS)
}

function currentSettings(): HomeWaoTimeSettings {
  return usePreferenceStore().homeWaoTime
}

function currentScheduled(): boolean {
  return isWaoTimeActive(currentSettings(), now.value)
}

function computeWindowKey(): string {
  const settings = currentSettings()
  return isWaoTimeActive(settings, now.value) ? waoTimeWindowKey(settings, now.value) : ''
}

function computeHomeActive(): boolean {
  if (manualOverride.value?.mode === 'force-on') return true
  if (manualOverride.value?.mode === 'force-off') return false
  return currentScheduled()
}

function computeGlobalCyberActive(): boolean {
  if (routeIsolated.value) return false
  if (manualOverride.value?.mode === 'force-on') return true
  if (manualOverride.value?.mode === 'force-off') return false
  const settings = currentSettings()
  return settings.globalCyber && isWaoTimeActive(settings, now.value)
}

function buildAppearancePayload(): DesktopAppearancePayload {
  const theme = useTheme()
  const cyber = computeGlobalCyberActive()
  const effectiveTheme: 'light' | 'dark' = cyber ? 'dark' : theme.baseEffective.value
  const bgHex = cyber
    ? '#090e1d'
    : effectiveTheme === 'dark'
      ? '#191919'
      : theme.surface.value === 'mist'
        ? '#f6f8fa'
        : '#ffffff'
  const titlebarHex = cyber ? '#0b1226' : effectiveTheme === 'dark' ? '#1d1d1d' : ''
  return {
    theme: effectiveTheme,
    waoTimeCyber: cyber,
    themeMode: theme.mode.value,
    surface: theme.surface.value,
    manualOverride: manualOverride.value ? { ...manualOverride.value } : null,
    bgHex,
    titlebarHex,
  }
}

function syncNativeAndBroadcast(options?: { propagate?: boolean; force?: boolean }) {
  if (typeof window === 'undefined') return
  const payload = buildAppearancePayload()
  const signature = JSON.stringify({
    theme: payload.theme,
    waoTimeCyber: payload.waoTimeCyber,
    themeMode: payload.themeMode,
    surface: payload.surface,
    manualOverride: payload.manualOverride,
  })
  const changed = signature !== lastAppearanceSignature
  if (!changed && !options?.force && !options?.propagate) return
  lastAppearanceSignature = signature

  if (options?.propagate && channel && !suppressBroadcast) {
    try {
      channel.postMessage({
        type: 'appearance',
        senderId,
        payload,
        homeWaoTime: currentSettings(),
      })
    } catch {
      /* ignore */
    }
  }

  if (isBridgeChatWindow()) {
    void window.waoChatSyncAppearance?.({ ...payload, propagate: Boolean(options?.propagate) })
    return
  }

  if (!isDetachedChatWindow()) {
    void window.waoDesktop?.syncAppearance?.(payload)
  } else if (options?.propagate) {
    void window.waoDesktop?.syncAppearance?.(payload)
  }
}

function reconcileThemeAndNotify(options?: { propagate?: boolean; allowNotify?: boolean }) {
  const settings = currentSettings()
  const scheduled = isWaoTimeActive(settings, now.value)
  const windowKey = scheduled ? waoTimeWindowKey(settings, now.value) : ''

  // 当定时窗口结束或进入新的跨日窗口时，自动清除旧的 force-off 覆盖。
  if (
    manualOverride.value?.mode === 'force-off' &&
    manualOverride.value.windowKey &&
    manualOverride.value.windowKey !== windowKey
  ) {
    manualOverride.value = null
    saveSessionOverride(null)
  }

  const nextCyber = computeGlobalCyberActive()
  setCyberThemeActive(nextCyber)

  const allowNotify = options?.allowNotify !== false && rootHostConsumers > 0
  if (
    allowNotify &&
    nextCyber &&
    !manualOverride.value &&
    scheduled &&
    windowKey &&
    !routeIsolated.value
  ) {
    const memberId = boundSessionStore?.currentUser.id || 'local'
    const token = `${memberId}:${windowKey}`
    if (readNotifiedKey() !== token) {
      writeNotifiedKey(token)
      triggerEntryAura()
      toast(
        `已进入娃与娃Time（${formatWaoTimeRange(settings)}），切换到夜幕赛博模式`,
        'ri-sparkling-2-line',
        {
          key: 'wao-time-enter',
          duration: 5000,
          action: {
            label: '暂回日间',
            run: () => pauseCurrentWindow(),
          },
        },
      )
    }
  }

  syncNativeAndBroadcast({ propagate: options?.propagate })
}

function applyIncomingAppearance(data: Partial<DesktopAppearancePayload> | null | undefined) {
  if (!data || typeof data !== 'object') return
  suppressBroadcast = true
  try {
    const nextOverride =
      data.manualOverride === null
        ? null
        : data.manualOverride &&
            (data.manualOverride.mode === 'force-on' || data.manualOverride.mode === 'force-off')
          ? {
              mode: data.manualOverride.mode,
              ...(typeof data.manualOverride.windowKey === 'string' && data.manualOverride.windowKey
                ? { windowKey: data.manualOverride.windowKey }
                : {}),
            }
          : undefined
    if (nextOverride !== undefined && !sameOverride(manualOverride.value, nextOverride)) {
      manualOverride.value = nextOverride
      saveSessionOverride(nextOverride)
    }
    if (data.themeMode || data.surface) {
      applyExternalThemeSync(data.themeMode as ThemeMode | undefined, data.surface as ThemeSurface | undefined)
    }
    reconcileThemeAndNotify({ propagate: false, allowNotify: false })
  } finally {
    suppressBroadcast = false
  }
}

function onBridgeAppearanceEvent(event: Event) {
  const detail = (event as CustomEvent<Partial<DesktopAppearancePayload> | undefined>).detail
  applyIncomingAppearance(detail)
}

function onStorageEvent(event: StorageEvent) {
  if (event.key === 'wao-theme-mode-v1' && event.newValue) {
    if (event.newValue === 'light' || event.newValue === 'dark' || event.newValue === 'system') {
      applyExternalThemeSync(event.newValue)
      reconcileThemeAndNotify({ propagate: false, allowNotify: false })
    }
  } else if (event.key === 'wao-theme-surface' && event.newValue) {
    if (event.newValue === 'mist' || event.newValue === 'neutral') {
      applyExternalThemeSync(undefined, event.newValue)
      reconcileThemeAndNotify({ propagate: false, allowNotify: false })
    }
  }
}

function ensureInitialized() {
  const preferences = usePreferenceStore()
  const session = useSessionStore()
  if (initialized && boundPreferenceStore === preferences && boundSessionStore === session) return

  // 若测试替换了 Pinia 实例，重置旧监听后再绑定到当前活跃 Store。
  for (const stop of stopStoreWatches) stop()
  stopStoreWatches = []
  stopExplicitTheme?.()

  boundPreferenceStore = preferences
  boundSessionStore = session

  stopStoreWatches.push(
    watch(
      () => [
        preferences.homeWaoTime.enabled,
        preferences.homeWaoTime.globalCyber,
        preferences.homeWaoTime.startMinute,
        preferences.homeWaoTime.endMinute,
      ],
      (next, prev) => {
        if (prev && next.some((value, idx) => value !== prev[idx])) {
          manualOverride.value = null
          saveSessionOverride(null)
          now.value = new Date()
          reconcileThemeAndNotify({ propagate: !suppressBroadcast, allowNotify: false })
        } else {
          reconcileThemeAndNotify({ propagate: false })
        }
      },
      { flush: 'sync' },
    ),
  )

  stopStoreWatches.push(
    watch(now, () => {
      reconcileThemeAndNotify({ propagate: false })
    }, { flush: 'sync' }),
  )

  stopStoreWatches.push(
    watch(routeIsolated, () => {
      reconcileThemeAndNotify({ propagate: false, allowNotify: true })
    }, { flush: 'sync' }),
  )

  stopStoreWatches.push(
    watch(
      () => session.currentUser.id,
      () => {
        reconcileThemeAndNotify({ propagate: false })
      },
      { flush: 'sync' },
    ),
  )

  stopExplicitTheme = onExplicitThemeSet(() => {
    if (computeGlobalCyberActive()) {
      const windowKey = computeWindowKey()
      manualOverride.value = { mode: 'force-off', ...(windowKey ? { windowKey } : {}) }
      saveSessionOverride(manualOverride.value)
      reconcileThemeAndNotify({ propagate: true, allowNotify: false })
      toast('已切换为常规主题，今晚暂不启用娃与娃Time', 'ri-palette-line', {
        key: 'wao-time-paused-by-theme',
        duration: 4000,
      })
    } else {
      syncNativeAndBroadcast({ propagate: true, force: true })
    }
  })

  if (!initialized && typeof window !== 'undefined') {
    window.addEventListener('wao-appearance-sync', onBridgeAppearanceEvent)
    window.addEventListener('storage', onStorageEvent)
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(CHANNEL_NAME)
        channel.onmessage = ({ data }) => {
          if (!data || data.senderId === senderId || data.type !== 'appearance') return
          applyIncomingAppearance(data.payload)
        }
      } catch {
        channel = undefined
      }
    }
  }

  initialized = true
  reconcileThemeAndNotify({ propagate: false })
}

export function setWaoTimeIsolated(isolated: boolean) {
  routeIsolated.value = isolated
  if (initialized) {
    reconcileThemeAndNotify({ propagate: false, allowNotify: !isolated })
  }
}

export function previewCyber() {
  ensureInitialized()
  manualOverride.value = { mode: 'force-on' }
  saveSessionOverride(manualOverride.value)
  reconcileThemeAndNotify({ propagate: true, allowNotify: false })
}

export function pauseCurrentWindow() {
  ensureInitialized()
  const windowKey = computeWindowKey()
  manualOverride.value = { mode: 'force-off', ...(windowKey ? { windowKey } : {}) }
  saveSessionOverride(manualOverride.value)
  reconcileThemeAndNotify({ propagate: true, allowNotify: false })
}

export function clearWaoTimeOverride() {
  ensureInitialized()
  manualOverride.value = null
  saveSessionOverride(null)
  reconcileThemeAndNotify({ propagate: true, allowNotify: false })
}

export function toggleWaoTimePreview() {
  ensureInitialized()
  if (computeHomeActive()) {
    const windowKey = computeWindowKey()
    manualOverride.value = { mode: 'force-off', ...(windowKey ? { windowKey } : {}) }
  } else {
    manualOverride.value = { mode: 'force-on' }
  }
  saveSessionOverride(manualOverride.value)
  reconcileThemeAndNotify({ propagate: true, allowNotify: false })
}

export function useWaoTimeGlobal(options?: { rootHost?: boolean }) {
  if (clockConsumers === 0) {
    now.value = new Date()
  }
  ensureInitialized()
  const preferences = usePreferenceStore()
  const settings = computed(() => preferences.homeWaoTime)
  const scheduledActive = computed(() => isWaoTimeActive(settings.value, now.value))
  const windowKey = computed(() =>
    scheduledActive.value ? waoTimeWindowKey(settings.value, now.value) : '',
  )
  const homeActive = computed(() => {
    if (manualOverride.value?.mode === 'force-on') return true
    if (manualOverride.value?.mode === 'force-off') return false
    return scheduledActive.value
  })
  const globalCyberActive = computed(() => {
    if (routeIsolated.value) return false
    if (manualOverride.value?.mode === 'force-on') return true
    if (manualOverride.value?.mode === 'force-off') return false
    return settings.value.globalCyber && scheduledActive.value
  })
  const rangeLabel = computed(() => formatWaoTimeRange(settings.value))
  const statusKind = computed<'preview' | 'cyber' | 'paused' | 'home-only' | 'idle' | 'off'>(() => {
    if (manualOverride.value?.mode === 'force-on') return 'preview'
    if (!settings.value.enabled) return 'off'
    if (manualOverride.value?.mode === 'force-off' && scheduledActive.value) return 'paused'
    if (scheduledActive.value && settings.value.globalCyber) return 'cyber'
    if (scheduledActive.value) return 'home-only'
    return 'idle'
  })
  const statusSummary = computed(() => {
    switch (statusKind.value) {
      case 'preview':
        return '正在预览夜幕赛博模式'
      case 'cyber':
        return `${rangeLabel.value} 自动生效中`
      case 'paused':
        return '今晚已临时切回常规主题'
      case 'home-only':
        return `${rangeLabel.value} 仅首页生效`
      case 'off':
        return '定时切换已关闭'
      default:
        return `每日 ${rangeLabel.value} 自动切入`
    }
  })

  const onVisibilityOrFocus = () => syncClock()

  onMounted(() => {
    now.value = new Date()
    if (options?.rootHost) rootHostConsumers += 1
    clockConsumers += 1
    if (clockConsumers === 1) {
      window.addEventListener('focus', onVisibilityOrFocus)
      document.addEventListener('visibilitychange', onVisibilityOrFocus)
    }
    syncClock()
    reconcileThemeAndNotify({ propagate: false, allowNotify: Boolean(options?.rootHost) })
  })

  onBeforeUnmount(() => {
    if (options?.rootHost) rootHostConsumers = Math.max(0, rootHostConsumers - 1)
    clockConsumers = Math.max(0, clockConsumers - 1)
    if (clockConsumers === 0) {
      stopClock()
      window.removeEventListener('focus', onVisibilityOrFocus)
      document.removeEventListener('visibilitychange', onVisibilityOrFocus)
    }
  })

  return {
    now,
    settings,
    scheduledActive,
    windowKey,
    manualOverride,
    homeActive,
    globalCyberActive,
    routeIsolated,
    entryAuraActive,
    rangeLabel,
    statusKind,
    statusSummary,
    previewCyber,
    pauseCurrentWindow,
    clearOverride: clearWaoTimeOverride,
    togglePreview: toggleWaoTimePreview,
  }
}

export function resetWaoTimeGlobalForTest() {
  stopClock()
  stopAura()
  for (const stop of stopStoreWatches) stop()
  stopStoreWatches = []
  stopExplicitTheme?.()
  stopExplicitTheme = undefined
  if (typeof window !== 'undefined') {
    window.removeEventListener('wao-appearance-sync', onBridgeAppearanceEvent)
    window.removeEventListener('storage', onStorageEvent)
  }
  channel?.close()
  channel = undefined
  initialized = false
  suppressBroadcast = false
  lastAppearanceSignature = ''
  clockConsumers = 0
  rootHostConsumers = 0
  boundPreferenceStore = null
  boundSessionStore = null
  manualOverride.value = null
  routeIsolated.value = false
  now.value = new Date()
  setCyberThemeActive(false)
}
