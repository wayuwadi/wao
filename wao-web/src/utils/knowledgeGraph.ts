import { toRaw } from 'vue'
import type { Backlink, Doc, KnowledgeBase, Task } from '@/types'
import { buildWikiBacklinkIndex, getCachedWaoLinksFromDoc } from '@/utils/wikiBacklinks'

export type KnowledgeGraphNodeType = 'doc' | 'note' | 'task'
export type KnowledgeGraphScope = 'global' | 'local'

export interface KnowledgeGraphNodeStyle {
  type: KnowledgeGraphNodeType
  label: string
  icon: string
  fillVar: string
  textVar: string
  softBgVar: string
  lineVar: string
}

export const KNOWLEDGE_GRAPH_NODE_STYLES: Readonly<Record<KnowledgeGraphNodeType, KnowledgeGraphNodeStyle>> =
  Object.freeze({
    doc: Object.freeze({
      type: 'doc',
      label: '文档',
      icon: 'ri-file-text-line',
      fillVar: 'var(--wao-primary)',
      textVar: 'var(--wao-primary-text)',
      softBgVar: 'var(--wao-primary-soft)',
      lineVar: 'var(--wao-primary-line)',
    }),
    note: Object.freeze({
      type: 'note',
      label: '小记',
      icon: 'ri-quill-pen-fill',
      fillVar: 'var(--wao-conv-orca-fg)',
      textVar: 'var(--wao-conv-orca-fg)',
      softBgVar: 'var(--wao-conv-orca-bg)',
      lineVar: 'var(--wao-conv-orca-line)',
    }),
    task: Object.freeze({
      type: 'task',
      label: '待办',
      icon: 'ri-checkbox-circle-line',
      fillVar: 'var(--wao-warning)',
      textVar: 'var(--wao-warning-strong)',
      softBgVar: 'var(--wao-warning-bg)',
      lineVar: 'var(--wao-warning-line)',
    }),
  })

export interface KnowledgeGraphNode {
  id: string
  key: string
  type: KnowledgeGraphNodeType
  title: string
  kbId?: string
  kbName?: string
  updated?: string
  inDegree: number
  outDegree: number
  degree: number
  radius: number
  showLabel: boolean
  x: number
  y: number
}

export interface KnowledgeGraphEdge {
  id: string
  source: string
  target: string
  snippet?: string
}

export interface KnowledgeGraphBounds {
  minX: number
  maxX: number
  minY: number
  maxY: number
  width: number
  height: number
}

export interface KnowledgeGraphResult {
  nodes: KnowledgeGraphNode[]
  edges: KnowledgeGraphEdge[]
  totalConnectedNodes: number
  totalEdges: number
  workspaceConnectedNodes: number
  truncated: boolean
  effectiveFocusKey: string | null
  bounds: KnowledgeGraphBounds
}

export interface BuildKnowledgeGraphInput {
  docs: Record<string, Doc> | Iterable<Doc>
  tasks?: Iterable<Task>
  kbs?: Iterable<KnowledgeBase>
  archivedIds?: ReadonlySet<string>
  noteKbIds?: ReadonlySet<string>
  scope?: KnowledgeGraphScope
  focusKey?: string | null
  types?: ReadonlySet<KnowledgeGraphNodeType>
  maxNodes?: number
  maxSteps?: number
  width?: number
  height?: number
}

interface RawNodeMeta {
  id: string
  key: string
  type: KnowledgeGraphNodeType
  title: string
  kbId?: string
  kbName?: string
  updated?: string
}

export const DEFAULT_GRAPH_LABEL_MAX_CHARS = 11
export const MIN_GRAPH_NODE_CENTER_DIST = 140

const DEFAULT_MAX_NODES = 80
const MAX_LAYOUT_STEPS = 120
const DEFAULT_LAYOUT_STEPS = 96
const DEFAULT_WIDTH = 960
const DEFAULT_HEIGHT = 600
const MIN_RADIUS = 6
const MAX_RADIUS = 14
const HARD_MIN_CENTER_DIST = 146
const DETERMINISTIC_SEED = 0x57414f37
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

