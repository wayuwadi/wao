import { defineStore } from 'pinia'
import { nextTick, ref, watch } from 'vue'
import { useSessionStore } from './session'
import { useFloatingTabsStore } from './floatingTabs'
import { toast } from '@/composables/toast'
import { serveDrawingWindow, type DrawingAction } from '@/components/drawings/drawingWindowBridge'

type Editor = () => Promise<{ drawing?: string; sidebar: boolean }>

// At most one editable copy owns the drawing drafts and revision queue.
export const useDrawingWindow = defineStore('drawing-window', () => {
  const session = useSessionStore()
  const floating = useFloatingTabsStore()
  const detached = ref(false)
  const moving = ref(false)
  let prepare: Editor | undefined
  let peer: ReturnType<typeof serveDrawingWindow> | undefined
  let token = ''
  let pendingDock = false
  function bind(editor: Editor) {
    prepare = editor
    return () => { if (prepare === editor) prepare = undefined }
  }
  function reset() {
    peer?.close()
    peer = undefined
    token = ''
    pendingDock = false
    detached.value = moving.value = false
  }
  watch(() => [session.account?.accountId, session.userId] as const, ([account, member], previous) => {
    if (account !== previous[0] || member !== previous[1]) reset()
  }, { flush: 'sync' })

  async function show(action: DrawingAction = { type: 'show' }) {
    const current = peer
    if (!detached.value || !current) return
    try {
      await window.waoDesktop!.drawingWindow!('show', token)
      if (peer === current) current.send(action)
    } catch { toast('无法切换到草图窗口，请重试', 'ri-error-warning-line') }
  }

  async function hide() {
    const control = window.waoDesktop?.drawingWindow
    if (!control || moving.value || !detached.value || !token) return
    try {
      await control('hide', token)
    } catch { toast('无法收起草图窗口，请重试', 'ri-error-warning-line') }
  }

  async function dock() {
    if (moving.value || !detached.value) {
      if (peer) pendingDock = true
      return
    }
    pendingDock = false
    moving.value = true
    const current = peer
    try {
      await window.waoDesktop!.drawingWindow!('close', token)
      if (peer === current) reset()
    } catch {
      if (peer !== current) return
      moving.value = false
      peer?.send({ type: 'retry' })
    }
  }

  async function open(
    drawing?: string,
    options?: { preferGallery?: boolean; revealOnFailure?: boolean },
  ) {
    const control = window.waoDesktop?.drawingWindow
    if (!control || moving.value) return
    if (detached.value) return show()
    moving.value = true
    const attempt = crypto.randomUUID()
    token = attempt
    let timer: number | undefined
    try {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      await nextTick()
      const prepared = prepare ? await prepare() : { drawing }
      const initial = options?.preferGallery ? { ...prepared, drawing: undefined } : prepared
      if (attempt !== token) return
      const ready = new Promise<void>((resolve, reject) => {
        peer = serveDrawingWindow(attempt, initial, signal => {
          if (signal === 'ready') resolve()
          if (signal === 'failed') reject(Error('草图窗口加载失败'))
          if (signal === 'dock') void dock()
        })
        timer = window.setTimeout(() => reject(Error('草图窗口加载超时')), 20000)
      })
      await Promise.all([control('open', attempt), ready])
      if (attempt !== token) return
      await control('show', attempt)
      if (attempt !== token) return
      detached.value = true
      floating.dock('drawings')
    } catch (cause) {
      if (attempt !== token) return
      // A save failure must leave the original editor and focus controls in place.
      if (!peer) {
        reset()
        toast(cause instanceof Error ? cause.message : '草图尚未保存', 'ri-error-warning-line')
        if (options?.revealOnFailure) void window.waoDesktop?.focusWorkspace?.().catch(() => {})
        return
      }
      await control('close', attempt).catch(() => {})
      if (attempt !== token) return
      reset()
      if (cause instanceof Error) toast(cause.message, 'ri-error-warning-line')
      throw cause
    } finally {
      clearTimeout(timer)
      if (attempt === token) {
        moving.value = false
        if (pendingDock && detached.value) void dock()
      }
    }
  }

  async function toggle() {
    const control = window.waoDesktop?.drawingWindow
    if (!control || moving.value) return
    if (!detached.value) {
      await open(undefined, { preferGallery: true, revealOnFailure: true }).catch(() => {})
      return
    }
    const current = peer
    if (!current || !token) return
    try {
      await control('toggle', token)
    } catch (cause) {
      if (peer !== current) return
      const reason = cause instanceof Error ? cause.message : String(cause)
      if (reason.includes('草图窗口已关闭')) {
        reset()
        await open(undefined, { preferGallery: true, revealOnFailure: true }).catch(() => {})
        return
      }
      toast('无法切换草图窗口，请重试', 'ri-error-warning-line')
    }
  }

  return { detached, moving, bind, open, show, hide, toggle }
})
