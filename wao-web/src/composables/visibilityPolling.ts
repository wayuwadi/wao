export interface VisibilityPoller {
  start: (immediate?: boolean) => void
  trigger: (repeatIfBusy?: boolean) => Promise<void>
  reschedule: () => void
  stop: () => void
}

/**
 * 默认只在页面可见时串行轮询；桌面消息入口可显式保留后台未读检查。
 * 可选 blurDelay 仅在 target === document 且收到真实 window blur 事件时生效，避免 macOS WKWebView 失焦空转。
 * 下一轮总在上一轮结束后计时，避免慢请求跨轮堆叠。
 */
export function createVisibilityPoller(
  task: () => Promise<unknown>,
  delay: () => number,
  target: Document = document,
  allowHidden: () => boolean = () => false,
  blurDelay?: () => number | null,
): VisibilityPoller {
  let timer: ReturnType<typeof setTimeout> | null = null
  let inFlight: Promise<void> | null = null
  let started = false
  let repeat = false
  let windowBlurred = false

  const canObserveWindow = () =>
    Boolean(blurDelay) && typeof window !== 'undefined' && target === document

  function resolvedDelay(): number | null {
    if (target.hidden) return allowHidden() ? delay() : null
    if (windowBlurred && blurDelay) return blurDelay()
    return delay()
  }

  function clearTimer() {
    if (timer === null) return
    clearTimeout(timer)
    timer = null
  }

  function schedule() {
    clearTimer()
    if (!started) return
    const wait = resolvedDelay()
    if (wait === null) return
    timer = setTimeout(() => {
      timer = null
      void trigger()
    }, wait)
  }

  async function trigger(repeatIfBusy = false) {
    clearTimer()
    if (!started || resolvedDelay() === null) return
    if (inFlight) {
      repeat ||= repeatIfBusy
      return inFlight
    }
    inFlight = Promise.resolve(task()).then(() => undefined)
    try {
      await inFlight
    } finally {
      inFlight = null
      const followUp = repeat
      repeat = false
      if (followUp && started && resolvedDelay() !== null) void trigger()
      else schedule()
    }
  }

  function onVisibilityChange() {
    if (target.hidden) {
      if (allowHidden()) schedule()
      else clearTimer()
    } else {
      void trigger()
    }
  }

  function onWindowBlur() {
    windowBlurred = true
    if (!target.hidden) schedule()
  }

  function onWindowFocus() {
    windowBlurred = false
    if (!target.hidden) void trigger()
  }

  function start(immediate = true) {
    if (!started) {
      started = true
      target.addEventListener('visibilitychange', onVisibilityChange)
      if (canObserveWindow()) {
        window.addEventListener('blur', onWindowBlur)
        window.addEventListener('focus', onWindowFocus)
      }
    }
    if (immediate) void trigger()
    else schedule()
  }

  function stop() {
    if (!started) return
    started = false
    repeat = false
    windowBlurred = false
    clearTimer()
    target.removeEventListener('visibilitychange', onVisibilityChange)
    if (canObserveWindow()) {
      window.removeEventListener('blur', onWindowBlur)
      window.removeEventListener('focus', onWindowFocus)
    }
  }

  return { start, trigger, reschedule: schedule, stop }
}
