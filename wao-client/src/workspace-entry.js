// Install local storage before the shared router starts its first session lookup.
import { createApp } from 'vue'
import { ensureCustomUndoFocusTracker } from './desktop-entry'
import '../../wao-web/src/styles/action-icons.css'
import { applyPersonalActionIcons } from '../../wao-web/src/config/actionIcons'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { protectUiWindow } from './mac/uiWindows'
import { createWorkspaceReloader } from '../../wao-web/src/utils/workspaceReload'
import { useDataStore } from '../../wao-web/src/stores/data'
import { useSessionStore } from '../../wao-web/src/stores/session'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { http } from '../../wao-web/src/api/http'
import axios from "../../wao-web/node_modules/axios/index.js"
import { serveQuickNote } from '../../wao-web/src/components/notes/quickNoteBridge'
import Workspace from './mac/Workspace.vue'
import { installTransport, prepareDesktopUpload } from './mac/transport'
import {
  getDesktopScreenshotPermissions,
  openDesktopScreenshotPermissions,
  pinDesktopClipboard,
  startDesktopScreenshot,
  startBridgeChatScreenshot,
} from './mac/screenshotBridge'
import {
  cancelQueuedHandoff,
  getNeedsYouSnapshot,
  getRegiaSnapshot,
  listQueuedHandoffs,
  openWorker,
  orcaBridgeCall as invokeOrcaBridge,
  retryQueuedHandoff,
} from './mac/orcaBridge'
import {
  createBridgeChatDirectMediaController,
  createDirectMediaController,
} from './mac/directMediaBridge'

applyPersonalActionIcons(document.documentElement.style)
ensureCustomUndoFocusTracker()

