import { computed, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import { toast } from '@/composables/toast'

const storageKey = 'wao-notes-writing-width-v1'
const heightKey = 'wao-notes-writing-height-v1'
const defaultRatio = 1 / 3
const defaultWidth = 'clamp(25%, 440px, 40%)'
const clamp = (ratio: number) => Math.max(.25, Math.min(.6, ratio))

/** 浏览器内记住记录区比例，拖拽只改变布局，不重新创建编辑器。 */
export function useNotesPaneWidth(workspace: Ref<HTMLElement | null>) {
  const preferredRatio = ref<number | null>(null)
  const height = ref(100)
  const workspaceHeight = ref(0)
  const minHeight = computed(() => Math.min(100, Math.max(30, Math.ceil(28000 / (workspaceHeight.value || 700)))))
  const heightPercentage = computed(() => Math.max(minHeight.value, height.value))
  let vertical = false
  const workspaceWidth = ref(0)
  const ratio = computed(() => preferredRatio.value ?? (workspaceWidth.value ? Math.max(.25, Math.min(.4, 440 / workspaceWidth.value)) : defaultRatio))
  try {
    const savedHeight = Number(localStorage.getItem(heightKey))
    if (savedHeight >= 30 && savedHeight <= 100) height.value = savedHeight
    const stored = localStorage.getItem(storageKey)
    const value = stored === null ? NaN : Number(stored)
    if (Number.isFinite(value) && value >= .25 && value <= .6) preferredRatio.value = value
  } catch { /* 存储不可用时仍能调整当前页面。 */ }
  const resizing = ref(false)
  let pointerId: number | undefined
  let dragBounds: DOMRect | undefined
  const percentage = computed(() => {
    const width = workspaceWidth.value
    const pixels = Math.min(Math.max(240, ratio.value * width), width - 340)
    return Math.round(width > 340 ? pixels * 100 / width : ratio.value * 100)
  })
  const style = computed(() => ({ '--notes-writing-height': `${heightPercentage.value}%`, '--notes-writing-width': preferredRatio.value === null ? defaultWidth : `${preferredRatio.value * 100}%` }))

  function setHeight(value: number, persist = true) {
    height.value = Math.max(minHeight.value, Math.min(100, Math.round(value)))
    if (!persist) return
    try {
      if (height.value === 100) localStorage.removeItem(heightKey)
      else localStorage.setItem(heightKey, String(height.value))
    } catch { toast('本次高度已调整，浏览器未能记住设置', 'ri-error-warning-line') }
  }
  function heightKeydown(event: KeyboardEvent) {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const step = event.shiftKey ? 10 : 2
    setHeight(event.key === 'Home' ? 100 : event.key === 'End' ? minHeight.value
      : heightPercentage.value + (event.key === 'ArrowUp' ? -step : step))
  }
  function save() {
    try {
      if (preferredRatio.value === null) localStorage.removeItem(storageKey)
      else localStorage.setItem(storageKey, String(preferredRatio.value))
    }
    catch { toast('宽度已调整，但浏览器未能记住，请再次调整以重试保存', 'ri-error-warning-line') }
  }
  function stop() {
    if (resizing.value) {
      if (vertical) setHeight(height.value)
      else save()
    }
    resizing.value = false
    pointerId = undefined
    dragBounds = undefined
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
    window.removeEventListener('blur', stop)
    window.removeEventListener('resize', stop)
  }
  function move(event: PointerEvent) {
    if (event.pointerId !== pointerId || !dragBounds) return
    if (vertical) {
      setHeight((event.clientY - dragBounds.top + 5) * 100 / dragBounds.height, false)
      return
    }
    preferredRatio.value = clamp((event.clientX - dragBounds.left - 10) / dragBounds.width)
  }
  function end(event: PointerEvent) {
    if (event.pointerId === pointerId) stop()
  }
  function start(event: PointerEvent, adjustHeight = false) {
    if (event.button !== 0 || window.innerWidth <= 1100) return
    const bounds = workspace.value?.getBoundingClientRect()
    if (!bounds?.width || (adjustHeight && !bounds.height)) return
    event.preventDefault()
    stop()
    vertical = adjustHeight
    dragBounds = bounds
    pointerId = event.pointerId
    resizing.value = true
    const handle = event.currentTarget as HTMLElement
    handle.setPointerCapture?.(event.pointerId)
    handle.focus()
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    window.addEventListener('blur', stop)
    window.addEventListener('resize', stop)
  }
  function reset() { preferredRatio.value = null; save() }
  function keydown(event: KeyboardEvent) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    if (event.key === 'Home') preferredRatio.value = null
    else if (event.key === 'End') preferredRatio.value = .6
    else preferredRatio.value = clamp(ratio.value + (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? .05 : .01))
    save()
  }
  let observer: ResizeObserver | undefined
  onMounted(() => {
    const element = workspace.value
    if (!element) return
    const bounds = element.getBoundingClientRect()
    workspaceWidth.value = bounds.width
    workspaceHeight.value = bounds.height
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(entries => {
        workspaceWidth.value = entries[0]?.contentRect.width ?? 0
        workspaceHeight.value = entries[0]?.contentRect.height ?? 0
      })
      observer.observe(element)
    }
  })
  onBeforeUnmount(() => { stop(); observer?.disconnect() })
  return { percentage, style, resizing, start, stop, reset, keydown, heightPercentage, minHeight, heightKeydown, setHeight }
}
