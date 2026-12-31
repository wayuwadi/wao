<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, toRaw, watch } from 'vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { useDataStore } from '@/stores/data'
import { touchWikiDocsShallow } from '@/utils/wikiBacklinks'
import {
  buildKnowledgeGraph,
  DEFAULT_GRAPH_LABEL_MAX_CHARS,
  KNOWLEDGE_GRAPH_NODE_STYLES,
  searchKnowledgeGraphNodes,
  truncateGraphLabel,
  type KnowledgeGraphNode,
  type KnowledgeGraphNodeType,
  type KnowledgeGraphScope,
} from '@/utils/knowledgeGraph'

export interface KnowledgeGraphOpenPayload {
  type: KnowledgeGraphNodeType
  id: string
  kbId?: string
}

const props = withDefaults(
  defineProps<{
    focusKey?: string | null
    initialScope?: KnowledgeGraphScope
  }>(),
  {
    focusKey: null,
    initialScope: 'global',
  },
)

const emit = defineEmits<{
  close: []
  'open-node': [payload: KnowledgeGraphOpenPayload]
}>()

const data = useDataStore()

const MIN_ZOOM = 0.5
const MAX_ZOOM = 2.2
const ZOOM_STEP = 0.2
const DEFAULT_CANVAS_W = 960
const DEFAULT_CANVAS_H = 600

const scope = ref<KnowledgeGraphScope>(props.initialScope)
const localPivotKey = ref<string | null>(props.focusKey ?? null)
const searchQuery = ref('')
const activeTypes = ref<Record<KnowledgeGraphNodeType, boolean>>({
  doc: true,
  note: true,
  task: true,
})

const hoveredKey = ref<string | null>(null)
const selectedKey = ref<string | null>(null)

const canvasWrap = ref<HTMLElement | null>(null)
const canvasSize = ref({ width: DEFAULT_CANVAS_W, height: DEFAULT_CANVAS_H })
const zoom = ref(1)
const panX = ref(0)
const panY = ref(0)
const dragging = ref(false)

let dragStartX = 0
let dragStartY = 0
let dragOriginPanX = 0
let dragOriginPanY = 0
let resizeObserver: ResizeObserver | null = null

watch(
  () => props.focusKey,
  (next) => {
    if (next) localPivotKey.value = next
  },
)

const typeFilters: readonly KnowledgeGraphNodeType[] = ['doc', 'note', 'task']

const enabledTypeSet = computed(() => {
  const set = new Set<KnowledgeGraphNodeType>()
  for (const t of typeFilters) {
    if (activeTypes.value[t]) set.add(t)
  }
  return set
})

// 仅追踪浅层版本元数据以建立最小响应式依赖，绝不深扫 RichDocNode 代理树
const dataRevision = computed(() => {
  const docCount = touchWikiDocsShallow(data.docs)
  const taskCount = data.tasks.length
  const kbCount = data.kbs.length
  const archiveCount = Object.values(data.archivedDocIds ?? {}).reduce(
    (sum, list) => sum + (Array.isArray(list) ? list.length : 0),
    0,
  )
  return `${docCount}:${taskCount}:${kbCount}:${archiveCount}`
})

const graph = computed(() => {
  void dataRevision.value
  const archived = new Set<string>()
  const rawArchived = toRaw(data.archivedDocIds ?? {})
  for (const ids of Object.values(rawArchived)) {
    if (!Array.isArray(ids)) continue
    for (const id of ids) archived.add(id)
  }
  return buildKnowledgeGraph({
    docs: toRaw(data.docs),
    tasks: toRaw(data.tasks),
    kbs: toRaw(data.kbs),
    archivedIds: archived,
    scope: scope.value,
    focusKey: localPivotKey.value ?? props.focusKey,
    types: enabledTypeSet.value,
    width: DEFAULT_CANVAS_W,
    height: DEFAULT_CANVAS_H,
  })
})

