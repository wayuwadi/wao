<script setup lang="ts">
import { computed, onBeforeUnmount, ref, toRaw } from 'vue'
import { TextSelection } from '@tiptap/pm/state'
import { NodeViewWrapper, NodeViewContent, type NodeViewProps } from '@tiptap/vue-3'
import {
  MIN_COLUMN_WIDTH_PCT,
  equalColumnWidths,
  normalizeColumnWidths,
} from '@/utils/columnWidths'

const props = defineProps<NodeViewProps>()

const stageRef = ref<HTMLElement | null>(null)
const draggingIndex = ref<number | null>(null)
const liveWidths = ref<number[] | null>(null)
let stopDragListeners: (() => void) | null = null

const isEditable = computed(() => props.editor.isEditable)
const columnCount = computed(() => Math.max(2, props.node.childCount))

const storedWidths = computed(() =>
  normalizeColumnWidths(props.node.attrs.colwidth, columnCount.value),
)
const hasCustomWidths = computed(() => !!storedWidths.value)

const effectiveWidths = computed<number[]>(() => {
  if (liveWidths.value && liveWidths.value.length === columnCount.value) return liveWidths.value
  return storedWidths.value ?? equalColumnWidths(columnCount.value)
})

const gridStyle = computed(() => ({
  gridTemplateColumns: effectiveWidths.value
    .map(width => `minmax(0, ${width.toFixed(3)}fr)`)
    .join(' '),
}))

// Exact center of gap k between column k and k+1:
// x(k) = cum% + (k + 0.5 - (cum / 100) * (N - 1)) * var(--col-gap)
const gutters = computed(() => {
  const widths = effectiveWidths.value
  const count = widths.length
  const list: { index: number; left: string; pairLabel: string }[] = []
  let cum = 0
  for (let index = 0; index < count - 1; index++) {
    cum += widths[index]!
    const gapFactor = index + 0.5 - (cum / 100) * (count - 1)
    const leftPct = Math.round(widths[index]!)
    const rightPct = Math.round(widths[index + 1]!)
    list.push({
      index,
      left: `calc(${cum.toFixed(4)}% + ${gapFactor.toFixed(4)} * var(--col-gap))`,
      pairLabel: `${leftPct}% / ${rightPct}%`,
    })
  }
  return list
})

function insertColumnAt(index: number) {
  const position = props.getPos()
  if (!props.editor.isEditable || position == null || props.node.childCount >= 5) return
  const column = props.editor.schema.nodes.column?.createAndFill()
  if (!column) return
  const node = toRaw(props.node)
  const clampedIndex = Math.max(0, Math.min(index, node.childCount))
  let insertPos = position + 1
  for (let i = 0; i < clampedIndex; i++) {
    insertPos += node.child(i).nodeSize
  }
  const nextCount = node.childCount + 1
  const tr = props.editor.state.tr.insert(insertPos, column)
  const prevWidths = normalizeColumnWidths(node.attrs.colwidth, node.childCount)
  if (prevWidths) {
    const share = 100 / nextCount
    const scale = (100 - share) / 100
    const nextWidths = prevWidths.map(w => Math.round(w * scale * 10) / 10)
    nextWidths.splice(clampedIndex, 0, Math.round(share * 10) / 10)
    tr.setNodeMarkup(position, undefined, {
      ...node.attrs,
      colwidth: normalizeColumnWidths(nextWidths, nextCount),
    })
  }
  const focusPos = Math.min(insertPos + 2, tr.doc.content.size)
  try {
    tr.setSelection(TextSelection.near(tr.doc.resolve(focusPos)))
  } catch {
    // Fallback to existing selection if node structure differs.
  }
  props.editor.view.dispatch(tr)
  props.editor.commands.focus()
}

