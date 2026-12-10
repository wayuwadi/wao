// Install local storage before the shared router starts its first session lookup.
import { createApp } from 'vue'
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
} from './mac/screenshotBridge'

function protectPeer() {
  const label = getCurrentWindow().label
  const save = createWorkspaceReloader({
    flush: () => useDataStore().flushWorkspace(),
    member: () => useSessionStore().userId,
    saveOnly: true,
  })
  protectUiWindow(label, async () => label.startsWith('reader-') || await save())
}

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
} else if (params.has('communicationWindow') || location.pathname === '/communication/window') {
  const network = axios.getAdapter(http.defaults.adapter)
  http.defaults.adapter = async config => {
    await prepareDesktopUpload(config)
    return network(config)
  }
  window.waoDesktop = {
    startScreenshot: startDesktopScreenshot,
    pinClipboard: pinDesktopClipboard,
    screenshotPermissions: getDesktopScreenshotPermissions,
    openScreenshotPermissions: openDesktopScreenshotPermissions,
  }
  const room = params.get('room')
  history.replaceState(null, '', '/communication/window' + (room ? '?room=' + encodeURIComponent(room) : ''))
  void import('../../wao-web/src/main').then(async ({ mounted }) => { await mounted; protectPeer() })
} else {
  const network = axios.getAdapter(http.defaults.adapter)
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
