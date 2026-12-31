import { computed, onBeforeUnmount, onMounted, ref, watch, type ComputedRef, type Ref } from 'vue'
import { localTodayIso } from '@/utils/time'

const CURRENT_DAY_FALLBACK_MS = 60_000
const MIN_MIDNIGHT_DELAY_MS = 50

const todayKey = ref(localTodayIso())
const readonlyTodayKey: ComputedRef<string> = computed(() => todayKey.value)

let listenersBound = false
let midnightTimer: ReturnType<typeof setTimeout> | undefined
let fallbackTimer: ReturnType<typeof setInterval> | undefined
let scheduledSetTimeout: typeof globalThis.setTimeout | undefined
let scheduledClearTimeout: typeof globalThis.clearTimeout | undefined
let scheduledSetInterval: typeof globalThis.setInterval | undefined
let scheduledClearInterval: typeof globalThis.clearInterval | undefined

/** 计算距离下一个本地午夜 00:00:00.000 的毫秒数。 */
export function msUntilNextLocalMidnight(now: Date = new Date()): number {
  const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0)
  return Math.max(MIN_MIDNIGHT_DELAY_MS, nextMidnight.getTime() - now.getTime())
}

function isDocumentHidden(): boolean {
  if (typeof document === 'undefined') return false
  return document.visibilityState === 'hidden' || document.hidden === true
}

function clearMidnightTimer() {
  if (midnightTimer !== undefined) {
    ;(scheduledClearTimeout ?? globalThis.clearTimeout)(midnightTimer)
    midnightTimer = undefined
  }
}

function clearFallbackTimer() {
  if (fallbackTimer !== undefined) {
    ;(scheduledClearInterval ?? globalThis.clearInterval)(fallbackTimer)
    fallbackTimer = undefined
  }
}

function armMidnightTimer(now: Date) {
  clearMidnightTimer()
  scheduledSetTimeout = globalThis.setTimeout
  scheduledClearTimeout = globalThis.clearTimeout
  midnightTimer = globalThis.setTimeout(() => {
    midnightTimer = undefined
    syncCurrentDay()
  }, msUntilNextLocalMidnight(now))
}

function armFallbackTimer() {
  if (isDocumentHidden()) {
    clearFallbackTimer()
    return
  }
  if (fallbackTimer !== undefined && scheduledSetInterval === globalThis.setInterval) return
  if (fallbackTimer !== undefined) {
    clearFallbackTimer()
  }
  scheduledSetInterval = globalThis.setInterval
  scheduledClearInterval = globalThis.clearInterval
  fallbackTimer = globalThis.setInterval(() => {
    syncCurrentDay()
  }, CURRENT_DAY_FALLBACK_MS)
}

function handleWake() {
  syncCurrentDay()
}

function handleVisibilityChange() {
  if (isDocumentHidden()) {
    clearFallbackTimer()
    return
  }
  syncCurrentDay()
}

function bindCurrentDayListeners() {
  if (listenersBound || typeof window === 'undefined' || typeof document === 'undefined') return
  listenersBound = true
  document.addEventListener('visibilitychange', handleVisibilityChange)
  window.addEventListener('focus', handleWake)
  window.addEventListener('pageshow', handleWake)
}

/**
 * 立刻按当前本机本地时间同步共享自然日，并重设下一个本地午夜与分钟级兜底定时器。
 *
 * <p>跨午夜、Mac 合盖睡眠唤醒、窗口切回前台或测试中切换 fake timers 后均通过此入口收敛。
 */
export function syncCurrentDay(now: Date = new Date()): string {
  const next = localTodayIso(now)
  if (todayKey.value !== next) todayKey.value = next
  bindCurrentDayListeners()
  armMidnightTimer(now)
  armFallbackTimer()
  return next
}

/**
 * 全应用单一响应式本地日期时钟（YYYY-MM-DD）。
 *
 * <p>严格按本地时区计算自然日；在下一个本地午夜精确触发刷新，
 * 同时监听 visibilitychange / focus / pageshow 与分钟级兜底定时器，覆盖合盖睡眠跨日唤醒。
 */
