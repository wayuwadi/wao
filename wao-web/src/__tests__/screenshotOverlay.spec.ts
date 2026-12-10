// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ScreenshotOverlay from '@/components/screenshot/ScreenshotOverlay.vue'
import { useScreenshotCapture } from '@/composables/screenshotCapture'

const { exportCroppedPngMock } = vi.hoisted(() => ({
  exportCroppedPngMock: vi.fn(async () => ({
    blob: new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
    base64: 'iVBORw0KGgo=',
    pixelWidth: 200,
    pixelHeight: 120,
  })),
}))

vi.mock('@/utils/screenshot/renderer', () => ({
  renderOverlayScene: vi.fn(),
  drawMagnifierCanvas: vi.fn(() => '#4358D6'),
  exportCroppedPng: exportCroppedPngMock,
  drawAnnotation: vi.fn(),
  readSourcePixel: vi.fn(() => [67, 88, 214]),
}))

const OriginalImage = globalThis.Image

describe('ScreenshotOverlay and useScreenshotCapture', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0)
      return 1
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([67, 88, 214, 255]) })),
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext

    class FakeImage {
      naturalWidth = 1280
      naturalHeight = 800
      crossOrigin = ''
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_v: string) {
        queueMicrotask(() => this.onload?.())
      }
    }
    globalThis.Image = FakeImage as unknown as typeof Image
  })

  afterEach(() => {
    globalThis.Image = OriginalImage
    delete window.waoDesktop
  })

  it('allows dragging a selection, annotating with undo/redo, and finishing in web mode', async () => {
    const wrapper = mount(ScreenshotOverlay, {
      props: {
        mode: 'web',
        webSession: {
          width: 1280,
          height: 800,
          imageSrc: 'data:image/png;base64,iVBORw0KGgo=',
          targetMode: 'return',
        },
      },
    })
    await Promise.resolve()
    await Promise.resolve()

    const firePointer = async (type: string, clientX: number, clientY: number) => {
      canvas.element.dispatchEvent(
        new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY }),
      )
      await wrapper.vm.$nextTick()
    }

    const canvas = wrapper.find('canvas.wao-shot-canvas')
    await firePointer('pointerdown', 100, 100)
    await firePointer('pointermove', 300, 220)
    await firePointer('pointerup', 300, 220)

    expect(wrapper.find('.wao-shot-toolbar').exists()).toBe(true)
    expect(wrapper.text()).toContain('完成插入')

    // 选择矩形工具并在选区内绘制
    await wrapper.find('button[aria-label="矩形"]').trigger('click')
    await firePointer('pointerdown', 120, 120)
    await firePointer('pointermove', 200, 180)
    await firePointer('pointerup', 200, 180)

    const undoBtn = wrapper.find('button[aria-label="撤销"]')
    const redoBtn = wrapper.find('button[aria-label="重做"]')
    expect((undoBtn.element as HTMLButtonElement).disabled).toBe(false)
    expect((redoBtn.element as HTMLButtonElement).disabled).toBe(true)

    await undoBtn.trigger('click')
    expect((undoBtn.element as HTMLButtonElement).disabled).toBe(true)
    expect((redoBtn.element as HTMLButtonElement).disabled).toBe(false)

    await redoBtn.trigger('click')
    expect((undoBtn.element as HTMLButtonElement).disabled).toBe(false)

    await wrapper.find('button.wao-shot-btn.primary').trigger('click')
    await Promise.resolve()
    expect(exportCroppedPngMock).toHaveBeenCalledTimes(1)
    const emitted = wrapper.emitted('finish')
    expect(emitted).toBeTruthy()
    expect(emitted?.[0]?.[0]).toMatchObject({
      action: 'return',
      pixelWidth: 200,
      pixelHeight: 120,
    })
  })

  it('routes desktop captureForFile through waoDesktop.startScreenshot', async () => {
    const mockFile = new File([new Uint8Array([1, 2, 3])], 'shot.png', { type: 'image/png' })
    const startScreenshot = vi.fn(async () => mockFile)
    window.waoDesktop = { startScreenshot } as unknown as NonNullable<Window['waoDesktop']>

    const { captureForFile } = useScreenshotCapture()
    const file = await captureForFile('测试截图.png')
    expect(startScreenshot).toHaveBeenCalledWith({ target: 'return', filename: '测试截图.png' })
    expect(file).toBe(mockFile)
  })
})