const nodeByKey = computed(() => {
  const map = new Map<string, KnowledgeGraphNode>()
  for (const node of graph.value.nodes) map.set(node.key, node)
  return map
})

const adjacency = computed(() => {
  const map = new Map<string, Set<string>>()
  const link = (a: string, b: string) => {
    let set = map.get(a)
    if (!set) {
      set = new Set<string>()
      map.set(a, set)
    }
    set.add(b)
  }
  for (const edge of graph.value.edges) {
    link(edge.source, edge.target)
    link(edge.target, edge.source)
  }
  return map
})

const searchMatches = computed(() => searchKnowledgeGraphNodes(graph.value.nodes, searchQuery.value))
const searchMatchKeySet = computed(() => new Set(searchMatches.value.map((n) => n.key)))
const primarySearchMatch = computed(() => searchMatches.value[0] ?? null)
const hasActiveSearchMatches = computed(
  () => Boolean(searchQuery.value.trim()) && searchMatchKeySet.value.size > 0,
)
const isGraphEmpty = computed(() => graph.value.nodes.length === 0)

const selectedNode = computed(() => (selectedKey.value ? nodeByKey.value.get(selectedKey.value) ?? null : null))

const activeFocusKey = computed(() => hoveredKey.value)
const activeNeighborSet = computed(() => {
  const key = activeFocusKey.value
  if (!key) return null
  const set = new Set<string>([key])
  const neighbors = adjacency.value.get(key)
  if (neighbors) {
    for (const n of neighbors) set.add(n)
  }
  return set
})

const renderedEdges = computed(() => {
  const byKey = nodeByKey.value
  const focus = activeFocusKey.value
  const searchActive = !focus && hasActiveSearchMatches.value
  const matchedKeys = searchMatchKeySet.value
  const result: Array<{
    id: string
    source: string
    target: string
    x1: number
    y1: number
    x2: number
    y2: number
    highlighted: boolean
    dimmed: boolean
  }> = []

  for (const edge of graph.value.edges) {
    const s = byKey.get(edge.source)
    const t = byKey.get(edge.target)
    if (!s || !t) continue
    const dx = t.x - s.x
    const dy = t.y - s.y
    const dist = Math.hypot(dx, dy) || 1
    const startPad = s.radius + 2
    const endPad = t.radius + 7
    const ux = dx / dist
    const uy = dy / dist
    const x1 = dist > startPad + endPad ? s.x + ux * startPad : s.x
    const y1 = dist > startPad + endPad ? s.y + uy * startPad : s.y
    const x2 = dist > startPad + endPad ? t.x - ux * endPad : t.x
    const y2 = dist > startPad + endPad ? t.y - uy * endPad : t.y
    const highlighted = focus
      ? edge.source === focus || edge.target === focus
      : searchActive
        ? matchedKeys.has(edge.source) || matchedKeys.has(edge.target)
        : false
    const dimmed = (Boolean(focus) || searchActive) && !highlighted
    result.push({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      x1,
      y1,
      x2,
      y2,
      highlighted,
      dimmed,
    })
  }
  return result
})

const recentDocTarget = computed<KnowledgeGraphOpenPayload | null>(() => {
  void dataRevision.value
  const rawDocs = toRaw(data.docs)
  const rawArchived = toRaw(data.archivedDocIds ?? {})
  const archived = new Set<string>()
  for (const ids of Object.values(rawArchived)) {
    if (!Array.isArray(ids)) continue
    for (const id of ids) archived.add(id)
  }

  let best: { id: string; kbId?: string; isNote: boolean; ts: number } | null = null
  for (const doc of Object.values(rawDocs)) {
    const raw = toRaw(doc)
    if (!raw?.id || archived.has(raw.id)) continue
    if (raw.pageType === 'spreadsheet' || raw.pageType === 'drawing') continue
    const isNote = raw.kbId === 'kb-notes'
    const ts = Date.parse(raw.updated || raw.created || '') || 0
    if (!best || (!isNote && best.isNote) || (isNote === best.isNote && ts > best.ts)) {
      best = { id: raw.id, kbId: raw.kbId, isNote, ts }
    }
  }
  if (!best) return null
  return {
    type: best.isNote ? 'note' : 'doc',
    id: best.id,
    kbId: best.kbId,
  }
})

