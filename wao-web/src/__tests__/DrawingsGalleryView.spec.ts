import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, provide } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { flushPromises, mount } from '@vue/test-utils'
import DrawingsGalleryView from '@/views/DrawingsGalleryView.vue'
import { useShortcuts } from '@/composables/shortcuts'
import { pageKey } from '@/composables/contentTabClose'
import { useTabsStore } from '@/stores/tabs'
import { moduleTab } from '@/config/nav'
import * as drawingsApi from '@/api/drawings'
import { clearDrawingPreviewMemory } from '@/utils/drawingPreviewCache'
import * as drawingDrafts from '@/utils/drawingDrafts'

vi.mock('@/api/drawings', () => ({
  fetchDrawings: vi.fn(),
  fetchDrawingGroups: vi.fn(),
  fetchDrawing: vi.fn(),
  createDrawing: vi.fn(),
  createDrawingGroup: vi.fn(),
  renameDrawing: vi.fn(),
  renameDrawingGroup: vi.fn(),
  moveDrawing: vi.fn(),
  copyDrawing: vi.fn(),
  deleteDrawing: vi.fn(),
  saveDrawingOrder: vi.fn().mockResolvedValue(2),
}))

vi.mock('@/utils/drawingDrafts', () => ({
  readDrawingSnapshot: vi.fn().mockResolvedValue(undefined),
  writeDrawingSnapshot: vi.fn().mockResolvedValue(undefined),
}))

