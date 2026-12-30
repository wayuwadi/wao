import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import AppIconPreference from '@/components/settings/AppIconPreference.vue'
import {
  APP_ICON_MAX_FILE_BYTES,
  APP_ICON_PRESETS,
  APP_ICON_STORAGE_KEY,
  initAppIcon,
  resetAppIconStateForTest,
  useAppIcon,
  validateCustomIconFile,
  type WaoAppIconBridge,
} from '@/utils/appIcon'
import { searchSettings, settingsDestination } from '@/utils/settingsNavigation'

function installCanvasMock() {
  const createdSizes: Array<{ width: number; height: number }> = []
  const origGetContext = HTMLCanvasElement.prototype.getContext
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL

  const mockCtx = {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    clip: vi.fn(),
    fill: vi.fn(),
    fillRect: vi.fn(),
    stroke: vi.fn(),
    scale: vi.fn(),
    translate: vi.fn(),
    drawImage: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'round',
    lineCap: 'round',
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    globalCompositeOperation: 'source-over',
  }

  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
    type: string,
  ) {
    if (type === '2d') {
      createdSizes.push({ width: this.width, height: this.height })
      return mockCtx as unknown as CanvasRenderingContext2D
    }
    return origGetContext.call(this, type as '2d')
  })

  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return `data:image/png;base64,MOCKPNG_${this.width}x${this.height}`
  })

  return {
    createdSizes,
    mockCtx,
    restore() {
      vi.mocked(HTMLCanvasElement.prototype.getContext).mockRestore()
      vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockRestore()
      void origToDataURL
    },
  }
}

