import { convertToExcalidrawElements, newElementWith } from '@excalidraw/excalidraw'
import type { ExcalidrawArrowElement, OrderedExcalidrawElement as Element } from '@excalidraw/excalidraw/element/types'
import { findNodeWithParent, moveMindMapOrigin } from './commands'
import {
  layoutMindMap,
  mindMapUnderlineId,
  type LayoutEdge,
  type LayoutNode,
  type MindMapLayoutResult,
} from './layout'
import {
  MINDMAP_ROOT_PALETTE,
  getBranchPalette,
  isMindMapDocumentV2,
  isMindMapMeta,
  type MindMapDocumentV2,
  type MindMapElementMeta,
  type MindMapNodeData,
} from './types'

export interface ResolvedMindMap {
  mapId: string
  nodeId: string
  role: MindMapElementMeta['role']
  doc: MindMapDocumentV2
  rootElement: Element
}

export function mindMapLabelId(mapId: string, nodeId: string): string {
  return `mm-lbl:${mapId}:${nodeId}`
}

export function sampleCubicBezierPoints(
  x1: number,
  y1: number,
  cx1: number,
  cy1: number,
  cx2: number,
  cy2: number,
  x2: number,
  y2: number,
  steps = 12,
): [number, number][] {
  const pts: [number, number][] = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const mt = 1 - t
    const px =
      mt * mt * mt * x1 +
      3 * mt * mt * t * cx1 +
      3 * mt * t * t * cx2 +
      t * t * t * x2
    const py =
      mt * mt * mt * y1 +
      3 * mt * mt * t * cy1 +
      3 * mt * t * t * cy2 +
      t * t * t * y2
    pts.push([Number((px - x1).toFixed(2)), Number((py - y1).toFixed(2))])
  }
  return pts
}

function getElementMindMapMeta(el: Element | undefined): MindMapElementMeta | null {
  if (!el || el.isDeleted) return null
  const raw = el.customData?.waoMindMap
  return isMindMapMeta(raw) ? raw : null
}

export function readMindMapFromScene(
  elements: readonly Element[],
  target: Element | string | undefined,
): ResolvedMindMap | null {
  if (!target) return null
  const el = typeof target === 'string'
    ? elements.find((item) => item.id === target && !item.isDeleted)
    : target.isDeleted
      ? undefined
      : target
  if (!el) return null

  let meta = getElementMindMapMeta(el)
  if (!meta && el.type === 'text' && el.containerId) {
    const container = elements.find((item) => item.id === el.containerId && !item.isDeleted)
    meta = getElementMindMapMeta(container)
  }
  if (!meta) return null

  const rootElement = elements.find(
    (item) =>
      !item.isDeleted &&
      isMindMapMeta(item.customData?.waoMindMap) &&
      item.customData.waoMindMap.mapId === meta!.mapId &&
      isMindMapDocumentV2(item.customData?.waoMindMapV2),
  )
  if (!rootElement || !isMindMapDocumentV2(rootElement.customData?.waoMindMapV2)) return null

  return {
    mapId: meta.mapId,
    nodeId: meta.nodeId,
    role: meta.role,
    doc: rootElement.customData.waoMindMapV2,
    rootElement,
  }
}

export function listMindMapsInScene(elements: readonly Element[]): Array<{
  mapId: string
  doc: MindMapDocumentV2
  rootElement: Element
}> {
  const result: Array<{ mapId: string; doc: MindMapDocumentV2; rootElement: Element }> = []
  const seen = new Set<string>()
  for (const el of elements) {
    if (el.isDeleted) continue
    const meta = getElementMindMapMeta(el)
    if (!meta || seen.has(meta.mapId)) continue
    if (!isMindMapDocumentV2(el.customData?.waoMindMapV2)) continue
    seen.add(meta.mapId)
    result.push({
      mapId: meta.mapId,
      doc: el.customData.waoMindMapV2,
      rootElement: el,
    })
  }
  return result
}

function findNearestVisibleAnchor(
  doc: MindMapDocumentV2,
  targetNodeId: string,
  layout: MindMapLayoutResult,
): LayoutNode | null {
  const direct = layout.nodes.get(targetNodeId)
  if (direct) return direct
  let cursor = findNodeWithParent(doc.root, targetNodeId)
  while (cursor?.parent) {
    const parentLayout = layout.nodes.get(cursor.parent.id)
    if (parentLayout) return parentLayout
    cursor = findNodeWithParent(doc.root, cursor.parent.id)
  }
  return layout.nodes.get(doc.root.id) ?? null
}

