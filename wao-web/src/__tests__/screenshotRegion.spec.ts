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
    this.recovered = false
    this.lastShift = 0
    if (state === 'added') {
      this.width = 640 + this.count++ * 200
      this.height = 380
      this.lastShift = this.count > 1 ? 200 : 0
      if (this.inLost) {
        this.inLost = false
        this.recovered = true
      }
    } else if (state === 'lost') {
      this.inLost = true
    } else if (state === 'still' && this.inLost) {
      this.inLost = false
      this.recovered = true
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
    await wrapper.findAll('button').find(btn => btn.text().includes(name))!.trigger('click')
    await flushPromises()
  }
  // 一键直入：挂载后自动 begin 并等待 0.25s 稳帧后开启首帧与首步滚动
  await flushPromises()
  expect(actions()).toEqual(['begin'])
  await vi.advanceTimersByTimeAsync(250)
  await flushPromises()
  return { wrapper, bridge, region, actions, click }
}

it('一键直入竖向自动长截（无前置 setup 弹窗），可通过 ⋯ 切换横向、暂停不发事件、二次确认触底并保留正确宽度', async () => {
  const { wrapper, bridge, region, actions, click } = await scrollSetup([
    'added', // 竖向首帧
    'added', 'still', 'added', // 切换横向后：首帧、静止、追加
  ])
  try {
    expect(wrapper.find('.setup').exists()).toBe(false)
    expect(wrapper.find('.thumb canvas').exists()).toBe(true)
    expect(actions()).toEqual(['begin', 'frame', 'scroll'])
    expect(region.mock.calls[2]![0].scrollStep).toBeGreaterThan(0)

    // 通过底栏 ⋯ 菜单切换横向长截
    await wrapper.get('button[aria-label="更多长屏选项"]').trigger('click')
    await click('横向长截')
    await vi.advanceTimersByTimeAsync(250)
    await flushPromises()
    const begins = region.mock.calls.filter(([a]) => a.action === 'begin')
    const horizBegin = begins[begins.length - 1]![0]
    expect(horizBegin.axis).toBe('horizontal')

    // 暂停不发滚动事件
    const beforePause = actions().length
    await click('暂停')
    await vi.advanceTimersByTimeAsync(1200)
    expect(actions().length).toBe(beforePause)

    // 继续自动 -> 正常追加 -> 触底二次确认后停稳
    await click('继续自动')
    await vi.advanceTimersByTimeAsync(3500)
    expect(wrapper.text()).toContain('已到底部')

    await click('完成')
    await vi.advanceTimersByTimeAsync(300)
    await flushPromises()
    expect(actions().slice(-1)).toEqual(['finish'])
    await click('完成插入')
    await vi.waitFor(() => expect(bridge.finish).toHaveBeenCalledWith(expect.objectContaining({ width: 420, height: 190 })))
  } finally { wrapper.unmount(); vi.useRealTimers() }
})

it('滚太快触发断层提示「滚得稍快，请慢慢往回拉一点对齐」，慢回拉重新对齐后亮绿续拼且不丢前图', async () => {
  const { wrapper, actions, click } = await scrollSetup(['added', 'added', 'lost', 'lost', 'still', 'added'])
  try {
    await vi.advanceTimersByTimeAsync(640)
    expect(wrapper.text()).toContain('滚得稍快，请慢慢往回拉一点对齐')
    expect(wrapper.find('.seam-dot.is-warn').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(600)
    // 慢回拉重新对齐后恢复绿色状态灯并续拼第 3 段
    expect(wrapper.find('.seam-dot.is-ok').exists()).toBe(true)
    expect(wrapper.text()).toContain('1040 × 380')
    expect(actions().filter(a => a === 'scroll').length).toBeLessThanOrEqual(2)
    await click('取消')
    await vi.advanceTimersByTimeAsync(200)
    expect(wrapper.emitted('cancel')).toHaveLength(1)
  } finally { wrapper.unmount(); vi.useRealTimers() }
})

it('自动长截途中用户直接滚轮操作，无缝切换为手动微调模式且不发额外滚轮指令', async () => {
  const { wrapper, actions } = await scrollSetup(['added', 'added', 'still', 'still'])
  try {
    const scrollsBefore = actions().filter(a => a === 'scroll').length
    window.dispatchEvent(new WheelEvent('wheel', { deltaY: 40 }))
    await flushPromises()
    expect(wrapper.text()).toContain('手动微调')
    await vi.advanceTimersByTimeAsync(1200)
    expect(actions().filter(a => a === 'scroll').length).toBe(scrollsBefore)
  } finally { wrapper.unmount(); vi.useRealTimers() }
})

it('未授权自动滚动时保留首屏和手动入口，打开设置后暂停采集', async () => {
  const { wrapper, bridge, actions, click } = await scrollSetup(['added'], '自动滚动需要辅助功能权限')
  try {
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

it('自动滚动遇到首屏重叠不明时不再推动页面，也不要求回滚', async () => {
  const { wrapper, actions } = await scrollSetup(['added', 'lost', 'lost', 'lost', 'lost', 'lost', 'lost'])
  try {
    await vi.advanceTimersByTimeAsync(1100)
    expect(wrapper.text()).toContain('等待首段画面稳定')
    await vi.advanceTimersByTimeAsync(3200)
    expect(actions().filter(a => a === 'scroll')).toHaveLength(1)
    expect(wrapper.text()).toContain('请手动小幅滚动')
    expect(wrapper.text()).not.toContain('回拉')
  } finally { wrapper.unmount(); vi.useRealTimers() }
})

it('首步未生效时只尝试一次备用方式，首段接上后沿用有效方式', async () => {
  const { wrapper, region } = await scrollSetup(['added', 'still', 'still', 'still', 'still', 'still', 'added'])
  try {
    const modes = () => region.mock.calls.filter(([a]) => a.action === 'scroll').map(([a]) => a.alternateScroll)
    await vi.advanceTimersByTimeAsync(1200)
    expect(modes()).toEqual([false])
    await vi.advanceTimersByTimeAsync(600)
    expect(modes()).toEqual([false, true, true])
    await vi.advanceTimersByTimeAsync(3000)
    expect(wrapper.text()).toContain('已到底部')
  } finally { wrapper.unmount(); vi.useRealTimers() }
})

it('原窗口失效后保留已采内容，不再显示无法生效的自动滚动按钮', async () => {
  const { wrapper, actions } = await scrollSetup(['added'], '目标窗口变化，请重新框选')
  try {
    await vi.advanceTimersByTimeAsync(800)
    expect(wrapper.text()).toContain('目标窗口变化')
    expect(wrapper.text()).not.toContain('继续自动')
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
