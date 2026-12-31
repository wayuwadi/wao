// Compare full-resolution rows. ScreenCaptureKit can dither flat colors between frames.
// Confirm the overlap with the original pixels before committing a strip.
type Pixels = Uint8Array | Uint32Array
const PIXEL_LIMIT = 16_000_000
const EDGE_LIMIT = 16384
const MAX_ANCHORS = 2

function difference(a: number, b: number) {
  if (a === b) return 0
  return Math.max(
    Math.abs((a & 255) - (b & 255)),
    Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)),
    Math.abs(((a >> 16) & 255) - ((b >> 16) & 255)),
  )
}

export type Ignore = { right: number; top: number; bottom: number }
const all: Ignore = { right: 0, top: 0, bottom: 0 }

export type Match = { shift: number; cut: number }
export type ScrollAxis = 'vertical' | 'horizontal'

export interface FrameDeltaResult {
  settled: boolean
  changedRatio: number
}

/**
 * 快速评估连续两帧的像素变化比例，用于稳帧再拍（Settle-Then-Capture）。
 * 跳过静态忽略边，使用步长采样保证高分屏下低开销。
 */
export function measureFrameDelta(
  previous: Pixels,
  next: Pixels,
  width: number,
  ignore: Ignore = all,
): FrameDeltaResult {
  const height = previous.length / width
  if (width < 8 || height < 16 || previous.length !== next.length || !Number.isInteger(height)) {
    return { settled: true, changedRatio: 0 }
  }
  const margin = Math.min(24, Math.ceil(width / 32))
  const limit = Math.min(width - margin, Math.floor(width * (1 - ignore.right / 100)))
  const yStart = Math.floor((height * ignore.top) / 100)
  const yEnd = Math.ceil((height * (1 - ignore.bottom / 100)))
  if (limit <= margin || yEnd <= yStart) return { settled: true, changedRatio: 0 }

  const tolerance = previous instanceof Uint32Array ? 7 : 0
  const yStep = Math.max(1, Math.floor((yEnd - yStart) / 64))
  const xStep = Math.max(1, Math.floor((limit - margin) / 64))

  let total = 0
  let changed = 0
  let minChangedY = yEnd
  let maxChangedY = -1

  for (let y = yStart; y < yEnd; y += yStep) {
    let rowChanged = false
    for (let x = margin; x < limit; x += xStep) {
      total++
      const idx = y * width + x
      if (difference(previous[idx]!, next[idx]!) > tolerance) {
        changed++
        rowChanged = true
      }
    }
    if (rowChanged) {
      if (y < minChangedY) minChangedY = y
      if (y > maxChangedY) maxChangedY = y
    }
  }
  if (!total) return { settled: true, changedRatio: 0 }
  const changedRatio = changed / total
  const localSpan = maxChangedY >= minChangedY ? (maxChangedY - minChangedY + 1) / height : 0
  const settled = changedRatio < 0.008 || (localSpan < 0.12 && changedRatio < 0.018)
  return { settled, changedRatio }
}

/**
 * 自动静默带识别（Auto Sticky Header/Footer/Scrollbar Mask）：
 * 从首两帧真实滚动画面中自动识别上下静止吸顶/底栏及右侧滚动条区域，
 * 返回安全裁剪百分比，供后续拼接切缝自动避让。
 */
