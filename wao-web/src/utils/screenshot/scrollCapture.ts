// Compare full-resolution rows. ScreenCaptureKit can dither flat colors between frames.
// Confirm the overlap with the original pixels before committing a strip.
type Pixels = Uint8Array | Uint32Array
const PIXEL_LIMIT = 16_000_000
const HEIGHT_LIMIT = 16384

function difference(a: number, b: number) {
  if (a === b) return 0
  return Math.max(Math.abs((a & 255) - (b & 255)),
    Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)),
    Math.abs(((a >> 16) & 255) - ((b >> 16) & 255)))
}

type Ignore = { right: number; top: number; bottom: number }
const all = { right: 0, top: 0, bottom: 0 }

export function findScrollOffset(previous: Pixels, next: Pixels, width = 96, ignore: Ignore = all): number | null {
  const height = previous.length / width
  if (width < 8 || height < 32 || previous.length !== next.length || !Number.isInteger(height)) return null
  const margin = Math.min(16, Math.ceil(width / 32))
  const limit = Math.min(width - margin, Math.floor(width * (1 - ignore.right / 100)))
  const tolerance = previous instanceof Uint32Array ? 7 : 0
  const changed: number[] = []
  const anchor = new Uint32Array(height)
  const right = new Uint32Array(height)
  for (let y = Math.floor(height * ignore.top / 100); y < Math.ceil(height * (1 - ignore.bottom / 100)); y++) {
    let strongest = tolerance
    for (let x = margin; x < limit; x++) {
      const i = y * width + x
      const delta = difference(previous[i]!, next[i]!)
      if (delta > tolerance) right[y] = i
      if (delta > strongest) {
        anchor[y] = i
        strongest = delta
      }
    }
    if (strongest > tolerance) changed.push(y)
  }
  if (!changed.length) return 0
  // Rows unchanged at the same position include fixed headers and footers.
  const top = changed[0]!
  const bottom = changed[changed.length - 1]!
  const max = Math.floor((bottom - top + 1) * 0.8)
  const candidates: number[] = []
  const stride = Math.max(1, Math.floor(changed.length / 100))
  for (let shift = -max; shift <= max; shift++) {
    if (!shift) continue
    let matches = 0
    let total = 0
    for (let k = 0; k < changed.length; k += stride) {
      const y = changed[k]!
      const source = y + shift
      if (source < top || source > bottom) continue
      total++
      const i = anchor[y]!
      const j = right[y]!
      if (difference(previous[i + shift * width]!, next[i]!) <= tolerance &&
          difference(previous[j + shift * width]!, next[j]!) <= tolerance) matches++
    }
    if (total >= Math.max(3, changed.length / stride * 0.15) && matches >= total * 0.85) candidates.push(shift)
    if (candidates.length > 64) return null
  }
  const scores = candidates.map(shift => {
    const start = Math.max(top, top - shift)
    const end = Math.min(bottom, bottom - shift)
    let different = 0
    for (let y = start; y <= end; y++) {
      if (different > (end - start + 1) * 0.1) break
      for (let x = margin; x < limit; x++) {
        if (difference(previous[(y + shift) * width + x]!, next[y * width + x]!) > tolerance) {
          different++
          break
        }
      }
    }
    return { shift, cost: different / (end - start + 1) }
  }).sort((x, y) => x.cost - y.cost)
  const best = scores[0]
  if (!best || best.shift < 0 || best.cost > 0.08) return null
  if (scores[1] && scores[1].cost - best.cost < 0.01) return null
  // Only splice where both frames show moving content, outside fixed bars.
  const cut = Math.floor((height - best.shift) / 2)
  if (cut < top || cut + best.shift > bottom) return null
  return best.shift
}

function canvas(width: number, height: number) {
  const c = document.createElement('canvas')
  c.width = width
  c.height = height
  const ctx = c.getContext('2d')
  if (!ctx) throw new Error('选区过大，请缩小后重试')
  return ctx
}

function pixels(image: ImageBitmap) {
  const ctx = canvas(image.width, image.height)
  ctx.drawImage(image, 0, 0)
  const data = ctx.getImageData(0, 0, image.width, image.height).data
  ctx.canvas.width = 0
  return new Uint32Array(data.buffer)
}

export class ScrollCapture {
  constructor(private readonly ignore: Ignore = all) {}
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
      if (width * height > PIXEL_LIMIT) throw new Error('选区过大，请缩小后重试')
      if (this.last && (width !== this.width || height !== this.last.height)) throw new Error('屏幕尺寸已改变，请重新框选')
      const signature = pixels(frame)
      if (this.signature && this.last) {
        const shift = findScrollOffset(this.signature, signature, width, this.ignore)
        if (shift === null) return 'lost'
        if (!shift) return 'still'
        if (this.height + shift > HEIGHT_LIMIT || (this.height + shift) * width > PIXEL_LIMIT) return 'full'
        // Cut through the middle of the overlap so fixed headers and footers
        // only appear at the beginning and end of the final image.
        const cut = Math.floor((height + shift) / 2)
        const strip = canvas(width, cut - this.start)
        strip.drawImage(this.last, 0, -this.start)
        this.strips.push(strip.canvas)
        this.start = cut - shift
        this.height += shift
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

  async finish() {
    if (!this.last) throw new Error('还没有采集到画面')
    const ctx = canvas(this.width, this.height)
    let y = 0
    for (const strip of this.strips) {
      ctx.drawImage(strip, 0, y)
      y += strip.height
    }
    ctx.drawImage(this.last, 0, this.start, this.width, this.last.height - this.start,
      0, y, this.width, this.last.height - this.start)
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