const zoomPercent = computed(() => `${Math.round(zoom.value * 100)}%`)

function clampZoom(value: number): number {
  return Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value)) * 100) / 100
}

function measureCanvas() {
  const el = canvasWrap.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  if (rect.width > 0 && rect.height > 0) {
    canvasSize.value = { width: rect.width, height: rect.height }
  }
}

function fitToView() {
  measureCanvas()
  const { width, height } = canvasSize.value
  const { bounds, nodes } = graph.value
  if (!nodes.length) {
    zoom.value = 1
    panX.value = 0
    panY.value = 0
    return
  }
  const pad = 40
  const availW = Math.max(120, width - pad * 2)
  const availH = Math.max(120, height - pad * 2)
  const scale = clampZoom(Math.min(1.15, availW / bounds.width, availH / bounds.height))
  const cx = (bounds.minX + bounds.maxX) / 2
  const cy = (bounds.minY + bounds.maxY) / 2
  zoom.value = scale
  panX.value = Math.round((width / 2 - cx * scale) * 10) / 10
  panY.value = Math.round((height / 2 - cy * scale) * 10) / 10
}

function centerOnNode(node: KnowledgeGraphNode, targetZoom?: number) {
  measureCanvas()
  const { width, height } = canvasSize.value
  const nextZoom = clampZoom(targetZoom ?? Math.max(zoom.value, 1.15))
  zoom.value = nextZoom
  panX.value = Math.round((width / 2 - node.x * nextZoom) * 10) / 10
  panY.value = Math.round((height / 2 - node.y * nextZoom) * 10) / 10
}

function adjustZoom(delta: number) {
  measureCanvas()
  const { width, height } = canvasSize.value
  const prev = zoom.value
  const next = clampZoom(prev + delta)
  if (next === prev) return
  const ratio = next / prev
  panX.value = Math.round((width / 2 - (width / 2 - panX.value) * ratio) * 10) / 10
  panY.value = Math.round((height / 2 - (height / 2 - panY.value) * ratio) * 10) / 10
  zoom.value = next
}

function onWheel(event: WheelEvent) {
  event.preventDefault()
  const el = canvasWrap.value
  const rect = el?.getBoundingClientRect()
  const cursorX = rect ? event.clientX - rect.left : canvasSize.value.width / 2
  const cursorY = rect ? event.clientY - rect.top : canvasSize.value.height / 2
  const factor = event.deltaY < 0 ? 1.12 : 0.89
  const prev = zoom.value
  const next = clampZoom(prev * factor)
  if (next === prev) return
  const ratio = next / prev
  panX.value = Math.round((cursorX - (cursorX - panX.value) * ratio) * 10) / 10
  panY.value = Math.round((cursorY - (cursorY - panY.value) * ratio) * 10) / 10
  zoom.value = next
}

function onPointerDown(event: PointerEvent) {
  if (event.button !== 0) return
  const target = event.target as Element | null
  if (target?.closest('[data-graph-node]')) return
  dragging.value = true
  dragStartX = event.clientX
  dragStartY = event.clientY
  dragOriginPanX = panX.value
  dragOriginPanY = panY.value
  window.addEventListener('pointermove', onWindowPointerMove)
  window.addEventListener('pointerup', onWindowPointerUp)
  window.addEventListener('pointercancel', onWindowPointerUp)
}

function onWindowPointerMove(event: PointerEvent) {
  if (!dragging.value) return
  panX.value = Math.round((dragOriginPanX + (event.clientX - dragStartX)) * 10) / 10
  panY.value = Math.round((dragOriginPanY + (event.clientY - dragStartY)) * 10) / 10
}

