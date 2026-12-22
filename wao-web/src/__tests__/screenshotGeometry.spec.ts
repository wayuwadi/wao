import { describe, expect, it } from 'vitest'
import {
  axRoleLabel,
  buildSelectionHierarchy,
  clampRect,
  hitsAnnotation,
  HoverStabilizer,
  isCoarseSemanticNode,
  pickCoarseViewTarget,
  translateItem,
  formatPixelColor,
  hitTestHandle,
  moveRect,
  normalizeRect,
  pickSnapTarget,
  placeMagnifier,
  placeSizeBadge,
  placeToast,
  placeToolbar,
  resizeRectByHandle,
  resizeCursor,
} from '@/utils/screenshot/geometry'

describe('screenshot geometry', () => {
  const viewport = { x: 0, y: 0, width: 1440, height: 900 }

  it('整条边和四角都有方向提示，小选区保留中心移动区域', () => {
    const rect = { x: 20, y: 20, width: 200, height: 120 }
    for (const [x, y, direction, cursor] of [
      [20, 20, 'nw', 'nwse-resize'], [220, 20, 'ne', 'nesw-resize'],
      [220, 140, 'se', 'nwse-resize'], [20, 140, 'sw', 'nesw-resize'],
      [18, 50, 'w', 'ew-resize'], [217, 50, 'e', 'ew-resize'],
      [70, 23, 'n', 'ns-resize'], [70, 145, 's', 'ns-resize'],
    ] as const) {
      expect(hitTestHandle({ x, y }, rect)).toBe(direction)
      expect(resizeCursor[direction]).toBe(cursor)
    }
    expect(hitTestHandle({ x: 70, y: 146 }, rect)).toBeNull()
    expect(hitTestHandle({ x: 24, y: 24 }, { ...rect, width: 8, height: 8 })).toBeNull()
  })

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

it('移动标注时只改变命中的对象，保留撤销所需的原始坐标', () => {
  const item = { id: 'line', tool: 'arrow' as const, color: 'blue', strokeWidth: 3,
    start: { x: 1, y: 2 }, end: { x: 101, y: 102 }, rect: { x: 1, y: 2, width: 100, height: 100 } }
  expect(hitsAnnotation(item, { x: 51, y: 52 })).toBe(true)
  expect(hitsAnnotation(item, { x: 4, y: 96 })).toBe(false)
  expect(translateItem(item, 5, -1)).toMatchObject({
    start: { x: 6, y: 1 }, end: { x: 106, y: 101 }, rect: { x: 6, y: 1 },
  })
  expect(item.start).toEqual({ x: 1, y: 2 })
})

describe('semantic selection hierarchy and hover stabilizer', () => {
  const viewport = { x: 0, y: 0, width: 1280, height: 800 }
  const windows = [
    { x: 100, y: 60, width: 900, height: 680, owner: 'WAO', title: '工作区' },
    { x: 40, y: 40, width: 1180, height: 720, owner: 'Browser', title: 'Web' },
  ]

  it('maps AX roles and subroles to concise Chinese labels', () => {
    expect(axRoleLabel('AXGroup', 'AXDocumentArticle')).toBe('正文块')
    expect(axRoleLabel('AXGroup', 'AXLandmarkNavigation')).toBe('导航区')
    expect(axRoleLabel('AXScrollArea')).toBe('滚动区')
    expect(axRoleLabel('AXToolbar')).toBe('工具栏')
    expect(axRoleLabel('AXImage')).toBe('图片')
    expect(axRoleLabel('AXUnknownRole')).toBe('区块')
  })

  it('filters tiny decorative leaves and avoids inflating >75% of window area', () => {
    const win = windows[0]!
    expect(isCoarseSemanticNode({ x: 140, y: 120, width: 120, height: 20, role: 'AXStaticText' }, win)).toBe(false)
    expect(isCoarseSemanticNode({ x: 140, y: 120, width: 20, height: 20, role: 'AXImage' }, win)).toBe(false)
    expect(isCoarseSemanticNode({ x: 140, y: 120, width: 80, height: 80, role: 'AXImage' }, win)).toBe(true)
    expect(isCoarseSemanticNode({ x: 140, y: 120, width: 320, height: 120, role: 'AXGroup' }, win)).toBe(true)

    const hit = {
      x: 180, y: 150, width: 80, height: 18, role: 'AXStaticText',
      parents: [
        { x: 160, y: 130, width: 240, height: 96, role: 'AXGroup', subrole: 'AXDocumentArticle' },
        { x: 140, y: 100, width: 840, height: 620, role: 'AXScrollArea' },
      ],
    }
    const picked = pickCoarseViewTarget({ x: 200, y: 158 }, viewport, windows, hit, false, 'hover')
    expect(picked.target.kind).toBe('element')
    expect(picked.target.label).toBe('正文块')
    expect(picked.target.width).toBe(240)
    expect(picked.fineLeaf?.role).toBe('AXStaticText')

    // When first semantic node exceeds 75% of window, fall back to a reasonable intermediate node.
    const jumpHit = {
      x: 180, y: 150, width: 22, height: 22, role: 'AXStaticText',
      parents: [
        { x: 160, y: 148, width: 160, height: 22, role: 'AXGroup' }, // minSide 22 < 24 but >= 16, covers cursor y=160
        { x: 104, y: 64, width: 890, height: 670, role: 'AXScrollArea' }, // >75% win area
      ],
    }
    const guarded = pickCoarseViewTarget({ x: 190, y: 160 }, viewport, windows, jumpHit, false, 'hover')
    expect(guarded.target.width).toBe(160)
  })

  it('builds monotonic hierarchy collapsing nearly identical wrappers and skipping single window on cross-window selection', () => {
    const rawHit = {
      x: 180, y: 150, width: 80, height: 18, role: 'AXStaticText',
      parents: [
        { x: 160, y: 130, width: 240, height: 96, role: 'AXGroup' },
        { x: 158, y: 129, width: 244, height: 98, role: 'AXGroup' }, // IoU >= 0.92 wrapper -> collapsed
        { x: 150, y: 100, width: 320, height: 420, role: 'AXScrollArea' },
        { x: 100, y: 60, width: 900, height: 680, role: 'AXWindow' },
      ],
    }
    const built = buildSelectionHierarchy(
      { x: 160, y: 130, width: 240, height: 96 },
      rawHit,
      windows,
      viewport,
      { baseKind: 'element', baseLabel: '区块', baseRole: 'AXGroup', fineLeaf: rawHit },
    )
    expect(built.chain.map(n => n.label)).toEqual(['区块', '滚动区', 'WAO', '全屏'])
    expect(built.fineDrillNode?.role).toBe('AXStaticText')

    // Monotonic non-decreasing containment.
    for (let i = 1; i < built.chain.length; i++) {
      const prev = built.chain[i - 1]!
      const next = built.chain[i]!
      expect(next.x).toBeLessThanOrEqual(prev.x)
      expect(next.y).toBeLessThanOrEqual(prev.y)
      expect(next.x + next.width).toBeGreaterThanOrEqual(prev.x + prev.width)
      expect(next.y + next.height).toBeGreaterThanOrEqual(prev.y + prev.height)
    }

    // Cross-window free drag skips single window and jumps straight to screen.
    const cross = buildSelectionHierarchy(
      { x: 80, y: 80, width: 1080, height: 500 },
      null,
      [{ x: 40, y: 60, width: 500, height: 600, owner: 'Left' }, { x: 600, y: 60, width: 580, height: 600, owner: 'Right' }],
      viewport,
    )
    expect(cross.chain.map(n => n.label)).toEqual(['选区', '全屏'])

    // Scroll viewport clipping base slightly on bottom edge still enters hierarchy via union.
    const clipped = buildSelectionHierarchy(
      { x: 160, y: 130, width: 240, height: 200 },
      { x: 160, y: 130, width: 240, height: 200, role: 'AXGroup', parents: [{ x: 140, y: 110, width: 420, height: 205, role: 'AXScrollArea' }] },
      windows,
      viewport,
    )
    const scrollLayer = clipped.chain.find(n => n.label === '滚动区')!
    expect(scrollLayer.y + scrollLayer.height).toBe(330)
  })

  it('stabilizes hover via velocity gate, 120ms dwell, 160ms grace period, IoU debounce and wheel lock', () => {
    const stab = new HoverStabilizer()
    const cardA = { x: 160, y: 120, width: 240, height: 100, kind: 'element' as const, label: '区块' }
    const cardB = { x: 160, y: 240, width: 240, height: 100, kind: 'element' as const, label: '区块' }
    const winTarget = { x: 100, y: 60, width: 900, height: 680, kind: 'window' as const, label: 'WAO' }

    // High-speed sweep suspends IPC queries.
    stab.recordPointer({ x: 100, y: 100 }, 0)
    stab.recordPointer({ x: 200, y: 100 }, 40) // 2.5 pt/ms > 0.65
    expect(stab.recommendedQueryDelay({ x: 200, y: 100 }, { x: 0, y: 0 }, 40)).toBeNull()

    // Cold commit after 60ms.
    stab.reset()
    expect(stab.evaluateHover({ cursor: { x: 200, y: 160 }, nowMs: 100, candidate: cardA, windows, hitInFlight: false, autoSnapEnabled: true }).target).toBeNull()
    expect(stab.evaluateHover({ cursor: { x: 200, y: 160 }, nowMs: 165, candidate: cardA, windows, hitInFlight: false, autoSnapEnabled: true }).target).toEqual(cardA)

    // Nearly identical rect (IoU >= 0.88) does not flip.
    const almostA = { ...cardA, x: 161, y: 121, width: 238, height: 98 }
    expect(stab.evaluateHover({ cursor: { x: 200, y: 160 }, nowMs: 200, candidate: almostA, windows, hitInFlight: false, autoSnapEnabled: true }).changed).toBe(false)

    // Leaving cardA briefly keeps it during 160ms grace period instead of flashing full window.
    const graceOut = stab.evaluateHover({ cursor: { x: 200, y: 230 }, nowMs: 220, candidate: winTarget, windows, hitInFlight: true, autoSnapEnabled: true })
    expect(graceOut.target).toEqual(cardA)
    expect(graceOut.changed).toBe(false)
    const afterGrace = stab.evaluateHover({ cursor: { x: 200, y: 230 }, nowMs: 390, candidate: winTarget, windows, hitInFlight: false, autoSnapEnabled: true })
    expect(afterGrace.target).toEqual(winTarget)

    // Same-window element switch requires 120ms dwell.
    stab.reset()
    stab.evaluateHover({ cursor: { x: 200, y: 160 }, nowMs: 0, candidate: cardA, windows, hitInFlight: false, autoSnapEnabled: true })
    stab.evaluateHover({ cursor: { x: 200, y: 160 }, nowMs: 70, candidate: cardA, windows, hitInFlight: false, autoSnapEnabled: true })
    expect(stab.evaluateHover({ cursor: { x: 200, y: 260 }, nowMs: 100, candidate: cardB, windows, hitInFlight: false, autoSnapEnabled: true }).target).toEqual(cardA)
    expect(stab.evaluateHover({ cursor: { x: 200, y: 260 }, nowMs: 210, candidate: cardB, windows, hitInFlight: false, autoSnapEnabled: true }).target).toEqual(cardA)
    expect(stab.evaluateHover({ cursor: { x: 200, y: 260 }, nowMs: 225, candidate: cardB, windows, hitInFlight: false, autoSnapEnabled: true }).target).toEqual(cardB)

    // Cross-window switch commits fast (60ms).
    const otherWin = { x: 1050, y: 100, width: 200, height: 300, owner: 'Other' }
    const otherTarget = { ...otherWin, kind: 'window' as const, label: 'Other' }
    const crossStart = stab.evaluateHover({ cursor: { x: 1100, y: 200 }, nowMs: 300, candidate: otherTarget, windows: [...windows, otherWin], hitInFlight: false, autoSnapEnabled: true })
    expect(crossStart.target).toEqual(otherTarget) // escaped > 28pt immediately clears grace and updates

    // Wheel level stays locked when cursor stays inside or < 12pt from anchor.
    expect(stab.shouldResetWheelLevel({ x: 200, y: 160 }, 2, cardA)).toBe(false)
    expect(stab.shouldResetWheelLevel({ x: 408, y: 160 }, 2, cardA)).toBe(false)
    expect(stab.shouldResetWheelLevel({ x: 420, y: 160 }, 2, cardA)).toBe(true)

    // Disabled auto-snap returns null.
    expect(stab.evaluateHover({ cursor: { x: 200, y: 160 }, nowMs: 500, candidate: cardA, windows, hitInFlight: false, autoSnapEnabled: false }).target).toBeNull()
  })

  it('keeps size badge below macOS menu bar when top-aligned and clamps right-edge narrow selection left', () => {
    const full = placeSizeBadge({ x: 0, y: 0, width: 1280, height: 800 }, { width: 1280, height: 800 }, 340)
    expect(full.inside).toBe(true)
    expect(full.top).toBeGreaterThanOrEqual(34)

    const topWin = placeSizeBadge({ x: 820, y: 18, width: 410, height: 200 }, { width: 1280, height: 800 }, 300)
    expect(topWin.inside).toBe(true)
    expect(topWin.top).toBeGreaterThanOrEqual(34)
    expect(topWin.left + 300).toBeLessThanOrEqual(1270)

    // Right-edge narrow selection (164px wide, 16px from right) with long 360px dual-keycap badge clamps left.
    const narrow = placeSizeBadge({ x: 1100, y: 220, width: 164, height: 140 }, { width: 1280, height: 800 }, 360)
    expect(narrow.inside).toBe(false)
    expect(narrow.left).toBe(910)
    expect(1280 - (narrow.left + 360)).toBeGreaterThanOrEqual(10)
  })

  it('nudges top toast to keep >=12px horizontal clearance from wide expanded badge in narrow viewport', () => {
    const badge = { x: 70, y: 20, width: 460, height: 28 }
    const pos = placeToast({ width: 1200, height: 800 }, { width: 220, height: 32 }, badge)
    expect(pos.left - (badge.x + badge.width)).toBeGreaterThanOrEqual(12)
    expect(pos.left + 220).toBeLessThanOrEqual(1188)

    // Non-overlapping vertical position remains centered.
    const centered = placeToast({ width: 1200, height: 800 }, { width: 220, height: 32 }, { x: 70, y: 120, width: 460, height: 28 })
    expect(centered.left).toBe(490)
  })
})
