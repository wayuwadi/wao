// @vitest-environment jsdom
import { mount, flushPromises } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import ScreenshotPinWindow from '@/components/screenshot/ScreenshotPinWindow.vue'
import type { DesktopPinBridge } from '@/utils/screenshot/types'

async function pin() {
  const bridge: DesktopPinBridge = {
    getPin: vi.fn(async () => ({
      pinId: 'abc', kind: 'image' as const, imageUrl: '/image.png', width: 400, height: 240,
      platform: 'macos' as const, allSpaces: false, alwaysOnTop: true, group: '原型', opacity: 0.8,
    })),
    runAction: vi.fn(async () => ({ ok: false })),
    copyText: vi.fn(), setWindowSize: vi.fn(), startDragging: vi.fn(),
  }
  const wrapper = mount(ScreenshotPinWindow, { props: { desktopBridge: bridge } })
  await flushPromises()
  return { wrapper, bridge, view: wrapper.get('.wao-pin-window') }
}

it('拖贴图下边沿时固定上边等比缩放，不触发窗口移动，取消后不再缩放', async () => {
  const { wrapper, bridge } = await pin()
  try {
    const edge = wrapper.get<HTMLElement>('.pin-resize.s')
    edge.element.setPointerCapture = vi.fn()
    expect(edge.element.style.cursor).toBe('ns-resize')
    const send = (type: string, clientY: number) =>
      edge.element.dispatchEvent(new PointerEvent(type, { button: 0, pointerId: 1, clientY, screenY: 800 - clientY }))
    send('pointerdown', 240)
    send('pointermove', 300)
    await flushPromises()
    expect(bridge.setWindowSize).toHaveBeenCalledWith(500, 300, { x: 0.5, y: 0 })
    send('pointercancel', 300)
    send('pointermove', 350)
    expect(bridge.setWindowSize).toHaveBeenCalledTimes(1)
    expect(bridge.startDragging).not.toHaveBeenCalled()
  } finally { wrapper.unmount() }
})

it('双击和 Esc 隐藏，不销毁。P 开启鼠标穿透，单击不会启动拖动', async () => {
  const { wrapper, bridge, view } = await pin()
  try {
    await view.trigger('mousedown', { button: 0 })
    await view.trigger('dblclick')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p' }))
    expect(bridge.startDragging).not.toHaveBeenCalled()
    expect(vi.mocked(bridge.runAction).mock.calls.map(([args]) => args.action)).toEqual(['hide', 'hide', 'passthrough'])
  } finally { wrapper.unmount() }
})

it('恢复分组和透明度，滚轮按光标缩放，缩略后能恢复', async () => {
  const { wrapper, bridge, view } = await pin()
  try {
    expect(view.attributes('style')).toContain('0.8')
    view.element.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, clientX: window.innerWidth / 2, clientY: window.innerHeight / 2 }))
    await flushPromises()
    expect(bridge.setWindowSize).toHaveBeenCalledWith(440, 264, { x: 0.5, y: 0.5 })
    await view.trigger('dblclick', { shiftKey: true })
    await view.trigger('dblclick', { shiftKey: true })
    await flushPromises()
    expect(bridge.setWindowSize).toHaveBeenLastCalledWith(440, 264, { x: 0.5, y: 0.5 })
    await view.trigger('contextmenu')
    expect(wrapper.text()).not.toContain('AI 识图分析')
    expect(wrapper.get<HTMLInputElement>('input').element.value).toBe('原型')
    await wrapper.findAll('.pin-menu button').find(b => b.text().includes('保存为 PNG'))!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('已保存')
  } finally { wrapper.unmount() }
})

it('升级前立即提交贴图布局，保留窗口直到安装成功', async () => {
  const { wrapper, bridge } = await pin()
  try {
    expect(await wrapper.vm.saveForUpgrade()).toBe(true)
    expect(bridge.runAction).toHaveBeenCalledWith(expect.objectContaining({ action: 'layout', pinId: 'abc' }))
    expect(bridge.runAction).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'close' }))
  } finally { wrapper.unmount() }
})
