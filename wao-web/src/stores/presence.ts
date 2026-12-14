import { isMobileDevice } from '@/composables/viewport'
import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { useSessionStore } from './session'
import {
  changePresence, readPresence, reportPresence,
  type Activity, type PresenceMode, type PresencePolicy,
} from '@/api/presence'

declare global {
  interface Window { waoDesktopIdleSeconds?: () => Promise<number | null> }
}

// The browser knows only whether WAO itself has received input. Never infer a
// computer-wide absence from an unfocused tab or from a failed native reading.
export function activity(mode: PresenceMode, focused: boolean, sinceInput: number, idle: number | null): Activity {
  if (mode === 'ONLINE' || mode === 'HIDDEN') return 'ONLINE'
  if (mode === 'FULL' && idle === -1) return 'AWAY'
  if (focused && sinceInput >= 0 && sinceInput < 60_000) return 'WAO'
  if (mode !== 'FULL' || idle === null || idle < 0 || !Number.isFinite(idle)) return 'ONLINE'
  return idle < 60 ? 'COMPUTER' : idle < 300 ? 'IDLE' : 'AWAY'
}

export const usePresence = defineStore('presence', () => {
  const session = useSessionStore()
  const policy = ref<PresencePolicy>()
  const saving = ref(false)
  const error = ref('')
  const current = ref<Activity>()
  let generation = 0
  let wake: (() => void) | undefined

  async function save(mode: PresenceMode) {
    if (!policy.value || saving.value) return
    const owner = generation
    saving.value = true
    error.value = ''
    try {
      const next = await changePresence(session.userId, mode, policy.value.revision)
      if (owner === generation) {
        policy.value = next
        current.value = undefined
      }
    } catch (e) {
      if (owner === generation) {
        error.value = e instanceof Error ? e.message : '保存失败，请重试'
        // Re-read on a conflict or a lost acknowledgement, without applying a stale edit.
        try {
          const next = await readPresence()
          if (owner === generation) policy.value = next
        } catch { /* Keep the last confirmed value. */ }
      }
    } finally {
      if (owner === generation) {
        saving.value = false
        if (policy.value?.mode === 'HIDDEN') current.value = undefined
        else if (!error.value) wake?.()
      }
    }
  }

  function start() {
    return watch(() => session.readOwner, (owner, _, cleanup) => {
      const mine = ++generation
      policy.value = undefined
      current.value = undefined
      saving.value = false
      error.value = ''
      if (!owner || session.account?.accountId === 'local') return
      const member = session.userId
      const id = crypto.randomUUID()
      const mobile = isMobileDevice()
      let lastInput = -Infinity, lastSent = -Infinity, nextRead = 0
      let busy = false
      let lastPolicy: PresencePolicy | undefined
      const alive = () => mine === generation
      const tick = async () => {
        if (!alive() || busy || saving.value || !navigator.onLine || (mobile && document.hidden)) return
        busy = true
        try {
          const now = Date.now()
          if (!policy.value || policy.value.mode === 'HIDDEN' || (error.value && !nextRead)) {
            if (now < nextRead) return
            nextRead = now + 60_000
            const before = policy.value
            const next = await readPresence()
            if (!alive() || saving.value || policy.value !== before) return
            if (!next?.mode) throw new Error()
            policy.value = next
            error.value = ''
          }
          const config = policy.value
          if (config.mode === 'HIDDEN') {
            current.value = undefined
            return
          }
          const idle = config.mode === 'FULL' && window.waoDesktopIdleSeconds
            ? await window.waoDesktopIdleSeconds().catch(() => null) : null
          if (!alive() || saving.value || config !== policy.value) return
          const state = mobile
            ? (config.mode === 'FULL' ? 'MOBILE' : 'ONLINE')
            : activity(config.mode, !document.hidden && document.hasFocus(), Date.now() - lastInput, idle)
          if (state === current.value && lastPolicy === config && now >= lastSent && now - lastSent < 20_000) return
          const next = await reportPresence(member, id, state, config.revision)
          if (!alive() || saving.value || config !== policy.value) return
          if (next.revision !== config.revision) {
            policy.value = next
            current.value = undefined
            nextRead = now + 60_000
            return
          }
          current.value = state
          lastPolicy = config
          lastSent = now
        } catch {
          if (!alive()) return
          if (!policy.value) error.value = '暂时无法读取在线状态设置'
          if (Date.now() - lastSent >= 60_000) current.value = undefined
        } finally {
          busy = false
        }
      }
      const input = (event: Event) => {
        if (!event.isTrusted || document.hidden || !document.hasFocus() ||
            !policy.value || ['HIDDEN', 'ONLINE'].includes(policy.value.mode)) return
        const first = Date.now() - lastInput >= 60_000
        lastInput = Date.now()
        if (first) void tick()
      }
      const resume = () => { lastSent = -Infinity; nextRead = 0; void tick() }
      wake = resume
      const events = mobile ? [] : ['pointerdown', 'pointermove', 'keydown', 'wheel', 'input']
      for (const event of events) window.addEventListener(event, input, { passive: true, capture: true })
      window.addEventListener('online', resume)
      window.addEventListener('focus', tick)
      window.addEventListener('blur', tick)
      document.addEventListener('visibilitychange', tick)
      const timer = window.setInterval(tick, 5000)
      void tick()
      cleanup(() => {
        generation++
        wake = undefined
        window.clearInterval(timer)
        for (const event of events) window.removeEventListener(event, input, true)
        window.removeEventListener('online', resume)
        window.removeEventListener('focus', tick)
        window.removeEventListener('blur', tick)
        document.removeEventListener('visibilitychange', tick)
      })
    }, { immediate: true, flush: 'sync' })
  }
  return { start, policy, saving, error, save, current, retry: () => wake?.() }
})
