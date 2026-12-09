// Install local storage before the shared router starts its first session lookup.
import { createApp } from 'vue'
import { http } from '../../wao-web/src/api/http'
import axios from "../../wao-web/node_modules/axios/index.js"
import Workspace from './mac/Workspace.vue'
import { installTransport, prepareDesktopUpload } from './mac/transport'
const network = axios.getAdapter(http.defaults.adapter)
import { invoke } from '@tauri-apps/api/core'
window.waoInstalledChatEmoji = () => invoke('installed_chat_emoji')
if (new URLSearchParams(location.search).has('communicationWindow') || location.pathname === '/communication/window') {
  http.defaults.adapter = async config => {
    await prepareDesktopUpload(config)
    return network(config)
  }
  const room = new URLSearchParams(location.search).get('room')
  history.replaceState(null, '', '/communication/window' + (room ? '?room=' + encodeURIComponent(room) : ''))
  void import('../../wao-web/src/main')
} else {
  const host = createApp(Workspace).mount(document.body.appendChild(document.createElement('div')))
  window.waoDesktop = host
  installTransport(http, host, network)
  void import('../../wao-web/src/main').then(() => {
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
