<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import type { OrderedExcalidrawElement as Element } from '@excalidraw/excalidraw/element/types'
import {
  buildOrthogonalPreviewPath,
  computeDragPillPosition,
  computeFlowHandleSideGap,
  findFlowSnapTarget,
  getElementEdgeAnchor,
  getIncomingArrowSides,
  nextDiamondBranchLabel,
  type FlowPoint,
  type FlowSnapTarget,
  type FourWayDirection,
} from '@/utils/drawingFlow'
import {
  DRAWING_SEMANTIC_PRESETS,
  type DrawingSemanticPresetId,
} from '@/utils/drawingSemanticPresets'

export interface FlowViewport {
  scrollX: number
  scrollY: number
  zoom: number
}

interface FlowDragState {
  sourceId: string
  exitSide: FourWayDirection
  startScreen: FlowPoint
  pointerScreen: FlowPoint
  pointerScene: FlowPoint
  containerWidth: number
  containerHeight: number
  moved: boolean
  distancePx: number
  snapTarget: FlowSnapTarget | null
}

const props = defineProps<{
  elements: readonly Element[]
  viewport: FlowViewport
  selectedFlowElement: Element | null
  showPresetBar: boolean
  activePresetId: DrawingSemanticPresetId | null
}>()

const emit = defineEmits<{
  grow: [direction: FourWayDirection]
  'grow-at': [direction: FourWayDirection, center: FlowPoint]
  connect: [sourceId: string, targetId: string, exitSide: FourWayDirection, entrySide: FourWayDirection]
  'apply-preset': [presetId: DrawingSemanticPresetId]
}>()

const overlayRoot = ref<HTMLElement | null>(null)
const dragState = ref<FlowDragState | null>(null)
let cleanupDrag: (() => void) | null = null

const HANDLE_SIDES: readonly { dir: FourWayDirection; label: string }[] = [
  { dir: 'top', label: '向上生长流程节点（按住拖拽连线）' },
  { dir: 'right', label: '向右生长流程节点（按住拖拽连线）' },
  { dir: 'bottom', label: '向下生长流程节点（按住拖拽连线）' },
  { dir: 'left', label: '向左生长流程节点（按住拖拽连线）' },
]

function toScreen(sceneX: number, sceneY: number): FlowPoint {
  return {
    x: (sceneX + props.viewport.scrollX) * props.viewport.zoom,
    y: (sceneY + props.viewport.scrollY) * props.viewport.zoom,
  }
}

function toScene(screenX: number, screenY: number): FlowPoint {
  const zoom = Math.max(0.1, props.viewport.zoom)
  return {
    x: screenX / zoom - props.viewport.scrollX,
    y: screenY / zoom - props.viewport.scrollY,
  }
}

const sourceScreenBox = computed(() => {
  const el = props.selectedFlowElement
  if (!el) return null
  const pos = toScreen(el.x, el.y)
  return {
    x: pos.x,
    y: pos.y,
    width: el.width * props.viewport.zoom,
    height: el.height * props.viewport.zoom,
  }
})

const nextBranchLabel = computed(() => {
  const el = props.selectedFlowElement
  if (!el) return undefined
  return nextDiamondBranchLabel(props.elements, el)
})

const handlePositions = computed(() => {
  const box = sourceScreenBox.value
  const el = props.selectedFlowElement
  if (!box || !el) return []
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  // Smoothly scale side gap with zoom so handles stay clear of resize corners & diamond branch labels
  const sideGap = computeFlowHandleSideGap(props.viewport.zoom)
  const topGap = 42
  const incomingSides = getIncomingArrowSides(props.elements, el)
  const incomingExtra = 10
  return HANDLE_SIDES.map((entry) => {
    const gap = entry.dir === 'top'
      ? topGap + (incomingSides.has('top') ? incomingExtra : 0)
      : sideGap + (incomingSides.has(entry.dir) ? incomingExtra : 0)
    let x = cx
    let y = cy
    if (entry.dir === 'top') y = box.y - gap
    else if (entry.dir === 'right') x = box.x + box.width + gap
    else if (entry.dir === 'bottom') y = box.y + box.height + gap
    else x = box.x - gap
    const title = nextBranchLabel.value
      ? `${entry.label} · 自动标注「${nextBranchLabel.value}」`
      : entry.label
    return {
      ...entry,
      x: Math.round(x),
      y: Math.round(y),
      title,
    }
  })
})

