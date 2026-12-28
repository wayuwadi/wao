<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { findMindMapDropTarget, findNodeWithParent, type DropPosition } from '@/utils/mindmap/commands'
import { countNodeDescendants, layoutMindMap, type LayoutNode } from '@/utils/mindmap/layout'
import {
  isImeProtected,
  markCompositionEnd,
  markCompositionStart,
  resolveMindMapKeyDown,
  type ImeGuardState,
} from '@/utils/mindmap/keyboard'
import {
  getBranchPalette,
  type MindMapColorMode,
  type MindMapDocumentV2,
  type MindMapStructure,
} from '@/utils/mindmap/types'

export interface MindMapViewport {
  scrollX: number
  scrollY: number
  zoom: number
}

export interface DragPreviewState {
  nodeId: string
  nodeText: string
  descendantCount?: number
  pointerX: number
  pointerY: number
  moved: boolean
  dropTarget: { nodeId: string; position: DropPosition } | null
}

const props = defineProps<{
  doc: MindMapDocumentV2 | null
  viewport: MindMapViewport
  selectedNodeId: string | null
  hoveredNodeId: string | null
  editingNodeId: string | null
  editingInitialText: string
  editingReplaceAll: boolean
  outlineOpen: boolean
  legacyDetected: boolean
  imeGuard: ImeGuardState
  externalDragPreview?: DragPreviewState | null
}>()

const emit = defineEmits<{
  'add-child': [nodeId: string]
  'add-sibling': [nodeId: string]
  'toggle-collapse': [nodeId: string]
  'toggle-structure': [structure: MindMapStructure]
  'toggle-color': [colorMode: MindMapColorMode]
  'center-map': []
  'toggle-outline': []
  'upgrade-legacy': []
  'reparent': [nodeId: string, targetId: string, position: DropPosition]
  'commit-edit': [nodeId: string, text: string, andAddChild: boolean]
  'direct-ime-edit': [nodeId: string, initialText: string]
  'editor-keydown': [event: KeyboardEvent]
  'proxy-paste': [event: ClipboardEvent]
  'proxy-copy': [event: ClipboardEvent]
}>()

const editorEl = ref<HTMLTextAreaElement | null>(null)
const draftText = ref('')
const localDrag = ref<DragPreviewState | null>(null)
let dragStart = { x: 0, y: 0 }
let cleanupLocalDrag: (() => void) | null = null

const layout = computed(() => (props.doc ? layoutMindMap(props.doc) : null))

const activeDrag = computed(() => localDrag.value ?? props.externalDragPreview ?? null)

function toScreen(sceneX: number, sceneY: number) {
  return {
    x: (sceneX + props.viewport.scrollX) * props.viewport.zoom,
    y: (sceneY + props.viewport.scrollY) * props.viewport.zoom,
  }
}

const visibleNodes = computed(() => {
  if (!layout.value || !props.doc) return []
  return layout.value.orderedNodes.map((item) => {
    const pos = toScreen(item.x, item.y)
    const width = item.width * props.viewport.zoom
    const height = item.height * props.viewport.zoom
    const branchColor =
      item.depth === 0
        ? ''
        : getBranchPalette(props.doc!.colorMode, item.branchIndex).stroke
      const isLeft = item.side === 'left'
      const outerSide: 'left' | 'right' = isLeft ? 'left' : 'right'
      const innerSide: 'left' | 'right' = isLeft ? 'right' : 'left'
      const foldSide: 'left' | 'right' = item.collapsed ? outerSide : innerSide
      return {
        item,
        x: pos.x,
        y: pos.y,
        width,
        height,
        branchColor,
        isSelected: props.selectedNodeId === item.node.id,
        isHovered: props.hoveredNodeId === item.node.id,
        isLeft,
        outerSide,
        innerSide,
        foldSide,
      }
  })
})

const selectedNodeBox = computed(() => {
  if (!props.selectedNodeId) return null
  return visibleNodes.value.find((n) => n.item.node.id === props.selectedNodeId) ?? null
})

