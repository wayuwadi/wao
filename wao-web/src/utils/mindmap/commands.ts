import { layoutMindMap, type MindMapLayoutResult } from './layout'
import {
  createMindMapId,
  type MindMapColorMode,
  type MindMapDocumentV2,
  type MindMapNodeData,
  type MindMapStructure,
} from './types'

export type NavigateDirection = 'up' | 'down' | 'left' | 'right'
export type DropPosition = 'child' | 'before' | 'after'

export function cloneNode(node: MindMapNodeData): MindMapNodeData {
  return {
    id: node.id,
    text: node.text,
    ...(node.collapsed ? { collapsed: true } : {}),
    ...(node.customWidth ? { customWidth: node.customWidth } : {}),
    children: node.children.map(cloneNode),
  }
}

export function cloneMindMapDoc(doc: MindMapDocumentV2): MindMapDocumentV2 {
  return {
    version: 2,
    mapId: doc.mapId,
    structure: doc.structure,
    colorMode: doc.colorMode,
    origin: { x: doc.origin.x, y: doc.origin.y },
    root: cloneNode(doc.root),
  }
}

export function createDefaultMindMapDoc(originX: number, originY: number): MindMapDocumentV2 {
  return {
    version: 2,
    mapId: createMindMapId(),
    structure: 'logic-right',
    colorMode: 'rainbow',
    origin: { x: Math.round(originX - 96), y: Math.round(originY) },
    root: {
      id: createMindMapId(),
      text: '中心主题',
      children: [
        { id: createMindMapId(), text: '分支一', children: [] },
        { id: createMindMapId(), text: '分支二', children: [] },
      ],
    },
  }
}

export function findNodeWithParent(
  root: MindMapNodeData,
  targetId: string,
  parent: MindMapNodeData | null = null,
): { node: MindMapNodeData; parent: MindMapNodeData | null; index: number } | null {
  if (root.id === targetId) return { node: root, parent, index: -1 }
  for (let i = 0; i < root.children.length; i++) {
    const child = root.children[i]!
    if (child.id === targetId) return { node: child, parent: root, index: i }
    const found = findNodeWithParent(child, targetId, root)
    if (found) return found
  }
  return null
}

export function isDescendantNode(ancestor: MindMapNodeData, candidateId: string): boolean {
  if (ancestor.id === candidateId) return true
  for (const child of ancestor.children) {
    if (isDescendantNode(child, candidateId)) return true
  }
  return false
}

export function collectAllNodeIds(root: MindMapNodeData, out = new Set<string>()): Set<string> {
  out.add(root.id)
  for (const child of root.children) {
    collectAllNodeIds(child, out)
  }
  return out
}

export function addChild(
  doc: MindMapDocumentV2,
  parentId: string,
  text = '子主题',
): { doc: MindMapDocumentV2; newNodeId: string } | null {
  const next = cloneMindMapDoc(doc)
  const found = findNodeWithParent(next.root, parentId)
  if (!found) return null
  found.node.collapsed = false
  const newNodeId = createMindMapId()
  found.node.children.push({ id: newNodeId, text, children: [] })
  return { doc: next, newNodeId }
}

export function addSiblingAfter(
  doc: MindMapDocumentV2,
  nodeId: string,
  text = '同级主题',
): { doc: MindMapDocumentV2; newNodeId: string } | null {
  const next = cloneMindMapDoc(doc)
  const found = findNodeWithParent(next.root, nodeId)
  if (!found) return null
  if (!found.parent) {
    // Root node degrades to adding a child topic
    return addChild(doc, nodeId, '子主题')
  }
  const newNodeId = createMindMapId()
  found.parent.children.splice(found.index + 1, 0, { id: newNodeId, text, children: [] })
  return { doc: next, newNodeId }
}