function boxBorderPoint(
  box: { x: number; y: number; width: number; height: number },
  fromX: number,
  fromY: number,
  gap: number,
): [number, number] {
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  const dx = fromX - cx
  const dy = fromY - cy
  if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) {
    return [box.x - gap, cy]
  }
  const halfW = box.width / 2 + gap
  const halfH = box.height / 2 + gap
  const tx = Math.abs(dx) > 0.001 ? halfW / Math.abs(dx) : Infinity
  const ty = Math.abs(dy) > 0.001 ? halfH / Math.abs(dy) : Infinity
  const t = Math.min(tx, ty)
  return [Number((cx + dx * t).toFixed(2)), Number((cy + dy * t).toFixed(2))]
}

function retargetExternalArrow(
  arrow: ExcalidrawArrowElement,
  doc: MindMapDocumentV2,
  layout: MindMapLayoutResult,
  allNodeIds: Set<string>,
): Element {
  const startId = arrow.startBinding?.elementId
  const endId = arrow.endBinding?.elementId
  const bindsStart = Boolean(startId && allNodeIds.has(startId))
  const bindsEnd = Boolean(endId && allNodeIds.has(endId))
  if (!bindsStart && !bindsEnd) return arrow as Element

  const pts = arrow.points.length >= 2 ? arrow.points : [[0, 0] as const, [arrow.width, arrow.height] as const]
  const absPoints: Array<[number, number]> = pts.map(([px, py]) => [arrow.x + px, arrow.y + py])
  const lastIdx = absPoints.length - 1

  if (bindsStart && startId) {
    const anchor = findNearestVisibleAnchor(doc, startId, layout)
    if (anchor) {
      const refPt = absPoints[1] ?? absPoints[lastIdx]!
      const gap = Math.max(4, arrow.startBinding?.gap ?? 6)
      absPoints[0] = boxBorderPoint(anchor, refPt[0], refPt[1], gap)
    }
  }
  if (bindsEnd && endId) {
    const anchor = findNearestVisibleAnchor(doc, endId, layout)
    if (anchor) {
      const refPt = absPoints[lastIdx - 1] ?? absPoints[0]!
      const gap = Math.max(4, arrow.endBinding?.gap ?? 6)
      absPoints[lastIdx] = boxBorderPoint(anchor, refPt[0], refPt[1], gap)
    }
  }

  const nextX = absPoints[0]![0]
  const nextY = absPoints[0]![1]
  const relPoints = absPoints.map(([ax, ay]) => [Number((ax - nextX).toFixed(2)), Number((ay - nextY).toFixed(2))] as const)
  let minX = 0
  let maxX = 0
  let minY = 0
  let maxY = 0
  for (const [rx, ry] of relPoints) {
    if (rx < minX) minX = rx
    if (rx > maxX) maxX = rx
    if (ry < minY) minY = ry
    if (ry > maxY) maxY = ry
  }

  return newElementWith(arrow, {
    x: nextX,
    y: nextY,
    points: relPoints as unknown as ExcalidrawArrowElement['points'],
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  }) as Element
}

function collectNodeIds(node: MindMapNodeData, out = new Set<string>()): Set<string> {
  out.add(node.id)
  for (const ch of node.children) collectNodeIds(ch, out)
  return out
}

function computePointsBounds(points: readonly (readonly [number, number])[]): { width: number; height: number } {
  let minX = 0
  let maxX = 0
  let minY = 0
  let maxY = 0
  for (const [px, py] of points) {
    if (px < minX) minX = px
    if (px > maxX) maxX = px
    if (py < minY) minY = py
    if (py > maxY) maxY = py
  }
  return { width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) }
}

