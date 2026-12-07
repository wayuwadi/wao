import { afterEach, expect, it, vi } from 'vitest'
import { drawingImages, type ImageEditor } from '@/utils/drawingImages'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function fixture() {
  vi.useFakeTimers()
  const bitmap = { close: vi.fn(), width: 384, height: 384 }
  const decode = vi.fn().mockResolvedValue(bitmap)
  vi.stubGlobal('createImageBitmap', decode)
  const dataURL = 'data:image/png;base64,' + 'A'.repeat(65536)
  const elements = [0, 1000, 1050, 1100].map((x, i) => ({
    id: String(i), type: 'image', fileId: String(i), x, y: 0, width: 80, height: 80,
  })) as unknown as Parameters<ReturnType<typeof drawingImages>['update']>[0]
  const app = {
    state: { width: 480, height: 360, scrollX: 0, scrollY: 0, zoom: { value: 1 }, selectedElementIds: {} },
    files: Object.fromEntries(elements.map(el => [el.id, { dataURL, mimeType: 'image/png' }])),
    imageCache: new Map(), scene: { triggerUpdate: vi.fn() }, clearImageShapeCache: vi.fn(),
    updateImageCache: vi.fn(async ([el]) => {
      app.imageCache.set(el.fileId, { image: new Image(1024, 1024) })
      return { updatedFiles: new Map([[el.fileId, true]]) }
    }),
  } as unknown as ImageEditor
  const images = drawingImages(vi.fn())
  images.attach(app)
  images.update(elements)
  return { images, bitmap, app, decode, dataURL }
}

it('仅解码视野内图片，放大后释放预览并保留原文件', async () => {
  const { images, bitmap, app, decode, dataURL } = fixture()
  await vi.advanceTimersByTimeAsync(40)
  expect(decode).toHaveBeenCalledTimes(1)
  expect(app.imageCache.size).toBe(0)
  app.state.zoom = { value: 6 } as typeof app.state.zoom
  images.schedule()
  await vi.advanceTimersByTimeAsync(40)
  expect(app.updateImageCache).toHaveBeenCalledTimes(1)
  expect(app.imageCache.has('0')).toBe(true)
  expect(app.files['0']!.dataURL).toBe(dataURL)
  expect(bitmap.close).toHaveBeenCalledTimes(1)
  images.dispose()
})

it('后台暂停解码，切回后每次最多两张，卸载后释放迟到的位图', async () => {
  const { images, bitmap, app, decode } = fixture()
  images.pause(true)
  await vi.advanceTimersByTimeAsync(40)
  expect(decode).not.toHaveBeenCalled()
  app.state.scrollX = -1000
  images.pause(false)
  vi.advanceTimersToNextFrame()
  expect(decode).toHaveBeenCalledTimes(2)
  images.dispose()
  await vi.advanceTimersByTimeAsync(40)
  expect(bitmap.close).toHaveBeenCalledTimes(2)
  expect(app.scene.triggerUpdate).not.toHaveBeenCalled()
})

it('不支持缩略解码时只回退一次，走原图解码', async () => {
  const { images, app, decode } = fixture()
  decode.mockRejectedValue(new Error('unsupported'))
  await vi.advanceTimersByTimeAsync(120)
  expect(decode).toHaveBeenCalledTimes(1)
  expect(app.updateImageCache).toHaveBeenCalledTimes(1)
  images.dispose()
})
