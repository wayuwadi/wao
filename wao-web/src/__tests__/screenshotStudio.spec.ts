import { describe, it, expect } from 'vitest'
import { inkWheelDelta, adjustInk, differenceMap, defaults, fitRatio } from '@/utils/screenshot/studio'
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

it('兼容 Mac 将 Shift 滚轮转成横向事件，普通横向触控板移动不改标注', () => {
  const event = { deltaMode: 0, deltaX: -12, deltaY: 0, shiftKey: false }
  expect(inkWheelDelta(event)).toBe(0)
  expect(inkWheelDelta({ ...event, shiftKey: true })).toBe(-12)
  expect(inkWheelDelta({ ...event, deltaMode: 1, deltaY: 1, shiftKey: true })).toBe(20)
})

it('滚轮对描边、字号、序号、整体缩放分别调节，达到边界不再增长', () => {
  const base = { id: 'one', color: '#abc', point: { x: 4, y: 5 }, strokeWidth: 4 }
  const original = { ...base, tool: 'rect' as const, start: base.point, end: base.point,
    rect: { x: 4, y: 5, width: 22, height: 18 } }
  expect(adjustInk(original, 1).strokeWidth).toBe(5)
  expect(adjustInk(original, -20).strokeWidth).toBe(1)
  expect(adjustInk(original, 100).strokeWidth).toBe(40)
  expect(adjustInk(original, 1, true)).toMatchObject({ zoom: 1.1, strokeWidth: 4 })
  expect(adjustInk({ ...base, tool: 'text', text: 'A', fontSize: 14 }, 1)).toMatchObject({ fontSize: 16 })
  expect(adjustInk({ ...base, tool: 'step', number: 1, radius: 11 }, -1)).toMatchObject({ radius: 10 })
  expect(original.strokeWidth).toBe(4)
})

it('像素对比支持透明度变化和阈值过滤', () => {
  const a = new Uint8ClampedArray([255, 255, 255, 255, 30, 20, 10, 255])
  const b = new Uint8ClampedArray([255, 255, 255, 0, 34, 20, 10, 255])
  expect(differenceMap(a, b, 5)).toBe(1)
  expect(a[1]).toBe(48)
  expect(b[1]).toBe(255)
  expect(() => differenceMap(a, new Uint8ClampedArray(), 0)).toThrow()
})