/** 画布默认节点单行标签截断（默认最多 11 字符，超出省略号；Hover / 预览卡展示全称）。 */
export function truncateGraphLabel(
  title: string,
  maxLen: number = DEFAULT_GRAPH_LABEL_MAX_CHARS,
): string {
  const limit = Math.max(2, Math.floor(maxLen))
  if (title.length <= limit) return title
  return `${title.slice(0, limit - 1)}…`
}

function unwrap<T>(value: T): T {
  return value && typeof value === 'object' ? toRaw(value) : value
}

function iterateDocs(docs: Record<string, Doc> | Iterable<Doc>): Doc[] {
  const raw = unwrap(docs)
  if (!raw) return []
  if (typeof (raw as Iterable<Doc>)[Symbol.iterator] === 'function') {
    const out: Doc[] = []
    for (const item of raw as Iterable<Doc>) {
      const unwrapped = unwrap(item)
      if (unwrapped?.id) out.push(unwrapped)
    }
    return out
  }
  const out: Doc[] = []
  const record = raw as Record<string, Doc>
  for (const key in record) {
    const unwrapped = unwrap(record[key])
    if (unwrapped?.id) out.push(unwrapped)
  }
  return out
}

function iterateTasks(tasks?: Iterable<Task>): Task[] {
  if (!tasks) return []
  const raw = unwrap(tasks)
  if (!raw) return []
  const out: Task[] = []
  for (const item of raw) {
    const unwrapped = unwrap(item)
    if (unwrapped?.id && unwrapped.status !== '已放弃') out.push(unwrapped)
  }
  return out
}

function iterateKbs(kbs?: Iterable<KnowledgeBase>): KnowledgeBase[] {
  if (!kbs) return []
  const raw = unwrap(kbs)
  if (!raw) return []
  const out: KnowledgeBase[] = []
  for (const item of raw) {
    const unwrapped = unwrap(item)
    if (unwrapped?.id) out.push(unwrapped)
  }
  return out
}

