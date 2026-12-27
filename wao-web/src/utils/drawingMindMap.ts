import { convertToExcalidrawElements, newElementWith } from '@excalidraw/excalidraw'
import type { OrderedExcalidrawElement as Element } from '@excalidraw/excalidraw/element/types'
import { createDefaultMindMapDoc, projectMindMapToScene } from './mindmap'

type Box = Pick<Element, 'id' | 'x' | 'y' | 'width' | 'height'>
const width = 144
const height = 52
const columnGap = 72
const rowGap = 32

function legacyTopic(x: number, y: number, text: string, fontFamily: number, root = false) {
  return {
    id: crypto.randomUUID(),
    type: 'rectangle' as const,
    x,
    y,
    width,
    height,
    customData: { waoMindMap: root ? 'root' : 'topic' },
    backgroundColor: root ? '#dbe4ff' : '#e7f5ff',
    strokeColor: root ? '#4263eb' : '#1971c2',
    fillStyle: 'solid' as const,
    roughness: 0,
    roundness: { type: 3 as const },
    label: { text, fontFamily, fontSize: 18, strokeColor: '#1e293b' },
  }
}

function legacyBranch(parent: Box, child: Box) {
  const x = parent.x + parent.width + 3
  const y = parent.y + parent.height / 2
  return {
    type: 'arrow' as const,
    id: crypto.randomUUID(),
    x,
    y,
    points: [[0, 0], [child.x - 3 - x, child.y + child.height / 2 - y]] as Extract<Element, { type: 'arrow' }>['points'],
    start: { id: parent.id },
    end: { id: child.id },
    startArrowhead: null,
    endArrowhead: null,
    roughness: 0,
    strokeColor: '#748ffc',
  }
}

/**
 * Creates a new V2 frameless Mind Map (no outer grey Frame, tree SSOT in root customData.waoMindMapV2).
 */
export function createMindMap(x: number, y: number, fontFamily: number) {
  const doc = createDefaultMindMapDoc(x, y)
  const { elements } = projectMindMapToScene([], doc, fontFamily)
  return { elements, selectedId: doc.root.id, doc }
}

/**
 * Legacy v1 helper retained for backward compatibility with existing tests & legacy scenes.
 */
export function mindMapTarget(elements: readonly Element[], selected: Element) {
  const item =
    selected.type === 'text' && selected.containerId
      ? elements.find((e) => e.id === selected.containerId && !e.isDeleted)
      : selected
  if (!item || item.locked || selected.locked || (!item.frameId && item.type !== 'frame')) return
  const frame = item.type === 'frame' ? item : elements.find((e) => e.id === item.frameId)
  if (frame?.type !== 'frame' || frame.customData?.waoMindMap !== 'frame' || frame.locked || frame.isDeleted) return
  const parent =
    item === frame
      ? elements.find((e) => e.frameId === frame.id && !e.isDeleted && e.customData?.waoMindMap === 'root')
      : item
  if (parent?.type === 'rectangle' && !parent.locked && ['root', 'topic'].includes(parent.customData?.waoMindMap)) {
    return { frame, parent }
  }
}

/**
 * Legacy v1 helper retained for backward compatibility.
 */
export function appendMindMapTopic(
  elements: readonly Element[],
  target: NonNullable<ReturnType<typeof mindMapTarget>>,
  fontFamily: number,
) {
  const { frame, parent } = target
  const x = parent.x + parent.width + columnGap
  let y = parent.y + (parent.height - height) / 2
  const obstacles = elements
    .filter(
      (e) =>
        e.frameId === frame.id &&
        !e.isDeleted &&
        e.type !== 'arrow' &&
        e.x < x + width &&
        e.x + e.width > x,
    )
    .sort((a, b) => a.y - b.y)
  for (const box of obstacles) {
    if (box.y >= y + height + rowGap) break
    y = Math.max(y, box.y + box.height + rowGap)
  }
  const child = legacyTopic(x, y, '子主题', fontFamily)
  const edge = legacyBranch(parent, child)
  const batch = convertToExcalidrawElements(
    [
      {
        type: 'rectangle',
        id: parent.id,
        x: parent.x,
        y: parent.y,
        width: parent.width,
        height: parent.height,
        angle: parent.angle,
      },
      child,
      edge,
    ],
    { regenerateIds: false },
  )
  const added = batch.filter((e) => e.id !== parent.id).map((e) => ({ ...e, frameId: frame.id }))
  const boundElements = [...(parent.boundElements ?? []), { type: 'arrow' as const, id: edge.id }]
  const result = elements.flatMap((e) => {
    if (e.id === parent.id) return [newElementWith(parent, { boundElements })]
    if (e.id !== frame.id) return [e]
    const left = Math.min(frame.x, x - rowGap)
    const top = Math.min(frame.y, y - rowGap)
    return [
      ...added,
      newElementWith(frame, {
        x: left,
        y: top,
        width: Math.max(frame.x + frame.width, x + width + rowGap) - left,
        height: Math.max(frame.y + frame.height, y + height + rowGap) - top,
      }),
    ]
  })
  return { elements: result, selectedId: child.id }
}