export function detectStickyBands(
  previous: Pixels,
  next: Pixels,
  width: number,
  baseIgnore: Ignore = all,
): Ignore {
  const height = previous.length / width
  if (width < 16 || height < 48 || previous.length !== next.length || !Number.isInteger(height)) {
    return { ...baseIgnore }
  }
  const margin = Math.min(24, Math.ceil(width / 32))
  const limit = Math.min(width - margin, Math.floor(width * (1 - baseIgnore.right / 100)))
  const tolerance = previous instanceof Uint32Array ? 7 : 0
  const rowMoved = new Uint8Array(height)
  const xStep = Math.max(1, Math.floor((limit - margin) / 96))
  let movedRows = 0

  for (let y = 0; y < height; y++) {
    let changed = 0
    let sampled = 0
    for (let x = margin; x < limit; x += xStep) {
      sampled++
      const idx = y * width + x
      if (difference(previous[idx]!, next[idx]!) > tolerance) changed++
    }
    if (sampled > 0 && changed / sampled > 0.03) {
      rowMoved[y] = 1
      movedRows++
    }
  }

  // 画面尚未产生明确正文滚动时不推断静止带
  if (movedRows < Math.max(6, Math.floor(height * 0.15))) {
    return { ...baseIgnore }
  }

  let topStatic = 0
  while (topStatic < height && !rowMoved[topStatic]) topStatic++
  let bottomStatic = 0
  while (bottomStatic < height && !rowMoved[height - 1 - bottomStatic]) bottomStatic++

  // 仅当静止边缘超过最小有效高度（>= 4% 画面高度）时启用自动静默带，并限制上限保留正文区
  const detectedTop = topStatic >= Math.max(8, Math.floor(height * 0.04))
    ? Math.min(30, Math.floor((topStatic / height) * 100))
    : 0
  const detectedBottom = bottomStatic >= Math.max(8, Math.floor(height * 0.04))
    ? Math.min(30, Math.floor((bottomStatic / height) * 100))
    : 0

  // 检测右侧窄带滚动条（右侧 2%~8% 宽度内如有独立于正文静止/滚动条特征）
  const rightBandStart = Math.floor(width * 0.94)
  let rightMovedCols = 0
  let rightTotalCols = 0
  const yStart = Math.max(topStatic, Math.floor((height * detectedTop) / 100))
  const yEnd = Math.min(height - bottomStatic, Math.ceil((height * (1 - detectedBottom / 100))))
  const yStep = Math.max(1, Math.floor((yEnd - yStart) / 48))
  for (let x = rightBandStart; x < width; x++) {
    rightTotalCols++
    let colChanged = 0
    let colSampled = 0
    for (let y = yStart; y < yEnd; y += yStep) {
      colSampled++
      const idx = y * width + x
      if (difference(previous[idx]!, next[idx]!) > tolerance) colChanged++
    }
    if (colSampled > 0 && colChanged / colSampled > 0.03) rightMovedCols++
  }
  const detectedRight = rightTotalCols > 0 && rightMovedCols / rightTotalCols < 0.2 ? 6 : 0

  let top = Math.max(baseIgnore.top, detectedTop)
  let bottom = Math.max(baseIgnore.bottom, detectedBottom)
  if (top + bottom > 45) {
    const scale = 45 / (top + bottom)
    top = Math.floor(top * scale)
    bottom = Math.floor(bottom * scale)
  }
  const right = Math.max(baseIgnore.right, detectedRight)
  return { top, bottom, right }
}

/**
 * 首步探测 + 自适应步长校准：
 * 将每步实测位移锁在选区高度的 35%–50%（确保 50%–65% 黄金重叠带）。
 */
export function computeAdaptiveScrollStep(
  currentStep: number,
  viewportSpan: number,
  measuredShift: number,
  minStep = 24,
  maxStep = 240,
): number {
  const clamp = (v: number) => Math.max(minStep, Math.min(maxStep, Math.round(v)))
  if (!Number.isFinite(currentStep) || currentStep <= 0) return clamp(viewportSpan * 0.18)
  if (!Number.isFinite(viewportSpan) || viewportSpan <= 0 || !Number.isFinite(measuredShift) || measuredShift <= 0) {
    return clamp(currentStep)
  }
  const minTarget = viewportSpan * 0.35
  const maxTarget = viewportSpan * 0.50
  if (measuredShift >= minTarget && measuredShift <= maxTarget) {
    return clamp(currentStep)
  }
  const idealShift = viewportSpan * 0.425
  const ratio = Math.max(0.45, Math.min(2.2, idealShift / measuredShift))
  return clamp(currentStep * ratio)
}