describe('DrawingsGalleryView', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    clearDrawingPreviewMemory()
    vi.clearAllMocks()
    vi.mocked(drawingsApi.fetchDrawings).mockResolvedValue([
      { id: 'd1', title: '20261215 SAP 入湖', revision: 3, createdAt: '2026-12-10T10:00:00Z', updatedAt: '2026-12-15T10:00:00Z' },
      { id: 'd2', title: '20261201 ELC runtime', revision: 2, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-05T10:00:00Z' },
    ])
    vi.mocked(drawingsApi.fetchDrawingGroups).mockResolvedValue({
      groups: [
        { id: 'g1', name: 'Amer' },
        { id: 'g2', name: 'ELC' },
      ],
      assignments: [
        { fileId: 'd1', groupId: 'g1' },
        { fileId: 'd2', groupId: 'g2' },
      ],
      order: ['g:g1', 'g:g2', 'f:d1', 'f:d2'],
      revision: 1,
    })
    vi.mocked(drawingsApi.fetchDrawing).mockImplementation(async (id: string) => ({
      id,
      title: id === 'd1' ? '20261215 SAP 入湖' : '20261201 ELC runtime',
      revision: 3,
      createdAt: '2026-12-10T10:00:00Z',
      updatedAt: '2026-12-15T10:00:00Z',
      sceneJson: JSON.stringify({
        elements: [
          { id: 'r1', type: 'rectangle', x: 0, y: 0, width: 120, height: 60, strokeColor: '#1e293b', backgroundColor: '#ffffff' },
          { id: 't1', type: 'text', x: 10, y: 20, width: 100, height: 24, text: id === 'd1' ? 'SAP CPI' : 'ELC Flow', fontSize: 16 },
        ],
        appState: { viewBackgroundColor: '#ffffff' },
      }),
    }))
  })

  it('展示分组胶囊、左侧目录与矢量卡片预览，支持按分组筛选和大图预览', async () => {
    const wrapper = mount(DrawingsGalleryView, {
      global: { stubs: { DrawingsView: { template: '<div class="embedded-drawing-stub"><slot name="toolbar-start" /><slot name="toolbar-end" /></div>' } } },
    })
    await flushPromises()

    expect(wrapper.findAll('.drawing-card')).toHaveLength(2)
    expect(wrapper.findAll('.rail-item')).toHaveLength(2)
    expect(wrapper.find('.group-pills').exists()).toBe(false)
    expect(wrapper.text()).toContain('SAP CPI')

    const amerGroup = wrapper.findAll('.rail-group-btn').find(node => node.text().includes('Amer'))!
    await amerGroup.trigger('click')
    expect(wrapper.findAll('.drawing-card')).toHaveLength(1)
    expect(wrapper.get('.drawing-card .card-title').text()).toBe('20261215 SAP 入湖')

    await wrapper.get('.drawing-card [aria-label="大图预览"]').trigger('click')
    expect(wrapper.find('.lightbox-card').exists()).toBe(true)
    expect(wrapper.get('.zoom-reset-btn').text()).toBe('100%')
    await wrapper.get('[aria-label="放大预览"]').trigger('click')
    expect(wrapper.get('.zoom-reset-btn').text()).toBe('125%')
    await wrapper.get('.lightbox-card [aria-label="关闭预览"]').trigger('click')
    expect(wrapper.find('.lightbox-card').exists()).toBe(false)

    await wrapper.get('.drawing-card').trigger('contextmenu')
    await flushPromises()
    expect(document.body.textContent).not.toContain('移至 Amer')
    expect(document.body.textContent).not.toContain('移至未分组')

    await wrapper.get('.drawing-card').trigger('click')
    await flushPromises()
    expect(wrapper.find('.gallery-tab-strip').exists()).toBe(true)
    expect(wrapper.find('.tab-bar-actions').exists()).toBe(true)
    expect(wrapper.findAll('.gallery-tab-strip [role="tab"]')).toHaveLength(1)
    expect(drawingDrafts.writeDrawingSnapshot).toHaveBeenCalled()

    // 双击 Tab 可直接修改画板名称
    await wrapper.get('.gallery-tab-strip [role="tab"]').trigger('dblclick')
    await flushPromises()
    const renameInput = wrapper.get('.tab-rename-input')
    await renameInput.setValue('新画板名')
    await renameInput.trigger('keydown.enter')
    await flushPromises()
    expect(drawingsApi.renameDrawing).toHaveBeenCalledWith('d1', '新画板名')

    // 切回画板墙时保留已打开的多 Tab 页，关闭页签后回到画板墙
    await wrapper.get('.gallery-home-tab').trigger('click')
    await flushPromises()
    expect(wrapper.find('.gallery-tab-strip').exists()).toBe(true)
    await wrapper.get('.tab-close').trigger('click')
    await flushPromises()
    expect(wrapper.find('.gallery-tab-strip').exists()).toBe(false)

    // 目录支持拖拽调整顺序并持久化到服务端
    const railItems = wrapper.findAll('.rail-item')
    expect(railItems).toHaveLength(2)
    await railItems[1]!.trigger('dragstart')
    await railItems[0]!.trigger('dragover', { clientY: 0 })
    await railItems[0]!.trigger('drop')
    await flushPromises()
    expect(drawingsApi.moveDrawing).toHaveBeenCalledWith('d2', 'g1')
    expect(drawingsApi.saveDrawingOrder).toHaveBeenCalledWith(['g:g1', 'g:g2', 'f:d2', 'f:d1'], 1)
    wrapper.unmount()

    // 重新进入画板墙：同 revision 应直接命中内存缓存，不再发起网络请求
    const callsBeforeRemount = vi.mocked(drawingsApi.fetchDrawing).mock.calls.length
    const second = mount(DrawingsGalleryView, {
      global: { stubs: { DrawingsView: { template: '<div class="embedded-drawing-stub" />' } } },
    })
    await flushPromises()
    expect(vi.mocked(drawingsApi.fetchDrawing).mock.calls.length).toBe(callsBeforeRemount)
    expect(second.findAll('.drawing-svg-preview')).toHaveLength(2)
    second.unmount()
  })

  it('独立窗口点左上角画板墙不会闪回原画板，且保留已打开编辑器实例', async () => {
    const wrapper = mount(DrawingsGalleryView, {
      props: { detachedWindow: true, initialDrawingId: 'd1' },
      global: { stubs: { DrawingsView: { props: ['drawingId', 'initialFile'], template: '<div class="embedded-drawing-stub"><slot name="toolbar-start" />{{ drawingId }}<slot name="toolbar-end" /></div>' } } },
    })
    await flushPromises()
    expect(wrapper.find('.gallery-tab-strip.detached').exists()).toBe(true)
    expect(wrapper.find('.tab-bar-actions').exists()).toBe(true)

    await wrapper.get('.gallery-home-tab').trigger('click')
    await flushPromises()
    // 必须留在画板墙，不得被 initialDrawingId 抢回编辑态
    expect(wrapper.find('.tab-bar-actions').exists()).toBe(false)
    expect(wrapper.find('.gallery-surface').isVisible()).toBe(true)
    // 已打开的编辑器实例保留在后台，再次切换毫秒级直出
    expect(wrapper.findAll('.embedded-drawing-stub')).toHaveLength(1)
    wrapper.unmount()
  })

  it('主窗口按 ⌘W 优先关闭当前草图页签，保存失败保留编辑器，侧栏焦点仍可收起窗口', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    localStorage.clear()
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/drawings', component: { template: '<div />' } },
      ],
    })
    await router.push('/drawings')
    await router.isReady()

    let flushResult: 'ok' | 'throw' = 'ok'
    const DrawingStub = defineComponent({
      props: ['drawingId'],
      setup() {
        return {
          flush: async () => {
            if (flushResult === 'throw') throw new Error('save failed')
            return 1
          },
        }
      },
      template: '<div class="embedded-drawing-stub">{{ drawingId }}</div>',
    })

    const Host = defineComponent({
      components: { DrawingsGalleryView },
      setup() {
        useShortcuts()
        provide(pageKey, 'drawings')
      },
      template: '<aside data-wao-frame /><main data-wao-page="drawings"><DrawingsGalleryView /></main>',
    })

    const tabs = useTabsStore()
    tabs.open(moduleTab('drawings'))
    const wrapper = mount(Host, {
      attachTo: document.body,
      global: { plugins: [pinia, router], stubs: { DrawingsView: DrawingStub } },
    })
    await flushPromises()

    // 打开两个草图页签 d1 和 d2，再切回 d1
    await wrapper.findAll('.drawing-card')[0]!.trigger('click')
    await flushPromises()
    await wrapper.get('.gallery-home-tab').trigger('click')
    await flushPromises()
    await wrapper.findAll('.drawing-card')[1]!.trigger('click')
    await flushPromises()
    await wrapper.findAll('.gallery-tab-strip [role="tab"]')[0]!.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.gallery-tab-strip [role="tab"]')).toHaveLength(2)
    expect(wrapper.find('.gallery-tab-strip [role="tab"][aria-selected="true"]').text()).toContain('20261215 SAP 入湖')

    // 点击主侧栏框架后按 ⌘W：不关草图页签，不拦截事件（返回 true）
    const dispatchClose = () => window.dispatchEvent(new Event('wao-close-active-tab', { cancelable: true }))
    await wrapper.get('[data-wao-frame]').trigger('pointerdown')
    expect(dispatchClose()).toBe(true)
    expect(wrapper.findAll('.gallery-tab-strip [role="tab"]')).toHaveLength(2)
    expect(tabs.activeKey).toBe('drawings')

    // 回到草图编辑区域按 ⌘W：保存失败时拦截关闭并保留当前页签
    flushResult = 'throw'
    await wrapper.get('.gallery-tab-strip [role="tab"][aria-selected="true"]').trigger('pointerdown')
    expect(dispatchClose()).toBe(false)
    await flushPromises()
    expect(wrapper.findAll('.gallery-tab-strip [role="tab"]')).toHaveLength(2)
    expect(tabs.activeKey).toBe('drawings')

    // 恢复保存成功：Mac 原生 wao-close-active-tab 仅关闭 d1 并切至 d2
    flushResult = 'ok'
    expect(dispatchClose()).toBe(false)
    await flushPromises()
    expect(wrapper.findAll('.gallery-tab-strip [role="tab"]')).toHaveLength(1)
    expect(wrapper.find('.gallery-tab-strip [role="tab"][aria-selected="true"]').text()).toContain('20261201 ELC runtime')
    expect(tabs.activeKey).toBe('drawings')

    // 浏览器 keydown ⌘W 关闭最后一个草图页签 d2：回到画板墙，仍保留 drawings 模块页签
    const keyEvent = new KeyboardEvent('keydown', { key: 'w', metaKey: true, bubbles: true, cancelable: true })
    window.dispatchEvent(keyEvent)
    await flushPromises()
    expect(keyEvent.defaultPrevented).toBe(true)
    expect(wrapper.find('.gallery-tab-strip').exists()).toBe(false)
    expect(tabs.activeKey).toBe('drawings')

    // 已在画板墙（无激活草图页签）时按 ⌘W：按既有约定关闭外层 drawings 模块页签并回到首页
    expect(dispatchClose()).toBe(false)
    await flushPromises()
    expect(tabs.activeKey).toBe('home')
    wrapper.unmount()
  })
})
