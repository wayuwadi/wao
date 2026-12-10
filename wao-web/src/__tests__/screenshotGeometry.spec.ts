import { describe, expect, it } from 'vitest'
import {
  clampRect,
  formatPixelColor,
  hitTestHandle,
  moveRect,
  normalizeRect,
  pickSnapTarget,
  placeMagnifier,
  placeToolbar,
  resizeRectByHandle,
} from '@/utils/screenshot/geometry'

describe('screenshot geometry', () => {
  const viewport = { x: 0, y: 0, width: 1440, height: 900 }

  it('normalizes, clamps, moves, and resizes selection rects', () => {
    expect(normalizeRect({ x: 300, y: 400 }, { x: 100, y: 150 })).toEqual({
      x: 100,
      y: 150,
      width: 200,
      height: 250,
    })

    expect(clampRect({ x: -20, y: 820, width: 200, height: 150 }, viewport)).toEqual({
      x: 0,
      y: 750,
      width: 200,
      height: 150,
    })

    expect(moveRect({ x: 1300, y: 100, width: 100, height: 80 }, 100, -200, viewport)).toEqual({
      x: 1340,
      y: 0,
      width: 100,
      height: 80,
    })

    const origin = { x: 100, y: 100, width: 200, height: 150 }
    expect(hitTestHandle({ x: 102, y: 99 }, origin)).toBe('nw')
    expect(hitTestHandle({ x: 301, y: 249 }, origin)).toBe('se')
    expect(hitTestHandle({ x: 200, y: 175 }, origin)).toBeNull()

    expect(resizeRectByHandle(origin, 'se', 50, -30, viewport, 8)).toEqual({
      x: 100,
      y: 100,
      width: 250,
      height: 120,
    })
    expect(resizeRectByHandle(origin, 'nw', -40, 20, viewport, 8)).toEqual({
      x: 60,
      y: 120,
      width: 240,
      height: 130,
    })
  })

  it('picks element snap inside topmost window and toggles to window mode', () => {
    const windows = [
      { x: 100, y: 100, width: 500, height: 400, owner: 'Finder', title: 'Desktop' },
      { x: 50, y: 50, width: 1000, height: 700, owner: 'Browser', title: 'WAO' },
    ]
    const element = { x: 150, y: 160, width: 120, height: 36, role: 'AXButton' }

    const snapEl = pickSnapTarget({ x: 200, y: 180 }, viewport, windows, element, false)
    expect(snapEl.kind).toBe('element')
    expect(snapEl.width).toBe(120)

    const snapWin = pickSnapTarget({ x: 200, y: 180 }, viewport, windows, element, true)
    expect(snapWin.kind).toBe('window')
    expect(snapWin.label).toBe('Finder')

    const snapOuter = pickSnapTarget({ x: 800, y: 200 }, viewport, windows, null, false)
    expect(snapOuter.kind).toBe('window')
    expect(snapOuter.label).toBe('Browser')

    const snapScreen = pickSnapTarget({ x: 1300, y: 850 }, viewport, windows, null, false)
    expect(snapScreen.kind).toBe('screen')
    expect(snapScreen.width).toBe(1440)
  })

  it('places toolbar and magnifier without overflowing viewport edges', () => {
    const bar = { width: 500, height: 80 }
    expect(placeToolbar({ x: 200, y: 200, width: 400, height: 200 }, viewport, bar)).toEqual({
      x: 100,
      y: 410,
    })
    // Near bottom edge -> flips above selection
    expect(placeToolbar({ x: 200, y: 760, width: 400, height: 120 }, viewport, bar)).toEqual({
      x: 100,
      y: 670,
    })
    // Fullscreen -> stays inside bottom-right
    const full = placeToolbar(viewport, viewport, bar)
    expect(full.x + bar.width).toBeLessThanOrEqual(viewport.width)
    expect(full.y + bar.height).toBeLessThanOrEqual(viewport.height)

    const loupe = { width: 121, height: 167 }
    const corner = placeMagnifier({ x: 1410, y: 880 }, viewport, loupe)
    expect(corner.x + loupe.width).toBeLessThanOrEqual(viewport.width)
    expect(corner.y + loupe.height).toBeLessThanOrEqual(viewport.height)
  })

  it('formats pixel color in hex, rgb, and hsl', () => {
    expect(formatPixelColor(67, 88, 214, 'hex')).toBe('#4358D6')
    expect(formatPixelColor(67, 88, 214, 'rgb')).toBe('rgb(67, 88, 214)')
    expect(formatPixelColor(255, 0, 0, 'hsl')).toBe('hsl(0, 100%, 50%)')
  })
})