function onWindowPointerUp() {
  if (!dragging.value) return
  dragging.value = false
  window.removeEventListener('pointermove', onWindowPointerMove)
  window.removeEventListener('pointerup', onWindowPointerUp)
  window.removeEventListener('pointercancel', onWindowPointerUp)
}

function onCanvasBackgroundClick() {
  selectedKey.value = null
}

function toggleType(type: KnowledgeGraphNodeType) {
  activeTypes.value = { ...activeTypes.value, [type]: !activeTypes.value[type] }
}

function resetFilters() {
  scope.value = 'global'
  searchQuery.value = ''
  activeTypes.value = { doc: true, note: true, task: true }
}

function selectNode(node: KnowledgeGraphNode) {
  selectedKey.value = node.key
}

function openNode(node: KnowledgeGraphNode) {
  emit('open-node', { type: node.type, id: node.id, kbId: node.kbId })
}

function focusLocalFromSelected() {
  if (!selectedNode.value) return
  localPivotKey.value = selectedNode.value.key
  scope.value = 'local'
}

function openRecentDocument() {
  if (recentDocTarget.value) {
    emit('open-node', recentDocTarget.value)
    return
  }
  emit('close')
}

function isNodeDimmed(node: KnowledgeGraphNode): boolean {
  if (activeNeighborSet.value) {
    return !activeNeighborSet.value.has(node.key)
  }
  if (hasActiveSearchMatches.value) {
    return !searchMatchKeySet.value.has(node.key)
  }
  return false
}

function isNodeLabelVisible(node: KnowledgeGraphNode): boolean {
  if (hoveredKey.value === node.key) return true
  if (selectedKey.value === node.key) return true
  if (activeNeighborSet.value?.has(node.key)) return true
  if (searchMatchKeySet.value.has(node.key)) return true
  return node.showLabel
}

function displayNodeLabel(node: KnowledgeGraphNode): string {
  if (hoveredKey.value === node.key) return node.title
  return truncateGraphLabel(node.title, DEFAULT_GRAPH_LABEL_MAX_CHARS)
}

function nodeFillVar(type: KnowledgeGraphNodeType): string {
  return KNOWLEDGE_GRAPH_NODE_STYLES[type].fillVar
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    if (selectedKey.value) {
      selectedKey.value = null
      return
    }
    emit('close')
  }
}

watch(primarySearchMatch, (hit) => {
  if (!searchQuery.value.trim() || !hit) return
  selectedKey.value = hit.key
  centerOnNode(hit, Math.max(zoom.value, 1.25))
})

watch(
  [scope, () => graph.value.nodes.length],
  () => {
    if (selectedKey.value && !nodeByKey.value.has(selectedKey.value)) {
      selectedKey.value = null
    }
    void nextTick(() => {
      if (!searchQuery.value.trim()) fitToView()
    })
  },
)

onMounted(() => {
  if (data.loadStates.docs === 'idle') {
    void data.ensureDomainsLoaded?.(['docs', 'knowledge', 'tasks'])
  }
  measureCanvas()
  void nextTick(() => fitToView())
  if (typeof ResizeObserver !== 'undefined' && canvasWrap.value) {
    resizeObserver = new ResizeObserver(() => measureCanvas())
    resizeObserver.observe(canvasWrap.value)
  }
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('pointermove', onWindowPointerMove)
  window.removeEventListener('pointerup', onWindowPointerUp)
  window.removeEventListener('pointercancel', onWindowPointerUp)
  window.removeEventListener('keydown', onKeydown)
  resizeObserver?.disconnect()
  resizeObserver = null
})

defineExpose({ fitToView, centerOnNode })
</script>

