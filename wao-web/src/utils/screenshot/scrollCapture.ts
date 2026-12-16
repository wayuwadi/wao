// Compare full-resolution rows. ScreenCaptureKit can dither flat colors between frames.
// Confirm the overlap with the original pixels before committing a strip.
type Pixels = Uint8Array | Uint32Array
const PIXEL_LIMIT = 16_000_000
const EDGE_LIMIT = 16384

function difference(a: number, b: number) {
  if (a === b) return 0
  return Math.max(Math.abs((a & 255) - (b & 255)),
    Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)),
    Math.abs(((a >> 16) & 255) - ((b >> 16) & 255)))
}

type Ignore = { right: number; top: number; bottom: number }
const all = { right: 0, top: 0, bottom: 0 }

type Match = { shift: number; cut: number }
export type ScrollAxis = 'vertical' | 'horizontal'

export function findScrollOffset(previous: Pixels, next: Pixels, width = 96, ignore: Ignore = all): number | null {
  return align(previous, next, width, ignore)?.shift ?? null
}

// Work in scrolling coordinates. A horizontal screenshot is transposed only
// for matching, so a row here always runs across the scroll direction.
function align(previous: Pixels, next: Pixels, width: number, ignore: Ignore): Match | null {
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
  for (let y = Math.floor(height * ignore.top / 100); y < Math.ceil(height * (1 - ignore.bottom / 100)); y++) {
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
        if (delta > strongest) { anchor = i; strongest = delta }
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
  const threshold = sparse ? 0 : energy / rows * 0.18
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
    if (total >= Math.max(3, features.length / stride * 0.13) && hits >= total * 0.52)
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
  if (!best || best.shift < 0) return null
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
  return new Uint32Array(data.buffer)
}

export class ScrollCapture {
  constructor(private readonly ignore: Ignore = all, private readonly axis: ScrollAxis = 'vertical') {}
  private strips: HTMLCanvasElement[] = []
  private last?: ImageBitmap
  private signature?: Uint32Array
  private start = 0
  height = 0
  width = 0
  count = 0

  async add(bytes: ArrayBuffer) {
    const frame = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    try {
      const { width, height } = frame
      const horizontal = this.axis === 'horizontal'
      if (width * height > PIXEL_LIMIT || Math.max(width, height) > EDGE_LIMIT) throw new Error('选区过大，请缩小后重试')
      if (this.last && (width !== this.last.width || height !== this.last.height)) throw new Error('屏幕尺寸已改变，请重新框选')
      const signature = pixels(frame, horizontal)
      if (this.signature && this.last) {
        const match = align(this.signature, signature, horizontal ? height : width, this.ignore)
        if (!match) return 'lost'
        if (!match.shift) return 'still'
        const length = (horizontal ? this.width : this.height) + match.shift
        if (length > EDGE_LIMIT || length * (horizontal ? height : width) > PIXEL_LIMIT) return 'full'
        const span = match.cut + match.shift - this.start
        if (span <= 0) return 'lost'
        const strip = horizontal ? canvas(span, height) : canvas(width, span)
        strip.drawImage(this.last, horizontal ? -this.start : 0, horizontal ? 0 : -this.start)
        this.strips.push(strip.canvas)
        this.start = match.cut
        if (horizontal) this.width = length
        else this.height = length
        this.last.close()
      } else {
        this.width = width
        this.height = height
      }
      this.signature = signature
      this.last = frame
      this.count++
      return 'added'
    } finally {
      if (this.last !== frame) frame.close()
    }
  }

  private draw(ctx: CanvasRenderingContext2D) {
    if (!this.last) throw new Error('还没有采集到画面')
    const horizontal = this.axis === 'horizontal'
    let x = 0, y = 0
    for (const strip of this.strips) {
      ctx.drawImage(strip, x, y)
      if (horizontal) x += strip.width
      else y += strip.height
    }
    const sx = horizontal ? this.start : 0
    const sy = horizontal ? 0 : this.start
    ctx.drawImage(this.last, sx, sy, this.width - x, this.height - y, x, y, this.width - x, this.height - y)
  }

  drawPreview(target: HTMLCanvasElement) {
    const scale = Math.min(104 / this.width, 80 / this.height)
    target.width = Math.max(1, Math.round(this.width * scale))
    target.height = Math.max(1, Math.round(this.height * scale))
    const ctx = target.getContext('2d')
    if (!ctx) return
    ctx.scale(target.width / this.width, target.height / this.height)
    this.draw(ctx)
  }

  async finish() {
    if (!this.last) throw new Error('还没有采集到画面')
    const ctx = canvas(this.width, this.height)
    this.draw(ctx)
    return await new Promise<Blob>((resolve, reject) => {
      ctx.canvas.toBlob(blob => {
        ctx.canvas.width = 0
        if (blob) resolve(blob)
        else reject(new Error('无法生成长图，请缩小选区后重试'))
      }, 'image/png')
    })
  }

  dispose() {
    this.last?.close()
    this.last = undefined
    this.signature = undefined
    for (const strip of this.strips) strip.width = 0
    this.strips = []
  }
}
