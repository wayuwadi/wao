<script setup lang="ts">
import { onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import { focusDialog } from '@/utils/dialogFocus'

defineOptions({ inheritAttrs: false })
const props = defineProps<{ anchor: HTMLElement; width: string; above?: boolean; alignStart?: boolean; offset?: number }>()
const emit = defineEmits<{ close: [] }>()
const panel = ref<HTMLElement>()
// 原生顶层保留所属对话框的焦点顺序和主题，同时避开卡片裁切。旧版内核移到 body。
const native = typeof HTMLElement.prototype.showPopover === 'function'
function dismiss() {
  emit('close')
  props.anchor.focus({ preventScroll: true })
}
function outside(event: Event) {
  const target = event.target
  if (target instanceof Node && !panel.value?.contains(target) && !props.anchor.contains(target)) emit('close')
}
const { isTopmost } = useOverlayDismiss(() => true, dismiss, outside)
function onFocus(event: FocusEvent) {
  if (isTopmost()) outside(event)
}
function onKey(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || !isTopmost()) return
  event.preventDefault()
  event.stopPropagation()
  dismiss()
}
function position(event?: Event) {
  const el = panel.value
  if (!el || (event?.target instanceof Node && el.contains(event.target))) return
  const anchor = props.anchor.getBoundingClientRect()
  const edge = 8
  const gap = props.offset ?? edge
  const above = Math.max(0, anchor.top - edge - gap)
  const below = Math.max(0, window.innerHeight - anchor.bottom - edge - gap)
  const height = el.scrollHeight + el.offsetHeight - el.clientHeight
  const up = props.above ? above >= height || above >= below : below < height && above > below
  el.style.maxHeight = `${up ? above : below}px`
  const left = props.alignStart ? anchor.left : anchor.right - el.offsetWidth
  el.style.left = `${Math.max(edge, Math.min(left, window.innerWidth - edge - el.offsetWidth))}px`
  el.style.top = `${up ? anchor.top - gap - el.offsetHeight : anchor.bottom + gap}px`
  el.style.visibility = 'visible'
}
let frame = 0
let stopWaiting: (() => void) | undefined
let resize: ResizeObserver | undefined
let visibility: IntersectionObserver | undefined
onMounted(() => {
  const el = panel.value!
  if (native && el.isConnected) el.showPopover()
  position()
  stopWaiting = focusDialog(el, isTopmost)
  if (typeof ResizeObserver !== 'undefined') {
    resize = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => position())
    })
    resize.observe(el)
    resize.observe(props.anchor)
  }
  if (typeof IntersectionObserver !== 'undefined') {
    visibility = new IntersectionObserver(entries => {
      if (entries.some(entry => !entry.isIntersecting)) emit('close')
    })
    visibility.observe(props.anchor)
  }
  window.addEventListener('scroll', position, true)
  window.addEventListener('resize', position)
  document.addEventListener('focusin', onFocus)
})
onDeactivated(() => emit('close'))
onBeforeUnmount(() => {
  stopWaiting?.()
  cancelAnimationFrame(frame)
  resize?.disconnect()
  visibility?.disconnect()
  window.removeEventListener('scroll', position, true)
  window.removeEventListener('resize', position)
  document.removeEventListener('focusin', onFocus)
})
</script>

<template>
  <Teleport to="body" :disabled="native || !anchor.isConnected">
    <div ref="panel" v-bind="$attrs" class="wao-popover" data-tauri-drag-region="false" :style="{ width }" :popover="native ? 'manual' : undefined" role="dialog" tabindex="-1"
      @click.stop @dblclick.stop @keydown.capture="onKey">
      <slot />
    </div>
  </Teleport>
</template>

<style scoped>
.wao-popover {
  position: fixed; inset: auto; z-index: 3300; margin: 0; visibility: hidden; box-sizing: border-box;
  max-width: calc(100vw - 2 * var(--wao-space-1)); overflow: auto; overscroll-behavior: contain;
  padding: var(--wao-space-1); border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card); color: var(--wao-text); box-shadow: var(--wao-shadow-pop);
  font-size: var(--wao-font-body); font-weight: normal; white-space: normal; text-align: start;
}
.wao-popover:focus { outline: none; }
</style>
