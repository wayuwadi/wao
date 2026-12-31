import type { TypingMember } from '@/api/conversations'

export const TYPING_RENEW_INTERVAL_MS = 3000
export const TYPING_IDLE_STOP_MS = 3500
export const TYPING_NATIVE_POLL_MS = 2000
export const TYPING_LOCAL_EXPIRY_MS = 6500

export type TypingPlacement = 'header' | 'list'

export function formatTypingText(
  typers: readonly TypingMember[],
  options: { direct: boolean; placement: TypingPlacement },
): string {
  if (!typers.length) return ''
  if (options.direct) {
    return options.placement === 'list' ? '正在输入...' : '对方正在输入...'
  }
  const first = typers[0]
  const firstName = (first?.memberName || first?.memberId || '成员').trim()
  if (typers.length === 1) {
    return `${firstName}正在输入...`
  }
  return `${firstName}等 ${typers.length} 人正在输入...`
}

export interface TypingSenderOptions {
  enabled: () => boolean
  send: (typing: boolean, options?: { keepalive?: boolean }) => Promise<unknown> | void
  now?: () => number
  renewIntervalMs?: number
  idleStopMs?: number
}

export interface TypingSender {
  /** 草稿内容变化时调用：非空时立即/节流上报 typing=true，清空时立即上报 typing=false。 */
  onDraftChanged(hasText: boolean): void
  /** 发送消息、切换会话、失焦、隐藏、卸载等时机主动停止输入态。 */
  stop(options?: { keepalive?: boolean }): void
  /** 仅用于测试观察当前是否处于已上报 typing=true 状态。 */
  isActive(): boolean
  /** 释放计时器（若当前活跃则同步发送 typing=false）。 */
  dispose(options?: { keepalive?: boolean }): void
}

export function createTypingSender(options: TypingSenderOptions): TypingSender {
  const nowFn = options.now ?? (() => Date.now())
  const renewIntervalMs = options.renewIntervalMs ?? TYPING_RENEW_INTERVAL_MS
  const idleStopMs = options.idleStopMs ?? TYPING_IDLE_STOP_MS

  let activeSent = false
  let lastSentAt = 0
  let idleTimer: ReturnType<typeof setTimeout> | undefined

  const clearIdleTimer = () => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer)
      idleTimer = undefined
    }
  }

  const dispatch = (typing: boolean, sendOptions?: { keepalive?: boolean }) => {
    try {
      const result = options.send(typing, sendOptions)
      if (result && typeof (result as Promise<unknown>).catch === 'function') {
        void (result as Promise<unknown>).catch(() => {
          /* 输入状态上报异常静默容错，绝不阻塞打字与发消息 */
        })
      }
    } catch {
      /* 同步异常同样静默容错 */
    }
  }

  const stop = (sendOptions?: { keepalive?: boolean }) => {
    clearIdleTimer()
    if (!activeSent) return
    activeSent = false
    lastSentAt = 0
    dispatch(false, sendOptions)
  }

  const scheduleIdleStop = () => {
    clearIdleTimer()
    idleTimer = setTimeout(() => {
      idleTimer = undefined
      stop()
    }, idleStopMs)
  }

  const onDraftChanged = (hasText: boolean) => {
    if (!options.enabled()) {
      clearIdleTimer()
      activeSent = false
      lastSentAt = 0
      return
    }
    if (!hasText) {
      stop()
      return
    }
    const now = nowFn()
    if (!activeSent || now - lastSentAt >= renewIntervalMs) {
      activeSent = true
      lastSentAt = now
      dispatch(true)
    }
    scheduleIdleStop()
  }

  return {
    onDraftChanged,
    stop,
    isActive: () => activeSent,
    dispose: (sendOptions) => {
      stop(sendOptions)
    },
  }
}

export interface NativeTypingPollerOptions {
  enabled: () => boolean
  fetch: () => Promise<TypingMember[]>
  onResult: (typers: TypingMember[]) => void
  intervalMs?: number
}

export interface NativeTypingPoller {
  sync(): void
  stop(): void
  isRunning(): boolean
}

function isDocumentHidden(): boolean {
  if (typeof document === 'undefined') return false
  return document.hidden === true || document.visibilityState === 'hidden'
}

export function createNativeTypingPoller(options: NativeTypingPollerOptions): NativeTypingPoller {
  const intervalMs = options.intervalMs ?? TYPING_NATIVE_POLL_MS
  let timer: ReturnType<typeof setInterval> | undefined
  let inFlight = false
  let generation = 0
  let desired = false
  let visibilityBound = false

  const clearTimer = () => {
    if (timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
  }

  const unbindVisibility = () => {
    if (!visibilityBound || typeof document === 'undefined') return
    visibilityBound = false
    document.removeEventListener('visibilitychange', handleVisibilityChange)
  }

  const bindVisibility = () => {
    if (visibilityBound || typeof document === 'undefined') return
    visibilityBound = true
    document.addEventListener('visibilitychange', handleVisibilityChange)
  }

  const pollOnce = () => {
    if (isDocumentHidden() || !options.enabled()) {
      clearTimer()
      return
    }
    if (inFlight) return
    const token = generation
    inFlight = true
    Promise.resolve()
      .then(() => options.fetch())
      .then((typers) => {
        if (token !== generation || !options.enabled() || isDocumentHidden()) return
        options.onResult(Array.isArray(typers) ? typers : [])
      })
      .catch(() => {
        /* 轮询异常静默容错 */
      })
      .finally(() => {
        inFlight = false
      })
  }

  const startTimer = () => {
    if (timer !== undefined || isDocumentHidden() || !options.enabled()) return
    generation += 1
    pollOnce()
    timer = setInterval(pollOnce, intervalMs)
  }

  const handleVisibilityChange = () => {
    if (!desired) {
      clearTimer()
      unbindVisibility()
      return
    }
    if (isDocumentHidden()) {
      generation += 1
      clearTimer()
      return
    }
    if (!options.enabled()) {
      clearTimer()
      return
    }
    startTimer()
  }

  const stop = () => {
    desired = false
    generation += 1
    clearTimer()
    unbindVisibility()
  }

  const sync = () => {
    if (!options.enabled()) {
      stop()
      return
    }
    desired = true
    bindVisibility()
    if (isDocumentHidden()) {
      clearTimer()
      return
    }
    if (timer !== undefined) return
    startTimer()
  }

  return {
    sync,
    stop,
    isRunning: () => timer !== undefined,
  }
}
