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
  protectUiWindow(label, async () => label.startsWith('reader-') || await save())
}
window.waoSaveChatFile = (path, name) =>
  invoke('workspace', { action: 'chat_file_save', profile: '', args: { path, name } })
window.waoOpenExternalLink = url =>
  invoke('workspace', { action: 'open_external_link', profile: '', args: { url } })
const network = axios.getAdapter(http.defaults.adapter)
if (new URLSearchParams(location.search).has('communicationWindow') || location.pathname === '/communication/window') {
  http.defaults.adapter = async config => {
    await prepareDesktopUpload(config)
    return network(config)
  }
  const query = new URLSearchParams(location.search)
  const target = new URLSearchParams()
  const room = query.get('room')
  const message = query.get('message')
  if (room) target.set('room', room)
  if (room && message) target.set('message', message)
  const search = target.toString()
  history.replaceState(null, '', '/communication/window' + (search ? '?' + search : ''))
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