export function addSiblingBefore(
  doc: MindMapDocumentV2,
  nodeId: string,
  text = '同级主题',
): { doc: MindMapDocumentV2; newNodeId: string } | null {
  const next = cloneMindMapDoc(doc)
  const found = findNodeWithParent(next.root, nodeId)
  if (!found) return null
  if (!found.parent) {
    return addChild(doc, nodeId, '子主题')
  }
  const newNodeId = createMindMapId()
  found.parent.children.splice(found.index, 0, { id: newNodeId, text, children: [] })
  return { doc: next, newNodeId }
}

export function addParent(
  doc: MindMapDocumentV2,
  nodeId: string,
  text = '父主题',
): { doc: MindMapDocumentV2; newNodeId: string } | null {
  const next = cloneMindMapDoc(doc)
  const found = findNodeWithParent(next.root, nodeId)
  if (!found || !found.parent) return null
  const newNodeId = createMindMapId()
  const wrapper: MindMapNodeData = {
    id: newNodeId,
    text,
    children: [found.node],
  }
  found.parent.children.splice(found.index, 1, wrapper)
  return { doc: next, newNodeId }
}

export function deleteSubtree(
  doc: MindMapDocumentV2,
  nodeId: string,
): { doc: MindMapDocumentV2; nextFocusId: string } | null {
  const next = cloneMindMapDoc(doc)
  const found = findNodeWithParent(next.root, nodeId)
  if (!found || !found.parent) return null
  const siblings = found.parent.children
  siblings.splice(found.index, 1)
  const nextFocusId = siblings[found.index]?.id ?? siblings[found.index - 1]?.id ?? found.parent.id
  return { doc: next, nextFocusId }
}

export function deleteNodeLiftChildren(
  doc: MindMapDocumentV2,
  nodeId: string,
): { doc: MindMapDocumentV2; nextFocusId: string } | null {
  const next = cloneMindMapDoc(doc)
  const found = findNodeWithParent(next.root, nodeId)
  if (!found || !found.parent) return null
  const siblings = found.parent.children
  const lifted = found.node.children
  siblings.splice(found.index, 1, ...lifted)
  const nextFocusId = lifted[0]?.id ?? siblings[found.index]?.id ?? siblings[found.index - 1]?.id ?? found.parent.id
  return { doc: next, nextFocusId }
}

export function reorderSibling(
  doc: MindMapDocumentV2,
  nodeId: string,
  delta: -1 | 1,
): MindMapDocumentV2 | null {
  const next = cloneMindMapDoc(doc)
  const found = findNodeWithParent(next.root, nodeId)
  if (!found || !found.parent) return null
  const siblings = found.parent.children
  const step = doc.structure === 'balanced' && found.parent.id === next.root.id ? delta * 2 : delta
  let targetIndex = found.index + step
  if (targetIndex < 0 || targetIndex >= siblings.length) {
    if (step !== delta) {
      targetIndex = found.index + delta
      if (targetIndex < 0 || targetIndex >= siblings.length) return null
    } else {
      return null
    }
  }
  const [moved] = siblings.splice(found.index, 1)
  siblings.splice(targetIndex, 0, moved!)
  return next
}

