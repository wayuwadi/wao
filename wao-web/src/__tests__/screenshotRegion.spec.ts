import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import RegionCapture from '@/components/screenshot/RegionCapture.vue'
import { ScrollCapture } from '@/utils/screenshot/scrollCapture'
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

async function scrollSetup(states: ('added' | 'still' | 'lost')[], failure?: string) {
  vi.spyOn(ScrollCapture.prototype, 'drawPreview').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(ScrollCapture.prototype, 'add').mockImplementation(async function (this: ScrollCapture) {
    const state = states.shift() ?? 'still'
    if (state === 'added') {
      this.width = 640 + this.count++ * 200
      this.height = 380
    }
    return state
  })
  vi.spyOn(ScrollCapture.prototype, 'finish').mockResolvedValue(new Blob(['sample']))
  const region = vi.fn(async ({ action }: RegionRequest) => {
    if (action === 'scroll' && failure) throw Error(failure)
    return new ArrayBuffer(0)
  })
  const bridge = { region, finish: vi.fn(), openPermissionSettings: vi.fn() } as unknown as DesktopOverlayBridge
  const wrapper = mount(RegionCapture, { props: { mode: 'scroll', rect, session, bridge } })
  const actions = () => region.mock.calls.map(([arg]) => arg.action)
  const click = async (name: string) => {
    await wrapper.findAll('button').find(btn => btn.text() === name)!.trigger('click')
    await flushPromises()
    if (name === '自动滚动' && actions().length === 1) {
      expect(actions()).toEqual(['begin'])
      await vi.advanceTimersByTimeAsync(220)
    }
  }
  return { wrapper, bridge, region, actions, click }
}

it('横向自动滚动先取首帧，暂停不发事件，继续后等待页面更新，到边缘停止并保留正确宽度', async () => {
  const { wrapper, bridge, region, actions, click } = await scrollSetup(['added', 'still', 'added'])
  try {
    await click('横向滚动')
    await click('自动滚动')
    expect(actions()).toEqual(['begin', 'frame', 'scroll'])
    expect(region.mock.calls[0]![0].axis).toBe('horizontal')
    await click('暂停自动滚动')
    await vi.advanceTimersByTimeAsync(1200)
    expect(actions()).toEqual(['begin', 'frame', 'scroll'])
    await click('继续自动滚动')
    await vi.advanceTimersByTimeAsync(2000)
    expect(actions().filter(a => a === 'scroll')).toHaveLength(2)
    expect(wrapper.text()).toContain('已到边缘')
    await click('完成')
    await vi.advanceTimersByTimeAsync(300)
    await flushPromises()
    expect(actions().slice(-1)).toEqual(['finish'])
    await click('完成插入')
    await vi.waitFor(() => expect(bridge.finish).toHaveBeenCalledWith(expect.objectContaining({ width: 420, height: 190 })))
  } finally { wrapper.unmount(); vi.useRealTimers() }
})

it('已接上首段后才提示回滚，连续失败时不追加滚轮事件，可回到上次位置继续', async () => {
  const { wrapper, actions, click } = await scrollSetup(['added', 'added', 'lost', 'lost', 'lost', 'still', 'added'])
  try {
    await click('自动滚动')
    await vi.advanceTimersByTimeAsync(640)
    expect(wrapper.text()).toContain('正在对齐')
    await vi.advanceTimersByTimeAsync(600)
    expect(wrapper.text()).toContain('请回滚')
    await vi.advanceTimersByTimeAsync(300)
    expect(actions().filter(a => a === 'scroll')).toHaveLength(2)
    expect(wrapper.text()).toContain('1040 × 380')
    await click('取消')
    await vi.advanceTimersByTimeAsync(200)
    expect(wrapper.emitted('cancel')).toHaveLength(1)
  } finally { wrapper.unmount(); vi.useRealTimers() }
})

