import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, provide, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import KnowledgeWorkspaceView from '@/views/KnowledgeWorkspaceView.vue'
import DrawingsGalleryView from '@/views/DrawingsGalleryView.vue'
import SideNav from '@/components/nav/SideNav.vue'
import TabWorkspace from '@/components/tabs/TabWorkspace.vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useTabsStore } from '@/stores/tabs'
import { useKnowledgeTabsStore } from '@/stores/knowledgeTabs'
import { installKnowledgeResume } from '@/utils/knowledgeResume'
import { useShortcuts } from '@/composables/shortcuts'
import { pageKey } from '@/composables/contentTabClose'
import { pageFloatingKey } from '@/composables/pageVisibility'
import { moduleTab, tabFromRoute } from '@/config/nav'
import { seedDataStore } from './helpers/seedDataStore'
import * as drawingsApi from '@/api/drawings'
import * as drawingDrafts from '@/utils/drawingDrafts'
import { apiMoveDoc, fetchDoc } from '@/api/board'
import { clearDrawingPreviewMemory } from '@/utils/drawingPreviewCache'
import { watch } from 'vue'
import knowledgeWorkspaceSource from '@/views/KnowledgeWorkspaceView.vue?raw'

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

vi.mock('@/api/favorites', async original => ({
  ...await original<typeof import('@/api/favorites')>(),
  fetchPreference: vi.fn().mockResolvedValue(''),
  savePreference: vi.fn().mockResolvedValue(undefined),
  fetchFavorites: vi.fn().mockResolvedValue([]),
}))

vi.mock('@/api/navigationLayout', () => ({
  fetchNavigationLayout: vi.fn().mockResolvedValue({ revision: 'none', layout: null }),
  saveNavigationLayout: vi.fn(),
}))

vi.mock('@/api/system', () => ({
  fetchExternalAppRegistry: vi.fn().mockRejectedValue(new Error('stub')),
  fetchBuiltinMenuRegistry: vi.fn().mockRejectedValue(new Error('stub')),
}))

vi.mock('@/api/board', async importOriginal => {
  const actual = await importOriginal<typeof import('@/api/board')>()
  return {
    ...actual,
    apiMoveDoc: vi.fn<typeof actual.apiMoveDoc>(),
    fetchDoc: vi.fn<typeof actual.fetchDoc>(),
    fetchDocTemplates: vi.fn<typeof actual.fetchDocTemplates>().mockResolvedValue([]),
    fetchNoteTags: vi.fn<typeof actual.fetchNoteTags>().mockResolvedValue([]),
    apiDocPresence: vi.fn<typeof actual.apiDocPresence>().mockResolvedValue({ rev: 0, peers: [], doc: null }),
    apiLeaveDoc: vi.fn<typeof actual.apiLeaveDoc>().mockResolvedValue(undefined),
  }
})

vi.mock('@/api/noteAiWorkflows', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/noteAiWorkflows')>(),
  fetchNoteAiWorkflows: vi.fn().mockResolvedValue([]),
}))

vi.mock('@/components/drawings/DrawingCanvas.vue', () => ({
  __esModule: true,
  default: defineComponent({
    name: 'DrawingCanvasStub',
    props: ['sceneJson', 'sceneKey', 'snapMode', 'inactive'],
    template: '<div class="drawing-canvas-stub" />',
  }),
}))

vi.mock('@/components/ui/MarkdownEditor.vue', () => ({
  __esModule: true,
  default: defineComponent({
    name: 'MarkdownEditorStub',
    props: ['modelValue', 'readonly'],
    template: '<div class="markdown-editor-stub" />',
  }),
}))

let drawingFlushMode: 'ok' | 'fail' = 'ok'
const dirtyDrawingIds = new Set<string>()
let drawingFlushCount = 0
const drawingMountCount = new Map<string, number>()

const DrawingsViewStub = defineComponent({
  name: 'DrawingsViewStub',
  props: ['drawingId', 'initialFile', 'embedded', 'delegateRouteLeave', 'externalTitle', 'hideToolbar'],
  setup(props) {
    const id = String(props.drawingId)
    drawingMountCount.set(id, (drawingMountCount.get(id) ?? 0) + 1)
    const draftNote = ref('')
    const isDirty = () => drawingFlushMode === 'fail' || dirtyDrawingIds.has(id)
    return {
      draftNote,
      flush: async () => {
        drawingFlushCount++
        if (isDirty()) throw new Error('画板保存失败，请检查网络')
        return 1
      },
      ensureLocalDraft: async () => true,
      downloadDraft: vi.fn(),
      inspectUnsaved: () => ({
        id,
        title: id === 'dr-drawio' ? 'BI 架构流程图' : 'SMMS 试算草图',
        dirty: isDirty(),
        conflict: false,
        error: isDirty() ? '画板保存失败，请检查网络' : '',
        durable: true,
      }),
      openShareMenu: vi.fn(),
      openExportMenu: vi.fn(),
      toggleFullscreen: vi.fn(),
      openMoreMenu: vi.fn(),
    }
  },
  template: '<div class="mock-drawing-editor" :data-drawing-id="drawingId"><input v-model="draftNote" /></div>',
})

