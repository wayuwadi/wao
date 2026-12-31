// The capture windows must not load account stores, networking or the workspace UI.
import { createApp, nextTick } from 'vue'
import { protectUiWindow } from './mac/uiWindows'
import { getCurrentWindow, LogicalSize, LogicalPosition } from '@tauri-apps/api/window'
import { invoke } from '@tauri-apps/api/core'

export const CUSTOM_UNDO_SELECTOR = '.ProseMirror, .excalidraw, [data-wao-custom-undo]:not([data-wao-custom-undo="false"])'
const NATIVE_INPUT_SELECTOR = 'input, textarea, select'
const CUSTOM_UNDO_TRACKER_KEY = '__waoCustomUndoTrackerDispose'

function resolveActiveElement(doc) {
  let active = doc?.activeElement ?? null
  while (active && active.shadowRoot && active.shadowRoot.activeElement) {
    active = active.shadowRoot.activeElement
  }
  return active
}

export function isCustomUndoElement(element) {
  if (!element || typeof element.matches !== 'function' || typeof element.closest !== 'function') {
    return false
  }
  if (element.isConnected === false) return false
  if (element.closest('[inert]')) return false
  if (element.matches(NATIVE_INPUT_SELECTOR)) return false
  return Boolean(element.closest(CUSTOM_UNDO_SELECTOR))
}

function isCustomUndoIframe(element) {
  return Boolean(element && element.tagName === 'IFRAME' && isCustomUndoElement(element))
}

export function postCustomUndoFocus(focused, win = window) {
  const value = Boolean(focused)
  try {
    win?.webkit?.messageHandlers?.waoCustomUndoFocus?.postMessage(value)
  } catch {
    /* ignore native bridge errors outside macOS WKWebView */
  }
}

export function installCustomUndoFocusTracker({ win = window, doc = document, post } = {}) {
  if (!win || !doc) return () => {}
  const emit = typeof post === 'function' ? post : focused => postCustomUndoFocus(focused, win)
  let disposed = false
  let windowFocused = typeof doc.hasFocus === 'function' ? doc.hasFocus() : true
  let lastReported = false
  let pendingSync = false
  let pendingForce = false

  const report = (focused, force = false) => {
    const next = Boolean(focused)
    if (!force && lastReported === next) return
    lastReported = next
    emit(next)
  }

  const syncFromActive = (force = false) => {
    if (disposed) return
    if (doc.visibilityState === 'hidden') {
      report(false, force)
      return
    }
    const active = resolveActiveElement(doc)
    if (!windowFocused) {
      report(isCustomUndoIframe(active), force)
      return
    }
    report(isCustomUndoElement(active), force)
  }

  const scheduleSync = (force = false) => {
    pendingForce = pendingForce || force
    if (pendingSync) return
    pendingSync = true
    queueMicrotask(() => {
      const shouldForce = pendingForce
      pendingSync = false
      pendingForce = false
      if (disposed) return
      syncFromActive(shouldForce)
    })
  }

  const onFocusIn = (event) => {
    windowFocused = true
    if (doc.visibilityState === 'hidden') {
      report(false)
      return
    }
    const active = resolveActiveElement(doc)
    const candidate = active && active !== doc.body && active !== doc.documentElement
      ? active
      : (event?.target ?? active)
    report(isCustomUndoElement(candidate))
  }

  const onFocusOut = (event) => {
    if (doc.visibilityState === 'hidden') {
      report(false)
      return
    }
    if (!windowFocused) {
      report(isCustomUndoIframe(resolveActiveElement(doc)))
      return
    }
    const related = event?.relatedTarget
    if (related && typeof related.matches === 'function') {
      report(isCustomUndoElement(related))
    } else if (isCustomUndoIframe(resolveActiveElement(doc))) {
      report(true)
    } else {
      report(false)
    }
    scheduleSync(false)
  }

  const onWindowBlur = () => {
    windowFocused = false
    if (doc.visibilityState !== 'hidden' && isCustomUndoIframe(resolveActiveElement(doc))) {
      report(true)
      return
    }
    report(false)
  }

  const onWindowFocus = () => {
    windowFocused = true
    syncFromActive(true)
  }

  const onResync = () => {
    windowFocused = true
    syncFromActive(true)
    scheduleSync(true)
  }

  const onNoteHide = () => {
    windowFocused = false
    report(false)
  }

  const onVisibilityChange = () => {
    if (doc.visibilityState === 'hidden') {
      report(false)
    } else {
      syncFromActive(true)
    }
  }

  const onPageHide = () => {
    windowFocused = false
    report(false)
  }

  const onSelectionChange = () => {
    if (lastReported) {
      syncFromActive(false)
    }
  }

  doc.addEventListener('focusin', onFocusIn, true)
  doc.addEventListener('focusout', onFocusOut, true)
  doc.addEventListener('visibilitychange', onVisibilityChange)
  doc.addEventListener('selectionchange', onSelectionChange)
  win.addEventListener('blur', onWindowBlur)
  win.addEventListener('focus', onWindowFocus)
  win.addEventListener('pagehide', onPageHide)
  win.addEventListener('wao-custom-undo-resync', onResync)
  win.addEventListener('wao-note-focus', onResync)
  win.addEventListener('wao-note-hide', onNoteHide)

  syncFromActive(false)

  return () => {
    if (disposed) return
    disposed = true
    doc.removeEventListener('focusin', onFocusIn, true)
    doc.removeEventListener('focusout', onFocusOut, true)
    doc.removeEventListener('visibilitychange', onVisibilityChange)
    doc.removeEventListener('selectionchange', onSelectionChange)
    win.removeEventListener('blur', onWindowBlur)
    win.removeEventListener('focus', onWindowFocus)
    win.removeEventListener('pagehide', onPageHide)
    win.removeEventListener('wao-custom-undo-resync', onResync)
    win.removeEventListener('wao-note-focus', onResync)
    win.removeEventListener('wao-note-hide', onNoteHide)
    if (lastReported) {
      lastReported = false
      emit(false)
    }
  }
}

