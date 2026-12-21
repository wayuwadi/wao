import { defineStore } from 'pinia'
import { reactive, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useSessionStore } from './session'
import { toast } from '@/composables/toast'
import {
  serveFloatingModuleWindow,
  type FloatingModuleId,
} from '@/components/floating/floatingModuleBridge'

interface ActiveFloatingEntry {
  token: string
  peer: ReturnType<typeof serveFloatingModuleWindow>
  floating: boolean
}

const ROUTES: Record<FloatingModuleId, string> = {
  todo: '/todo',
  calendar: '/calendar',
  vault: '/vault',
}

export const useFloatingModuleWindow = defineStore('floating-module-window', () => {
  const session = useSessionStore()
  const router = useRouter()
  const opened = reactive<Record<FloatingModuleId, boolean>>({
    todo: false,
    calendar: false,
    vault: false,
  })
  const moving = reactive<Record<FloatingModuleId, boolean>>({
    todo: false,
    calendar: false,
    vault: false,
  })
  const entries = new Map<FloatingModuleId, ActiveFloatingEntry>()

  function cleanup(module: FloatingModuleId) {
    const existing = entries.get(module)
    if (existing) {
      existing.peer.close()
      entries.delete(module)
    }
    opened[module] = false
    moving[module] = false
  }

  function resetAll() {
    const control = window.waoDesktop?.floatingModuleWindow
    for (const mod of ['todo', 'calendar', 'vault'] as const) {
      const existing = entries.get(mod)
      if (existing && control) {
        void control(mod, 'close', existing.token).catch(() => {})
      }
      cleanup(mod)
    }
  }

  watch(
    () => [session.account?.accountId, session.userId] as const,
    ([account, member], previous) => {
      if (account !== previous[0] || member !== previous[1]) resetAll()
    },
    { flush: 'sync' },
  )

  async function close(module: FloatingModuleId) {
    const control = window.waoDesktop?.floatingModuleWindow
    const entry = entries.get(module)
    if (!entry) return
    cleanup(module)
    if (control) {
      await control(module, 'close', entry.token).catch(() => {})
    }
  }

  async function dock(module: FloatingModuleId) {
    await close(module)
    await window.waoDesktop?.focusWorkspace?.().catch(() => {})
    await router.push(ROUTES[module]).catch(() => {})
  }

  async function hide(module: FloatingModuleId) {
    const control = window.waoDesktop?.floatingModuleWindow
    const entry = entries.get(module)
    if (!control || !entry) return
    await control(module, 'hide', entry.token).catch(() => {})
  }

  async function open(module: FloatingModuleId, floating = true) {
    const control = window.waoDesktop?.floatingModuleWindow
    if (!control || moving[module]) return
    if (!session.authed || !session.account) {
      toast('请先解锁当前工作区', 'ri-lock-line')
      return
    }
    const existing = entries.get(module)
    if (existing && opened[module]) {
      try {
        existing.floating = floating
        await control(module, 'show', existing.token, { floating })
        existing.peer.send({ type: 'refresh' })
        return
      } catch {
        cleanup(module)
      }
    }

    moving[module] = true
    const token = crypto.randomUUID()
    let timer: number | undefined
    try {
      let peerRef: ReturnType<typeof serveFloatingModuleWindow> | undefined
      const ready = new Promise<void>((resolve, reject) => {
        peerRef = serveFloatingModuleWindow(module, token, floating, (signal) => {
          if (signal.type === 'ready') resolve()
          if (signal.type === 'failed') reject(Error('悬浮窗口加载失败'))
          if (signal.type === 'dock') void dock(module)
          if (signal.type === 'hide') void hide(module)
          if (signal.type === 'set_floating' && typeof signal.floating === 'boolean') {
            const current = entries.get(module)
            if (current && current.token === token) {
              current.floating = signal.floating
              void control(module, 'set_floating', token, { floating: signal.floating }).catch(() => {})
            }
          }
        })
        timer = window.setTimeout(() => reject(Error('悬浮窗口加载超时')), 20000)
      })
      entries.set(module, { token, peer: peerRef!, floating })
      await Promise.all([control(module, 'open', token, { floating }), ready])
      if (entries.get(module)?.token !== token) return
      await control(module, 'show', token, { floating })
      if (entries.get(module)?.token !== token) return
      opened[module] = true
    } catch (cause) {
      if (entries.get(module)?.token === token) {
        cleanup(module)
        await control(module, 'close', token).catch(() => {})
      }
      toast(cause instanceof Error ? cause.message : '无法打开悬浮窗口，请重试', 'ri-error-warning-line')
    } finally {
      clearTimeout(timer)
      moving[module] = false
    }
  }

  async function toggle(module: FloatingModuleId, floating = true) {
    const control = window.waoDesktop?.floatingModuleWindow
    if (!control || moving[module]) return
    if (!session.authed || !session.account) {
      toast('请先解锁当前工作区', 'ri-lock-line')
      return
    }
    const existing = entries.get(module)
    if (!existing || !opened[module]) {
      await open(module, floating)
      return
    }
    try {
      existing.floating = floating
      await control(module, 'toggle', existing.token, { floating })
      existing.peer.send({ type: 'refresh' })
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause)
      if (reason.includes('悬浮窗口已关闭')) {
        cleanup(module)
        await open(module, floating)
        return
      }
      toast('无法切换悬浮窗口，请重试', 'ri-error-warning-line')
    }
  }

  return { opened, moving, open, toggle, hide, dock, close }
})