const editingNodeBox = computed(() => {
  if (!props.editingNodeId) return null
  return visibleNodes.value.find((n) => n.item.node.id === props.editingNodeId) ?? null
})

const canFoldSelected = computed(() => {
  if (!props.doc || !props.selectedNodeId) return false
  const found = findNodeWithParent(props.doc.root, props.selectedNodeId)
  return Boolean(found && found.parent && found.node.children.length > 0)
})

const selectedIsCollapsed = computed(() => {
  if (!props.doc || !props.selectedNodeId) return false
  const found = findNodeWithParent(props.doc.root, props.selectedNodeId)
  return Boolean(found?.node.collapsed)
})

const editorBoxStyle = computed(() => {
  const box = editingNodeBox.value ?? selectedNodeBox.value
  if (!box) return {}
  if (!props.editingNodeId) {
    // Hidden IME proxy positioned right at the selected node so OS candidate window anchors accurately
    return {
      left: `${Math.round(box.x + 4)}px`,
      top: `${Math.round(box.y + 4)}px`,
    }
  }
  const fontSize = Math.max(12, Math.round(box.item.fontSize * props.viewport.zoom))
  return {
    left: `${Math.round(box.x)}px`,
    top: `${Math.round(box.y)}px`,
    minWidth: `${Math.max(88, Math.round(box.width))}px`,
    minHeight: `${Math.max(30, Math.round(box.height))}px`,
    fontSize: `${fontSize}px`,
  }
})

// Compute Xmind-style 50x18px rounded magnetic drop ghost & preview cubic Bézier path in screen coordinates
const dropGhost = computed(() => {
  const drag = activeDrag.value
  if (!drag || !drag.moved || !drag.dropTarget || !layout.value) return null
  const target = layout.value.nodes.get(drag.dropTarget.nodeId)
  if (!target) return null
  const tPos = toScreen(target.x, target.y)
  const tW = target.width * props.viewport.zoom
  const tH = target.height * props.viewport.zoom
  const isRight = target.side !== 'left'

  const ghostW = 50
  const ghostH = 18
  let gx: number
  let gy: number
  let px: number
  let py: number

  if (drag.dropTarget.position === 'child') {
    gx = isRight ? tPos.x + tW + 28 : tPos.x - 28 - ghostW
    gy = tPos.y + tH / 2 - ghostH / 2
    px = isRight ? tPos.x + tW : tPos.x
    py = tPos.y + tH / 2
  } else if (drag.dropTarget.position === 'before') {
    gx = tPos.x + 6
    gy = tPos.y - ghostH - 6
    const parentLayout = target.parentId ? layout.value.nodes.get(target.parentId) : null
    if (parentLayout) {
      const pPos = toScreen(parentLayout.x, parentLayout.y)
      px = isRight ? pPos.x + parentLayout.width * props.viewport.zoom : pPos.x
      py = pPos.y + (parentLayout.height * props.viewport.zoom) / 2
    } else {
      px = tPos.x
      py = tPos.y
    }
  } else {
    gx = tPos.x + 6
    gy = tPos.y + tH + 6
    const parentLayout = target.parentId ? layout.value.nodes.get(target.parentId) : null
    if (parentLayout) {
      const pPos = toScreen(parentLayout.x, parentLayout.y)
      px = isRight ? pPos.x + parentLayout.width * props.viewport.zoom : pPos.x
      py = pPos.y + (parentLayout.height * props.viewport.zoom) / 2
    } else {
      px = tPos.x
      py = tPos.y + tH
    }
  }

  const ex = isRight ? gx : gx + ghostW
  const ey = gy + ghostH / 2
  const mx = (px + ex) / 2
  const path = `M ${px.toFixed(1)} ${py.toFixed(1)} C ${mx.toFixed(1)} ${py.toFixed(1)}, ${mx.toFixed(1)} ${ey.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`
  return { gx, gy, ghostW, ghostH, path }
})