export function useCurrentDay(): ComputedRef<string> {
  syncCurrentDay()
  return readonlyTodayKey
}

/**
 * 每隔一段时间自跳的「当前时间」。
 *
 * <p>相对时间文案（「刚刚」「3 分钟前」）不会自己变新——抽屉一直开着的话，
 * 时间会一直停在写入那一刻。让它按固定节奏走一下，文案就能跟上。
 *
 * @param intervalMs 刷新间隔，默认 30 秒（分钟级文案够用，也不至于空转太频繁）
 */
interface SharedClockBucket {
  now: Ref<Date>
  timer: ReturnType<typeof setInterval> | undefined
  consumers: number
  blurred: boolean
  onVisibility: () => void
  onBlur: () => void
  onFocus: () => void
}

const sharedClocks = new Map<number, SharedClockBucket>()

function acquireSharedClock(intervalMs: number): { now: Ref<Date>; release: () => void } {
  let bucket = sharedClocks.get(intervalMs)
  if (!bucket) {
    const now = ref(new Date())
    const stopTimer = (entry: SharedClockBucket) => {
      if (entry.timer !== undefined) {
        clearInterval(entry.timer)
        entry.timer = undefined
      }
    }
    const syncIfActive = (entry: SharedClockBucket) => {
      if (isDocumentHidden() || entry.blurred) {
        stopTimer(entry)
        return
      }
      entry.now.value = new Date()
    }
    const startTimer = (entry: SharedClockBucket) => {
      if (entry.timer !== undefined || isDocumentHidden() || entry.blurred) return
      entry.timer = setInterval(() => syncIfActive(entry), intervalMs)
    }
    const entry: SharedClockBucket = {
      now,
      timer: undefined,
      consumers: 0,
      blurred: false,
      onVisibility: () => {
        if (isDocumentHidden()) {
          stopTimer(entry)
          return
        }
        if (!entry.blurred) {
          entry.now.value = new Date()
          startTimer(entry)
        }
      },
      onBlur: () => {
        entry.blurred = true
        stopTimer(entry)
      },
      onFocus: () => {
        entry.blurred = false
        if (!isDocumentHidden()) {
          entry.now.value = new Date()
          startTimer(entry)
        }
      },
    }
    startTimer(entry)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', entry.onVisibility)
    if (typeof window !== 'undefined') {
      window.addEventListener('blur', entry.onBlur)
      window.addEventListener('focus', entry.onFocus)
    }
    sharedClocks.set(intervalMs, entry)
    bucket = entry
  }
  bucket.consumers++
  const owned = bucket
  return {
    now: owned.now,
    release: () => {
      owned.consumers--
      if (owned.consumers <= 0) {
        if (owned.timer !== undefined) {
          clearInterval(owned.timer)
          owned.timer = undefined
        }
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', owned.onVisibility)
        if (typeof window !== 'undefined') {
          window.removeEventListener('blur', owned.onBlur)
          window.removeEventListener('focus', owned.onFocus)
        }
        if (sharedClocks.get(intervalMs) === owned) sharedClocks.delete(intervalMs)
      }
    },
  }
}

export function useNow(intervalMs = 30_000) {
  const { now, release } = acquireSharedClock(intervalMs)
  onBeforeUnmount(release)
  return now
}

/** 跟随本机整分或整秒刷新，切回窗口时重新对时。 */
export function useWallClock(now: Ref<Date>, seconds?: Readonly<Ref<boolean>>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  function sync() {
    clearTimeout(timer)
    if (document.hidden) return
    const current = new Date()
    now.value = current
    const period = seconds?.value ? 1000 : 60_000
    timer = setTimeout(sync, period - current.getTime() % period)
  }
  if (seconds) watch(seconds, sync)
  onMounted(() => {
    sync()
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
  })
  onBeforeUnmount(() => {
    clearTimeout(timer)
    window.removeEventListener('focus', sync)
    document.removeEventListener('visibilitychange', sync)
  })
}

export function useToday(): ComputedRef<string> {
  return useCurrentDay()
}