function removeColumn() {
  const position = props.getPos()
  if (!props.editor.isEditable || position == null || props.node.childCount <= 2) return
  const node = toRaw(props.node)
  const last = node.lastChild!
  const end = position + node.nodeSize - 1
  const lastStart = end - last.nodeSize
  const tr = props.editor.state.tr.insert(lastStart - 1, last.content)
  tr.delete(tr.mapping.map(lastStart), tr.mapping.map(end))
  const prevWidths = normalizeColumnWidths(node.attrs.colwidth, node.childCount)
  if (prevWidths) {
    const merged = prevWidths.slice(0, -1)
    merged[merged.length - 1] =
      Math.round((merged[merged.length - 1]! + prevWidths[prevWidths.length - 1]!) * 10) / 10
    tr.setNodeMarkup(position, undefined, {
      ...node.attrs,
      colwidth: normalizeColumnWidths(merged, merged.length),
    })
  }
  props.editor.view.dispatch(tr)
  props.editor.commands.focus()
}

function equalizeColumns() {
  const position = props.getPos()
  if (!props.editor.isEditable || position == null || !hasCustomWidths.value) return
  const node = toRaw(props.node)
  const tr = props.editor.state.tr.setNodeMarkup(position, undefined, {
    ...node.attrs,
    colwidth: null,
  })
  props.editor.view.dispatch(tr)
  props.editor.commands.focus()
}

function cleanupDrag() {
  stopDragListeners?.()
  stopDragListeners = null
  draggingIndex.value = null
  liveWidths.value = null
}

function startResize(gutterIndex: number, event: PointerEvent) {
  if (!props.editor.isEditable || event.button !== 0) return
  const stage = stageRef.value
  if (!stage) return
  const grid = stage.querySelector<HTMLElement>('.editor-columns-content')
  const totalWidth = (grid ?? stage).getBoundingClientRect().width
  const count = columnCount.value
  const gapPx = grid ? Number.parseFloat(getComputedStyle(grid).columnGap) || 12 : 12
  const trackWidth = totalWidth - (count - 1) * gapPx
  if (trackWidth <= 40) return

  event.preventDefault()
  event.stopPropagation()
  cleanupDrag()

  const startX = event.clientX
  const baseWidths = [...effectiveWidths.value]
  const pairTotal = baseWidths[gutterIndex]! + baseWidths[gutterIndex + 1]!
  const minPct = Math.min(pairTotal / 2, Math.max(MIN_COLUMN_WIDTH_PCT, 100 / (count * 2)))
  let latest = baseWidths
  let moved = false

  draggingIndex.value = gutterIndex
  liveWidths.value = [...baseWidths]

  const onMove = (moveEvent: PointerEvent) => {
    const deltaPct = ((moveEvent.clientX - startX) / trackWidth) * 100
    if (Math.abs(deltaPct) > 0.2) moved = true
    const nextLeft = Math.max(minPct, Math.min(pairTotal - minPct, baseWidths[gutterIndex]! + deltaPct))
    const nextRight = pairTotal - nextLeft
    latest = [...baseWidths]
    latest[gutterIndex] = Math.round(nextLeft * 10) / 10
    latest[gutterIndex + 1] = Math.round(nextRight * 10) / 10
    liveWidths.value = latest
  }

  const onEnd = () => {
    const finalWidths = latest
    const didMove = moved
    cleanupDrag()
    if (!didMove) return
    const position = props.getPos()
    if (!props.editor.isEditable || position == null) return
    const node = toRaw(props.node)
    const normalized = normalizeColumnWidths(finalWidths, node.childCount)
    const tr = props.editor.state.tr.setNodeMarkup(position, undefined, {
      ...node.attrs,
      colwidth: normalized,
    })
    props.editor.view.dispatch(tr)
  }

  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onEnd)
  window.addEventListener('pointercancel', onEnd)
  stopDragListeners = () => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onEnd)
    window.removeEventListener('pointercancel', onEnd)
  }
}

onBeforeUnmount(cleanupDrag)
</script>