describe('WAO 应用图标预设与自定义（app-icon-v1）', () => {
  let canvasMock: ReturnType<typeof installCanvasMock>

  beforeEach(() => {
    localStorage.clear()
    document.head.innerHTML =
      '<link rel="icon" type="image/png" sizes="64x64" href="/brand/wao-soft-loop-64-v4.png">' +
      '<link rel="icon" type="image/svg+xml" sizes="any" href="/brand/wao-soft-loop-small-v4.svg">'
    delete window.waoAppIcon
    resetAppIconStateForTest()
    canvasMock = installCanvasMock()
  })

  afterEach(() => {
    canvasMock.restore()
    delete window.waoAppIcon
    vi.restoreAllMocks()
  })

  it('支持 5 款内置预设通过 < / > 按钮与键盘 ArrowLeft / ArrowRight 循环切换', async () => {
    const wrapper = mount(AppIconPreference)
    expect(APP_ICON_PRESETS.map((p) => p.id)).toEqual([
      'classic',
      'indigo',
      'obsidian',
      'aurora',
      'ink',
    ])
    expect(wrapper.get('.preset-name').text()).toBe('经典白底蓝标')

    const nextBtn = wrapper.get('button[aria-label="下一个预设"]')
    const prevBtn = wrapper.get('button[aria-label="上一个预设"]')
    const stage = wrapper.get('.icon-stage')

    await nextBtn.trigger('click')
    await flushPromises()
    expect(wrapper.get('.preset-name').text()).toBe('品牌蓝底白标')

    await stage.trigger('keydown', { key: 'ArrowRight' })
    await flushPromises()
    expect(wrapper.get('.preset-name').text()).toBe('暗黑极客夜幕')

    await stage.trigger('keydown', { key: 'ArrowRight' })
    await flushPromises()
    expect(wrapper.get('.preset-name').text()).toBe('柔彩极光')

    await stage.trigger('keydown', { key: 'ArrowRight' })
    await flushPromises()
    expect(wrapper.get('.preset-name').text()).toBe('纸墨极简')

    // 循环回到 classic
    await nextBtn.trigger('click')
    await flushPromises()
    expect(wrapper.get('.preset-name').text()).toBe('经典白底蓝标')

    // 反向循环到 ink
    await stage.trigger('keydown', { key: 'ArrowLeft' })
    await flushPromises()
    expect(wrapper.get('.preset-name').text()).toBe('纸墨极简')

    await prevBtn.trigger('click')
    await flushPromises()
    expect(wrapper.get('.preset-name').text()).toBe('柔彩极光')
    wrapper.unmount()
  })

  it('切换非 classic 预设时离屏 Canvas 生成 64x64 Favicon 与 512x512 纯 base64 推送至 window.waoAppIcon，切回 classic 调用 resetIcon', async () => {
    const bridge: WaoAppIconBridge = {
      applyIcon: vi.fn().mockResolvedValue({ applied: true }),
      resetIcon: vi.fn().mockResolvedValue(undefined),
      getPersistedIcon: vi.fn().mockResolvedValue({
        mode: 'preset',
        presetId: 'classic',
        hasCustomFile: false,
      }),
    }
    window.waoAppIcon = bridge

    const { selectPreset } = useAppIcon()
    await selectPreset('indigo')

    // Favicon 已更新且清除冲突的 SVG <link rel="icon">
    const links = document.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')
    expect(links).toHaveLength(1)
    expect(links[0]!.href).toContain('data:image/png;base64,MOCKPNG_64x64')

    // 推送 512x512 纯 base64（不含 data:image/png;base64, 前缀）
    expect(bridge.applyIcon).toHaveBeenCalledTimes(1)
    const payload = vi.mocked(bridge.applyIcon).mock.calls[0]![0]
    expect(payload.mode).toBe('preset')
    expect(payload.presetId).toBe('indigo')
    expect(payload.pngBase64).toBe('MOCKPNG_512x512')
    expect(payload.pngBase64?.startsWith('data:')).toBe(false)

    // 切回 classic 调用 resetIcon()
    await selectPreset('classic')
    expect(bridge.resetIcon).toHaveBeenCalledTimes(1)

    // 兼容仅有 applyIcon 无 resetIcon 的桥接实现
    window.waoAppIcon = {
      applyIcon: vi.fn().mockResolvedValue({ applied: true }),
      getPersistedIcon: bridge.getPersistedIcon,
    } as unknown as WaoAppIconBridge
    await selectPreset('classic')
    expect(window.waoAppIcon.applyIcon).toHaveBeenCalledWith({
      mode: 'preset',
      presetId: 'classic',
      pngBase64: null,
    })
  })

  it('校验非图片、超过 5MB 与损坏图片，给予温和提示且不破坏当前图标', async () => {
    const { selectPreset, uploadCustomFile, presetId, mode, errorMessage } = useAppIcon()
    await selectPreset('aurora')

    // 非图片
    const txtFile = new File(['hello'], 'notes.txt', { type: 'text/plain' })
    expect(validateCustomIconFile(txtFile)).toContain('PNG / JPG / WebP')
    expect(await uploadCustomFile(txtFile)).toBe(false)
    expect(errorMessage.value).toContain('PNG / JPG / WebP')
    expect(mode.value).toBe('preset')
    expect(presetId.value).toBe('aurora')

    // 超过 5MB
    const bigFile = new File([new Uint8Array(16)], 'huge.png', { type: 'image/png' })
    Object.defineProperty(bigFile, 'size', { value: APP_ICON_MAX_FILE_BYTES + 1 })
    expect(await uploadCustomFile(bigFile)).toBe(false)
    expect(errorMessage.value).toContain('5MB')
    expect(mode.value).toBe('preset')
    expect(presetId.value).toBe('aurora')

    // 损坏图片（Image onerror）
    const origImage = globalThis.Image
    class BrokenImage {
      onerror: (() => void) | null = null
      onload: (() => void) | null = null
      set src(_value: string) {
        queueMicrotask(() => this.onerror?.())
      }
    }
    vi.stubGlobal('Image', BrokenImage)
    try {
      const brokenPng = new File(['not-a-png'], 'broken.png', { type: 'image/png' })
      expect(await uploadCustomFile(brokenPng)).toBe(false)
      expect(errorMessage.value).toContain('损坏')
      expect(mode.value).toBe('preset')
      expect(presetId.value).toBe('aurora')
    } finally {
      vi.stubGlobal('Image', origImage)
    }
  })

  it('上传合法自定义图片后居中裁切渲染 64x64/512x512、推送桥接并支持一键移除回退', async () => {
    const bridge: WaoAppIconBridge = {
      applyIcon: vi.fn().mockResolvedValue({ applied: true }),
      resetIcon: vi.fn().mockResolvedValue(undefined),
      getPersistedIcon: vi.fn().mockResolvedValue({
        mode: 'custom',
        presetId: 'obsidian',
        hasCustomFile: true,
      }),
    }
    window.waoAppIcon = bridge

    const origImage = globalThis.Image
    class ValidImage {
      naturalWidth = 800
      naturalHeight = 600
      width = 800
      height = 600
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_value: string) {
        queueMicrotask(() => this.onload?.())
      }
    }
    vi.stubGlobal('Image', ValidImage)

    try {
      const wrapper = mount(AppIconPreference)
      const { selectPreset, uploadCustomFile } = useAppIcon()
      await selectPreset('obsidian')
      vi.mocked(bridge.applyIcon).mockClear()

      const validPng = new File(['png-bytes'], 'custom-logo.png', { type: 'image/png' })
      expect(await uploadCustomFile(validPng)).toBe(true)
      await flushPromises()

      expect(wrapper.get('.preset-name').text()).toBe('自定义图标')
      expect(wrapper.text()).toContain('移除自定义图标')
      expect(bridge.applyIcon).toHaveBeenCalledWith({
        mode: 'custom',
        presetId: 'obsidian',
        pngBase64: 'MOCKPNG_512x512',
      })

      // 1:1 居中裁切检查（800x600 -> sx=100, sy=0, sw=600, sh=600）
      expect(canvasMock.mockCtx.drawImage).toHaveBeenCalledWith(
        expect.anything(),
        100,
        0,
        600,
        600,
        expect.any(Number),
        expect.any(Number),
        expect.any(Number),
        expect.any(Number),
      )

      // 点击「移除自定义图标」回退到当前选中的 obsidian 预设
      const removeBtn = wrapper
        .findAll('button')
        .find((b) => b.text().includes('移除自定义图标'))!
      await removeBtn.trigger('click')
      await flushPromises()
      expect(wrapper.get('.preset-name').text()).toBe('暗黑极客夜幕')
      expect(wrapper.text()).not.toContain('移除自定义图标')
      wrapper.unmount()
    } finally {
      vi.stubGlobal('Image', origImage)
    }
  })

  it('启动初始化从 localStorage 恢复图标并刷新 Favicon，桌面桥接存在时按需对齐', async () => {
    localStorage.setItem(
      APP_ICON_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        mode: 'preset',
        presetId: 'ink',
      }),
    )

    await initAppIcon()
    const state = useAppIcon()
    expect(state.mode.value).toBe('preset')
    expect(state.presetId.value).toBe('ink')
    expect(document.head.querySelector<HTMLLinkElement>('link[rel="icon"]')?.href).toContain(
      'data:image/png;base64,MOCKPNG_64x64',
    )

    // 若 Mac 桥接持久化为 aurora，则静默对齐
    window.waoAppIcon = {
      applyIcon: vi.fn().mockResolvedValue({ applied: true }),
      resetIcon: vi.fn().mockResolvedValue(undefined),
      getPersistedIcon: vi.fn().mockResolvedValue({
        mode: 'preset',
        presetId: 'aurora',
        hasCustomFile: false,
      }),
    }
    await initAppIcon()
    expect(state.presetId.value).toBe('aurora')
  })

  it('在 settingsNavigation 中可通过 应用图标 / icon / dock / favicon 检索定位到通用区', () => {
    for (const query of ['应用图标', 'icon', 'dock', 'favicon']) {
      const results = searchSettings(query)
      expect(results.some((item) => item.id === 'app-icon')).toBe(true)
    }
    expect(settingsDestination('app-icon')).toEqual({ tab: 'common', target: 'app-icon' })
  })
})
