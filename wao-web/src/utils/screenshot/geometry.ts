import type { AnnotationItem, ColorFormatMode, Point, Rect, SnapElementRect, SnapTarget, SnapWindowRect } from './types'

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

export const resizeCursor: Record<ResizeHandle, string> = {
  n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize',
  ne: 'nesw-resize', sw: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize',
}

export function normalizeRect(a: Point, b: Point): Rect {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  const width = Math.abs(b.x - a.x)
  const height = Math.abs(b.y - a.y)
  return { x, y, width, height }
}

export function clampRect(rect: Rect, bounds: Rect, minSize = 1): Rect {
  const maxW = Math.max(minSize, bounds.width)
  const maxH = Math.max(minSize, bounds.height)
  const width = Math.min(Math.max(minSize, rect.width), maxW)
  const height = Math.min(Math.max(minSize, rect.height), maxH)
  const x = Math.min(Math.max(bounds.x, rect.x), bounds.x + bounds.width - width)
  const y = Math.min(Math.max(bounds.y, rect.y), bounds.y + bounds.height - height)
  return { x, y, width, height }
}

export function moveRect(rect: Rect, dx: number, dy: number, bounds: Rect): Rect {
  const width = Math.min(Math.max(1, rect.width), Math.max(1, bounds.width))
  const height = Math.min(Math.max(1, rect.height), Math.max(1, bounds.height))
  const x = Math.min(Math.max(bounds.x, rect.x + dx), bounds.x + bounds.width - width)
  const y = Math.min(Math.max(bounds.y, rect.y + dy), bounds.y + bounds.height - height)
  return { x, y, width, height }
}

export function pointInRect(pt: Point, rect: Rect): boolean {
  return (
    pt.x >= rect.x &&
    pt.x <= rect.x + rect.width &&
    pt.y >= rect.y &&
    pt.y <= rect.y + rect.height
  )
}

export function handlePoints(rect: Rect): Record<ResizeHandle, Point> {
  const cx = rect.x + rect.width / 2
  const cy = rect.y + rect.height / 2
  const right = rect.x + rect.width
  const bottom = rect.y + rect.height
  return {
    nw: { x: rect.x, y: rect.y },
    n: { x: cx, y: rect.y },
    ne: { x: right, y: rect.y },
    e: { x: right, y: cy },
    se: { x: right, y: bottom },
    s: { x: cx, y: bottom },
    sw: { x: rect.x, y: bottom },
    w: { x: rect.x, y: cy },
  }
}

export function hitTestHandle(pt: Point, rect: Rect, radius = 8): ResizeHandle | null {
  // Keep the centre movable even when the eight handles nearly overlap.
  const x = pt.x - rect.x, y = pt.y - rect.y
  const dx = Math.min(x, rect.width - x), dy = Math.min(y, rect.height - y)
  const nearX = Math.abs(dx) <= radius && dx <= rect.width / 3
  const nearY = Math.abs(dy) <= radius && dy <= rect.height / 3
  const left = x < rect.width / 2, top = y < rect.height / 2
  if (nearX && nearY) return top ? (left ? 'nw' : 'ne') : (left ? 'sw' : 'se')
  // Full edges have a narrower hit area than the visible grips.
  if (nearX && dy >= 0 && (Math.abs(dx) <= 5 || Math.abs(y - rect.height / 2) <= radius)) return left ? 'w' : 'e'
  if (nearY && dx >= 0 && (Math.abs(dy) <= 5 || Math.abs(x - rect.width / 2) <= radius)) return top ? 'n' : 's'
  return null
}

export function resizeRectByHandle(
  origin: Rect,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  bounds: Rect,
  minSize = 4,
): Rect {
  let left = origin.x
  let top = origin.y
  let right = origin.x + origin.width
  let bottom = origin.y + origin.height

  if (handle.includes('w')) left = Math.min(right - minSize, left + dx)
  if (handle.includes('e')) right = Math.max(left + minSize, right + dx)
  if (handle.includes('n')) top = Math.min(bottom - minSize, top + dy)
  if (handle.includes('s')) bottom = Math.max(top + minSize, bottom + dy)

  left = Math.max(bounds.x, left)
  top = Math.max(bounds.y, top)
  right = Math.min(bounds.x + bounds.width, right)
  bottom = Math.min(bounds.y + bounds.height, bottom)

  return {
    x: left,
    y: top,
    width: Math.max(minSize, right - left),
    height: Math.max(minSize, bottom - top),
  }
}