watch(
  () => [props.editingNodeId, props.editingInitialText, props.editingReplaceAll] as const,
  ([editId, initialText, replaceAll]) => {
    if (editId) {
      draftText.value = initialText
      void nextTick(() => {
        const el = editorEl.value
        if (!el) return
        el.focus({ preventScroll: true })
        if (replaceAll) {
          el.select()
        } else {
          el.selectionStart = el.selectionEnd = el.value.length
        }
      })
    } else {
      draftText.value = ''
    }
  },
  { immediate: true },
)

function focusProxy() {
  if (!props.selectedNodeId) return
  void nextTick(() => {
    editorEl.value?.focus({ preventScroll: true })
  })
}

defineExpose({ focusProxy })

function onCompositionStart() {
  markCompositionStart(props.imeGuard)
  if (!props.editingNodeId && props.selectedNodeId) {
    emit('direct-ime-edit', props.selectedNodeId, '')
  }
}

function onCompositionEnd() {
  markCompositionEnd(props.imeGuard, performance.now())
}

function onTextareaInput() {
  if (!props.editingNodeId && props.selectedNodeId && draftText.value.length > 0) {
    emit('direct-ime-edit', props.selectedNodeId, draftText.value)
  }
}

function onTextareaKeyDown(event: KeyboardEvent) {
  if (!props.editingNodeId) {
    // Proxy is in Focus State: forward to DrawingCanvas three-state shortcut handler
    emit('editor-keydown', event)
    return
  }

  const decision = resolveMindMapKeyDown(
    'edit',
    {
      key: event.key,
      keyCode: event.keyCode,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      repeat: event.repeat,
      isComposing: event.isComposing,
      now: performance.now(),
    },
    props.imeGuard,
  )

  if (decision.action === 'passthrough') {
    event.stopPropagation()
    return
  }
  if (decision.action === 'insert-newline') {
    event.preventDefault()
    event.stopPropagation()
    const el = editorEl.value
    if (el) {
      const start = el.selectionStart
      const end = el.selectionEnd
      draftText.value = `${draftText.value.slice(0, start)}\n${draftText.value.slice(end)}`
      void nextTick(() => {
        el.selectionStart = el.selectionEnd = start + 1
      })
    }
    return
  }
  if (decision.action === 'commit-edit') {
    event.preventDefault()
    event.stopPropagation()
    emit('commit-edit', props.editingNodeId, draftText.value, false)
    return
  }
  if (decision.action === 'commit-and-add-child') {
    event.preventDefault()
    event.stopPropagation()
    emit('commit-edit', props.editingNodeId, draftText.value, true)
  }
}

function onTextareaBlur() {
  if (!props.editingNodeId) return
  if (isImeProtected({ key: '', keyCode: 0, isComposing: false, now: performance.now() }, props.imeGuard)) return
  emit('commit-edit', props.editingNodeId, draftText.value, false)
}

function onTextareaPaste(event: ClipboardEvent) {
  if (props.editingNodeId) return
  emit('proxy-paste', event)
}

function onTextareaCopy(event: ClipboardEvent) {
  if (props.editingNodeId) return
  emit('proxy-copy', event)
}

function findClosestDropTarget(
  draggedId: string,
  screenX: number,
  screenY: number,
): { nodeId: string; position: DropPosition } | null {
  if (!props.doc || !layout.value) return null
  const zoom = Math.max(0.25, props.viewport.zoom)
  const sceneX = screenX / zoom - props.viewport.scrollX
  const sceneY = screenY / zoom - props.viewport.scrollY
  return findMindMapDropTarget(props.doc, layout.value, draggedId, sceneX, sceneY, zoom)
}