export function findScrollOffset(previous: Pixels, next: Pixels, width = 96, ignore: Ignore = all): number | null {
  return align(previous, next, width, ignore, false)?.shift ?? null
}

export function findScrollMatch(
  previous: Pixels,
  next: Pixels,
  width = 96,
  ignore: Ignore = all,
  allowReverse = false,
): Match | null {
  return align(previous, next, width, ignore, allowReverse)
}

// Work in scrolling coordinates. A horizontal screenshot is transposed only
// for matching, so a row here always runs across the scroll direction.
function align(previous: Pixels, next: Pixels, width: number, ignore: Ignore, allowReverse: boolean): Match | null {
  const height = previous.length / width
  if (width < 8 || height < 32 || previous.length !== next.length || !Number.isInteger(height)) return null
  const margin = Math.min(32, Math.ceil(width / 32))
  const limit = Math.min(width - margin, Math.floor(width * (1 - ignore.right / 100)))
  const tolerance = previous instanceof Uint32Array ? 7 : 0
  const anchors: number[] = []
  const changed = new Float64Array(height)
  const movingColumn = new Uint8Array(width)
  let changedPixels = 0
  let strongPixels = 0
  let energy = 0
  let top = height
  let bottom = -1
  let rows = 0
  // Use several independent features per row. A scrollbar or a blinking
  // caret must not veto the other columns of a row of text.
  const band = Math.max(1, Math.ceil((limit - margin) / 6))
  for (let y = Math.floor((height * ignore.top) / 100); y < Math.ceil((height * (1 - ignore.bottom / 100))); y++) {
    let count = 0
    for (let start = margin; start < limit; start += band) {
      const end = Math.min(start + band, limit)
      let strongest = tolerance
      let anchor = -1
      for (let i = y * width + start; i < y * width + end; i++) {
        const delta = difference(previous[i]!, next[i]!)
        if (delta > tolerance) {
          count += delta * delta
          movingColumn[i - y * width] = 1
          changedPixels++
          if (delta > 35) strongPixels++
        }
        if (delta > strongest) {
          anchor = i
          strongest = delta
        }
      }
      if (anchor >= 0) anchors.push(anchor)
    }
    if (count) {
      energy += count
      changed[y] = count
      top = Math.min(top, y)
      bottom = y
      rows++
    }
  }
  if (!rows) return { shift: 0, cut: 0 }
  // A caret, hover highlight, small badge or dither can change every sample
  // before the user has scrolled. Keep the original frame as the reference.
  const area = (limit - margin) * height * (1 - (ignore.top + ignore.bottom) / 100)
  const local = bottom - top + 1 < height * 0.12
  const quiet = changedPixels < area * 0.015 || (strongPixels < area * 0.01 && changedPixels < area * 0.15)
  if (tolerance && local && (quiet || rows < 3)) return { shift: 0, cut: 0 }
  if (rows < 3) return null
  // Exclude isolated changes in stationary headers and sparse edge noise.
  // A faint hover tint should weigh far less than a moving glyph.
  const sparse = rows < height * 0.1
  const threshold = sparse ? 0 : (energy / rows) * 0.18
  const featureTolerance = sparse ? tolerance : tolerance * 5
  while (top < bottom && changed[top]! < threshold) top++
  while (bottom > top && changed[bottom]! < threshold) bottom--
  const features = anchors.filter(i => {
    if (sparse) return true
    if (changed[Math.floor(i / width)]! < threshold) return false
    // Long solid vertical runs (notably scroll thumbs) give no position evidence.
    const j = i < width ? i + width : i - width
    return difference(previous[i]!, previous[j]!) > tolerance || difference(next[i]!, next[j]!) > tolerance
  })
  const max = Math.floor((bottom - top + 1) * 0.8)
  if (tolerance && quiet && features.length < 3) return { shift: 0, cut: 0 }
  const candidates: { shift: number; score: number }[] = []
  const stride = Math.max(1, Math.floor(features.length / 384))
  for (let shift = -max; shift <= max; shift++) {
    if (!shift) continue
    let hits = 0
    let total = 0
    const offset = shift * width
    for (let k = 0; k < features.length; k += stride) {
      const i = features[k]!
      const j = i + offset
      if (j < top * width || j >= (bottom + 1) * width) continue
      total++
      if (difference(previous[j]!, next[i]!) <= featureTolerance) hits++
    }
    if (total >= Math.max(3, (features.length / stride) * 0.13) && hits >= total * 0.52)
      candidates.push({ shift, score: hits / total })
  }
  candidates.sort((a, b) => b.score - a.score)
  // Bound full-resolution work on repetitive content. Never choose an
  // arbitrary match from a large group of equally good candidates.
  const tied = candidates.filter(c => c.score === candidates[0]!.score)
  if (tied.length > Math.max(12, Math.min(64, 24_000_000 / previous.length))) return null
  const scores: { shift: number; cost: number; cut: number }[] = []
  for (const { shift } of candidates.slice(0, Math.max(8, tied.length))) {
    const start = Math.max(top, top - shift)
    const end = Math.min(bottom, bottom - shift)
    let residual = 0
    let movement = 0
    let support = 0
    let outliers = 0
    for (let y = start; y <= end; y++) {
      let different = 0
      for (let i = y * width + margin; i < y * width + limit; i++) {
        // A fixed navigation pane is identical at the same coordinates,
        // but comparing its text at two different heights adds false error.
        if (!movingColumn[i - y * width]) continue
        const delta = difference(previous[i + shift * width]!, next[i]!)
        if (delta > tolerance) {
          different += delta * delta
          if (delta > tolerance * 5) outliers++
        }
      }
      // Grade the residual against actual movement, not the size of the
      // (often white) background. Preserve tiny distinguishing row numbers.
      const before = changed[y]!
      movement += before
      residual += different
      if (different < before) support++
    }
    if (support < 3 || residual > movement * 0.20 || outliers > (end - start + 1) * (limit - margin) * 0.09) continue
    scores.push({ shift, cost: residual / movement, cut: Math.floor((start + end + 1) / 2) })
  }
  scores.sort((a, b) => a.cost - b.cost)
  const best = scores[0]
  if (!best && tolerance && quiet) return { shift: 0, cut: 0 }
  if (!best) return null
  if (best.shift < 0) {
    if (!allowReverse || Math.abs(best.shift) > Math.floor((bottom - top + 1) * 0.65)) return null
  }
  const runner = scores[1]
  if (runner && runner.cost <= best.cost * 1.2 + (best.cost ? 0.01 : 0)) return null
  return best
}

