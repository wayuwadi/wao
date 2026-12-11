// Install local storage before the shared router starts its first session lookup.
import { createApp } from 'vue'
import '../../wao-web/src/styles/action-icons.css'
import { applyPersonalActionIcons } from '../../wao-web/src/config/actionIcons'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { protectUiWindow } from './mac/uiWindows'
import { createWorkspaceReloader } from '../../wao-web/src/utils/workspaceReload'
import { useDataStore } from '../../wao-web/src/stores/data'
import { useSessionStore } from '../../wao-web/src/stores/session'
import { invoke } from '@tauri-apps/api/core'
import { http } from '../../wao-web/src/api/http'
import axios from "../../wao-web/node_modules/axios/index.js"
import Workspace from './mac/Workspace.vue'
import { installTransport, prepareDesktopUpload } from './mac/transport'
import {
  getDesktopScreenshotPermissions,
  openDesktopScreenshotPermissions,
  pinDesktopClipboard,
  startDesktopScreenshot,
  startBridgeChatScreenshot,
} from './mac/screenshotBridge'

applyPersonalActionIcons(document.documentElement.style)

function protectPeer() {
  const label = getCurrentWindow().label
  const save = createWorkspaceReloader({
    flush: () => useDataStore().flushWorkspace(),
    member: () => useSessionStore().userId,
    saveOnly: true,
  })
  protectUiWindow(label, async () => label.startsWith('reader-') || await save())
}
const isBridgeChat = location.protocol === 'waochat:'
window.waoSaveChatFile = async (path, name) => {
  if (isBridgeChat) {
    const response = await fetch('/_wao_bridge/save_file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, name }),
    })
    const payload = await response.json().catch(() => null)
    if (!response.ok || payload?.code !== 0) {
      throw new Error(payload?.message || '保存失败')
    }
    return Boolean(payload.data)
  }
  return invoke('workspace', { action: 'chat_file_save', profile: '', args: { path, name } })
}
window.waoOpenExternalLink = async url => {
  if (isBridgeChat) {
    const response = await fetch('/_wao_bridge/open_external_link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    })
    const payload = await response.json().catch(() => null)
    if (!response.ok || payload?.code !== 0) {
      throw new Error(payload?.message || '链接打开失败')
    }
    return
  }
  return invoke('workspace', { action: 'open_external_link', profile: '', args: { url } })
}
if (isBridgeChat) {
  window.waoChatSetBadge = (count) => {
    window.webkit?.messageHandlers?.waoChatBridge?.postMessage({ type: 'badge', count: Number(count) || 0 })
  }
}
const network = axios.getAdapter(http.defaults.adapter)
const params = new URLSearchParams(location.search)

if (params.has('screenshotOverlay')) {
  void (async () => {
    const [, , compMod] = await Promise.all([
      import('../../wao-web/src/styles/tokens.css'),
      import('../../wao-web/node_modules/remixicon/fonts/remixicon.css'),
      import('../../wao-web/src/components/screenshot/ScreenshotOverlay.vue'),
    ])
    const desktopBridge = {
      getSession: (sessionId, displayIndex) => invoke('screenshot_session', { sessionId, displayIndex }),
      hitElement: (sessionId, displayIndex, x, y) => invoke('screenshot_hit_element', { sessionId, displayIndex, x, y }),
      ocr: (pngBase64) => invoke('screenshot_ocr', { pngBase64 }),
      copyText: (text) => invoke('screenshot_copy_text', { text }),
      finish: (args) => invoke('screenshot_finish', { args }),
      cancel: (sessionId) => invoke('screenshot_cancel', { sessionId }),
      openPermissionSettings: (kind) => invoke('screenshot_open_permission_settings', { kind }),
    }
    createApp(compMod.default, { mode: 'desktop', desktopBridge }).mount(
      document.body.appendChild(document.createElement('div')),
    )
  })()
} else if (params.has('screenshotPin')) {
  void (async () => {
    const [{ LogicalSize }, , , compMod] = await Promise.all([
      import('@tauri-apps/api/window'),
      import('../../wao-web/src/styles/tokens.css'),
      import('../../wao-web/node_modules/remixicon/fonts/remixicon.css'),
      import('../../wao-web/src/components/screenshot/ScreenshotPinWindow.vue'),
    ])
    const desktopBridge = {
      getPin: (pinId) => invoke('screenshot_pin_get', { pinId }),
      runAction: (args) => invoke('screenshot_pin_action', { args }),
      copyText: (text) => invoke('screenshot_copy_text', { text }),
      setWindowSize: (width, height) => getCurrentWindow().setSize(new LogicalSize(width, height)),
      startDragging: () => getCurrentWindow().startDragging(),
    }
    createApp(compMod.default, { desktopBridge }).mount(
      document.body.appendChild(document.createElement('div')),
    )
  })()
} else if (isBridgeChat || params.has('communicationWindow') || location.pathname === '/communication/window') {
  http.defaults.adapter = async config => {
    await prepareDesktopUpload(config)
    return network(config)
  }
  if (isBridgeChat) window.waoCaptureChat = startBridgeChatScreenshot
  else window.waoDesktop = {
    startScreenshot: startDesktopScreenshot,
    pinClipboard: pinDesktopClipboard,
    screenshotPermissions: getDesktopScreenshotPermissions,
    openScreenshotPermissions: openDesktopScreenshotPermissions,
  }
  const target = new URLSearchParams()
  const room = params.get('room')
  const message = params.get('message')
  if (room) target.set('room', room)
  if (room && message) target.set('message', message)
  const search = target.toString()
  history.replaceState(null, '', '/communication/window' + (search ? '?' + search : ''))
  void import('../../wao-web/src/main').then(async ({ mounted }) => {
    await mounted
    if (!isBridgeChat) protectPeer()
  })
} else {
  const host = createApp(Workspace).mount(document.body.appendChild(document.createElement('div')))
  window.waoDesktop = host
  installTransport(http, host, network)
  void import('../../wao-web/src/main').then(async ({ mounted, firstRouteReady }) => {
    await Promise.all([mounted, firstRouteReady])
    if (params.has('reader')) protectPeer()
    else {
      void invoke('workspace', { action: 'ui_ready', profile: '', args: { digest: document.querySelector('meta[name=wao-ui-digest]')?.content } }).catch(() => {})
    }
    // Parse local chunks while session restoration is waiting for I/O. No views
    // are mounted and no account data is fetched by this warm-up.
    const idle = window.requestIdleCallback?.bind(window) ?? (run => setTimeout(run, 50))
    const pages = [
      () => import('../../wao-web/src/views/TodoView.vue'),
      () => import('../../wao-web/src/views/NotesView.vue'),
      () => import('../../wao-web/src/views/FilesView.vue'),
      () => import('../../wao-web/src/views/CalendarView.vue'),
    ]
    function next() {
      const load = pages.shift()
      if (load) idle(() => { void load().catch(() => {}).then(next) })
    }
    next()
  })
}
