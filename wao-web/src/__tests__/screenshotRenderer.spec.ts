import { describe, expect, it, vi } from 'vitest'
import {
  drawMagnifierCanvas,
  MAGNIFIER_HEIGHT,
  MAGNIFIER_WIDTH,
  smoothPixels,
  sourcePixelRect,
} from '@/utils/screenshot/renderer'

function stripes(width: number, height: number, vertical: boolean) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    const gray = (vertical ? i % width : Math.floor(i / width)) % 2 ? 255 : 0
    data.set([gray, gray, gray, 255], i * 4)
  }
  return { data, width, height } as ImageData
}

describe('截图预览与 PNG 共用的像素处理', () => {
  it.each([true, false])('即使 WebKit 不支持滤镜也平滑相邻黑白条纹，保留不透明度，垂直方向 %s', vertical => {
    const image = stripes(9, 9, vertical)
    smoothPixels(image)
    const center = 4 * (4 * 9 + 4)
    expect([...image.data.slice(center, center + 4)]).toEqual([128, 128, 128, 255])
    expect(image.data.filter((_, i) => i % 4 === 3).every(v => v === 255)).toBe(true)
  })

  it('单列区域的边缘不会从另一行串色', () => {
    const image = stripes(1, 6, true)
    const original = image.data.slice()
    smoothPixels(image)
    expect(image.data).toEqual(original)
  })

  it('Retina 的半个逻辑点对应一个源像素，缩放历史图时不会越界', () => {
    const pixels = { width: 800, height: 400 }
    expect(sourcePixelRect({ x: 20.5, y: 20.5, width: 280, height: 140 }, 2, 2, pixels))
      .toEqual({ x: 41, y: 41, width: 560, height: 280 })
    expect(sourcePixelRect({ x: 639.8, y: 319.9, width: 0.2, height: 0.1 }, 1.25, 1.25, pixels))
      .toEqual({ x: 799, y: 399, width: 1, height: 1 })
  })

  it('放大镜底栏三行布局在 4 位源像素坐标下保留右缘留白且不裁切', () => {
    const fillText = vi.fn()
    const ctx = {
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      drawImage: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      fillText,
      imageSmoothingEnabled: true,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textBaseline: 'alphabetic',
    } as unknown as CanvasRenderingContext2D
    const offscreen = {
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([255, 255, 255, 255]) })),
    } as unknown as CanvasRenderingContext2D
    expect(MAGNIFIER_WIDTH).toBeGreaterThanOrEqual(152)
    expect(MAGNIFIER_WIDTH).toBeLessThanOrEqual(168)
    expect(MAGNIFIER_HEIGHT).toBe(180)
    const color = drawMagnifierCanvas(
      ctx,
      {} as CanvasImageSource,
      { width: 2560, height: 1600 },
      offscreen,
      { x: 1240, y: 760 },
      { width: 1280, height: 800 },
      'hex',
      {
        mask: 'rgba(0,0,0,0.4)',
        selectionRing: '#3370ff',
        handleBg: '#fff',
        handleBorder: '#3370ff',
        badgeBg: 'rgba(255,255,255,0.94)',
        badgeText: '#1a1c23',
        badgeMuted: '#5a5e6b',
        hudBorder: 'rgba(26,28,35,0.12)',
      },
      { cells: 11, grid: false },
    )
    expect(color).toBe('#FFFFFF')
    expect(fillText).toHaveBeenCalledTimes(3)
    const calls = fillText.mock.calls as Array<[string, number, number, number]>
    expect(calls[0]![0]).toBe('#FFFFFF')
    expect(calls[1]![0]).toBe('2480, 1520')
    expect(calls[2]![0]).toBe('C 复制 · ⇧ 格式')
    for (const [, x, , maxWidth] of calls) {
      expect(x + maxWidth).toBeLessThanOrEqual(MAGNIFIER_WIDTH - 8)
    }
  })
})