function canvas(width: number, height: number) {
  const c = document.createElement('canvas')
  c.width = width
  c.height = height
  const ctx = c.getContext('2d')
  if (!ctx) throw new Error('选区过大，请缩小后重试')
  return ctx
}

function pixels(image: ImageBitmap, horizontal: boolean) {
  const ctx = horizontal ? canvas(image.height, image.width) : canvas(image.width, image.height)
  if (horizontal) ctx.setTransform(0, 1, 1, 0, 0, 0)
  ctx.drawImage(image, 0, 0)
  const data = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height).data
  ctx.canvas.width = 0
  ctx.canvas.height = 0
  return new Uint32Array(data.buffer)
}

interface AnchorFrame {
  signature: Uint32Array
  bitmap: ImageBitmap
}

export class ScrollCapture {
  private ignore: Ignore
  private autoSticky: Ignore = { right: 0, top: 0, bottom: 0 }
  private stickyDetected = false
  private strips: HTMLCanvasElement[] = []
  private anchors: AnchorFrame[] = []
  private last?: ImageBitmap
  private signature?: Uint32Array
  private settleSignature?: Uint32Array
  private start = 0
  height = 0
  width = 0
  count = 0
  lastShift = 0
  overlapRatio = 0
  recovered = false
  inLost = false

