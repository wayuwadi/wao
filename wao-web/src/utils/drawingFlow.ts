import { convertToExcalidrawElements, newElementWith } from '@excalidraw/excalidraw'
import type { OrderedExcalidrawElement as Element } from '@excalidraw/excalidraw/element/types'

export const flowPresets = [
  { kind: 'service', title: '服务模块', width: 176, height: 68, fill: '#e3f2fd', stroke: '#a5bdd4' },
  { kind: 'job', title: '定时任务', width: 176, height: 68, fill: '#fff3c4', stroke: '#f08c00' },
  { kind: 'database', title: '数据库', width: 112, height: 88, fill: '#e0f7ed', stroke: '#2b8a63' },
  { kind: 'label', title: '步骤标签', width: 120, height: 36, fill: '#f4f9ff', stroke: '#b5cde5' },
  { kind: 'decision', title: '条件判断', width: 180, height: 116, fill: '#f3edff', stroke: '#9775d0' },
  { kind: 'terminal', title: '开始结束', width: 140, height: 68, fill: '#e0f6fa', stroke: '#66afbe' },
] as const
export type FlowPreset = typeof flowPresets[number]
export type FourWayDirection = 'top' | 'right' | 'bottom' | 'left'
export type FlowDirection = FourWayDirection | 'down'
export type FlowPoint = { x: number; y: number }

export interface FlowSnapTarget {
  element: Element
  entrySide: FourWayDirection
  anchor: FlowPoint
  label: string
}

const FLOW_SHAPE_TYPES = new Set(['rectangle', 'diamond', 'ellipse'])
const ARROW_COLOR = '#64748b'
const ARROW_LABEL_COLOR = '#334155'
const DEFAULT_TEXT_COLOR = '#1e293b'
export const FLOW_GAP_H = 128
export const FLOW_GAP_V = 120
const FLOW_FAN_GAP = 36
const FLOW_ARROW_START_GAP = 6
const FLOW_ARROW_END_GAP = 8

export interface DragPillLayoutInput {
  targetBox: { x: number; y: number; width: number; height: number } | null
  pointer: FlowPoint
  containerWidth: number
  containerHeight: number
  estimatedWidth?: number
}

export interface DragPillPosition {
  left: number
  top: number
  flippedAbove: boolean
}

/**
 * Computes responsive external side gap for 4-way '+' growth handles across zoom levels,
 * keeping handles clear of Excalidraw's resize corners while preventing collisions with branch labels.
 */
export function computeFlowHandleSideGap(zoom: number): number {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  return Math.round(Math.max(16, Math.min(24, 22 * safeZoom)))
}

/**
 * Detects which sides of a flow element currently have incoming bound arrows so the '+'
 * handle on that edge can keep extra visual clearance from the arrowhead tip.
 */
export function getIncomingArrowSides(elements: readonly Element[], target: Element): Set<FourWayDirection> {
  const sides = new Set<FourWayDirection>()
  const cx = target.x + target.width / 2
  const cy = target.y + target.height / 2
  for (const el of elements) {
    if (el.isDeleted || el.type !== 'arrow' || el.endBinding?.elementId !== target.id) continue
    const startId = el.startBinding?.elementId
    const source = startId ? elements.find((item) => !item.isDeleted && item.id === startId) : undefined
    const refX = source ? source.x + source.width / 2 : el.x
    const refY = source ? source.y + source.height / 2 : el.y
    const dx = refX - cx
    const dy = refY - cy
    const normX = Math.abs(dx) / Math.max(1, target.width / 2)
    const normY = Math.abs(dy) / Math.max(1, target.height / 2)
    if (normX >= normY) {
      sides.add(dx < 0 ? 'left' : 'right')
    } else {
      sides.add(dy < 0 ? 'top' : 'bottom')
    }
  }
  return sides
}

/**
 * Positions the magnetic drag hint pill outside the target box (centered below by default,
 * auto-flipped above near the bottom edge, and horizontally clamped inside container margins).
 */