// Note: NEVER bind @mousedown.prevent on draggable handles for Mac WKWebView compatibility!
function startNodeDrag(event: PointerEvent, item: LayoutNode) {
  if (event.button !== 0 || item.depth === 0) return
  event.stopPropagation()
  cleanupLocalDrag?.()
  const overlay = (event.currentTarget as HTMLElement).closest('.mm-overlay-root') as HTMLElement | null
  if (!overlay) return
  const rect = overlay.getBoundingClientRect()
  const px = event.clientX - rect.left
  const py = event.clientY - rect.top
  dragStart = { x: px, y: py }
  localDrag.value = {
    nodeId: item.node.id,
    nodeText: item.node.text || '未命名主题',
    descendantCount: countNodeDescendants(item.node),
    pointerX: px,
    pointerY: py,
    moved: false,
    dropTarget: null,
  }

  const teardown = () => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onCancel)
    window.removeEventListener('keydown', onKeyDown, true)
    cleanupLocalDrag = null
  }

  const onMove = (moveEvent: PointerEvent) => {
    if (!localDrag.value) return
    const mx = moveEvent.clientX - rect.left
    const my = moveEvent.clientY - rect.top
    if (!localDrag.value.moved && Math.hypot(mx - dragStart.x, my - dragStart.y) >= 5) {
      localDrag.value.moved = true
    }
    localDrag.value.pointerX = mx
    localDrag.value.pointerY = my
    if (localDrag.value.moved) {
      localDrag.value.dropTarget = findClosestDropTarget(localDrag.value.nodeId, mx, my)
    }
  }

  const onCancel = () => {
    teardown()
    localDrag.value = null
  }

  const onKeyDown = (keyEvent: KeyboardEvent) => {
    if (keyEvent.key !== 'Escape') return
    keyEvent.preventDefault()
    keyEvent.stopPropagation()
    onCancel()
  }

  const onUp = () => {
    teardown()
    const finished = localDrag.value
    localDrag.value = null
    if (finished && finished.moved && finished.dropTarget) {
      emit('reparent', finished.nodeId, finished.dropTarget.nodeId, finished.dropTarget.position)
    }
  }

  cleanupLocalDrag = teardown
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onCancel)
  window.addEventListener('keydown', onKeyDown, true)
}

onBeforeUnmount(() => {
  cleanupLocalDrag?.()
  localDrag.value = null
})
</script>

