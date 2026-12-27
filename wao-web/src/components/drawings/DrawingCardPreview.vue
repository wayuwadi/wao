<script setup lang="ts">
import { computed, useId } from 'vue'
import {
  parseDrawingPreview,
  type ParsedDrawingPreview,
  type PreviewElement,
} from '@/utils/drawingPreviewCache'

const props = defineProps<{
  preview?: ParsedDrawingPreview | null
  sceneJson?: string | null
}>()

const markerId = `wao-arrow-${useId()}`

const parsed = computed<ParsedDrawingPreview>(() => {
  if (props.preview) return props.preview
  if (props.sceneJson) return parseDrawingPreview(props.sceneJson, 0)
  return {
    revision: 0,
    elements: [],
    background: '#ffffff',
    files: {},
    viewBox: '0 0 320 200',
    elementCount: 0,
    keywords: [],
    sceneJson: '',
  }
})

function safeColor(value: string | undefined, fallback = 'none'): string {
  if (!value || value === 'transparent') return fallback
  return /^#[0-9a-f]{3,8}$/i.test(value) ? value : fallback
}

function rasterUrl(fileId: string | null | undefined): string | undefined {
  const url = fileId && parsed.value.files[fileId]?.dataURL
  return url && /^data:image\/(png|jpeg|webp|gif|bmp|avif);base64,/i.test(url) ? url : undefined
}

function elementTransform(el: PreviewElement): string {
  const deg = el.angle ? (el.angle * 180) / Math.PI : 0
  const cx = (el.width || 0) / 2
  const cy = (el.height || 0) / 2
  return deg ? `translate(${el.x} ${el.y}) rotate(${deg} ${cx} ${cy})` : `translate(${el.x} ${el.y})`
}

function diamondPoints(el: PreviewElement): string {
  const w = Math.abs(el.width || 0)
  const h = Math.abs(el.height || 0)
  return `${w / 2},0 ${w},${h / 2} ${w / 2},${h} 0,${h / 2}`
}

function polylinePoints(el: PreviewElement): string {
  return (el.points ?? []).map(([x, y]) => `${x},${y}`).join(' ')
}

function rectRadius(el: PreviewElement): number {
  if (!el.roundness) return 0
  return Math.min(Math.abs(el.width || 0), Math.abs(el.height || 0)) * 0.14
}

function textAnchor(el: PreviewElement): string {
  if (el.textAlign === 'center') return 'middle'
  if (el.textAlign === 'right') return 'end'
  return 'start'
}

function textX(el: PreviewElement): number {
  if (el.textAlign === 'center') return (el.width || 0) / 2
  if (el.textAlign === 'right') return el.width || 0
  return 0
}
</script>

<template>
  <img
    v-if="parsed.previewImageUrl"
    class="drawio-preview-img"
    :src="parsed.previewImageUrl"
    alt="画板预览"
    draggable="false"
  />
  <svg
    v-else-if="parsed.elements.length"
    class="drawing-svg-preview"
    :viewBox="parsed.viewBox"
    preserveAspectRatio="xMidYMid meet"
    aria-label="画板预览"
  >
    <defs>
      <marker
        :id="markerId"
        viewBox="0 0 10 10"
        refX="8.5"
        refY="5"
        markerWidth="6"
        markerHeight="6"
        orient="auto-start-reverse"
      >
        <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="context-stroke" />
      </marker>
    </defs>
    <g
      v-for="el in parsed.elements"
      :key="el.id"
      :transform="elementTransform(el)"
      :opacity="el.opacity != null ? Math.max(0.05, el.opacity / 100) : 1"
      :stroke="el.strokeColor === 'transparent' ? 'none' : safeColor(el.strokeColor, '#1e293b')"
      :fill="safeColor(el.backgroundColor, 'none')"
      :stroke-width="el.strokeWidth === 0 ? 0 : Math.max(1, el.strokeWidth ?? 1.5)"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <text
        v-if="el.type === 'text' && el.text"
        :font-size="el.fontSize || 16"
        :fill="safeColor(el.strokeColor, '#1e293b')"
        stroke="none"
        :text-anchor="textAnchor(el)"
        font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif"
      >
        <tspan
          v-for="(line, idx) in el.text.split('\n')"
          :key="idx"
          :x="textX(el)"
          :y="(el.fontSize || 16) * (0.95 + idx * (el.lineHeight || 1.25))"
        >{{ line }}</tspan>
      </text>
      <image
        v-else-if="el.type === 'image' && rasterUrl(el.fileId)"
        :href="rasterUrl(el.fileId)"
        :width="Math.abs(el.width || 0)"
        :height="Math.abs(el.height || 0)"
        preserveAspectRatio="xMidYMid meet"
      />
      <ellipse
        v-else-if="el.type === 'ellipse'"
        :cx="(el.width || 0) / 2"
        :cy="(el.height || 0) / 2"
        :rx="Math.abs(el.width || 0) / 2"
        :ry="Math.abs(el.height || 0) / 2"
      />
      <polygon
        v-else-if="el.type === 'diamond'"
        :points="diamondPoints(el)"
      />
      <polyline
        v-else-if="el.type === 'arrow' || el.type === 'line' || el.type === 'freedraw'"
        :points="polylinePoints(el)"
        fill="none"
        :marker-end="el.type === 'arrow' && el.endArrowhead !== null ? `url(#${markerId})` : undefined"
        :marker-start="el.type === 'arrow' && el.startArrowhead ? `url(#${markerId})` : undefined"
      />
      <rect
        v-else-if="el.type === 'frame'"
        :width="Math.abs(el.width || 0)"
        :height="Math.abs(el.height || 0)"
        rx="8"
        fill="none"
        stroke-dasharray="6 4"
      />
      <rect
        v-else
        :width="Math.abs(el.width || 0)"
        :height="Math.abs(el.height || 0)"
        :rx="rectRadius(el)"
        :ry="rectRadius(el)"
      />
    </g>
  </svg>
  <div v-else-if="parsed.engine === 'drawio' && parsed.elementCount > 0" class="drawing-svg-empty" aria-label="Draw.io 画板">
    <i class="ri-flow-chart" aria-hidden="true" />
    <span>Draw.io 画板</span>
  </div>
  <div v-else class="drawing-svg-empty" aria-label="空白画板">
    <i :class="parsed.engine === 'drawio' ? 'ri-flow-chart' : 'ri-artboard-line'" aria-hidden="true" />
    <span>空白画板</span>
  </div>
</template>

<style scoped>
.drawio-preview-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  object-position: center;
  user-select: none;
}
.drawing-svg-preview {
  display: block;
  width: 100%;
  height: 100%;
}
.drawing-svg-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  height: 100%;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.drawing-svg-empty i {
  font-size: var(--wao-font-stat);
  opacity: .72;
}
</style>
