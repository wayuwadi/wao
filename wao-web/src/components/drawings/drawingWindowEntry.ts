import 'remixicon/fonts/remixicon.css'
import '@/styles/tokens.css'
import '@/styles/action-icons.css'
import '@/assets/base.css'
import { cloneVNode, createApp, h, nextTick, ref, type VNode } from 'vue'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { applyPersonalActionIcons } from '@/config/actionIcons'
import { http } from '@/api/http'
import { useSessionStore } from '@/stores/session'
import { toast } from '@/composables/toast'
import ToastHost from '@/components/ui/ToastHost.vue'
import ConfirmActionHost from '@/components/ui/ConfirmActionHost.vue'
import DrawingsGalleryView from '@/views/DrawingsGalleryView.vue'
import { connectDrawingWindow } from './drawingWindowBridge'

export async function mountDrawingWindow(token: string, protect: (save: (upgrade?: boolean) => Promise<boolean>) => void) {
  const quick = ref(false)
  const editor = ref<InstanceType<typeof DrawingsGalleryView>>()
  let closing = false
  async function save(options: { reportToast?: boolean; bestEffort?: boolean } = {}) {
    const { reportToast = true, bestEffort = false } = options
    try {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      await nextTick()
      if (!editor.value) return bestEffort
      await editor.value.prepareWindowMove()
      return true
    } catch (error) {
      if (bestEffort) {
        await editor.value?.ensureAllLocalDrafts?.().catch(() => false)
        return true
      }
      if (reportToast) toast(error instanceof Error ? error.message : '草图未保存，请重试', 'ri-error-warning-line')
      return false
    }
  }
  async function dock() {
    if (closing || document.body.inert) return
    closing = document.body.inert = true
    const hasEscape = typeof editor.value?.openDockEscape === 'function'
    if (await save({ reportToast: !hasEscape })) {
      bridge.signal('dock')
      return
    }
    closing = document.body.inert = false
    if (hasEscape) {
      const opened = editor.value?.openDockEscape?.(() => {
        if (closing || document.body.inert) return
        closing = document.body.inert = true
        bridge.signal('dock')
      })
      if (!opened) toast('草图未保存，请重试', 'ri-error-warning-line')
    }
  }
  const bridge = connectDrawingWindow(token, action => {
    if (action.type === 'close') void dock()
    if (action.type === 'retry') {
      closing = document.body.inert = false
      toast('未能收回草图窗口，请重试', 'ri-error-warning-line')
    }
    if (action.type === 'new') quick.value = true
    if (action.type === 'show' && action.drawing) void router.replace({ query: { drawing: action.drawing } })
    if (action.type === 'revisions') {
      window.dispatchEvent(new CustomEvent('wao-drawing-revisions', { detail: action.revisions }))
    }
  })
  let closed = false
  let mountedApp: ReturnType<typeof createApp> | null = null
  const onCloseActiveTab = (event: Event) => {
    event.preventDefault()
    if (!closing && !editor.value?.closeActiveDrawing?.()) void dock()
  }
  const cleanup = () => {
    if (closed) return
    closed = true
    window.removeEventListener('wao-close-active-tab', onCloseActiveTab)
    window.removeEventListener('wao-dock-drawings', dock)
    window.removeEventListener('pagehide', cleanup)
    try {
      mountedApp?.unmount()
    } catch {
      // ignore unmount errors during pagehide
    }
    mountedApp = null
    try {
      bridge.close()
    } catch {
      // ignore bridge close errors during pagehide
    }
  }
  window.addEventListener('pagehide', cleanup, { once: true })
  const context = await bridge.context()
  if (closed) return
  http.defaults.adapter = bridge.adapter
  if (window.waoDesktop) window.waoDesktop.startScreenshot = bridge.capture
  Object.assign(window, { EXCALIDRAW_ASSET_PATH: import.meta.env.DEV
    ? '/node_modules/@excalidraw/excalidraw/dist/prod/' : import.meta.env.BASE_URL + 'assets/' })
  applyPersonalActionIcons(document.documentElement.style)
  const pinia = createPinia()
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: DrawingsGalleryView }] })
  const app = createApp(() => [
    h(RouterView, null, {
      default: ({ Component }: { Component: VNode }) =>
        cloneVNode(Component, { ref: editor, detachedWindow: true, initialDrawingId: context.drawing || '' }, true),
    }),
    h(ToastHost),
    h(ConfirmActionHost),
  ])
  app.use(pinia)
  useSessionStore(pinia).accept({ accountId: context.accountId, member: context.member, identities: [], createdAt: '' })
  app.provide('wao-quick-drawing', quick)
  await router.replace({ path: '/', query: context.drawing ? { drawing: context.drawing } : {} })
  if (closed) return
  app.use(router)
  document.title = 'WAO · 草图'
  document.getElementById('app')!.style.height = '100dvh'
  app.mount('#app')
  mountedApp = app
  if (!editor.value) throw Error('无法挂载草图')
  window.addEventListener('wao-close-active-tab', onCloseActiveTab)
  window.addEventListener('wao-dock-drawings', dock)
  protect(upgrade => save({ reportToast: !upgrade, bestEffort: upgrade === true }))
  bridge.signal('ready')
}
