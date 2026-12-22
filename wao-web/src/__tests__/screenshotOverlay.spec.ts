// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ScreenshotOverlay from '@/components/screenshot/ScreenshotOverlay.vue'
import type { DesktopOverlayBridge } from '@/utils/screenshot/types'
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
  MAGNIFIER_WIDTH: 164,
  MAGNIFIER_PREVIEW_HEIGHT: 116,
  MAGNIFIER_HEIGHT: 180,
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

    const cursor = () => (canvas.element as HTMLCanvasElement).style.cursor
    await firePointer('pointermove', 142, 220)
    expect(cursor()).toBe('ns-resize')
    await firePointer('pointerdown', 142, 220)
    await firePointer('pointermove', 300, 250)
    expect(cursor()).toBe('ns-resize')
    await firePointer('pointercancel', 300, 250)
    await firePointer('pointermove', 300, 220)
    expect(cursor()).toBe('nwse-resize')
    await firePointer('pointermove', 168, 155)
    expect(cursor()).toBe('grab')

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
    wrapper.unmount()
  })

  it('点击选区后保留文字输入焦点，支持中文组词、多行确认和取消下一条标注', async () => {
    const wrapper = mount(ScreenshotOverlay, {
      attachTo: document.body,
      props: {
        mode: 'web',
        webSession: {
          width: 1280, height: 800, imageSrc: 'data:image/png;base64,iVBORw0KGgo=', targetMode: 'return',
        },
      },
    })
    try {
      await flushPromises()
      const canvas = wrapper.get('.wao-shot-canvas').element
      const pointer = async (type: string, clientX: number, clientY: number) => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY })
        canvas.dispatchEvent(event)
        await flushPromises()
        return event
      }
      await pointer('pointerdown', 100, 100)
      await pointer('pointermove', 600, 400)
      await pointer('pointerup', 600, 400)
      await wrapper.get('button[aria-label="文字"]').trigger('click')

      const startText = async (clientY: number) => {
        const down = await pointer('pointerdown', 180, clientY)
        // jsdom 不会派发随后的兼容 mousedown，浏览器默认会因此移走输入焦点。
        expect(down.defaultPrevented).toBe(true)
        await pointer('pointerup', 180, clientY)
        const input = wrapper.get('textarea')
        expect(document.activeElement).toBe(input.element)
        return input
      }
      const input = await startText(180)
      await input.trigger('compositionstart')
      await input.trigger('keydown', { key: 'Enter', metaKey: true })
      expect(document.activeElement).toBe(input.element)
      await input.trigger('compositionend')
      await input.setValue('第一行\n第二行')
      await input.trigger('keydown', { key: 'Enter', metaKey: true })
      expect(wrapper.find('textarea').exists()).toBe(false)

      const next = await startText(270)
      await next.setValue('不应导出')
      await next.trigger('keydown', { key: 'Escape' })
      await wrapper.get('button.wao-shot-btn.primary').trigger('click')
      await flushPromises()
      expect(exportCroppedPngMock).toHaveBeenCalledWith(
        expect.anything(), expect.anything(), expect.anything(), expect.anything(),
        [expect.objectContaining({ tool: 'text', point: { x: 180, y: 180 }, text: '第一行\n第二行' })],
        expect.anything(),
      )
    } finally {
      wrapper.unmount()
    }
  })

  it('副屏第一次单击即按点击处吸附，无需预先移动光标', async () => {
    const finish = vi.fn()
    const bridge: DesktopOverlayBridge = {
      getSession: async () => ({
        sessionId: 'demo', displayIndex: 1, targetMode: 'free', x: 1512, y: 0,
        width: 1280, height: 800, pixelWidth: 1280, pixelHeight: 800, scale: 1,
        cursorX: -400, cursorY: 12, isCursorDisplay: false,
        windows: [{ x: 160, y: 120, width: 640, height: 432, owner: '测试窗口' }],
        imageUrl: '/sample.png', permissions: { screen: true, accessibility: false, platform: 'macos' },
      }),
      finish, hitElement: vi.fn(), copyText: vi.fn(), ocr: vi.fn(), cancel: vi.fn(), openPermissionSettings: vi.fn(),
    }
    const wrapper = mount(ScreenshotOverlay, { props: { mode: 'desktop', desktopBridge: bridge } })
    try {
      await flushPromises()
      const canvas = wrapper.get('.wao-shot-canvas')
      for (const type of ['pointerdown', 'pointerup']) {
        canvas.element.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: 200, clientY: 180 }))
      }
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F3' }))
      await flushPromises()
      expect(finish).toHaveBeenCalledWith(expect.objectContaining({
        action: 'pin', displayIndex: 1, screenX: 160, screenY: 120, width: 640, height: 432,
      }))
    } finally { wrapper.unmount() }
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

  it('supports Space progressive expand, top boundary pulse, Shift+Space step back and fine drill', async () => {
    localStorage.removeItem('wao-studio-snap')
    const hitElement = vi.fn(async () => ({
      x: 220, y: 180, width: 80, height: 18, role: 'AXStaticText',
      parents: [
        { x: 200, y: 160, width: 280, height: 120, role: 'AXGroup', subrole: 'AXDocumentArticle' },
        { x: 160, y: 100, width: 640, height: 480, role: 'AXScrollArea' },
      ],
    }))
    const bridge: DesktopOverlayBridge = {
      getSession: async () => ({
        sessionId: 'expand', displayIndex: 0, targetMode: 'free', x: 0, y: 0,
        width: 1280, height: 800, pixelWidth: 1280, pixelHeight: 800, scale: 1,
        cursorX: 240, cursorY: 190, isCursorDisplay: true,
        windows: [{ x: 120, y: 60, width: 960, height: 660, owner: 'WAO' }],
        imageUrl: '/sample.png', permissions: { screen: true, accessibility: true, platform: 'macos' },
      }),
      finish: vi.fn(), hitElement, copyText: vi.fn(), ocr: vi.fn(), cancel: vi.fn(), openPermissionSettings: vi.fn(),
    }
    const wrapper = mount(ScreenshotOverlay, { attachTo: document.body, props: { mode: 'desktop', desktopBridge: bridge } })
    try {
      await flushPromises()
      // Move pointer slowly and wait for initial hit + commit.
      const canvas = wrapper.get('.wao-shot-canvas')
      canvas.element.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 240, clientY: 190 }))
      await new Promise(r => setTimeout(r, 90))
      await flushPromises()
      // Press Space with no confirmed selection yet -> grabs coarse view (正文块 280x120).
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true }))
      await flushPromises()
      expect(wrapper.text()).toContain('280 × 120 · 正文块 · 1/4')
      // Expand through scroll area -> window -> screen.
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true }))
      await flushPromises()
      expect(wrapper.text()).toContain('640 × 480 · 滚动区 · 2/4')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true }))
      await flushPromises()
      expect(wrapper.text()).toContain('960 × 660 · WAO · 3/4')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true }))
      await flushPromises()
      expect(wrapper.text()).toContain('1280 × 800 · 全屏 · 4/4')
      expect(wrapper.text()).toContain('已到最外层')
      // Top boundary again stays at fullscreen instead of wrapping.
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true }))
      await flushPromises()
      expect(wrapper.text()).toContain('1280 × 800 · 全屏 · 4/4')
      // Shift+Space walks back down to 1/4 and drills one level into AXStaticText.
      for (let i = 0; i < 3; i++) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', shiftKey: true, cancelable: true }))
        await flushPromises()
      }
      expect(wrapper.text()).toContain('280 × 120 · 正文块 · 1/4')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', shiftKey: true, cancelable: true }))
      await flushPromises()
      expect(wrapper.text()).toContain('80 × 18 · 文本')
      // Pressing Space returns from fine drill to initial coarse block.
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true }))
      await flushPromises()
      expect(wrapper.text()).toContain('280 × 120 · 正文块 · 1/4')
    } finally {
      wrapper.unmount()
    }
  })

  it('preserves annotation absolute coords across expand, resets anchor after resize/arrows, and guards text/toolbar/Shift+Space', async () => {
    localStorage.removeItem('wao-studio-snap')
    const hitElement = vi.fn(async () => ({
      x: 200, y: 160, width: 280, height: 120, role: 'AXGroup',
      parents: [{ x: 160, y: 100, width: 640, height: 480, role: 'AXScrollArea' }],
    }))
    const bridge: DesktopOverlayBridge = {
      getSession: async () => ({
        sessionId: 'annot', displayIndex: 0, targetMode: 'free', x: 0, y: 0,
        width: 1280, height: 800, pixelWidth: 1280, pixelHeight: 800, scale: 1,
        cursorX: 250, cursorY: 200, isCursorDisplay: true,
        windows: [{ x: 120, y: 60, width: 960, height: 660, owner: 'WAO' }],
        imageUrl: '/sample.png', permissions: { screen: true, accessibility: true, platform: 'macos' },
      }),
      finish: vi.fn(), hitElement, copyText: vi.fn(), ocr: vi.fn(), cancel: vi.fn(), openPermissionSettings: vi.fn(),
    }
    const wrapper = mount(ScreenshotOverlay, { attachTo: document.body, props: { mode: 'desktop', desktopBridge: bridge } })
    try {
      await flushPromises()
      // Shift+Space in hover mode must NOT cycle magnifier color format; single Shift keyup DOES.
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', cancelable: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', shiftKey: true, cancelable: true }))
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', cancelable: true }))
      await flushPromises()
      expect(wrapper.find('.wao-shot-toolbar').exists()).toBe(false)

      // Free drag confirms selection and schedules background prefetch.
      const canvas = wrapper.get('.wao-shot-canvas').element
      canvas.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 210, clientY: 170 }))
      canvas.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 390, clientY: 250 }))
      canvas.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 390, clientY: 250 }))
      await new Promise(r => setTimeout(r, 110))
      await flushPromises()
      expect(wrapper.text()).toContain('180 × 80 · 选区 · 1/5')

      // Click Rect tool button via mouse (mousedown.prevent keeps Space from re-clicking it) and draw annotation.
      await wrapper.get('button[aria-label="矩形"]').trigger('click')
      canvas.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 220, clientY: 180 }))
      canvas.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 300, clientY: 230 }))
      canvas.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 300, clientY: 230 }))
      await flushPromises()

      // Switch to text tool and type a Space: selection must NOT expand!
      await wrapper.get('button[aria-label="文字"]').trigger('click')
      canvas.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 230, clientY: 200 }))
      canvas.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 230, clientY: 200 }))
      await flushPromises()
      const textarea = wrapper.get('textarea')
      const spaceInText = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })
      textarea.element.dispatchEvent(spaceInText)
      expect(spaceInText.defaultPrevented).toBe(false)
      await textarea.trigger('keydown', { key: 'Escape' })
      await flushPromises()

      // Expand via Space -> rect annotation keeps exact absolute coords in exported PNG.
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true }))
      await flushPromises()
      expect(wrapper.text()).toContain('280 × 120 · 区块 · 2/5')

      await wrapper.get('button[aria-label="复制"]').trigger('click')
      await flushPromises()
      expect(exportCroppedPngMock).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        { x: 200, y: 160, width: 280, height: 120 },
        [expect.objectContaining({ tool: 'rect', rect: { x: 220, y: 180, width: 80, height: 50 } })],
        expect.anything(),
      )

      // Arrow nudge resets hierarchy anchor index to 0.
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }))
      await flushPromises()
      expect(wrapper.text()).toContain('280 × 120 · 选区')
    } finally {
      wrapper.unmount()
    }
  })

  it('supports disabling auto-hover in size panel and still grabs View immediately with Space', async () => {
    localStorage.removeItem('wao-studio-snap')
    const hitElement = vi.fn(async () => ({
      x: 200, y: 160, width: 260, height: 110, role: 'AXGroup',
      parents: [],
    }))
    const bridge: DesktopOverlayBridge = {
      getSession: async () => ({
        sessionId: 'quiet', displayIndex: 0, targetMode: 'free', x: 0, y: 0,
        width: 1280, height: 800, pixelWidth: 1280, pixelHeight: 800, scale: 1,
        cursorX: 250, cursorY: 200, isCursorDisplay: true,
        windows: [{ x: 120, y: 60, width: 960, height: 660, owner: 'WAO' }],
        imageUrl: '/sample.png', permissions: { screen: true, accessibility: true, platform: 'macos' },
      }),
      finish: vi.fn(), hitElement, copyText: vi.fn(), ocr: vi.fn(), cancel: vi.fn(), openPermissionSettings: vi.fn(),
    }
    const wrapper = mount(ScreenshotOverlay, { attachTo: document.body, props: { mode: 'desktop', desktopBridge: bridge } })
    try {
      await flushPromises()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }))
      await flushPromises()
      const toggle = wrapper.findAll('label').find(l => l.text().includes('悬停自动吸附控件'))!.get('input[type="checkbox"]')
      await toggle.setValue(false)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await flushPromises()
      expect(wrapper.find('.wao-shot-size-badge').exists()).toBe(false)
      // Space still immediately probes and selects the focused block.
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true }))
      await flushPromises()
      expect(wrapper.text()).toContain('260 × 110 · 区块 · 1/3')
    } finally {
      localStorage.removeItem('wao-studio-snap')
      wrapper.unmount()
    }
  })

  it('adds is-inside class and keeps top >= 34px on top-edge or fullscreen selection', async () => {
    localStorage.removeItem('wao-studio-snap')
    const bridge: DesktopOverlayBridge = {
      getSession: async () => ({
        sessionId: 'top', displayIndex: 0, targetMode: 'free', x: 0, y: 0,
        width: 1280, height: 800, pixelWidth: 2560, pixelHeight: 1600, scale: 2,
        cursorX: 900, cursorY: 60, isCursorDisplay: true,
        windows: [{ x: 820, y: 18, width: 410, height: 200, owner: '备忘录' }],
        imageUrl: '/sample.png', permissions: { screen: true, accessibility: false, platform: 'macos' },
      }),
      finish: vi.fn(), hitElement: vi.fn(async () => null), copyText: vi.fn(), ocr: vi.fn(), cancel: vi.fn(), openPermissionSettings: vi.fn(),
    }
    const wrapper = mount(ScreenshotOverlay, { attachTo: document.body, props: { mode: 'desktop', desktopBridge: bridge } })
    try {
      await flushPromises()
      const badge = wrapper.get('.wao-shot-size-badge')
      expect(badge.classes()).toContain('is-inside')
      const top = Number.parseFloat((badge.element as HTMLElement).style.top)
      expect(top).toBeGreaterThanOrEqual(34)
    } finally {
      wrapper.unmount()
    }
  })
})
