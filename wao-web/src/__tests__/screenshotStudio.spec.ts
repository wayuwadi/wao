import { describe, it, expect } from 'vitest'
import { defaults, fitRatio } from '@/utils/screenshot/studio'
import { formatPixelColor } from '@/utils/screenshot/geometry'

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