export function findMindMapDropTarget(
  doc: MindMapDocumentV2,
  layout: MindMapLayoutResult,
  draggedId: string,
  sceneX: number,
  sceneY: number,
  zoom = 1,
): { nodeId: string; position: DropPosition } | null {
  const dragged = findNodeWithParent(doc.root, draggedId)
  if (!dragged) return null

  const safeZoom = Math.max(0.25, zoom)
  const maxBoxDist = (92 * Math.max(0.75, safeZoom)) / safeZoom
  let best: { nodeId: string; position: DropPosition } | null = null
  let bestBoxDist = maxBoxDist
  let bestCenterDist = Infinity

  for (const cand of layout.orderedNodes) {
    const cid = cand.node.id
    if (cid === draggedId) continue
    if (isDescendantNode(dragged.node, cid)) continue

    const qx = Math.max(cand.x, Math.min(sceneX, cand.x + cand.width))
    const qy = Math.max(cand.y, Math.min(sceneY, cand.y + cand.height))
    const boxDist = Math.hypot(sceneX - qx, sceneY - qy)
    if (boxDist > maxBoxDist) continue

    const cx = cand.x + cand.width / 2
    const cy = cand.y + cand.height / 2
    const centerDist = Math.hypot(sceneX - cx, sceneY - cy)

    if (boxDist < bestBoxDist - 0.5 || (Math.abs(boxDist - bestBoxDist) <= 0.5 && centerDist < bestCenterDist)) {
      bestBoxDist = boxDist
      bestCenterDist = centerDist
      let position: DropPosition = 'child'
      if (cand.depth > 0) {
        const edgeZone = Math.min(12 / Math.max(0.5, safeZoom), cand.height * 0.28)
        if (sceneY < cand.y + edgeZone) position = 'before'
        else if (sceneY > cand.y + cand.height - edgeZone) position = 'after'
      }
      best = { nodeId: cid, position }
    }
  }
  return best
}

export function reparentNode(
  doc: MindMapDocumentV2,
  nodeId: string,
  targetId: string,
  position: DropPosition,
): MindMapDocumentV2 | null {
  if (nodeId === targetId) return null
  const next = cloneMindMapDoc(doc)
  const dragged = findNodeWithParent(next.root, nodeId)
  if (!dragged || !dragged.parent) return null
  if (isDescendantNode(dragged.node, targetId)) return null

  const target = findNodeWithParent(next.root, targetId)
  if (!target) return null
  if ((position === 'before' || position === 'after') && !target.parent) {
    // Cannot insert before/after root; attach as child of root instead
    position = 'child'
  }

  dragged.parent.children.splice(dragged.index, 1)

  if (position === 'child') {
    const freshTarget = findNodeWithParent(next.root, targetId)
    if (!freshTarget) return null
    freshTarget.node.collapsed = false
    freshTarget.node.children.push(dragged.node)
    return next
  }

  const freshTarget = findNodeWithParent(next.root, targetId)
  if (!freshTarget || !freshTarget.parent) return null
  const insertAt = position === 'before' ? freshTarget.index : freshTarget.index + 1
  freshTarget.parent.children.splice(insertAt, 0, dragged.node)
  return next
}

export function updateNodeText(
  doc: MindMapDocumentV2,
  nodeId: string,
  text: string,
): MindMapDocumentV2 | null {
  const next = cloneMindMapDoc(doc)
  const found = findNodeWithParent(next.root, nodeId)
  if (!found) return null
  found.node.text = text
  return next
}

export function toggleCollapse(doc: MindMapDocumentV2, nodeId: string): MindMapDocumentV2 | null {
  const next = cloneMindMapDoc(doc)
  const found = findNodeWithParent(next.root, nodeId)
  if (!found || !found.parent || found.node.children.length === 0) return null
  found.node.collapsed = !found.node.collapsed
  return next
}

export function toggleCollapseAll(doc: MindMapDocumentV2): MindMapDocumentV2 {
  const next = cloneMindMapDoc(doc)
  let hasExpandedBranch = false
  const inspect = (node: MindMapNodeData, depth: number) => {
    if (depth >= 1 && node.children.length > 0 && !node.collapsed) {
      hasExpandedBranch = true
    }
    for (const child of node.children) inspect(child, depth + 1)
  }
  inspect(next.root, 0)

  const setAll = (node: MindMapNodeData, depth: number) => {
    if (depth >= 1 && node.children.length > 0) {
      node.collapsed = hasExpandedBranch
    }
    for (const child of node.children) setAll(child, depth + 1)
  }
  setAll(next.root, 0)
  return next
}

export function setStructure(doc: MindMapDocumentV2, structure: MindMapStructure): MindMapDocumentV2 {
  const next = cloneMindMapDoc(doc)
  next.structure = structure
  return next
}

