import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ChatImageViewer, { type ChatPhoto } from '@/components/chat/ChatImageViewer.vue'
import {
  buildPreviewTransform,
  clampPreviewPan,
  computeRotatedFitScale,
  isQuarterTurn,
  normalizeRotation,
  stepRotation,
} from '@/utils/imagePreviewTransform'
import { useConversations } from '@/stores/conversations'
import * as imageClipboard from '@/utils/imageClipboard'

const wrappers: VueWrapper[] = []

function defineMetrics(el: Element, props: Record<string, number>) {
  for (const [key, value] of Object.entries(props)) {
    Object.defineProperty(el, key, { value, configurable: true })
  }
}

function parseTransform(transform: string) {
  const translate = /translate\(([-.\d]+)px,\s*([-.\d]+)px\)/.exec(transform)
  const scale = /scale\(([-.\d]+)\)/.exec(transform)
  const rotate = /rotate\(([-.\d]+)deg\)/.exec(transform)
  return {
    x: translate ? Number(translate[1]) : 0,
    y: translate ? Number(translate[2]) : 0,
    scale: scale ? Number(scale[1]) : 1,
    rotate: rotate ? Number(rotate[1]) : 0,
  }
}

const sampleImages: ChatPhoto[] = [
  { source: '/api/conversations/r/files/1', fileName: '第一张.png', seq: 1, idx: 0 },
  { source: '/api/conversations/r/files/2', fileName: '第二张.png', seq: 2, idx: 0 },
]

function mountViewer(options: { images?: ChatPhoto[]; initial?: string | File } = {}) {
  const images = options.images ?? sampleImages
  const initial = options.initial ?? images[0]!.source
  const wrapper = mount(ChatImageViewer, {
    props: {
      images,
      initial,
      older: false,
      newer: false,
      loadPage: async () => false,
    },
    attachTo: document.body,
  })
  wrappers.push(wrapper)
  const dialog = document.querySelector<HTMLDialogElement>('dialog.chat-photo')!
  return { wrapper, dialog }
}

beforeEach(() => {
  setActivePinia(createPinia())
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  vi.restoreAllMocks()
})

afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount())
  document.body.innerHTML = ''
})

