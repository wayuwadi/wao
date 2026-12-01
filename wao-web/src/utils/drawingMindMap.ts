import { convertToExcalidrawElements, newElementWith } from '@excalidraw/excalidraw'
import type { OrderedExcalidrawElement as Element } from '@excalidraw/excalidraw/element/types'

type Box = Pick<Element, 'id' | 'x' | 'y' | 'width' | 'height'>
const width = 144, height = 52, columnGap = 72, rowGap = 32

function topic(x: number, y: number, text: string, fontFamily: number, root = false) {
  return {
    id: crypto.randomUUID(), type: 'rectangle' as const, x, y, width, height,
    customData: { waoMindMap: root ? 'root' : 'topic' },
    backgroundColor: root ? '#dbe4ff' : '#e7f5ff', strokeColor: root ? '#4263eb' : '#1971c2',
    fillStyle: 'solid' as const, roughness: 0, roundness: { type: 3 as const },
    label: { text, fontFamily, fontSize: 18, strokeColor: '#1e293b' },
  }
}

function branch(parent: Box, child: Box) {
  const x = parent.x + parent.width + 3, y = parent.y + parent.height / 2
  return {
    type: 'arrow' as const, id: crypto.randomUUID(), x, y,
    // An explicit two-point path also preserves horizontal (zero-height) branches.
    points: [[0, 0], [child.x - 3 - x, child.y + child.height / 2 - y]] as Extract<Element, { type: 'arrow' }>['points'],
    start: { id: parent.id }, end: { id: child.id },
    startArrowhead: null, endArrowhead: null, roughness: 0, strokeColor: '#748ffc',
  }
}

export function createMindMap(x: number, y: number, fontFamily: number) {
  const root = topic(x - width - columnGap / 2, y - height / 2, '中心主题', fontFamily, true)
  const children = ['分支一', '分支二'].map((label, i) => topic(x + columnGap / 2,
    root.y + (i - 0.5) * (height + rowGap), label, fontFamily))
  const elements = convertToExcalidrawElements([root, ...children, ...children.map(child => branch(root, child)),
    { type: 'frame', name: '思维导图', children: [root.id, ...children.map(child => child.id)],
      customData: { waoMindMap: 'frame' } }], { regenerateIds: false })
  return { elements, selectedId: root.id }
}

export function mindMapTarget(elements: readonly Element[], selected: Element) {
  const item = selected.type === 'text' && selected.containerId
    ? elements.find(e => e.id === selected.containerId && !e.isDeleted) : selected
  if (!item || item.locked || selected.locked || (!item.frameId && item.type !== 'frame')) return
  const frame = item.type === 'frame' ? item : elements.find(e => e.id === item.frameId)
  if (frame?.type !== 'frame' || frame.customData?.waoMindMap !== 'frame' || frame.locked || frame.isDeleted) return
  const parent = item === frame ? elements.find(e => e.frameId === frame.id && !e.isDeleted && e.customData?.waoMindMap === 'root') : item
  if (parent?.type === 'rectangle' && !parent.locked && ['root', 'topic'].includes(parent.customData?.waoMindMap)) return { frame, parent }
}

export function appendMindMapTopic(elements: readonly Element[], target: NonNullable<ReturnType<typeof mindMapTarget>>, fontFamily: number) {
  const { frame, parent } = target
  const x = parent.x + parent.width + columnGap
  let y = parent.y + (parent.height - height) / 2
  const obstacles = elements.filter(e => e.frameId === frame.id && !e.isDeleted && e.type !== 'arrow' &&
    e.x < x + width && e.x + e.width > x).sort((a, b) => a.y - b.y)
  for (const box of obstacles) {
    if (box.y >= y + height + rowGap) break
    y = Math.max(y, box.y + box.height + rowGap)
  }
  const child = topic(x, y, '子主题', fontFamily)
  const edge = branch(parent, child)
  // The converter resolves bindings within its own batch. Use a geometry-only copy as its start target.
  const batch = convertToExcalidrawElements([
    { type: 'rectangle', id: parent.id, x: parent.x, y: parent.y, width: parent.width, height: parent.height, angle: parent.angle },
    child, edge,
  ], { regenerateIds: false })
  const added = batch.filter(e => e.id !== parent.id).map(e => ({ ...e, frameId: frame.id }))
  const boundElements = [...(parent.boundElements ?? []), { type: 'arrow' as const, id: edge.id }]
  const result = elements.flatMap(e => {
    if (e.id === parent.id) return [newElementWith(parent, { boundElements })]
    if (e.id !== frame.id) return [e]
    // Children precede the frame in scene order, including after a copy/paste.
    const left = Math.min(frame.x, x - rowGap), top = Math.min(frame.y, y - rowGap)
    return [...added, newElementWith(frame, { x: left, y: top,
      width: Math.max(frame.x + frame.width, x + width + rowGap) - left,
      height: Math.max(frame.y + frame.height, y + height + rowGap) - top })]
  })
  return { elements: result, selectedId: child.id }
}