export function pickSnapTarget(
  cursor: Point,
  viewport: Rect,
  windows: SnapWindowRect[],
  elementHit: SnapElementRect | null,
  preferWindow: boolean,
): SnapTarget {
  const topWin = windows.find((w) => pointInRect(cursor, w)) ?? null
  if (!preferWindow && elementHit && pointInRect(cursor, elementHit) && elementHit.width >= 4 && elementHit.height >= 4) {
    const clipped = clampRect(elementHit, viewport, 4)
    const insideTopWin =
      !topWin ||
      (clipped.x >= topWin.x - 2 &&
        clipped.y >= topWin.y - 2 &&
        clipped.x + clipped.width <= topWin.x + topWin.width + 2 &&
        clipped.y + clipped.height <= topWin.y + topWin.height + 2)
    if (insideTopWin) {
      return {
        ...clipped,
        kind: 'element',
        label: elementHit.role ? `控件 · ${elementHit.role}` : 'UI 控件',
      }
    }
  }
  if (topWin) {
    return {
      ...clampRect(topWin, viewport, 4),
      kind: 'window',
      label: topWin.owner || topWin.title || '应用窗口',
    }
  }
  return {
    ...viewport,
    kind: 'screen',
    label: '全屏',
  }
}

export function placeToolbar(
  selection: Rect,
  viewport: { width: number; height: number },
  bar: { width: number; height: number },
  gap = 10,
  margin = 10,
): Point {
  const maxX = Math.max(margin, viewport.width - bar.width - margin)
  const x = Math.min(Math.max(margin, selection.x + selection.width - bar.width), maxX)
  const below = selection.y + selection.height + gap
  if (below + bar.height + margin <= viewport.height) {
    return { x, y: below }
  }
  const above = selection.y - bar.height - gap
  if (above >= margin) {
    return { x, y: above }
  }
  return {
    x: Math.max(margin, Math.min(selection.x + selection.width - bar.width - margin, maxX)),
    y: Math.max(margin, Math.min(selection.y + selection.height - bar.height - margin, viewport.height - bar.height - margin)),
  }
}

export function placeMagnifier(
  cursor: Point,
  viewport: { width: number; height: number },
  loupe: { width: number; height: number },
  offset = 18,
  margin = 10,
): Point {
  const rightX = cursor.x + offset
  const leftX = cursor.x - loupe.width - offset
  const x = rightX + loupe.width + margin <= viewport.width ? rightX : Math.max(margin, leftX)
  const bottomY = cursor.y + offset
  const topY = cursor.y - loupe.height - offset
  const y = bottomY + loupe.height + margin <= viewport.height ? bottomY : Math.max(margin, topY)
  return { x, y }
}

export function placeSizeBadge(
  rect: Rect,
  viewport: { width: number; height: number },
  badgeWidth: number,
  options: { margin?: number; menuBarSafeTop?: number } = {},
): { left: number; top: number; inside: boolean } {
  const margin = options.margin ?? 10
  const menuBarSafeTop = options.menuBarSafeTop ?? 34
  const above = rect.y >= 52
  const inside = !above
  const top = above ? rect.y - 10 : (rect.y < 24 ? Math.max(rect.y + 10, menuBarSafeTop) : rect.y + 10)
  const maxW = Math.max(120, viewport.width - margin * 2)
  const clampedW = Math.min(Math.max(1, badgeWidth), maxW)
  const preferredLeft = rect.x + (inside ? 10 : 0)
  const left = Math.min(Math.max(margin, preferredLeft), Math.max(margin, viewport.width - clampedW - margin))
  return { left, top, inside }
}

export function placeToast(
  viewport: { width: number; height: number },
  toastSize: { width: number; height: number },
  badgeRect: Rect | null,
  options: { defaultTop?: number; margin?: number; minGap?: number } = {},
): { left: number; top: number } {
  const defaultTop = options.defaultTop ?? 20
  const margin = options.margin ?? 12
  const minGap = options.minGap ?? 12
  const maxLeft = Math.max(margin, viewport.width - toastSize.width - margin)
  const centerLeft = Math.max(margin, Math.min(Math.round((viewport.width - toastSize.width) / 2), maxLeft))
  const top = defaultTop
  if (!badgeRect) return { left: centerLeft, top }
  const overlapsY = top < badgeRect.y + badgeRect.height + 6 && top + toastSize.height + 6 > badgeRect.y
  const overlapsX = centerLeft < badgeRect.x + badgeRect.width + minGap && centerLeft + toastSize.width + minGap > badgeRect.x
  if (!overlapsY || !overlapsX) return { left: centerLeft, top }
  const rightLeft = Math.ceil(badgeRect.x + badgeRect.width + minGap)
  if (rightLeft + toastSize.width <= viewport.width - margin) return { left: rightLeft, top }
  const leftAlt = Math.floor(badgeRect.x - minGap - toastSize.width)
  if (leftAlt >= margin) return { left: leftAlt, top }
  return { left: centerLeft, top: Math.ceil(badgeRect.y + badgeRect.height + 10) }
}