describe('imagePreviewTransform', () => {
  it('规范化旋转角度并支持连续四次旋转归零', () => {
    expect(normalizeRotation(0)).toBe(0)
    expect(normalizeRotation(90)).toBe(90)
    expect(normalizeRotation(-90)).toBe(270)
    expect(normalizeRotation(360)).toBe(0)
    expect(normalizeRotation(-360)).toBe(0)
    expect(normalizeRotation(450)).toBe(90)
    expect(normalizeRotation(Number.NaN)).toBe(0)

    let angle = 0
    for (const expected of [90, 180, 270, 0]) {
      angle = stepRotation(angle, 90)
      expect(angle).toBe(expected)
    }
    for (const expected of [270, 180, 90, 0]) {
      angle = stepRotation(angle, -90)
      expect(angle).toBe(expected)
    }
    expect(isQuarterTurn(0)).toBe(false)
    expect(isQuarterTurn(90)).toBe(true)
    expect(isQuarterTurn(180)).toBe(false)
    expect(isQuarterTurn(270)).toBe(true)
  })

  it('90°/270° 适配按互换宽高计算，且不将小图放大超过原始分辨率', () => {
    expect(
      computeRotatedFitScale({
        rotation: 0,
        baseWidth: 800,
        baseHeight: 400,
        naturalWidth: 1600,
        naturalHeight: 800,
        availableWidth: 968,
        availableHeight: 556,
      }),
    ).toBe(1)

    expect(
      computeRotatedFitScale({
        rotation: 180,
        baseWidth: 800,
        baseHeight: 400,
        naturalWidth: 1600,
        naturalHeight: 800,
        availableWidth: 968,
        availableHeight: 556,
      }),
    ).toBe(1)

    // 横图旋转 90° 后变成竖图，高度 800 需缩到 556 以内。
    expect(
      computeRotatedFitScale({
        rotation: 90,
        baseWidth: 800,
        baseHeight: 400,
        naturalWidth: 1600,
        naturalHeight: 800,
        availableWidth: 968,
        availableHeight: 556,
      }),
    ).toBeCloseTo(556 / 800, 6)

    // 竖图在横屏下原本受高度限制，旋转 90° 后可按原始分辨率上限放大填满宽度。
    expect(
      computeRotatedFitScale({
        rotation: 270,
        baseWidth: 278,
        baseHeight: 556,
        naturalWidth: 800,
        naturalHeight: 1600,
        availableWidth: 968,
        availableHeight: 556,
      }),
    ).toBeCloseTo(968 / 556, 6)

    // 小图不放大超过 naturalWidth/naturalHeight。
    expect(
      computeRotatedFitScale({
        rotation: 90,
        baseWidth: 200,
        baseHeight: 300,
        naturalWidth: 200,
        naturalHeight: 300,
        availableWidth: 968,
        availableHeight: 556,
      }),
    ).toBe(1)

    // 无效尺寸回退为 1。
    expect(
      computeRotatedFitScale({
        rotation: 90,
        baseWidth: 0,
        baseHeight: 300,
        availableWidth: 968,
        availableHeight: 556,
      }),
    ).toBe(1)
  })

  it('平移边界在 90°/270° 时互换视觉宽高', () => {
    const base = { baseWidth: 600, baseHeight: 300, effectiveScale: 2, viewportWidth: 1000, viewportHeight: 700 }
    // 0° 时视觉尺寸为 1200 x 600，maxX = 100, maxY = 0
    expect(clampPreviewPan(200, 200, { ...base, rotation: 0 })).toEqual({ x: 100, y: 0 })
    // 90° 时视觉尺寸互换为 600 x 1200，maxX = 0, maxY = 250
    expect(clampPreviewPan(200, 200, { ...base, rotation: 90 })).toEqual({ x: 0, y: 200 })
    expect(clampPreviewPan(200, 300, { ...base, rotation: 270 })).toEqual({ x: 0, y: 250 })
  })

  it('transform 顺序始终保持 translate -> scale -> rotate', () => {
    expect(buildPreviewTransform({ x: 0, y: 0, scale: 1, fitScale: 1, rotation: 0 })).toBeUndefined()
    expect(
      buildPreviewTransform({
        x: 60,
        y: 30,
        scale: 2,
        fitScale: 0.75,
        rotation: 90,
      }),
    ).toBe('translate(60px, 30px) scale(1.5) rotate(90deg)')
  })
})

