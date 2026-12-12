import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { todayIso } from '@/utils/time'

/**
 * 每隔一段时间自跳的「当前时间」。
 *
 * <p>相对时间文案（「刚刚」「3 分钟前」）不会自己变新——抽屉一直开着的话，
 * 时间会一直停在写入那一刻。让它按固定节奏走一下，文案就能跟上。
 *
 * @param intervalMs 刷新间隔，默认 30 秒（分钟级文案够用，也不至于空转太频繁）
 */
export function useNow(intervalMs = 30_000) {
  const now = ref(new Date())
  const timer = setInterval(() => (now.value = new Date()), intervalMs)
  onBeforeUnmount(() => clearInterval(timer))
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

export function useToday() {
  const today = ref(todayIso())
  const refresh = () => { today.value = todayIso() }
  const timer = setInterval(refresh, 60_000)
  onMounted(() => window.addEventListener('focus', refresh))
  onBeforeUnmount(() => {
    clearInterval(timer)
    window.removeEventListener('focus', refresh)
  })
  return today
}