export function computeDragPillPosition(input: DragPillLayoutInput): DragPillPosition {
  const margin = 12
  const halfW = Math.round((input.estimatedWidth ?? 168) / 2)
  const clampX = (rawX: number) => {
    if (input.containerWidth <= 0) return Math.round(rawX)
    const minX = margin + halfW
    const maxX = input.containerWidth - margin - halfW
    if (minX > maxX) return Math.round(input.containerWidth / 2)
    return Math.round(Math.max(minX, Math.min(maxX, rawX)))
  }

  if (input.targetBox) {
    const centerX = input.targetBox.x + input.targetBox.width / 2
    const boxBottom = input.targetBox.y + input.targetBox.height
    const flippedAbove = input.containerHeight > 0 && input.containerHeight - boxBottom < 44
    const top = flippedAbove
      ? Math.max(margin, Math.round(input.targetBox.y - 36))
      : Math.round(boxBottom + 10)
    return {
      left: clampX(centerX),
      top,
      flippedAbove,
    }
  }

  const flippedAbove = input.containerHeight > 0 && input.containerHeight - input.pointer.y < 52
  const top = flippedAbove
    ? Math.max(margin, Math.round(input.pointer.y - 38))
    : Math.round(input.pointer.y + 18)
  return {
    left: clampX(input.pointer.x),
    top,
    flippedAbove,
  }
}

export function normalizeFlowDirection(direction: FlowDirection): FourWayDirection {
  return direction === 'down' ? 'bottom' : direction
}

export function isMindMapElement(element: Element | undefined | null): boolean {
  if (!element?.customData || typeof element.customData !== 'object') return false
  const data = element.customData as Record<string, unknown>
  return Boolean(data.waoMindMap || data.waoMindMapV2)
}

export function canExtendFlow(element: Element | undefined): element is Element {
  return Boolean(
    element &&
      !element.isDeleted &&
      !element.locked &&
      !element.frameId &&
      !element.groupIds.length &&
      !isMindMapElement(element) &&
      !element.customData?.waoTable &&
      FLOW_SHAPE_TYPES.has(element.type),
  )
}

export function canConnectFlowTarget(element: Element | undefined, sourceId: string): element is Element {
  return canExtendFlow(element) && element.id !== sourceId
}

export function getElementEdgeAnchor(element: Pick<Element, 'x' | 'y' | 'width' | 'height'>, side: FourWayDirection, offset = 0): FlowPoint {
  const cx = element.x + element.width / 2
  const cy = element.y + element.height / 2
  switch (side) {
    case 'top':
      return { x: cx, y: element.y - offset }
    case 'right':
      return { x: element.x + element.width + offset, y: cy }
    case 'bottom':
      return { x: cx, y: element.y + element.height + offset }
    case 'left':
      return { x: element.x - offset, y: cy }
  }
}

export function getElementLabelText(elements: readonly Element[], element: Element): string {
  const boundText = elements.find(
    (item) => !item.isDeleted && item.type === 'text' && item.containerId === element.id,
  )
  if (boundText && boundText.type === 'text') {
    const raw = (boundText.originalText ?? boundText.text ?? '').trim()
    if (raw) return raw
  }
  return ''
}

export function nextDiamondBranchLabel(elements: readonly Element[], source: Element): '是' | '否' | undefined {
  if (source.type !== 'diamond') return undefined
  const outgoingArrows = elements.filter(
    (el) => !el.isDeleted && el.type === 'arrow' && el.startBinding?.elementId === source.id,
  )
  if (outgoingArrows.length === 0) return '是'
  if (outgoingArrows.length === 1) {
    const existingLabel = getElementLabelText(elements, outgoingArrows[0]!)
    return existingLabel === '否' ? '是' : '否'
  }
  return undefined
}

function buildOrthogonalPoints(
  start: FlowPoint,
  end: FlowPoint,
  exitSide: FourWayDirection,
  entrySide?: FourWayDirection,
): [number, number][] {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const horizontalExit = exitSide === 'left' || exitSide === 'right'
  const verticalExit = exitSide === 'top' || exitSide === 'bottom'

  if (Math.abs(dx) < 2 || Math.abs(dy) < 2) {
    return [
      [0, 0],
      [dx, dy],
    ]
  }

  // Natural L-bend when exit and entry axes are perpendicular
  if (entrySide) {
    const horizontalEntry = entrySide === 'left' || entrySide === 'right'
    if (horizontalExit && !horizontalEntry) {
      const aligned = (exitSide === 'right' && dx > 12) || (exitSide === 'left' && dx < -12)
      if (aligned) {
        return [
          [0, 0],
          [dx, 0],
          [dx, dy],
        ]
      }
    }
    if (verticalExit && horizontalEntry) {
      const aligned = (exitSide === 'bottom' && dy > 12) || (exitSide === 'top' && dy < -12)
      if (aligned) {
        return [
          [0, 0],
          [0, dy],
          [dx, dy],
        ]
      }
    }
  }

  if (verticalExit) {
    const midY = dy / 2
    return [
      [0, 0],
      [0, midY],
      [dx, midY],
      [dx, dy],
    ]
  }
  const midX = dx / 2
  return [
    [0, 0],
    [midX, 0],
    [midX, dy],
    [dx, dy],
  ]
}