  constructor(ignore: Ignore = all, private readonly axis: ScrollAxis = 'vertical') {
    this.ignore = { ...ignore }
  }

  get stickyMask(): Ignore {
    return {
      top: Math.max(this.ignore.top, this.autoSticky.top),
      bottom: Math.max(this.ignore.bottom, this.autoSticky.bottom),
      right: Math.max(this.ignore.right, this.autoSticky.right),
    }
  }

  setIgnore(ignore: Ignore) {
    this.ignore = { ...ignore }
  }

  resetSettleProbe() {
    this.settleSignature = undefined
  }

  /**
   * 轻量稳帧探测：与上一次探测帧对比，判断画面是否已停稳。
   * 立即释放临时 ImageBitmap，不占用持久内存。
   */
  async checkSettled(bytes: ArrayBuffer): Promise<FrameDeltaResult> {
    const frame = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    try {
      const horizontal = this.axis === 'horizontal'
      const sig = pixels(frame, horizontal)
      const spanWidth = horizontal ? frame.height : frame.width
      if (!this.settleSignature || this.settleSignature.length !== sig.length) {
        this.settleSignature = sig
        return { settled: false, changedRatio: 1 }
      }
      const delta = measureFrameDelta(this.settleSignature, sig, spanWidth, this.stickyMask)
      this.settleSignature = sig
      return delta
    } finally {
      frame.close()
    }
  }

  private pushAnchor(signature: Uint32Array, bitmap: ImageBitmap) {
    this.anchors.push({ signature, bitmap })
    while (this.anchors.length > MAX_ANCHORS) {
      const evicted = this.anchors.shift()
      if (evicted && evicted.bitmap !== this.last) evicted.bitmap.close()
    }
  }

  async add(bytes: ArrayBuffer): Promise<'added' | 'still' | 'lost' | 'full'> {
    const frame = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    let retained = false
    try {
      const { width, height } = frame
      const horizontal = this.axis === 'horizontal'
      if (width * height > PIXEL_LIMIT || Math.max(width, height) > EDGE_LIMIT) throw new Error('选区过大，请缩小后重试')
      if (this.last && (width !== this.last.width || height !== this.last.height)) throw new Error('屏幕尺寸已改变，请重新框选')
      const signature = pixels(frame, horizontal)
      this.recovered = false
      this.lastShift = 0
      const spanWidth = horizontal ? height : width
      const frameSpan = horizontal ? width : height

      if (this.signature && this.last) {
        const effectiveIgnore = this.stickyMask
        const match = align(this.signature, signature, spanWidth, effectiveIgnore, false)
        if (!match) {
          // 断层慢回拉自愈：允许小幅回拉重锁最近 2 帧锚点重叠区，不再粗暴报错
          const pullbackLatest = align(this.signature, signature, spanWidth, effectiveIgnore, true)
          if (pullbackLatest && pullbackLatest.shift < 0) {
            if (this.inLost) this.recovered = true
            this.inLost = false
            this.settleSignature = signature
            return 'still'
          }
          for (let idx = this.anchors.length - 2; idx >= 0; idx--) {
            const anchor = this.anchors[idx]!
            const anchorMatch = align(anchor.signature, signature, spanWidth, effectiveIgnore, true)
            if (anchorMatch) {
              if (this.inLost) this.recovered = true
              this.inLost = false
              this.settleSignature = signature
              return 'still'
            }
          }
          this.inLost = true
          return 'lost'
        }
        if (!match.shift) {
          if (this.inLost) {
            this.inLost = false
            this.recovered = true
          }
          this.settleSignature = signature
          return 'still'
        }
        const length = (horizontal ? this.width : this.height) + match.shift
        if (length > EDGE_LIMIT || length * spanWidth > PIXEL_LIMIT) return 'full'
        const span = match.cut + match.shift - this.start
        if (span <= 0) {
          this.inLost = true
          return 'lost'
        }
        if (!this.stickyDetected) {
          this.autoSticky = detectStickyBands(this.signature, signature, spanWidth, this.ignore)
          this.stickyDetected = true
        }
        const strip = horizontal ? canvas(span, height) : canvas(width, span)
        strip.drawImage(this.last, horizontal ? -this.start : 0, horizontal ? 0 : -this.start)
        this.strips.push(strip.canvas)
        this.start = match.cut
        if (horizontal) this.width = length
        else this.height = length
        this.lastShift = match.shift
        this.overlapRatio = Math.max(0, Math.min(1, 1 - match.shift / frameSpan))
        if (this.inLost) {
          this.inLost = false
          this.recovered = true
        }
      } else {
        this.width = width
        this.height = height
      }
      this.signature = signature
      this.settleSignature = signature
      this.last = frame
      retained = true
      this.pushAnchor(signature, frame)
      this.count++
      return 'added'
    } finally {
      if (!retained) frame.close()
    }
  }