it('未授权自动滚动时保留首屏和手动入口，打开设置后暂停采集', async () => {
  const { wrapper, bridge, actions, click } = await scrollSetup(['added'], '自动滚动需要辅助功能权限')
  try {
    await click('自动滚动')
    expect(wrapper.text()).toContain('辅助功能')
    await click('打开设置')
    expect(bridge.openPermissionSettings).toHaveBeenCalledWith('accessibility')
    await vi.advanceTimersByTimeAsync(700)
    expect(actions()).toEqual(['begin', 'frame', 'scroll'])
    await click('完成')
    await vi.advanceTimersByTimeAsync(200)
    expect(actions()).toEqual(['begin', 'frame', 'scroll', 'finish'])
  } finally { wrapper.unmount(); vi.useRealTimers() }
})

it('手动截图尚未滚动时，局部变化不会弹出对齐失败提示，也不发送滚轮事件', async () => {
  const { wrapper, click, actions } = await scrollSetup(['added', 'lost', 'lost', 'lost', 'lost', 'still'])
  try {
    await click('手动滚动')
    await vi.advanceTimersByTimeAsync(420)
    expect(wrapper.text()).toContain('在选区内向下滚动')
    expect(wrapper.text()).not.toMatch(/对齐|回滚/)
    expect(actions()).not.toContain('scroll')
    await click('完成')
    await vi.advanceTimersByTimeAsync(200)
    expect(wrapper.text()).toContain('仅保留首屏')
  } finally { wrapper.unmount(); vi.useRealTimers() }
})

it('自动滚动遇到首屏重叠不明时不再推动页面，也不要求回滚', async () => {
  const { wrapper, click, actions } = await scrollSetup(['added', 'lost', 'lost', 'lost', 'lost'])
  try {
    await click('自动滚动')
    await vi.advanceTimersByTimeAsync(1350)
    expect(wrapper.text()).toContain('等待首段画面稳定')
    await vi.advanceTimersByTimeAsync(2700)
    expect(actions().filter(a => a === 'scroll')).toHaveLength(1)
    expect(wrapper.text()).toContain('请手动小幅滚动')
    expect(wrapper.text()).not.toMatch(/对齐|回滚/)
  } finally { wrapper.unmount(); vi.useRealTimers() }
})

it('首屏变化与静止交替时不会无限等待或重复滚动', async () => {
  const { wrapper, click, actions } = await scrollSetup(['added', 'lost', 'still', 'lost', 'still', 'lost', 'still', 'lost', 'still', 'lost'])
  try {
    await click('自动滚动')
    await vi.advanceTimersByTimeAsync(4200)
    expect(actions().filter(a => a === 'scroll')).toHaveLength(1)
    expect(wrapper.text()).toContain('请手动小幅滚动')
    expect(wrapper.text()).not.toMatch(/对齐|回滚/)
  } finally { wrapper.unmount(); vi.useRealTimers() }
})

it('首步未生效时只尝试一次备用方式，首段接上后沿用有效方式', async () => {
  const { wrapper, click, region } = await scrollSetup(['added', 'still', 'still', 'still', 'still', 'still', 'added'])
  try {
    const modes = () => region.mock.calls.filter(([a]) => a.action === 'scroll').map(([a]) => a.alternateScroll)
    await click('自动滚动')
    await vi.advanceTimersByTimeAsync(1450)
    expect(modes()).toEqual([false])
    await vi.advanceTimersByTimeAsync(400)
    expect(modes()).toEqual([false, true, true])
    await vi.advanceTimersByTimeAsync(1350)
    expect(modes()).toEqual([false, true, true])
    expect(wrapper.text()).toContain('已到边缘')
  } finally { wrapper.unmount(); vi.useRealTimers() }
})

it('两种方式都未推动页面时不重发滚轮，保留自动模式和手动操作', async () => {
  const { wrapper, actions, click } = await scrollSetup(['added'])
  try {
    await click('自动滚动')
    await vi.advanceTimersByTimeAsync(4200)
    expect(actions().filter(a => a === 'scroll')).toHaveLength(2)
    expect(wrapper.text()).toContain('页面未移动')
    expect(wrapper.text()).toContain('暂停自动滚动')
    expect(wrapper.text()).not.toContain('回滚')
  } finally { wrapper.unmount(); vi.useRealTimers() }
})

