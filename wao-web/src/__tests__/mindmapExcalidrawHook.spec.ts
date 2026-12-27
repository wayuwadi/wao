import { describe, expect, it, vi } from 'vitest'
// @ts-expect-error plain ESM script tested directly
import { mindMapEdgeShapes } from '../../scripts/excalidraw-mindmap.mjs'

describe('excalidraw-mindmap cubic Bézier + tapered renderer hook', () => {
  it('为带 bezier 与 taper 元数据的导图连线生成渐细闭合路径，保持 Canvas 与 SVG 一致', () => {
    const path = vi.fn((d: string, opts: object) => ({ d, opts }))
    const generateRoughOptions = vi.fn(() => ({ strokeWidth: 3, roughness: 0, stroke: '#4358d6' }))
    const el = {
      type: 'line',
      strokeColor: '#4358d6',
      strokeWidth: 3,
      customData: {
        waoMindMap: {
          mapId: 'm1',
          nodeId: 'n1',
          role: 'edge',
          bezier: [30, 0, 34, 40, 64, 40],
          taper: [3.4, 2.0],
        },
      },
    }
    const shapes = mindMapEdgeShapes(el, { path }, generateRoughOptions)
    expect(shapes).toHaveLength(1)
    expect(path).toHaveBeenCalledOnce()
    const [d, opts] = path.mock.calls[0]!
    expect(d.startsWith('M ')).toBe(true)
    expect(d.endsWith(' Z')).toBe(true)
    expect(opts).toMatchObject({ fill: '#4358d6', fillStyle: 'solid', roughness: 0 })
  })

  it('无渐细差值时输出标准三次贝塞尔路径，非导图元素返回 null', () => {
    const path = vi.fn((d: string, opts: object) => ({ d, opts }))
    const generateRoughOptions = vi.fn(() => ({ strokeWidth: 1.5, roughness: 0, stroke: '#2c8a5b' }))
    const el = {
      type: 'line',
      strokeColor: '#2c8a5b',
      strokeWidth: 1.5,
      customData: {
        waoMindMap: {
          mapId: 'm1',
          nodeId: 'n2',
          role: 'edge',
          bezier: [24, 0, 28, -20, 52, -20],
          taper: [1.5, 1.5],
        },
      },
    }
    const shapes = mindMapEdgeShapes(el, { path }, generateRoughOptions)
    expect(shapes).toHaveLength(1)
    expect(path.mock.calls[0]![0]).toBe('M 0 0 C 24.00 0.00 28.00 -20.00 52.00 -20.00')
    expect(mindMapEdgeShapes({ type: 'line', customData: {} }, { path }, generateRoughOptions)).toBeNull()
  })
})