<template>
  <NodeViewWrapper
    class="editor-columns"
    :class="{
      'is-editable': isEditable,
      'is-dragging': draggingIndex !== null,
      'has-custom-widths': hasCustomWidths,
    }"
    :data-columns="node.childCount"
  >
    <div ref="stageRef" class="columns-stage">
      <NodeViewContent class="editor-columns-content" :style="gridStyle" />

      <template v-if="isEditable">
        <div
          v-for="gutter in gutters"
          :key="`gutter-${gutter.index}`"
          class="column-gutter"
          :class="{ dragging: draggingIndex === gutter.index }"
          contenteditable="false"
          :style="{ left: gutter.left }"
          title="拖动调整列宽，双击均分"
          @pointerdown="startResize(gutter.index, $event)"
          @dblclick.stop.prevent="equalizeColumns"
        >
          <span class="gutter-dot" aria-hidden="true" />
          <span class="gutter-line" aria-hidden="true" />
          <button
            v-if="node.childCount < 5"
            type="button"
            class="gutter-add"
            aria-label="在此插入一栏"
            title="在此插入一栏"
            @pointerdown.stop
            @mousedown.prevent
            @click.stop="insertColumnAt(gutter.index + 1)"
          >
            <i class="ri-add-line" aria-hidden="true" />
          </button>
          <span v-if="draggingIndex === gutter.index" class="gutter-ratio">{{ gutter.pairLabel }}</span>
        </div>

        <div
          v-if="node.childCount < 5"
          class="column-gutter column-gutter-end"
          contenteditable="false"
        >
          <span class="gutter-dot" aria-hidden="true" />
          <span class="gutter-line" aria-hidden="true" />
          <button
            type="button"
            class="gutter-add"
            aria-label="添加一栏"
            title="添加一栏"
            @pointerdown.stop
            @mousedown.prevent
            @click.stop="insertColumnAt(node.childCount)"
          >
            <i class="ri-add-line" aria-hidden="true" />
          </button>
        </div>

        <div class="columns-side-actions" contenteditable="false">
          <button
            v-if="hasCustomWidths"
            type="button"
            class="columns-side-btn active"
            aria-label="均分列宽"
            title="均分列宽"
            @mousedown.prevent
            @click="equalizeColumns"
          >
            <i class="ri-expand-left-right-line" aria-hidden="true" />
          </button>
          <button
            v-if="node.childCount > 2"
            type="button"
            class="columns-side-btn"
            aria-label="减少一栏"
            title="减少一栏，内容移到前一栏"
            @mousedown.prevent
            @click="removeColumn"
          >
            <i class="ri-subtract-line" aria-hidden="true" />
          </button>
        </div>
      </template>
    </div>
  </NodeViewWrapper>
</template>

<style scoped>
.editor-columns {
  --col-gap: 12px;
  position: relative;
  margin: var(--wao-space-2) 0;
}

.editor-columns.is-editable {
  padding-top: 12px;
  padding-right: 32px;
}

.editor-columns.is-dragging {
  user-select: none;
  cursor: col-resize;
}

.columns-stage {
  position: relative;
}

.editor-columns-content {
  display: grid;
  gap: var(--col-gap);
  align-items: stretch;
}

.editor-columns-content :deep(section[data-column]) {
  min-width: 0;
  min-height: 76px;
  padding: 10px 12px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.editor-columns.is-editable .editor-columns-content :deep(section[data-column]) {
  border-color: var(--wao-line);
}

.editor-columns.is-editable:hover .editor-columns-content :deep(section[data-column]),
.editor-columns.is-editable:focus-within .editor-columns-content :deep(section[data-column]),
.editor-columns.is-dragging .editor-columns-content :deep(section[data-column]) {
  border-color: var(--wao-line-control);
}

.editor-columns.is-editable .editor-columns-content :deep(section[data-column]:focus-within) {
  border-color: var(--wao-line-strong);
}

.editor-columns-content :deep(section[data-column] > :first-child) {
  margin-top: 0;
}

.editor-columns-content :deep(section[data-column] > :last-child) {
  margin-bottom: 0;
}

.column-gutter {
  position: absolute;
  top: -14px;
  bottom: 0;
  z-index: 4;
  width: 16px;
  transform: translateX(-50%);
  cursor: col-resize;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.column-gutter-end {
  left: calc(100% + 6px);
  cursor: default;
}

.gutter-dot {
  position: absolute;
  top: 5px;
  left: 50%;
  width: 4px;
  height: 4px;
  transform: translateX(-50%);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-line-strong);
  opacity: 0;
  transition: opacity 0.15s ease;
  pointer-events: none;
}

.editor-columns:hover .gutter-dot,
.editor-columns:focus-within .gutter-dot,
.editor-columns.is-dragging .gutter-dot {
  opacity: 1;
}

.gutter-line {
  position: absolute;
  top: 14px;
  bottom: 0;
  left: 50%;
  width: 2px;
  transform: translateX(-50%);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-link);
  opacity: 0;
  transition: opacity 0.14s ease;
  pointer-events: none;
}

