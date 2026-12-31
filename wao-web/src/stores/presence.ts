import { isMobileDevice } from '@/composables/viewport'
import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { useSessionStore } from './session'
import {
  changePresence, readPresence, reportPresence, reportPresenceOffline,
  type Activity, type PresenceMode, type PresencePolicy,
} from '@/api/presence'
import {
  detectClientPlatform,
  getPresenceDeviceId,
  isDesktopClientEnvironment,
} from '@/utils/presenceClient'

declare global {
  interface Window { waoDesktopIdleSeconds?: () => Promise<number | null> }
}

/** 切后台超过 45 秒自动上报离线，防止浏览器/手机挂后台造成假在线。 */
export const BACKGROUND_OFFLINE_MS = 45_000
/** 5 秒心跳定时器两次触发间时钟跳变超过 15 秒视为休眠唤醒，立即重同步。 */
export const WAKE_JUMP_THRESHOLD_MS = 15_000
export const PRESENCE_WAKE_EVENT = 'wao-presence-wake'

// The browser knows only whether WAO itself has received input. Never infer a
// computer-wide absence from an unfocused tab or from a failed native reading.
export function activity(mode: PresenceMode, focused: boolean, sinceInput: number, idle: number | null): Activity {
  if (mode === 'ONLINE' || mode === 'HIDDEN') return 'ONLINE'
  if (mode === 'FULL' && idle === -1) return 'AWAY'
  if (focused && sinceInput >= 0 && sinceInput < 60_000) return 'WAO'
  if (mode !== 'FULL' || idle === null || idle < 0 || !Number.isFinite(idle)) return 'ONLINE'
  return idle < 60 ? 'COMPUTER' : idle < 300 ? 'IDLE' : 'AWAY'
}

