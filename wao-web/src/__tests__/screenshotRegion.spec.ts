import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import RegionCapture from '@/components/screenshot/RegionCapture.vue'
import type { DesktopOverlayBridge, RegionRequest, ScreenshotSessionInfo } from '@/utils/screenshot/types'

const session = { sessionId: 'test', displayIndex: 1, width: 1200, height: 900, targetMode: 'return' } as ScreenshotSessionInfo
const rect = { x: 80, y: 100, width: 320, height: 190 }
function setup(region: DesktopOverlayBridge['region']) {
  const bridge = { region, finish: vi.fn() } as unknown as DesktopOverlayBridge
  const wrapper = mount(RegionCapture, { attachTo: document.body, props: { mode: 'gif', rect, session, bridge } })
  return { wrapper, bridge }
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('finishes a capped recording once and keeps the preview after a failed delivery', async () => {
  const region = vi.fn(async ({ action }: RegionRequest) => {
    if (action === 'frame') return new Uint8Array([1]).buffer
    if (action === 'finish') return new TextEncoder().encode('GIF89a').buffer
    return new ArrayBuffer(0)
  })
  const url = { createObjectURL: vi.fn(() => 'blob:gif'), revokeObjectURL: vi.fn() }
  vi.stubGlobal('URL', url)
  const { wrapper, bridge } = setup(region)
  try {
    await wrapper.get('input[type="checkbox"]').setValue(false)
    await wrapper.get('.start').trigger('click')
    await flushPromises()
    expect(region.mock.calls.map(([arg]) => arg.action)).toEqual(['begin', 'frame', 'finish'])
    expect(region.mock.calls[0]![0]).toMatchObject({ rect, cursor: false, sessionId: 'test', displayIndex: 1 })
    expect(wrapper.get('.preview img').attributes('src')).toBe('blob:gif')
    for (const button of wrapper.findAll('footer button')) {
      const key = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      button.element.dispatchEvent(key)
      expect(key.defaultPrevented).toBe(false)
    }
    expect(bridge.finish).not.toHaveBeenCalled()
    vi.mocked(bridge.finish).mockRejectedValueOnce(new Error('无法保存'))
    await wrapper.get('footer .primary').trigger('click')
    await vi.waitFor(() => expect(wrapper.text()).toContain('无法保存'))
    expect(bridge.finish).toHaveBeenCalledWith(expect.objectContaining({ action: 'return', pngBase64: 'R0lGODlh' }))
    expect(wrapper.find('.preview').exists()).toBe(true)
  } finally {
    wrapper.unmount()
    expect(url.revokeObjectURL).toHaveBeenCalledWith('blob:gif')
  }
})

it('releases a running region after frame failure and allows another attempt', async () => {
  const region = vi.fn(async ({ action }: RegionRequest) => {
    if (action === 'frame') throw new Error('录屏权限已关闭')
    return new ArrayBuffer(0)
  })
  const { wrapper, bridge } = setup(region)
  try {
    for (const control of wrapper.findAll('button, input')) {
      const key = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      control.element.dispatchEvent(key)
      expect(key.defaultPrevented).toBe(false)
    }
    expect(region).not.toHaveBeenCalled()
    await wrapper.get('.start').trigger('click')
    await flushPromises()
    expect(region.mock.calls.map(([arg]) => arg.action)).toEqual(['begin', 'frame', 'discard'])
    expect(wrapper.get('[role="alert"]').text()).toContain('录屏权限已关闭')
    expect(wrapper.find('.start').exists()).toBe(true)
    expect(bridge.finish).not.toHaveBeenCalled()
  } finally { wrapper.unmount() }
})

it('cancels while a native frame is pending without saving or starting another frame', async () => {
  let release!: (b: ArrayBuffer) => void
  const pending = new Promise<ArrayBuffer>(resolve => { release = resolve })
  const region = vi.fn(async ({ action }: RegionRequest) => action === 'frame' ? pending : new ArrayBuffer(0))
  const { wrapper, bridge } = setup(region)
  try {
    await wrapper.get('.start').trigger('click')
    await flushPromises()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    release(new ArrayBuffer(0))
    await flushPromises()
    // Whole-session cancellation owns cleanup. Do not restore peer overlays first.
    expect(region.mock.calls.map(([arg]) => arg.action)).toEqual(['begin', 'frame'])
    expect(bridge.finish).not.toHaveBeenCalled()
    expect(wrapper.emitted('cancel')).toHaveLength(1)
  } finally { wrapper.unmount() }
})

it('升级时结束正在录制的 GIF 并等待写入下载目录，失败时保留预览', async () => {
  let release!: (bytes: ArrayBuffer) => void
  const region = vi.fn(async ({ action }: RegionRequest) => {
    if (action === 'frame') return new Promise<ArrayBuffer>(resolve => { release = resolve })
    if (action === 'finish') return new TextEncoder().encode('GIF89a').buffer
    return new ArrayBuffer(0)
  })
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:gif', revokeObjectURL: vi.fn() })
  const { wrapper, bridge } = setup(region)
  try {
    await wrapper.get('.start').trigger('click')
    await flushPromises()
    vi.mocked(bridge.finish).mockRejectedValueOnce(Error('磁盘空间不足'))
    const pending = wrapper.vm.saveForUpgrade()
    release(new ArrayBuffer(0))
    expect(await pending).toBe(false)
    expect(wrapper.find('.preview img').exists()).toBe(true)
    expect(await wrapper.vm.saveForUpgrade()).toBe(true)
    expect(bridge.finish).toHaveBeenCalledWith(expect.objectContaining({ action: 'save', download: true, checkpoint: true }))
    expect(region.mock.calls.map(([arg]) => arg.action)).toEqual(['begin', 'frame', 'finish'])
  } finally { wrapper.unmount() }
})

it('MP4 预览只向聊天附件返回视频，普通图片请求可另存', async () => {
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:mp4', revokeObjectURL:vi.fn() })
  const region = vi.fn(async ({action}:RegionRequest) => {
    if (action === 'frame') return new Uint8Array([1]).buffer
    if (action === 'finish') return new TextEncoder().encode('0000ftypisom').buffer
    return new ArrayBuffer(0)
  })
  const {wrapper,bridge}=setup(region)
  try {
    await wrapper.findAll('input[type="radio"]')[1]!.setValue()
    await wrapper.get('.start').trigger('click')
    await flushPromises()
    expect(region.mock.calls[0]![0].mode).toBe('mp4')
    expect(wrapper.get('video').attributes('src')).toBe('blob:mp4')
    expect(wrapper.get('footer .primary').text()).toBe('另存为…')
    await wrapper.setProps({session:{...session,chatDraft:true}})
    expect(wrapper.get('footer .primary').text()).toBe('完成插入')
    await wrapper.get('footer .primary').trigger('click')
    await vi.waitFor(()=>expect(bridge.finish).toHaveBeenCalledWith(expect.objectContaining({action:'return'})))
  } finally {wrapper.unmount()}
})