function buildEdgeElement(
  edge: LayoutEdge,
  doc: MindMapDocumentV2,
  existing: Element | undefined,
): Element {
  const palette = getBranchPalette(doc.colorMode, edge.branchIndex)
  const points = sampleCubicBezierPoints(edge.x1, edge.y1, edge.cx1, edge.cy1, edge.cx2, edge.cy2, edge.x2, edge.y2, 12)
  const { width, height } = computePointsBounds(points)
  const meta: MindMapElementMeta = {
    mapId: doc.mapId,
    nodeId: edge.childId,
    parentId: edge.parentId,
    role: 'edge',
    depth: edge.depth,
    bezier: [
      Number((edge.cx1 - edge.x1).toFixed(2)),
      Number((edge.cy1 - edge.y1).toFixed(2)),
      Number((edge.cx2 - edge.x1).toFixed(2)),
      Number((edge.cy2 - edge.y1).toFixed(2)),
      Number((edge.x2 - edge.x1).toFixed(2)),
      Number((edge.y2 - edge.y1).toFixed(2)),
    ],
    taper: edge.taper,
  }

  if (existing && existing.type === 'line') {
    return newElementWith(existing, {
      isDeleted: false,
      x: edge.x1,
      y: edge.y1,
      width,
      height,
      points: points as unknown as Extract<Element, { type: 'line' }>['points'],
      strokeColor: palette.stroke,
      strokeWidth: edge.strokeWidth,
      strokeStyle: 'solid',
      roughness: 0,
      opacity: 90,
      roundness: null,
      frameId: null,
      customData: { waoMindMap: meta },
    })
  }

  const [created] = convertToExcalidrawElements(
    [
      {
        type: 'line' as const,
        id: edge.id,
        x: edge.x1,
        y: edge.y1,
        points: points as unknown as Extract<Element, { type: 'line' }>['points'],
        strokeColor: palette.stroke,
        strokeWidth: edge.strokeWidth,
        roughness: 0,
        opacity: 90,
        roundness: null,
        customData: { waoMindMap: meta },
      },
    ],
    { regenerateIds: false },
  )
  return created!
}

function buildUnderlineElement(
  item: LayoutNode,
  doc: MindMapDocumentV2,
  existing: Element | undefined,
): Element {
  const palette = getBranchPalette(doc.colorMode, item.branchIndex)
  const id = mindMapUnderlineId(doc.mapId, item.node.id)
  const points: [number, number][] = [[0, 0], [item.width, 0]]
  const meta: MindMapElementMeta = {
    mapId: doc.mapId,
    nodeId: item.node.id,
    role: 'underline',
    depth: item.depth,
  }

  if (existing && existing.type === 'line') {
    return newElementWith(existing, {
      isDeleted: false,
      x: item.x,
      y: item.y + item.height - 1,
      width: item.width,
      height: 1,
      points: points as unknown as Extract<Element, { type: 'line' }>['points'],
      strokeColor: palette.stroke,
      strokeWidth: 1.5,
      strokeStyle: 'solid',
      roughness: 0,
      opacity: 68,
      roundness: null,
      frameId: null,
      customData: { waoMindMap: meta },
    })
  }

  const [created] = convertToExcalidrawElements(
    [
      {
        type: 'line' as const,
        id,
        x: item.x,
        y: item.y + item.height - 1,
        points: points as unknown as Extract<Element, { type: 'line' }>['points'],
        strokeColor: palette.stroke,
        strokeWidth: 1.5,
        roughness: 0,
        opacity: 68,
        roundness: null,
        customData: { waoMindMap: meta },
      },
    ],
    { regenerateIds: false },
  )
  return created!
}

/**
 * Atomically projects a MindMapDocumentV2 into standard Excalidraw elements:
 * - Zero outer Frame
 * - Stable node container IDs (external bound arrows never detach)
 * - Three-tier visual hierarchy: L0 capsule -> L1 soft card -> L2+ borderless underline
 * - Collapsed descendants excluded (marked isDeleted: true if previously present)
 */
