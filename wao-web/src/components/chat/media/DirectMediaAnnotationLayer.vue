<script setup lang="ts">
import type {
  DirectMediaAnnotationColor,
  DirectMediaAnnotationPoint,
  ScreenAnnotationItem,
} from '@/stores/directMedia'

export interface DraftScreenAnnotation {
  kind: 'stroke' | 'rect'
  color: DirectMediaAnnotationColor
  points: DirectMediaAnnotationPoint[]
}

defineProps<{
  items: ReadonlyArray<ScreenAnnotationItem>
  draft?: DraftScreenAnnotation | null
}>()

const VIEWBOX_SIZE = 1000

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function toCoord(value: number): number {
  return Math.round(clamp01(value) * VIEWBOX_SIZE * 10) / 10
}

function buildStrokePath(points: ReadonlyArray<DirectMediaAnnotationPoint>): string {
  if (points.length < 2) return ''
  const coords = points.map(([x, y]) => [toCoord(x), toCoord(y)] as const)
  let d = `M ${coords[0]![0]} ${coords[0]![1]}`
  if (coords.length === 2) {
    return `${d} L ${coords[1]![0]} ${coords[1]![1]}`
  }
  for (let i = 1; i < coords.length - 1; i += 1) {
    const [cx, cy] = coords[i]!
    const [nx, ny] = coords[i + 1]!
    const mx = Math.round(((cx + nx) / 2) * 10) / 10
    const my = Math.round(((cy + ny) / 2) * 10) / 10
    d += ` Q ${cx} ${cy} ${mx} ${my}`
  }
  const last = coords[coords.length - 1]!
  d += ` L ${last[0]} ${last[1]}`
  return d
}

function buildRectGeometry(points: ReadonlyArray<DirectMediaAnnotationPoint>): {
  x: number
  y: number
  width: number
  height: number
} | null {
  if (points.length < 2) return null
  const [x1, y1] = points[0]!
  const [x2, y2] = points[points.length - 1]!
  const left = toCoord(Math.min(x1, x2))
  const top = toCoord(Math.min(y1, y2))
  const right = toCoord(Math.max(x1, x2))
  const bottom = toCoord(Math.max(y1, y2))
  return {
    x: left,
    y: top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
  }
}

function shortSender(name: string): string {
  const clean = name.trim()
  if (!clean) return ''
  return clean.length > 6 ? clean.slice(0, 6) : clean
}

function badgePosStyle(item: ScreenAnnotationItem) {
  if (item.points.length === 0) {
    return { left: '1.000%', top: '7.500%' }
  }
  let minX = item.points[0]![0]
  let minY = item.points[0]![1]
  for (const [x, y] of item.points) {
    if (x < minX) minX = x
    if (y < minY) minY = y
  }
  const clampedLeft = Math.max(0.01, Math.min(0.86, clamp01(minX)))
  const clampedTop = Math.max(0.075, Math.min(0.95, clamp01(minY)))
  return {
    left: `${(clampedLeft * 100).toFixed(3)}%`,
    top: `${(clampedTop * 100).toFixed(3)}%`,
  }
}
</script>