it('首屏动画持续超过一秒后才出现有效位移，保持自动模式且不跳过正文', async () => {
  const { wrapper, actions, click } = await scrollSetup(['added', 'lost', 'lost', 'lost', 'lost', 'lost', 'added'])
  try {
    await click('自动滚动')
    await vi.advanceTimersByTimeAsync(1600)
    expect(actions().filter(a => a === 'scroll')).toHaveLength(1)
    expect(wrapper.text()).toContain('等待首段画面稳定')
    await vi.advanceTimersByTimeAsync(300)
    expect(actions().filter(a => a === 'scroll')).toHaveLength(2)
    expect(wrapper.text()).toContain('暂停自动滚动')
    expect(wrapper.text()).toContain('840 × 380')
  } finally { wrapper.unmount(); vi.useRealTimers() }
})

it.each(['still', 'lost'] as const)('首段持续 %s 后出现有效位移，无需再次点击即可继续自动滚动', async state => {
  const states: ('added' | 'still' | 'lost')[] = ['added', ...Array(15).fill(state), 'added']
  const { wrapper, actions, click } = await scrollSetup(states)
  try {
    await click('自动滚动')
    await vi.advanceTimersByTimeAsync(4520)
    const attempts = state === 'still' ? 2 : 1
    expect(actions().filter(a => a === 'scroll')).toHaveLength(attempts)
    expect(wrapper.text()).toContain('自动继续')
    await click('暂停自动滚动')
    await vi.advanceTimersByTimeAsync(1000)
    expect(states).toEqual(['added'])
    await click('继续自动滚动')
    await vi.advanceTimersByTimeAsync(300)
    expect(actions().filter(a => a === 'scroll')).toHaveLength(attempts + 1)
    expect(wrapper.text()).toContain('840 × 380')
  } finally { wrapper.unmount(); vi.useRealTimers() }
})

it('等待首段时切回手动后，后续拼接不会自动滚动', async () => {
  const { wrapper, actions, click } = await scrollSetup(['added', ...Array(11).fill('still'), 'added'])
  try {
    await click('自动滚动')
    await vi.advanceTimersByTimeAsync(3400)
    await click('手动滚动')
    await vi.advanceTimersByTimeAsync(600)
    expect(wrapper.text()).toContain('840 × 380')
    expect(actions().filter(a => a === 'scroll')).toHaveLength(2)
  } finally { wrapper.unmount(); vi.useRealTimers() }
})

it('原窗口失效后保留已采内容，不再显示无法生效的自动滚动按钮', async () => {
  const { wrapper, actions, click } = await scrollSetup(['added'], '目标窗口变化，请重新框选')
  try {
    await click('自动滚动')
    await vi.advanceTimersByTimeAsync(800)
    expect(wrapper.text()).toContain('目标窗口变化')
    expect(wrapper.text()).not.toContain('自动滚动')
    expect(wrapper.text()).toContain('640 × 380')
    expect(actions().filter(a => a === 'scroll')).toHaveLength(1)
    expect(actions()).not.toContain('finish')
  } finally { wrapper.unmount(); vi.useRealTimers() }
})

it('RegionCapture 运行与预览期间按 Space 不会误干预采集或取消', async () => {
  const region = vi.fn(async ({ action }: RegionRequest) => {
    if (action === 'frame') return new Uint8Array([1]).buffer
    if (action === 'finish') return new TextEncoder().encode('GIF89a').buffer
    return new ArrayBuffer(0)
  })
  vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:gif'), revokeObjectURL: vi.fn() })
  const { wrapper, bridge } = setup(region)
  try {
    const spaceSetup = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })
    window.dispatchEvent(spaceSetup)
    expect(spaceSetup.defaultPrevented).toBe(false)
    await wrapper.get('.start').trigger('click')
    await flushPromises()
    const spacePreview = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })
    window.dispatchEvent(spacePreview)
    expect(spacePreview.defaultPrevented).toBe(false)
    expect(wrapper.find('.preview').exists()).toBe(true)
    expect(wrapper.emitted('cancel')).toBeUndefined()
    expect(bridge.finish).not.toHaveBeenCalled()
  } finally { wrapper.unmount() }
})
