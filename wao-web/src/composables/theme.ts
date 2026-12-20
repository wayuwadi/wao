import { computed, ref, watch } from 'vue'

export type ThemeMode = 'light' | 'dark' | 'system'
export type ThemeSurface = 'mist' | 'neutral'

const THEME_KEY = 'wao-theme-mode-v1'
const SURFACE_KEY = 'wao-theme-surface'

function readSystemDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

function loadMode(): ThemeMode {
  try {
    const raw = localStorage.getItem(THEME_KEY)
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw
  } catch {
    /* ignore */
  }
  return 'system'
}

function saveMode(next: ThemeMode) {
  try {
    localStorage.setItem(THEME_KEY, next)
  } catch {
    /* ignore */
  }
}

function loadSurface(): ThemeSurface {
  try {
    if (localStorage.getItem(SURFACE_KEY) === 'neutral') return 'neutral'
  } catch {
    /* Use default. */
  }
  return 'mist'
}

function readInitialCyber(): boolean {
  if (typeof window === 'undefined') return false
  const seed = (window as Window & { __WAO_INITIAL_APPEARANCE__?: { waoTimeCyber?: unknown } })
    .__WAO_INITIAL_APPEARANCE__
  return seed?.waoTimeCyber === true
}

const mode = ref<ThemeMode>(loadMode())
const surface = ref<ThemeSurface>(loadSurface())
const systemDark = ref<boolean>(readSystemDark())
const cyberActive = ref<boolean>(readInitialCyber())

const baseEffective = computed<'light' | 'dark'>(() =>
  mode.value !== 'system' ? mode.value : systemDark.value ? 'dark' : 'light',
)

/** 当前实际生效的主题（system 已解析为 light/dark；赛博模式生效时基线为 dark，不覆写用户偏好）。 */
const effective = ref<'light' | 'dark'>(cyberActive.value ? 'dark' : baseEffective.value)

function applyTheme() {
  const next: 'light' | 'dark' = cyberActive.value ? 'dark' : baseEffective.value
  effective.value = next
  if (typeof document === 'undefined') return
  document.documentElement.dataset.theme = next
  document.documentElement.style.colorScheme = next
  if (cyberActive.value) {
    document.documentElement.dataset.waoTime = 'cyber'
  } else {
    delete document.documentElement.dataset.waoTime
  }
}

let suppressingExternalNotify = false
const explicitThemeListeners = new Set<(next: ThemeMode) => void>()

export function onExplicitThemeSet(listener: (next: ThemeMode) => void): () => void {
  explicitThemeListeners.add(listener)
  return () => {
    explicitThemeListeners.delete(listener)
  }
}

export function setCyberThemeActive(active: boolean) {
  if (cyberActive.value === active) {
    applyTheme()
    return
  }
  cyberActive.value = active
  applyTheme()
}

/** 供跨窗外观同步更新本机主题模式/底色，不触发显式用户切换回调。 */
export function applyExternalThemeSync(nextMode?: ThemeMode, nextSurface?: ThemeSurface) {
  suppressingExternalNotify = true
  try {
    if (nextMode && (nextMode === 'light' || nextMode === 'dark' || nextMode === 'system')) {
      mode.value = nextMode
    }
    if (nextSurface && (nextSurface === 'mist' || nextSurface === 'neutral')) {
      surface.value = nextSurface
    }
    applyTheme()
  } finally {
    suppressingExternalNotify = false
  }
}

watch(
  mode,
  (next) => {
    saveMode(next)
    applyTheme()
  },
  { immediate: true },
)

watch(
  surface,
  (value) => {
    if (typeof document !== 'undefined') document.documentElement.dataset.surface = value
    try {
      localStorage.setItem(SURFACE_KEY, value)
    } catch {
      /* Session only. */
    }
  },
  { immediate: true },
)

/** 监听系统主题变化，当 mode 为 system 时自动切换。 */
if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  media.addEventListener?.('change', () => {
    systemDark.value = media.matches
    applyTheme()
  })
}

export function useTheme() {
  function setTheme(next: ThemeMode) {
    mode.value = next
    saveMode(next)
    applyTheme()
    if (!suppressingExternalNotify) {
      for (const listener of explicitThemeListeners) listener(next)
    }
  }

  function toggleTheme() {
    const order: ThemeMode[] = ['light', 'dark', 'system']
    const idx = order.indexOf(mode.value)
    const next = order[(idx + 1) % order.length] ?? 'system'
    setTheme(next)
  }

  return {
    mode,
    effective,
    baseEffective,
    surface,
    cyberActive,
    setTheme,
    toggleTheme,
  }
}
