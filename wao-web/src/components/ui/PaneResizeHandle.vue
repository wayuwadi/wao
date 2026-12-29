<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
const props = defineProps<{ label: string; storageKey: string; defaultWidth: number; min?: number; max?: number; side?: 'left' | 'right' }>()
const emit = defineEmits<{ resize: [width: number] }>()
const minimum = computed(() => props.min ?? 200)
const maximum = computed(() => props.max ?? 480)
const width = ref(props.defaultWidth)
const dragging = ref(false)
let startX = 0
let startWidth = 0
let active: HTMLElement | null = null
let pointer = -1
function setWidth(value: number, persist = true) {
  width.value = Math.round(Math.max(minimum.value, Math.min(maximum.value, value)))
  emit('resize', width.value)
  if (persist) { try { localStorage.setItem(props.storageKey, String(width.value)) } catch { /* Session-only sizing remains available. */ } }
}
watch(() => props.storageKey, () => {
  stop()
  let stored = NaN
  try { const raw = localStorage.getItem(props.storageKey); if (raw) stored = Number(raw) } catch { /* Use default. */ }
  setWidth(Number.isFinite(stored) ? stored : props.defaultWidth, false)
}, { immediate: true })
function start(event: PointerEvent) {
  if (event.button !== 0) return
  event.preventDefault()
  active = event.currentTarget as HTMLElement
  pointer = event.pointerId
  startX = event.clientX
  startWidth = active.parentElement?.getBoundingClientRect().width || width.value
  active.setPointerCapture?.(pointer)
  dragging.value = true
}
function move(event: PointerEvent) {
  if (!dragging.value || event.pointerId !== pointer) return
  const delta = props.side === 'left' ? startX - event.clientX : event.clientX - startX
  setWidth(startWidth + delta)
}
function stop() {
  if (active?.hasPointerCapture?.(pointer)) active.releasePointerCapture(pointer)
  active = null
  pointer = -1
  dragging.value = false
}
function keydown(event: KeyboardEvent) {
  const growKey = props.side === 'left' ? 'ArrowLeft' : 'ArrowRight'
  const shrinkKey = props.side === 'left' ? 'ArrowRight' : 'ArrowLeft'
  const value = event.key === growKey ? width.value + 16 : event.key === shrinkKey ? width.value - 16 : event.key === 'Home' ? props.defaultWidth : event.key === 'End' ? maximum.value : null
  if (value == null) return
  event.preventDefault()
  setWidth(value)
}
defineExpose({ setWidth })
onBeforeUnmount(stop)
</script>

<template>
  <div class="pane-resize-handle" data-tauri-drag-region="false" :class="{ dragging, left: side === 'left' }" role="separator" tabindex="0"
    aria-orientation="vertical" :aria-label="label" :aria-valuemin="minimum" :aria-valuemax="maximum" :aria-valuenow="width"
    title="拖动调整宽度，双击恢复；方向键调整，Home 恢复"
    @pointerdown="start" @pointermove="move" @pointerup="stop" @pointercancel="stop" @lostpointercapture="stop"
    @keydown="keydown" @dblclick="setWidth(defaultWidth)" />
</template>

<style scoped>
.pane-resize-handle { position: absolute; inset: 0 0 0 auto; width: 6px; z-index: 10; cursor: col-resize; touch-action: none; user-select: none; }
.pane-resize-handle.left { inset: 0 auto 0 0; }
.pane-resize-handle::after { content: ''; position: absolute; inset: 0 0 0 auto; width: 2px; background: var(--wao-primary); opacity: 0; transition: opacity 0.18s ease; }
.pane-resize-handle.left::after { inset: 0 auto 0 0; }
.pane-resize-handle:hover::after { opacity: 0.45; }
.pane-resize-handle:focus-visible::after, .pane-resize-handle.dragging::after { opacity: 1; }
.pane-resize-handle:focus-visible { outline: 1px solid var(--wao-primary); outline-offset: -1px; }
@media (prefers-reduced-motion: reduce) { .pane-resize-handle::after { transition: none; } }
@media (max-width: 760px) { .pane-resize-handle { display: none; } }
</style>