export function buildOrthogonalPreviewPath(
  start: FlowPoint,
  end: FlowPoint,
  exitSide: FourWayDirection,
  entrySide?: FourWayDirection,
): string {
  const pts = buildOrthogonalPoints(start, end, exitSide, entrySide)
  return pts
    .map(([px, py], idx) => `${idx === 0 ? 'M' : 'L'} ${(start.x + px).toFixed(1)} ${(start.y + py).toFixed(1)}`)
    .join(' ')
}

function chooseEntrySide(target: Element, referencePoint: FlowPoint, exitSide: FourWayDirection): FourWayDirection {
  const cx = target.x + target.width / 2
  const cy = target.y + target.height / 2
  const dx = referencePoint.x - cx
  const dy = referencePoint.y - cy
  const normX = Math.abs(dx) / Math.max(1, target.width / 2)
  const normY = Math.abs(dy) / Math.max(1, target.height / 2)
  if (normX > normY) {
    return dx < 0 ? 'left' : 'right'
  }
  if (normY > normX) {
    return dy < 0 ? 'top' : 'bottom'
  }
  const opposite: Record<FourWayDirection, FourWayDirection> = {
    top: 'bottom',
    right: 'left',
    bottom: 'top',
    left: 'right',
  }
  return opposite[exitSide]
}

export function findFlowSnapTarget(
  elements: readonly Element[],
  sourceId: string,
  sceneX: number,
  sceneY: number,
  exitSide: FourWayDirection,
  referencePoint?: FlowPoint,
  snapPadding = 26,
): FlowSnapTarget | null {
  let best: { el: Element; dist: number } | null = null
  for (let i = elements.length - 1; i >= 0; i--) {
    const el = elements[i]!
    if (!canConnectFlowTarget(el, sourceId)) continue
    const inBox =
      sceneX >= el.x - snapPadding &&
      sceneX <= el.x + el.width + snapPadding &&
      sceneY >= el.y - snapPadding &&
      sceneY <= el.y + el.height + snapPadding
    if (!inBox) continue
    const cx = el.x + el.width / 2
    const cy = el.y + el.height / 2
    const dist = Math.hypot(sceneX - cx, sceneY - cy)
    // Prefer direct inside hit (higher z-order wins immediately)
    const insideExact =
      sceneX >= el.x && sceneX <= el.x + el.width && sceneY >= el.y && sceneY <= el.y + el.height
    if (insideExact) {
      best = { el, dist: -1 }
      break
    }
    if (!best || dist < best.dist) {
      best = { el, dist }
    }
  }
  if (!best) return null
  const ref = referencePoint ?? { x: sceneX, y: sceneY }
  const entrySide = chooseEntrySide(best.el, ref, exitSide)
  const anchor = getElementEdgeAnchor(best.el, entrySide, 0)
  return {
    element: best.el,
    entrySide,
    anchor,
    label: getElementLabelText(elements, best.el),
  }
}

function node(preset: FlowPreset, center: FlowPoint, fontFamily: number) {
  const { width, height, kind } = preset
  const type = kind === 'decision' ? 'diamond' : kind === 'terminal' ? 'ellipse' : 'rectangle'
  return {
    id: crypto.randomUUID(),
    type,
    width,
    height,
    x: center.x - width / 2,
    y: center.y - height / 2,
    strokeColor: preset.stroke,
    backgroundColor: preset.fill,
    fillStyle: 'solid' as const,
    strokeWidth: 1,
    roughness: 0,
    roundness: type === 'rectangle' && kind !== 'database' ? { type: 3 as const, value: kind === 'label' ? 18 : 15 } : null,
    customData: { waoFlow: kind },
    label: {
      text: kind === 'terminal' ? '开始' : preset.title,
      fontFamily,
      fontSize: kind === 'label' ? 15 : 18,
      strokeColor: '#18518c',
    },
  } as const
}

