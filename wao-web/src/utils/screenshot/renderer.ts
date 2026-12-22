import { handlePoints, itemCenter, type ResizeHandle } from './geometry'
import type { AnnotationItem, ColorFormatMode, Point, Rect, ShapeAnnotation } from './types'
import { formatPixelColor } from './geometry'

export interface OverlayThemeColors {
  mask: string
  selectionRing: string
  handleBg: string
  handleBorder: string
  badgeBg: string
  badgeText: string
  badgeMuted?: string
  hudBorder: string
}

export const MAGNIFIER_WIDTH = 164
export const MAGNIFIER_PREVIEW_HEIGHT = 116
export const MAGNIFIER_HEIGHT = 180

export function drawAnnotation(
  ctx: CanvasRenderingContext2D,
  item: AnnotationItem,
  source: CanvasImageSource,
  scaleX: number,
  scaleY: number,
  offset: Point = { x: 0, y: 0 },
) {
  ctx.save()
  ctx.translate(-offset.x, -offset.y)
  ctx.strokeStyle = item.color
  ctx.fillStyle = item.color
  ctx.lineWidth = item.strokeWidth
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  const ink = item.ink
  ctx.globalAlpha = item.tool === 'cover' ? 1 : (ink?.alpha ?? 1)
  if (item.angle || item.zoom) {
    const c = itemCenter(item)
    ctx.translate(c.x, c.y)
    ctx.rotate((item.angle ?? 0) * Math.PI / 180)
    ctx.scale(item.zoom ?? 1, item.zoom ?? 1)
    ctx.translate(-c.x, -c.y)
  }
  if (ink?.pattern === 'dash') ctx.setLineDash([item.strokeWidth * 3, item.strokeWidth * 2])
  if (ink?.pattern === 'dot') ctx.setLineDash([0.1, item.strokeWidth * 2])
  if ((item.tool === 'mosaic' || item.tool === 'blur') && ink?.oval) {
    const { x, y, width, height } = item.rect
    ctx.beginPath()
    ctx.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2)
    ctx.clip()
  }
  switch (item.tool) {
    case 'cover': {
      ctx.fillRect(item.rect.x, item.rect.y, item.rect.width, item.rect.height)
      break
    }
    case 'zoom': {
      const { x, y, width, height } = item.rect
      const factor = ink?.magnification || 2
      ctx.beginPath()
      ctx.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2)
      ctx.save()
      ctx.clip()
      ctx.drawImage(source, (x + width * (1 - 1 / factor) / 2) * scaleX, (y + height * (1 - 1 / factor) / 2) * scaleY,
        width * scaleX / factor, height * scaleY / factor, x, y, width, height)
      ctx.restore()
      ctx.stroke()
      break
    }
    case 'polyline': {
      ctx.beginPath()
      item.points.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))
      ctx.stroke()
      break
    }
    case 'rect': {
      ctx.beginPath()
      ctx.roundRect(item.rect.x, item.rect.y, item.rect.width, item.rect.height, ink?.radius || 0)
      ctx.stroke()
      break
    }
    case 'ellipse': {
      const rx = item.rect.width / 2
      const ry = item.rect.height / 2
      ctx.beginPath()
      ctx.ellipse(item.rect.x + rx, item.rect.y + ry, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2)
      ctx.stroke()
      break
    }
    case 'line': {
      ctx.beginPath()
      ctx.moveTo(item.start.x, item.start.y)
      ctx.lineTo(item.end.x, item.end.y)
      ctx.stroke()
      break
    }
    case 'arrow': {
      if ((!ink || ink.arrow === 'solid') && (!ink || ink.pattern === 'solid')) drawArrow(ctx, item)
      else {
        let { start, end } = item
        if (ink?.arrow === 'reverse') [start, end] = [end, start]
        ctx.beginPath()
        ctx.moveTo(start.x, start.y)
        ctx.lineTo(end.x, end.y)
        ctx.stroke()
        ctx.setLineDash([])
        const head = (a: Point, b: Point) => {
          const angle = Math.atan2(b.y - a.y, b.x - a.x)
          const len = Math.min(Math.hypot(b.y - a.y, b.x - a.x) / 2, Math.max(12, item.strokeWidth * 4))
          ctx.beginPath()
          for (const side of [-1, 1]) {
            ctx.moveTo(b.x, b.y)
            ctx.lineTo(b.x - len * Math.cos(angle + side * 0.5), b.y - len * Math.sin(angle + side * 0.5))
          }
          ctx.stroke()
        }
        head(start, end)
        if (ink?.arrow === 'double') head(end, start)
      }
      break
    }
    case 'brush': {
      drawSmoothPath(ctx, item.points)
      break
    }
    case 'marker': {
      ctx.globalAlpha *= 0.36
      ctx.lineWidth = Math.max(10, item.strokeWidth * 3.5)
      drawSmoothPath(ctx, item.points)
      break
    }
    case 'mosaic': {
      drawMosaic(ctx, source, item.rect, Math.max(6, Math.round(item.strokeWidth * 2.5)), scaleX, scaleY)
      break
    }
    case 'blur': {
      drawBlur(ctx, source, item.rect, Math.max(6, Math.round(item.strokeWidth * 2)), scaleX, scaleY)
      break
    }
    case 'text': {
      ctx.font = `600 ${item.fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif`
      ctx.textBaseline = 'top'
      const lines = item.text.split('\n')
      const lineHeight = Math.round(item.fontSize * 1.35)
      lines.forEach((line, idx) => {
        if (ink?.background) {
          ctx.fillStyle = ink.background
          ctx.fillRect(item.point.x - 3, item.point.y + idx * lineHeight - 2, ctx.measureText(line).width + 6, lineHeight)
          ctx.fillStyle = item.color
        }
        if (ink?.outlineWidth) {
          ctx.strokeStyle = ink.outline
          ctx.lineWidth = ink.outlineWidth
          ctx.strokeText(line, item.point.x, item.point.y + idx * lineHeight)
        }
        ctx.fillText(line, item.point.x, item.point.y + idx * lineHeight)
      })
      break
    }
    case 'step': {
      const r = item.radius
      ctx.beginPath()
      ctx.arc(item.point.x, item.point.y, r, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#ffffff'
      ctx.font = `700 ${Math.round(r * 1.15)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(String(item.number), item.point.x, item.point.y + 0.5)
      break
    }
  }
  ctx.restore()
}

function drawSmoothPath(ctx: CanvasRenderingContext2D, points: Point[]) {
  const first = points[0]
  if (!first) return
  if (points.length === 1) {
    ctx.beginPath()
    ctx.arc(first.x, first.y, ctx.lineWidth / 2, 0, Math.PI * 2)
    ctx.fill()
    return
  }
  ctx.beginPath()
  ctx.moveTo(first.x, first.y)
  for (let i = 1; i < points.length - 1; i++) {
    const curr = points[i]
    const next = points[i + 1]
    if (!curr || !next) continue
    const midX = (curr.x + next.x) / 2
    const midY = (curr.y + next.y) / 2
    ctx.quadraticCurveTo(curr.x, curr.y, midX, midY)
  }
  const last = points[points.length - 1]
  if (last) ctx.lineTo(last.x, last.y)
  ctx.stroke()
}

function drawArrow(ctx: CanvasRenderingContext2D, item: ShapeAnnotation) {
  const dx = item.end.x - item.start.x
  const dy = item.end.y - item.start.y
  const len = Math.hypot(dx, dy)
  if (len < 2) return
  const angle = Math.atan2(dy, dx)
  const headLen = Math.min(len * 0.45, Math.max(12, item.strokeWidth * 4))
  const headSpread = 0.42
  const neckDist = headLen * 0.72
  const neckX = item.end.x - Math.cos(angle) * neckDist
  const neckY = item.end.y - Math.sin(angle) * neckDist

  // 锥形杆身 + 箭头头部
  ctx.beginPath()
  ctx.moveTo(item.start.x, item.start.y)
  ctx.lineTo(
    neckX + Math.cos(angle + Math.PI / 2) * (item.strokeWidth * 0.55),
    neckY + Math.sin(angle + Math.PI / 2) * (item.strokeWidth * 0.55),
  )
  ctx.lineTo(
    item.end.x - headLen * Math.cos(angle - headSpread),
    item.end.y - headLen * Math.sin(angle - headSpread),
  )
  ctx.lineTo(item.end.x, item.end.y)
  ctx.lineTo(
    item.end.x - headLen * Math.cos(angle + headSpread),
    item.end.y - headLen * Math.sin(angle + headSpread),
  )
  ctx.lineTo(
    neckX + Math.cos(angle - Math.PI / 2) * (item.strokeWidth * 0.55),
    neckY + Math.sin(angle - Math.PI / 2) * (item.strokeWidth * 0.55),
  )
  ctx.closePath()
  ctx.fill()
}

function drawMosaic(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  rect: Rect,
  blockSize: number,
  scaleX: number,
  scaleY: number,
) {
  if (rect.width < 2 || rect.height < 2) return
  const cols = Math.max(1, Math.ceil(rect.width / blockSize))
  const rows = Math.max(1, Math.ceil(rect.height / blockSize))
  const tmp = document.createElement('canvas')
  tmp.width = cols
  tmp.height = rows
  const tctx = tmp.getContext('2d')
  if (!tctx) return
  tctx.imageSmoothingEnabled = true
  tctx.drawImage(
    source,
    rect.x * scaleX,
    rect.y * scaleY,
    rect.width * scaleX,
    rect.height * scaleY,
    0,
    0,
    cols,
    rows,
  )
  const prevSmooth = ctx.imageSmoothingEnabled
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(tmp, 0, 0, cols, rows, rect.x, rect.y, rect.width, rect.height)
  ctx.imageSmoothingEnabled = prevSmooth
}

function drawBlur(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  rect: Rect,
  radius: number,
  scaleX: number,
  scaleY: number,
) {
  if (rect.width <= 0 || rect.height <= 0) return
  // Some WebKit builds accept ctx.filter without applying it to drawImage.
  // Smooth a reduced image in both axes and render only the processed pixels.
  const reduced = document.createElement('canvas')
  const step = Math.max(radius / 2, rect.width / 1280, rect.height / 1280)
  reduced.width = Math.max(1, Math.ceil(rect.width / step))
  reduced.height = Math.max(1, Math.ceil(rect.height / step))
  const buffer = reduced.getContext('2d', { willReadFrequently: true })
  if (!buffer) throw new Error('无法生成模糊区域')
  buffer.imageSmoothingQuality = 'high'
  buffer.drawImage(source, rect.x * scaleX, rect.y * scaleY, rect.width * scaleX, rect.height * scaleY,
    0, 0, reduced.width, reduced.height)
  const pixels = buffer.getImageData(0, 0, reduced.width, reduced.height)
  smoothPixels(pixels)
  buffer.putImageData(pixels, 0, 0)
  ctx.imageSmoothingEnabled = true
  ctx.drawImage(reduced, rect.x, rect.y, rect.width, rect.height)
}

// Apply two separable [1, 2, 1] kernels with replicated edge samples.
// Work on the small image so a large drag does not read the full Retina canvas.
export function smoothPixels({ data, width, height }: ImageData) {
  const row = width * 4
  const tmp = new Uint8ClampedArray(data.length)
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const offset = y * row + x * 4
        const left = x ? offset - 4 : offset
        const right = x + 1 < width ? offset + 4 : offset
        for (let c = 0; c < 4; c++) {
          tmp[offset + c] = (data[left + c]! + 2 * data[offset + c]! + data[right + c]!) / 4
        }
      }
    }
    for (let y = 0; y < height; y++) {
      const above = Math.max(y - 1, 0) * row
      const below = Math.min(y + 1, height - 1) * row
      for (let i = 0; i < row; i++) {
        data[y * row + i] = (tmp[above + i]! + 2 * tmp[y * row + i]! + tmp[below + i]!) / 4
      }
    }
  }
}

export function sourcePixelRect(rect: Rect, scaleX: number, scaleY: number, pixels: { width: number; height: number }): Rect {
  const width = Math.min(pixels.width, Math.max(1, Math.round(rect.width * scaleX)))
  const height = Math.min(pixels.height, Math.max(1, Math.round(rect.height * scaleY)))
  return {
    x: Math.max(0, Math.min(pixels.width - width, Math.round(rect.x * scaleX))),
    y: Math.max(0, Math.min(pixels.height - height, Math.round(rect.y * scaleY))),
    width,
    height,
  }
}

// Paint opaque privacy covers last so lenses and image filters cannot uncover them.
export function paintOrder(items: AnnotationItem[]) {
  return items.some(i => i.tool === 'cover')
    ? [...items.filter(i => i.tool !== 'cover'), ...items.filter(i => i.tool === 'cover')] : items
}

export function renderOverlayScene(
  ctx: CanvasRenderingContext2D,
  viewport: { width: number; height: number },
  source: CanvasImageSource,
  sourcePixels: { width: number; height: number },
  selection: Rect | null,
  hoverTarget: Rect | null,
  annotations: AnnotationItem[],
  draftAnnotation: AnnotationItem | null,
  theme: OverlayThemeColors,
  highlighted?: ResizeHandle | null,
  selectionRingWidth?: number,
) {
  const scaleX = sourcePixels.width / viewport.width
  const scaleY = sourcePixels.height / viewport.height
  ctx.clearRect(0, 0, viewport.width, viewport.height)
  ctx.drawImage(source, 0, 0, viewport.width, viewport.height)

  // 遮罩层
  ctx.fillStyle = theme.mask
  const active = selection ?? hoverTarget
  if (!active || active.width < 1 || active.height < 1) {
    ctx.fillRect(0, 0, viewport.width, viewport.height)
    return
  }

  // 四边分块遮罩，保持选区内 100% 原色不失真
  const crop = sourcePixelRect(active, scaleX, scaleY, sourcePixels)
  const x = crop.x / scaleX
  const y = crop.y / scaleY
  const w = crop.width / scaleX
  const h = crop.height / scaleY
  ctx.fillRect(0, 0, viewport.width, y)
  ctx.fillRect(0, y + h, viewport.width, viewport.height - (y + h))
  ctx.fillRect(0, y, x, h)
  ctx.fillRect(x + w, y, viewport.width - (x + w), h)

  // 在选区内裁剪渲染标注
  if (selection) {
    ctx.save()
    ctx.beginPath()
    ctx.rect(x, y, w, h)
    ctx.clip()
    for (const item of paintOrder(annotations)) {
      drawAnnotation(ctx, item, source, scaleX, scaleY)
    }
    if (draftAnnotation) {
      drawAnnotation(ctx, draftAnnotation, source, scaleX, scaleY)
    }
    ctx.restore()
  }

  // 选区边框
  ctx.save()
  ctx.strokeStyle = theme.selectionRing
  ctx.lineWidth = selection ? (selectionRingWidth ?? 1) : 1.5
  ctx.strokeRect(x, y, w, h)

  if (selection) {
    const pts = handlePoints({ x, y, width: w, height: h })
    ctx.fillStyle = theme.handleBorder
    ctx.strokeStyle = theme.handleBg
    ctx.lineWidth = 1
    for (const key of Object.keys(pts) as Array<keyof typeof pts>) {
      const p = pts[key]
      ctx.beginPath()
      ctx.arc(p.x, p.y, key === highlighted ? 6 : 3.5, 0, 2 * Math.PI)
      ctx.fill()
      ctx.stroke()
    }
  }
  ctx.restore()
}

export function readSourcePixel(
  offscreenCtx: CanvasRenderingContext2D | null,
  x: number,
  y: number,
  maxW: number,
  maxH: number,
  source?: CanvasImageSource,
): [number, number, number] {
  if (!offscreenCtx) return [0, 0, 0]
  const px = Math.max(0, Math.min(maxW - 1, Math.floor(x)))
  const py = Math.max(0, Math.min(maxH - 1, Math.floor(y)))
  if (source) {
    offscreenCtx.clearRect(0, 0, 1, 1)
    offscreenCtx.drawImage(source, px, py, 1, 1, 0, 0, 1, 1)
  }
  const data = offscreenCtx.getImageData(source ? 0 : px, source ? 0 : py, 1, 1).data
  return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0]
}

export function drawMagnifierCanvas(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sourcePixels: { width: number; height: number },
  offscreenCtx: CanvasRenderingContext2D | null,
  cursor: Point,
  viewport: { width: number; height: number },
  colorMode: ColorFormatMode,
  theme: OverlayThemeColors,
  options = { cells: 11, grid: false },
): string {
  const rows = Math.max(3, options.cells)
  const rawCols = Math.round(MAGNIFIER_WIDTH / (MAGNIFIER_PREVIEW_HEIGHT / rows))
  const cols = rawCols % 2 === 0 ? rawCols + 1 : rawCols
  const cellW = MAGNIFIER_WIDTH / cols
  const cellH = MAGNIFIER_PREVIEW_HEIGHT / rows
  const totalW = MAGNIFIER_WIDTH
  const totalH = MAGNIFIER_HEIGHT
  const padX = 10
  ctx.clearRect(0, 0, totalW, totalH)

  const scaleX = sourcePixels.width / viewport.width
  const scaleY = sourcePixels.height / viewport.height
  const sx = Math.floor(cursor.x * scaleX)
  const sy = Math.floor(cursor.y * scaleY)
  const halfX = Math.floor(cols / 2)
  const halfY = Math.floor(rows / 2)

  ctx.save()
  ctx.fillStyle = theme.badgeBg
  ctx.fillRect(0, 0, totalW, totalH)

  ctx.imageSmoothingEnabled = false
  ctx.drawImage(
    source,
    sx - halfX,
    sy - halfY,
    cols,
    rows,
    0,
    0,
    totalW,
    MAGNIFIER_PREVIEW_HEIGHT,
  )

  if (options.grid) {
    ctx.fillStyle = theme.hudBorder
    for (let i = 1; i < cols; i++) {
      ctx.fillRect(Math.floor(i * cellW), 0, 1, MAGNIFIER_PREVIEW_HEIGHT)
    }
    for (let i = 1; i < rows; i++) {
      ctx.fillRect(0, Math.floor(i * cellH), totalW, 1)
    }
  }
  // 十字准星高亮中心像素
  ctx.strokeStyle = theme.selectionRing
  ctx.lineWidth = 2
  ctx.strokeRect(halfX * cellW + 0.5, halfY * cellH + 0.5, cellW - 1, cellH - 1)

  const [r, g, b] = readSourcePixel(offscreenCtx, sx, sy, sourcePixels.width, sourcePixels.height, source)
  const colorText = formatPixelColor(r, g, b, colorMode)

  // 分隔线 + 三行底栏信息（右缘保留 >= 10px 留白，杜绝 4 位坐标与快捷键裁切）
  ctx.fillStyle = theme.badgeBg
  ctx.fillRect(0, MAGNIFIER_PREVIEW_HEIGHT, totalW, totalH - MAGNIFIER_PREVIEW_HEIGHT)
  ctx.strokeStyle = theme.hudBorder
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(0, MAGNIFIER_PREVIEW_HEIGHT + 0.5)
  ctx.lineTo(totalW, MAGNIFIER_PREVIEW_HEIGHT + 0.5)
  ctx.stroke()

  ctx.fillStyle = `rgb(${r},${g},${b})`
  ctx.fillRect(padX, 125, 12, 12)
  ctx.strokeStyle = theme.hudBorder
  ctx.lineWidth = 1
  ctx.strokeRect(padX + 0.5, 125.5, 11, 11)

  ctx.textBaseline = 'middle'
  ctx.fillStyle = theme.badgeText
  ctx.font = '600 11px ui-monospace, "SF Mono", Menlo, monospace'
  ctx.fillText(colorText, 28, 131, totalW - 28 - padX)

  ctx.font = '500 11px ui-monospace, "SF Mono", Menlo, monospace'
  ctx.fillText(`${sx}, ${sy}`, padX, 150, totalW - padX * 2)

  ctx.fillStyle = theme.badgeMuted ?? theme.badgeText
  ctx.font = '400 10.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif'
  ctx.fillText('C 复制 · ⇧ 格式', padX, 167, totalW - padX * 2)
  ctx.restore()
  return colorText
}

export async function exportCroppedPng(
  source: CanvasImageSource,
  sourcePixels: { width: number; height: number },
  viewport: { width: number; height: number },
  selection: Rect,
  annotations: AnnotationItem[],
  frame = { radius: 0, border: 0, shadow: false },
): Promise<{ blob: Blob; base64: string; pixelWidth: number; pixelHeight: number }> {
  const scaleX = sourcePixels.width / viewport.width
  const scaleY = sourcePixels.height / viewport.height
  const crop = sourcePixelRect(selection, scaleX, scaleY, sourcePixels)
  const { width: pw, height: ph } = crop

  const canvas = document.createElement('canvas')
  canvas.width = pw
  canvas.height = ph
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法创建导出画布')

  ctx.drawImage(
    source,
    crop.x,
    crop.y,
    pw,
    ph,
    0,
    0,
    pw,
    ph,
  )

  ctx.save()
  ctx.scale(scaleX, scaleY)
  for (const item of paintOrder(annotations)) {
    drawAnnotation(ctx, item, source, scaleX, scaleY, { x: crop.x / scaleX, y: crop.y / scaleY })
  }
  ctx.restore()

  const output = decorate(canvas, frame)
  const blob = await new Promise<Blob>((resolve, reject) => {
    output.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG 编码失败'))), 'image/png')
  })
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('无法读取导出图片'))
    reader.readAsDataURL(blob)
  })
  const base64 = dataUrl.replace(/^data:image\/png;base64,/, '')
  return { blob, base64, pixelWidth: output.width, pixelHeight: output.height }
}

function decorate(source: HTMLCanvasElement, frame: { radius: number; border: number; shadow: boolean }) {
  const { width, height } = source
  if (!frame.radius && !frame.border && !frame.shadow) return source
  const canvas = document.createElement('canvas')
  const pad = frame.shadow ? 32 : 0
  canvas.width = width + pad * 2
  canvas.height = height + pad * 2
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('无法创建圆角画布')
  ctx.beginPath()
  ctx.roundRect(pad, pad, width, height, Math.max(0, frame.radius))
  if (frame.shadow) {
    ctx.save()
    ctx.shadowBlur = 16
    ctx.shadowOffsetY = 6
    ctx.shadowColor = 'rgba(0,0,0,.35)'
    ctx.fill()
    ctx.restore()
    ctx.save()
    ctx.globalCompositeOperation = 'destination-out'
    ctx.fill()
    ctx.restore()
  }
  ctx.clip()
  ctx.drawImage(source, pad, pad)
  if (frame.border) {
    ctx.lineWidth = frame.border * 2
    ctx.strokeStyle = 'rgba(30,40,60,.45)'
    ctx.stroke()
  }
  return canvas
}