<template>
  <div class="mm-overlay-root">
    <!-- Legacy v1 Mind Map Upgrade Banner -->
    <div
      v-if="legacyDetected"
      class="mm-legacy-banner"
      role="region"
      aria-label="旧版思维导图升级提示"
      @pointerdown.stop
    >
      <i class="ri-sparkling-line" aria-hidden="true" />
      <span>当前为旧版思维导图，升级后移除外框并启用自动排版与快捷键（可单步撤销）</span>
      <button type="button" class="mm-legacy-upgrade-btn" @click="emit('upgrade-legacy')">
        升级为新版导图
      </button>
    </div>

    <template v-if="doc">
      <!-- Magnetic Drag Drop Indicator SVG (50x18 rounded ghost + dashed cubic Bézier preview curve) -->
      <svg v-if="dropGhost" class="mm-drag-svg" aria-hidden="true">
        <path class="mm-drag-curve" :d="dropGhost.path" />
        <rect
          class="mm-drag-ghost-box"
          :x="dropGhost.gx"
          :y="dropGhost.gy"
          :width="dropGhost.ghostW"
          :height="dropGhost.ghostH"
          rx="5"
          ry="5"
        />
      </svg>

      <!-- Floating Drag Pill -->
      <div
        v-if="activeDrag && activeDrag.moved"
        class="mm-drag-floating-pill"
        :style="{ left: `${Math.round(activeDrag.pointerX + 14)}px`, top: `${Math.round(activeDrag.pointerY + 22)}px` }"
      >
        <span>{{ activeDrag.nodeText }}<template v-if="activeDrag.descendantCount"> (+{{ activeDrag.descendantCount }})</template></span>
        <span class="mm-drag-floating-hint">
          {{
            activeDrag.dropTarget
              ? activeDrag.dropTarget.position === 'child'
                ? '松手挂为子主题'
                : '松手插入同级排序'
              : '拖至目标节点附近吸附'
          }}
        </span>
      </div>

      <!-- Per-node Micro-interaction Controls (strictly 1 control per left/right side; drag bar at bottom-center) -->
      <template v-for="entry in visibleNodes" :key="entry.item.node.id">
        <!-- Fold / Unfold Count Pill:
             Expanded -> inner side (left on right-growing, right on balanced left-growing), 8px gap
             Collapsed -> outer side (with '+' hidden), showing hidden descendant count (8px outer breathing gap) -->
        <button
          v-if="entry.item.depth > 0 && entry.item.hasChildren && (entry.item.collapsed || (!activeDrag?.moved && (entry.isHovered || entry.isSelected)))"
          type="button"
          class="mm-fold-pill"
          :class="[`side-${entry.foldSide}`, { collapsed: entry.item.collapsed }]"
          :data-node-id="entry.item.node.id"
          :data-side="entry.foldSide"
          :style="{
            left: `${Math.round(entry.foldSide === 'left' ? entry.x - 8 : entry.x + entry.width + 8)}px`,
            top: `${Math.round(entry.y + entry.height / 2)}px`,
          }"
          :aria-label="entry.item.collapsed ? `展开 ${entry.item.hiddenDescendantCount} 个子节点` : '折叠分支'"
          :title="entry.item.collapsed ? '展开分支 (Cmd/Ctrl+/)' : '折叠分支 (Cmd/Ctrl+/)'"
          @pointerdown.stop
          @click.stop="emit('toggle-collapse', entry.item.node.id)"
        >
          {{ entry.item.collapsed ? entry.item.hiddenDescendantCount : '−' }}
        </button>

        <!-- Hover/Selected Quick-Add '+' Handle (always on outer side, 8px gap; hidden when collapsed or dragging) -->
        <button
          v-if="!entry.item.collapsed && !activeDrag?.moved && (entry.isHovered || entry.isSelected) && editingNodeId !== entry.item.node.id"
          type="button"
          class="mm-add-handle"
          :class="`side-${entry.outerSide}`"
          :data-node-id="entry.item.node.id"
          :data-side="entry.outerSide"
          :style="{
            left: `${Math.round(entry.outerSide === 'left' ? entry.x - 8 : entry.x + entry.width + 8)}px`,
            top: `${Math.round(entry.y + entry.height / 2)}px`,
          }"
          aria-label="添加子主题"
          title="添加子主题 (Tab)"
          @pointerdown.stop
          @click.stop="emit('add-child', entry.item.node.id)"
        >
          <i class="ri-add-line" aria-hidden="true" />
        </button>

        <!-- Bottom-center Horizontal Drag Grip for Non-Root Nodes (avoids top rotate handle & left/right controls; hidden while dragging; no @mousedown.prevent!) -->
        <button
          v-if="entry.item.depth > 0 && !activeDrag?.moved && (entry.isHovered || entry.isSelected) && editingNodeId !== entry.item.node.id"
          type="button"
          class="mm-drag-handle"
          :data-node-id="entry.item.node.id"
          data-side="bottom"
          :style="{
            left: `${Math.round(entry.x + entry.width / 2)}px`,
            top: `${Math.round(entry.y + entry.height + 7)}px`,
          }"
          aria-label="拖拽改挂父节点或调序"
          title="拖拽改挂父节点或调整同级顺序"
          @pointerdown="startNodeDrag($event, entry.item)"
        >
          <i class="ri-more-fill" aria-hidden="true" />
        </button>
      </template>

      <!-- Seamless Inline Node Editor / Hidden IME Proxy -->
      <textarea
        v-if="selectedNodeId"
        ref="editorEl"
        v-model="draftText"
        :class="editingNodeId ? 'mm-inline-editor' : 'mm-ime-proxy'"
        :style="editorBoxStyle"
        :aria-label="editingNodeId ? '编辑导图节点文字' : '思维导图键盘焦点代理'"
        :aria-hidden="!editingNodeId ? 'true' : undefined"
        :rows="Math.max(1, draftText.split('\n').length)"
        placeholder="输入主题…"
        @pointerdown.stop
        @compositionstart="onCompositionStart"
        @compositionend="onCompositionEnd"
        @input="onTextareaInput"
        @keydown="onTextareaKeyDown"
        @blur="onTextareaBlur"
        @paste="onTextareaPaste"
        @copy="onTextareaCopy"
      />

      <!-- Compact Floating Mind Map Toolbar (strictly reusing --wao-* semantic tokens) -->
      <div
        v-if="selectedNodeId"
        class="mm-floating-toolbar"
        role="toolbar"
        aria-label="思维导图工具条"
        @pointerdown.stop
      >
        <button
          type="button"
          class="mm-tb-btn primary"
          title="插入子主题 (Tab)"
          @click="emit('add-child', selectedNodeId)"
        >
          <i class="ri-node-tree" aria-hidden="true" />
          <span>子主题</span>
        </button>
        <button
          type="button"
          class="mm-tb-btn"
          title="插入同级主题 (Enter)"
          @click="emit('add-sibling', selectedNodeId)"
        >
          <i class="ri-git-branch-line" aria-hidden="true" />
          <span>同级</span>
        </button>
        <span class="mm-tb-sep" aria-hidden="true" />
        <button
          type="button"
          class="mm-tb-btn"
          :class="{ active: doc.structure === 'balanced' }"
          title="切换向右逻辑图 / 左右平衡导图"
          @click="emit('toggle-structure', doc.structure === 'logic-right' ? 'balanced' : 'logic-right')"
        >
          <i class="ri-mind-map" aria-hidden="true" />
          <span>{{ doc.structure === 'logic-right' ? '向右逻辑' : '左右平衡' }}</span>
        </button>
        <button
          type="button"
          class="mm-tb-btn"
          :class="{ active: doc.colorMode === 'rainbow' }"
          title="切换 6 色彩虹 / 极简单色"
          @click="emit('toggle-color', doc.colorMode === 'rainbow' ? 'mono' : 'rainbow')"
        >
          <i class="ri-palette-line" aria-hidden="true" />
          <span>{{ doc.colorMode === 'rainbow' ? '彩虹' : '单色' }}</span>
        </button>
        <span class="mm-tb-sep" aria-hidden="true" />
        <button
          type="button"
          class="mm-tb-btn"
          :disabled="!canFoldSelected"
          title="折叠/展开当前分支 (Cmd/Ctrl+/)"
          @click="emit('toggle-collapse', selectedNodeId)"
        >
          <i :class="selectedIsCollapsed ? 'ri-add-circle-line' : 'ri-indeterminate-circle-line'" aria-hidden="true" />
          <span>{{ selectedIsCollapsed ? '展开' : '折叠' }}</span>
        </button>
        <button
          type="button"
          class="mm-tb-btn"
          title="居中适配整张导图"
          @click="emit('center-map')"
        >
          <i class="ri-focus-3-line" aria-hidden="true" />
          <span>居中</span>
        </button>
        <button
          type="button"
          class="mm-tb-btn"
          :class="{ active: outlineOpen }"
          :aria-pressed="outlineOpen"
          title="打开/收起右侧轻量大纲"
          @click="emit('toggle-outline')"
        >
          <i class="ri-list-check-2" aria-hidden="true" />
          <span>大纲</span>
        </button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.mm-overlay-root {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 6;
  overflow: hidden;
}