<template>
  <section class="knowledge-graph-panel" aria-label="知识库关系图谱">
    <header class="graph-toolbar" data-tauri-drag-region="deep">
      <div class="toolbar-left">
        <div class="scope-switch" role="group" aria-label="图谱范围">
          <button
            type="button"
            class="scope-btn"
            :class="{ active: scope === 'global' }"
            :aria-pressed="scope === 'global'"
            @click="scope = 'global'"
          >
            全局图谱
          </button>
          <button
            type="button"
            class="scope-btn"
            :class="{ active: scope === 'local' }"
            :aria-pressed="scope === 'local'"
            @click="scope = 'local'"
          >
            当前 2 跳局部
          </button>
        </div>

        <div class="type-filters" role="group" aria-label="节点类型筛选">
          <button
            v-for="type in typeFilters"
            :key="type"
            type="button"
            class="type-chip"
            :class="[`type-${type}`, { active: activeTypes[type] }]"
            :aria-pressed="activeTypes[type]"
            @click="toggleType(type)"
          >
            <span class="type-dot" :class="`dot-${type}`" aria-hidden="true" />
            <span>{{ KNOWLEDGE_GRAPH_NODE_STYLES[type].label }}</span>
          </button>
        </div>
      </div>

      <div class="toolbar-right">
        <label class="graph-search" :class="{ disabled: isGraphEmpty }">
          <i class="ri-search-line" aria-hidden="true" />
          <input
            v-model="searchQuery"
            type="search"
            aria-label="搜索图谱节点"
            placeholder="搜索节点…"
            maxlength="120"
            :disabled="isGraphEmpty"
          />
          <span v-if="searchQuery.trim() && !isGraphEmpty" class="search-count" role="status">
            {{ searchMatches.length ? `${searchMatches.length} 项` : '无匹配' }}
          </span>
          <button
            v-if="searchQuery && !isGraphEmpty"
            type="button"
            class="search-clear"
            aria-label="清除节点搜索"
            @click="searchQuery = ''"
          >
            <i class="ri-close-line" aria-hidden="true" />
          </button>
        </label>

        <div class="canvas-controls" role="group" aria-label="画布缩放与视图控制">
          <button
            type="button"
            class="tool-icon-btn"
            aria-label="缩小画布"
            title="缩小"
            :disabled="isGraphEmpty || zoom <= MIN_ZOOM"
            @click="adjustZoom(-ZOOM_STEP)"
          >
            <i class="ri-subtract-line" aria-hidden="true" />
          </button>
          <span class="zoom-readout" :class="{ disabled: isGraphEmpty }" aria-live="polite">{{ zoomPercent }}</span>
          <button
            type="button"
            class="tool-icon-btn"
            aria-label="放大画布"
            title="放大"
            :disabled="isGraphEmpty || zoom >= MAX_ZOOM"
            @click="adjustZoom(ZOOM_STEP)"
          >
            <i class="ri-add-line" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="tool-btn"
            aria-label="居中适应画布"
            title="居中适应"
            :disabled="isGraphEmpty"
            @click="fitToView"
          >
            <i class="ri-focus-3-line" aria-hidden="true" />
            <span>居中适应</span>
          </button>
          <button
            type="button"
            class="tool-btn return-btn"
            aria-label="返回阅读"
            @click="emit('close')"
          >
            <i class="ri-arrow-left-line" aria-hidden="true" />
            <span>返回阅读</span>
          </button>
        </div>
      </div>
    </header>

    <div
      ref="canvasWrap"
      class="graph-stage"
      :class="{ dragging }"
      @wheel.prevent="onWheel"
      @pointerdown="onPointerDown"
      @click="onCanvasBackgroundClick"
    >
      <div v-if="graph.workspaceConnectedNodes === 0" class="graph-empty" role="status">
        <span class="empty-icon" aria-hidden="true"><i class="ri-mind-map" /></span>
        <h2>还没有双向引用连接</h2>
        <p>在任意文档或小记输入 <code>[[</code> 引用另一篇内容，即可自动织就你的知识图谱</p>
        <WaoButton class="empty-primary-btn" @click="openRecentDocument">
          <i class="ri-file-text-line" aria-hidden="true" />
          打开最近一篇文档
        </WaoButton>
      </div>

      <div v-else-if="graph.nodes.length === 0" class="graph-empty" role="status">
        <span class="empty-icon" aria-hidden="true"><i class="ri-node-tree" /></span>
        <h2>{{ scope === 'local' ? '当前内容暂无双向引用' : '当前筛选下没有关联节点' }}</h2>
        <p>
          {{
            scope === 'local'
              ? '切换至全局图谱可浏览知识库中的全部引用关系'
              : '调整上方类型筛选或切换至全局图谱继续探索'
          }}
        </p>
        <WaoButton variant="ghost" @click="resetFilters">查看全局图谱</WaoButton>
      </div>

      <svg
        v-else
        class="graph-svg"
        role="img"
        :aria-label="`知识库双向引用关系图谱，共 ${graph.nodes.length} 个节点、${graph.edges.length} 条引用关系`"
      >
        <defs>
          <marker
            id="wao-graph-arrow"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 1 2 L 8.5 5 L 1 8 z" class="arrow-path" />
          </marker>
          <marker
            id="wao-graph-arrow-active"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6.5"
            markerHeight="6.5"
            orient="auto-start-reverse"
          >
            <path d="M 1 2 L 8.5 5 L 1 8 z" class="arrow-path-active" />
          </marker>
        </defs>

        <g :transform="`translate(${panX}, ${panY}) scale(${zoom})`">
          <g class="graph-edges">
            <line
              v-for="edge in renderedEdges"
              :key="edge.id"
              :data-edge-source="edge.source"
              :data-edge-target="edge.target"
              :x1="edge.x1"
              :y1="edge.y1"
              :x2="edge.x2"
              :y2="edge.y2"
              class="graph-edge"
              :class="{ highlighted: edge.highlighted, dimmed: edge.dimmed }"
              :marker-end="edge.highlighted ? 'url(#wao-graph-arrow-active)' : 'url(#wao-graph-arrow)'"
            />
          </g>

          <g class="graph-nodes">
            <g
              v-for="node in graph.nodes"
              :key="node.key"
              :data-graph-node="node.key"
              :data-node-type="node.type"
              class="graph-node"
              :class="{
                hovered: hoveredKey === node.key,
                selected: selectedKey === node.key,
                matched: searchMatchKeySet.has(node.key),
                dimmed: isNodeDimmed(node),
              }"
              :transform="`translate(${node.x}, ${node.y})`"
              role="button"
              tabindex="0"
              :aria-label="`${KNOWLEDGE_GRAPH_NODE_STYLES[node.type].label}：${node.title}，入链 ${node.inDegree}，出链 ${node.outDegree}`"
              @mouseenter="hoveredKey = node.key"
              @mouseleave="hoveredKey === node.key && (hoveredKey = null)"
              @focus="hoveredKey = node.key"
              @blur="hoveredKey === node.key && (hoveredKey = null)"
              @click.stop="selectNode(node)"
              @dblclick.stop="openNode(node)"
              @keydown.enter.prevent="openNode(node)"
              @keydown.space.prevent="selectNode(node)"
            >
              <title>{{ node.title }}</title>
              <circle
                v-if="selectedKey === node.key || searchMatchKeySet.has(node.key)"
                :r="node.radius + 5"
                class="node-halo"
              />
              <circle
                :r="node.radius"
                class="node-circle"
                :style="{ fill: nodeFillVar(node.type) }"
              />
              <text
                v-if="isNodeLabelVisible(node)"
                :y="node.radius + 15"
                text-anchor="middle"
                class="node-label"
              >
                {{ displayNodeLabel(node) }}
              </text>
            </g>
          </g>
        </g>
      </svg>

      <div v-if="graph.nodes.length > 0" class="graph-status-pill" aria-live="polite">
        <span>{{ graph.nodes.length }} 节点</span>
        <span aria-hidden="true">·</span>
        <span>{{ graph.edges.length }} 连线</span>
        <span v-if="graph.truncated" class="truncated-note">（按连接度展示 Top 80）</span>
      </div>

      <aside
        v-if="selectedNode"
        class="node-preview-card"
        aria-label="节点预览"
        @click.stop
      >
        <div class="preview-head">
          <span class="preview-badge" :class="`badge-${selectedNode.type}`">
            <i :class="KNOWLEDGE_GRAPH_NODE_STYLES[selectedNode.type].icon" aria-hidden="true" />
            {{ KNOWLEDGE_GRAPH_NODE_STYLES[selectedNode.type].label }}
          </span>
          <span v-if="selectedNode.kbName && selectedNode.type === 'doc'" class="preview-kb">
            {{ selectedNode.kbName }}
          </span>
          <button
            type="button"
            class="preview-close"
            aria-label="关闭节点预览"
            @click="selectedKey = null"
          >
            <i class="ri-close-line" aria-hidden="true" />
          </button>
        </div>

        <h3 class="preview-title" :title="selectedNode.title">{{ selectedNode.title }}</h3>

        <p class="preview-metrics">
          <span>入链 <strong>{{ selectedNode.inDegree }}</strong></span>
          <span aria-hidden="true">·</span>
          <span>出链 <strong>{{ selectedNode.outDegree }}</strong></span>
        </p>

        <div class="preview-actions">
          <WaoButton size="sm" class="preview-open-btn" @click="openNode(selectedNode)">打开</WaoButton>
          <WaoButton
            v-if="scope === 'global'"
            size="sm"
            variant="secondary"
            class="preview-local-btn"
            @click="focusLocalFromSelected"
          >
            2 跳局部
          </WaoButton>
        </div>
      </aside>
    </div>
  </section>
</template>

<style scoped>
.knowledge-graph-panel {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  background: var(--wao-bg-sub);
  color: var(--wao-text);
}

.graph-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  min-height: 52px;
  padding: 6px var(--wao-space-2);
  border-bottom: 1px solid var(--wao-line);
  background: var(--wao-bg-card);
  flex-shrink: 0;
}