describe('ChatImageViewer 旋转交互', () => {
  it('支持工具栏左右旋转 90°、连续旋转归零，且加载失败时禁用旋转按钮', async () => {
    const { dialog } = mountViewer()
    const rotateLeft = dialog.querySelector<HTMLButtonElement>('button.rotate-left')!
    const rotateRight = dialog.querySelector<HTMLButtonElement>('button.rotate-right')!
    const img = () => dialog.querySelector('img')!

    expect(rotateLeft.getAttribute('aria-label')).toBe('向左旋转 90°')
    expect(rotateRight.getAttribute('aria-label')).toBe('向右旋转 90°')
    expect(rotateLeft.title).toContain('向左旋转 90°')
    expect(rotateRight.title).toContain('向右旋转 90°')

    for (const expected of ['90', '180', '270', '0']) {
      rotateRight.click()
      await flushPromises()
      expect(img().dataset.rotation).toBe(expected)
    }

    for (const expected of ['270', '180', '90', '0']) {
      rotateLeft.click()
      await flushPromises()
      expect(img().dataset.rotation).toBe(expected)
    }

    rotateRight.click()
    await flushPromises()
    expect(img().dataset.rotation).toBe('90')
    rotateLeft.click()
    await flushPromises()
    expect(img().dataset.rotation).toBe('0')

    img().dispatchEvent(new Event('error'))
    await flushPromises()
    expect(rotateLeft.disabled).toBe(true)
    expect(rotateRight.disabled).toBe(true)

    dialog.querySelector<HTMLButtonElement>('[role="alert"] button')!.click()
    await flushPromises()
    expect(img().dataset.rotation).toBe('0')
    expect(rotateLeft.disabled).toBe(false)
  })

  it('90°/270° 旋转时正确计算横图缩小与竖图放大适配比例', async () => {
    const { dialog } = mountViewer()
    defineMetrics(dialog, { clientWidth: 1000, clientHeight: 700 })
    const img = dialog.querySelector('img')!
    defineMetrics(img, {
      offsetWidth: 800,
      offsetHeight: 400,
      naturalWidth: 1600,
      naturalHeight: 800,
    })

    dialog.querySelector<HTMLButtonElement>('button.rotate-right')!.click()
    await flushPromises()
    const shrunk = parseTransform(img.style.transform)
    expect(shrunk.rotate).toBe(90)
    expect(shrunk.scale).toBeCloseTo(556 / 800, 5)
    expect(dialog.querySelector('.ratio')?.textContent).toBe('100%')

    // 模拟竖图在横屏下旋转 270° 后按原分辨率放大适配。
    defineMetrics(img, {
      offsetWidth: 278,
      offsetHeight: 556,
      naturalWidth: 800,
      naturalHeight: 1600,
    })
    dialog.querySelector<HTMLButtonElement>('button.rotate-right')!.click()
    await flushPromises()
    expect(parseTransform(img.style.transform).scale).toBe(1)
    dialog.querySelector<HTMLButtonElement>('button.rotate-right')!.click()
    await flushPromises()
    const expanded = parseTransform(img.style.transform)
    expect(expanded.rotate).toBe(270)
    expect(expanded.scale).toBeCloseTo(968 / 556, 5)
  })

  it('任意角度放大后拖拽方向始终与屏幕坐标一致，且按互换宽高限位', async () => {
    const { dialog } = mountViewer()
    defineMetrics(dialog, { clientWidth: 1000, clientHeight: 700 })
    const img = dialog.querySelector('img')!
    defineMetrics(img, {
      offsetWidth: 600,
      offsetHeight: 400,
      naturalWidth: 1800,
      naturalHeight: 1200,
    })

    for (const angle of [0, 90, 180, 270]) {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true }))
      await flushPromises()
      const turns = angle / 90
      for (let i = 0; i < turns; i++) {
        dialog.querySelector<HTMLButtonElement>('button.rotate-right')!.click()
      }
      await flushPromises()
      // 模拟真实点击（pointerdown -> pointerup -> click）放大 2 倍，再放大两次至 3.125 倍，确保 0°/90°/180°/270° 四个方向在 X/Y 轴均有足够平移空间。
      img.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, isPrimary: true, button: 0, clientX: 500, clientY: 350, bubbles: true }))
      img.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, isPrimary: true, button: 0, clientX: 500, clientY: 350, bubbles: true }))
      img.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 500, clientY: 350 }))
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }))
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }))
      await flushPromises()

      img.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, isPrimary: true, button: 0, clientX: 500, clientY: 350, bubbles: true }))
      img.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, isPrimary: true, button: 0, clientX: 560, clientY: 380, bubbles: true }))
      img.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, isPrimary: true, button: 0, clientX: 560, clientY: 380, bubbles: true }))
      await flushPromises()

      const parsed = parseTransform(img.style.transform)
      expect(parsed.rotate).toBe(angle)
      expect(parsed.x).toBe(60)
      expect(parsed.y).toBe(30)
      expect(img.style.transform.indexOf('translate(')).toBeLessThan(img.style.transform.indexOf('scale('))
      if (angle !== 0) {
        expect(img.style.transform.indexOf('scale(')).toBeLessThan(img.style.transform.indexOf('rotate('))
      }
    }

    // 270° 下再次向右下拖超限，确保按互换后的视觉边界限位（maxX 与 maxY 均严格大于 0）。
    img.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, isPrimary: true, button: 0, clientX: 500, clientY: 350, bubbles: true }))
    img.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, isPrimary: true, button: 0, clientX: 1500, clientY: 1500, bubbles: true }))
    img.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, isPrimary: true, button: 0, clientX: 1500, clientY: 1500, bubbles: true }))
    await flushPromises()
    const fitAt270 = 556 / 600
    const effective = 2 * 1.25 * 1.25 * fitAt270
    const expectedMaxX = Math.max(0, (400 * effective - 1000) / 2)
    const expectedMaxY = Math.max(0, (600 * effective - 700) / 2)
    expect(expectedMaxX).toBeGreaterThan(60)
    expect(expectedMaxY).toBeGreaterThan(30)
    const clamped = parseTransform(img.style.transform)
    expect(clamped.x).toBeCloseTo(expectedMaxX, 4)
    expect(clamped.y).toBeCloseTo(expectedMaxY, 4)
  })

  it('单击图片缩放还原保留旋转角度，滚轮/按键缩放、遮罩关闭、复制与右键菜单协同正常', async () => {
    const copy = vi.spyOn(imageClipboard, 'copyOriginalImage').mockResolvedValue()
    const { wrapper, dialog } = mountViewer()
    defineMetrics(dialog, { clientWidth: 1000, clientHeight: 700 })
    const img = dialog.querySelector('img')!
    defineMetrics(img, {
      offsetWidth: 600,
      offsetHeight: 400,
      naturalWidth: 1200,
      naturalHeight: 800,
    })

    // 旋转 90° 后滚轮放大、+/- 缩放，再单击图片放大并单击还原，均保留旋转角度。
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))
    await flushPromises()
    expect(img.dataset.rotation).toBe('90')

    img.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }))
    await flushPromises()
    expect(img.dataset.rotation).toBe('90')
    expect(dialog.querySelector('.ratio')?.textContent).not.toBe('100%')

    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }))
    await flushPromises()
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: '-', bubbles: true }))
    await flushPromises()
    expect(img.dataset.rotation).toBe('90')

    img.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 500, clientY: 350 }))
    await flushPromises()
    expect(dialog.querySelector('.ratio')?.textContent).toBe('100%')
    expect(img.dataset.rotation).toBe('90')

    // 复制按钮协同正常。
    dialog.querySelector<HTMLButtonElement>('button.copy')!.click()
    await flushPromises()
    expect(copy).toHaveBeenCalledWith(sampleImages[0]!.source)

    // 右键菜单首项为复制图片，且不再包含旋转项；底部工具栏仍可正常旋转。
    img.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await flushPromises()
    const labels = [...dialog.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].map((el) => el.getAttribute('aria-label'))
    expect(labels).toEqual(['复制图片', '定位到原消息', '适应窗口', '保存图片'])
    expect(labels).not.toContain('向左旋转 90°')
    expect(labels).not.toContain('向右旋转 90°')
    const firstMenuItem = dialog.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="复制图片"]')!
    expect(document.activeElement).toBe(firstMenuItem)
    // 菜单打开时焦点在菜单内，按 r 不应误旋转。
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))
    await flushPromises()
    expect(img.dataset.rotation).toBe('90')
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    dialog.querySelector<HTMLButtonElement>('button.rotate-right')!.click()
    await flushPromises()
    expect(img.dataset.rotation).toBe('180')

    // 点击遮罩关闭。
    dialog.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('重置、快捷键 0、切图与重新打开均自动重置为 0°；忽略 Ctrl/Cmd+R 与输入法组合', async () => {
    const { wrapper, dialog } = mountViewer()
    const img = () => dialog.querySelector('img')!

    const fire = (init: KeyboardEventInit) => {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
      dialog.dispatchEvent(event)
      return event
    }

    // 忽略 Ctrl+R / Meta+R 与中文输入法组合态。
    expect(fire({ key: 'r', ctrlKey: true }).defaultPrevented).toBe(false)
    expect(fire({ key: 'r', metaKey: true }).defaultPrevented).toBe(false)
    expect(fire({ key: 'r', isComposing: true }).defaultPrevented).toBe(false)
    expect(img().dataset.rotation).toBe('0')

    // 快捷键 r / Shift+R / l / [ / ]。
    fire({ key: 'r' }); await flushPromises()
    expect(img().dataset.rotation).toBe('90')
    fire({ key: 'R', shiftKey: true }); await flushPromises()
    expect(img().dataset.rotation).toBe('0')
    fire({ key: 'l' }); await flushPromises()
    expect(img().dataset.rotation).toBe('270')
    fire({ key: ']' }); await flushPromises()
    expect(img().dataset.rotation).toBe('0')
    fire({ key: '[' }); await flushPromises()
    expect(img().dataset.rotation).toBe('270')

    // 点击适应窗口/重置按钮归零。
    dialog.querySelector<HTMLButtonElement>('button.ratio')!.click()
    await flushPromises()
    expect(img().dataset.rotation).toBe('0')

    // 快捷键 0 归零。
    fire({ key: 'r' }); await flushPromises()
    expect(img().dataset.rotation).toBe('90')
    fire({ key: '0' }); await flushPromises()
    expect(img().dataset.rotation).toBe('0')

    // 切图归零。
    fire({ key: 'r' }); await flushPromises()
    expect(img().dataset.rotation).toBe('90')
    dialog.querySelector<HTMLButtonElement>('[aria-label="下一张图片"]')!.click()
    await flushPromises()
    expect(img().alt).toBe('第二张.png')
    expect(img().dataset.rotation).toBe('0')

    fire({ key: 'l' }); await flushPromises()
    expect(img().dataset.rotation).toBe('270')
    fire({ key: 'ArrowLeft' }); await flushPromises()
    expect(img().alt).toBe('第一张.png')
    expect(img().dataset.rotation).toBe('0')

    // 卸载重新挂载归零。
    fire({ key: 'r' }); await flushPromises()
    expect(img().dataset.rotation).toBe('90')
    wrapper.unmount()
    const reopened = mountViewer()
    await flushPromises()
    expect(reopened.dialog.querySelector('img')!.dataset.rotation).toBe('0')
  })
})