const dragPreview = computed(() => {
  const drag = dragState.value
  if (!drag || !drag.moved) return null
  const target = drag.snapTarget
  const endScreen = target ? toScreen(target.anchor.x, target.anchor.y) : drag.pointerScreen
  const path = buildOrthogonalPreviewPath(drag.startScreen, endScreen, drag.exitSide, target?.entrySide)
  const targetBox = target
    ? {
        x: Math.round((target.element.x + props.viewport.scrollX) * props.viewport.zoom) - 5,
        y: Math.round((target.element.y + props.viewport.scrollY) * props.viewport.zoom) - 5,
        width: Math.round(target.element.width * props.viewport.zoom) + 10,
        height: Math.round(target.element.height * props.viewport.zoom) + 10,
      }
    : null
  const canCreateAtDrop = !target && drag.distancePx >= 48
  const branchTag = nextBranchLabel.value ? `「${nextBranchLabel.value}」` : ''
  const hint = target
    ? `松手${branchTag ? `以${branchTag}` : ''}连接到${target.label ? `「${target.label}」` : '目标图形'}`
    : canCreateAtDrop
      ? `松手在此新建${branchTag}节点`
      : '拖至目标图形吸附连线，或拖远新建节点'

  const estimatedWidth = Math.max(120, Math.min(280, hint.length * 12 + 24))
  const pillPos = computeDragPillPosition({
    targetBox,
    pointer: drag.pointerScreen,
    containerWidth: drag.containerWidth,
    containerHeight: drag.containerHeight,
    estimatedWidth,
  })

  return {
    path,
    endScreen,
    targetBox,
    canCreateAtDrop,
    hint,
    pillPos,
  }
})

const activePresetLabel = computed(() => {
  if (!props.activePresetId) return ''
  return DRAWING_SEMANTIC_PRESETS.find((p) => p.id === props.activePresetId)?.label ?? ''
})

// Iron rule: NEVER bind @mousedown.prevent on draggable handles (preserves Mac WKWebView compatibility).
function onHandlePointerDown(event: PointerEvent, direction: FourWayDirection) {
  if (event.button !== 0 || !props.selectedFlowElement) return
  event.stopPropagation()
  cleanupDrag?.()

  const source = props.selectedFlowElement
  const rootEl = overlayRoot.value
  if (!rootEl) return
  const rect = rootEl.getBoundingClientRect()
  const startClientX = event.clientX
  const startClientY = event.clientY
  const startSceneAnchor = getElementEdgeAnchor(source, direction, 2)
  const startScreen = toScreen(startSceneAnchor.x, startSceneAnchor.y)
  const pointerId = event.pointerId

  dragState.value = {
    sourceId: source.id,
    exitSide: direction,
    startScreen,
    pointerScreen: { x: event.clientX - rect.left, y: event.clientY - rect.top },
    pointerScene: toScene(event.clientX - rect.left, event.clientY - rect.top),
    containerWidth: rect.width,
    containerHeight: rect.height,
    moved: false,
    distancePx: 0,
    snapTarget: null,
  }

  const teardown = () => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onCancel)
    window.removeEventListener('keydown', onKeyDown, true)
    cleanupDrag = null
  }

  const onMove = (moveEvent: PointerEvent) => {
    if (moveEvent.pointerId !== pointerId || !dragState.value) return
    const mx = moveEvent.clientX - rect.left
    const my = moveEvent.clientY - rect.top
    const dist = Math.hypot(moveEvent.clientX - startClientX, moveEvent.clientY - startClientY)
    if (!dragState.value.moved && dist >= 6) {
      dragState.value.moved = true
    }
    dragState.value.distancePx = dist
    dragState.value.pointerScreen = { x: mx, y: my }
    const scenePt = toScene(mx, my)
    dragState.value.pointerScene = scenePt
    if (dragState.value.moved) {
      const snapPadding = 26 / Math.max(0.5, props.viewport.zoom)
      dragState.value.snapTarget = findFlowSnapTarget(
        props.elements,
        source.id,
        scenePt.x,
        scenePt.y,
        direction,
        startSceneAnchor,
        snapPadding,
      )
    }
  }

  const onCancel = () => {
    teardown()
    dragState.value = null
  }

  const onKeyDown = (keyEvent: KeyboardEvent) => {
    if (keyEvent.key !== 'Escape') return
    keyEvent.preventDefault()
    keyEvent.stopPropagation()
    onCancel()
  }

  const onUp = (upEvent: PointerEvent) => {
    if (upEvent.pointerId !== pointerId) return
    teardown()
    const finished = dragState.value
    dragState.value = null
    if (!finished) return

    if (!finished.moved) {
      emit('grow', direction)
      return
    }
    if (finished.snapTarget) {
      emit(
        'connect',
        finished.sourceId,
        finished.snapTarget.element.id,
        finished.exitSide,
        finished.snapTarget.entrySide,
      )
      return
    }
    if (finished.distancePx >= 48) {
      emit('grow-at', direction, finished.pointerScene)
    }
  }

  cleanupDrag = teardown
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onCancel)
  window.addEventListener('keydown', onKeyDown, true)
}