export function setColorMode(doc: MindMapDocumentV2, colorMode: MindMapColorMode): MindMapDocumentV2 {
  const next = cloneMindMapDoc(doc)
  next.colorMode = colorMode
  return next
}

export function moveMindMapOrigin(doc: MindMapDocumentV2, dx: number, dy: number): MindMapDocumentV2 {
  const next = cloneMindMapDoc(doc)
  next.origin = {
    x: Math.round(next.origin.x + dx),
    y: Math.round(next.origin.y + dy),
  }
  return next
}

export function insertSubtree(
  doc: MindMapDocumentV2,
  parentId: string,
  subtreeNodes: MindMapNodeData[],
): { doc: MindMapDocumentV2; firstInsertedId: string } | null {
  if (subtreeNodes.length === 0) return null
  const next = cloneMindMapDoc(doc)
  const found = findNodeWithParent(next.root, parentId)
  if (!found) return null
  found.node.collapsed = false
  const cloned = subtreeNodes.map(cloneNode)
  found.node.children.push(...cloned)
  return { doc: next, firstInsertedId: cloned[0]!.id }
}

/**
 * Geometric & topological navigation across visible mind map nodes.
 * Mirrors left/right navigation automatically for left-side branches in `balanced` structure.
 */
export function navigateNode(
  doc: MindMapDocumentV2,
  currentId: string,
  direction: NavigateDirection,
): string | null {
  const layout = layoutMindMap(doc)
  const current = layout.nodes.get(currentId)
  if (!current) return null

  const firstChildOnSide = (parent: MindMapNodeData, side: 'left' | 'right') => {
    for (const child of parent.children) {
      const childLayout = layout.nodes.get(child.id)
      if (childLayout && childLayout.side === side) return child.id
    }
    return null
  }

  if (direction === 'right') {
    if (current.depth === 0) {
      return firstChildOnSide(current.node, 'right') ?? current.node.children[0]?.id ?? null
    }
    if (current.side === 'left') {
      return current.parentId
    }
    if (!current.collapsed && current.node.children.length > 0) {
      return current.node.children[0]!.id
    }
    return null
  }

  if (direction === 'left') {
    if (current.depth === 0) {
      if (doc.structure === 'balanced') {
        return firstChildOnSide(current.node, 'left')
      }
      return null
    }
    if (current.side === 'left') {
      if (!current.collapsed && current.node.children.length > 0) {
        return current.node.children[0]!.id
      }
      return null
    }
    return current.parentId
  }

  // Up / Down: navigate among visible same-side siblings first, then visually nearest visible node at same depth/side
  if (current.parentId) {
    const parentFound = findNodeWithParent(doc.root, current.parentId)
    if (parentFound) {
      const sameSideSiblings = parentFound.node.children
        .map((c) => layout.nodes.get(c.id))
        .filter((item): item is NonNullable<typeof item> => Boolean(item) && item!.side === current.side)
        .sort((a, b) => a.y - b.y)
      const pos = sameSideSiblings.findIndex((item) => item.node.id === current.node.id)
      const nextSibling = sameSideSiblings[pos + (direction === 'up' ? -1 : 1)]
      if (nextSibling) return nextSibling.node.id
    }
  }

  const currentCenterY = current.y + current.height / 2
  const candidates = layout.orderedNodes.filter((item) => {
    if (item.node.id === current.node.id) return false
    if (item.depth !== current.depth || item.side !== current.side) return false
    const cy = item.y + item.height / 2
    return direction === 'up' ? cy < currentCenterY - 1 : cy > currentCenterY + 1
  })
  if (candidates.length === 0) return null
  candidates.sort((a, b) => {
    const da = Math.abs(a.y + a.height / 2 - currentCenterY)
    const db = Math.abs(b.y + b.height / 2 - currentCenterY)
    return da - db
  })
  return candidates[0]!.node.id
}
