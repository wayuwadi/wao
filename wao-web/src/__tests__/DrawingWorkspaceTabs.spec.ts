import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { expect, it, vi } from 'vitest'
import DrawingWorkspaceTabs from '@/components/drawings/DrawingWorkspaceTabs.vue'

it('缩窄时保留选中页和关闭按钮，翻页与跨页键盘操作都能到达首尾', async () => {
  let resize!: (width: number) => void
  const disconnect = vi.fn()
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) {
      resize = width => callback([{ contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver)
    }
    observe() {}
    disconnect = disconnect
  })
  const tabs = Array.from({ length: 10 }, (_, i) => ({ id: String(i), title: '很长的文件名称'.repeat(10) + i }))
  const wrapper = mount(DrawingWorkspaceTabs, { attachTo: document.body, props: {
    tabs, panelId: 'canvas', activeId: '9', busy: false,
  } })
  try {
    resize(540)
    await nextTick()
    expect(wrapper.findAll('.drawing-tab')).toHaveLength(3)
    await wrapper.get('.selected .tab-close').trigger('click')
    expect(wrapper.emitted('close')).toEqual([['9']])
    await wrapper.get('[aria-label="上一组页签"]').trigger('click')
    expect(wrapper.get('[role=tab]').attributes('data-drawing-tab')).toBe('4')
    await wrapper.get('[role=tab]').trigger('keydown', { key: 'Home' })
    await nextTick()
    expect(document.activeElement).toBe(wrapper.get('[data-drawing-tab="0"]').element)
    await wrapper.get('[role=tab]').trigger('keydown', { key: 'ArrowLeft' })
    await nextTick()
    expect(document.activeElement).toBe(wrapper.get('[data-drawing-tab="9"]').element)
    resize(220)
    await nextTick()
    expect(wrapper.findAll('.drawing-tab')).toHaveLength(1)
    expect(wrapper.get('[role=tab]').attributes('aria-selected')).toBe('true')
    resize(1500)
    await nextTick()
    expect(wrapper.findAll('.drawing-tab')).toHaveLength(10)
    expect(wrapper.find('.tab-page').exists()).toBe(false)
  } finally {
    wrapper.unmount()
    vi.unstubAllGlobals()
  }
  expect(disconnect).toHaveBeenCalledOnce()
})
