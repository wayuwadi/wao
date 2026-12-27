import { newElementWith } from '@excalidraw/excalidraw'
import type { OrderedExcalidrawElement as Element } from '@excalidraw/excalidraw/element/types'
import { projectMindMapToScene } from './projection'
import { createMindMapId, type MindMapDocumentV2, type MindMapNodeData } from './types'

export interface LegacyMindMapDetection {
  frame: Element
  root: Element
  selectedNode: Element
  nodes: Element[]
  edges: Element[]
}

function isLegacyTag(value: unknown): value is 'frame' | 'root' | 'topic' {
  return value === 'frame' || value === 'root' || value === 'topic'
}

/**
 * Detects old v1 `waoMindMap: 'frame' | 'root' | 'topic'` elements without mutating anything.
 */
export function detectLegacyMindMap(
  elements: readonly Element[],
  selected: Element | undefined,
): LegacyMindMapDetection | null {
  if (!selected || selected.isDeleted) return null
  const item =
    selected.type === 'text' && selected.containerId
      ? elements.find((e) => e.id === selected.containerId && !e.isDeleted)
      : selected
  if (!item || item.isDeleted) return null

  const tag = item.customData?.waoMindMap
  if (!isLegacyTag(tag)) return null

  const frame =
    item.type === 'frame' && tag === 'frame'
      ? item
      : item.frameId
        ? elements.find((e) => e.id === item.frameId && !e.isDeleted && e.type === 'frame' && e.customData?.waoMindMap === 'frame')
        : undefined
  if (!frame) return null

  const nodes = elements.filter(
    (e) =>
      !e.isDeleted &&
      e.type === 'rectangle' &&
      e.frameId === frame.id &&
      (e.customData?.waoMindMap === 'root' || e.customData?.waoMindMap === 'topic'),
  )
  const root = nodes.find((e) => e.customData?.waoMindMap === 'root') ?? nodes[0]
  if (!root) return null

  const nodeIds = new Set(nodes.map((n) => n.id))
  const edges = elements.filter(
    (e) =>
      !e.isDeleted &&
      e.type === 'arrow' &&
      (e.frameId === frame.id ||
        (e.startBinding?.elementId &&
          e.endBinding?.elementId &&
          nodeIds.has(e.startBinding.elementId) &&
          nodeIds.has(e.endBinding.elementId))),
  )

  const selectedNode = item.type === 'rectangle' && nodeIds.has(item.id) ? item : root
  return { frame, root, selectedNode, nodes, edges }
}

function readNodeLabel(elements: readonly Element[], rect: Element): string {
  const label = elements.find(
    (e) => !e.isDeleted && e.type === 'text' && e.containerId === rect.id,
  )
  if (label && label.type === 'text') {
    return (label.originalText ?? label.text ?? '').trim() || '未命名主题'
  }
  return rect.customData?.waoMindMap === 'root' ? '中心主题' : '子主题'
}

/**
 * Losslessly upgrades a legacy v1 framed mind map into a frameless MindMapDocumentV2:
 * - Reconstructs exact parent-child hierarchy from bound arrows inside the legacy frame
 * - Preserves original node element IDs so external arrows remain bound
 * - Removes the legacy grey outer Frame and straight arrows
 * - Applied atomically so a single Cmd/Ctrl+Z reverts completely
 */
export function upgradeLegacyMindMap(
  elements: readonly Element[],
  legacy: LegacyMindMapDetection,
  fontFamily: number,
): { elements: Element[]; selectedId: string; doc: MindMapDocumentV2 } {
  const nodeById = new Map(legacy.nodes.map((n) => [n.id, n]))
  const childrenMap = new Map<string, string[]>()
  const hasParent = new Set<string>()

  for (const edge of legacy.edges) {
    if (edge.type !== 'arrow') continue
    const startId = edge.startBinding?.elementId
    const endId = edge.endBinding?.elementId
    if (!startId || !endId || startId === endId) continue
    if (!nodeById.has(startId) || !nodeById.has(endId)) continue
    if (endId === legacy.root.id || hasParent.has(endId)) continue
    const list = childrenMap.get(startId) ?? []
    list.push(endId)
    childrenMap.set(startId, list)
    hasParent.add(endId)
  }

  // Fallback for any disconnected legacy topic inside the frame: attach under root
  const orphans = legacy.nodes
    .filter((n) => n.id !== legacy.root.id && !hasParent.has(n.id))
    .sort((a, b) => a.y - b.y || a.x - b.x)
  if (orphans.length > 0) {
    const rootKids = childrenMap.get(legacy.root.id) ?? []
    for (const orphan of orphans) {
      rootKids.push(orphan.id)
      hasParent.add(orphan.id)
    }
    childrenMap.set(legacy.root.id, rootKids)
  }

  // Sort each sibling list top-to-bottom by original y coordinate
  for (const [pid, kids] of childrenMap.entries()) {
    kids.sort((a, b) => (nodeById.get(a)?.y ?? 0) - (nodeById.get(b)?.y ?? 0))
    childrenMap.set(pid, kids)
  }

  const visited = new Set<string>()
  const buildTree = (id: string): MindMapNodeData => {
    visited.add(id)
    const rect = nodeById.get(id)!
    const kids = (childrenMap.get(id) ?? []).filter((cid) => !visited.has(cid))
    return {
      id: rect.id, // Preserve original element ID!
      text: readNodeLabel(elements, rect),
      children: kids.map(buildTree),
    }
  }

  const mapId = createMindMapId()
  const doc: MindMapDocumentV2 = {
    version: 2,
    mapId,
    structure: 'logic-right',
    colorMode: 'rainbow',
    origin: {
      x: Math.round(legacy.root.x),
      y: Math.round(legacy.root.y + legacy.root.height / 2),
    },
    root: buildTree(legacy.root.id),
  }

  const removedIds = new Set<string>([legacy.frame.id, ...legacy.edges.map((e) => e.id)])
  const cleanedScene = elements.map((el) => {
    if (removedIds.has(el.id)) {
      return newElementWith(el, { isDeleted: true })
    }
    // Strip stale references to deleted legacy arrows on node boxes, keeping external arrows intact
    if (nodeById.has(el.id) && el.boundElements?.length) {
      const kept = el.boundElements.filter((b) => !removedIds.has(b.id))
      return newElementWith(el, { boundElements: kept, frameId: null })
    }
    return el
  })

  const projected = projectMindMapToScene(cleanedScene, doc, fontFamily)
  return {
    elements: projected.elements,
    selectedId: legacy.root.id,
    doc,
  }
}