.toolbar-left,
.toolbar-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wao-space-1);
  min-width: 0;
}

.scope-switch {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-segment-track);
}

.scope-btn {
  min-height: 30px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-body);
  cursor: pointer;
  white-space: nowrap;
}

.scope-btn:hover {
  color: var(--wao-text);
}

.scope-btn.active {
  background: var(--wao-segment-active);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
  box-shadow: var(--wao-shadow-card-hover);
}

.type-filters {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.type-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  padding: 0 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  cursor: pointer;
  white-space: nowrap;
}

.type-chip:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.type-chip.active.type-doc {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.type-chip.active.type-note {
  border-color: var(--wao-conv-orca-line);
  background: var(--wao-conv-orca-bg);
  color: var(--wao-conv-orca-fg);
}

.type-chip.active.type-task {
  border-color: var(--wao-warning-line);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.type-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.dot-doc {
  background: var(--wao-primary);
}

.dot-note {
  background: var(--wao-conv-orca-fg);
}

.dot-task {
  background: var(--wao-warning);
}

.graph-search {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  width: 210px;
  max-width: 100%;
  padding: 0 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
}

.graph-search:focus-within {
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
}

.graph-search.disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.graph-search.disabled input {
  cursor: not-allowed;
}

.graph-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--wao-text);
  font-size: var(--wao-font-help);
}