function protectPeer() {
  const label = getCurrentWindow().label
  const save = createWorkspaceReloader({
    flush: () => useDataStore().flushWorkspace(),
    member: () => useSessionStore().userId,
    saveOnly: true,
  })
  const saveForUpgrade = createWorkspaceReloader({
    flush: () => useDataStore().flushWorkspace(),
    member: () => useSessionStore().userId,
    saveOnly: true,
    bestEffort: true,
  })
  protectUiWindow(label, async (upgrade) => label.startsWith('reader-') || await (upgrade ? saveForUpgrade() : save()))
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
async function chatLinkAction(action, url) {
  if (isBridgeChat) {
    const response = await fetch('/_wao_bridge/' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    })
    const payload = await response.json().catch(() => null)
    if (!response.ok || payload?.code !== 0) {
      throw new Error(payload?.message || '链接打开失败')
    }
    return payload.data
  }
  return invoke('workspace', { action, profile: '', args: { url } })
}
if (isBridgeChat || /Mac/.test(navigator.platform)) {
  window.waoCopyChatMedia = async request => {
    if (isBridgeChat) {
      let response
      try {
        response = await fetch('/_wao_bridge/chat_copy_media', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        })
      } catch {
        throw new Error('本地剪贴板服务连接失败，请重试')
      }
      const payload = await response.json().catch(() => null)
      if (!response.ok || payload?.code !== 0) {
        throw new Error(payload?.message || '复制失败，请重试')
      }
      return payload.data
    }
    try {
      return await invoke('workspace', { action: 'chat_copy_media', profile: '', args: request })
    } catch (cause) {
      if (cause instanceof Error) throw cause
      const message = typeof cause === 'string' ? cause.trim() : ''
      throw new Error(message || '复制失败，请重试')
    }
  }
  window.waoChatEmojiHistory = async args => {
    if (!isBridgeChat) return invoke('workspace', { action: 'chat_emoji_history', profile: '', args })
    const response = await fetch('/_wao_bridge/emoji_history', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args),
    })
    if (!response.ok) throw Error('暂时无法读取表情记录')
    return response.json()
  }
  window.waoChatConversions = async args => {
    if (!isBridgeChat) return invoke('workspace', { action: 'chat_conversions', profile: '', args })
    const response = await fetch('/_wao_bridge/chat_conversions', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args),
    })
    if (!response.ok) throw Error('暂时无法同步转存状态')
    return response.json()
  }
  async function orcaBridgeCall(action, args = {}) {
    return invokeOrcaBridge(action, args, { isBridgeChat })
  }
  window.waoOrcaBridge = {
    listBots: (options = {}) => orcaBridgeCall('orca_bots', options),
    send: request => orcaBridgeCall('orca_send', request),
    openBot: request => orcaBridgeCall('orca_open_bot', request),
    openWorker: request => openWorker(request, { isBridgeChat }),
    warmAttachments: paths => orcaBridgeCall('orca_warm_attachments', { paths }),
    cancelWarmAttachments: generation => orcaBridgeCall('orca_cancel_warm_attachments', { generation }),
    listQueuedHandoffs: () => listQueuedHandoffs({ isBridgeChat }),
    retryQueuedHandoff: queueId => retryQueuedHandoff(queueId, { isBridgeChat }),
    cancelQueuedHandoff: queueId => cancelQueuedHandoff(queueId, { isBridgeChat }),
    getNeedsYouSnapshot: (options = {}) => getNeedsYouSnapshot(options, { isBridgeChat }),
    triggerNeedsYou: () => orcaBridgeCall('orca_needs_you_trigger', {}),
    getItemDetail: itemUid => orcaBridgeCall('orca_needs_you_item_detail', { itemUid }),
    getMonitorPrefs: () => orcaBridgeCall('orca_needs_you_prefs', {}),
    setMonitorPrefs: prefs => orcaBridgeCall('orca_needs_you_prefs', prefs),
    getRegiaSnapshot: (options = {}) => getRegiaSnapshot(options),
  }
  if (!isBridgeChat) {
    window.addEventListener('online', () => {
      void orcaBridgeCall('orca_handoff_queue_kick', {}).catch(() => {})
    })
  }
}
window.waoOpenExternalLink = url => chatLinkAction('open_external_link', url)
window.waoPreviewLinkHead = url => chatLinkAction('preview_link_head', url)
if (isBridgeChat) {
  window.waoChatSetBadge = (count) => {
    window.webkit?.messageHandlers?.waoChatBridge?.postMessage({ type: 'badge', count: Number(count) || 0 })
  }
  window.waoChatSyncAppearance = async (payload) => {
    if (!payload || typeof payload !== 'object') return
    try {
      window.webkit?.messageHandlers?.waoChatBridge?.postMessage({
        type: 'appearance',
        theme: payload.theme,
        waoTimeCyber: Boolean(payload.waoTimeCyber),
        themeMode: payload.themeMode,
        surface: payload.surface,
        manualOverride: payload.manualOverride ?? null,
        bgHex: payload.bgHex,
        titlebarHex: payload.titlebarHex,
      })
    } catch {
      /* ignore native bridge errors outside macOS chat helper */
    }
    if (!payload.propagate) return
    try {
      await fetch('/_wao_bridge/sync_appearance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
    } catch {
      /* ignore transient local bridge errors */
    }
  }
}
const network = axios.getAdapter(http.defaults.adapter)
const params = new URLSearchParams(location.search)

if (isBridgeChat || params.has('communicationWindow') || location.pathname === '/communication/window') {
  http.defaults.adapter = async config => {
    await prepareDesktopUpload(config)
    return network(config)
  }
  if (isBridgeChat) {
    window.waoCaptureChat = startBridgeChatScreenshot
    window.waoOpenCaptureSettings = async () => {
      const response = await fetch('/_wao_bridge/screenshot_settings', { method: 'POST' })
      if (!response.ok) throw new Error(await response.text())
    }
    const bridgeDirectMedia = createBridgeChatDirectMediaController()
    window.waoDirectMedia = bridgeDirectMedia.api
  }
  else {
    window.waoDesktop = {
      startScreenshot: startDesktopScreenshot,
      pinClipboard: pinDesktopClipboard,
      screenshotPermissions: getDesktopScreenshotPermissions,
      openScreenshotPermissions: openDesktopScreenshotPermissions,
      playNotificationSound: (sound, volume) => invoke('play_notification_sound', { sound, volume }),
      syncNotificationSoundPreference: (sound, volume) => invoke('set_notification_sound_preference', { sound, volume }),
    }
    if (/Mac/.test(navigator.platform)) {
      const chatDirectMedia = createDirectMediaController({
        isSupported: () => true,
        getActiveProfile: () => 'chat-window',
      })
      window.waoDirectMedia = chatDirectMedia.api
      void listen('direct-media-frame', event => chatDirectMedia.handleFrame(event.payload)).catch(() => {})
      void listen('direct-media-system-stop', event => chatDirectMedia.handleSystemStop(event.payload?.reason)).catch(() => {})
      void listen('direct-media-fullscreen-changed', event => chatDirectMedia.handleFullscreenChanged(event.payload?.fullscreen)).catch(() => {})
      void listen('direct-media-pip-action', event => chatDirectMedia.handleFloatingPipAction(event.payload?.action)).catch(() => {})
    }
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
  const host = createApp(Workspace, { serveQuickNote }).mount(document.body.appendChild(document.createElement('div')))
  window.waoDesktop = host
  if (getCurrentWindow().label === 'main' && /Mac/.test(navigator.platform)) {
    // Only the main Mac window extends under the native traffic lights.
    document.documentElement.style.setProperty('--wao-window-controls-h', '28px')
    window.waoDrawingFocus = focused => window.webkit?.messageHandlers?.waoDrawingFocus?.postMessage(focused)
    window.waoLocalFile = host.localFile
    window.waoVoiceSync = host.voiceSync
    window.waoDirectMedia = host.directMedia
    window.waoAppIcon = host.appIcon
    window.waoDesktopIdleSeconds = () => invoke('desktop_idle_seconds')
  }
  installTransport(http, host, network)
  window.addEventListener('wao-open-auto-evolve', () => {
    void import('../../wao-web/src/composables/useAutoEvolve')
      .then(({ useAutoEvolve }) => {
        useAutoEvolve().openModal()
      })
      .catch(() => {})
  })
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
      () => import('../../wao-web/src/views/KnowledgeWorkspaceView.vue'),
      () => import('../../wao-web/src/views/KbDetailView.vue'),
      () => import('../../wao-web/src/views/VaultView.vue'),
      () => import('../../wao-web/src/views/DrawingsGalleryView.vue'),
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