function resolveDocTitle(doc: Doc, isNote: boolean): string {
  const title = doc.title?.trim()
  if (title) return title
  const rawContent = unwrap(doc.content)
  const md = typeof rawContent?.markdown === 'string' ? rawContent.markdown : ''
  const firstLine = md
    .split(/\r?\n/)
    .map((line) => line.replace(/[#>*`~_\[\]()]+/g, ' ').replace(/\s+/g, ' ').trim())
    .find(Boolean)
  if (firstLine) {
    return firstLine.length > 36 ? `${firstLine.slice(0, 35).trimEnd()}…` : firstLine
  }
  return isNote ? '无标题小记' : '未命名文档'
}

/** 固定种子的确定性伪随机数生成器（Mulberry32）。 */
function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function nodeKey(type: KnowledgeGraphNodeType, id: string): string {
  return `${type}:${id}`
}

export function computeNodeRadius(degree: number, maxDegree: number): number {
  if (degree <= 0 || maxDegree <= 1) return MIN_RADIUS
  const ratio = Math.min(1, Math.log1p(degree) / Math.log1p(maxDegree))
  const value = MIN_RADIUS + ratio * (MAX_RADIUS - MIN_RADIUS)
  return Math.round(Math.max(MIN_RADIUS, Math.min(MAX_RADIUS, value)) * 10) / 10
}

/**
 * 构建去重节点与有向边，并执行确定性同心 + 轻量斥力弹簧布局。
 * 严格使用 toRaw 解包与 wikiBacklinks.ts 倒排缓存，绝不深扫 Vue 响应式代理。
 */
export function buildKnowledgeGraph(input: BuildKnowledgeGraphInput): KnowledgeGraphResult {
  const width = Math.max(320, input.width ?? DEFAULT_WIDTH)
  const height = Math.max(240, input.height ?? DEFAULT_HEIGHT)
  const maxNodes = Math.max(1, Math.min(200, input.maxNodes ?? DEFAULT_MAX_NODES))
  const maxSteps = Math.max(1, Math.min(MAX_LAYOUT_STEPS, input.maxSteps ?? DEFAULT_LAYOUT_STEPS))
  const scope: KnowledgeGraphScope = input.scope ?? 'global'
  const archivedIds = input.archivedIds ? unwrap(input.archivedIds) : undefined

  const rawKbs = iterateKbs(input.kbs)
  const kbNames = new Map<string, string>()
  const noteKbIds = new Set<string>(['kb-notes'])
  if (input.noteKbIds) {
    for (const id of unwrap(input.noteKbIds)) noteKbIds.add(id)
  }
  for (const kb of rawKbs) {
    kbNames.set(kb.id, kb.name)
    if (kb.notes) noteKbIds.add(kb.id)
  }

  const rawDocs = iterateDocs(input.docs)
  const rawTasks = iterateTasks(input.tasks)

  // 1) 建立实体元信息索引（按 id 查找 doc/note 与 task）
  const docMetaById = new Map<string, RawNodeMeta>()
  const taskMetaById = new Map<string, RawNodeMeta>()

  for (const doc of rawDocs) {
    if (archivedIds?.has(doc.id)) continue
    const isNote = doc.kbId === 'kb-notes' || Boolean(doc.kbId && noteKbIds.has(doc.kbId))
    const type: KnowledgeGraphNodeType = isNote ? 'note' : 'doc'
    docMetaById.set(doc.id, {
      id: doc.id,
      key: nodeKey(type, doc.id),
      type,
      title: resolveDocTitle(doc, isNote),
      kbId: doc.kbId,
      kbName: isNote ? '小记' : (doc.kbId ? kbNames.get(doc.kbId) : undefined),
      updated: doc.updated || doc.created || '',
    })
  }

  for (const task of rawTasks) {
    taskMetaById.set(task.id, {
      id: task.id,
      key: nodeKey('task', task.id),
      type: 'task',
      title: task.title?.trim() || '未命名待办',
      updated: task.due || '',
    })
  }

  const metaByKey = new Map<string, RawNodeMeta>()
  for (const meta of docMetaById.values()) metaByKey.set(meta.key, meta)
  for (const meta of taskMetaById.values()) metaByKey.set(meta.key, meta)

  // 2) 复用 wikiBacklinks.ts 的 WeakMap 缓存倒排索引提取所有 wao:// 与服务端 backlinks
  const backlinkIndex = buildWikiBacklinkIndex(rawDocs, { noteKbIds, archivedIds })

  const edgeMap = new Map<string, KnowledgeGraphEdge>()
  const addEdge = (sourceKey: string, targetKey: string, snippet?: string) => {
    if (!sourceKey || !targetKey || sourceKey === targetKey) return
    const edgeId = `${sourceKey}->${targetKey}`
    const existing = edgeMap.get(edgeId)
    if (!existing) {
      edgeMap.set(edgeId, { id: edgeId, source: sourceKey, target: targetKey, snippet: snippet || undefined })
    } else if (!existing.snippet && snippet) {
      existing.snippet = snippet
    }
  }

  const ensureDocNodeMeta = (docId: string, fallbackTitle?: string): RawNodeMeta | null => {
    if (!docId || archivedIds?.has(docId)) return null
    const existing = docMetaById.get(docId)
    if (existing) return existing
    const fallback: RawNodeMeta = {
      id: docId,
      key: nodeKey('doc', docId),
      type: 'doc',
      title: fallbackTitle?.trim() || '关联文档',
    }
    docMetaById.set(docId, fallback)
    metaByKey.set(fallback.key, fallback)
    return fallback
  }

  const resolveBacklinkTitle = (link: Backlink): string => {
    return docMetaById.get(link.id)?.title || '关联文档'
  }

  // 2a) 从倒排索引 + doc.backlinks 收集指向所有文档/小记的边
  for (const doc of rawDocs) {
    if (archivedIds?.has(doc.id)) continue
    const targetMeta = docMetaById.get(doc.id)
    if (!targetMeta) continue

    const backlinks = backlinkIndex.getBacklinks(
      targetMeta.type === 'note' ? 'note' : 'doc',
      doc.id,
      doc.backlinks,
      resolveBacklinkTitle,
    )
    for (const bl of backlinks) {
      const sourceMeta = ensureDocNodeMeta(bl.sourceId, bl.title)
      if (!sourceMeta) continue
      addEdge(sourceMeta.key, targetMeta.key, bl.snippet)
    }

    // 2b) 合并既有服务端 doc.links（doc / task）
    const rawLinks = unwrap(doc.links)
    if (rawLinks?.length) {
      for (const link of rawLinks) {
        const rawLink = unwrap(link)
        if (!rawLink?.id) continue
        if (rawLink.type === 'doc') {
          const linkedDoc = docMetaById.get(rawLink.id)
          if (linkedDoc) addEdge(targetMeta.key, linkedDoc.key)
        } else if (rawLink.type === 'task') {
          const linkedTask = taskMetaById.get(rawLink.id)
          if (linkedTask) addEdge(targetMeta.key, linkedTask.key)
        }
      }
    }

    // 2c) 兼容指向未在当前任务/文档列表中加载的 wao:// 引用（仅当目标已存在时上方已覆盖，此处补充 task 兜底）
    if (doc.content?.markdown?.includes('wao://')) {
      const parsed = getCachedWaoLinksFromDoc(doc)
      for (const link of parsed) {
        if (link.type === 'task') {
          const linkedTask = taskMetaById.get(link.id)
          if (linkedTask) addEdge(targetMeta.key, linkedTask.key, link.snippet)
        } else {
          const linkedDoc = docMetaById.get(link.id)
          if (linkedDoc) addEdge(targetMeta.key, linkedDoc.key, link.snippet)
        }
      }
    }
  }

  // 2d) 收集指向所有待办的 wao://task/<id> 引用边
  for (const task of rawTasks) {
    const targetMeta = taskMetaById.get(task.id)
    if (!targetMeta) continue
    const backlinks = backlinkIndex.getBacklinks('task', task.id)
    for (const bl of backlinks) {
      const sourceMeta = ensureDocNodeMeta(bl.sourceId, bl.title)
      if (!sourceMeta) continue
      addEdge(sourceMeta.key, targetMeta.key, bl.snippet)
    }
  }

  // 3) 仅保留有连接关系的节点（孤立无引用节点不进入关系图谱）
  const connectedKeys = new Set<string>()
  for (const edge of edgeMap.values()) {
    if (metaByKey.has(edge.source) && metaByKey.has(edge.target)) {
      connectedKeys.add(edge.source)
      connectedKeys.add(edge.target)
    }
  }

  const workspaceConnectedNodes = connectedKeys.size
  if (workspaceConnectedNodes === 0) {
    return {
      nodes: [],
      edges: [],
      totalConnectedNodes: 0,
      totalEdges: 0,
      workspaceConnectedNodes: 0,
      truncated: false,
      effectiveFocusKey: null,
      bounds: { minX: 0, maxX: width, minY: 0, maxY: height, width, height },
    }
  }

  // 4) 统计全局连接度与无向邻接表
  const fullInDegree = new Map<string, number>()
  const fullOutDegree = new Map<string, number>()
  const fullAdj = new Map<string, Set<string>>()
  const ensureAdj = (k: string) => {
    let set = fullAdj.get(k)
    if (!set) {
      set = new Set<string>()
      fullAdj.set(k, set)
    }
    return set
  }

  const validEdges: KnowledgeGraphEdge[] = []
  for (const edge of edgeMap.values()) {
    if (!connectedKeys.has(edge.source) || !connectedKeys.has(edge.target)) continue
    validEdges.push(edge)
    fullOutDegree.set(edge.source, (fullOutDegree.get(edge.source) ?? 0) + 1)
    fullInDegree.set(edge.target, (fullInDegree.get(edge.target) ?? 0) + 1)
    ensureAdj(edge.source).add(edge.target)
    ensureAdj(edge.target).add(edge.source)
  }

  const fullDegreeOf = (key: string) => (fullInDegree.get(key) ?? 0) + (fullOutDegree.get(key) ?? 0)

  // 5) 作用域裁剪：global | local（当前 2 跳局部）
  let scopedKeys: Set<string>
  let effectiveFocusKey: string | null = null

  if (scope === 'local') {
    const requestedFocus = input.focusKey?.trim() || null
    if (requestedFocus && connectedKeys.has(requestedFocus)) {
      effectiveFocusKey = requestedFocus
    } else if (!requestedFocus) {
      // 未指定焦点时退回连接度最高的核心节点
      const sorted = [...connectedKeys].sort((a, b) => fullDegreeOf(b) - fullDegreeOf(a) || a.localeCompare(b))
      effectiveFocusKey = sorted[0] ?? null
    }

    scopedKeys = new Set<string>()
    if (effectiveFocusKey) {
      const queue: Array<{ key: string; depth: number }> = [{ key: effectiveFocusKey, depth: 0 }]
      scopedKeys.add(effectiveFocusKey)
      let head = 0
      while (head < queue.length) {
        const current = queue[head++]!
        if (current.depth >= 2) continue
        const neighbors = fullAdj.get(current.key)
        if (!neighbors) continue
        for (const next of neighbors) {
          if (scopedKeys.has(next)) continue
          scopedKeys.add(next)
          queue.push({ key: next, depth: current.depth + 1 })
        }
      }
    }
  } else {
    scopedKeys = new Set(connectedKeys)
    if (input.focusKey && connectedKeys.has(input.focusKey)) {
      effectiveFocusKey = input.focusKey
    }
  }

  // 6) 类型筛选
  const allowedTypes = input.types
  const filteredKeys = [...scopedKeys].filter((key) => {
    const meta = metaByKey.get(key)
    if (!meta) return false
    if (allowedTypes && !allowedTypes.has(meta.type)) return false
    return true
  })

  if (!filteredKeys.length) {
    return {
      nodes: [],
      edges: [],
      totalConnectedNodes: 0,
      totalEdges: 0,
      workspaceConnectedNodes,
      truncated: false,
      effectiveFocusKey,
      bounds: { minX: 0, maxX: width, minY: 0, maxY: height, width, height },
    }
  }

  // 7) 按连接度优先排序并应用 Top 80 上限（焦点节点始终保留）
  const totalConnectedNodes = filteredKeys.length
  filteredKeys.sort((a, b) => {
    if (effectiveFocusKey) {
      if (a === effectiveFocusKey) return -1
      if (b === effectiveFocusKey) return 1
    }
    const diff = fullDegreeOf(b) - fullDegreeOf(a)
    if (diff !== 0) return diff
    return a.localeCompare(b)
  })

  const truncated = filteredKeys.length > maxNodes
  const keptKeys = filteredKeys.slice(0, maxNodes)
  const keptSet = new Set(keptKeys)

  const keptEdges = validEdges
    .filter((edge) => keptSet.has(edge.source) && keptSet.has(edge.target))
    .sort((a, b) => a.id.localeCompare(b.id))

  // 8) 统计当前子图内的入链 / 出链与半径
  const inMap = new Map<string, number>()
  const outMap = new Map<string, number>()
  for (const edge of keptEdges) {
    outMap.set(edge.source, (outMap.get(edge.source) ?? 0) + 1)
    inMap.set(edge.target, (inMap.get(edge.target) ?? 0) + 1)
  }

  let maxDegree = 1
  for (const key of keptKeys) {
    const deg = (inMap.get(key) ?? 0) + (outMap.get(key) ?? 0)
    if (deg > maxDegree) maxDegree = deg
  }

  const labelBudget = keptKeys.length <= 24 ? keptKeys.length : Math.min(16, Math.ceil(keptKeys.length * 0.25))
  const nodes: KnowledgeGraphNode[] = keptKeys.map((key, idx) => {
    const meta = metaByKey.get(key)!
    const inDegree = inMap.get(key) ?? 0
    const outDegree = outMap.get(key) ?? 0
    const degree = inDegree + outDegree
    const radius = computeNodeRadius(degree, maxDegree)
    const showLabel =
      key === effectiveFocusKey ||
      keptKeys.length <= 24 ||
      idx < labelBudget ||
      degree >= Math.max(3, Math.ceil(maxDegree * 0.55))

    return {
      id: meta.id,
      key: meta.key,
      type: meta.type,
      title: meta.title,
      kbId: meta.kbId,
      kbName: meta.kbName,
      updated: meta.updated,
      inDegree,
      outDegree,
      degree,
      radius,
      showLabel,
      x: 0,
      y: 0,
    }
  })

  // 9) 确定性同心螺旋初始位置 + 轻量斥力弹簧布局（<= 120 步同步收敛，最小中心距 >= 140px）
  runDeterministicLayout(nodes, keptEdges, width, height, maxSteps, effectiveFocusKey)

  // 9b) 轻量 AABB 标签避让（基于截断后标签尺寸，确保 12–80 节点场景零叠字）
  applyLabelCollisionAvoidance(nodes, effectiveFocusKey)

  // 10) 计算紧凑包围盒（预留左右标签绘制留白，防止外圈节点标签裁切）
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const node of nodes) {
    if (node.x - node.radius < minX) minX = node.x - node.radius
    if (node.x + node.radius > maxX) maxX = node.x + node.radius
    if (node.y - node.radius < minY) minY = node.y - node.radius
    if (node.y + node.radius > maxY) maxY = node.y + node.radius
  }
  const padX = 72
  const padY = 56
  const bounds: KnowledgeGraphBounds = {
    minX: Number.isFinite(minX) ? minX - padX : 0,
    maxX: Number.isFinite(maxX) ? maxX + padX : width,
    minY: Number.isFinite(minY) ? minY - padY : 0,
    maxY: Number.isFinite(maxY) ? maxY + padY : height,
    width: Number.isFinite(minX) ? Math.max(180, maxX - minX + padX * 2) : width,
    height: Number.isFinite(minY) ? Math.max(140, maxY - minY + padY * 2) : height,
  }

  return {
    nodes,
    edges: keptEdges,
    totalConnectedNodes,
    totalEdges: keptEdges.length,
    workspaceConnectedNodes,
    truncated,
    effectiveFocusKey,
    bounds,
  }
}

function runDeterministicLayout(
  nodes: KnowledgeGraphNode[],
  edges: KnowledgeGraphEdge[],
  width: number,
  height: number,
  maxSteps: number,
  focusKey: string | null,
): void {
  const n = nodes.length
  const cx = width / 2
  const cy = height / 2
  if (n === 0) return
  if (n === 1) {
    nodes[0]!.x = cx
    nodes[0]!.y = cy
    return
  }

  const rand = createSeededRandom(DETERMINISTIC_SEED)
  const indexByKey = new Map<string, number>()
  const aspectX = Math.max(1.28, Math.min(1.55, width / Math.max(height, 1)))
  const baseSpread = Math.max(
    Math.min(width, height) * 0.44,
    Math.sqrt(n) * HARD_MIN_CENTER_DIST * 0.62,
  )

  // 初始位置：按连接度排布的水平拉伸同心黄金角螺旋（核心节点居中，充分利用宽屏留白）
  for (let i = 0; i < n; i++) {
    const node = nodes[i]!
    indexByKey.set(node.key, i)
    if (i === 0 && (node.key === focusKey || n <= 12)) {
      node.x = cx
      node.y = cy
      continue
    }
    const r = baseSpread * Math.sqrt((i + 0.65) / n)
    const angle = i * GOLDEN_ANGLE + (rand() - 0.5) * 0.14
    node.x = cx + Math.cos(angle) * r * aspectX * 0.92
    node.y = cy + Math.sin(angle) * r * 0.9
  }

  const edgePairs: Array<[number, number]> = []
  for (const edge of edges) {
    const si = indexByKey.get(edge.source)
    const ti = indexByKey.get(edge.target)
    if (si !== undefined && ti !== undefined && si !== ti) {
      edgePairs.push([si, ti])
    }
  }

  const idealDist = Math.max(
    172,
    Math.min(232, Math.sqrt((width * height) / Math.max(n, 4)) * 0.92),
  )
  const repulsionK = idealDist * idealDist * 1.48
  const springK = 0.056
  const gravityX = 0.011
  const gravityY = 0.018

  const dx = new Float64Array(n)
  const dy = new Float64Array(n)

  for (let step = 0; step < maxSteps; step++) {
    dx.fill(0)
    dy.fill(0)

    // 1) 节点两两斥力（强排斥 + 最小中心距推开 + 轻微水平拉伸）
    for (let i = 0; i < n; i++) {
      const ni = nodes[i]!
      for (let j = i + 1; j < n; j++) {
        const nj = nodes[j]!
        let vx = ni.x - nj.x
        let vy = ni.y - nj.y
        let distSq = vx * vx + vy * vy
        if (distSq < 0.01) {
          vx = (rand() - 0.5) * 2
          vy = (rand() - 0.5) * 2
          distSq = vx * vx + vy * vy + 0.01
        }
        const dist = Math.sqrt(distSq)
        const minSep = Math.max(HARD_MIN_CENTER_DIST, ni.radius + nj.radius + 124)
        let force = repulsionK / distSq
        if (dist < minSep) {
          force += (minSep - dist) * 1.35
        }
        const fx = (vx / dist) * force * 1.12
        const fy = (vy / dist) * force
        dx[i] = (dx[i] ?? 0) + fx
        dy[i] = (dy[i] ?? 0) + fy
        dx[j] = (dx[j] ?? 0) - fx
        dy[j] = (dy[j] ?? 0) - fy
      }
    }

    // 2) 边弹簧引力
    for (let e = 0; e < edgePairs.length; e++) {
      const [si, ti] = edgePairs[e]!
      const ns = nodes[si]!
      const nt = nodes[ti]!
      const vx = nt.x - ns.x
      const vy = nt.y - ns.y
      const dist = Math.sqrt(vx * vx + vy * vy) || 1
      const force = (dist - idealDist) * springK
      const fx = (vx / dist) * force
      const fy = (vy / dist) * force
      dx[si] = (dx[si] ?? 0) + fx
      dy[si] = (dy[si] ?? 0) + fy
      dx[ti] = (dx[ti] ?? 0) - fx
      dy[ti] = (dy[ti] ?? 0) - fy
    }

    // 3) 各向异性向心重力（X 轴更宽松以充分利用画布横向空间）+ 温度衰减位移
    const temp = Math.max(0.8, 34 * (1 - step / maxSteps))
    let maxMove = 0
    for (let i = 0; i < n; i++) {
      const node = nodes[i]!
      const curX = (dx[i] ?? 0) + (cx - node.x) * gravityX
      const curY = (dy[i] ?? 0) + (cy - node.y) * gravityY
      dx[i] = curX
      dy[i] = curY
      const disp = Math.sqrt(curX * curX + curY * curY) || 1
      const move = Math.min(disp, temp)
      const mx = (curX / disp) * move
      const my = (curY / disp) * move
      node.x += mx
      node.y += my
      if (move > maxMove) maxMove = move
    }

    if (maxMove < 0.25 && step > 24) break
  }

  // 4) 确定性最小中心距硬松弛，保证任意两节点中心距 >= 140px
  for (let pass = 0; pass < 48; pass++) {
    let moved = false
    for (let i = 0; i < n; i++) {
      const ni = nodes[i]!
      for (let j = i + 1; j < n; j++) {
        const nj = nodes[j]!
        let vx = ni.x - nj.x
        let vy = ni.y - nj.y
        let dist = Math.hypot(vx, vy)
        if (dist < HARD_MIN_CENTER_DIST) {
          if (dist < 0.001) {
            const angle = ((i * 19 + j * 37) % 360) * (Math.PI / 180)
            vx = Math.cos(angle)
            vy = Math.sin(angle)
            dist = 1
          }
          const push = (HARD_MIN_CENTER_DIST - dist) * 0.52
          const ux = vx / dist
          const uy = vy / dist
          ni.x += ux * push
          ni.y += uy * push
          nj.x -= ux * push
          nj.y -= uy * push
          moved = true
        }
      }
    }
    if (!moved) break
  }

  // 四舍五入到 0.1px，保证 SVG DOM 与快照完全确定
  for (let i = 0; i < n; i++) {
    nodes[i]!.x = Math.round(nodes[i]!.x * 10) / 10
    nodes[i]!.y = Math.round(nodes[i]!.y * 10) / 10
  }
}

interface LabelBox {
  x1: number
  y1: number
  x2: number
  y2: number
}

function estimateLabelBox(node: KnowledgeGraphNode): LabelBox {
  const label = truncateGraphLabel(node.title, DEFAULT_GRAPH_LABEL_MAX_CHARS)
  let width = 10
  for (const ch of label) {
    width += ch.charCodeAt(0) > 127 ? 12.2 : 7.2
  }
  const halfW = Math.max(24, width / 2 + 4)
  const baselineY = node.y + node.radius + 15
  return {
    x1: node.x - halfW,
    x2: node.x + halfW,
    y1: baselineY - 13,
    y2: baselineY + 5,
  }
}

function boxesOverlap(a: LabelBox, b: LabelBox): boolean {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1
}

function applyLabelCollisionAvoidance(
  nodes: KnowledgeGraphNode[],
  focusKey: string | null,
): void {
  const placed: LabelBox[] = []
  for (const node of nodes) {
    if (!node.showLabel) continue
    const box = estimateLabelBox(node)
    const isFocus = node.key === focusKey
    if (!isFocus && placed.some((other) => boxesOverlap(box, other))) {
      node.showLabel = false
      continue
    }
    placed.push(box)
  }
}

/** 根据搜索关键词匹配节点（优先精确/前缀命中，其次包含与连接度）。 */
export function searchKnowledgeGraphNodes(
  nodes: readonly KnowledgeGraphNode[],
  rawQuery: string,
): KnowledgeGraphNode[] {
  const kw = rawQuery.trim().toLocaleLowerCase()
  if (!kw) return []
  const scored: Array<{ score: number; node: KnowledgeGraphNode }> = []
  for (const node of nodes) {
    const title = node.title.toLocaleLowerCase()
    const kb = (node.kbName || '').toLocaleLowerCase()
    let score = 0
    if (title === kw) score = 100
    else if (title.startsWith(kw)) score = 80
    else if (title.includes(kw)) score = 60
    else if (kb && kb.includes(kw)) score = 30
    if (score > 0) scored.push({ score: score + Math.min(10, node.degree), node })
  }
  scored.sort((a, b) => b.score - a.score || b.node.degree - a.node.degree || a.node.key.localeCompare(b.node.key))
  return scored.map((entry) => entry.node)
}