.mm-legacy-banner {
  position: absolute;
  top: 66px;
  left: 50%;
  transform: translateX(-50%);
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding: 6px 12px;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-card);
  box-shadow: var(--wao-shadow-pop);
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  white-space: nowrap;
  max-width: calc(100% - 32px);
}

.mm-legacy-banner i {
  color: var(--wao-primary-text);
  font-size: var(--wao-font-reading);
}

.mm-legacy-upgrade-btn {
  height: 28px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  cursor: pointer;
}

.mm-legacy-upgrade-btn:hover {
  background: var(--wao-primary-hover);
}

.mm-drag-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.mm-drag-curve {
  fill: none;
  stroke: var(--wao-primary);
  stroke-width: 2;
  stroke-dasharray: 4 3;
}

.mm-drag-ghost-box {
  fill: var(--wao-primary-soft);
  stroke: var(--wao-primary);
  stroke-width: 1.75;
}

.mm-drag-floating-pill {
  position: absolute;
  z-index: 9;
  pointer-events: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  border-radius: var(--wao-radius-control);
  box-shadow: var(--wao-shadow-pop);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
}

.mm-drag-floating-hint {
  opacity: 0.85;
  font-weight: var(--wao-weight-body);
}

.mm-fold-pill {
  position: absolute;
  pointer-events: auto;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border: 1.5px solid var(--wao-primary);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-primary-text);
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  box-shadow: var(--wao-shadow-sm);
}

