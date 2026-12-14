<script setup lang="ts">
import { ref } from 'vue'
import { resizeCursor, type ResizeHandle } from '@/utils/screenshot/geometry'
import type { Point } from '@/utils/screenshot/types'

const props = defineProps<{ width: number; height: number; nativeWindow?: boolean }>()
const emit = defineEmits<{ resize: [width: number, height: number, anchor: Point] }>()
const drag = ref<{ id: number; direction: ResizeHandle; x: number; y: number; width: number; height: number }>()

// WebKit can report screenY from the bottom of the screen. For native windows
// measure from the opposite edge, which stays fixed when the origin moves.
function position(event: PointerEvent, direction: ResizeHandle) {
  return {
    x: event.clientX - (props.nativeWindow && direction.includes('w') ? window.innerWidth : 0),
    y: event.clientY - (props.nativeWindow && direction.includes('n') ? window.innerHeight : 0),
  }
}
function start(event: PointerEvent, direction: ResizeHandle) {
  if (event.button !== 0 || drag.value) return
  const el = event.currentTarget as HTMLElement
  el.setPointerCapture(event.pointerId)
  drag.value = { id: event.pointerId, direction, ...position(event, direction), width: props.width, height: props.height }
}
function move(event: PointerEvent) {
  const origin = drag.value
  if (!origin || event.pointerId !== origin.id) return
  const { direction, width, height } = origin
  const point = position(event, direction)
  const x = direction.includes('w') ? -1 : direction.includes('e') ? 1 : 0
  const y = direction.includes('n') ? -1 : direction.includes('s') ? 1 : 0
  const dx = (point.x - origin.x) * x
  const dy = (point.y - origin.y) * y
  const scale = 1 + (dx * width + dy * height) / ((x * width) ** 2 + (y * height) ** 2)
  emit('resize', width * scale, height * scale, { x: (1 - x) / 2, y: (1 - y) / 2 })
}
function stop(event: PointerEvent) {
  if (drag.value?.id === event.pointerId) drag.value = undefined
}
</script>

<template>
  <span v-for="(cursor, direction) in resizeCursor" :key="direction" class="pin-resize"
    :class="[direction, { active: drag?.direction === direction }]" :style="{ cursor }"
    aria-hidden="true" @pointerdown.stop.prevent="start($event, direction)" @pointermove="move"
    @pointerup="stop" @pointercancel="stop" @lostpointercapture="stop" @mousedown.stop @dblclick.stop />
</template>

<style scoped>
.pin-resize { position: absolute; z-index: 1; touch-action: none; }
.pin-resize:hover, .pin-resize.active { background: color-mix(in srgb, var(--wao-primary) 55%, transparent); }
.n, .s { inset-inline: 9px; height: 5px; }
.e, .w { inset-block: 9px; width: 5px; }
.ne, .se, .nw, .sw { width: 9px; height: 9px; }
.n, .ne, .nw { top: 0; }
.s, .se, .sw { bottom: 0; }
.e, .ne, .se { right: 0; }
.w, .nw, .sw { left: 0; }
</style>