function emitWakeSync() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PRESENCE_WAKE_EVENT))
  }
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
      const alive = () => mine === generation

      // 纯浏览器会话不再上报在线状态心跳，仅同步共享范围设置与前台唤醒刷新（SSE 通道保持正常）。
      if (!isDesktopClientEnvironment()) {
        let busy = false
        const loadPolicy = async () => {
          if (!alive() || busy || saving.value || !navigator.onLine) return
          busy = true
          try {
            const before = policy.value
            const next = await readPresence()
            if (!alive() || saving.value || policy.value !== before) return
            if (!next?.mode) throw new Error()
            policy.value = next
            error.value = ''
          } catch {
            if (!alive()) return
            if (!policy.value) error.value = '暂时无法读取在线状态设置'
          } finally {
            busy = false
          }
        }
        const onOnline = () => {
          void loadPolicy()
        }
        const onVisibilityChange = () => {
          if (!document.hidden) emitWakeSync()
        }
        wake = onOnline
        window.addEventListener('online', onOnline)
        document.addEventListener('visibilitychange', onVisibilityChange)
        void loadPolicy()
        cleanup(() => {
          generation++
          wake = undefined
          window.removeEventListener('online', onOnline)
          document.removeEventListener('visibilitychange', onVisibilityChange)
        })
        return
      }

      const id = crypto.randomUUID()
      const deviceId = getPresenceDeviceId()
      const platform = detectClientPlatform()
      const mobile = isMobileDevice()
      let lastInput = -Infinity, lastSent = -Infinity, nextRead = 0
      let lastTickWall = Date.now()
      let busy = false
      let lastPolicy: PresencePolicy | undefined
      let backgroundOfflineTimer: number | undefined
      let backgroundOfflineSent = false
      let unloadOfflineSent = false
      let windowBlurred = false

      const clearBackgroundTimer = () => {
        if (backgroundOfflineTimer !== undefined) {
          window.clearTimeout(backgroundOfflineTimer)
          backgroundOfflineTimer = undefined
        }
      }

      const scheduleBackgroundOffline = () => {
        clearBackgroundTimer()
        if (!document.hidden || !alive()) return
        backgroundOfflineTimer = window.setTimeout(() => {
          backgroundOfflineTimer = undefined
          if (!alive() || !document.hidden || policy.value?.mode === 'HIDDEN') return
          backgroundOfflineSent = true
          current.value = undefined
          void reportPresenceOffline({
            member,
            window: id,
            deviceId,
            platform,
            reason: 'background_timeout',
          })
        }, BACKGROUND_OFFLINE_MS)
      }

      const tick = async () => {
        if (!alive() || busy || saving.value || !navigator.onLine) return
        if (document.hidden || windowBlurred) return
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
          const minInterval = !document.hidden && windowBlurred ? 60_000 : 20_000
          if (state === current.value && lastPolicy === config && now >= lastSent && now - lastSent < minInterval) return
          const next = await reportPresence(member, id, state, config.revision, { deviceId, platform })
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
          unloadOfflineSent = false
        } catch {
          if (!alive()) return
          if (!policy.value) error.value = '暂时无法读取在线状态设置'
          if (Date.now() - lastSent >= 50_000) current.value = undefined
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

      const resume = () => {
        clearBackgroundTimer()
        backgroundOfflineSent = false
        unloadOfflineSent = false
        lastSent = -Infinity
        nextRead = 0
        void tick()
      }

      const onVisibilityChange = () => {
        if (document.hidden) {
          scheduleBackgroundOffline()
        } else {
          clearBackgroundTimer()
          backgroundOfflineSent = false
          lastSent = -Infinity
          if (!windowBlurred) void tick()
          emitWakeSync()
        }
      }

      const onUnload = () => {
        if (unloadOfflineSent || policy.value?.mode === 'HIDDEN') return
        unloadOfflineSent = true
        void reportPresenceOffline(
          { member, window: id, deviceId, platform, reason: 'pagehide' },
          { beacon: true },
        )
      }

      const onInterval = () => {
        const now = Date.now()
        const delta = now - lastTickWall
        lastTickWall = now
        if (document.hidden || windowBlurred) {
          if (delta > WAKE_JUMP_THRESHOLD_MS) {
            lastSent = -Infinity
          }
          return
        }
        if (delta > WAKE_JUMP_THRESHOLD_MS) {
          // 系统休眠/唤醒时钟跳变：强制立即续期并刷新对端在线状态
          lastSent = -Infinity
          clearBackgroundTimer()
          backgroundOfflineSent = false
          emitWakeSync()
        }
        void tick()
      }

      const onWindowFocus = () => {
        const wasBlurred = windowBlurred
        windowBlurred = false
        if (!document.hidden) {
          if (wasBlurred) lastSent = -Infinity
          void tick()
        }
      }
      const onWindowBlur = () => {
        windowBlurred = true
      }

      wake = resume
      const events = mobile ? [] : ['pointerdown', 'pointermove', 'keydown', 'wheel', 'input']
      for (const event of events) window.addEventListener(event, input, { passive: true, capture: true })
      window.addEventListener('online', resume)
      window.addEventListener('focus', onWindowFocus)
      window.addEventListener('blur', onWindowBlur)
      window.addEventListener('pagehide', onUnload)
      window.addEventListener('beforeunload', onUnload)
      document.addEventListener('visibilitychange', onVisibilityChange)
      const timer = window.setInterval(onInterval, 5000)
      if (document.hidden) scheduleBackgroundOffline()
      void tick()
      cleanup(() => {
        generation++
        wake = undefined
        clearBackgroundTimer()
        window.clearInterval(timer)
        for (const event of events) window.removeEventListener(event, input, true)
        window.removeEventListener('online', resume)
        window.removeEventListener('focus', onWindowFocus)
        window.removeEventListener('blur', onWindowBlur)
        window.removeEventListener('pagehide', onUnload)
        window.removeEventListener('beforeunload', onUnload)
        document.removeEventListener('visibilitychange', onVisibilityChange)
      })
    }, { immediate: true, flush: 'sync' })
  }
  return { start, policy, saving, error, save, current, retry: () => wake?.() }
})