export function projectMindMapToScene(
  sceneElements: readonly Element[],
  doc: MindMapDocumentV2,
  fontFamily: number,
): { elements: Element[]; layout: MindMapLayoutResult } {
  const layout = layoutMindMap(doc)
  const allNodeIds = collectNodeIds(doc.root)
  const existingById = new Map<string, Element>()
  const existingLabelByContainer = new Map<string, Extract<Element, { type: 'text' }>>()
  const mapOwnedIds = new Set<string>()

  for (const el of sceneElements) {
    existingById.set(el.id, el)
    const meta = el.customData?.waoMindMap
    if (isMindMapMeta(meta) && meta.mapId === doc.mapId) {
      mapOwnedIds.add(el.id)
    }
    if (el.type === 'text' && el.containerId && allNodeIds.has(el.containerId)) {
      existingLabelByContainer.set(el.containerId, el)
      mapOwnedIds.add(el.id)
    }
    if (allNodeIds.has(el.id)) {
      mapOwnedIds.add(el.id)
    }
  }

  // Track active external arrows bound to each node so boundElements stays accurate
  const externalArrowsByNode = new Map<string, Set<string>>()
  for (const el of sceneElements) {
    if (el.isDeleted || el.type !== 'arrow' || mapOwnedIds.has(el.id)) continue
    const sId = el.startBinding?.elementId
    const eId = el.endBinding?.elementId
    if (sId && allNodeIds.has(sId)) {
      let set = externalArrowsByNode.get(sId)
      if (!set) {
        set = new Set()
        externalArrowsByNode.set(sId, set)
      }
      set.add(el.id)
    }
    if (eId && allNodeIds.has(eId)) {
      let set = externalArrowsByNode.get(eId)
      if (!set) {
        set = new Set()
        externalArrowsByNode.set(eId, set)
      }
      set.add(el.id)
    }
  }

  const nextMapElements = new Map<string, Element>()
  const zOrder: string[] = []

  // 1. Edges first (behind nodes)
  for (const edge of layout.edges) {
    const el = buildEdgeElement(edge, doc, existingById.get(edge.id))
    nextMapElements.set(el.id, el)
    zOrder.push(el.id)
  }

  // 2. Underlines for L2+ nodes
  for (const item of layout.orderedNodes) {
    if (item.depth < 2) continue
    const ulId = mindMapUnderlineId(doc.mapId, item.node.id)
    const el = buildUnderlineElement(item, doc, existingById.get(ulId))
    nextMapElements.set(el.id, el)
    zOrder.push(el.id)
  }

  // 3. Nodes & their bound text labels
  for (const item of layout.orderedNodes) {
    const isRoot = item.depth === 0
    const isL1 = item.depth === 1
    const rootPal = MINDMAP_ROOT_PALETTE[doc.colorMode]
    const branchPal = getBranchPalette(doc.colorMode, item.branchIndex)

    const backgroundColor = isRoot ? rootPal.bg : isL1 ? branchPal.bg : 'transparent'
    const strokeColor = isRoot ? rootPal.stroke : isL1 ? branchPal.border : 'transparent'
    const strokeWidth = isRoot ? 2 : isL1 ? 1.5 : 0
    const roundness = isRoot
      ? ({ type: 3 as const, value: 12 })
      : isL1
        ? ({ type: 3 as const, value: 8 })
        : ({ type: 3 as const, value: 6 })
    const isEmpty = item.node.text.trim().length === 0
    const textColor = isEmpty ? '#94a3b8' : isRoot ? rootPal.text : branchPal.text
    const displayText = isEmpty ? '输入主题…' : item.wrappedText

    const prevRect = existingById.get(item.node.id)
    const prevLabel = existingLabelByContainer.get(item.node.id) ?? existingById.get(mindMapLabelId(doc.mapId, item.node.id))

    const nodeMeta: MindMapElementMeta = {
      mapId: doc.mapId,
      nodeId: item.node.id,
      role: 'node',
      depth: item.depth,
      ...(item.parentId ? { parentId: item.parentId } : {}),
    }
    const customData: Record<string, unknown> = {
      waoMindMap: nodeMeta,
      ...(isRoot ? { waoMindMapV2: doc } : {}),
    }

    const labelMeta: MindMapElementMeta = {
      mapId: doc.mapId,
      nodeId: item.node.id,
      role: 'label',
      depth: item.depth,
    }

    const [createdRect, createdLabel] = convertToExcalidrawElements(
      [
        {
          type: 'rectangle' as const,
          id: item.node.id,
          x: item.x,
          y: item.y,
          width: item.width,
          height: item.height,
          backgroundColor,
          strokeColor,
          fillStyle: 'solid' as const,
          strokeWidth,
          roughness: 0,
          roundness,
          customData,
          label: {
            text: displayText,
            fontFamily,
            fontSize: item.fontSize,
            strokeColor: textColor,
            textAlign: isRoot ? 'center' : 'left',
          },
        },
      ],
      { regenerateIds: false },
    )

    const labelId = prevLabel?.id ?? (createdLabel?.type === 'text' ? createdLabel.id : mindMapLabelId(doc.mapId, item.node.id))

    const preservedArrows = new Set<string>(externalArrowsByNode.get(item.node.id) ?? [])
    for (const bound of prevRect?.boundElements ?? []) {
      if (bound.type === 'arrow' && !mapOwnedIds.has(bound.id)) {
        const arrowEl = existingById.get(bound.id)
        if (arrowEl && !arrowEl.isDeleted) preservedArrows.add(bound.id)
      }
    }
    const boundElements: Array<{ id: string; type: 'text' | 'arrow' }> = [
      { id: labelId, type: 'text' },
      ...Array.from(preservedArrows).map((id) => ({ id, type: 'arrow' as const })),
    ]

    const rectEl = prevRect && prevRect.type === 'rectangle'
      ? newElementWith(prevRect, {
          isDeleted: false,
          x: item.x,
          y: item.y,
          width: item.width,
          height: item.height,
          backgroundColor,
          strokeColor,
          fillStyle: 'solid',
          strokeWidth,
          roughness: 0,
          roundness,
          frameId: null,
          boundElements,
          customData,
        })
      : newElementWith(createdRect!, { boundElements, frameId: null, customData })

    const measuredW = createdLabel?.type === 'text' ? createdLabel.width : Math.max(24, item.width - 16)
    const measuredH = createdLabel?.type === 'text' ? createdLabel.height : Math.max(18, item.height - 10)
    const labelX = isRoot
      ? item.x + (item.width - measuredW) / 2
      : item.x + (isL1 ? 16 : 10)
    const labelY = item.y + (item.height - measuredH) / 2

    const labelEl = prevLabel && prevLabel.type === 'text'
      ? newElementWith(prevLabel, {
          isDeleted: false,
          containerId: item.node.id,
          x: labelX,
          y: labelY,
          width: measuredW,
          height: measuredH,
          text: displayText,
          originalText: isEmpty ? '' : item.node.text,
          fontFamily,
          fontSize: item.fontSize,
          strokeColor: textColor,
          textAlign: isRoot ? 'center' : 'left',
          verticalAlign: 'middle',
          opacity: isEmpty ? 60 : 100,
          frameId: null,
          customData: { waoMindMap: labelMeta },
        })
      : createdLabel && createdLabel.type === 'text'
        ? newElementWith(createdLabel, {
            containerId: item.node.id,
            x: labelX,
            y: labelY,
            text: displayText,
            originalText: isEmpty ? '' : item.node.text,
            strokeColor: textColor,
            textAlign: isRoot ? 'center' : 'left',
            verticalAlign: 'middle',
            opacity: isEmpty ? 60 : 100,
            frameId: null,
            customData: { waoMindMap: labelMeta },
          })
        : null

    nextMapElements.set(rectEl.id, rectEl)
    zOrder.push(rectEl.id)
    if (labelEl) {
      nextMapElements.set(labelEl.id, labelEl)
      zOrder.push(labelEl.id)
    }
  }

  // Rebuild scene keeping external elements (and retargeting external bound arrows)
  const emitted = new Set<string>()
  const output: Element[] = []
  let insertedMapBlock = false

  const pushMapBlock = () => {
    if (insertedMapBlock) return
    insertedMapBlock = true
    for (const id of zOrder) {
      const el = nextMapElements.get(id)
      if (el && !emitted.has(id)) {
        output.push(el)
        emitted.add(id)
      }
    }
  }

  for (const el of sceneElements) {
    if (mapOwnedIds.has(el.id)) {
      if (!insertedMapBlock) pushMapBlock()
      if (!emitted.has(el.id)) {
        // Previously owned element that is now collapsed or removed -> mark deleted for clean Undo/Redo
        output.push(el.isDeleted ? el : newElementWith(el, { isDeleted: true }))
        emitted.add(el.id)
      }
      continue
    }
    if (!el.isDeleted && el.type === 'arrow') {
      output.push(retargetExternalArrow(el as ExcalidrawArrowElement, doc, layout, allNodeIds))
      continue
    }
    output.push(el)
  }

  pushMapBlock()
  return { elements: output, layout }
}

/**
 * Detects whether a root node was dragged on the Excalidraw canvas and translates
 * the entire mind map cleanly to match the new root position.
 */
export function syncDraggedRootOrigin(
  sceneElements: readonly Element[],
  doc: MindMapDocumentV2,
  fontFamily: number,
): { doc: MindMapDocumentV2; elements: Element[] } | null {
  const rootEl = sceneElements.find((el) => el.id === doc.root.id && !el.isDeleted)
  if (!rootEl) return null
  const currentLayout = layoutMindMap(doc)
  const expected = currentLayout.nodes.get(doc.root.id)
  if (!expected) return null
  const dx = Math.round(rootEl.x - expected.x)
  const dy = Math.round(rootEl.y - expected.y)
  if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return null
  const movedDoc = moveMindMapOrigin(doc, dx, dy)
  const { elements } = projectMindMapToScene(sceneElements, movedDoc, fontFamily)
  return { doc: movedDoc, elements }
}