export function ensureCustomUndoFocusTracker(win = window, doc = document) {
  if (!win || !doc) return () => {}
  if (typeof win[CUSTOM_UNDO_TRACKER_KEY] === 'function') {
    return win[CUSTOM_UNDO_TRACKER_KEY]
  }
  win.waoCustomUndoFocus = focused => postCustomUndoFocus(focused, win)
  const dispose = installCustomUndoFocusTracker({
    win,
    doc,
    post: focused => postCustomUndoFocus(focused, win),
  })
  const wrappedDispose = () => {
    dispose()
    if (win[CUSTOM_UNDO_TRACKER_KEY] === wrappedDispose) {
      delete win[CUSTOM_UNDO_TRACKER_KEY]
    }
  }
  win[CUSTOM_UNDO_TRACKER_KEY] = wrappedDispose
  return wrappedDispose
}

export function resolveLookupTheme(storage, prefersDark = false) {
  let mode = null
  try {
    mode = storage?.getItem?.('wao-theme-mode-v1') ?? null
  } catch {
    mode = null
  }
  if (mode === 'dark' || mode === 'light') return mode
  if (mode === 'system') return prefersDark ? 'dark' : 'light'
  try {
    const legacy = storage?.getItem?.('wao-theme') ?? null
    if (legacy === 'dark' || legacy === 'light') return legacy
  } catch {
    /* ignore */
  }
  return prefersDark ? 'dark' : 'light'
}

