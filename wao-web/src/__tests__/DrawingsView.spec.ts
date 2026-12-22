import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, routerKey, routeLocationKey } from 'vue-router'
import { pageVisibleKey } from '@/composables/pageVisibility'
import { clearToasts, useToastHost } from '@/composables/toast'
import { useDrawingLibraryStore } from '@/stores/drawingLibrary'
import { useDrawingWindow } from '@/stores/drawingWindow'
import { useDataStore } from '@/stores/data'
import DrawingsView from '@/views/DrawingsView.vue'
import DrawingCanvas from '@/components/drawings/DrawingCanvas.vue'
import DrawingShareDialog from '@/components/drawings/DrawingShareDialog.vue'
import { apiDeleteDoc } from '@/api/board'
vi.mock('@/stores/session', () => ({ useSessionStore: () => ({ userId: 'member-a' }) }))
import {
  collectDrawing, fetchDrawing,
  deleteDrawing,
  fetchDrawingGroups, createDrawingGroup, deleteDrawingGroup, moveDrawing, copyDrawing, createDrawing, saveDrawingOrder,
  fetchDrawings,
  fetchDrawingLibrary,
  fetchDrawingVersions,
  renameDrawing,
  restoreDrawingVersion,
  saveDrawing,
  updateDrawingLibrary,
  type DrawingFile,
} from '@/api/drawings'

vi.mock('@/api/board', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/board')>(),
  apiDeleteDoc: vi.fn(),
}))

vi.mock('@/api/drawings', () => ({
  collectDrawing: vi.fn(), createDrawing: vi.fn(),
  fetchDrawingGroups: vi.fn().mockResolvedValue({ groups: [], assignments: [] }),
  createDrawingGroup: vi.fn(), renameDrawingGroup: vi.fn(), deleteDrawingGroup: vi.fn(), moveDrawing: vi.fn(), copyDrawing: vi.fn(), saveDrawingOrder: vi.fn(),
  deleteDrawing: vi.fn(),
  fetchDrawing: vi.fn(),
  fetchDrawings: vi.fn(),
  fetchDrawingLibrary: vi.fn().mockResolvedValue([]),
  updateDrawingLibrary: vi.fn().mockResolvedValue([]),
  fetchDrawingVersions: vi.fn(),
  renameDrawing: vi.fn(),
  restoreDrawingVersion: vi.fn(),
  saveDrawing: vi.fn(),
}))

vi.mock('@/utils/drawingDrafts', () => ({
  readDrawingSnapshot: vi.fn().mockResolvedValue(undefined),
  writeDrawingSnapshot: vi.fn().mockResolvedValue(undefined),
  forgetDrawingSnapshot: vi.fn().mockResolvedValue(undefined),
  readDrawingDraft: vi.fn().mockResolvedValue(null),
  removeDrawingDraft: vi.fn().mockResolvedValue(undefined),
  writeDrawingDraft: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/components/drawings/DrawingCanvas.vue', () => ({
  default: { props: ['snapMode', 'inactive'], template: '<div class="drawing-canvas-stub"></div>' },
}))
vi.mock('@/utils/drawingImageExport', () => ({ renderDrawingImage: vi.fn() }))

function drawing(patch: Partial<DrawingFile> = {}): DrawingFile {
  return {
    id: 'dr1',
    title: '测试草图',
    sceneJson: '{"type":"excalidraw","elements":[],"appState":{}}',
    revision: 5,
    createdAt: '2026-08-12T09:00:00',
    updatedAt: '2026-08-12T10:00:00',
    ...patch,
  }
}

