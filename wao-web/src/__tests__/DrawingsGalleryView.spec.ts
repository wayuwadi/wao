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
  fetchDrawingLibrary: vi.fn().mockResolvedValue([]),
  fetchDrawingVersions: vi.fn().mockResolvedValue([]),
  saveDrawing: vi.fn(),
  createDrawing: vi.fn(),
  createDrawingGroup: vi.fn(),
  renameDrawing: vi.fn(),
  renameDrawingGroup: vi.fn(),
  moveDrawing: vi.fn(),
  copyDrawing: vi.fn(),
  deleteDrawing: vi.fn(),
  deleteDrawingGroup: vi.fn(),
  saveDrawingOrder: vi.fn().mockResolvedValue(2),
}))

vi.mock('@/utils/drawingDrafts', () => ({
  acknowledgeDrawingDraft: vi.fn().mockResolvedValue(true),
  readDrawingSnapshot: vi.fn().mockResolvedValue(undefined),
  writeDrawingSnapshot: vi.fn().mockResolvedValue(undefined),
  forgetDrawingSnapshot: vi.fn().mockResolvedValue(undefined),
  readDrawingDraft: vi.fn().mockResolvedValue(null),
  removeDrawingDraft: vi.fn().mockResolvedValue(undefined),
  writeDrawingDraft: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/components/drawings/DrawingCanvas.vue', () => ({
  default: {
    name: 'DrawingCanvas',
    props: ['sceneJson', 'sceneKey', 'snapMode', 'inactive'],
    emits: ['change', 'ready', 'save'],
    template: '<div class="drawing-canvas-stub" />',
  },
}))