enableAutoUnmount(afterEach)

let pinia: ReturnType<typeof createPinia>

describe('知识库统一顶部 Tab 栏与持久恢复全链路', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    clearDrawingPreviewMemory()
    drawingFlushMode = 'ok'
    dirtyDrawingIds.clear()
    drawingFlushCount = 0
    drawingMountCount.clear()
    vi.clearAllMocks()
    pinia = createPinia()
    setActivePinia(pinia)
    useSessionStore().accept({
      accountId: 'acc-1',
      member: { id: 'm1', name: '娃弟', initial: '弟', color: '#4358d6', role: 'owner' },
      identities: [],
      createdAt: '2026-01-01T00:00:00',
    })
    const data = seedDataStore()
    data.docs.d7!.kbId = 'k3'
    data.docs.d9!.kbId = 'k4'
    vi.mocked(fetchDoc).mockImplementation(async id => JSON.parse(JSON.stringify(useDataStore().docs[id])))
    vi.mocked(drawingsApi.fetchDrawings).mockResolvedValue([
      {
        id: 'dr-excalidraw',
        title: 'SMMS 试算草图',
        engine: 'excalidraw',
        revision: 2,
        createdAt: '2026-12-10T10:00:00Z',
        updatedAt: '2026-12-15T10:00:00Z',
      },
      {
        id: 'dr-drawio',
        title: 'BI 架构流程图',
        engine: 'drawio',
        revision: 4,
        createdAt: '2026-12-12T10:00:00Z',
        updatedAt: '2026-12-16T10:00:00Z',
      },
    ])
    vi.mocked(drawingsApi.fetchDrawingGroups).mockResolvedValue({
      groups: [],
      assignments: [],
      order: [],
      revision: 1,
    })
    vi.mocked(drawingsApi.fetchDrawing).mockImplementation(async id => ({
      id,
      title: id === 'dr-drawio' ? 'BI 架构流程图' : 'SMMS 试算草图',
      engine: id === 'dr-drawio' ? 'drawio' : 'excalidraw',
      revision: id === 'dr-drawio' ? 4 : 2,
      createdAt: '2026-12-10T10:00:00Z',
      updatedAt: '2026-12-15T10:00:00Z',
      sceneJson: id === 'dr-drawio'
        ? JSON.stringify({ engine: 'drawio', xml: '<mxfile><diagram id="1">p</diagram></mxfile>' })
        : JSON.stringify({ elements: [], appState: {} }),
    }))
    vi.mocked(drawingsApi.renameDrawing).mockImplementation(async (id, title) => ({
      id,
      title,
      engine: id === 'dr-drawio' ? 'drawio' : 'excalidraw',
      revision: 5,
      createdAt: '2026-12-10T10:00:00Z',
      updatedAt: '2026-12-17T10:00:00Z',
      sceneJson: '{}',
    }))
    vi.mocked(drawingsApi.deleteDrawing).mockResolvedValue(null)
  })

  async function mountWorkspace(initialPath = '/notes') {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div class="home-stub" />' }, meta: { module: 'home', tabKind: 'module' } },
        { path: '/todo', component: { template: '<div class="todo-stub" />' }, meta: { module: 'todo', tabKind: 'module' } },
        { path: '/notes', name: 'notes', component: KnowledgeWorkspaceView, meta: { module: 'notes', tabKind: 'module' } },
        { path: '/drawings', name: 'drawings', component: KnowledgeWorkspaceView, meta: { module: 'drawings', tabKind: 'module' } },
        { path: '/knowledge', name: 'knowledge', component: KnowledgeWorkspaceView, meta: { module: 'knowledge', tabKind: 'module' } },
        { path: '/kb/:id', name: 'kb', component: KnowledgeWorkspaceView, meta: { module: 'knowledge', tabKind: 'kb' } },
      ],
    })
    const session = useSessionStore()
    installKnowledgeResume(router, () => (session.userId ? `${session.account?.accountId ?? ''}:${session.userId}` : ''))
    await router.push(initialPath)
    await router.isReady()

    const Host = defineComponent({
      components: { SideNav, RouterView },
      setup() {
        useShortcuts()
        provide(pageKey, 'knowledge')
      },
      template: '<div class="test-shell"><SideNav data-wao-frame /><main data-wao-page="knowledge"><RouterView /></main></div>',
    })
    const tabsStore = useTabsStore()
    tabsStore.open(moduleTab('knowledge'))
    const wrapper = mount(Host, {
      attachTo: document.body,
      global: {
        plugins: [pinia, router],
        stubs: {
          MarkdownEditor: true,
          DrawingsView: DrawingsViewStub,
          KnowledgeIconPicker: true,
          QuickLinks: true,
          NoteComposer: { template: '<div class="note-composer-stub"><input class="note-draft-input" /></div>' },
        },
      },
    })
    await flushPromises()
    return { router, wrapper }
  }

  it('文档、小记、Excalidraw 与 Draw.io 四类页签在同一顶部 Tab 栏并存，无双排 Tab，切换保活且联动左侧边栏', async () => {
    const { router, wrapper } = await mountWorkspace('/knowledge?kb=k3&doc=d7')

    // 1. 打开跨库文档 d7 与 d9：仅有一条统一顶部 Tab 栏，无 KbDetailView 内部重复栏
    await router.push('/knowledge?kb=k4&doc=d9')
    await flushPromises()
    expect(wrapper.findAll('.knowledge-unified-bar')).toHaveLength(1)
    expect(wrapper.findAll('.gallery-tab-strip')).toHaveLength(0)
    expect(wrapper.findAll('.knowledge-tabs [role="tab"]')).toHaveLength(2)

    // 2. 点击左侧「小记」：自动打开并激活小记 Tab，今日写字与更多操作并入统一顶栏（不出现双顶栏）
    await wrapper.get('.quick-section[aria-label="小记"]').trigger('click')
    await vi.waitFor(() => {
      expect(wrapper.find('.knowledge-unified-bar .notes-unified-actions').exists()).toBe(true)
    })
    expect(router.currentRoute.value.path).toBe('/notes')
    expect(wrapper.findAll('.knowledge-tabs [role="tab"]')).toHaveLength(3)
    expect(wrapper.get('.knowledge-tabs [data-unified-tab="notes"]').attributes('aria-selected')).toBe('true')
    expect(wrapper.find('.notes-page .page-heading').exists()).toBe(false)

    // 在小记中保留草稿输入
    await wrapper.get('.note-draft-input').setValue('切换不丢的小记草稿')

    // 3. 点击左侧「草图」进入画板墙：统一 Tab 栏保留在顶部，绝不出现上下两排 Tab 栏
    await wrapper.get('.quick-section[aria-label="草图"]').trigger('click')
    await vi.waitFor(() => {
      expect(wrapper.findAll('.drawing-card')).toHaveLength(2)
    })
    expect(router.currentRoute.value.path).toBe('/drawings')
    expect(wrapper.findAll('.gallery-tab-strip')).toHaveLength(0)
    expect(wrapper.find('.knowledge-unified-bar .gallery-home-tab.selected').exists()).toBe(true)
    expect(wrapper.findAll('.knowledge-tabs [role="tab"]')).toHaveLength(3)

    // 4. 在画板墙打开 Excalidraw 与 Draw.io 两张画板
    const cards = wrapper.findAll('.drawing-card')
    await cards.find(c => c.text().includes('SMMS 试算草图'))!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ drawing: 'dr-excalidraw' })
    expect(wrapper.find('.knowledge-tabs [data-unified-tab="drawing:dr-excalidraw"] i.ri-artboard-line.muted-icon').exists()).toBe(true)
    expect(wrapper.find('.knowledge-unified-bar .drawing-bar-actions').exists()).toBe(true)

    // 回到画板墙并打开 Draw.io 画板
    await wrapper.get('.knowledge-unified-bar .gallery-home-tab').trigger('click')
    await flushPromises()
    await wrapper.findAll('.drawing-card').find(c => c.text().includes('BI 架构流程图'))!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ drawing: 'dr-drawio' })
    expect(wrapper.find('.knowledge-tabs [data-unified-tab="drawing:dr-drawio"] i.ri-flow-chart.muted-icon').exists()).toBe(true)
    expect(wrapper.findAll('.knowledge-tabs [role="tab"]')).toHaveLength(5)
    expect(drawingMountCount.get('dr-drawio')).toBe(1)

    // 在 Draw.io 中写入编辑态输入，切去文档 d7、小记再切回 Draw.io：Draw.io 实例不重载、输入不丢失
    await wrapper.get('.mock-drawing-editor[data-drawing-id="dr-drawio"] input').setValue('Draw.io 现场状态')
    await wrapper.get('.knowledge-tabs [data-unified-tab="doc:d7"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ kb: 'k3', doc: 'd7' })
    // 左侧边栏自动同步高亮 k3
    const k3Name = useDataStore().kbById('k3')!.name
    expect(wrapper.get(`.library-row[title="${k3Name}"]`).classes()).toContain('active')

    await wrapper.get('.knowledge-tabs [data-unified-tab="notes"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('.quick-section[aria-label="小记"]').classes()).toContain('active')
    expect((wrapper.get('.note-draft-input').element as HTMLInputElement).value).toBe('切换不丢的小记草稿')

    await wrapper.get('.knowledge-tabs [data-unified-tab="drawing:dr-drawio"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('.quick-section[aria-label="草图"]').classes()).toContain('active')
    expect(drawingMountCount.get('dr-drawio')).toBe(1)
    expect((wrapper.get('.mock-drawing-editor[data-drawing-id="dr-drawio"] input').element as HTMLInputElement).value).toBe('Draw.io 现场状态')

    // 5. 身处 Draw.io 画板时再次点击主侧栏「知识库」图标，保持当前 Draw.io 不变，绝不跳小记
    await wrapper.get('.item[title="知识库"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/drawings')
    expect(router.currentRoute.value.query).toEqual({ drawing: 'dr-drawio' })

    // 6. 切去「待办」再点「知识库」图标，精准回到 Draw.io 画板
    await wrapper.get('.item[title="待办"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/todo')
    await wrapper.get('.item[title="知识库"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/drawings')
    expect(router.currentRoute.value.query).toEqual({ drawing: 'dr-drawio' })
  })

  it('生命周期联动：文档重命名、画板双击重命名、文档跨库移动与删除自动同步统一 Tab', async () => {
    const data = useDataStore()
    const { router, wrapper } = await mountWorkspace('/knowledge?kb=k3&doc=d7')

    // 文档重命名实时同步 Tab 标题
    data.setDocEdit('d7', { title: '更新后的架构说明' })
    await flushPromises()
    expect(wrapper.get('[data-unified-tab="doc:d7"]').text()).toContain('更新后的架构说明')

    // 打开画板并双击重命名
    await router.push('/drawings?drawing=dr-drawio')
    await vi.waitFor(() => {
      expect(wrapper.find('.mock-drawing-editor[data-drawing-id="dr-drawio"]').exists()).toBe(true)
    })
    await wrapper.get('[data-unified-tab="drawing:dr-drawio"]').trigger('dblclick')
    await flushPromises()
    const input = wrapper.get('.tab-rename-input')
    await input.setValue('重构后的 BI 流程图')
    await input.trigger('keydown.enter')
    await flushPromises()
    expect(drawingsApi.renameDrawing).toHaveBeenCalledWith('dr-drawio', '重构后的 BI 流程图')
    expect(wrapper.get('[data-unified-tab="drawing:dr-drawio"]').text()).toContain('重构后的 BI 流程图')

    // 文档 d7 跨知识库从 k3 移动到 k4：统一 Tab 路由随之更新到 k4
    const k3 = data.kbById('k3')!
    const k4 = data.kbById('k4')!
    const targetFolder = k4.folders[0]!
    vi.mocked(apiMoveDoc).mockResolvedValueOnce({
      doc: { ...data.docs.d7!, kbId: 'k4', folderId: targetFolder.id },
      sourceKb: { ...k3, folders: k3.folders.map(f => ({ ...f, docs: f.docs.filter(id => id !== 'd7') })) },
      targetKb: { ...k4, folders: k4.folders.map(f => f.id === targetFolder.id ? { ...f, docs: [...f.docs, 'd7'] } : f) },
      movedDocIds: ['d7'],
    })
    data.apiLive = true
    await data.moveDoc('d7', 'k4', `f:${targetFolder.id}`)
    await flushPromises()
    await wrapper.get('[data-unified-tab="doc:d7"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ kb: 'k4', doc: 'd7' })

    // 删除文档 d7 自动关闭其 Tab
    useKnowledgeTabsStore().removeDocTab('d7')
    await flushPromises()
    expect(wrapper.find('[data-unified-tab="doc:d7"]').exists()).toBe(false)
  })

  it('⌘+W 优先关闭当前统一 Tab，完整保留画板未保存逃生弹窗，并顺滑切至相邻 Tab', async () => {
    const { router, wrapper } = await mountWorkspace('/knowledge?kb=k3&doc=d7')
    await router.push('/drawings?drawing=dr-drawio')
    await vi.waitFor(() => {
      expect(wrapper.find('.mock-drawing-editor[data-drawing-id="dr-drawio"]').exists()).toBe(true)
    })
    expect(wrapper.findAll('.knowledge-tabs [role="tab"]')).toHaveLength(2)

    // 焦点切到主工作区并模拟 Draw.io 保存失败
    await wrapper.get('[data-unified-tab="drawing:dr-drawio"]').trigger('pointerdown')
    drawingFlushMode = 'fail'
    const closeEvent = new Event('wao-close-active-tab', { cancelable: true })
    window.dispatchEvent(closeEvent)
    expect(closeEvent.defaultPrevented).toBe(true)
    await flushPromises()

    // 弹出画板未保存关闭确认窗，不丢失页签
    expect(document.body.textContent).toContain('画板尚未保存，是否关闭页签？')
    expect(wrapper.findAll('.knowledge-tabs [role="tab"]')).toHaveLength(2)

    // 点击「保留本机草稿并关闭」：关闭画板 Tab 并顺滑切到相邻文档 Tab d7
    const keepBtn = [...document.querySelectorAll('button')].find(btn => btn.textContent?.trim() === '保留本机草稿并关闭') as HTMLButtonElement
    expect(keepBtn).toBeTruthy()
    keepBtn.click()
    await flushPromises()
    expect(wrapper.find('[data-unified-tab="drawing:dr-drawio"]').exists()).toBe(false)
    expect(router.currentRoute.value.path).toBe('/knowledge')
    expect(router.currentRoute.value.query).toEqual({ kb: 'k3', doc: 'd7' })

    // 再按 ⌘+W 关闭最后一项文档 d7：留在 k3 首页，顶部 Tab 栏自动收起
    const closeLast = new Event('wao-close-active-tab', { cancelable: true })
    window.dispatchEvent(closeLast)
    expect(closeLast.defaultPrevented).toBe(true)
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ kb: 'k3' })
    expect(wrapper.findAll('.knowledge-tabs [role="tab"]')).toHaveLength(0)
  })

  it('按账号持久化统一 Tab 列表，重启恢复并自动过滤已删除文档与画板；失效恢复目标回退小记', async () => {
    // 预置持久化统一 Tab（包含一个有效文档、一个已删文档、一个有效画板、一个已删画板与小记）
    localStorage.setItem(
      'wao:knowledge-unified-tabs-v1:acc-1:m1',
      JSON.stringify({
        tabs: [
          { key: 'doc:d7', kind: 'doc', entityId: 'd7', kbId: 'k3', title: '缓存标题', subType: 'document' },
          { key: 'doc:deleted-doc', kind: 'doc', entityId: 'deleted-doc', kbId: 'k3', title: '已删文档', subType: 'document' },
          { key: 'drawing:dr-drawio', kind: 'drawing', entityId: 'dr-drawio', title: 'BI 架构流程图', subType: 'drawio' },
          { key: 'drawing:deleted-dr', kind: 'drawing', entityId: 'deleted-dr', title: '已删画板', subType: 'excalidraw' },
          { key: 'notes', kind: 'notes', entityId: 'notes', title: '小记' },
        ],
        activeKey: 'drawing:deleted-dr',
      }),
    )
    // 上次位置指向已删除的画板 -> 进入 /knowledge 后应自动回退到 /notes 并清理失效 Tab
    localStorage.setItem(
      'wao-knowledge-last-location-v1:acc-1:m1',
      JSON.stringify({ kind: 'drawings', drawing: 'deleted-dr' }),
    )

    const { router, wrapper } = await mountWorkspace('/knowledge')
    await vi.waitFor(() => {
      expect(router.currentRoute.value.path).toBe('/notes')
    })
    await flushPromises()
    const tabKeys = wrapper.findAll('.knowledge-tabs [role="tab"]').map(node => node.attributes('data-unified-tab'))
    expect(tabKeys).toEqual(['doc:d7', 'drawing:dr-drawio', 'notes'])

    // 切换账号后互不串用
    useSessionStore().accept({
      accountId: 'acc-2',
      member: { id: 'm2', name: '其他成员', initial: '他', color: '#2c8a5b', role: 'member' },
      identities: [],
      createdAt: '2026-01-01T00:00:00',
    })
    await flushPromises()
    const switchedKeys = wrapper.findAll('.knowledge-tabs [role="tab"]').map(node => node.attributes('data-unified-tab'))
    expect(switchedKeys).not.toContain('doc:d7')
    expect(switchedKeys).not.toContain('drawing:dr-drawio')
  })

  it('页内悬浮窗与 Mac 独立画板窗隔离，不受知识库主工作区统一 Tab 栏污染', async () => {
    // 1. 页内悬浮模式（pageFloatingKey = true）渲染草图：不出现知识库左侧栏和统一 Tab 栏，仅使用画板自身轻量顶栏
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/drawings', name: 'drawings', component: KnowledgeWorkspaceView }],
    })
    await router.push('/drawings?drawing=dr-drawio')
    const FloatingHost = defineComponent({
      components: { KnowledgeWorkspaceView },
      setup() {
        provide(pageFloatingKey, computed(() => true))
      },
      template: '<KnowledgeWorkspaceView />',
    })
    const floatingWrapper = mount(FloatingHost, {
      global: { plugins: [pinia, router], stubs: { DrawingsView: DrawingsViewStub } },
    })
    await vi.waitFor(() => {
      expect(floatingWrapper.find('.gallery-tab-strip').exists()).toBe(true)
    })
    expect(floatingWrapper.find('.knowledge-unified-bar').exists()).toBe(false)
    expect(floatingWrapper.find('.libraries').exists()).toBe(false)

    // 2. Mac 独立画板窗（detachedWindow = true）：继续使用 .gallery-tab-strip.detached
    const detachedWrapper = mount(DrawingsGalleryView, {
      props: { detachedWindow: true, initialDrawingId: 'dr-drawio' },
      global: { plugins: [pinia], stubs: { DrawingsView: DrawingsViewStub } },
    })
    await vi.waitFor(() => {
      expect(detachedWrapper.find('.gallery-tab-strip.detached').exists()).toBe(true)
    })
    expect(detachedWrapper.find('.knowledge-unified-bar').exists()).toBe(false)
  })

  it('真实 TabWorkspace 保活场景：后台关闭非激活画板（含右键关闭）与离线 ID 收敛绝不劫持当前路由', async () => {
    const tabsStore = useTabsStore()
    const Shell = defineComponent({
      components: { SideNav, TabWorkspace },
      setup() {
        useShortcuts()
        watch(
          () => router.currentRoute.value.fullPath,
          () => {
            const tab = tabFromRoute(router.currentRoute.value)
            if (tab) tabsStore.open(tab)
          },
          { immediate: true },
        )
      },
      template: '<div class="real-shell"><SideNav data-wao-frame /><main><TabWorkspace /></main></div>',
    })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/',
          component: Shell,
          children: [
            { path: '', component: { template: '<div />' }, meta: { module: 'home', tabKind: 'module' } },
            { path: 'todo', component: { template: '<div />' }, meta: { module: 'todo', tabKind: 'module' } },
            { path: 'notes', name: 'notes', component: KnowledgeWorkspaceView, meta: { module: 'notes', tabKind: 'module' } },
            { path: 'drawings', name: 'drawings', component: KnowledgeWorkspaceView, meta: { module: 'drawings', tabKind: 'module' } },
            { path: 'knowledge', name: 'knowledge', component: KnowledgeWorkspaceView, meta: { module: 'knowledge', tabKind: 'module' } },
            { path: 'kb/:id', name: 'kb', component: KnowledgeWorkspaceView, meta: { module: 'knowledge', tabKind: 'kb' } },
          ],
        },
      ],
    })
    const session = useSessionStore()
    installKnowledgeResume(router, () => (session.userId ? `${session.account?.accountId ?? ''}:${session.userId}` : ''))
    await router.push('/drawings?drawing=dr-drawio')
    await router.isReady()

    const wrapper = mount(RouterView, {
      attachTo: document.body,
      global: {
        plugins: [pinia, router],
        stubs: {
          MarkdownEditor: true,
          DrawingsView: DrawingsViewStub,
          KnowledgeIconPicker: true,
          QuickLinks: true,
        },
      },
    })
    await vi.waitFor(() => {
      expect(wrapper.find('.mock-drawing-editor[data-drawing-id="dr-drawio"]').exists()).toBe(true)
    })

    // 切去文档 d7，此时 TabWindow('drawings') 在后台保活且 pageVisible=false
    await router.push('/knowledge?kb=k3&doc=d7')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/knowledge?kb=k3&doc=d7')

    // 路径 A-1：在文档页点击顶栏非激活画板 Tab 的关闭 ×，路由必须留在文档 d7，绝不跳回 /drawings
    const visibleBar = wrapper.get('[data-wao-page="knowledge"].tab-visible .knowledge-unified-bar')
    await visibleBar.get('[data-unified-tab="drawing:dr-drawio"] ~ .tab-close').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/knowledge?kb=k3&doc=d7')
    expect(useKnowledgeTabsStore().tabs.some(tab => tab.key === 'drawing:dr-drawio')).toBe(false)

    // 路径 A-2：再打开 dr-excalidraw 切回文档页，右键「关闭页签」走统一关闭，绝不劫持路由
    await router.push('/drawings?drawing=dr-excalidraw')
    await vi.waitFor(() => {
      expect(wrapper.find('.mock-drawing-editor[data-drawing-id="dr-excalidraw"]').exists()).toBe(true)
    })
    await router.push('/knowledge?kb=k3&doc=d7')
    await flushPromises()
    const visibleBar2 = wrapper.get('[data-wao-page="knowledge"].tab-visible .knowledge-unified-bar')
    await visibleBar2.get('[data-unified-tab="drawing:dr-excalidraw"]').trigger('contextmenu')
    await flushPromises()
    const closeMenu = document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="关闭页签"]')
    expect(closeMenu).toBeTruthy()
    closeMenu!.click()
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/knowledge?kb=k3&doc=d7')
    expect(useKnowledgeTabsStore().tabs.some(tab => tab.key === 'drawing:dr-excalidraw')).toBe(false)

    // 路径 B：后台保活画板触发离线 wao-id-aliases 收敛时，不劫持当前文档路由并同步更新 Tab ID
    await router.push('/drawings?drawing=dr-drawio')
    await vi.waitFor(() => {
      expect(wrapper.find('.mock-drawing-editor[data-drawing-id="dr-drawio"]').exists()).toBe(true)
    })
    await router.push('/knowledge?kb=k3&doc=d7')
    await flushPromises()
    window.dispatchEvent(new CustomEvent('wao-id-aliases', { detail: { drawings: { 'dr-drawio': 'dr-remote-99' } } }))
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/knowledge?kb=k3&doc=d7')
    expect(useKnowledgeTabsStore().tabs.some(tab => tab.key === 'drawing:dr-remote-99')).toBe(true)
  })

  it('删除当前激活画板且相邻为另一画板时直接切入目标编辑器，不卡死画板墙', async () => {
    const { router, wrapper } = await mountWorkspace('/drawings?drawing=dr-excalidraw')
    await vi.waitFor(() => {
      expect(wrapper.find('.mock-drawing-editor[data-drawing-id="dr-excalidraw"]').exists()).toBe(true)
    })
    await router.push('/drawings?drawing=dr-drawio')
    await vi.waitFor(() => {
      expect(wrapper.find('.mock-drawing-editor[data-drawing-id="dr-drawio"]').exists()).toBe(true)
    })
    // 回到画板墙打开 dr-excalidraw，然后通过画板墙卡片菜单删除激活态 dr-excalidraw，
    // 或者直接先切回 dr-excalidraw 再通过卡片右键删除（邻居为 dr-drawio）
    await wrapper.get('[data-unified-tab="drawing:dr-excalidraw"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ drawing: 'dr-excalidraw' })

    const excalCard = wrapper.findAll('.drawing-card').find(card => card.text().includes('SMMS 试算草图'))!
    await excalCard.trigger('contextmenu')
    await flushPromises()
    const deleteItem = document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="移入回收站"]')
    expect(deleteItem).toBeTruthy()
    deleteItem!.click()
    await flushPromises()
    const confirmBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find(btn => btn.textContent?.trim() === '移入回收站')!
    expect(confirmBtn).toBeTruthy()
    confirmBtn.click()
    await flushPromises()

    expect(router.currentRoute.value.query).toEqual({ drawing: 'dr-drawio' })
    expect(wrapper.get('.mock-drawing-editor[data-drawing-id="dr-drawio"]').isVisible()).toBe(true)
    expect(wrapper.get('[data-unified-tab="drawing:dr-drawio"]').attributes('aria-selected')).toBe('true')
  })

  it('未保存弹窗防叠弹、⌘+W 弹窗开启期防重入，且跨页关脏画板确认后回到原文档', async () => {
    const data = useDataStore()
    const { router, wrapper } = await mountWorkspace('/drawings?drawing=dr-drawio')
    await vi.waitFor(() => {
      expect(wrapper.find('.mock-drawing-editor[data-drawing-id="dr-drawio"]').exists()).toBe(true)
    })
    dirtyDrawingIds.add('dr-drawio')

    // 切到文档 d7（dr-drawio 在后台保活且为脏态）
    await router.push('/knowledge?kb=k3&doc=d7')
    await flushPromises()

    // 1. 当前文档 d7 也保存失败时，点关闭后台脏画板：仅弹文档未保存框，绝不叠加弹出画板未保存框
    data.apiLive = true
    const persistSpy = vi.spyOn(data, 'persistDocNow').mockImplementation(async id => {
      data.markSaved(`doc:${id}`, false, '离线保存失败')
      return false
    })
    data.setDocEdit('d7', { title: '未保存文档' })
    await flushPromises()

    await wrapper.get('[data-unified-tab="drawing:dr-drawio"] ~ .tab-close').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('文档尚未保存，是否离开当前页？')
    expect(document.body.textContent).not.toContain('画板尚未保存，是否关闭页签？')

    // 2. 文档未保存弹窗开启期间重复按 ⌘+W，吞掉事件且不重复触发 persistDocNow
    const callsBefore = persistSpy.mock.calls.length
    await wrapper.get('[data-unified-tab="doc:d7"]').trigger('pointerdown')
    const repeatClose = new Event('wao-close-active-tab', { cancelable: true })
    window.dispatchEvent(repeatClose)
    expect(repeatClose.defaultPrevented).toBe(true)
    await flushPromises()
    expect(persistSpy.mock.calls.length).toBe(callsBefore)

    // 取消文档未保存弹窗并清理文档草稿
    const stayBtn = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(btn => btn.textContent?.trim() === '留在此页')!
    stayBtn.click()
    await flushPromises()
    await data.discardDocDraft('d7')
    data.apiLive = false
    persistSpy.mockRestore()
    await flushPromises()

    // 3. 当前文档干净时，点击关闭后台脏画板：切去画板弹画板未保存框，重复 ⌘+W 不重入 flush，确认关闭后回到原文档 d7
    drawingFlushCount = 0
    await wrapper.get('[data-unified-tab="drawing:dr-drawio"] ~ .tab-close').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('画板尚未保存，是否关闭页签？')
    const flushCountAfterPrompt = drawingFlushCount
    const repeatDrawingClose = new Event('wao-close-active-tab', { cancelable: true })
    window.dispatchEvent(repeatDrawingClose)
    expect(repeatDrawingClose.defaultPrevented).toBe(true)
    await flushPromises()
    expect(drawingFlushCount).toBe(flushCountAfterPrompt)

    const keepCloseBtn = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(btn => btn.textContent?.trim() === '保留本机草稿并关闭')!
    keepCloseBtn.click()
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/knowledge?kb=k3&doc=d7')
    expect(useKnowledgeTabsStore().tabs.some(tab => tab.key === 'drawing:dr-drawio')).toBe(false)
  })

  it('关闭最后文档 Tab 保留知识库首页记忆；脏文档取消切小记不残留小记 Tab；窄屏抽屉覆盖顶栏并置 inert', async () => {
    // 1. 窄屏抽屉 z-index 契约（高于 --wao-z-sticky: 20）
    expect(knowledgeWorkspaceSource).toMatch(/\.mobile-backdrop\s*\{[^}]*z-index:\s*25/)
    expect(knowledgeWorkspaceSource).toMatch(/\.libraries,\s*\.home-directory\s*\{[^}]*z-index:\s*26/)
    expect(knowledgeWorkspaceSource).not.toContain('<div class="workspace-main" :inert=')
    expect(knowledgeWorkspaceSource).toMatch(/<KnowledgeUnifiedTabBar[\s\S]*?:inert="mobileNavigationOpen \|\| undefined"/)
    expect(knowledgeWorkspaceSource).toContain('<main :id="unifiedPanelId" class="workspace-content" :inert="mobileNavigationOpen || undefined">')

    // 2. 脏文档点左侧「小记」被拦截时，不残留小记 Tab
    const data = useDataStore()
    const { router, wrapper } = await mountWorkspace('/knowledge?kb=k3&doc=d7')
    data.apiLive = true
    const persistSpy = vi.spyOn(data, 'persistDocNow').mockImplementation(async id => {
      data.markSaved(`doc:${id}`, false, '保存失败')
      return false
    })
    data.setDocEdit('d7', { title: '未保存草稿' })
    await flushPromises()
    await wrapper.get('.quick-section[aria-label="小记"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/knowledge')
    expect(wrapper.find('[data-unified-tab="notes"]').exists()).toBe(false)
    const stayBtn = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(btn => btn.textContent?.trim() === '留在此页')!
    stayBtn.click()
    await flushPromises()
    await data.discardDocDraft('d7')
    data.apiLive = false
    persistSpy.mockRestore()
    await flushPromises()

    // 3. 关闭最后一张文档 Tab 落回 k3 首页，切去待办再点「知识库」回到 k3 首页而非小记
    await wrapper.get('[data-unified-tab="doc:d7"] ~ .tab-close').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/knowledge')
    expect(router.currentRoute.value.query).toEqual({ kb: 'k3' })
    await wrapper.get('.item[title="待办"]').trigger('click')
    await flushPromises()
    await wrapper.get('.item[title="知识库"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/knowledge')
    expect(router.currentRoute.value.query).toEqual({ kb: 'k3' })
  })

  it('过期预览响应不倒退缓存与 IndexedDB，超过 MAX_ALIVE_EDITORS 时跳过脏画板不丢编辑', async () => {
    const manyFiles = Array.from({ length: 7 }, (_, i) => ({
      id: `dr-${i + 1}`,
      title: `画板 ${i + 1}`,
      engine: 'excalidraw' as const,
      revision: 5,
      createdAt: '2026-12-10T10:00:00Z',
      updatedAt: '2026-12-15T10:00:00Z',
    }))
    vi.mocked(drawingsApi.fetchDrawings).mockResolvedValue(manyFiles)
    vi.mocked(drawingsApi.fetchDrawing).mockImplementation(async id => ({
      id,
      title: `旧标题 ${id}`,
      engine: 'excalidraw',
      // 故意返回低于列表 revision=5 的过期响应
      revision: 2,
      createdAt: '2026-12-10T10:00:00Z',
      updatedAt: '2026-12-12T10:00:00Z',
      sceneJson: JSON.stringify({ elements: [], appState: {} }),
    }))
    vi.mocked(drawingDrafts.writeDrawingSnapshot).mockClear()

    const { router, wrapper } = await mountWorkspace('/drawings')
    await vi.waitFor(() => {
      expect(wrapper.findAll('.drawing-card')).toHaveLength(7)
    })
    await flushPromises()
    // 过期响应不得写入 IndexedDB 快照，卡片标题也不得被倒退为旧标题
    expect(drawingDrafts.writeDrawingSnapshot).not.toHaveBeenCalled()
    expect(wrapper.text()).not.toContain('旧标题 dr-1')

    // 打开 dr-1 并标记为脏，再连续打开 dr-2..dr-7（总数 7 > MAX_ALIVE_EDITORS=6），dr-1 必须保留不被淘汰
    await router.push('/drawings?drawing=dr-1')
    await vi.waitFor(() => {
      expect(wrapper.find('.mock-drawing-editor[data-drawing-id="dr-1"]').exists()).toBe(true)
    })
    dirtyDrawingIds.add('dr-1')
    // 先切到小记（让 dr-1 以脏态保活在后台），再连续打开 dr-2..dr-7 触发 MAX_ALIVE_EDITORS=6 淘汰
    await router.push('/notes')
    await flushPromises()
    for (let i = 2; i <= 7; i++) {
      await router.push(`/drawings?drawing=dr-${i}`)
      await flushPromises()
    }
    expect(wrapper.find('.mock-drawing-editor[data-drawing-id="dr-1"]').exists()).toBe(true)
    expect(wrapper.find('.mock-drawing-editor[data-drawing-id="dr-7"]').exists()).toBe(true)
    // dr-2（最旧的干净画板）已被淘汰
    expect(wrapper.find('.mock-drawing-editor[data-drawing-id="dr-2"]').exists()).toBe(false)
  })
})
