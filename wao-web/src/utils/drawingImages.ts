import type { AppState, BinaryFiles } from '@excalidraw/excalidraw/types'
import type { ExcalidrawElement, ExcalidrawImageElement } from '@excalidraw/excalidraw/element/types'

type Picture = ExcalidrawImageElement & { fileId: string }
type FileData = BinaryFiles[string]
type Preview = { source: string; bitmap: ImageBitmap }
export interface ImageEditor {
  state: AppState
  files: BinaryFiles
  unmounted: boolean
  imageCache: Map<string, { image: HTMLImageElement | Promise<HTMLImageElement> }> & {
    waoPaint?: (el: Picture, ctx: CanvasRenderingContext2D) => boolean
  }
  scene: { triggerUpdate(): void }
  clearImageShapeCache(files: BinaryFiles): void
  updateImageCache(elements: Picture[], files: BinaryFiles): Promise<{ updatedFiles: Map<string, boolean> }>
}

async function thumbnail(file: FileData, el: Picture) {
  const data = atob(file.dataURL.slice(file.dataURL.indexOf(',') + 1))
  const bytes = new Uint8Array(data.length)
  for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i)
  const ratio = 384 / Math.max(1, el.width, el.height)
  return createImageBitmap(new Blob([bytes], { type: file.mimeType }), {
    resizeWidth: Math.max(1, Math.round(el.width * ratio)),
    resizeHeight: Math.max(1, Math.round(el.height * ratio)), resizeQuality: 'low',
  })
}

export function drawingImages(report: (bytes: number) => void) {
  let editor: ImageEditor | undefined
  let pictures: Picture[] = []
  let baseBytes = 0
  let paused = false
  let frame = 0
  let disposed = false
  let lastBytes = -1
  const running = new Set<string>()
  const previews = new Map<string, Preview>()
  const failed = new Map<string, string>()
  const originalOnly = new Set<string>()
  const discard = (id: string) => {
    previews.get(id)?.bitmap.close()
    previews.delete(id)
  }
  function schedule() {
    if (!paused && !disposed && !frame) frame = requestAnimationFrame(plan)
  }
  function attach(app: ImageEditor) {
    if (disposed || app.unmounted) return true
    editor = app
    app.imageCache.waoPaint = (el, ctx) => {
      const preview = previews.get(el.fileId)
      if (!preview || el.crop || el.roundness || preview.source !== app.files[el.fileId]?.dataURL) return false
      ctx.drawImage(preview.bitmap, 0, 0, el.width, el.height)
      return true
    }
    schedule()
    return true
  }
  function live(app: ImageEditor) {
    return !disposed && !paused && editor === app && !app.unmounted
  }
  async function load(app: ImageEditor, el: Picture, file: FileData, small: boolean) {
    const id = el.fileId
    running.add(id)
    try {
      if (small) {
        const bitmap = await thumbnail(file, el)
        if (!live(app) || file.dataURL !== app.files[id]?.dataURL || app.imageCache.has(id)) {
          bitmap.close()
          return
        }
        previews.set(id, { source: file.dataURL, bitmap })
        app.clearImageShapeCache({ [id]: file })
        app.scene.triggerUpdate()
      } else {
        const { updatedFiles } = await app.updateImageCache([el], app.files)
        if (updatedFiles.size && !disposed && !app.unmounted) {
          discard(id)
          app.scene.triggerUpdate()
        }
      }
    } catch {
      // Some WebViews expose createImageBitmap but reject its resize options.
      // Native decode owns file errors. Never retry a failed thumbnail in a loop.
      if (small) originalOnly.add(id)
      else failed.set(id, file.dataURL)
    } finally {
      running.delete(id)
      schedule()
    }
  }
  function plan() {
    frame = 0
    if (paused || disposed) return
    const app = editor
    let bytes = baseBytes
    if (app && live(app)) {
      const { scrollX, scrollY, width, height, zoom, selectedElementIds } = app.state
      bytes += width * height * window.devicePixelRatio ** 2 * 8
      const visible = new Map<string, Picture>()
      const full = new Set<string>()
      for (const el of pictures) {
        const x = el.x + scrollX + el.width / 2
        const y = el.y + scrollY + el.height / 2
        const r = Math.hypot(el.width, el.height) / 2
        if (x + r < 0 || y + r < 0 || x - r > width / zoom.value || y - r > height / zoom.value) continue
        visible.set(el.fileId, el)
        if (selectedElementIds[el.id] || el.crop || el.roundness ||
            Math.max(el.width, el.height) * zoom.value * window.devicePixelRatio > 384) full.add(el.fileId)
      }
      for (const [id, preview] of previews) {
        if (app.files[id]?.dataURL !== preview.source || app.imageCache.has(id) ||
            (!visible.has(id) && previews.size > 32)) discard(id)
        else bytes += preview.bitmap.width * preview.bitmap.height * 4
      }
      for (const { image } of app.imageCache.values()) {
        if (!(image instanceof Promise)) bytes += image.naturalWidth * image.naturalHeight * 4
      }
      for (const [id, el] of visible) {
        if (running.size >= 2) break
        const file = app.files[id]
        if (!file || failed.get(id) === file.dataURL || running.has(id) || app.imageCache.has(id) || el.status === 'error') continue
        const small = !full.has(id) && !originalOnly.has(id) && typeof createImageBitmap === 'function' &&
          file.dataURL.length > 65536 && /^image\/(png|jpeg|webp)$/.test(file.mimeType)
        if (!small || !previews.has(id)) void load(app, el, file, small)
      }
    }
    if (bytes !== lastBytes) {
      lastBytes = bytes
      report(bytes)
    }
  }
  return {
    attach,
    schedule,
    update(elements: readonly ExcalidrawElement[]) {
      pictures = elements.filter((el): el is Picture => el.type === 'image' && !el.isDeleted && !!el.fileId)
      const embeds = elements.filter(el => el.type === 'embeddable' && !el.isDeleted).length
      baseBytes = elements.length * 1024 + embeds * 8 * 1024 ** 2
      schedule()
    },
    pause(value: boolean) {
      paused = value
      if (!paused) schedule()
    },
    dispose() {
      disposed = true
      cancelAnimationFrame(frame)
      if (editor) delete editor.imageCache.waoPaint
      previews.forEach((_, id) => discard(id))
      editor = undefined
      pictures = []
    },
  }
}