.mm-fold-pill.side-right,
.mm-add-handle.side-right {
  transform: translate(0, -50%);
}

.mm-fold-pill.side-left,
.mm-add-handle.side-left {
  transform: translate(-100%, -50%);
}

/* Transparent hover bridge between node border and side controls so cursor transit never flickers */
.mm-fold-pill.side-right::after,
.mm-add-handle.side-right::after {
  content: '';
  position: absolute;
  left: -12px;
  top: -6px;
  bottom: -6px;
  width: 12px;
}

.mm-fold-pill.side-left::after,
.mm-add-handle.side-left::after {
  content: '';
  position: absolute;
  right: -12px;
  top: -6px;
  bottom: -6px;
  width: 12px;
}

.mm-fold-pill.collapsed {
  background: var(--wao-primary-soft);
}

.mm-fold-pill:hover {
  background: var(--wao-primary);
  color: var(--wao-on-primary);
}

.mm-add-handle {
  position: absolute;
  pointer-events: auto;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1.5px solid var(--wao-primary);
  border-radius: 50%;
  background: var(--wao-bg-card);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-help);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  box-shadow: var(--wao-shadow-sm);
}

.mm-add-handle:hover {
  background: var(--wao-primary);
  color: var(--wao-on-primary);
}

.mm-drag-handle {
  position: absolute;
  transform: translateX(-50%);
  pointer-events: auto;
  width: 28px;
  height: 12px;
  padding: 0;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: grab;
  box-shadow: var(--wao-shadow-sm);
}

.mm-drag-handle::after {
  content: '';
  position: absolute;
  top: -10px;
  left: -6px;
  right: -6px;
  height: 10px;
}

.mm-drag-handle:hover {
  border-color: var(--wao-primary);
  color: var(--wao-primary-text);
  background: var(--wao-primary-soft);
}

.mm-ime-proxy {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: 0;
  border: 0;
  opacity: 0;
  pointer-events: none;
  resize: none;
  overflow: hidden;
  background: transparent;
  color: transparent;
}

.mm-inline-editor {
  position: absolute;
  pointer-events: auto;
  box-sizing: border-box;
  padding: 6px 10px;
  border: 2px solid var(--wao-primary);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-family: var(--wao-font);
  line-height: var(--wao-line-heading);
  outline: none;
  resize: none;
  box-shadow: var(--wao-focus-ring);
  z-index: 8;
}

.mm-floating-toolbar {
  position: absolute;
  bottom: var(--wao-space-2);
  left: 50%;
  transform: translateX(-50%);
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 4px 6px;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  box-shadow: var(--wao-shadow-pop);
  max-width: calc(100% - 32px);
  flex-wrap: nowrap;
  overflow-x: auto;
}

.mm-tb-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 30px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
  cursor: pointer;
}

.mm-tb-btn i {
  font-size: var(--wao-font-body);
}

.mm-tb-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.mm-tb-btn.active {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  border-color: var(--wao-primary-line);
}

.mm-tb-btn.primary {
  background: var(--wao-primary);
  color: var(--wao-on-primary);
}

.mm-tb-btn.primary:hover:not(:disabled) {
  background: var(--wao-primary-hover);
  color: var(--wao-on-primary);
}

.mm-tb-btn:disabled {
  opacity: 0.42;
  cursor: default;
}

.mm-tb-sep {
  width: 1px;
  height: 16px;
  background: var(--wao-divider);
  margin: 0 2px;
  flex-shrink: 0;
}
</style>