function buildInheritedChildSkeleton(
  elements: readonly Element[],
  source: Element,
  center: FlowPoint,
  fontFamily: number,
  branchLabel?: '是' | '否',
  explicitLabel?: string,
) {
  const boundText = elements.find(
    (item) => !item.isDeleted && item.type === 'text' && item.containerId === source.id,
  )
  const isFromDiamond = source.type === 'diamond'
  const childType: 'rectangle' | 'diamond' | 'ellipse' = isFromDiamond
    ? 'rectangle'
    : source.type === 'ellipse'
      ? 'ellipse'
      : 'rectangle'
  const width = isFromDiamond ? 180 : Math.round(Math.max(120, Math.min(260, source.width)))
  const height = isFromDiamond ? 64 : Math.round(Math.max(48, Math.min(140, source.height)))
  const customData: Record<string, unknown> = {}
  if (source.customData?.waoSemanticPreset) {
    customData.waoSemanticPreset = source.customData.waoSemanticPreset
  }
  if (source.customData?.waoFlow && !isFromDiamond) {
    customData.waoFlow = source.customData.waoFlow
  } else {
    customData.waoFlow = childType === 'ellipse' ? 'terminal' : 'service'
  }
  const textColor = boundText && boundText.type === 'text' ? boundText.strokeColor : DEFAULT_TEXT_COLOR
  const fontSize = boundText && boundText.type === 'text' ? Math.max(14, Math.min(22, boundText.fontSize)) : 16
  const defaultTitle = explicitLabel ?? (branchLabel === '是' ? '执行分支' : branchLabel === '否' ? '备选分支' : '新步骤')
  return {
    id: crypto.randomUUID(),
    type: childType,
    width,
    height,
    x: center.x - width / 2,
    y: center.y - height / 2,
    strokeColor: source.strokeColor,
    backgroundColor: source.backgroundColor,
    fillStyle: source.fillStyle,
    strokeWidth: source.strokeWidth,
    roughness: source.roughness,
    opacity: source.opacity,
    roundness:
      childType === 'rectangle'
        ? (source.roundness ?? { type: 3 as const, value: 15 })
        : null,
    customData,
    label: {
      text: defaultTitle,
      fontFamily,
      fontSize,
      strokeColor: textColor,
    },
  }
}

export function createFlowNode(preset: FlowPreset, center: FlowPoint, fontFamily: number) {
  const shape = node(preset, center, fontFamily)
  return { elements: convertToExcalidrawElements([shape], { regenerateIds: false }), selectedId: shape.id }
}

function shapeSkeleton(el: Element) {
  return {
    type: el.type === 'diamond' || el.type === 'ellipse' ? el.type : ('rectangle' as const),
    id: el.id,
    x: el.x,
    y: el.y,
    width: el.width,
    height: el.height,
    angle: el.angle,
  }
}

function resolveNonOverlappingCenter(
  elements: readonly Element[],
  source: Element,
  direction: FourWayDirection,
  childWidth: number,
  childHeight: number,
): FlowPoint {
  const center = { x: source.x + source.width / 2, y: source.y + source.height / 2 }
  const next = { ...center }
  if (direction === 'bottom') next.y += (source.height + childHeight) / 2 + FLOW_GAP_V
  else if (direction === 'top') next.y -= (source.height + childHeight) / 2 + FLOW_GAP_V
  else if (direction === 'right') next.x += (source.width + childWidth) / 2 + FLOW_GAP_H
  else next.x -= (source.width + childWidth) / 2 + FLOW_GAP_H

  const vertical = direction === 'top' || direction === 'bottom'
  const occupied = elements
    .filter((e) => !e.isDeleted && !['arrow', 'line', 'frame'].includes(e.type) && !(e.type === 'text' && e.containerId))
    .sort((a, b) => (vertical ? a.x - b.x : a.y - b.y))

  for (const e of occupied) {
    if (
      Math.abs(e.x + e.width / 2 - next.x) >= (e.width + childWidth) / 2 + 12 ||
      Math.abs(e.y + e.height / 2 - next.y) >= (e.height + childHeight) / 2 + 12
    ) {
      continue
    }
    if (vertical) next.x = e.x + e.width + childWidth / 2 + FLOW_FAN_GAP
    else next.y = e.y + e.height + childHeight / 2 + FLOW_FAN_GAP
  }
  return next
}

export function extendFlow(
  elements: readonly Element[],
  source: Element,
  preset: FlowPreset,
  direction: FlowDirection,
  font: number,
) {
  const dir = normalizeFlowDirection(direction)
  const next = resolveNonOverlappingCenter(elements, source, dir, preset.width, preset.height)
  const child = node(preset, next, font)
  return finalizeFlowExtension(elements, source, child, dir, font)
}

export function extendFlowInDirection(
  elements: readonly Element[],
  source: Element,
  direction: FourWayDirection,
  font: number,
  options?: { targetCenter?: FlowPoint; label?: string },
) {
  const branchLabel = nextDiamondBranchLabel(elements, source)
  const probe = buildInheritedChildSkeleton(elements, source, { x: 0, y: 0 }, font, branchLabel, options?.label)
  const nextCenter =
    options?.targetCenter ??
    resolveNonOverlappingCenter(elements, source, direction, probe.width, probe.height)
  const child = buildInheritedChildSkeleton(elements, source, nextCenter, font, branchLabel, options?.label)
  return finalizeFlowExtension(elements, source, child, direction, font, branchLabel)
}