<template>
  <div class="dm-annotation-layer" aria-hidden="true" data-testid="dm-annotation-layer">
    <svg
      class="dm-annotation-svg"
      :viewBox="`0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`"
      preserveAspectRatio="none"
    >
      <g
        v-for="item in items"
        :key="item.id"
        class="dm-annotation-item"
        :class="[`is-${item.color}`, { 'is-fading': item.fading }]"
        :data-annotation-id="item.id"
        :data-annotation-kind="item.kind"
        :data-annotation-color="item.color"
        :data-fading="item.fading ? 'true' : 'false'"
        data-testid="dm-annotation-item"
      >
        <template v-if="item.kind === 'stroke'">
          <path
            class="dm-annotation-halo"
            :d="buildStrokePath(item.points)"
            fill="none"
            vector-effect="non-scaling-stroke"
          />
          <path
            class="dm-annotation-stroke"
            :d="buildStrokePath(item.points)"
            fill="none"
            vector-effect="non-scaling-stroke"
          />
        </template>
        <template v-else-if="item.kind === 'rect' && buildRectGeometry(item.points)">
          <rect
            class="dm-annotation-rect-fill"
            :x="buildRectGeometry(item.points)!.x"
            :y="buildRectGeometry(item.points)!.y"
            :width="buildRectGeometry(item.points)!.width"
            :height="buildRectGeometry(item.points)!.height"
            rx="10"
            ry="10"
          />
          <rect
            class="dm-annotation-halo"
            :x="buildRectGeometry(item.points)!.x"
            :y="buildRectGeometry(item.points)!.y"
            :width="buildRectGeometry(item.points)!.width"
            :height="buildRectGeometry(item.points)!.height"
            rx="10"
            ry="10"
            fill="none"
            vector-effect="non-scaling-stroke"
          />
          <rect
            class="dm-annotation-rect-stroke"
            :x="buildRectGeometry(item.points)!.x"
            :y="buildRectGeometry(item.points)!.y"
            :width="buildRectGeometry(item.points)!.width"
            :height="buildRectGeometry(item.points)!.height"
            rx="10"
            ry="10"
            fill="none"
            vector-effect="non-scaling-stroke"
          />
        </template>
      </g>

      <g
        v-if="draft && draft.points.length >= 2"
        class="dm-annotation-item is-draft"
        :class="`is-${draft.color}`"
        data-testid="dm-annotation-draft"
      >
        <template v-if="draft.kind === 'stroke'">
          <path
            class="dm-annotation-halo"
            :d="buildStrokePath(draft.points)"
            fill="none"
            vector-effect="non-scaling-stroke"
          />
          <path
            class="dm-annotation-stroke"
            :d="buildStrokePath(draft.points)"
            fill="none"
            vector-effect="non-scaling-stroke"
          />
        </template>
        <template v-else-if="draft.kind === 'rect' && buildRectGeometry(draft.points)">
          <rect
            class="dm-annotation-rect-fill"
            :x="buildRectGeometry(draft.points)!.x"
            :y="buildRectGeometry(draft.points)!.y"
            :width="buildRectGeometry(draft.points)!.width"
            :height="buildRectGeometry(draft.points)!.height"
            rx="10"
            ry="10"
          />
          <rect
            class="dm-annotation-halo"
            :x="buildRectGeometry(draft.points)!.x"
            :y="buildRectGeometry(draft.points)!.y"
            :width="buildRectGeometry(draft.points)!.width"
            :height="buildRectGeometry(draft.points)!.height"
            rx="10"
            ry="10"
            fill="none"
            vector-effect="non-scaling-stroke"
          />
          <rect
            class="dm-annotation-rect-stroke"
            :x="buildRectGeometry(draft.points)!.x"
            :y="buildRectGeometry(draft.points)!.y"
            :width="buildRectGeometry(draft.points)!.width"
            :height="buildRectGeometry(draft.points)!.height"
            rx="10"
            ry="10"
            fill="none"
            vector-effect="non-scaling-stroke"
          />
        </template>
      </g>
    </svg>

    <div
      v-for="item in items"
      :key="`badge-${item.id}`"
      class="dm-annotation-badge"
      :class="[`is-${item.color}`, { 'is-fading': item.fading }]"
      :style="badgePosStyle(item)"
      data-testid="dm-annotation-badge"
    >
      <span class="dm-annotation-badge-dot" />
      <span v-if="shortSender(item.senderName)">{{ shortSender(item.senderName) }}</span>
    </div>
  </div>
</template>

<style scoped>
.dm-annotation-layer {
  position: absolute;
  inset: 0;
  z-index: 4;
  overflow: hidden;
  pointer-events: none;
}

.dm-annotation-svg {
  display: block;
  width: 100%;
  height: 100%;
}

.dm-annotation-item {
  --dm-ann-color: var(--wao-warning);
  opacity: 1;
  transition: opacity 0.8s ease-out;
}

.dm-annotation-item.is-amber,
.dm-annotation-badge.is-amber {
  --dm-ann-color: var(--wao-warning);
}

.dm-annotation-item.is-coral,
.dm-annotation-badge.is-coral {
  --dm-ann-color: var(--wao-danger);
}

.dm-annotation-item.is-indigo,
.dm-annotation-badge.is-indigo {
  --dm-ann-color: var(--wao-primary);
}

.dm-annotation-item.is-fading,
.dm-annotation-badge.is-fading {
  opacity: 0;
}

.dm-annotation-halo {
  stroke: var(--wao-dm-label-bg);
  stroke-width: 7px;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.dm-annotation-stroke {
  stroke: var(--dm-ann-color);
  stroke-width: 3.5px;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.dm-annotation-rect-stroke {
  stroke: var(--dm-ann-color);
  stroke-width: 3px;
  stroke-linejoin: round;
}

.dm-annotation-rect-fill {
  fill: var(--dm-ann-color);
  fill-opacity: 0.14;
}

.dm-annotation-badge {
  --dm-ann-color: var(--wao-warning);
  position: absolute;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 7px;
  border: 1px solid var(--wao-dm-pointer-badge-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-pointer-badge-bg);
  color: var(--wao-dm-pointer-badge-text);
  font-size: var(--wao-font-caption);
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
  transform: translate(4px, calc(-100% - 8px));
  transition: opacity 0.8s ease-out;
}

.dm-annotation-badge-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dm-ann-color);
}

@media (prefers-reduced-motion: reduce) {
  .dm-annotation-item,
  .dm-annotation-badge {
    transition: none;
  }
}
</style>
