import { expect, it, vi } from 'vitest'
import type { OrderedExcalidrawElement as Element } from '@excalidraw/excalidraw/element/types'
import { appendMindMapTopic, mindMapTarget } from '@/utils/drawingMindMap'

// Inspect the geometry and bindings passed to the browser renderer.
vi.mock('@excalidraw/excalidraw', () => ({
  convertToExcalidrawElements: (skeletons: object[]) => skeletons,
  newElementWith: (element: object, update: object) => ({ ...element, ...update }),
}))

it('增加子主题避让已有分支并扩展外框，保留父节点原有绑定及其他画布内容', () => {
  const frame = { type: 'frame', id: 'map', x: 0, y: 0, width: 400, height: 100, customData: { waoMindMap: 'frame' } }
  const root = { type: 'rectangle', id: 'root', frameId: 'map', x: 20, y: 20, width: 144, height: 52,
    customData: { waoMindMap: 'root' }, boundElements: [{ type: 'text', id: 'label' }] }
  const existing = { ...root, id: 'existing', x: 236, customData: { waoMindMap: 'topic' } }
  const other = { ...existing, id: 'other', frameId: 'other-map', y: 105 }
  const items = [root, existing, other, frame] as unknown as Element[]
  const target = mindMapTarget(items, items[3]!)!
  expect(target.parent.id).toBe(root.id)
  const next = appendMindMapTopic(items, target, 6)
  const child = next.elements.find(e => e.id === next.selectedId)!
  expect(child).toMatchObject({ frameId: frame.id, x: existing.x, y: existing.y + existing.height + 32,
    label: { text: '子主题', fontFamily: 6 } })
  const edge = next.elements.find(e => e.type === 'arrow')!
  expect(edge).toMatchObject({ start: { id: root.id }, end: { id: child.id }, frameId: frame.id })
  expect(next.elements.find(e => e.id === root.id)?.boundElements).toEqual([...root.boundElements, { type: 'arrow', id: edge.id }])
  expect(next.elements.find(e => e.id === frame.id)!.height).toBeGreaterThan(child.y + child.height)
  expect(next.elements.find(e => e.id === other.id)).toBe(items[2])
  expect(mindMapTarget(next.elements, child)?.parent.id).toBe(child.id)
  expect(mindMapTarget(next.elements, { ...child, locked: true })).toBeUndefined()
  expect(mindMapTarget(next.elements, items[2]!)).toBeUndefined()
})