onBeforeUnmount(() => {
  cleanupDrag?.()
  dragState.value = null
})
</script>

<template>
  <div ref="overlayRoot" class="flow-overlay-root">
    <!-- Magnetic Snap Highlight Box + Orthogonal Drag Preview SVG -->
    <template v-if="dragPreview">
      <div
        v-if="dragPreview.targetBox"
        class="flow-magnet-box"
        aria-hidden="true"
        :style="{
          left: `${dragPreview.targetBox.x}px`,
          top: `${dragPreview.targetBox.y}px`,
          width: `${dragPreview.targetBox.width}px`,
          height: `${dragPreview.targetBox.height}px`,
        }"
      />
      <svg class="flow-drag-svg" aria-hidden="true">
        <path class="flow-drag-path" :d="dragPreview.path" />
        <circle
          class="flow-drag-anchor"
          :cx="dragPreview.endScreen.x"
          :cy="dragPreview.endScreen.y"
          r="5"
        />
      </svg>
      <div
        class="flow-drag-pill"
        :data-flipped="dragPreview.pillPos.flippedAbove ? 'above' : 'below'"
        :style="{
          left: `${dragPreview.pillPos.left}px`,
          top: `${dragPreview.pillPos.top}px`,
        }"
      >
        <span>{{ dragPreview.hint }}</span>
      </div>
    </template>

    <!-- 4-Way Outer '+' Growth Handles (strictly single non-mindmap flow shape, hidden while dragging) -->
    <template v-if="selectedFlowElement && !dragState?.moved">
      <button
        v-for="handle in handlePositions"
        :key="handle.dir"
        type="button"
        class="flow-grow-handle"
        :class="`dir-${handle.dir}`"
        :data-flow-direction="handle.dir"
        :style="{ left: `${handle.x}px`, top: `${handle.y}px` }"
        :aria-label="handle.title"
        :title="handle.title"
        @pointerdown="onHandlePointerDown($event, handle.dir)"
      >
        <i class="ri-add-line" aria-hidden="true" />
      </button>
    </template>

    <!-- D7: Compact Floating 6-Dot Feishu Semantic Color Preset Bar -->
    <div
      v-if="showPresetBar && !dragState?.moved"
      class="flow-preset-bar"
      role="toolbar"
      aria-label="语义配色预设"
      @pointerdown.stop
    >
      <span class="flow-preset-label">语义配色</span>
      <div class="flow-preset-dots" role="radiogroup" aria-label="选择语义配色">
        <button
          v-for="preset in DRAWING_SEMANTIC_PRESETS"
          :key="preset.id"
          type="button"
          role="radio"
          class="flow-preset-dot"
          :class="[`preset-${preset.id}`, { active: activePresetId === preset.id }]"
          :data-preset-id="preset.id"
          :aria-checked="activePresetId === preset.id"
          :aria-label="`应用${preset.label}配色`"
          :title="`${preset.label}（描边+浅底+高对比文字）`"
          @click="emit('apply-preset', preset.id)"
        >
          <span class="flow-preset-dot-core" aria-hidden="true" />
        </button>
      </div>
      <span v-if="activePresetLabel" class="flow-preset-active-name">{{ activePresetLabel }}</span>
    </div>
  </div>