export function installLookupThemeSync({ win = window, doc = document, storage } = {}) {
  if (!win || !doc) return () => {}
  let resolvedStorage = storage
  if (resolvedStorage === undefined) {
    try {
      resolvedStorage = win.localStorage
    } catch {
      resolvedStorage = null
    }
  }
  const darkMedia =
    typeof win.matchMedia === 'function' ? win.matchMedia('(prefers-color-scheme: dark)') : null
  const apply = () => {
    const theme = resolveLookupTheme(resolvedStorage, Boolean(darkMedia?.matches))
    const root = doc.documentElement
    root?.setAttribute?.('data-wao-theme', theme)
    root?.setAttribute?.('data-theme', theme)
    if (root?.style) root.style.colorScheme = theme
  }
  const onStorage = (event) => {
    if (!event?.key || event.key === 'wao-theme-mode-v1' || event.key === 'wao-theme') {
      apply()
    }
  }
  const dispose = () => {
    win.removeEventListener('storage', onStorage)
    darkMedia?.removeEventListener?.('change', apply)
    win.removeEventListener('pagehide', dispose)
  }
  apply()
  win.addEventListener('storage', onStorage)
  darkMedia?.addEventListener?.('change', apply)
  win.addEventListener('pagehide', dispose, { once: true })
  return dispose
}

export function createLookupWindowProps({ win = getCurrentWindow(), call = invoke } = {}) {
  return {
    read: () => call('lookup_input'),
    close: () => win.close(),
    pin: value => win.setAlwaysOnTop(value),
    openPanel: (text, closeSelf) => call('lookup_open_panel', { text, closeSelf }),
    initialPinned: true,
  }
}

export function createQuickNoteBridgeProps({ call = invoke } = {}) {
  return {
    control: action => call('quick_note_control', { action }),
    openNotes: closeSelf => call('quick_note_open_notes', { closeSelf: Boolean(closeSelf) }),
  }
}

