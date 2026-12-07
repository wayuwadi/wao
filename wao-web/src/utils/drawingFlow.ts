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
export type FlowDirection = 'right' | 'down'
type Point = { x: number; y: number }

export function canExtendFlow(element: Element | undefined) {
  return element && !element.isDeleted && !element.locked && !element.frameId && !element.groupIds.length &&
    ['rectangle', 'diamond', 'ellipse'].includes(element.type)
}

function node(preset: FlowPreset, center: Point, fontFamily: number) {
  const { width, height, kind } = preset
  const type = kind === 'decision' ? 'diamond' : kind === 'terminal' ? 'ellipse' : 'rectangle'
  return {
    id: crypto.randomUUID(), type, width, height, x: center.x - width / 2, y: center.y - height / 2,
    strokeColor: preset.stroke, backgroundColor: preset.fill, fillStyle: 'solid', strokeWidth: 1, roughness: 0,
    roundness: type === 'rectangle' && kind !== 'database' ? { type: 3 as const, value: kind === 'label' ? 18 : 15 } : null,
    customData: { waoFlow: kind },
    label: { text: kind === 'terminal' ? '开始' : preset.title, fontFamily, fontSize: kind === 'label' ? 15 : 18, strokeColor: '#18518c' },
  } as const
}

export function createFlowNode(preset: FlowPreset, center: Point, fontFamily: number) {
  const shape = node(preset, center, fontFamily)
  return { elements: convertToExcalidrawElements([shape], { regenerateIds: false }), selectedId: shape.id }
}

export function extendFlow(elements: readonly Element[], source: Element, preset: FlowPreset, direction: FlowDirection, font: number) {
  const vertical = direction === 'down'
  const center = { x: source.x + source.width / 2, y: source.y + source.height / 2 }
  const next = { ...center }
  if (vertical) next.y += (source.height + preset.height) / 2 + 72
  else next.x += (source.width + preset.width) / 2 + 88
  // Additional branches fan out along the free axis instead of covering a sibling.
  const occupied = elements.filter(e => !e.isDeleted && !['arrow', 'line', 'frame'].includes(e.type))
    .sort((a, b) => vertical ? a.x - b.x : a.y - b.y)
  for (const e of occupied) {
    if (Math.abs(e.x + e.width / 2 - next.x) >= (e.width + preset.width) / 2 + 12 ||
        Math.abs(e.y + e.height / 2 - next.y) >= (e.height + preset.height) / 2 + 12) continue
    if (vertical) next.x = e.x + e.width + preset.width / 2 + 36
    else next.y = e.y + e.height + preset.height / 2 + 36
  }
  const child = node(preset, next, font)
  const x = vertical ? center.x : source.x + source.width + 4
  const y = vertical ? source.y + source.height + 4 : center.y
  const dx = (vertical ? next.x : child.x - 4) - x
  const dy = (vertical ? child.y - 4 : next.y) - y
  const points = !dx || !dy ? [[0, 0], [dx, dy]] : vertical
    ? [[0, 0], [0, dy / 2], [dx, dy / 2], [dx, dy]]
    : [[0, 0], [dx / 2, 0], [dx / 2, dy], [dx, dy]]
  const arrowId = crypto.randomUUID()
  const arrow = {
    type: 'arrow' as const, id: arrowId, x, y, elbowed: true, start: { id: source.id }, end: { id: child.id },
    points: points as Extract<Element, { type: 'arrow' }>['points'],
    strokeColor: '#868e96', strokeWidth: 1, roughness: 0, endArrowhead: 'arrow' as const,
  }
  const batch = convertToExcalidrawElements([
    { type: source.type === 'diamond' || source.type === 'ellipse' ? source.type : 'rectangle', id: source.id, x: source.x, y: source.y, width: source.width, height: source.height, angle: source.angle },
    child,
    arrow,
  ], { regenerateIds: false })
  const boundElements = [...(source.boundElements ?? []), { id: arrowId, type: 'arrow' as const }]
  const updated = elements.map(e => e.id === source.id ? newElementWith(e, { boundElements }) : e)
  return { elements: [...updated, ...batch.filter(e => e.id !== source.id)], selectedId: child.id }
}
