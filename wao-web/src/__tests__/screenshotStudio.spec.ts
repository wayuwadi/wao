import { describe, it, expect } from 'vitest'
import { defaults, fitRatio } from '@/utils/screenshot/studio'
import { formatPixelColor, hitsAnnotation, translateItem, scaleAnnotation } from '@/utils/screenshot/geometry'

describe('工作室选区', () => {
  const bounds = { x: 0, y: 0, width: 640, height: 480 }
  it('按宽度固定比例，超出视口时完整保留在屏幕内', () => {
    const r = fitRatio({ x: 120, y: 60, width: 660, height: 480 }, 16 / 9, bounds)
    expect(r).toEqual({ x: 0, y: 60, width: 640, height: 360 })
    expect(fitRatio(bounds, 1, bounds, 'nw')).toEqual({ x: 160, y: 0, width: 480, height: 480 })
    expect(fitRatio(bounds, 0, bounds)).toEqual(bounds)
  })
  it('HSV 计算处理黑色和饱和色', () => {
    expect(formatPixelColor(0, 0, 0, 'hsv')).toBe('hsv(0, 0%, 0%)')
    expect(formatPixelColor(0, 255, 0, 'hsv')).toBe('hsv(120, 100%, 100%)')
  })
  it('默认按键不重复，不占用全局贴图键', () => {
    const keys = Object.values(defaults())
    expect(new Set(keys).size).toBe(keys.length)
    expect(keys).not.toContain('f3')
  })
})

it('反向变换后按笔画命中，克隆、移动、跨倍率恢复不会修改原标注', () => {
  const item = { tool: 'polyline' as const, angle: 90, zoom: 2, strokeWidth: 2, color: '#333',
    id: 'one', points: [{ x: 10, y: 10 }, { x: 70, y: 10 }] }
  expect(hitsAnnotation(item, { x: 40, y: 62 })).toBe(true)
  expect(hitsAnnotation(item, { x: 63, y: 10 })).toBe(false)
  const copy = scaleAnnotation(translateItem(item, 12, 6), 2, 2)
  expect(hitsAnnotation(copy, { x: 104, y: 136 })).toBe(true)
  expect(item.points[0]).toEqual({ x: 10, y: 10 })
})

it('实色遮挡盖住其后绘制的放大镜，编辑顺序保持不变', async () => {
  const { paintOrder } = await import('@/utils/screenshot/renderer')
  const shape = { id: 'a', color: '#222', strokeWidth: 2, start: {x: 0, y: 0}, end: {x: 30, y: 20},
    rect: {x: 0, y: 0, width: 30, height: 20} }
  const items = [{ ...shape, tool: 'cover' as const }, { ...shape, tool: 'zoom' as const }]
  expect(paintOrder(items).map(i => i.tool)).toEqual(['zoom', 'cover'])
  expect(items[0]?.tool).toBe('cover')
})