if (!globalThis.__WAO_SKIP_DESKTOP_ENTRY_BOOT__) {
// Suppress WebKit's menu even when a control stops bubbling. Keep dispatching
// the event so the workspace and editors can still show their own actions.
window.addEventListener('contextmenu', event => event.preventDefault(), true)
ensureCustomUndoFocusTracker()

const params = new URLSearchParams(location.search)

if (params.has('drawingWindow') && location.protocol !== 'waochat:' && getCurrentWindow().label.startsWith('drawing-')) {
  const label = getCurrentWindow().label
  const token = label.slice(-36)
  let earlyDock = false
  const onEarlyDock = () => { earlyDock = true }
  window.addEventListener('wao-dock-drawings', onEarlyDock)
  window.waoDesktop = {}
  window.waoDrawingFocus = focused => window.webkit?.messageHandlers?.waoDrawingFocus?.postMessage(focused)
  void import('../../wao-web/src/components/drawings/drawingWindowEntry').then(({ mountDrawingWindow }) =>
    mountDrawingWindow(token, save => protectUiWindow(label, save))
  ).then(() => {
    window.removeEventListener('wao-dock-drawings', onEarlyDock)
    if (earlyDock) window.dispatchEvent(new Event('wao-dock-drawings'))
  }).catch(() => {
    window.removeEventListener('wao-dock-drawings', onEarlyDock)
    const channel = new BroadcastChannel('wao-drawings-' + token)
    channel.postMessage({ type: 'failed' })
    channel.close()
    void getCurrentWindow().destroy().catch(() => {})
  })
} else if (params.has('floatingModuleWindow') && location.protocol !== 'waochat:' && getCurrentWindow().label.startsWith('floating-')) {
  const label = getCurrentWindow().label
  const token = label.slice(-36)
  const rawModule = params.get('module')
  const moduleId = rawModule === 'todo' || rawModule === 'calendar' || rawModule === 'vault' ? rawModule : ''
  if (!moduleId) {
    void getCurrentWindow().destroy().catch(() => {})
  } else {
    void import('../../wao-web/src/components/floating/floatingModuleEntry').then(({ mountFloatingModuleWindow }) =>
      mountFloatingModuleWindow(moduleId, token, save => protectUiWindow(label, save))
    ).catch(() => {
      const channel = new BroadcastChannel(`wao-floating-${moduleId}-${token}`)
      channel.postMessage({ type: 'failed' })
      channel.close()
      void getCurrentWindow().destroy().catch(() => {})
    })
  }
} else if (params.has('quickNoteWindow') && location.protocol !== 'waochat:' && getCurrentWindow().label.startsWith('quick-note-')) {
  const label = getCurrentWindow().label
  const { control, openNotes } = createQuickNoteBridgeProps({ call: invoke })
  // Even a failed load must acknowledge lock and update requests.
  let prepareNote = async () => true
  protectUiWindow(label, upgrade => prepareNote(upgrade))
  void import('../../wao-web/src/components/notes/quickNoteEntry').then(({ mountQuickNote }) =>
    mountQuickNote(label.slice(-36), control, save => { prepareNote = save }, openNotes)
  ).catch(async () => {
    const retry = document.createElement('button')
    retry.textContent = '暂时无法打开小记，点击重试'
    retry.onclick = () => location.reload()
    document.getElementById('app').replaceChildren(retry)
    await control('ready')
  })
} else if (params.has('lookupWindow') && location.protocol !== 'waochat:' && getCurrentWindow().label.startsWith('lookup-')) {
  void (async () => {
    const [, , { default: LookupWindow }, { default: LookupWindowHost }] = await Promise.all([
      import('../../wao-web/src/styles/tokens.css'),
      import('../../wao-web/node_modules/remixicon/fonts/remixicon.css'),
      import('../../wao-web/src/components/lookup/LookupWindow.vue'),
      import('./mac/LookupWindowHost.vue'),
    ])
    installLookupThemeSync()
    const win = getCurrentWindow()
    const lookup = createApp(LookupWindowHost, {
      ...createLookupWindowProps({ win, call: invoke }),
      lookupComponent: LookupWindow,
    }).mount(document.getElementById('app'))
    protectUiWindow(win.label, async () => {
      const draft = lookup.upgradeDraft()
      if (draft) await invoke('lookup_save_draft', { draft })
      return true
    }, true)
  })()
} else if (params.has('orcaPickerWindow') && location.protocol !== 'waochat:' && getCurrentWindow().label.startsWith('orca-picker-')) {
  void (async () => {
    const [, , { default: OrcaNeedsYouPicker }] = await Promise.all([
      import('../../wao-web/src/styles/tokens.css'),
      import('../../wao-web/node_modules/remixicon/fonts/remixicon.css'),
      import('../../wao-web/src/components/orca/OrcaNeedsYouPicker.vue'),
    ])
    const win = getCurrentWindow()
    document.documentElement.style.background = 'transparent'
    document.body.style.margin = '0'
    document.body.style.background = 'transparent'
    document.body.style.overflow = 'hidden'
    const darkMedia = window.matchMedia?.('(prefers-color-scheme: dark)')
    const applyTheme = () => {
      const storedTheme = localStorage.getItem('wao-theme')
      const theme = storedTheme === 'dark' || (storedTheme !== 'light' && darkMedia?.matches) ? 'dark' : 'light'
      document.documentElement.setAttribute('data-wao-theme', theme)
      document.documentElement.setAttribute('data-theme', theme)
    }
    applyTheme()
    window.addEventListener('storage', applyTheme)
    window.addEventListener('wao-orca-picker-mode', applyTheme)
    window.addEventListener('wao-orca-picker-focus', applyTheme)
    darkMedia?.addEventListener?.('change', applyTheme)
    const initialState = await invoke('orca_picker_control', { action: 'state' }).catch(() => null)
    createApp(OrcaNeedsYouPicker, {
      initialMode: initialState?.mode === 'tip' ? 'tip' : 'picker',
      initialTipKind: initialState?.tipKind === 'offline' ? 'offline' : 'empty',
      initialSnapshot: initialState?.snapshot ?? null,
      getSnapshot: () => invoke('orca_picker_control', { action: 'snapshot' }),
      refresh: () => invoke('orca_picker_control', { action: 'refresh' }),
      openItem: (botId, botItem) => invoke('orca_picker_control', { action: 'open', args: { botId, botItem } }),
      hide: () => invoke('orca_picker_control', { action: 'hide' }),
      onUpdated: async handler => {
        const unlisten = await win.listen('orca-needs-you-updated', event => handler(event.payload))
        return unlisten
      },
      onModeChanged: async handler => {
        const unlisten = await win.listen('orca-picker-mode', event => {
          applyTheme()
          handler(event.payload)
        })
        return unlisten
      },
    }).mount(document.getElementById('app'))
    await nextTick()
    await invoke('orca_picker_control', { action: 'ready' })
    protectUiWindow(win.label, async () => true, true)
  })()
} else if (params.has('screenshotOverlay')) {
  void (async () => {
    const [, , compMod] = await Promise.all([
      import('../../wao-web/src/styles/tokens.css'),
      import('../../wao-web/node_modules/remixicon/fonts/remixicon.css'),
      import('../../wao-web/src/components/screenshot/ScreenshotOverlay.vue'),
    ])
    const desktopBridge = {
      onPin: async callback => {
        window.addEventListener('wao-pin-selection', callback)
        return () => window.removeEventListener('wao-pin-selection', callback)
      },
      lookup: text => invoke('screenshot_lookup', { text }),
      region: args => invoke('screenshot_region', { args }),
      library: args => invoke('screenshot_library', { args }),
      history: index => invoke('screenshot_history', { index }),
      getSession: (sessionId, displayIndex) => invoke('screenshot_session', { sessionId, displayIndex }),
      refresh: (sessionId, displayIndex, delay) => invoke('screenshot_refresh', { sessionId, displayIndex, delay }),
      hitElement: (sessionId, displayIndex, x, y) => invoke('screenshot_hit_element', { sessionId, displayIndex, x, y }),
      ocr: (pngBase64) => invoke('screenshot_ocr', { pngBase64 }),
      copyText: (text) => invoke('screenshot_copy_text', { text }),
      finish: (args) => invoke('screenshot_finish', { args }),
      cancel: (sessionId) => invoke('screenshot_cancel', { sessionId }),
      openPermissionSettings: (kind) => invoke('screenshot_open_permission_settings', { kind }),
    }
    // Do not infer session readiness from WebKit window visibility.
    // A cold WebView may finish its first navigation after the wake notification.
    const visible = new Promise(resolve => window.addEventListener('wao-shot-ready', resolve, { once: true }))
    if (!(await invoke('screenshot_ready'))) await visible
    const tool = createApp(compMod.default, { mode: 'desktop', desktopBridge }).mount(
      document.body.appendChild(document.createElement('div')),
    )
    protectUiWindow(getCurrentWindow().label, () => tool.saveForUpgrade(), true)
  })()
} else if (params.has('screenshotPin')) {
  void (async () => {
    const [, , compMod] = await Promise.all([
      import('../../wao-web/src/styles/tokens.css'),
      import('../../wao-web/node_modules/remixicon/fonts/remixicon.css'),
      import('../../wao-web/src/components/screenshot/ScreenshotPinWindow.vue'),
    ])
    const desktopBridge = {
      onChange: async f => getCurrentWindow().listen('pin-change', event => f(event.payload)),
      onLayout: async f => {
        const win = getCurrentWindow()
        const stops = await Promise.all([win.onMoved(f), win.onResized(f)])
        return () => stops.forEach(stop => stop())
      },
      getPin: (pinId) => invoke('screenshot_pin_get', { pinId }),
      runAction: (args) => invoke('screenshot_pin_action', { args }),
      copyText: (text) => invoke('screenshot_copy_text', { text }),
      setWindowSize: async (width, height, anchor) => {
        const win = getCurrentWindow()
        if (!anchor) return win.setSize(new LogicalSize(width, height))
        const [scale, pos, size] = await Promise.all([win.scaleFactor(), win.outerPosition(), win.innerSize()])
        await win.setSize(new LogicalSize(width, height))
        await win.setPosition(new LogicalPosition(
          pos.x / scale + (size.width / scale - width) * anchor.x,
          pos.y / scale + (size.height / scale - height) * anchor.y,
        ))
      },
      startDragging: () => getCurrentWindow().startDragging(),
    }
    const tool = createApp(compMod.default, { desktopBridge }).mount(
      document.body.appendChild(document.createElement('div')),
    )
    protectUiWindow(getCurrentWindow().label, () => tool.saveForUpgrade(), true)
  })()
} else {
  void import('./workspace-entry')
}
}