export function formatPixelColor(r: number, g: number, b: number, mode: ColorFormatMode): string {
  const cr = Math.max(0, Math.min(255, Math.round(r)))
  const cg = Math.max(0, Math.min(255, Math.round(g)))
  const cb = Math.max(0, Math.min(255, Math.round(b)))
  if (mode === 'hex') {
    const hex = (n: number) => n.toString(16).padStart(2, '0').toUpperCase()
    return `#${hex(cr)}${hex(cg)}${hex(cb)}`
  }
  if (mode === 'rgb') {
    return `rgb(${cr}, ${cg}, ${cb})`
  }
  const rn = cr / 255
  const gn = cg / 255
  const bn = cb / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  let h = 0
  let s = 0
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0)
        break
      case gn:
        h = (bn - rn) / d + 2
        break
      default:
        h = (rn - gn) / d + 4
        break
    }
    h /= 6
  }
  if (mode === 'hsv') return `hsv(${Math.round(h * 360)}, ${max ? Math.round((max - min) / max * 100) : 0}%, ${Math.round(max * 100)}%)`
  return `hsl(${Math.round(h * 360)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`
}

export function itemBounds(item: AnnotationItem): Rect {
  if ('rect' in item) return item.rect
  if ('points' in item) {
    let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
    for (const p of item.points) {
      x = Math.min(x, p.x); y = Math.min(y, p.y)
      right = Math.max(right, p.x); bottom = Math.max(bottom, p.y)
    }
    return { x, y, width: right - x, height: bottom - y }
  }
  if (item.tool === 'step') return { x: item.point.x - item.radius, y: item.point.y - item.radius, width: item.radius * 2, height: item.radius * 2 }
  const lines = item.text.split('\n')
  return { ...item.point, width: item.fontSize * Math.max(...lines.map(line => line.length)), height: item.fontSize * 1.35 * lines.length }
}
export function itemCenter(item: AnnotationItem) {
  const r = itemBounds(item)
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

export function hitsAnnotation(item: AnnotationItem, pt: Point): boolean {
  if (item.angle || item.zoom) {
    const c = itemCenter(item)
    const angle = -(item.angle ?? 0) * Math.PI / 180
    const dx = (pt.x - c.x) / (item.zoom ?? 1)
    const dy = (pt.y - c.y) / (item.zoom ?? 1)
    pt = { x: c.x + dx * Math.cos(angle) - dy * Math.sin(angle), y: c.y + dx * Math.sin(angle) + dy * Math.cos(angle) }
  }
  const nearLine = (a: Point, b: Point) => {
    const dx = b.x - a.x, dy = b.y - a.y
    const t = Math.min(1, Math.max(0, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / (dx * dx + dy * dy || 1)))
    return Math.hypot(pt.x - a.x - t * dx, pt.y - a.y - t * dy) <= item.strokeWidth / 2 + 5
  }
  if ('points' in item) return item.points.some((p, i) => nearLine(item.points[i - 1] ?? p, p))
  if ('rect' in item) return item.tool === 'line' || item.tool === 'arrow'
    ? nearLine(item.start, item.end) : pointInRect(pt, item.rect)
  if (item.tool === 'step') return Math.hypot(pt.x - item.point.x, pt.y - item.point.y) <= item.radius
  const lines = item.text.split('\n')
  return pointInRect(pt, { ...item.point, width: item.fontSize * Math.max(...lines.map(line => line.length)),
    height: item.fontSize * 1.35 * lines.length })
}

export function translateItem(item: AnnotationItem, dx: number, dy: number): AnnotationItem {
  const shift = (p: Point) => ({ x: p.x + dx, y: p.y + dy })
  if ('points' in item) return { ...item, points: item.points.map(shift) }
  if ('rect' in item) return {
    ...item, start: shift(item.start), end: shift(item.end), rect: { ...item.rect, ...shift(item.rect) },
  }
  return { ...item, point: shift(item.point) }
}

export * from './selectionHierarchy'

export function scaleAnnotation(item: AnnotationItem, sx: number, sy: number): AnnotationItem {
  const scale = (point: Point) => ({ x: point.x * sx, y: point.y * sy })
  const strokeWidth = item.strokeWidth * sx
  const ink = item.ink && { ...item.ink, radius: item.ink.radius * sx, outlineWidth: item.ink.outlineWidth * sx }
  if ('points' in item) return { ...item, ink, strokeWidth, points: item.points.map(scale) }
  if ('rect' in item) return { ...item, ink, strokeWidth, start: scale(item.start), end: scale(item.end),
    rect: { ...scale(item.rect), width: item.rect.width * sx, height: item.rect.height * sy } }
  if (item.tool === 'step') return { ...item, ink, strokeWidth, point: scale(item.point), radius: item.radius * sx }
  return { ...item, ink, strokeWidth, point: scale(item.point), fontSize: item.fontSize * sx }
}