describe('个人草图优化', () => {
  it('Mac 的目录、分组和画布在三个远端请求都挂起时可见', async () => {
    vi.stubGlobal('waoDesktop', { localDrawings: () => ({
      list: () => [drawing()], file: () => drawing(),
      groups: { groups: [{ id: 'g', name: '本机分组' }], assignments: [{ groupId: 'g', fileId: 'dr1' }] },
    }) })
    vi.mocked(fetchDrawings).mockReturnValueOnce(new Promise(() => {}))
    vi.mocked(fetchDrawingGroups).mockReturnValueOnce(new Promise(() => {}))
    vi.mocked(fetchDrawing).mockReturnValueOnce(new Promise(() => {}))
    const wrapper = mount(DrawingsView)
    try {
      await flushPromises()
      expect(wrapper.get('.file-open').text()).toContain('测试草图')
      expect(wrapper.text()).toContain('本机分组')
      expect(wrapper.find('.drawing-canvas-stub').exists()).toBe(true)
      expect(wrapper.text()).not.toContain('正在读取文件')
      expect(fetchDrawing).toHaveBeenCalled()
    } finally { wrapper.unmount(); vi.unstubAllGlobals() }
  })
  it('知识库顶栏已经提供标题时不显示第二个标题和改名入口', async () => {
    const wrapper = mount(DrawingsView, { props: { drawingId: 'dr1', embedded: true, externalTitle: true } })
    try {
      await flushPromises()
      expect(wrapper.find('.title-block').exists()).toBe(false)
      expect(wrapper.find('.rename-current').exists()).toBe(false)
      expect(wrapper.find('.drawing-canvas-stub').exists()).toBe(true)
    } finally { wrapper.unmount() }
  })
  it('内嵌个人画板支持改名，关闭前保存名称，失败不丢输入', async () => {
    const wrapper = mount(DrawingsView, { props: { drawingId: 'dr1', embedded: true } })
    await flushPromises()
    await wrapper.get('.title-trigger').trigger('click')
    await wrapper.get('[aria-label="草图名称"]').setValue('内嵌新名称')
    vi.mocked(renameDrawing).mockRejectedValueOnce(new Error('名称保存失败'))
    const view = wrapper.vm as unknown as { flush: () => Promise<void> }
    await expect(view.flush()).rejects.toThrow('名称保存失败')
    expect(wrapper.get<HTMLInputElement>('[aria-label="草图名称"]').element.value).toBe('内嵌新名称')
    vi.mocked(renameDrawing).mockResolvedValueOnce(drawing({ title: '内嵌新名称' }))
    await expect(view.flush()).resolves.toBeUndefined()
    expect(wrapper.get('.title-trigger').text()).toContain('内嵌新名称')
    wrapper.unmount()
  })
  it('内嵌画板退出前等待保存，失败保留草稿供重试', async () => {
    vi.mocked(fetchDrawing).mockResolvedValue(drawing())
    const wrapper = mount(DrawingsView, { props: { drawingId:'dr1', embedded:true } })
    await flushPromises()
    const canvas = wrapper.findComponent(DrawingCanvas)
    canvas.vm.$emit('change', '{"type":"excalidraw","elements":[{"id":"new"}],"appState":{}}')
    vi.mocked(saveDrawing).mockRejectedValueOnce(new Error('网络不可用'))
    const view = wrapper.vm as unknown as {flush:()=>Promise<void>}
    await expect(view.flush()).rejects.toThrow()
    expect(wrapper.text()).toContain('重试保存')
    vi.mocked(saveDrawing).mockResolvedValueOnce(drawing({revision:6}))
    await expect(view.flush()).resolves.toBeUndefined()
    expect(saveDrawing).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    vi.mocked(fetchDrawingGroups).mockResolvedValue({ groups: [], assignments: [] })
    localStorage.clear()
    sessionStorage.clear()
    window.history.replaceState({}, '', '/drawings?drawing=dr1')
    vi.mocked(fetchDrawings).mockResolvedValue([drawing()])
    vi.mocked(fetchDrawing).mockResolvedValue(drawing())
    vi.mocked(fetchDrawingVersions).mockResolvedValue([
      { revision: 5, createdAt: '2026-08-12T10:00:00' },
      { revision: 4, createdAt: '2026-08-12T09:50:00' },
      { revision: 3, createdAt: '2026-08-12T09:40:00' },
    ])
  })

  it('收录之前保存最后一笔，失败保持选择，成功后两处定位到同一画板', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/drawings', component: DrawingsView }, { path: '/knowledge', component: { template: '<div />' } },
    ] })
    await router.push('/drawings?drawing=dr1')
    const data = useDataStore()
    data.kbs = [{ id: 'work', name: '设计库', folders: [{ id: 'folder', name: '产品', docs: [] }] }] as never
    const w = mount(DrawingsView, { attachTo: document.body, props: { inWorkspace: true }, global: { plugins: [router] } })
    try {
      await flushPromises()
      const scene = '{"elements":[{"id":"changed"}]}'
      w.getComponent(DrawingCanvas).vm.$emit('change', scene)
      vi.mocked(saveDrawing).mockResolvedValueOnce(drawing({ revision: 6, sceneJson: scene }))
      vi.mocked(collectDrawing).mockRejectedValueOnce(Error('知识库目录已变更')).mockResolvedValueOnce({
        id: 'd', title: '测试草图', pageType: 'drawing', drawingId: 'dr1', kbId: 'work', folderId: 'folder', blocks: [],
      } as never)
      await w.get('.knowledge-link').trigger('click')
      await flushPromises()
      const select = async (index: number, value: string) => {
        const el = document.querySelectorAll<HTMLSelectElement>('.collect-form select')[index]!
        el.value = value
        el.dispatchEvent(new Event('change'))
        await flushPromises()
      }
      await select(0, 'work')
      await select(1, 'folder')
      const save = () => document.querySelector<HTMLButtonElement>('.dialog-footer button:last-child')!.click()
      save()
      await flushPromises()
      expect(saveDrawing).toHaveBeenCalledWith('dr1', scene, 5)
      expect(collectDrawing).toHaveBeenCalledWith('dr1', { kbId: 'work', folderId: 'folder', revision: 6 })
      expect(document.querySelector('.collect-form [role=alert]')?.textContent).toContain('目录已变更')
      save()
      await flushPromises()
      expect(router.currentRoute.value.query).toMatchObject({ kb: 'work', doc: 'd' })
      expect(data.kbs[0]!.folders[0]!.docs).toEqual(['d'])
      expect(data.docById('d')?.drawingId).toBe('dr1')
      expect(w.get('.knowledge-link').text()).toContain('在知识库定位')
      expect(w.get('.file-open').text()).toBe('测试草图')
      await w.get('[aria-label="搜索草图"]').setValue('设计库')
      expect(w.get('.file-open').text()).toBe('测试草图')
      expect(createDrawing).not.toHaveBeenCalled()
    } finally { w.unmount() }
  })

  it('独立窗口交接前提交最后一笔，遇到冲突则保留画板及本机草稿', async () => {
    const w = mount(DrawingsView, { props: { initialSidebarCollapsed: true } })
    try {
      await flushPromises()
      const canvas = w.findComponent(DrawingCanvas)
      expect(await w.vm.prepareWindowMove()).toEqual({ drawing: 'dr1', sidebar: false })
      const scene = '{"elements":[{"id":"edit"}]}'
      canvas.vm.$emit('change', scene)
      vi.mocked(saveDrawing).mockRejectedValueOnce(Object.assign(Error('版本冲突'), { status: 409 }))
      await expect(w.vm.prepareWindowMove()).rejects.toThrow()
      expect(saveDrawing).toHaveBeenCalledWith('dr1', scene, 5)
      expect(w.findComponent(DrawingCanvas).element).toBe(canvas.element)
      const { writeDrawingDraft } = await import('@/utils/drawingDrafts')
      expect(writeDrawingDraft).toHaveBeenCalledWith(expect.objectContaining({ id: 'dr1', sceneJson: scene }))
    } finally { w.unmount() }
  })

  it('桌面快速画图等目录就绪，只在可见的主画布新建一次', async () => {
    const request = ref(true)
    const visible = ref(false)
    vi.mocked(createDrawing).mockResolvedValue(drawing({ id: 'new1' }))
    const wrapper = mount(DrawingsView, { global: { provide: { 'wao-quick-drawing': request, [pageVisibleKey]: visible } } })
    try {
      await flushPromises()
      expect(createDrawing).not.toHaveBeenCalled()
      visible.value = true
      await flushPromises()
      expect(request.value).toBe(false)
      expect(createDrawing).toHaveBeenCalledTimes(1)
      visible.value = false
      await flushPromises()
      visible.value = true
      await flushPromises()
      expect(createDrawing).toHaveBeenCalledTimes(1)
    } finally { wrapper.unmount() }
  })

  it('草图工具栏默认对象吸附并记住本机模式', async () => {
    const wrapper = mount(DrawingsView, { props: { drawingId: 'dr1', embedded: true } })
    await flushPromises()
    const select = wrapper.get<HTMLSelectElement>('select[aria-label="草图吸附模式"]')
    expect(select.element.value).toBe('objects')
    await select.setValue('grid')
    expect(localStorage.getItem('wao:drawing-snap-mode:member-a')).toBe('grid')
    expect(wrapper.findComponent(DrawingCanvas).props('snapMode')).toBe('grid')
    expect(saveDrawing).not.toHaveBeenCalled()
    wrapper.unmount()

    const next = mount(DrawingsView, { props: { drawingId: 'dr1', embedded: true } })
    await flushPromises()
    const nextSelect = next.get<HTMLSelectElement>('select[aria-label="草图吸附模式"]')
    expect(nextSelect.element.value).toBe('grid')
    await nextSelect.setValue('objects')
    next.unmount()
  })

  it.each([false, true])('智能排版打开推荐布局预览，按是否有选区确定范围（选区 %s）', async (hasSelection) => {
    const apply = vi.fn()
    const prepare = vi.fn().mockResolvedValue({ changed: 0, moved: 0, routed: 0, skipped: 0, apply })
    const wrapper = mount(DrawingsView, { props: { drawingId: 'dr1', embedded: true } })
    await flushPromises()
    wrapper.findComponent(DrawingCanvas).vm.$emit('ready', { hasSelection: () => hasSelection, prepare })
    await flushPromises()
    expect(wrapper.get('.drawing-toolbar').text()).not.toMatch(/智能排版|已保存到账号/)
    await wrapper.get('.drawing-toolbar [aria-label="更多操作"]').trigger('click')
    await flushPromises()
    document.querySelector<HTMLButtonElement>('[role=menuitem][aria-label="智能排版"]')!.click()
    await vi.dynamicImportSettled()
    await flushPromises()
    expect(prepare).toHaveBeenCalledWith(
      { mode: 'layout', scope: hasSelection ? 'selection' : 'all', layout: 'smart' },
      expect.any(AbortSignal),
    )
    expect(apply).not.toHaveBeenCalled()
    expect(saveDrawing).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('普通入口只加载列表，不读取首个草图或历史版本', async () => {
    window.history.replaceState({}, '', '/drawings')
    const wrapper = mount(DrawingsView)
    await flushPromises()
    expect(fetchDrawing).not.toHaveBeenCalled()
    expect(fetchDrawingVersions).not.toHaveBeenCalled()
    expect(wrapper.find('.drawing-canvas-stub').exists()).toBe(false)
    await wrapper.get('.file-open').trigger('click')
    await flushPromises()
    expect(fetchDrawing).toHaveBeenCalledWith('dr1', expect.any(AbortSignal))
    wrapper.unmount()
  })

  it('再次进入恢复上次打开的草图，显式链接优先且无效记录安全回退', async () => {
    window.history.replaceState({}, '', '/drawings')
    const first = mount(DrawingsView)
    await flushPromises()
    await first.get('.file-open').trigger('click')
    await flushPromises()
    first.unmount()
    const second = mount(DrawingsView)
    await flushPromises()
    expect(second.find('.drawing-canvas-stub').exists()).toBe(true)
    expect(fetchDrawing).toHaveBeenLastCalledWith('dr1', expect.any(AbortSignal))
    second.unmount()
    localStorage.clear(); sessionStorage.clear() // pre-upgrade last-file preference
    localStorage.setItem('wao:last-drawing:member-a', 'missing')
    const third = mount(DrawingsView)
    await flushPromises()
    expect(third.find('.drawing-canvas-stub').exists()).toBe(false)
    expect(localStorage.getItem('wao:last-drawing:member-a')).toBeNull()
    third.unmount()
    localStorage.setItem('wao:last-drawing:member-a', 'other')
    window.history.replaceState({}, '', '/drawings?drawing=dr1')
    const linked = mount(DrawingsView)
    await flushPromises()
    expect(fetchDrawing).toHaveBeenLastCalledWith('dr1', expect.any(AbortSignal))
    linked.unmount()
  })

  it('刷新按原顺序恢复所有可访问页签，优先读取活动图并复用已确认版本', async () => {
    window.history.replaceState({}, '', '/drawings')
    const { readDrawingSnapshot } = await import('@/utils/drawingDrafts')
    const rows = ['a', 'b', 'c'].map(id => drawing({ id, title: id }))
    vi.mocked(fetchDrawings).mockResolvedValue(rows)
    vi.mocked(fetchDrawing).mockImplementation(async id => rows.find(f => f.id === id)!)
    const first = mount(DrawingsView)
    await flushPromises()
    for (const id of ['a', 'b', 'c', 'b']) {
      await first.get(`.file-open[title="${id}"]`).trigger('click')
      await flushPromises()
    }
    first.unmount()
    vi.mocked(readDrawingSnapshot).mockResolvedValueOnce(rows[1])
    vi.mocked(fetchDrawing).mockClear()
    const second = mount(DrawingsView)
    await flushPromises()
    expect(second.findAll('[data-drawing-tab]').map(el => el.text())).toEqual(['a','b','c'])
    expect(second.get('[aria-selected="true"]').text()).toBe('b')
    expect(fetchDrawing).toHaveBeenCalledExactlyOnceWith('b', expect.any(AbortSignal), rows[1])
    await second.get('[aria-label="关闭 a"]').trigger('click')
    await flushPromises()
    second.unmount()
    vi.mocked(fetchDrawings).mockResolvedValue([rows[0]!, rows[2]!])
    vi.mocked(fetchDrawing).mockRejectedValueOnce(Object.assign(new Error('已删除'), { status: 404 }))
    const third = mount(DrawingsView)
    await flushPromises()
    expect(third.find('[role="tablist"]').exists()).toBe(false)
    expect(third.get('.title-trigger').text()).toBe('c')
    expect(third.find('[role="tabpanel"]').exists()).toBe(false)
    await third.get('[aria-label="关闭 c"]').trigger('click')
    await flushPromises()
    expect(third.find('.title-trigger').exists()).toBe(false)
    third.unmount()
  })

  it('恢复读取失败时保留上次记录，内嵌画板不更改个人入口', async () => {
    localStorage.setItem('wao:last-drawing:member-a', 'dr1')
    window.history.replaceState({}, '', '/drawings')
    vi.mocked(fetchDrawing).mockRejectedValueOnce(new Error('网络不可用'))
    const failed = mount(DrawingsView)
    await flushPromises()
    expect(failed.text()).toContain('网络不可用')
    expect(localStorage.getItem('wao:last-drawing:member-a')).toBe('dr1')
    failed.unmount()
    const embedded = mount(DrawingsView, { props: { drawingId: 'other', embedded: true } })
    await flushPromises()
    expect(localStorage.getItem('wao:last-drawing:member-a')).toBe('dr1')
    embedded.unmount()
  })

  it('拖入分组并在分组中新建，保存归属后才展示', async () => {
    vi.mocked(fetchDrawingGroups).mockResolvedValue({ groups: [{ id: 'g1', name: '项目' }], assignments: [], order: [], revision: 0 })
    vi.mocked(moveDrawing).mockResolvedValue(undefined)
    vi.mocked(createDrawing).mockResolvedValue(drawing({ id: 'new1' }))
    vi.mocked(fetchDrawing).mockImplementation(async id => drawing({ id }))
    const wrapper = mount(DrawingsView, { attachTo: document.body })
    await flushPromises()
    const transfer = { effectAllowed: '', dropEffect: '', setData: vi.fn() }
    await wrapper.get('.file-row').trigger('dragstart', { dataTransfer: transfer })
    await wrapper.findAll('.group-header')[0]!.trigger('dragover', { dataTransfer: transfer })
    await wrapper.findAll('.group-header')[0]!.trigger('drop', { dataTransfer: transfer })
    await flushPromises()
    expect(moveDrawing).toHaveBeenCalledWith('dr1', 'g1')
    expect(wrapper.findAll('.drawing-group')[0]!.text()).toContain('测试草图')
    await wrapper.get('[aria-label="在项目新建草图"]').trigger('click'); await flushPromises()
    expect(createDrawing).toHaveBeenCalledWith(undefined, 'g1')
    expect(wrapper.findAll('.drawing-group')[0]!.findAll('.file-row')).toHaveLength(2)
    wrapper.unmount()
  })

  it('手动排序提交版本并在更新文件后保持顺序', async () => {
    vi.mocked(fetchDrawings).mockResolvedValue([drawing({ id: 'a', title: 'A' }), drawing({ id: 'b', title: 'B' })])
    vi.mocked(fetchDrawingGroups).mockResolvedValue({ groups: [], assignments: [], order: [], revision: 2 })
    vi.mocked(fetchDrawing).mockImplementation(async id => drawing({ id }))
    vi.mocked(saveDrawingOrder).mockResolvedValue(3)
    window.history.replaceState({}, '', '/drawings')
    const wrapper = mount(DrawingsView, { attachTo: document.body })
    await flushPromises()
    const transfer = { effectAllowed: '', dropEffect: '', setData: vi.fn() }
    await wrapper.findAll('.file-row')[1]!.trigger('dragstart', { dataTransfer: transfer })
    await wrapper.findAll('.file-row')[0]!.trigger('drop', { dataTransfer: transfer, clientY: 0 })
    await flushPromises()
    expect(saveDrawingOrder).toHaveBeenCalledWith(['f:b', 'f:a'], 2)
    expect(wrapper.findAll('.file-main strong').map(x => x.text())).toEqual(['B', 'A'])
    wrapper.unmount()
  })

  it('分组可拖动排序，也可从菜单用键盘上下移动', async () => {
    vi.mocked(fetchDrawingGroups).mockResolvedValue({ groups: [{ id: 'g1', name: '甲' }, { id: 'g2', name: '乙' }], assignments: [], order: [], revision: 0 })
    vi.mocked(saveDrawingOrder).mockResolvedValueOnce(1).mockResolvedValueOnce(2).mockResolvedValueOnce(3)
    const wrapper = mount(DrawingsView, { attachTo: document.body }); await flushPromises()
    const transfer = { effectAllowed: '', dropEffect: '', setData: vi.fn() }
    await wrapper.findAll('.group-header')[1]!.trigger('dragstart', { dataTransfer: transfer })
    await wrapper.findAll('.group-header')[0]!.trigger('drop', { dataTransfer: transfer }); await flushPromises()
    expect(saveDrawingOrder).toHaveBeenCalledWith(['g:g2', 'g:g1', 'f:dr1'], 0)
    expect(wrapper.findAll('.group-toggle').slice(0, 2).map(x => x.text())).toEqual(['乙 0', '甲 0'])
    await wrapper.get('[aria-label="甲的操作"]').trigger('click'); await flushPromises()
    ;(document.querySelector('[role=menuitem][aria-label="上移分组"]') as HTMLButtonElement).click(); await flushPromises()
    expect(saveDrawingOrder).toHaveBeenLastCalledWith(['g:g1', 'g:g2', 'f:dr1'], 1)
    await wrapper.findAll('.group-header')[0]!.trigger('dragstart', { dataTransfer: transfer })
    await wrapper.findAll('.group-header')[1]!.trigger('drop', { dataTransfer: transfer, clientY: 1 }); await flushPromises()
    expect(saveDrawingOrder).toHaveBeenLastCalledWith(['g:g2', 'g:g1', 'f:dr1'], 2)
    wrapper.unmount()
  })

  it('其他设备修改排序时不覆盖，重新读取后可重试', async () => {
    vi.mocked(fetchDrawings).mockResolvedValue([drawing({ id: 'a', title: 'A' }), drawing({ id: 'b', title: 'B' })])
    vi.mocked(fetchDrawingGroups).mockResolvedValueOnce({ groups: [], assignments: [], order: [], revision: 1 }).mockResolvedValueOnce({ groups: [], assignments: [], order: ['f:b', 'f:a'], revision: 2 })
    vi.mocked(saveDrawingOrder).mockRejectedValueOnce(new Error('排序已在其他页面修改'))
    window.history.replaceState({}, '', '/drawings')
    const wrapper = mount(DrawingsView, { attachTo: document.body }); await flushPromises()
    const transfer = { effectAllowed: '', dropEffect: '', setData: vi.fn() }
    await wrapper.findAll('.file-row')[1]!.trigger('dragstart', { dataTransfer: transfer })
    await wrapper.findAll('.file-row')[0]!.trigger('drop', { dataTransfer: transfer, clientY: 0 }); await flushPromises()
    expect(wrapper.findAll('.file-main strong').map(x => x.text())).toEqual(['A', 'B'])
    expect(wrapper.get('.group-error').text()).toContain('其他页面')
    await wrapper.get('.group-error button').trigger('click'); await flushPromises()
    expect(wrapper.findAll('.file-main strong').map(x => x.text())).toEqual(['B', 'A'])
    wrapper.unmount()
  })

  it('目录宽度支持键盘调整并按成员保存', async () => {
    const wrapper = mount(DrawingsView)
    await flushPromises()
    const separator = wrapper.get('[aria-label="草图目录宽度"]')
    await separator.trigger('keydown', { key: 'ArrowRight' })
    expect(separator.attributes('aria-valuenow')).toBe('264')
    expect(localStorage.getItem('wao:drawing-sidebar-width:member-a')).toBe('264')
    wrapper.unmount()
  })

  it('返回页签无感核对版本，云端变更不会覆盖并发输入', async () => {
    const visible = ref(true)
    const wrapper = mount(DrawingsView, { global: { provide: { [pageVisibleKey as symbol]: visible } } })
    await flushPromises()
    const original = wrapper.findComponent(DrawingCanvas).element
    visible.value = false; await wrapper.vm.$nextTick()
    vi.mocked(fetchDrawing).mockResolvedValueOnce(drawing())
    visible.value = true; await flushPromises()
    expect(wrapper.findComponent(DrawingCanvas).element).toBe(original)
    visible.value = false; await wrapper.vm.$nextTick()
    const canvas = wrapper.findComponent(DrawingCanvas)
    canvas.vm.$emit('change', '{"elements":[{"id":"local"}],"appState":{}}')
    vi.mocked(fetchDrawing).mockResolvedValueOnce(drawing({ revision: 6, sceneJson: '{"elements":[{"id":"remote"}],"appState":{}}' }))
    visible.value = true; await flushPromises()
    expect(wrapper.text()).toContain('本机修改已保留')
    expect(wrapper.findComponent(DrawingCanvas).element).toBe(original)
    wrapper.unmount()
  })

  it('超出解码内存预算时保留过渡画面，下一张就绪后才卸载旧编辑器', async () => {
    const first = drawing({ title: '大图' })
    const second = drawing({ id: 'dr2', title: '小图' })
    vi.mocked(fetchDrawings).mockResolvedValue([first, second])
    vi.mocked(fetchDrawing).mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    const wrapper = mount(DrawingsView)
    try {
      await flushPromises()
      const original = wrapper.getComponent(DrawingCanvas)
      original.vm.$emit('ready')
      original.vm.$emit('footprint', 256 * 1024 ** 2)
      await wrapper.get('button[title="小图"]').trigger('click')
      await flushPromises()
      const layers = wrapper.findAllComponents(DrawingCanvas)
      expect(layers).toHaveLength(2)
      layers[1]!.vm.$emit('ready')
      await wrapper.vm.$nextTick()
      expect(wrapper.findAllComponents(DrawingCanvas)).toHaveLength(1)
      expect(wrapper.getComponent(DrawingCanvas).element).toBe(layers[1]!.element)
      expect(wrapper.find('button[title="大图"]').exists()).toBe(true)
    } finally { wrapper.unmount() }
  })

  it.each(['unchanged', 'updated', 'denied'])('切回草图时先核对权限和修订，再决定是否复用已加载画布（%s）', async outcome => {
    const first = drawing({ title: '第一张' })
    const second = drawing({ id: 'dr2', title: '第二张' })
    vi.mocked(fetchDrawings).mockResolvedValue([first, second])
    vi.mocked(fetchDrawing).mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    const wrapper = mount(DrawingsView)
    try {
      await flushPromises()
      const firstCanvas = wrapper.getComponent(DrawingCanvas)
      expect(wrapper.get('.canvas-switch-status').text()).toContain('第一张')
      expect(wrapper.get('.canvas-shell').attributes('aria-busy')).toBe('true')
      firstCanvas.vm.$emit('ready')
      await wrapper.vm.$nextTick()
      expect(wrapper.find('.canvas-switch-status').exists()).toBe(false)
      await wrapper.get('button[title="第二张"]').trigger('click')
      await flushPromises()
      const secondCanvas = wrapper.findAllComponents(DrawingCanvas)[1]!
      firstCanvas.vm.$emit('ready')
      await wrapper.vm.$nextTick()
      expect(wrapper.get('.canvas-switch-status').text()).toContain('第二张')
      secondCanvas.vm.$emit('ready')
      await wrapper.vm.$nextTick()
      expect(wrapper.get('.parked-canvas').attributes('inert')).toBeDefined()
      expect(wrapper.get('.parked-canvas').element.contains(firstCanvas.element)).toBe(true)
      expect(wrapper.find('.canvas-switch-status').exists()).toBe(false)

      let complete!: () => void
      vi.mocked(fetchDrawing).mockReturnValueOnce(new Promise((resolve, reject) => {
        complete = () => {
          if (outcome === 'denied') reject(Object.assign(new Error('无权访问该草图'), { status: 404 }))
          else resolve(outcome === 'updated' ? { ...first, revision: 6, sceneJson: '{"elements":[{"id":"new"}],"appState":{}}' } : { ...first, title: '已改名' })
        }
      }))
      await wrapper.get('button[title="第一张"]').trigger('click')
      expect(fetchDrawing).toHaveBeenLastCalledWith('dr1', expect.any(AbortSignal), first)
      expect(wrapper.get('.title-trigger').text()).toBe('第二张')
      expect(wrapper.get('.canvas-switch-status').text()).toContain('第一张')
      complete()
      await flushPromises()
      if (outcome === 'denied') {
        expect(wrapper.get('.canvas-shell').attributes('aria-busy')).toBe('false')
        expect(wrapper.find('.canvas-switch-status').exists()).toBe(false)
        expect(wrapper.get('.title-trigger').text()).toBe('第二张')
        expect(wrapper.text()).toContain('无权访问该草图')
        expect(wrapper.findComponent(DrawingCanvas).element).toBe(secondCanvas.element)
      } else if (outcome === 'updated') {
        expect(wrapper.text()).toContain('版本 6')
        expect(wrapper.findAllComponents(DrawingCanvas)[1]!.element).not.toBe(firstCanvas.element)
      } else {
        expect(wrapper.get('.title-trigger').text()).toBe('已改名')
        expect(wrapper.findAllComponents(DrawingCanvas)[1]!.element).toBe(firstCanvas.element)
        expect(wrapper.find('.canvas-switch-status').exists()).toBe(false)
      }
    } finally {
      wrapper.unmount()
    }
  })

  it('从链接进入后切换画板，地址更新前不重新打开旧画板', async () => {
    const route = reactive({ query: { drawing: 'dr1' } })
    const replace = vi.fn()
    const files = ['dr1', 'dr2'].map(id => drawing({ id, title: id }))
    vi.mocked(fetchDrawings).mockResolvedValue(files)
    vi.mocked(fetchDrawing).mockImplementation(async id => files.find(file => file.id === id)!)
    const wrapper = mount(DrawingsView, { global: { provide: {
      [routeLocationKey as symbol]: route, [routerKey as symbol]: { replace },
    } } })
    try {
      await flushPromises()
      wrapper.getComponent(DrawingCanvas).vm.$emit('ready')
      await wrapper.get('.file-open[title="dr2"]').trigger('click')
      await flushPromises()
      expect(replace).toHaveBeenCalledTimes(1)
      expect(wrapper.get('.title-trigger').text()).toBe('dr2')
      route.query.drawing = 'dr2'
      await flushPromises()
      expect(vi.mocked(fetchDrawing).mock.calls.map(([id]) => id)).toEqual(['dr1', 'dr2'])
    } finally {
      wrapper.unmount()
    }
  })

  it('保留实例时显式草图链接仍可切换到目标文件', async () => {
    const route = reactive({ query: { drawing: 'dr1' } })
    vi.mocked(fetchDrawings).mockResolvedValue([drawing(), drawing({ id: 'dr2' })])
    vi.mocked(fetchDrawing).mockImplementation(async id => drawing({ id, title: id }))
    const wrapper = mount(DrawingsView, { global: { provide: { [routeLocationKey as symbol]: route } } })
    await flushPromises()
    expect(wrapper.get('.title-trigger').text()).toContain('dr1')
    route.query.drawing = 'dr2'; await flushPromises()
    expect(wrapper.get('.title-trigger').text()).toContain('dr2')
    wrapper.unmount()
  })

  it('Mac 工具栏和拖出的页签打开独立窗口，取消拖动不切换画布', async () => {
    const files = [drawing(), drawing({ id: 'dr2', title: '另一张草图' })]
    vi.mocked(fetchDrawings).mockResolvedValue(files)
    vi.mocked(fetchDrawing).mockImplementation(async id => files.find(file => file.id === id)!)
    vi.stubGlobal('waoDesktop', { drawingWindow: vi.fn() })
    const host = useDrawingWindow()
    const open = vi.spyOn(host, 'open').mockResolvedValue(undefined)
    const wrapper = mount(DrawingsView, { attachTo: document.body })
    try {
      await flushPromises()
      await wrapper.get('[aria-label="在独立窗口打开草图"]').trigger('click')
      expect(open).toHaveBeenCalledOnce()
      await wrapper.get('.file-open[title="另一张草图"]').trigger('click')
      await flushPromises()
      const tab = wrapper.get<HTMLElement>('[data-drawing-tab=dr1]').element
      tab.setPointerCapture = vi.fn()
      tab.hasPointerCapture = () => false
      const pointer = (type: string, clientX: number) => tab.dispatchEvent(new PointerEvent(type, { pointerId: 2, button: 0, clientX, clientY: 30 }))
      pointer('pointerdown', 100)
      pointer('pointercancel', -30)
      expect(open).toHaveBeenCalledOnce()
      pointer('pointerdown', 100)
      pointer('pointerup', -30)
      await flushPromises()
      expect(wrapper.get('[aria-selected=true]').attributes('data-drawing-tab')).toBe('dr1')
      expect(open).toHaveBeenCalledTimes(2)
    } finally { wrapper.unmount(); open.mockRestore(); vi.unstubAllGlobals() }
  })

  it('多张草图各自保留页签和画布，切回只校验已有快照，关闭才释放', async () => {
    const files = ['dr1', 'dr2', 'dr3'].map((id, index) => drawing({ id, title: `草图 ${index + 1}` }))
    vi.mocked(fetchDrawings).mockResolvedValue(files.map(file => ({ ...file })))
    vi.mocked(fetchDrawing).mockImplementation(async id => files.find(file => file.id === id)!)
    const wrapper = mount(DrawingsView, { attachTo: document.body })
    const activeCanvas = () => wrapper.findAllComponents(DrawingCanvas).find(canvas => !canvas.props('inactive'))!
    try {
      await flushPromises()
      const first = activeCanvas()
      first.vm.$emit('ready')
      await wrapper.get('.file-open[title="草图 2"]').trigger('click')
      await flushPromises()
      const second = activeCanvas()
      second.vm.$emit('ready')
      await wrapper.get('.file-open[title="草图 3"]').trigger('click')
      await flushPromises()
      activeCanvas().vm.$emit('ready')
      await wrapper.vm.$nextTick()

      const tab = (id: string) => wrapper.get<HTMLButtonElement>(`[role="tab"][data-drawing-tab="${id}"]`)
      expect(wrapper.findAll('[role="tab"]')).toHaveLength(3)
      expect(wrapper.findAll('.parked-canvas[inert]')).toHaveLength(2)
      tab('dr3').element.focus()
      await tab('dr3').trigger('keydown', { key: 'Home' })
      expect(document.activeElement).toBe(tab('dr1').element)
      await tab('dr1').trigger('click')
      await flushPromises()
      expect(fetchDrawing).toHaveBeenLastCalledWith('dr1', expect.any(AbortSignal), files[0])
      expect(activeCanvas().element).toBe(first.element)
      expect(tab('dr1').attributes('aria-selected')).toBe('true')

      await wrapper.get('[aria-label="关闭 草图 3"]').trigger('click')
      await flushPromises()
      expect(wrapper.findAll('[role="tab"]')).toHaveLength(2)
      expect(activeCanvas().element).toBe(first.element)
      await tab('dr1').trigger('keydown', { key: 'Delete' })
      await flushPromises()
      expect(fetchDrawing).toHaveBeenLastCalledWith('dr2', expect.any(AbortSignal), files[1])
      expect(activeCanvas().element).toBe(second.element)
      expect(wrapper.findAllComponents(DrawingCanvas)).toHaveLength(1)

      await wrapper.get('.file-open[title="草图 1"]').trigger('click')
      await flushPromises()
      expect(fetchDrawing).toHaveBeenLastCalledWith('dr1', expect.any(AbortSignal))
      expect(activeCanvas().element).not.toBe(first.element)
    } finally {
      wrapper.unmount()
    }
  })

  it('仅有一张草图时快捷关闭也要保护未能保存的操作', async () => {
    const wrapper = mount(DrawingsView)
    try {
      await flushPromises()
      vi.mocked(saveDrawing).mockRejectedValueOnce(new Error('保存失败'))
      const canvas = wrapper.getComponent(DrawingCanvas)
      canvas.vm.$emit('change', '{"elements":[{"id":"draft"}],"appState":{}}')
      expect(wrapper.vm.closeActiveDrawing()).toBe(true)
      await flushPromises()
      expect(saveDrawing).toHaveBeenCalledWith('dr1', expect.stringContaining('draft'), 5)
      expect(wrapper.getComponent(DrawingCanvas).element).toBe(canvas.element)
      expect(wrapper.text()).toContain('保存失败')
    } finally { wrapper.unmount() }
  })

  it('关闭当前页签必须先保存，失败时保留编辑器和本机草稿', async () => {
    const first = drawing()
    const second = drawing({ id: 'dr2', title: '另一张草图' })
    vi.mocked(fetchDrawings).mockResolvedValue([first, second])
    vi.mocked(fetchDrawing).mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    vi.mocked(saveDrawing).mockRejectedValueOnce(new Error('保存失败'))
    const wrapper = mount(DrawingsView)
    try {
      await flushPromises()
      await wrapper.get('.file-open[title="另一张草图"]').trigger('click')
      await flushPromises()
      const canvas = wrapper.getComponent(DrawingCanvas)
      canvas.vm.$emit('change', '{"elements":[{"id":"draft"}],"appState":{}}')
      await wrapper.get('[aria-label="关闭 另一张草图"]').trigger('click')
      await flushPromises()
      expect(saveDrawing).toHaveBeenCalledWith('dr2', expect.stringContaining('draft'), 5)
      expect(fetchDrawing).toHaveBeenCalledTimes(2)
      expect(wrapper.findAll('[role="tab"]')).toHaveLength(2)
      expect(wrapper.getComponent(DrawingCanvas).element).toBe(canvas.element)
      expect(wrapper.text()).toContain('保存失败')
    } finally {
      wrapper.unmount()
    }
  })

  it('超出后台编辑器数量时仍可用已下载场景打开较早的页签', async () => {
    const files = Array.from({ length: 6 }, (_, i) => drawing({ id: `dr${i + 1}`, title: `草图 ${i + 1}` }))
    vi.mocked(fetchDrawings).mockResolvedValue(files.map(file => ({ ...file })))
    vi.mocked(fetchDrawing).mockImplementation(async id => files.find(file => file.id === id)!)
    const wrapper = mount(DrawingsView)
    const activeCanvas = () => wrapper.findAllComponents(DrawingCanvas).find(canvas => !canvas.props('inactive'))!
    try {
      await flushPromises()
      const first = activeCanvas().element
      activeCanvas().vm.$emit('ready')
      for (const file of files.slice(1)) {
        await wrapper.get(`.file-open[title="${file.title}"]`).trigger('click')
        await flushPromises()
        activeCanvas().vm.$emit('ready')
        await wrapper.vm.$nextTick()
      }
      expect(wrapper.findAll('[role="tab"]')).toHaveLength(6)
      expect(wrapper.findAllComponents(DrawingCanvas)).toHaveLength(5)
      await wrapper.get('[data-drawing-tab="dr1"]').trigger('click')
      await flushPromises()
      expect(fetchDrawing).toHaveBeenLastCalledWith('dr1', expect.any(AbortSignal), files[0])
      expect(activeCanvas().element).not.toBe(first)
    } finally {
      wrapper.unmount()
    }
  })

  it('后台版本变化时刷新画布，权限失效时不继续展示缓存', async () => {
    const visible = ref(true)
    const wrapper = mount(DrawingsView, { global: { provide: { [pageVisibleKey as symbol]: visible } } })
    await flushPromises()
    const firstCanvas = wrapper.findComponent(DrawingCanvas).element
    visible.value = false; await wrapper.vm.$nextTick()
    vi.mocked(fetchDrawing).mockResolvedValueOnce(drawing({ revision: 6, sceneJson: '{"elements":[{"id":"remote"}],"appState":{}}' }))
    visible.value = true; await flushPromises()
    expect(wrapper.findComponent(DrawingCanvas).element).not.toBe(firstCanvas)
    expect(wrapper.text()).toContain('版本 6')
    visible.value = false; await wrapper.vm.$nextTick()
    vi.mocked(fetchDrawing).mockRejectedValueOnce(Object.assign(new Error('无权访问'), { status: 404 }))
    visible.value = true; await flushPromises()
    expect(wrapper.findComponent(DrawingCanvas).exists()).toBe(false)
    expect(wrapper.text()).toContain('当前账号无权访问')
    wrapper.unmount()
  })

  it('分组读取失败可重试，不阻止打开已有草图', async () => {
    vi.mocked(fetchDrawingGroups).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ groups: [{ id: 'g1', name: '项目' }], assignments: [] })
    const wrapper = mount(DrawingsView)
    await flushPromises()
    expect(wrapper.get('.group-error').text()).toContain('读取失败')
    expect(wrapper.find('.drawing-canvas-stub').exists()).toBe(true)
    await wrapper.get('.group-error button').trigger('click'); await flushPromises()
    expect(wrapper.find('.group-error').exists()).toBe(false)
    expect(wrapper.get('.drawing-group').text()).toContain('项目')
    wrapper.unmount()
  })

  it('右键菜单支持创建分组并把文件移入分组', async () => {
    vi.mocked(createDrawingGroup).mockResolvedValue({ id: 'g1', name: '项目' })
    vi.mocked(moveDrawing).mockResolvedValue(undefined)
    const wrapper = mount(DrawingsView, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('.file-row').trigger('contextmenu')
    await flushPromises()
    ;(document.querySelector('[role=menuitem][aria-label="新建分组"]') as HTMLButtonElement).click()
    await flushPromises()
    const input = document.querySelector('.name-dialog input') as HTMLInputElement
    input.value = '项目'; input.dispatchEvent(new Event('input', { bubbles: true }))
    ;(document.querySelector('.name-dialog') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flushPromises()
    expect(createDrawingGroup).toHaveBeenCalledWith('项目')
    await wrapper.get('.file-row').trigger('contextmenu'); await flushPromises()
    ;(document.querySelector('[role=menuitem][aria-label="移至 项目"]') as HTMLButtonElement).click()
    await flushPromises()
    expect(moveDrawing).toHaveBeenCalledWith('dr1', 'g1')
    expect(wrapper.findAll('.drawing-group')[0]!.text()).toContain('测试草图')
    wrapper.unmount()
  })

  it('支持删除自建分组且不丢失当前未保存画布，未分组不可删除', async () => {
    vi.mocked(fetchDrawingGroups).mockResolvedValue({
      groups: [{ id: 'g1', name: '项目' }],
      assignments: [{ fileId: 'dr1', groupId: 'g1' }],
      order: ['g:g1', 'f:dr1'],
      revision: 1,
    })
    vi.mocked(deleteDrawingGroup).mockResolvedValue(undefined)
    const wrapper = mount(DrawingsView, { attachTo: document.body })
    const deleteMenuItem = () => document.querySelector<HTMLButtonElement>('[role=menuitem][aria-label="删除分组"]')
    const dialogButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')]
      .find(button => button.textContent?.trim() === label)
    try {
      await flushPromises()
      // 模拟当前画布有未保存编辑
      wrapper.findComponent(DrawingCanvas).vm.$emit('change', '{"type":"excalidraw","elements":[{"id":"unsaved"}],"appState":{}}')
      await flushPromises()
      expect(wrapper.find('.save-button').exists()).toBe(true)

      // 「未分组」没有更多菜单按钮
      expect(wrapper.find('[aria-label="未分组的操作"]').exists()).toBe(false)

      // 删除「项目」分组
      await wrapper.get('[aria-label="项目的操作"]').trigger('click')
      await flushPromises()
      expect(deleteMenuItem()?.classList.contains('danger')).toBe(true)
      deleteMenuItem()!.click()
      await flushPromises()
      expect(document.querySelector('[role=dialog]')?.textContent).toContain('该分组下的 1 张画板不会被删除，将保留并移至「未分组」')

      dialogButton('删除分组')!.click()
      await flushPromises()
      expect(deleteDrawingGroup).toHaveBeenCalledExactlyOnceWith('g1')
      expect(deleteDrawing).not.toHaveBeenCalled()
      expect(wrapper.findAll('.drawing-group')).toHaveLength(1)
      expect(wrapper.get('.drawing-group').text()).toContain('未分组')
      expect(wrapper.get('.drawing-group').text()).toContain('测试草图')
      // 当前打开的画布与未保存状态保持不变
      expect(wrapper.get('.title-trigger').text()).toBe('测试草图')
      expect(wrapper.find('.save-button').exists()).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })

  it('从列表确认删除所点的个人草图，保留正在打开的画布', async () => {
    const target = drawing({ id: 'dr2', title: '待删除草图' })
    vi.mocked(fetchDrawings).mockResolvedValue([drawing(), target])
    vi.mocked(deleteDrawing).mockResolvedValue(null)
    const wrapper = mount(DrawingsView, { attachTo: document.body })
    const deleteAction = () => document.querySelector<HTMLButtonElement>('[role=menuitem][aria-label="删除"]')
    const dialogButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')]
      .find(button => button.textContent?.trim() === label)!
    try {
      await flushPromises()
      await wrapper.get('button[title="待删除草图"]').trigger('contextmenu')
      await flushPromises()
      expect(deleteAction()?.classList.contains('danger')).toBe(true)
      deleteAction()!.click()
      await flushPromises()
      expect(document.querySelector('[role=dialog]')?.textContent).toContain('待删除草图')
      dialogButton('取消').click()
      await flushPromises()
      expect(deleteDrawing).not.toHaveBeenCalled()

      await wrapper.get('button[aria-label="待删除草图的操作"]').trigger('click')
      await flushPromises()
      deleteAction()!.click()
      await flushPromises()
      dialogButton('移入回收站').click()
      await flushPromises()
      expect(deleteDrawing).toHaveBeenCalledExactlyOnceWith('dr2')
      expect(wrapper.find('button[title="待删除草图"]').exists()).toBe(false)
      expect(wrapper.get('.title-trigger').text()).toBe('测试草图')
    } finally {
      wrapper.unmount()
    }
  })

  it('个人草图和知识库草图都可从目录行右侧打开同一分享弹窗', async () => {
    const linked = drawing({ id: 'dr3', title: '知识库草图', kbId: 'kb1', docId: 'doc1', canShare: true })
    vi.mocked(fetchDrawings).mockResolvedValue([drawing(), linked])
    const wrapper = mount(DrawingsView, { attachTo: document.body, global: { stubs: { DrawingShareDialog: true } } })
    try {
      await flushPromises()
      for (const file of [drawing(), linked]) {
        await wrapper.get(`[aria-label="${file.title}的操作"]`).trigger('click')
        await flushPromises()
        document.querySelector<HTMLButtonElement>('[role=menuitem][aria-label="分享链接"]')!.click()
        await flushPromises()
        expect(wrapper.getComponent(DrawingShareDialog).props()).toEqual({ drawingId: file.id, title: file.title })
        wrapper.getComponent(DrawingShareDialog).vm.$emit('close')
        await flushPromises()
      }
    } finally {
      wrapper.unmount()
    }
  })

  it.each([true, false])('知识库画板的工具栏根据分享权限显示入口（%s）', async (canShare) => {
    vi.mocked(fetchDrawing).mockResolvedValue(drawing({ docId: 'doc1', kbId: 'kb1', canShare }))
    const wrapper = mount(DrawingsView, {
      props: { drawingId: 'dr1', embedded: true },
      global: { stubs: { DrawingShareDialog: true } },
    })
    try {
      await flushPromises()
      const share = wrapper.find('[aria-label="分享草图"]')
      expect(share.exists()).toBe(canShare)
      expect(wrapper.find('[aria-label="分享到聊天"]').exists()).toBe(false)
      if (canShare) {
        await share.trigger('click')
        await flushPromises()
        expect(document.querySelector('[role=menuitem][aria-label="分享到聊天"]')).toBeTruthy()
        document.querySelector<HTMLButtonElement>('[role=menuitem][aria-label="分享链接"]')!.click()
        await flushPromises()
        expect(wrapper.getComponent(DrawingShareDialog).props('drawingId')).toBe('dr1')
      }
    } finally {
      wrapper.unmount()
    }
  })

  it('知识库草图通过文档回收站删除，失败保留行并允许重试', async () => {
    const linked = drawing({ id: 'dr3', title: '知识库草图', kbId: 'kb1', docId: 'doc1' })
    vi.mocked(fetchDrawings).mockResolvedValue([drawing(), linked])
    vi.mocked(apiDeleteDoc).mockRejectedValueOnce(new Error('文档删除失败')).mockResolvedValueOnce(undefined)
    const wrapper = mount(DrawingsView, { attachTo: document.body })
    const dialogButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')]
      .find(button => button.textContent?.trim() === label)!
    try {
      await flushPromises()
      await wrapper.get('button[title="知识库草图"]').trigger('contextmenu')
      await flushPromises()
      document.querySelector<HTMLButtonElement>('[role=menuitem][aria-label="删除"]')!.click()
      await flushPromises()
      expect(document.querySelector('[role=dialog]')?.textContent).toContain('7 天内可恢复')
      expect(apiDeleteDoc).not.toHaveBeenCalled()
      dialogButton('移入回收站').click()
      await flushPromises()
      expect(apiDeleteDoc).toHaveBeenCalledExactlyOnceWith('doc1')
      expect(document.querySelector('[role=dialog] [role=alert]')?.textContent).toContain('文档删除失败')
      expect(wrapper.find('button[title="知识库草图"]').exists()).toBe(true)

      dialogButton('重试').click()
      await flushPromises()
      expect(apiDeleteDoc).toHaveBeenNthCalledWith(2, 'doc1')
      expect(deleteDrawing).not.toHaveBeenCalled()
      expect(wrapper.find('button[title="知识库草图"]').exists()).toBe(false)
      expect(wrapper.get('.title-trigger').text()).toBe('测试草图')
    } finally {
      wrapper.unmount()
    }
  })

  it('复制已保存草图并保留分组', async () => {
    vi.mocked(fetchDrawingGroups).mockResolvedValueOnce({ groups: [{ id: 'g1', name: '项目' }], assignments: [{ fileId: 'dr1', groupId: 'g1' }] }).mockResolvedValueOnce({ groups: [{ id: 'g1', name: '项目' }], assignments: [{ fileId: 'dr1', groupId: 'g1' }, { fileId: 'copy1', groupId: 'g1' }] })
    vi.mocked(copyDrawing).mockResolvedValue(drawing({ id: 'copy1', title: '测试草图 副本' }))
    vi.mocked(fetchDrawing).mockImplementation(async id => drawing({ id, title: id === 'copy1' ? '测试草图 副本' : '测试草图' }))
    const wrapper = mount(DrawingsView, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('.file-row').trigger('contextmenu'); await flushPromises()
    ;(document.querySelector('[role=menuitem][aria-label="复制当前文件"]') as HTMLButtonElement).click()
    await flushPromises()
    expect(copyDrawing).toHaveBeenCalledWith('dr1')
    expect(wrapper.get('.title-trigger').text()).toContain('副本')
    expect(wrapper.findAll('.drawing-group')[0]!.text()).toContain('测试草图 副本')
    wrapper.unmount()
  })

  it('导出当前画布的源文件包含尚未保存的内容', async () => {
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const wrapper = mount(DrawingsView, { attachTo: document.body })
    await flushPromises()
    const scene = '{"type":"excalidraw","elements":[{"id":"local"}],"appState":{}}'
    wrapper.findComponent(DrawingCanvas).vm.$emit('change', scene)
    await wrapper.get('.file-row').trigger('contextmenu'); await flushPromises()
    ;(document.querySelector('[role=menuitem][aria-label="导出源文件"]') as HTMLButtonElement).click()
    await flushPromises()
    expect(create).toHaveBeenCalledOnce()
    const exported = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsText(create.mock.calls[0]![0] as Blob)
    })
    expect(exported).toBe(scene)
    expect(click).toHaveBeenCalledOnce()
    expect(saveDrawing).not.toHaveBeenCalled()
    wrapper.unmount(); create.mockRestore(); revoke.mockRestore(); click.mockRestore()
  })

  it('保存失败时不复制草图并保留当前内容', async () => {
    const wrapper = mount(DrawingsView, { attachTo: document.body })
    await flushPromises()
    const canvas = wrapper.findComponent(DrawingCanvas)
    canvas.vm.$emit('change', '{"type":"excalidraw","elements":[{"id":"x"}],"appState":{}}')
    vi.mocked(saveDrawing).mockRejectedValueOnce(new Error('保存失败'))
    await wrapper.get('.file-row').trigger('contextmenu'); await flushPromises()
    ;(document.querySelector('[role=menuitem][aria-label="复制当前文件"]') as HTMLButtonElement).click()
    await flushPromises()
    expect(copyDrawing).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('保存失败')
    wrapper.unmount()
  })

  it('显式链接不等待目录，展开时才读取最近三个版本', async () => {
    let resolveDirectory!: (files: DrawingFile[]) => void
    vi.mocked(fetchDrawings).mockReturnValueOnce(new Promise(resolve => { resolveDirectory = resolve }))
    const wrapper = mount(DrawingsView)
    await flushPromises()

    expect(wrapper.find('.drawing-canvas-stub').exists()).toBe(true)
    expect(saveDrawing).not.toHaveBeenCalled()
    expect(fetchDrawingVersions).not.toHaveBeenCalled()
    const history = wrapper.get<HTMLDetailsElement>('.version-menu')
    history.element.open = true
    await vi.waitFor(() => expect(wrapper.findAll('.version-popover button')).toHaveLength(3))
    expect(fetchDrawingVersions).toHaveBeenCalledWith('dr1')
    expect(wrapper.text()).toContain('最近三个有效版本')
    resolveDirectory([drawing()])
    await flushPromises()
    wrapper.unmount()
  })

  it('点击标题后直接改名并同步文件列表', async () => {
    vi.mocked(renameDrawing).mockResolvedValue(drawing({ title: '演示草图' }))
    const wrapper = mount(DrawingsView)
    await flushPromises()

    await wrapper.get('.title-trigger').trigger('click')
    const input = wrapper.get('input[aria-label="草图名称"]')
    await input.setValue('演示草图')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()

    expect(renameDrawing).toHaveBeenCalledWith('dr1', '演示草图')
    expect(wrapper.get('.title-trigger').text()).toContain('演示草图')
    expect(wrapper.get('.file-main strong').text()).toBe('演示草图')
    expect(wrapper.get('.file-row').text()).toBe('演示草图')
    expect(wrapper.find('.file-actions').exists()).toBe(false)
    expect(wrapper.get('.drawing-meta').text()).not.toContain('编辑于')
    expect(wrapper.find('.drawing-meta [title=删除]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('全屏按钮只把草图工作区送入浏览器全屏', async () => {
    const requestFullscreen = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
      configurable: true,
      value: requestFullscreen,
    })
    const wrapper = mount(DrawingsView)
    await flushPromises()

    await wrapper.get('.fullscreen-button').trigger('click')
    await flushPromises()

    expect(requestFullscreen).toHaveBeenCalledOnce()
    expect(requestFullscreen.mock.instances[0]).toBe(wrapper.get('.drawings-page').element)
    wrapper.unmount()
  })

  it('恢复历史场景时携带当前乐观锁版本并刷新为新版本', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    vi.mocked(restoreDrawingVersion).mockResolvedValue(
      drawing({ revision: 6, sceneJson: '{"elements":[{"id":"old"}],"appState":{}}' }),
    )
    const wrapper = mount(DrawingsView)
    await flushPromises()

    wrapper.get<HTMLDetailsElement>('.version-menu').element.open = true
    await vi.waitFor(() => expect(wrapper.findAll('.version-popover button')).toHaveLength(3))
    await wrapper.findAll('.version-popover button')[1]!.trigger('click')
    await flushPromises()

    expect(restoreDrawingVersion).toHaveBeenCalledWith('dr1', 4, 5)
    expect(wrapper.text()).toContain('版本 6')
    expect(fetchDrawingVersions).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })
  it('知识库内嵌打开同一画板并可重命名和编辑，不读取个人列表', async () => {
    vi.mocked(fetchDrawing).mockResolvedValue(drawing({ docId: 'doc1', kbId: 'kb1' }))
    const wrapper = mount(DrawingsView, { props: { drawingId: 'dr1', embedded: true } })
    await flushPromises()
    expect(fetchDrawing).toHaveBeenCalledWith('dr1', expect.any(AbortSignal))
    expect(fetchDrawings).not.toHaveBeenCalled()
    expect(wrapper.find('.file-sidebar').exists()).toBe(false)
    expect(wrapper.find('.title-trigger').exists()).toBe(true)
    expect(wrapper.find('.drawing-canvas-stub').exists()).toBe(true)
    vi.mocked(renameDrawing).mockResolvedValueOnce(drawing({docId:'doc1',kbId:'kb1',title:'知识库新名称'}))
    expect(wrapper.find('.rename-current').exists()).toBe(false)
    await wrapper.get('.title-trigger').trigger('click')
    await wrapper.get('[aria-label="草图名称"]').setValue('知识库新名称')
    await wrapper.get('[aria-label="草图名称"]').trigger('keydown',{key:'Enter'})
    await flushPromises()
    expect(renameDrawing).toHaveBeenCalledWith('dr1','知识库新名称')
    wrapper.findComponent(DrawingCanvas).vm.$emit('change','{"elements":[{"id":"linked-edit"}],"appState":{}}')
    vi.mocked(saveDrawing).mockResolvedValueOnce(drawing({docId:'doc1',kbId:'kb1',title:'知识库新名称',revision:6}))
    await (wrapper.vm as unknown as {flush:()=>Promise<void>}).flush()
    expect(saveDrawing).toHaveBeenCalledWith('dr1',expect.stringContaining('linked-edit'),5)
    wrapper.unmount()
  })

  it('收到 409 或「内容已修改」报错后立即进入 conflict、清空 pendingSave 且后续绘制不再死循环自动保存', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mount(DrawingsView, { props: { drawingId: 'dr1', embedded: true } })
      await flushPromises()

      vi.mocked(saveDrawing).mockRejectedValueOnce(new Error('内容已修改，请刷新后重试'))
      wrapper.findComponent(DrawingCanvas).vm.$emit('change', '{"elements":[{"id":"s1"}],"appState":{}}')
      await vi.advanceTimersByTimeAsync(1_200)
      await flushPromises()

      expect(saveDrawing).toHaveBeenCalledTimes(1)
      expect(wrapper.find('.error-banner.conflict').exists()).toBe(true)
      expect(wrapper.find('.error-banner.conflict').text()).toContain('下载本机草稿')
      expect(wrapper.find('.error-banner.conflict').text()).toContain('重新读取云端')
      expect(wrapper.find('.error-banner.conflict').text()).not.toContain('重试保存')

      const { writeDrawingDraft } = await import('@/utils/drawingDrafts')
      const draftCalls = vi.mocked(writeDrawingDraft).mock.calls
      const lastDraft = draftCalls[draftCalls.length - 1]?.[0]
      expect(lastDraft?.id).toBe('dr1')
      expect(lastDraft?.pendingSave).toBeUndefined()

      // 继续绘制不应重新触发自动保存循环
      wrapper.findComponent(DrawingCanvas).vm.$emit('change', '{"elements":[{"id":"s1"},{"id":"s2"}],"appState":{}}')
      await vi.advanceTimersByTimeAsync(3_000)
      await flushPromises()
      expect(saveDrawing).toHaveBeenCalledTimes(1)
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('收到本地同步自收敛修订事件后静默对齐版本号，后续编辑携带对齐版本保存', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mount(DrawingsView, { props: { drawingId: 'dr1', embedded: true } })
      await flushPromises()

      // 模拟本地连续保存两次（5 -> 6 -> 7）
      vi.mocked(saveDrawing)
        .mockResolvedValueOnce(drawing({ revision: 6, sceneJson: '{"elements":[{"id":"e1"}],"appState":{}}' }))
        .mockResolvedValueOnce(drawing({ revision: 7, sceneJson: '{"elements":[{"id":"e2"}],"appState":{}}' }))
      wrapper.findComponent(DrawingCanvas).vm.$emit('change', '{"elements":[{"id":"e1"}],"appState":{}}')
      await vi.advanceTimersByTimeAsync(1_200)
      await flushPromises()
      wrapper.findComponent(DrawingCanvas).vm.$emit('change', '{"elements":[{"id":"e2"}],"appState":{}}')
      await vi.advanceTimersByTimeAsync(1_200)
      await flushPromises()

      // 模拟后台 sync/pull 将服务端版本收敛回 6，并广播自收敛事件
      window.dispatchEvent(new CustomEvent('wao-drawing-revisions', {
        detail: { dr1: { revision: 6, syncedFromRevision: 7 } },
      }))
      await flushPromises()

      vi.mocked(saveDrawing).mockResolvedValueOnce(
        drawing({ revision: 7, sceneJson: '{"elements":[{"id":"e3"}],"appState":{}}' }),
      )
      wrapper.findComponent(DrawingCanvas).vm.$emit('change', '{"elements":[{"id":"e3"}],"appState":{}}')
      await vi.advanceTimersByTimeAsync(1_200)
      await flushPromises()

      expect(saveDrawing).toHaveBeenLastCalledWith('dr1', '{"elements":[{"id":"e3"}],"appState":{}}', 6)
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('embedded 画板冲突时切换 tabKind 路由落盘草稿后直接放行，delegateRouteLeave 时不注册重复守卫', async () => {
    vi.useFakeTimers()
    try {
      const makeRouter = (delegate: boolean) => createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/drawings', component: DrawingsView, props: { drawingId: 'dr1', embedded: true, delegateRouteLeave: delegate }, meta: { tabKind: 'module' } },
          { path: '/todo', component: { template: '<div class="todo">待办</div>' }, meta: { tabKind: 'module' } },
        ],
      })

      // 1. 未委托（embedded 独立挂载）时遇到 409 冲突，本机草稿落盘后允许切至 /todo
      const routerA = makeRouter(false)
      await routerA.push('/drawings')
      await routerA.isReady()
      const wrapperA = mount({ template: '<router-view />' }, { global: { plugins: [routerA] } })
      await flushPromises()
      vi.mocked(saveDrawing).mockRejectedValueOnce(new Error('内容已修改，请刷新后重试'))
      wrapperA.findComponent(DrawingCanvas).vm.$emit('change', '{"elements":[{"id":"c1"}],"appState":{}}')
      await vi.advanceTimersByTimeAsync(1_200)
      await flushPromises()
      expect(wrapperA.find('.error-banner.conflict').exists()).toBe(true)
      await routerA.push('/todo')
      await flushPromises()
      expect(routerA.currentRoute.value.path).toBe('/todo')
      wrapperA.unmount()

      // 2. delegateRouteLeave 为 true 时，即使本机草稿写入失败也不由子组件静默拦截路由
      const { writeDrawingDraft } = await import('@/utils/drawingDrafts')
      vi.mocked(writeDrawingDraft).mockRejectedValueOnce(new Error('磁盘已满'))
      const routerB = makeRouter(true)
      await routerB.push('/drawings')
      await routerB.isReady()
      const wrapperB = mount({ template: '<router-view />' }, { global: { plugins: [routerB] } })
      await flushPromises()
      wrapperB.findComponent(DrawingCanvas).vm.$emit('change', '{"elements":[{"id":"c2"}],"appState":{}}')
      await flushPromises()
      await routerB.push('/todo')
      await flushPromises()
      expect(routerB.currentRoute.value.path).toBe('/todo')
      wrapperB.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('独立 DrawingsView 处于冲突态时，关闭激活页签与后台草稿页签均不死锁、不覆盖云端且保留本机草稿', async () => {
    window.history.replaceState({}, '', '/drawings?drawing=dr2')
    const first = drawing({ id: 'dr1', title: '草图一', revision: 5 })
    const second = drawing({ id: 'dr2', title: '草图二', revision: 5 })
    vi.mocked(fetchDrawings).mockResolvedValue([first, second])
    vi.mocked(fetchDrawing).mockImplementation(async id => (id === 'dr1' ? first : second))
    const { readDrawingDraft, writeDrawingDraft, removeDrawingDraft } = await import('@/utils/drawingDrafts')
    vi.mocked(readDrawingDraft).mockImplementation(async (_member, id) => id === 'dr1'
      ? { id: 'dr1', memberId: 'member-a', revision: 2, sceneJson: '{"elements":[{"id":"stale-local"}],"appState":{}}', updatedAt: 1 }
      : null)
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const urlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:standalone-draft')
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    const wrapper = mount(DrawingsView)
    try {
      await flushPromises()
      expect(wrapper.get('.title-trigger').text()).toBe('草图二')

      // 打开冲突态的「草图一」作为第二个页签并处于激活态
      await wrapper.get('.file-open[title="草图一"]').trigger('click')
      await flushPromises()
      expect(wrapper.text()).toContain('本机草稿基于旧版本，云端已有更新。当前先展示本机草稿，不会覆盖云端。')
      expect(wrapper.find('.error-banner.conflict').exists()).toBe(true)
      expect(wrapper.findAll('[role="tab"]')).toHaveLength(2)

      // 横幅「下载本机草稿」正常可用
      await wrapper.findAll('.error-banner button').find(b => b.text() === '下载本机草稿')!.trigger('click')
      expect(urlSpy).toHaveBeenCalledOnce()
      expect(clickSpy).toHaveBeenCalledOnce()

      // 直接关闭激活的冲突页签「草图一」：落盘本地草稿后切至「草图二」，不死锁、不覆盖云端、不删草稿
      await wrapper.get('[aria-label="关闭 草图一"]').trigger('click')
      await flushPromises()
      expect(writeDrawingDraft).toHaveBeenCalledWith(expect.objectContaining({ id: 'dr1', revision: 2 }))
      expect(saveDrawing).not.toHaveBeenCalled()
      expect(removeDrawingDraft).not.toHaveBeenCalled()
      expect(wrapper.findAll('[role="tab"]')).toHaveLength(0)
      expect(wrapper.get('.title-trigger').text()).toBe('草图二')

      // 仅剩一张冲突草图时关闭也不死锁；重新打开后「重新读取云端」正常恢复云端版本
      await wrapper.get('[aria-label="关闭 草图二"]').trigger('click')
      await flushPromises()
      await wrapper.get('.file-open[title="草图一"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('.error-banner.conflict').exists()).toBe(true)
      await wrapper.get('[aria-label="关闭 草图一"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('.canvas-empty').exists()).toBe(true)
      expect(removeDrawingDraft).not.toHaveBeenCalled()

      await wrapper.get('.file-open[title="草图一"]').trigger('click')
      await flushPromises()
      await wrapper.findAll('.error-banner button').find(b => b.text() === '重新读取云端')!.trigger('click')
      await flushPromises()
      expect(confirmSpy).toHaveBeenCalled()
      expect(removeDrawingDraft).toHaveBeenCalledWith('member-a', 'dr1')
      expect(wrapper.find('.error-banner.conflict').exists()).toBe(false)
    } finally {
      wrapper.unmount()
      confirmSpy.mockRestore()
      urlSpy.mockRestore()
      revokeSpy.mockRestore()
      clickSpy.mockRestore()
    }
  })

  it('账号素材库后台同步完成保持静默不弹 toast，同步失败时仍保留错误横幅与重试入口', async () => {
    clearToasts()
    const { readDrawingDraft } = await import('@/utils/drawingDrafts')
    vi.mocked(readDrawingDraft).mockResolvedValue(null)
    const itemA = { id: 'lib-a', status: 'published' as const, created: 1, elements: [] }
    const itemB = { id: 'lib-b', status: 'published' as const, created: 2, elements: [] }
    vi.mocked(fetchDrawingLibrary).mockResolvedValue([])
    vi.mocked(updateDrawingLibrary).mockResolvedValueOnce([itemA])
    const wrapper = mount(DrawingsView)
    try {
      await flushPromises()
      const library = useDrawingLibraryStore()
      library.change([], [itemA])
      await flushPromises()
      expect(library.pending).toBe(false)
      expect(library.error).toBe('')
      expect(useToastHost().items).toEqual([])
      expect(wrapper.find('.error-banner').exists()).toBe(false)

      vi.mocked(updateDrawingLibrary).mockRejectedValueOnce({
        response: { status: 400, data: { message: '素材数量超限' } },
      })
      library.change([itemA], [itemA, itemB])
      await flushPromises()
      expect(library.pending).toBe(true)
      expect(wrapper.text()).toContain('素材数量超限')
      expect(wrapper.findAll('.error-banner button').some(b => b.text() === '重试同步素材')).toBe(true)
    } finally {
      clearToasts()
      wrapper.unmount()
    }
  })

  it('打开 Draw.io 画板时按引擎挂载 DrawioCanvas、切换导出菜单并支持 .drawio 草稿备份下载', async () => {
    const { EMPTY_DRAWIO_SCENE } = await import('@/utils/drawioScene')
    const { readDrawingDraft } = await import('@/utils/drawingDrafts')
    vi.mocked(readDrawingDraft).mockResolvedValue(null)
    const drawioFile = drawing({
      id: 'dr-io',
      title: '支付链路',
      engine: 'drawio',
      sceneJson: EMPTY_DRAWIO_SCENE,
    })
    vi.mocked(fetchDrawings).mockResolvedValue([drawioFile])
    vi.mocked(fetchDrawing).mockResolvedValue(drawioFile)

    const wrapper = mount(DrawingsView, {
      attachTo: document.body,
      props: { drawingId: 'dr-io', embedded: true },
    })
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:drawio-backup')
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    try {
      await vi.dynamicImportSettled()
      await flushPromises()
      expect(wrapper.find('.drawio-canvas-shell').exists()).toBe(true)
      expect(wrapper.find('.drawing-canvas-stub').exists()).toBe(false)
      expect(wrapper.find('.drawing-snap-control').exists()).toBe(false)

      // 导出菜单切换为 PNG / SVG / .drawio（不含 JPG / 导出源文件）
      await wrapper.get('.export-button').trigger('click')
      await flushPromises()
      const items = Array.from(document.body.querySelectorAll('[role="menuitem"]')).map(el => el.textContent?.trim())
      expect(items).toEqual(['导出 PNG', '导出 SVG', '导出 .drawio'])

      // 草稿备份下载触发 .drawio XML 导出
      ;(wrapper.vm as unknown as { downloadDraft: () => void }).downloadDraft()
      expect(createUrl).toHaveBeenCalled()
      expect(clickSpy).toHaveBeenCalled()
    } finally {
      wrapper.unmount()
      createUrl.mockRestore()
      revokeUrl.mockRestore()
      clickSpy.mockRestore()
    }
  })

  it('openFile 遇到 localFirst 自收敛（syncedFromRevision 匹配草稿版本）时静默对齐版本，不误报版本冲突', async () => {
    const { EMPTY_DRAWIO_SCENE, buildDrawioEnvelope } = await import('@/utils/drawioScene')
    const { readDrawingDraft, writeDrawingDraft } = await import('@/utils/drawingDrafts')
    const draftScene = buildDrawioEnvelope({
      xml: '<mxfile host="wao" compressed="false"><diagram id="page-1" name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="SAP 入湖节点" vertex="1" parent="1"/></root></mxGraphModel></diagram></mxfile>',
    })
    vi.mocked(readDrawingDraft).mockResolvedValueOnce({
      id: 'dr-converge',
      memberId: 'member-a',
      revision: 4,
      sceneJson: draftScene,
      updatedAt: 100,
    })
    vi.mocked(fetchDrawing).mockResolvedValueOnce(
      drawing({
        id: 'dr-converge',
        engine: 'drawio',
        revision: 1,
        syncedFromRevision: 4,
        sceneJson: EMPTY_DRAWIO_SCENE,
      }),
    )

    const wrapper = mount(DrawingsView, { props: { drawingId: 'dr-converge', embedded: true } })
    try {
      await vi.dynamicImportSettled()
      await flushPromises()
      expect(wrapper.find('.error-banner.conflict').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('本机草稿基于旧版本')
      expect(writeDrawingDraft).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'dr-converge', revision: 1, sceneJson: draftScene }),
      )
    } finally {
      wrapper.unmount()
    }
  })

  it('区分引擎不匹配 409 与真实版本冲突，且旧服务端静默丢弃 Draw.io 保存时保留草稿并报错', async () => {
    vi.useFakeTimers()
    try {
      const { EMPTY_DRAWIO_SCENE, buildDrawioEnvelope } = await import('@/utils/drawioScene')
      const { readDrawingDraft, removeDrawingDraft } = await import('@/utils/drawingDrafts')
      vi.mocked(readDrawingDraft).mockResolvedValue(null)
      const drawioFile = drawing({
        id: 'dr-err',
        engine: 'drawio',
        revision: 1,
        sceneJson: EMPTY_DRAWIO_SCENE,
      })
      vi.mocked(fetchDrawing).mockResolvedValue(drawioFile)

      const wrapper = mount(DrawingsView, { props: { drawingId: 'dr-err', embedded: true } })
      await vi.dynamicImportSettled()
      await flushPromises()

      const editedScene = buildDrawioEnvelope({
        xml: '<mxfile host="wao" compressed="false"><diagram id="page-1" name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="MDM" vertex="1" parent="1"/></root></mxGraphModel></diagram></mxfile>',
      })

      // 1. 引擎不匹配 409：透出明确错误文案，不伪装成版本冲突，也不展示「以本机覆盖云端」
      vi.mocked(saveDrawing).mockRejectedValueOnce(
        Object.assign(new Error('该画板为 Excalidraw 格式，不能写入 Draw.io 内容'), { status: 409 }),
      )
      wrapper.findComponent({ name: 'DrawioCanvas' }).vm.$emit('change', editedScene)
      await vi.advanceTimersByTimeAsync(1_200)
      await flushPromises()
      expect(wrapper.find('.error-banner').exists()).toBe(true)
      expect(wrapper.find('.error-banner.conflict').exists()).toBe(false)
      expect(wrapper.find('.error-banner').text()).toContain('该画板为 Excalidraw 格式，不能写入 Draw.io 内容')
      expect(wrapper.find('.error-banner').text()).not.toContain('以本机覆盖云端')
      expect(wrapper.get('.topbar-status').text()).toBe('保存异常 · 草稿已保留')

      // 2. 旧服务端未涨 revision 且返回旧空白场景（静默丢弃）：保留本机草稿，不清除草稿、不假装已保存
      vi.mocked(saveDrawing).mockResolvedValueOnce(drawioFile)
      const editedScene2 = editedScene.replace('MDM', 'MDM-V2')
      wrapper.findComponent({ name: 'DrawioCanvas' }).vm.$emit('change', editedScene2)
      await vi.advanceTimersByTimeAsync(1_200)
      await flushPromises()
      expect(removeDrawingDraft).not.toHaveBeenCalled()
      expect(wrapper.find('.error-banner.conflict').exists()).toBe(false)
      expect(wrapper.find('.error-banner').text()).toContain('云端服务版本过旧')
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('真实版本冲突支持「以本机覆盖云端」二次确认覆盖并退出冲突态，且 Draw.io 子状态条不重复刷屏', async () => {
    const { EMPTY_DRAWIO_SCENE, buildDrawioEnvelope } = await import('@/utils/drawioScene')
    const { readDrawingDraft, removeDrawingDraft } = await import('@/utils/drawingDrafts')
    const localScene = buildDrawioEnvelope({
      xml: '<mxfile host="wao" compressed="false"><diagram id="page-1" name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="本机复杂架构" vertex="1" parent="1"/></root></mxGraphModel></diagram></mxfile>',
    })
    vi.mocked(readDrawingDraft).mockResolvedValueOnce({
      id: 'dr-ovw',
      memberId: 'member-a',
      revision: 2,
      sceneJson: localScene,
      updatedAt: 200,
    })
    vi.mocked(fetchDrawing)
      .mockResolvedValueOnce(drawing({ id: 'dr-ovw', engine: 'drawio', revision: 5, sceneJson: EMPTY_DRAWIO_SCENE }))
      .mockResolvedValueOnce(drawing({ id: 'dr-ovw', engine: 'drawio', revision: 6, sceneJson: EMPTY_DRAWIO_SCENE }))
    vi.mocked(saveDrawing).mockResolvedValueOnce(
      drawing({ id: 'dr-ovw', engine: 'drawio', revision: 7, sceneJson: localScene }),
    )

    const wrapper = mount(DrawingsView, { attachTo: document.body, props: { drawingId: 'dr-ovw', embedded: true } })
    try {
      await vi.dynamicImportSettled()
      await flushPromises()

      expect(wrapper.find('.error-banner.conflict').exists()).toBe(true)
      const bannerBtns = wrapper.findAll('.error-banner.conflict button').map((b) => b.text())
      expect(bannerBtns).toEqual(['以本机覆盖云端', '下载本机草稿', '重新读取云端'])
      // Draw.io 子状态条收口为精简状态，不再重复「云端已有新版本，未覆盖」
      expect(wrapper.get('.topbar-status').text()).toBe('版本冲突 · 仅本机预览')

      // 点击「以本机覆盖云端」→ 弹出确认弹窗 → 点击「确认覆盖云端」
      await wrapper.findAll('.error-banner.conflict button')[0]!.trigger('click')
      await flushPromises()
      const confirmBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('确认覆盖云端'),
      )!
      expect(confirmBtn).toBeTruthy()
      confirmBtn.click()
      await flushPromises()

      expect(saveDrawing).toHaveBeenCalledWith('dr-ovw', localScene, 6)
      expect(removeDrawingDraft).toHaveBeenCalledWith('member-a', 'dr-ovw')
      expect(wrapper.find('.error-banner.conflict').exists()).toBe(false)
      expect(wrapper.get('.topbar-status').text()).toBe('已保存到账号')
    } finally {
      wrapper.unmount()
    }
  })

  it('收到 wao-id-aliases(drawings) 时原地迁移活动 local-* 画板 ID 且不重建画布', async () => {
    const { EMPTY_DRAWIO_SCENE } = await import('@/utils/drawioScene')
    const { readDrawingDraft } = await import('@/utils/drawingDrafts')
    vi.mocked(readDrawingDraft).mockResolvedValue(null)
    const localFile = drawing({
      id: 'local-abc123',
      engine: 'drawio',
      revision: 1,
      sceneJson: EMPTY_DRAWIO_SCENE,
    })
    vi.mocked(fetchDrawing).mockResolvedValueOnce(localFile)

    const wrapper = mount(DrawingsView, { props: { drawingId: 'local-abc123', embedded: true } })
    try {
      await vi.dynamicImportSettled()
      await flushPromises()
      const iframeBefore = wrapper.get('iframe').element

      window.dispatchEvent(new CustomEvent('wao-id-aliases', {
        detail: { drawings: { 'local-abc123': 'dr-server-999' } },
      }))
      await flushPromises()

      // 画布 iframe 保持原实例未重建
      expect(wrapper.get('iframe').element).toBe(iframeBefore)
      expect((wrapper.vm as unknown as { inspectUnsaved: () => { id: string } }).inspectUnsaved().id).toBe('dr-server-999')
    } finally {
      wrapper.unmount()
    }
  })
})