function finalizeFlowExtension(
  elements: readonly Element[],
  source: Element,
  child: {
    id: string
    type: 'rectangle' | 'diamond' | 'ellipse'
    x: number
    y: number
    width: number
    height: number
    [key: string]: unknown
  },
  direction: FourWayDirection,
  font: number,
  explicitBranchLabel?: '是' | '否',
) {
  const branchLabel = explicitBranchLabel ?? nextDiamondBranchLabel(elements, source)
  const opposite: Record<FourWayDirection, FourWayDirection> = {
    top: 'bottom',
    right: 'left',
    bottom: 'top',
    left: 'right',
  }
  const start = getElementEdgeAnchor(source, direction, FLOW_ARROW_START_GAP)
  const end = getElementEdgeAnchor(child, opposite[direction], FLOW_ARROW_END_GAP)
  const points = buildOrthogonalPoints(start, end, direction, opposite[direction])
  const arrowId = crypto.randomUUID()
  const arrow: Record<string, unknown> = {
    type: 'arrow' as const,
    id: arrowId,
    x: start.x,
    y: start.y,
    elbowed: true,
    start: { id: source.id },
    end: { id: child.id },
    points: points as Extract<Element, { type: 'arrow' }>['points'],
    strokeColor: ARROW_COLOR,
    strokeWidth: 1.5,
    roughness: 0,
    endArrowhead: 'triangle' as const,
  }
  if (branchLabel) {
    arrow.label = {
      text: branchLabel,
      fontFamily: font,
      fontSize: 14,
      strokeColor: ARROW_LABEL_COLOR,
    }
  }
  const batch = convertToExcalidrawElements(
    [shapeSkeleton(source), child as never, arrow as never],
    { regenerateIds: false },
  )
  const boundElements = [...(source.boundElements ?? []), { id: arrowId, type: 'arrow' as const }]
  const updated = elements.map((e) => (e.id === source.id ? newElementWith(e, { boundElements }) : e))
  return {
    elements: [...updated, ...batch.filter((e) => e.id !== source.id)],
    selectedId: child.id,
    arrowId,
    branchLabel,
  }
}

export function connectFlowNodes(
  elements: readonly Element[],
  source: Element,
  target: Element,
  exitSide: FourWayDirection,
  font: number,
  explicitEntrySide?: FourWayDirection,
) {
  const start = getElementEdgeAnchor(source, exitSide, FLOW_ARROW_START_GAP)
  const entrySide = explicitEntrySide ?? chooseEntrySide(target, start, exitSide)
  const end = getElementEdgeAnchor(target, entrySide, FLOW_ARROW_END_GAP)
  const points = buildOrthogonalPoints(start, end, exitSide, entrySide)
  const branchLabel = nextDiamondBranchLabel(elements, source)
  const arrowId = crypto.randomUUID()
  const arrow: Record<string, unknown> = {
    type: 'arrow' as const,
    id: arrowId,
    x: start.x,
    y: start.y,
    elbowed: true,
    start: { id: source.id },
    end: { id: target.id },
    points: points as Extract<Element, { type: 'arrow' }>['points'],
    strokeColor: ARROW_COLOR,
    strokeWidth: 1.5,
    roughness: 0,
    endArrowhead: 'triangle' as const,
  }
  if (branchLabel) {
    arrow.label = {
      text: branchLabel,
      fontFamily: font,
      fontSize: 14,
      strokeColor: ARROW_LABEL_COLOR,
    }
  }
  const batch = convertToExcalidrawElements(
    [shapeSkeleton(source), shapeSkeleton(target), arrow as never],
    { regenerateIds: false },
  )
  const sourceBound = [...(source.boundElements ?? []), { id: arrowId, type: 'arrow' as const }]
  const targetBound = [...(target.boundElements ?? []), { id: arrowId, type: 'arrow' as const }]
  const updated = elements.map((e) => {
    if (e.id === source.id) return newElementWith(e, { boundElements: sourceBound })
    if (e.id === target.id) return newElementWith(e, { boundElements: targetBound })
    return e
  })
  return {
    elements: [...updated, ...batch.filter((e) => e.id !== source.id && e.id !== target.id)],
    arrowId,
    branchLabel,
  }
}
