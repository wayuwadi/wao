import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { fetchDiscoveryCurrent, discoveryHttpStatus, type Discovery } from '@/api/noteDiscoveries'

/** 发现刷新与编辑器、草稿完全分离，结果只在安全位置进入列表。 */
export function useNoteDiscoveries(member: () => string, ready: () => boolean, safe: () => boolean, preservePosition: () => void = () => {}) {
  const current = ref<Discovery | null>(null)
  const hiddenId = ref('')
  const hidden = computed(() => !!current.value && current.value.id === hiddenId.value)
  watch(member, id => {
    try { hiddenId.value = localStorage.getItem(`wao-note-discovery-hidden-v1:${id}`) || '' }
    catch { hiddenId.value = '' }
  }, { immediate: true })
  function hide() {
    if (!current.value) return
    preservePosition()
    hiddenId.value = current.value.id
    try { localStorage.setItem(`wao-note-discovery-hidden-v1:${member()}`, hiddenId.value) }
    catch { /* 当前页面仍可隐藏；不改变发现反馈或收藏。 */ }
  }
  const pendingCurrent = ref<Discovery | null | undefined>()
  const loadError = ref('')
  const supported = ref(true)
  let generation = 0, request = 0, timer: ReturnType<typeof setInterval> | undefined, windowBlurred = false, mounted = false
  const isPageHidden = () =>
    typeof document !== 'undefined' && (document.visibilityState === 'hidden' || document.hidden)
  function stopTimer() {
    if (timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
  }
  function startTimer() {
    if (!mounted || timer !== undefined || isPageHidden() || windowBlurred || !supported.value) return
    timer = setInterval(() => {
      if (isPageHidden() || windowBlurred || !supported.value) {
        stopTimer()
        return
      }
      applyPending()
      void refresh()
    }, 60_000)
  }
  async function refresh() {
    if (!ready() || isPageHidden() || windowBlurred || !supported.value) return
    const mine = generation, sequence = ++request
    try {
      const result = await fetchDiscoveryCurrent()
      if (mine !== generation || sequence !== request) return
      loadError.value = ''
      const next = result.discovery
      // 撤销权限或正文更新必须立即去掉摘录，不能为了布局保留敏感材料。
      if (!next) { if (current.value) preservePosition(); current.value = null; pendingCurrent.value = undefined }
      else if (current.value?.id === next.id) current.value = next
      else if (safe()) { current.value = next; pendingCurrent.value = undefined }
      else pendingCurrent.value = next
    } catch (error) {
      if (mine !== generation || sequence !== request) return
      if ([404, 410].includes(discoveryHttpStatus(error) ?? 0)) { supported.value = false; current.value = null; stopTimer() }
      else loadError.value = '顺手发现读取失败'
    }
  }
  function applyPending() {
    if (pendingCurrent.value !== undefined && safe()) { current.value = pendingCurrent.value; pendingCurrent.value = undefined }
  }
  watch(member, () => { generation++; current.value = null; pendingCurrent.value = undefined; supported.value = true; void refresh(); startTimer() })
  watch(ready, value => { if (value) void refresh() })
  function onWindowBlur() { windowBlurred = true; stopTimer() }
  function onWindowFocus() { windowBlurred = false; if (!isPageHidden()) { applyPending(); void refresh(); startTimer() } }
  function onVisibilityChange() {
    if (isPageHidden()) {
      stopTimer()
      return
    }
    if (!windowBlurred) {
      applyPending()
      void refresh()
      startTimer()
    }
  }
  onMounted(() => {
    mounted = true
    void refresh()
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('focus', onWindowFocus)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange)
    startTimer()
  })
  onBeforeUnmount(() => {
    mounted = false
    generation++
    window.removeEventListener('blur', onWindowBlur)
    window.removeEventListener('focus', onWindowFocus)
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange)
    stopTimer()
  })
  return { current, hidden, hide, pendingCurrent, loadError, supported, refresh, applyPending }
}
