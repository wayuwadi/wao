// Keep every vertical pixel. A narrow luminance strip is enough for comparing
// candidate offsets, while the actual strips remain at the original resolution.
const SAMPLES = 96
const PIXEL_LIMIT = 16_000_000
const HEIGHT_LIMIT = 16384

function rowDifference(a: Uint8Array, b: Uint8Array, ay: number, by: number) {
  let sum = 0
  // Ignore the scrollbar and the edge of the selected window.
  for (let x = 3; x < SAMPLES - 3; x++) {
    sum += Math.min(50, Math.abs(a[ay * SAMPLES + x]! - b[by * SAMPLES + x]!))
  }
  return sum / (SAMPLES - 6)
}

export function findScrollOffset(previous: Uint8Array, next: Uint8Array): number | null {
  const height = previous.length / SAMPLES
  if (height < 32 || previous.length !== next.length || !Number.isInteger(height)) return null
  const changed: number[] = []
  for (let y = 0; y < height; y++) {
    if (rowDifference(previous, next, y, y) > 1.4) changed.push(y)
  }
  if (changed.length < Math.max(5, height * 0.025)) return 0
  const stride = Math.max(1, Math.floor(changed.length / 70))
  const max = Math.floor(height * 0.8)
  let best = -1
  let score = Infinity
  for (let offset = 1; offset <= max; offset++) {
    let matches = 0
    let total = 0
    let error = 0
    for (let i = 0; i < changed.length; i += stride) {
      const y = changed[i]!
      if (y + offset >= height) break
      const diff = rowDifference(previous, next, y + offset, y)
      total++
      if (diff <= 2) matches++
      error += Math.min(diff, 7)
    }
    if (total < Math.max(5, changed.length / stride * 0.15) || matches < total * 0.68) continue
    // Prefer a longer overlap when repeated lines have equally good scores.
    const cost = error / total + (offset / height) * 0.35
    if (cost < score) { score = cost; best = offset }
  }
  if (best < 0 || score > 2.3) return null
  // Reject unrelated pages, including a reversed scroll with matching blank rows.
  let agreement = 0
  let evidence = 0
  for (const y of changed) {
    if (y + best >= height) break
    const before = rowDifference(previous, next, y, y)
    const after = rowDifference(previous, next, y + best, y)
    evidence++
    if (after < before * 0.6 && after < 3) agreement++
  }
  return agreement >= Math.max(5, evidence * 0.62) ? best : null
}

function canvas(width: number, height: number) {
  const c = document.createElement('canvas')
  c.width = width
  c.height = height
  const ctx = c.getContext('2d')
  if (!ctx) throw new Error('选区过大，请缩小后重试')
  return ctx
}

function sample(image: ImageBitmap) {
  const ctx = canvas(SAMPLES, image.height)
  ctx.drawImage(image, 0, 0, SAMPLES, image.height)
  const data = ctx.getImageData(0, 0, SAMPLES, image.height).data
  const luma = new Uint8Array(data.length / 4)
  for (let i = 0; i < luma.length; i++) {
    luma[i] = (data[4*i]! + 2*data[4*i+1]! + data[4*i+2]!) >> 2
  }
  ctx.canvas.width = 0
  return luma
}

export class ScrollCapture {
  private strips: HTMLCanvasElement[] = []
  private last?: ImageBitmap
  private signature?: Uint8Array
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
      const signature = sample(frame)
      if (this.signature && this.last) {
        const shift = findScrollOffset(this.signature, signature)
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