.gutter-add {
  position: absolute;
  top: -4px;
  left: 50%;
  transform: translateX(-50%);
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid var(--wao-link);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-card);
  color: var(--wao-link);
  display: inline-grid;
  place-items: center;
  font-size: var(--wao-font-body);
  line-height: 1;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.14s ease, background-color 0.14s ease, color 0.14s ease;
}

.gutter-add:hover,
.gutter-add:focus-visible {
  background: var(--wao-link);
  color: var(--wao-on-primary);
}

.column-gutter:hover .gutter-dot,
.column-gutter:focus-within .gutter-dot,
.column-gutter.dragging .gutter-dot {
  opacity: 0;
}

.column-gutter:hover .gutter-line,
.column-gutter:focus-within .gutter-line,
.column-gutter.dragging .gutter-line {
  opacity: 1;
}

.column-gutter:hover .gutter-add,
.column-gutter:focus-within .gutter-add {
  opacity: 1;
}

.column-gutter.dragging .gutter-add {
  opacity: 0;
  pointer-events: none;
}

.gutter-ratio {
  position: absolute;
  top: -6px;
  left: 50%;
  transform: translateX(-50%);
  padding: 2px 6px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-text);
  color: var(--wao-bg-card);
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
  line-height: 1.3;
  white-space: nowrap;
  pointer-events: none;
}

.columns-side-actions {
  position: absolute;
  left: calc(100% + 14px);
  top: 4px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  opacity: 0;
  transition: opacity 0.15s ease;
}

.editor-columns:hover .columns-side-actions,
.editor-columns:focus-within .columns-side-actions {
  opacity: 1;
}

.columns-side-btn {
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-text-3);
  display: inline-grid;
  place-items: center;
  font-size: var(--wao-font-body);
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.columns-side-btn:hover,
.columns-side-btn:focus-visible {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.columns-side-btn.active {
  color: var(--wao-link);
}

.columns-side-btn.active:hover,
.columns-side-btn.active:focus-visible {
  background: var(--wao-link-hover-bg);
  color: var(--wao-link);
}

@media (max-width: 600px) {
  .editor-columns.is-editable {
    padding-top: 0;
    padding-right: 0;
    padding-bottom: 34px;
  }

  .editor-columns-content {
    grid-template-columns: 1fr !important;
  }

  .column-gutter:not(.column-gutter-end) {
    display: none;
  }

  .column-gutter-end {
    top: auto;
    bottom: -30px;
    left: 0;
    width: auto;
    height: 26px;
    transform: none;
  }

  .column-gutter-end .gutter-dot,
  .column-gutter-end .gutter-line {
    display: none;
  }

  .column-gutter-end .gutter-add {
    position: static;
    transform: none;
    opacity: 1;
    width: 28px;
    height: 28px;
  }

  .columns-side-actions {
    top: auto;
    bottom: -30px;
    left: 36px;
    flex-direction: row;
    opacity: 1;
  }

  .columns-side-btn {
    width: 28px;
    height: 28px;
  }
}

@media (pointer: coarse) {
  .gutter-add,
  .columns-side-btn {
    min-width: 36px;
    min-height: 36px;
  }
}
</style>