describe('DrawingsGalleryView', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    clearDrawingPreviewMemory()
    localStorage.clear()
    sessionStorage.clear()
    vi.clearAllMocks()
    vi.mocked(drawingsApi.fetchDrawingLibrary).mockResolvedValue([])
    vi.mocked(drawingsApi.fetchDrawingVersions).mockResolvedValue([])
    vi.mocked(drawingDrafts.readDrawingDraft).mockResolvedValue(null)
    vi.mocked(drawingDrafts.writeDrawingDraft).mockResolvedValue(undefined)
    vi.mocked(drawingDrafts.removeDrawingDraft).mockResolvedValue(undefined)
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
      revision: id === 'd1' ? 3 : 2,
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

  it('支持从分组右键菜单与更多按钮删除自建分组，保护未分组、回退全部画板并保留已打开页签与画板', async () => {
    vi.mocked(drawingsApi.fetchDrawingGroups).mockResolvedValue({
      groups: [
        { id: 'g1', name: 'Amer' },
        { id: 'g2', name: 'ELC' },
        { id: 'g3', name: '空分组' },
      ],
      assignments: [
        { fileId: 'd1', groupId: 'g1' },
        { fileId: 'd2', groupId: 'g2' },
      ],
      order: ['g:g1', 'g:g2', 'g:g3', 'f:d1', 'f:d2'],
      revision: 1,
    })
    vi.mocked(drawingsApi.deleteDrawingGroup).mockResolvedValue(undefined)

    const wrapper = mount(DrawingsGalleryView, {
      attachTo: document.body,
      global: { stubs: { DrawingsView: { props: ['drawingId'], template: '<div class="embedded-drawing-stub">{{ drawingId }}</div>' } } },
    })
    const deleteMenuItem = () => document.querySelector<HTMLButtonElement>('[role=menuitem][aria-label="删除分组"]')
    const dialogButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')]
      .find(button => button.textContent?.trim() === label)

    try {
      await flushPromises()

      // 「未分组」虚拟分组不可删除：无更多操作按钮，右键不弹删除菜单
      const ungroupedHead = wrapper.findAll('.rail-group-head').find(node => node.text().includes('未分组'))!
      expect(ungroupedHead.find('.rail-group-more').exists()).toBe(false)
      await ungroupedHead.trigger('contextmenu')
      await flushPromises()
      expect(deleteMenuItem()).toBeNull()

      // 先打开 d1 到页签再返回画板墙，验证删除分组不影响已打开页签与后台编辑器实例
      await wrapper.findAll('.drawing-card')[0]!.trigger('click')
      await flushPromises()
      await wrapper.get('.gallery-home-tab').trigger('click')
      await flushPromises()
      expect(wrapper.findAll('.gallery-tab-strip [role="tab"]')).toHaveLength(1)
      expect(wrapper.findAll('.embedded-drawing-stub')).toHaveLength(1)

      // 选中 Amer 分组，右键删除非空分组：确认框提示组内画板保留并移至「未分组」
      const amerHead = wrapper.findAll('.rail-group-head').find(node => node.text().includes('Amer'))!
      await amerHead.get('.rail-group-btn').trigger('click')
      expect(wrapper.findAll('.drawing-card')).toHaveLength(1)

      await amerHead.trigger('contextmenu')
      await flushPromises()
      expect(deleteMenuItem()?.classList.contains('danger')).toBe(true)
      deleteMenuItem()!.click()
      await flushPromises()

      const nonEmptyDialog = document.querySelector('[role=dialog]')
      expect(nonEmptyDialog?.textContent).toContain('该分组下的 1 张画板不会被删除，将保留并移至「未分组」')

      // 确认删除：先测试一次失败保留分组与重试，再成功删除
      vi.mocked(drawingsApi.deleteDrawingGroup).mockRejectedValueOnce(new Error('服务暂时不可用'))
      dialogButton('删除分组')!.click()
      await flushPromises()
      expect(document.querySelector('[role=dialog] [role=alert]')?.textContent).toContain('服务暂时不可用')
      expect(wrapper.findAll('.rail-group-head').some(node => node.text().includes('Amer'))).toBe(true)

      dialogButton('重试')!.click()
      await flushPromises()
      expect(drawingsApi.deleteDrawingGroup).toHaveBeenCalledWith('g1')
      expect(drawingsApi.deleteDrawing).not.toHaveBeenCalled()
      // 分组移除、选中自动回退到「全部画板」、组内画板保留且卡片显示「未分组」
      expect(wrapper.findAll('.rail-group-head').some(node => node.text().includes('Amer'))).toBe(false)
      expect(wrapper.get('.rail-all-btn').classes()).toContain('active')
      expect(wrapper.findAll('.drawing-card')).toHaveLength(2)
      const d1Card = wrapper.findAll('.drawing-card').find(card => card.text().includes('20261215 SAP 入湖'))!
      expect(d1Card.get('.meta-group').text()).toContain('未分组')
      // 已打开画板页签和后台编辑器实例原样保留
      expect(wrapper.findAll('.gallery-tab-strip [role="tab"]')).toHaveLength(1)
      expect(wrapper.findAll('.embedded-drawing-stub')).toHaveLength(1)

      // 通过悬浮「更多」按钮删除空分组：确认文案为简洁确认删除
      const emptyMoreBtn = wrapper.get('[aria-label="空分组的操作"]')
      await emptyMoreBtn.trigger('click')
      await flushPromises()
      deleteMenuItem()!.click()
      await flushPromises()
      const emptyDialog = document.querySelector('[role=dialog]')
      expect(emptyDialog?.textContent).toContain('确定删除分组「空分组」')
      expect(emptyDialog?.textContent).not.toContain('张画板不会被删除')
      dialogButton('删除分组')!.click()
      await flushPromises()
      expect(drawingsApi.deleteDrawingGroup).toHaveBeenCalledWith('g3')
      expect(wrapper.findAll('.rail-group-head').some(node => node.text().includes('空分组'))).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('画板冲突或保存失败时，关闭页签与收回独立窗口弹出逃生框，可导出备份并保留草稿离开', async () => {
    const ensureLocalDraft = vi.fn().mockResolvedValue(true)
    const downloadDraft = vi.fn()
    const DrawingStub = defineComponent({
      props: ['drawingId'],
      setup(props) {
        return {
          flush: async () => {
            throw Object.assign(new Error('内容已修改，请刷新后重试'), { status: 409 })
          },
          ensureLocalDraft,
          downloadDraft,
          inspectUnsaved: () => ({
            id: props.drawingId,
            title: '20261215 SAP 入湖',
            dirty: true,
            conflict: true,
            error: '内容已修改，请刷新后重试',
            durable: true,
          }),
        }
      },
      template: '<div class="embedded-drawing-stub">{{ drawingId }}</div>',
    })

    const wrapper = mount(DrawingsGalleryView, {
      attachTo: document.body,
      props: { detachedWindow: true, initialDrawingId: 'd1' },
      global: { stubs: { DrawingsView: DrawingStub } },
    })
    await flushPromises()

    // 1. 触发收回逃生弹窗：提供导出备份与保留本机草稿并收回
    const proceedDock = vi.fn()
    const opened = (wrapper.vm as unknown as { openDockEscape: (fn: () => void) => boolean }).openDockEscape(proceedDock)
    expect(opened).toBe(true)
    await flushPromises()
    expect(document.body.textContent).toContain('画板尚未保存，是否收回主窗口？')
    expect(document.body.textContent).toContain('导出备份')
    expect(document.body.textContent).toContain('保留本机草稿并收回')

    const buttons = () => Array.from(document.body.querySelectorAll('button'))
    buttons().find(btn => btn.textContent?.includes('导出备份'))?.click()
    await flushPromises()
    expect(downloadDraft).toHaveBeenCalledOnce()

    buttons().find(btn => btn.textContent?.includes('保留本机草稿并收回'))?.click()
    await flushPromises()
    expect(ensureLocalDraft).toHaveBeenCalledOnce()
    expect(proceedDock).toHaveBeenCalledOnce()

    // 2. 点击关闭页签遇到冲突同样弹出逃生框，允许保留本机草稿并关闭页签
    await wrapper.get('.tab-close').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('画板尚未保存，是否关闭页签？')
    buttons().find(btn => btn.textContent?.includes('保留本机草稿并关闭'))?.click()
    await flushPromises()
    expect(wrapper.findAll('.gallery-tab-strip [role="tab"]')).toHaveLength(0)

    wrapper.unmount()
  })

  it('主窗口画板冲突时左侧导航切模块先落盘草稿后直接放行（含退回画板墙后），离开应用壳弹出逃生确认框', async () => {
    const ensureLocalDraft = vi.fn().mockResolvedValue(true)
    const downloadDraft = vi.fn()
    const DrawingStub = defineComponent({
      props: { drawingId: String, delegateRouteLeave: Boolean },
      setup(props) {
        return {
          flush: async () => {
            throw Object.assign(new Error('内容已修改，请刷新后重试'), { status: 409 })
          },
          ensureLocalDraft,
          downloadDraft,
          inspectUnsaved: () => ({
            id: props.drawingId,
            title: '20261215 SAP 入湖',
            dirty: true,
            conflict: true,
            error: '内容已修改，请刷新后重试',
            durable: true,
          }),
        }
      },
      template: '<div class="embedded-drawing-stub" :data-delegate="String(!!delegateRouteLeave)">{{ drawingId }}</div>',
    })

    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/drawings', component: DrawingsGalleryView, meta: { tabKind: 'module', module: 'drawings' } },
        { path: '/todo', component: { template: '<div class="todo-stub">待办</div>' }, meta: { tabKind: 'module', module: 'todo' } },
        { path: '/notes', component: { template: '<div class="notes-stub">小记</div>' }, meta: { tabKind: 'module', module: 'notes' } },
        { path: '/public-exit', component: { template: '<div class="public-stub">公开页</div>' }, meta: { public: true } },
      ],
    })
    await router.push('/drawings')
    await router.isReady()

    const wrapper = mount(
      { template: '<router-view v-slot="{ Component }"><keep-alive><component :is="Component" /></keep-alive></router-view>' },
      {
        attachTo: document.body,
        global: { plugins: [pinia, router], stubs: { DrawingsView: DrawingStub } },
      },
    )
    try {
      await flushPromises()
      await wrapper.findAll('.drawing-card')[0]!.trigger('click')
      await flushPromises()
      expect(wrapper.get('.embedded-drawing-stub').attributes('data-delegate')).toBe('true')

      // 1. 左侧导航 / ⌘⇧T 切到 /todo：落盘本机草稿后直接放行，不再静默锁死
      await router.push('/todo')
      await flushPromises()
      expect(ensureLocalDraft).toHaveBeenCalledTimes(1)
      expect(router.currentRoute.value.path).toBe('/todo')

      // 2. 返回草图并用逃生框退回画板墙（冲突编辑器仍保活在 mountedEditorIds），再切 /notes 依然放行
      await router.push('/drawings')
      await flushPromises()
      await wrapper.get('.gallery-home-tab').trigger('click')
      await flushPromises()
      const buttons = () => Array.from(document.body.querySelectorAll('button'))
      buttons().find(btn => btn.textContent?.includes('保留本机草稿并离开'))?.click()
      await flushPromises()
      await router.push('/notes')
      await flushPromises()
      expect(router.currentRoute.value.path).toBe('/notes')

      // 3. 离开应用壳（public/非 tabKind 路由）弹出逃生确认框，确认保留本机草稿后完成跳转
      await router.push('/drawings')
      await flushPromises()
      const leavePromise = router.push('/public-exit')
      await flushPromises()
      expect(router.currentRoute.value.path).toBe('/drawings')
      expect(document.body.textContent).toContain('画板尚未保存，是否离开草图页面？')
      buttons().find(btn => btn.textContent?.includes('保留本机草稿并离开'))?.click()
      await leavePromise
      await flushPromises()
      expect(router.currentRoute.value.path).toBe('/public-exit')
    } finally {
      wrapper.unmount()
    }
  })

  it('旧预览缓存叠加本机新草稿先核验云端不误判冲突，真实冲突不被刷新覆盖且收回自动恢复激活画板', async () => {
    const { useSessionStore } = await import('@/stores/session')
    useSessionStore().accept({
      accountId: 'acc1',
      member: { id: 'm1', name: '测试', initial: '测', role: '', color: '' },
      identities: [],
      createdAt: '',
    })

    // 1. 目录列表停留在 rev 3，但云端与本机草稿均已推进至 rev 4：打开画板须先核验云端，不能误判旧版本冲突
    const cloudSceneV4 = JSON.stringify({
      elements: [{ id: 'v4', type: 'rectangle', x: 0, y: 0, width: 100, height: 50 }],
      appState: { viewBackgroundColor: '#ffffff' },
    })
    const draftSceneV4 = JSON.stringify({
      elements: [{ id: 'v4-edit', type: 'rectangle', x: 0, y: 0, width: 120, height: 50 }],
      appState: { viewBackgroundColor: '#ffffff' },
    })
    vi.mocked(drawingsApi.fetchDrawing).mockImplementation(async (id: string) => ({
      id,
      title: id === 'd1' ? '20261215 SAP 入湖' : '20261201 ELC runtime',
      revision: id === 'd1' ? 4 : 2,
      createdAt: '2026-12-10T10:00:00Z',
      updatedAt: '2026-12-16T10:00:00Z',
      sceneJson: id === 'd1' ? cloudSceneV4 : JSON.stringify({ elements: [], appState: { viewBackgroundColor: '#ffffff' } }),
    }))
    vi.mocked(drawingDrafts.readDrawingDraft).mockImplementation(async (_member, id) => id === 'd1'
      ? { id: 'd1', memberId: 'm1', revision: 4, sceneJson: draftSceneV4, updatedAt: 200 }
      : null)

    const freshCheck = mount(DrawingsGalleryView)
    try {
      await flushPromises()
      await freshCheck.findAll('.drawing-card')[0]!.trigger('click')
      await vi.dynamicImportSettled()
      await flushPromises()
      expect(freshCheck.text()).not.toContain('本机草稿基于旧版本，云端已有更新。')
      expect(freshCheck.find('.error-banner.conflict').exists()).toBe(false)
    } finally {
      freshCheck.unmount()
    }

    // 2. 真实旧版本草稿冲突：独立窗口打开展示准确文案（不被异步刷新覆盖），通过逃生框收回后主窗口自动恢复该激活画板
    clearDrawingPreviewMemory()
    localStorage.clear()
    sessionStorage.clear()
    vi.stubGlobal('waoDesktop', {})
    const staleDraftScene = JSON.stringify({
      elements: [{ id: 'local-old', type: 'rectangle', x: 0, y: 0, width: 80, height: 40 }],
      appState: { viewBackgroundColor: '#ffffff' },
    })
    vi.mocked(drawingDrafts.readDrawingDraft).mockImplementation(async (_member, id) => id === 'd1'
      ? { id: 'd1', memberId: 'm1', revision: 1, sceneJson: staleDraftScene, updatedAt: 100 }
      : null)

    const detached = mount(DrawingsGalleryView, {
      attachTo: document.body,
      props: { detachedWindow: true, initialDrawingId: 'd1' },
    })
    try {
      await vi.dynamicImportSettled()
      await flushPromises()
      expect(detached.text()).toContain('本机草稿基于旧版本，云端已有更新。当前先展示本机草稿，不会覆盖云端。')
      const proceed = vi.fn()
      expect((detached.vm as unknown as { openDockEscape: (fn: () => void) => boolean }).openDockEscape(proceed)).toBe(true)
      await flushPromises()
      Array.from(document.body.querySelectorAll('button')).find(btn => btn.textContent?.includes('保留本机草稿并收回'))?.click()
      await flushPromises()
      expect(proceed).toHaveBeenCalledOnce()
      expect(drawingsApi.saveDrawing).not.toHaveBeenCalled()
    } finally {
      detached.unmount()
    }

    // 主窗口重挂载：恢复激活草图 d1 及其本机草稿冲突态
    const mainDocked = mount(DrawingsGalleryView)
    try {
      await vi.dynamicImportSettled()
      await flushPromises()
      expect(mainDocked.find('.gallery-tab-strip [role="tab"][aria-selected="true"]').text()).toContain('20261215 SAP 入湖')
      expect(mainDocked.text()).toContain('本机草稿基于旧版本，云端已有更新。')

      // 用户显式退回画板墙后写入 explicitEmpty，下次重挂载停留在画板墙而非强行弹回编辑器
      await mainDocked.get('.gallery-home-tab').trigger('click')
      await flushPromises()
      Array.from(document.body.querySelectorAll('button')).find(btn => btn.textContent?.includes('保留本机草稿并离开'))?.click()
      await flushPromises()
    } finally {
      mainDocked.unmount()
    }

    const galleryHome = mount(DrawingsGalleryView)
    try {
      await flushPromises()
      expect(galleryHome.find('.gallery-surface').isVisible()).toBe(true)
      expect(galleryHome.find('.gallery-home-tab').classes()).toContain('selected')
      expect(galleryHome.findAll('.gallery-tab-strip [role="tab"]')).toHaveLength(1)
    } finally {
      galleryHome.unmount()
      vi.unstubAllGlobals()
    }
  })

  it('画板卡片与左侧目录右键菜单支持「悬浮打开」单个画板，且独立窗内不重复显示', async () => {
    const { useSessionStore } = await import('@/stores/session')
    const { connectDrawingWindow } = await import('@/components/drawings/drawingWindowBridge')
    useSessionStore().accept({
      accountId: 'acc',
      member: { id: 'm1', name: '测试', initial: '测', color: '#4358D6', role: 'member' },
      identities: [],
      createdAt: '',
    })
    const peers: Array<ReturnType<typeof connectDrawingWindow>> = []
    let openedContext: unknown
    const control = vi.fn(async (operation: string, token: string) => {
      if (operation === 'open') {
        const peer = connectDrawingWindow(token, vi.fn())
        peers.push(peer)
        openedContext = await peer.context()
        peer.signal('ready')
      }
    })
    vi.stubGlobal('waoDesktop', { drawingWindow: control, focusWorkspace: vi.fn(async () => {}) })

    const view = mount(DrawingsGalleryView, { attachTo: document.body })
    try {
      await flushPromises()
      // 1. 卡片右键弹出菜单，包含「悬浮打开」并直达该单个画板 d2
      const cards = view.findAll('.drawing-card')
      expect(cards.length).toBeGreaterThanOrEqual(2)
      await cards[1]!.trigger('contextmenu', { clientX: 120, clientY: 140 })
      await flushPromises()
      const floatItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
        .find((btn) => btn.textContent?.includes('悬浮打开'))
      expect(floatItem).toBeTruthy()
      floatItem!.click()
      await vi.waitFor(() =>
        expect(control).toHaveBeenCalledWith('show', expect.any(String), { floating: true }),
      )
      expect(control).toHaveBeenCalledWith('open', expect.any(String), { floating: true })
      expect(openedContext).toMatchObject({ drawing: 'd2' })
    } finally {
      for (const peer of peers) peer.close()
      view.unmount()
      vi.unstubAllGlobals()
    }

    // 2. 独立窗内右键卡片不重复展示「悬浮打开」
    const detached = mount(DrawingsGalleryView, {
      attachTo: document.body,
      props: { detachedWindow: true },
    })
    try {
      await flushPromises()
      await detached.findAll('.drawing-card')[0]!.trigger('contextmenu', { clientX: 80, clientY: 80 })
      await flushPromises()
      const detachedFloatItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
        .find((btn) => btn.textContent?.includes('悬浮打开'))
      expect(detachedFloatItem).toBeUndefined()
    } finally {
      detached.unmount()
    }
  })

  it('支持新建 Draw.io、展示引擎徽标与图标，并按全量 extractedText 搜索画板内容', async () => {
    const { buildDrawioEnvelope, EMPTY_DRAWIO_SCENE } = await import('@/utils/drawioScene')
    const drawioScene = buildDrawioEnvelope({
      xml: '<mxfile host="wao" compressed="false"><diagram id="p1" name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="订单路由" vertex="1" parent="1"/><mxCell id="3" value="网关鉴权" vertex="1" parent="1"/><mxCell id="4" value="库存扣减" vertex="1" parent="1"/><mxCell id="5" value="异步事件" vertex="1" parent="1"/><mxCell id="6" value="深层补偿对账任务" vertex="1" parent="1"/></root></mxGraphModel></diagram></mxfile>',
      previewSvg: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80"/></svg>',
    })
    vi.mocked(drawingsApi.fetchDrawings).mockResolvedValue([
      { id: 'd-io', title: '支付流程图', engine: 'drawio', revision: 1, createdAt: '2026-12-20T10:00:00Z', updatedAt: '2026-12-20T10:00:00Z' },
      { id: 'd2', title: '20261201 ELC runtime', revision: 2, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-05T10:00:00Z' },
    ])
    vi.mocked(drawingsApi.fetchDrawing).mockImplementation(async (id: string) => ({
      id,
      title: id === 'd-io' ? '支付流程图' : '20261201 ELC runtime',
      engine: id === 'd-io' ? 'drawio' : 'excalidraw',
      revision: id === 'd-io' ? 1 : 2,
      createdAt: '2026-12-20T10:00:00Z',
      updatedAt: '2026-12-20T10:00:00Z',
      sceneJson: id === 'd-io' ? drawioScene : JSON.stringify({ elements: [], appState: { viewBackgroundColor: '#ffffff' } }),
    }))
    vi.mocked(drawingsApi.createDrawing).mockResolvedValue({
      id: 'd-io-new',
      title: '未命名草图',
      engine: 'drawio',
      revision: 1,
      createdAt: '2026-12-22T10:00:00Z',
      updatedAt: '2026-12-22T10:00:00Z',
      sceneJson: EMPTY_DRAWIO_SCENE,
    })

    const wrapper = mount(DrawingsGalleryView, {
      global: { stubs: { DrawingsView: { template: '<div class="embedded-drawing-stub" />' } } },
    })
    try {
      await flushPromises()
      // 卡片展示 Draw.io 小图标（无重芯片）与安全 <img> 预览；目录树为 Draw.io 与 Excalidraw 统一展示对齐的灰色小图标
      expect(wrapper.find('.card-engine-icon.ri-flow-chart').exists()).toBe(true)
      expect(wrapper.find('.engine-chip').exists()).toBe(false)
      expect(wrapper.find('.drawio-preview-img').attributes('src')?.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)
      const railItems = wrapper.findAll('.rail-item')
      expect(railItems).toHaveLength(2)
      const drawioItem = railItems.find(item => item.text().includes('支付流程图'))!
      const excalidrawItem = railItems.find(item => item.text().includes('20261201 ELC runtime'))!
      expect(drawioItem.find('.rail-item-engine-icon.ri-flow-chart').exists()).toBe(true)
      expect(excalidrawItem.find('.rail-item-engine-icon.ri-artboard-line').exists()).toBe(true)

      // 搜索第 5 条深层文字（超出前 4 条 keywords），依赖 searchableText 命中并轻显命中摘要
      await wrapper.get('.search-box input').setValue('深层补偿对账')
      expect(wrapper.findAll('.drawing-card')).toHaveLength(1)
      expect(wrapper.get('.drawing-card .card-title').text()).toBe('支付流程图')
      expect(wrapper.get('.drawing-card .card-search-hit').text()).toContain('深层补偿对账')
      await wrapper.get('.search-box input').setValue('')
      expect(wrapper.find('.card-search-hit').exists()).toBe(false)

      // 展开「+ 新建画板 ▾」下拉菜单，点击「新建 Draw.io 流程图」传 engine: 'drawio'，并在页签栏展示 ri-flow-chart 图标
      await wrapper.get('.create-split-toggle').trigger('click')
      const drawioMenuItem = wrapper.findAll('.create-menu-item').find(btn => btn.text().includes('新建 Draw.io 流程图'))!
      expect(drawioMenuItem).toBeTruthy()
      await drawioMenuItem.trigger('click')
      await flushPromises()
      expect(drawingsApi.createDrawing).toHaveBeenCalledWith('未命名草图', undefined, { engine: 'drawio' })
      expect(wrapper.find('.gallery-tab-strip [role="tab"] i.ri-flow-chart').exists()).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })

  it('E2 顶栏 4 组瘦身、拆分新建菜单、卡片 2 行减噪与知识库直达、灯箱键盘快切及监听清理', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const { useDataStore } = await import('@/stores/data')
    const { useSessionStore } = await import('@/stores/session')

    const pinia = createPinia()
    setActivePinia(pinia)
    useSessionStore().accept({
      accountId: 'acc-e2',
      member: { id: 'm1', name: '测试', initial: '测', color: '#4358D6', role: 'member' },
      identities: [],
      createdAt: '',
    })
    const dataStore = useDataStore()
    dataStore.kbs = [{ id: 'kb-arch', name: '架构知识库', icon: 'book', desc: '', color: '#4358D6', owner: 'm1', visibility: 'private' } as never]

    vi.mocked(drawingsApi.fetchDrawings).mockResolvedValue([
      { id: 'd1', title: '订单链路图', revision: 3, createdAt: '2026-12-10T10:00:00Z', updatedAt: '2026-12-15T10:00:00Z', kbId: 'kb-arch', docId: 'doc-9' },
      { id: 'd2', title: '支付对账流程', engine: 'drawio', revision: 2, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-12T10:00:00Z' },
    ])
    vi.mocked(drawingsApi.fetchDrawing).mockImplementation(async (id: string) => ({
      id,
      title: id === 'd1' ? '订单链路图' : '支付对账流程',
      engine: id === 'd2' ? 'drawio' : 'excalidraw',
      revision: id === 'd1' ? 3 : 2,
      kbId: id === 'd1' ? 'kb-arch' : undefined,
      docId: id === 'd1' ? 'doc-9' : undefined,
      createdAt: '2026-12-10T10:00:00Z',
      updatedAt: id === 'd1' ? '2026-12-15T10:00:00Z' : '2026-12-12T10:00:00Z',
      sceneJson: JSON.stringify({
        elements: [
          { id: 'r1', type: 'rectangle', x: 0, y: 0, width: 120, height: 60, strokeColor: '#1e293b', backgroundColor: '#ffffff' },
          { id: 't1', type: 'text', x: 10, y: 20, width: 100, height: 24, text: id === 'd1' ? '订单节点' : '支付节点', fontSize: 16 },
        ],
        appState: { viewBackgroundColor: '#ffffff' },
      }),
    }))
    vi.mocked(drawingsApi.createDrawing).mockResolvedValue({
      id: 'd-new',
      title: '未命名草图',
      revision: 1,
      createdAt: '2026-12-31T10:00:00Z',
      updatedAt: '2026-12-31T10:00:00Z',
      sceneJson: JSON.stringify({ elements: [], appState: { viewBackgroundColor: '#ffffff' } }),
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/drawings', component: { template: '<div />' } },
        { path: '/knowledge', component: { template: '<div />' } },
      ],
    })
    await router.push('/drawings')
    await router.isReady()

    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')

    const wrapper = mount(DrawingsGalleryView, {
      attachTo: document.body,
      global: {
        plugins: [pinia, router],
        stubs: {
          DrawingsView: { template: '<div class="embedded-drawing-stub" />' },
          DrawingPhotoDialog: { template: '<div class="photo-dialog-stub" />' },
        },
      },
    })

    try {
      await flushPromises()

      // 1. 顶栏严格 4 组控件；展开拆分菜单支持 Esc 关闭与触发「拍照转草图」
      expect(wrapper.findAll('.header-controls > *')).toHaveLength(4)
      expect(wrapper.find('.create-split-menu').exists()).toBe(false)
      await wrapper.get('.create-split-toggle').trigger('click')
      expect(wrapper.find('.create-split-menu').exists()).toBe(true)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await flushPromises()
      expect(wrapper.find('.create-split-menu').exists()).toBe(false)

      await wrapper.get('.create-split-toggle').trigger('click')
      const photoItem = wrapper.findAll('.create-menu-item').find(btn => btn.text().includes('拍照转草图'))!
      await photoItem.trigger('click')
      await vi.dynamicImportSettled()
      await flushPromises()
      expect(wrapper.find('.photo-dialog-stub').exists()).toBe(true)

      // 2. 卡片底栏常态干净 2 行（无 card-keywords、无 meta-chip 堆砌），知识库画板一键直达 /knowledge
      expect(wrapper.find('.card-keywords').exists()).toBe(false)
      expect(wrapper.find('.card-search-hit').exists()).toBe(false)
      expect(wrapper.find('.meta-chip').exists()).toBe(false)

      const kbLink = wrapper.get('.card-kb-link')
      expect(kbLink.text()).toContain('架构知识库')
      await kbLink.trigger('click')
      await flushPromises()
      expect(router.currentRoute.value.path).toBe('/knowledge')
      expect(router.currentRoute.value.query).toEqual({ kb: 'kb-arch', doc: 'doc-9', locate: '1' })
      expect(wrapper.find('.gallery-tab-strip').exists()).toBe(false)

      // 3. 大图灯箱键盘快切（→ / ←）、缩放复位（+ / - / 0）、Esc 关闭与 0 监听残留
      const keydownAddsBeforeLightbox = addSpy.mock.calls.filter(call => call[0] === 'keydown').length
      await wrapper.findAll('.drawing-card [aria-label="大图预览"]')[0]!.trigger('click')
      await flushPromises()
      expect(wrapper.get('.lightbox-counter').text()).toBe('1 / 2')
      expect(wrapper.get('.lightbox-title strong').text()).toBe('订单链路图')
      expect(addSpy.mock.calls.filter(call => call[0] === 'keydown').length).toBe(keydownAddsBeforeLightbox + 1)

      window.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true, cancelable: true }))
      await flushPromises()
      expect(wrapper.get('.zoom-reset-btn').text()).toBe('125%')

      window.dispatchEvent(new KeyboardEvent('keydown', { key: '-', bubbles: true, cancelable: true }))
      await flushPromises()
      expect(wrapper.get('.zoom-reset-btn').text()).toBe('100%')

      window.dispatchEvent(new KeyboardEvent('keydown', { key: '=', bubbles: true, cancelable: true }))
      await flushPromises()
      expect(wrapper.get('.zoom-reset-btn').text()).toBe('125%')

      // 切到下一张时同步复位缩放
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
      await flushPromises()
      expect(wrapper.get('.lightbox-counter').text()).toBe('2 / 2')
      expect(wrapper.get('.lightbox-title strong').text()).toBe('支付对账流程')
      expect(wrapper.get('.zoom-reset-btn').text()).toBe('100%')

      // 切回上一张，再用 0 复位并按 Esc 关闭
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
      await flushPromises()
      expect(wrapper.get('.lightbox-counter').text()).toBe('1 / 2')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true, cancelable: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true, cancelable: true }))
      await flushPromises()
      expect(wrapper.get('.zoom-reset-btn').text()).toBe('100%')

      const keydownRemovesBeforeClose = removeSpy.mock.calls.filter(call => call[0] === 'keydown').length
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await flushPromises()
      expect(wrapper.find('.lightbox-card').exists()).toBe(false)
      expect(removeSpy.mock.calls.filter(call => call[0] === 'keydown').length).toBe(keydownRemovesBeforeClose + 1)

      // 4. 再次打开灯箱点「进入编辑」直接打开编辑并关闭灯箱
      await wrapper.findAll('.drawing-card [aria-label="大图预览"]')[0]!.trigger('click')
      await flushPromises()
      const editBtn = wrapper.findAll('.lightbox-actions button').find(btn => btn.text().includes('进入编辑'))!
      await editBtn.trigger('click')
      await flushPromises()
      expect(wrapper.find('.lightbox-card').exists()).toBe(false)
      expect(wrapper.find('.gallery-tab-strip').exists()).toBe(true)

      // 5. 静态性能红线断言：0 backdrop-filter / 0 will-change
      const src = readFileSync(resolve(__dirname, '../views/DrawingsGalleryView.vue'), 'utf8')
      expect(src).not.toMatch(/backdrop-filter/i)
      expect(src).not.toMatch(/will-change/i)
    } finally {
      addSpy.mockRestore()
      removeSpy.mockRestore()
      wrapper.unmount()
    }
  })
})
