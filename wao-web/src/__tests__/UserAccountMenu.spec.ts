import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import UserAccountMenu from '@/components/nav/UserAccountMenu.vue'

const captureMocks = vi.hoisted(() => ({
  startFreeCapture: vi.fn<() => Promise<void>>(),
  pinClipboard: vi.fn<() => Promise<void>>(),
}))

vi.mock('@/composables/screenshotCapture', () => ({
  useScreenshotCapture: () => captureMocks,
}))

async function mountMenu(props: { collapsed?: boolean } = {}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/settings', component: { template: '<div />' } },
    ],
  })
  await router.push('/')
  await router.isReady()
  const wrapper = mount(UserAccountMenu, {
    props,
    global: { plugins: [router] },
  })
  return { wrapper, router }
}

describe('头像菜单与归位工具入口', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    captureMocks.startFreeCapture.mockReset().mockResolvedValue()
    captureMocks.pinClipboard.mockReset().mockResolvedValue()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('点击头像展开菜单，包含外观与偏好、成员与系统设置以及截图/贴图快捷工具', async () => {
    const { wrapper, router } = await mountMenu({ collapsed: true })
    await wrapper.get('.user').trigger('click')

    const rows = wrapper.findAll('.menu-row')
    const labels = rows.map((row) => row.text())
    expect(labels.some((text) => text.includes('外观与偏好') && text.includes('快捷键 · 陪伴'))).toBe(true)
    expect(labels.some((text) => text.includes('成员与系统设置'))).toBe(true)
    expect(labels.some((text) => text.includes('屏幕截图') && text.includes('选区 · 标注'))).toBe(true)
    expect(labels.some((text) => text.includes('贴图剪贴板') && text.includes('图片贴图'))).toBe(true)

    await rows.find((row) => row.text().includes('外观与偏好'))!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/settings?tab=prefs')
    expect(wrapper.emitted('navigate')).toHaveLength(1)
    expect(wrapper.find('.account-popover').exists()).toBe(false)

    await wrapper.get('.user').trigger('click')
    await wrapper.findAll('.menu-row').find((row) => row.text().includes('成员与系统设置'))!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/settings')
    wrapper.unmount()
  })

  it('桌面端显示快捷键提示并触发屏幕截图与贴图剪贴板', async () => {
    vi.stubGlobal('waoDesktop', { startScreenshot: vi.fn(), pinClipboard: vi.fn() })
    const { wrapper } = await mountMenu()
    await wrapper.get('.user').trigger('click')

    const rows = wrapper.findAll('.menu-row')
    expect(rows.find((row) => row.text().includes('屏幕截图'))!.text()).toContain('⌘/Ctrl+⇧+X')
    expect(rows.find((row) => row.text().includes('贴图剪贴板'))!.text()).toContain('⌘/Ctrl+⇧+T')

    await rows.find((row) => row.text().includes('屏幕截图'))!.trigger('click')
    await flushPromises()
    expect(captureMocks.startFreeCapture).toHaveBeenCalledOnce()

    await wrapper.get('.user').trigger('click')
    await wrapper.findAll('.menu-row').find((row) => row.text().includes('贴图剪贴板'))!.trigger('click')
    await flushPromises()
    expect(captureMocks.pinClipboard).toHaveBeenCalledOnce()
    wrapper.unmount()
  })
})