describe('ChatImageViewer 复制防回归', () => {
  it('缓存命中返回 blob: URL 时底部按钮、右键菜单与 Cmd+C 仍传递规范原图路径', async () => {
    const canonical = '/api/conversations/0123456789abcdef0123456789abcdef/files/20'
    const store = useConversations()
    vi.spyOn(store, 'resolveChatImage').mockReturnValue('blob:tauri://localhost/cached-20')
    const copy = vi.spyOn(imageClipboard, 'copyOriginalImage').mockResolvedValue()

    const { dialog } = mountViewer({
      images: [{ source: canonical, fileName: '高分截图.png', seq: 20, idx: 0 }],
      initial: canonical,
    })
    await flushPromises()
    const img = dialog.querySelector('img')!
    expect(img.getAttribute('src')).toBe('blob:tauri://localhost/cached-20')
    expect(img.dataset.originalSrc).toBe(canonical)

    dialog.querySelector<HTMLButtonElement>('button.copy')!.click()
    await flushPromises()
    expect(copy).toHaveBeenLastCalledWith(canonical)

    img.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await flushPromises()
    dialog.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="复制图片"]')!.click()
    await flushPromises()
    expect(copy).toHaveBeenLastCalledWith(canonical)

    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true, cancelable: true }))
    await flushPromises()
    expect(copy).toHaveBeenCalledTimes(3)
    expect(copy).toHaveBeenLastCalledWith(canonical)
    expect(copy.mock.calls.every((call) => call[0] === canonical)).toBe(true)
  })

  it('预览本地待发送 File 时传递原始 File 对象而非 blob: URL', async () => {
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'draft.png', { type: 'image/png' })
    const origCreate = URL.createObjectURL
    const origRevoke = URL.revokeObjectURL
    URL.createObjectURL = vi.fn(() => 'blob:tauri://localhost/draft-file')
    URL.revokeObjectURL = vi.fn()
    const copy = vi.spyOn(imageClipboard, 'copyOriginalImage').mockResolvedValue()
    try {
      const { dialog } = mountViewer({
        images: [{ source: file, fileName: 'draft.png', idx: 0 }],
        initial: file,
      })
      await flushPromises()
      dialog.querySelector<HTMLButtonElement>('button.copy')!.click()
      await flushPromises()
      expect(copy).toHaveBeenCalledExactlyOnceWith(file)
    } finally {
      URL.createObjectURL = origCreate
      URL.revokeObjectURL = origRevoke
    }
  })

  it('底层抛出 TypeError: Load failed 时显示清晰中文提示而非英文 Load failed', async () => {
    vi.spyOn(imageClipboard, 'copyOriginalImage').mockRejectedValueOnce(new TypeError('Load failed'))
    const { dialog } = mountViewer()
    await flushPromises()
    dialog.querySelector<HTMLButtonElement>('button.copy')!.click()
    await flushPromises()
    expect(dialog.querySelector('.notice')?.textContent).toBe('原图读取失败，请检查网络后重试')
    expect(dialog.textContent).not.toContain('Load failed')
  })
})