  private draw(ctx: CanvasRenderingContext2D) {
    if (!this.last) throw new Error('还没有采集到画面')
    const horizontal = this.axis === 'horizontal'
    let x = 0
    let y = 0
    for (const strip of this.strips) {
      ctx.drawImage(strip, x, y)
      if (horizontal) x += strip.width
      else y += strip.height
    }
    const sx = horizontal ? this.start : 0
    const sy = horizontal ? 0 : this.start
    ctx.drawImage(this.last, sx, sy, this.width - x, this.height - y, x, y, this.width - x, this.height - y)
  }

  /**
   * 渲染 72×56px（@2x: 144×112px）实时滚动长条预览，
   * 长图时平滑聚焦最新拼接尾部，避免缩成看不清的细线。
   */
  drawPreview(target: HTMLCanvasElement) {
    if (!this.width || !this.height || !this.last) return
    const boxW = 144
    const boxH = 112
    target.width = boxW
    target.height = boxH
    const ctx = target.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, boxW, boxH)
    const horizontal = this.axis === 'horizontal'
    if (!horizontal) {
      const scale = boxW / this.width
      const scaledH = this.height * scale
      const offsetY = scaledH > boxH ? boxH - scaledH : (boxH - scaledH) / 2
      ctx.save()
      ctx.translate(0, offsetY)
      ctx.scale(scale, scale)
      this.draw(ctx)
      ctx.restore()
    } else {
      const scale = boxH / this.height
      const scaledW = this.width * scale
      const offsetX = scaledW > boxW ? boxW - scaledW : (boxW - scaledW) / 2
      ctx.save()
      ctx.translate(offsetX, 0)
      ctx.scale(scale, scale)
      this.draw(ctx)
      ctx.restore()
    }
  }

  async finish() {
    if (!this.last) throw new Error('还没有采集到画面')
    const ctx = canvas(this.width, this.height)
    this.draw(ctx)
    return await new Promise<Blob>((resolve, reject) => {
      ctx.canvas.toBlob(blob => {
        ctx.canvas.width = 0
        ctx.canvas.height = 0
        if (blob) resolve(blob)
        else reject(new Error('无法生成长图，请缩小选区后重试'))
      }, 'image/png')
    })
  }

  dispose() {
    const closed = new Set<ImageBitmap>()
    for (const anchor of this.anchors) {
      if (!closed.has(anchor.bitmap)) {
        anchor.bitmap.close()
        closed.add(anchor.bitmap)
      }
    }
    this.anchors = []
    if (this.last && !closed.has(this.last)) {
      this.last.close()
    }
    this.last = undefined
    this.signature = undefined
    this.settleSignature = undefined
    for (const strip of this.strips) {
      strip.width = 0
      strip.height = 0
    }
    this.strips = []
    this.inLost = false
    this.recovered = false
  }
}
