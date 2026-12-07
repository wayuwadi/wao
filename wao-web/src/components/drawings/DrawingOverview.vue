<script setup lang="ts">
import { computed } from 'vue'
import type { ExcalidrawInitialDataState } from '@excalidraw/excalidraw/types'

const props = defineProps<{ scene: ExcalidrawInitialDataState }>()
const elements = computed(() => props.scene.elements ?? [])
const bounds = computed(() => {
  if (!elements.value.length) return '0 0 100 100'
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const e of elements.value) {
    left = Math.min(left, e.x)
    top = Math.min(top, e.y)
    right = Math.max(right, e.x + e.width)
    bottom = Math.max(bottom, e.y + e.height)
  }
  return [left - 16, top - 16, right - left + 32, bottom - top + 32].join(' ')
})
function color(value: string | undefined, fallback = 'none') {
  return value && /^#[0-9a-f]{3,8}$/i.test(value) ? value : fallback
}
function raster(id: string | null) {
  const url = id && props.scene.files?.[id]?.dataURL
  return url && /^data:image\/(png|jpeg|webp|gif|bmp|avif);base64,/i.test(url) ? url : undefined
}
</script>

<template>
  <svg width="100%" height="100%" :viewBox="bounds" aria-label="画布预览"
    :style="{ backgroundColor: color(scene.appState?.viewBackgroundColor, '#fff') }">
    <g v-for="e in elements" :key="e.id"
      :transform="`translate(${+e.x} ${+e.y}) rotate(${e.angle * 180 / Math.PI} ${e.width / 2} ${e.height / 2})`"
      :stroke="color(e.strokeColor)" :fill="color(e.backgroundColor)" :stroke-width="e.strokeWidth">
      <text v-if="e.type === 'text'" :font-size="e.fontSize" :fill="color(e.strokeColor, '#222')" stroke="none">
        <tspan v-for="(line, i) in e.text.split('\n')" :key="i" x="0"
          :y="e.fontSize * (1 + i * (e.lineHeight || 1.25))">{{ line }}</tspan>
      </text>
      <image v-else-if="e.type === 'image'" :href="raster(e.fileId)" :width="e.width" :height="e.height" />
      <ellipse v-else-if="e.type === 'ellipse'" :cx="e.width / 2" :cy="e.height / 2" :rx="e.width / 2" :ry="e.height / 2" />
      <polyline v-else-if="e.type === 'line' || e.type === 'arrow' || e.type === 'freedraw'"
        :points="e.points.map(p => p.join(',')).join(' ')" fill="none" />
      <rect v-else :width="e.width" :height="e.height" />
    </g>
  </svg>
</template>
