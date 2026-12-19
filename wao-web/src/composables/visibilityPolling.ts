export interface VisibilityPoller {
  start: (immediate?: boolean) => void
  trigger: (repeatIfBusy?: boolean) => Promise<void>
  reschedule: () => void
  stop: () => void
}

/**
 * 默认只在页面可见时串行轮询；桌面消息入口可显式保留后台未读检查。下一轮总在上一轮结束后计时，避免慢请求跨轮堆叠。
 */
export function createVisibilityPoller(
  task: () => Promise<unknown>,
  delay: () => number,
  target: Document = document,
  allowHidden: () => boolean = () => false,
): VisibilityPoller {
  let timer: ReturnType<typeof setTimeout> | null = null
  let inFlight: Promise<void> | null = null
  let started = false
  let repeat = false

  function clearTimer() {
    if (timer === null) return
    clearTimeout(timer)
    timer = null
  }

  function schedule() {
    clearTimer()
    if (!started || (target.hidden && !allowHidden())) return
    timer = setTimeout(() => {
      timer = null
      void trigger()
    }, delay())
  }

  async function trigger(repeatIfBusy = false) {
    clearTimer()
    if (!started || (target.hidden && !allowHidden())) return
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
      if (followUp && started && (!target.hidden || allowHidden())) void trigger()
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

  function start(immediate = true) {
    if (!started) {
      started = true
      target.addEventListener('visibilitychange', onVisibilityChange)
    }
    if (immediate) void trigger()
    else schedule()
  }

  function stop() {
    if (!started) return
    started = false
    repeat = false
    clearTimer()
    target.removeEventListener('visibilitychange', onVisibilityChange)
  }

  return { start, trigger, reschedule: schedule, stop }
}