</template>

<style scoped>
.flow-overlay-root {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 5;
  overflow: hidden;
}

.flow-grow-handle {
  position: absolute;
  pointer-events: auto;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1.5px solid var(--wao-drawing-handle-border);
  border-radius: 50%;
  background: var(--wao-drawing-handle-bg);
  color: var(--wao-drawing-handle-fg);
  box-shadow: var(--wao-drawing-handle-shadow);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--wao-font-body);
  line-height: 1;
  cursor: pointer;
  transform: translate(-50%, -50%);
  transition: transform 0.14s ease, background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}

.flow-grow-handle:hover {
  background: var(--wao-drawing-handle-hover-bg);
  color: var(--wao-drawing-handle-hover-fg);
  transform: translate(-50%, -50%) scale(1.14);
}

.flow-grow-handle:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.flow-drag-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.flow-drag-path {
  fill: none;
  stroke: var(--wao-drawing-magnet-stroke);
  stroke-width: 2;
  stroke-dasharray: 5 4;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.flow-drag-anchor {
  fill: var(--wao-drawing-magnet-stroke);
  stroke: var(--wao-bg-card);
  stroke-width: 2;
}

.flow-magnet-box {
  position: absolute;
  pointer-events: none;
  border: 2px solid var(--wao-drawing-magnet-stroke);
  border-radius: var(--wao-radius-card);
  background: var(--wao-drawing-magnet-fill);
  box-shadow: var(--wao-drawing-magnet-ring);
}

.flow-drag-pill {
  position: absolute;
  z-index: 8;
  pointer-events: none;
  padding: 4px 10px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  box-shadow: var(--wao-shadow-pop);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
  transform: translateX(-50%);
}

.flow-preset-bar {
  position: absolute;
  left: 50%;
  bottom: 18px;
  transform: translateX(-50%);
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding: 5px 10px;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  box-shadow: var(--wao-shadow-pop);
  max-width: calc(100% - 24px);
  white-space: nowrap;
}

.flow-preset-label {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  padding-right: 2px;
}

.flow-preset-dots {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.flow-preset-dot {
  position: relative;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: transform 0.12s ease;
}

.flow-preset-dot:hover {
  transform: scale(1.14);
}

.flow-preset-dot:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}

.flow-preset-dot-core {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 1.5px solid var(--wao-bg-card);
  display: block;
}

.flow-preset-dot.preset-gray .flow-preset-dot-core {
  background: var(--wao-drawing-tone-neutral);
}
.flow-preset-dot.preset-blue .flow-preset-dot-core {
  background: var(--wao-drawing-tone-primary);
}
.flow-preset-dot.preset-green .flow-preset-dot-core {
  background: var(--wao-drawing-tone-success);
}
.flow-preset-dot.preset-amber .flow-preset-dot-core {
  background: var(--wao-drawing-tone-warning);
}
.flow-preset-dot.preset-red .flow-preset-dot-core {
  background: var(--wao-drawing-tone-danger);
}
.flow-preset-dot.preset-purple .flow-preset-dot-core {
  background: var(--wao-drawing-tone-accent);
}

.flow-preset-dot.active {
  background: var(--wao-primary-soft);
}
.flow-preset-dot.active .flow-preset-dot-core {
  transform: scale(1.06);
  border-color: var(--wao-primary);
}

.flow-preset-active-name {
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  padding-left: 6px;
  border-left: 1px solid var(--wao-divider);
}

@container drawing-surface (max-width: 860px) {
  .flow-preset-label,
  .flow-preset-active-name {
    display: none;
  }
}

@container drawing-surface (max-width: 700px) {
  .flow-preset-bar {
    bottom: 64px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .flow-grow-handle,
  .flow-preset-dot {
    transition: none;
  }
}
</style>