.search-count {
  flex-shrink: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
}

.search-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
}

.search-clear:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.canvas-controls {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.tool-icon-btn,
.tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 32px;
  padding: 0 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
  white-space: nowrap;
}

.tool-icon-btn {
  width: 30px;
  padding: 0;
}

.tool-icon-btn:hover:not(:disabled),
.tool-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.tool-icon-btn:disabled,
.tool-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.return-btn {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.return-btn:hover {
  background: var(--wao-primary-soft-2);
  color: var(--wao-primary-text);
}

.zoom-readout {
  min-width: 42px;
  text-align: center;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
}

.zoom-readout.disabled {
  opacity: 0.45;
}

.graph-stage {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  cursor: grab;
  user-select: none;
}

.graph-stage.dragging {
  cursor: grabbing;
}

.graph-svg {
  display: block;
  width: 100%;
  height: 100%;
}

.arrow-path {
  fill: var(--wao-line-strong);
}

.arrow-path-active {
  fill: var(--wao-primary);
}

.graph-edge {
  stroke: var(--wao-line-strong);
  stroke-width: 1.4;
  stroke-linecap: round;
  opacity: 0.72;
  transition: opacity 0.14s ease, stroke 0.14s ease;
}

.graph-edge.highlighted {
  stroke: var(--wao-primary);
  stroke-width: 2;
  opacity: 1;
}

.graph-edge.dimmed {
  opacity: 0.16;
}

.graph-node {
  cursor: pointer;
  outline: none;
  transition: opacity 0.14s ease;
}

.graph-node.dimmed {
  opacity: 0.2;
}

.node-circle {
  stroke: var(--wao-bg-card);
  stroke-width: 2;
}

.graph-node:focus-visible .node-circle,
.graph-node.hovered .node-circle {
  stroke: var(--wao-text);
  stroke-width: 2.2;
}

.node-halo {
  fill: none;
  stroke: var(--wao-primary);
  stroke-width: 2;
  opacity: 0.85;
}

.node-label {
  fill: var(--wao-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-body);
  paint-order: stroke;
  stroke: var(--wao-bg-canvas, var(--wao-bg-sub));
  stroke-width: 3px;
  stroke-linejoin: round;
  pointer-events: none;
}

.graph-node.hovered .node-label,
.graph-node.selected .node-label,
.graph-node.matched .node-label {
  font-weight: var(--wao-weight-heading);
}

.graph-status-pill {
  position: absolute;
  left: var(--wao-space-2);
  bottom: var(--wao-space-2);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}

.truncated-note {
  color: var(--wao-text-2);
}

.node-preview-card {
  position: absolute;
  right: var(--wao-space-2);
  bottom: var(--wao-space-2);
  width: min(300px, calc(100% - 32px));
  padding: var(--wao-space-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-pop);
  cursor: default;
}

.preview-head {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}

.preview-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.badge-doc {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.badge-note {
  background: var(--wao-conv-orca-bg);
  color: var(--wao-conv-orca-fg);
}

.badge-task {
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.preview-kb {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.preview-close {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
}

.preview-close:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.preview-title {
  margin: 10px 0 6px;
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  line-height: var(--wao-line-heading);
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.preview-metrics {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 12px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
}

.preview-metrics strong {
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}

.preview-actions {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}

.preview-open-btn.wao-button,
.empty-primary-btn.wao-button {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.preview-open-btn.wao-button:hover:not(:disabled),
.preview-open-btn.wao-button:focus-visible:not(:disabled),
.empty-primary-btn.wao-button:hover:not(:disabled),
.empty-primary-btn.wao-button:focus-visible:not(:disabled) {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft-2);
  color: var(--wao-primary-text);
}

.preview-local-btn.wao-button {
  color: var(--wao-text-2);
}

.graph-empty {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: var(--wao-space-3);
  text-align: center;
  cursor: default;
}

.empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  border-radius: var(--wao-radius-card);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-title);
}

.graph-empty h2 {
  margin: 0;
  font-size: var(--wao-font-section);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}

.graph-empty p {
  max-width: 480px;
  margin: 0 0 6px;
  color: var(--wao-text-2);
  font-size: var(--wao-font-body);
  line-height: var(--wao-line-body);
}

.graph-empty code {
  padding: 1px 6px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  color: var(--wao-primary-text);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-help);
}

button:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: -2px;
}
</style>
