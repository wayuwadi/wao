import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import DrawingsGalleryView from '@/views/DrawingsGalleryView.vue'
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
})
