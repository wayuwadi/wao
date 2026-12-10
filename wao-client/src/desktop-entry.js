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
function protectPeer() {
  const label = getCurrentWindow().label
  const save = createWorkspaceReloader({
    flush: () => useDataStore().flushWorkspace(),
    member: () => useSessionStore().userId,
    saveOnly: true,
  })
  protectUiWindow(label, async () => {
    // Chat composers can contain an unsent message or queued attachments.
    if (label.startsWith('chat-') && Array.from(document.querySelectorAll('textarea, [contenteditable="true"], input[type="file"]'))
      .some(el => el.files?.length || (el.value || el.textContent || '').trim())) return false
    return label.startsWith('reader-') || await save()
  })
}
const network = axios.getAdapter(http.defaults.adapter)
if (new URLSearchParams(location.search).has('communicationWindow') || location.pathname === '/communication/window') {
  http.defaults.adapter = async config => {
    await prepareDesktopUpload(config)
    return network(config)
  }
  const room = new URLSearchParams(location.search).get('room')
  history.replaceState(null, '', '/communication/window' + (room ? '?room=' + encodeURIComponent(room) : ''))
  void import('../../wao-web/src/main').then(async ({ mounted }) => { await mounted; protectPeer() })
} else {
  const host = createApp(Workspace).mount(document.body.appendChild(document.createElement('div')))
  window.waoDesktop = host
  installTransport(http, host, network)
  void import('../../wao-web/src/main').then(async ({ mounted, firstRouteReady }) => {
    await Promise.all([mounted, firstRouteReady])
    if (new URLSearchParams(location.search).has('reader')) protectPeer()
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
