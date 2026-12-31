import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { defineComponent, ref } from 'vue'
import KbDetailView from '@/views/KbDetailView.vue'
import KnowledgeWorkspaceView from '@/views/KnowledgeWorkspaceView.vue'
import { pageVisibleKey } from '@/composables/pageVisibility'
import { useDataStore } from '@/stores/data'
import { seedDataStore } from './helpers/seedDataStore'
import { useSessionStore } from '@/stores/session'
import { useShortcuts } from '@/composables/shortcuts'
import { pageKey } from '@/composables/contentTabClose'
import { moduleTab } from '@/config/nav'
import { provide } from 'vue'
import { useTabsStore } from '@/stores/tabs'
import { useUiStore } from '@/stores/ui'
import ConfirmActionDialog from '@/components/ui/ConfirmActionDialog.vue'
import DrawingShareDialog from '@/components/drawings/DrawingShareDialog.vue'
import { listDrawingShares } from '@/api/drawingShare'
import { apiCreateDocTemplate, apiMoveDoc, apiMoveKnowledgeNode, apiPatchDocTemplate, fetchDocTemplates, fetchDoc } from '@/api/board'

vi.mock('@/api/board', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/board')>()
  return {
    ...actual,
    apiMoveDoc: vi.fn<typeof actual.apiMoveDoc>(),
    apiMoveKnowledgeNode: vi.fn<typeof actual.apiMoveKnowledgeNode>(),
    fetchDoc: vi.fn<typeof actual.fetchDoc>(),
    fetchDocTemplates: vi.fn<typeof actual.fetchDocTemplates>(),
    apiPatchDocTemplate: vi.fn<typeof actual.apiPatchDocTemplate>(),
    apiCreateDocTemplate: vi.fn<typeof actual.apiCreateDocTemplate>(),
    apiDocPresence: vi.fn<typeof actual.apiDocPresence>().mockResolvedValue({
      rev: 0,
      peers: [],
      doc: null,
    }),
    apiLeaveDoc: vi.fn<typeof actual.apiLeaveDoc>().mockResolvedValue(undefined),
  }
})
vi.mock('@/api/drawingShare', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/drawingShare')>(),
  listDrawingShares: vi.fn().mockResolvedValue([]),
}))

const MarkdownEditorStub = defineComponent({
  name: 'MarkdownEditor',
  props: { modelValue: { type: String, default: '' }, readonly: Boolean },
  emits: ['update:modelValue'],
  setup(_props, { emit }) {
    return {
      input: (event: Event) =>
        emit('update:modelValue', (event.target as HTMLTextAreaElement).value),
    }
  },
  template:
    '<textarea class="markdown-editor-stub" :value="modelValue" :readonly="readonly" @input="input" />',
})

enableAutoUnmount(afterEach)
let pinia: ReturnType<typeof createPinia>

describe('知识库详情目录体验', () => {
  const originalMatchMedia = window.matchMedia
  afterEach(() => { window.matchMedia = originalMatchMedia; document.body.innerHTML = '' })
  function mobileViewport() {
    const listeners = new Set<(event: MediaQueryListEvent) => void>()
    window.matchMedia = ((query: string) => ({
      matches: query === '(max-width: 760px)' || query === '(max-width: 900px)', media: query,
      addEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
    })) as unknown as typeof window.matchMedia
    return async (mobile: boolean) => {
      listeners.forEach(listener => listener({ matches: mobile } as MediaQueryListEvent))
      await flushPromises()
    }
  }
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    pinia = createPinia()
    setActivePinia(pinia)
    // 目录属于登录成员；先登录再装载样本，不能沿用匿名阶段的目录。
    useSessionStore(pinia).accept({
      accountId: 'account-m1',
      member: { id: 'm1', name: 'm1', initial: 'm', color: '#64748b', role: '' },
      identities: [],
      createdAt: '2026-08-01T00:00:00',
    })
    seedDataStore()
    vi.mocked(fetchDocTemplates).mockReset()
    vi.mocked(fetchDoc).mockReset()
    vi.mocked(fetchDoc).mockImplementation(async id => JSON.parse(JSON.stringify(useDataStore().docs[id])))
    vi.mocked(apiPatchDocTemplate).mockReset()
    vi.mocked(apiCreateDocTemplate).mockReset()
  })

  it('空白知识库先由用户创建首个分组，再新建文档', async () => {
    const data = useDataStore(pinia)
    data.apiLive = false
    const kb = await data.addKb({ name: '新资料' })
    const wrapper = await mountView('/kb/' + kb!.id)
    const action = () => wrapper.get('.library-home header .library-star:last-child')
    expect(action().text()).toBe('新建分组')
    await wrapper.vm.createFromLibrary(kb!.id, 'doc')
    expect(kb!.folders).toEqual([])
    await action().trigger('click')
    await flushPromises()
    const input = wrapper.get('.folder-input')
    await input.setValue('研究')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(kb!.folders).toMatchObject([{ name: '研究', docs: [] }])
    expect(action().text()).toBe('新建文档')
    await action().trigger('click')
    await flushPromises()
    expect(kb!.folders[0]!.docs).toHaveLength(1)
  })

  async function mountView(path = '/kb/k3', apiLive = false, realEditorStub = false, memberId = 'm1', attach = true, stubTeleport = true) {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/kb/:id', name: 'kb', component: KbDetailView }],
    })
    await router.push(path)
    await router.isReady()
    useSessionStore(pinia).accept({
      accountId: `account-${memberId}`,
      member: { id: memberId, name: memberId, initial: memberId[0]!, color: '#64748b', role: '' },
      identities: [],
      createdAt: '2026-08-01T00:00:00',
    })
    useDataStore(pinia).apiLive = apiLive
    const wrapper = mount(KbDetailView, {
      attachTo: attach ? document.body : undefined,
      global: {
        plugins: [pinia, router],
        stubs: { MarkdownEditor: realEditorStub ? MarkdownEditorStub : true, teleport: stubTeleport },
      },
    })
    await flushPromises()
    return wrapper
  }

  it('文档跨库多开、去重、切换，保存失败不关页签，关闭最后一项回到库首页', async () => {
    const data = useDataStore(pinia)
    const first = { kb: 'k3', doc: 'd7' }, second = { kb: 'k4', doc: 'd9' }
    data.docs.d7!.kbId = first.kb
    data.docs.d9!.kbId = second.kb
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/knowledge', component: KnowledgeWorkspaceView }] })
    const open = (query: typeof first) => router.push({ path: '/knowledge', query })
    await open(first)
    const host = defineComponent({
      setup() { useShortcuts(); provide(pageKey, 'knowledge') },
      template: '<aside data-wao-frame /><main data-wao-page="knowledge"><router-view /></main>',
    })
    const modules = useTabsStore()
    modules.open(moduleTab('knowledge'))
    const close = () => window.dispatchEvent(new Event('wao-close-active-tab', { cancelable: true }))
    const wrapper = mount(host, { attachTo: document.body, global: { plugins: [pinia, router], stubs: { MarkdownEditor: true } } })
    await flushPromises()
    await open(second)
    await flushPromises()
    const tabs = () => wrapper.findAll('.knowledge-tabs [role=tab]')
    expect(tabs()).toHaveLength(2)
    await tabs()[0]!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject(first)
    expect(tabs()).toHaveLength(2)
    data.apiLive = true
    data.docConflicts[first.doc] = data.docs[first.doc]!
    await wrapper.get('[data-wao-frame]').trigger('pointerdown')
    expect(close()).toBe(true)
    await wrapper.get('.knowledge-tabs .selected').trigger('pointerdown')
    expect(close()).toBe(false)
    expect(close()).toBe(false)
    await flushPromises()
    expect(tabs()).toHaveLength(2)
    expect(router.currentRoute.value.query.doc).toBe(first.doc)
    delete data.docConflicts[first.doc]
    data.apiLive = false
    await tabs()[0]!.trigger('keydown', { key: 'Delete' })
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject(second)
    expect(tabs()).toHaveLength(1)
    expect(close()).toBe(false)
    expect(modules.activeKey).toBe('knowledge')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ kb: second.kb })
    expect(tabs()).toHaveLength(0)
  })

  it('读取知识库失败时展示恢复状态，成功确认后才判断不存在', async () => {
    const data = useDataStore(pinia)
    data.kbs = []
    data.loadStates.knowledge = 'loading'
    const wrapper = await mountView('/kb/missing')
    expect(wrapper.find('[data-kb-read-pending]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('正在读取知识库')
    expect(wrapper.text()).not.toContain('知识库不存在')
    data.loadStates.knowledge = 'error'
    data.recoveringDomains.add('knowledge')
    await flushPromises()
    expect(wrapper.text()).toContain('自动重新读取知识库')
    expect(wrapper.text()).not.toContain('知识库不存在')
    data.loadStates.knowledge = 'loaded'
    await flushPromises()
    expect(wrapper.text()).toContain('知识库不存在')
  })

  it('所有者可在设置中管理共享范围', async () => {
    useDataStore().kbs.find(kb => kb.id === 'k3')!.ownerId = 'm1'
    const wrapper = await mountView('/kb/k3', true)
    await wrapper.get('.library-star').trigger('click')
    const perms = wrapper.findAll('.kb-perm-options [role="radio"]')
    expect(perms.map(node => node.text()).join(' ')).toContain('只有我')
    expect(perms.map(node => node.text()).join(' ')).toContain('组织内成员')
  })

  it('画板保存失败时留在原画板，重试成功才能切换到首页', async () => {
    Object.assign(useDataStore().docs.d7!, { pageType: 'drawing', drawingId: 'dr7', author: 'm1' })
    const flush = vi.fn().mockRejectedValueOnce(new Error('画板保存失败')).mockResolvedValue(undefined)
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/kb/:id', component: KbDetailView }] })
    await router.push('/kb/k3?doc=d7')
    const wrapper = mount(KbDetailView, { global: { plugins: [pinia, router], stubs: {
      KnowledgeDrawing: defineComponent({ methods: { flush }, template: '<div class="drawing-stub" />' }),
    } } })
    await flushPromises()
    const drawing = wrapper.get('.drawing-stub').element
    await wrapper.get('.library-home-link').trigger('click')
    await flushPromises()
    expect(flush).toHaveBeenCalledTimes(1)
    expect(wrapper.get('.drawing-stub').element).toBe(drawing)
    expect(router.currentRoute.value.query.doc).toBe('d7')
    await wrapper.get('.library-home-link').trigger('click')
    await flushPromises()
    expect(wrapper.find('.library-home').exists()).toBe(true)
    expect(router.currentRoute.value.query.doc).toBeUndefined()
  })

  it('可从知识库目录行右侧直接分享自己创建的画板', async () => {
    const data = useDataStore()
    const doc = data.docs.d7!
    Object.assign(doc, { pageType: 'drawing', drawingId: 'dr7', author: 'm1' })
    const wrapper = await mountView('/kb/k3', true)
    await wrapper.get('[aria-label="展开全部目录"]').trigger('click')
    const row = wrapper.get('[data-node="d:d7"]').element.closest('.directory-row')!
    await wrapper.get(`[aria-label="${doc.title}的更多操作"]`).trigger('click')
    expect(wrapper.get('[role="menu"]').text()).toContain('分享到聊天')
    await wrapper.get(`[role="menu"][aria-label="${doc.title}的更多操作"]`).get('button:has(.ri-share-forward-line)').trigger('click')
    expect(wrapper.getComponent(DrawingShareDialog).props()).toEqual({ drawingId: 'dr7', title: doc.title })
    expect(listDrawingShares).toHaveBeenCalledWith('dr7', expect.any(AbortSignal))
    expect(row.querySelector('[aria-selected="true"]')).toBeNull()
  })

  it('目录自动恢复期间不要求手动重试', async () => {
    const wrapper = await mountView('/kb/k3')
    const data = useDataStore(pinia)
    data.loadStates.docs = 'error'
    data.loadErrors.docs = 'timeout of 10000ms exceeded'
    data.recoveringDomains.add('docs')
    await flushPromises()
    expect(wrapper.get('.home-load-error').text()).toContain('自动重新读取目录')
    expect(wrapper.find('.home-load-error button').exists()).toBe(false)
  })

  it('切换知识库关闭原库设置草稿，原保存回执不能解锁新库表单', async () => {
    const wrapper = await mountView('/kb/k3')
    const data = useDataStore(pinia)
    let finishOld!: (value: boolean) => void
    let finishNew!: (value: boolean) => void
    const save = vi.spyOn(data, 'updateKb')
      .mockReturnValueOnce(new Promise(resolve => { finishOld = resolve }))
      .mockReturnValueOnce(new Promise(resolve => { finishNew = resolve }))
    await wrapper.get('.library-star[title="知识库设置"]').trigger('click')
    await wrapper.get('#knowledge-settings-form input').setValue('A 的设置草稿')
    await wrapper.get('#knowledge-settings-form').trigger('submit')
    await wrapper.vm.$router.push('/kb/k4')
    await flushPromises()
    expect(wrapper.find('#knowledge-settings-form').exists()).toBe(false)
    await wrapper.get('.library-star[title="知识库设置"]').trigger('click')
    expect((wrapper.get('#knowledge-settings-form input').element as HTMLInputElement).value).toBe(data.kbById('k4')!.name)
    await wrapper.get('#knowledge-settings-form input').setValue('B 的设置草稿')
    await wrapper.get('#knowledge-settings-form').trigger('submit')
    finishOld(true)
    await flushPromises()
    expect(wrapper.find('#knowledge-settings-form').exists()).toBe(true)
    expect(wrapper.get('#knowledge-settings-form input').attributes('disabled')).toBeDefined()
    expect(save.mock.calls.map(args => args[0])).toEqual(['k3', 'k4'])
    finishNew(true)
    await flushPromises()
    expect(wrapper.find('#knowledge-settings-form').exists()).toBe(false)
  })

  it('账号切换即使成员 ID 相同也关闭设置和确认操作', async () => {
    const wrapper = await mountView('/kb/k3')
    await wrapper.get('.library-star[title="知识库设置"]').trigger('click')
    await wrapper.get('#knowledge-settings-form input').setValue('旧账号草稿')
    useSessionStore(pinia).account!.accountId = 'another-account'
    await flushPromises()
    expect(wrapper.find('#knowledge-settings-form').exists()).toBe(false)
    expect(wrapper.findComponent(ConfirmActionDialog).exists()).toBe(false)
  })

  it('模板按需请求，旧账号迟到的列表不能进入新账号', async () => {
    let finishOld!: (value: Awaited<ReturnType<typeof fetchDocTemplates>>) => void
    vi.mocked(fetchDocTemplates).mockReturnValueOnce(new Promise(resolve => { finishOld = resolve })).mockResolvedValueOnce([])
    const wrapper = await mountView('/kb/k3', true)
    expect(fetchDocTemplates).not.toHaveBeenCalled()
    wrapper.get('.library-home-row').findComponent({ name: 'ResourceMenu' }).vm.$emit('select', 'templates')
    await flushPromises()
    expect(fetchDocTemplates).toHaveBeenCalledTimes(1)
    useSessionStore(pinia).account!.accountId = 'another-account'
    await flushPromises()
    expect(wrapper.find('.template-modal.manager').exists()).toBe(false)
    wrapper.get('.library-home-row').findComponent({ name: 'ResourceMenu' }).vm.$emit('select', 'templates')
    await flushPromises()
    finishOld([{ id: 'old-template', name: '旧账号私有模板', description: '', blocks: [], sourceDocId: 'd7', createdAt: '', updatedAt: '' }])
    await flushPromises()
    expect(wrapper.get('.template-modal.manager').text()).toContain('还没有模板')
    expect(wrapper.text()).not.toContain('旧账号私有模板')
  })

  it('另存模板迟到回执不会关闭另一篇文档的新表单或继承提交状态', async () => {
    const wrapper = await mountView('/kb/k3?doc=d7')
    let finishOld!: (value: Awaited<ReturnType<typeof apiCreateDocTemplate>>) => void
    vi.mocked(apiCreateDocTemplate).mockReturnValueOnce(new Promise(resolve => { finishOld = resolve }))
    await wrapper.get('[aria-label="更多文档操作"]').trigger('click')
    await wrapper.findAll('.doc-more-menu button').find(button => button.text().includes('另存为模板'))!.trigger('click')
    await wrapper.get('#save-document-template').trigger('submit')
    await wrapper.vm.$router.push('/kb/k3?doc=d8')
    await flushPromises()
    await wrapper.get('[aria-label="更多文档操作"]').trigger('click')
    await wrapper.findAll('.doc-more-menu button').find(button => button.text().includes('另存为模板'))!.trigger('click')
    expect(wrapper.get('#save-document-template input').attributes('disabled')).toBeUndefined()
    await wrapper.get('#save-document-template input').setValue('新文档模板名称')
    finishOld({ id: 'old-source-template', name: '前一篇模板', description: '', blocks: [], sourceDocId: 'd7', createdAt: '', updatedAt: '' })
    await flushPromises()
    expect((wrapper.get('#save-document-template input').element as HTMLInputElement).value).toBe('新文档模板名称')
    expect(wrapper.get('#save-document-template input').attributes('disabled')).toBeUndefined()
  })

  it('目录移动回执晚于账号切换时不回填原账号数据', async () => {
    const wrapper = await mountView('/kb/k3?doc=d7', false, true)
    const data = useDataStore(pinia)
    const original = JSON.parse(JSON.stringify(data.kbById('k3')))
    let finishMove!: (value: { doc: typeof data.docs.d7; sourceKb: typeof original; targetKb: typeof original; movedDocIds: string[] }) => void
    vi.mocked(apiMoveDoc).mockReturnValueOnce(new Promise(resolve => { finishMove = resolve as typeof finishMove }))
    await wrapper.get('[aria-label="更多文档操作"]').trigger('click')
    await [...wrapper.findAll('.doc-more-menu button')].find(btn => btn.text().includes('移动到...'))!.trigger('click')
    await flushPromises()
    const targetNode = document.body.querySelector<HTMLButtonElement>(`[data-move-target="f:${original.folders[1].id}"]`)!
    targetNode.click()
    await flushPromises()
    const confirmBtn = document.body.querySelector<HTMLButtonElement>('.move-dialog-actions .wao-button--success')!
    confirmBtn.click()
    await flushPromises()
    useSessionStore(pinia).account!.accountId = 'another-account'
    await flushPromises()
    const staleKb = { ...original, name: '旧账号的延迟目录回执' }
    finishMove({ doc: data.docs.d7!, sourceKb: staleKb, targetKb: staleKb, movedDocIds: ['d7'] })
    await flushPromises()
    expect(data.kbById('k3')!.name).not.toBe('旧账号的延迟目录回执')
    expect(wrapper.text()).not.toContain('目录移动未完成')
  })

  it('新建文件夹的旧回执不在切换后的知识库打开重命名', async () => {
    const wrapper = await mountView('/kb/k3')
    let finishCreate!: (value: string | null) => void
    vi.spyOn(useDataStore(pinia), 'addFolder').mockReturnValueOnce(new Promise(resolve => { finishCreate = resolve }))
    const menu = wrapper.findAllComponents({ name: 'ResourceMenu' }).find(item => item.props('label') === '新增内容')!
    menu.vm.$emit('select', 'folder')
    await flushPromises()
    await wrapper.vm.$router.push('/kb/k4')
    finishCreate('old-folder')
    await flushPromises()
    expect(wrapper.find('.folder-input').exists()).toBe(false)
    expect(wrapper.vm.$route.params.id).toBe('k4')
  })

  it('共享成员不能打开知识库管理，但仍可使用个人模板', async () => {
    useDataStore().kbs.find(kb => kb.id === 'k3')!.ownerId = 'another-member'
    const wrapper = await mountView('/kb/k3', true)
    expect(wrapper.find('.library-star[title="知识库设置"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="知识库设置"]').exists()).toBe(true)
  })

  it('删除旧账号知识库的成功回执不关闭同成员号新账号的页签或改变路由', async () => {
    const wrapper = await mountView('/kb/k3')
    const close = vi.spyOn(useTabsStore(), 'close')
    let finish!: () => void
    vi.spyOn(useDataStore(), 'deleteKb').mockImplementation(() => new Promise<void>(resolve => { finish = resolve }))
    await wrapper.get('.library-star').trigger('click')
    await wrapper.get('.knowledge-dialog-actions button').trigger('click')
    const deleting = wrapper.findComponent(ConfirmActionDialog).props('action').run()
    useSessionStore().account!.accountId = 'new-account-same-member'
    finish(); await deleting; await flushPromises()
    expect(close).not.toHaveBeenCalled()
    expect(wrapper.vm.$router.currentRoute.value.fullPath).toBe('/kb/k3')
    close.mockRestore()
  })

  it('已有正文缓存重新打开时仍校验权限，404 后移除可展示正文', async () => {
    vi.mocked(fetchDoc).mockRejectedValue(Object.assign(new Error('无权访问'), { status: 404 }))
    await mountView('/kb/k3?doc=d7', true)
    expect(fetchDoc).toHaveBeenCalledWith('d7')
    expect(useDataStore().docs.d7).toBeUndefined()
    expect(useDataStore().docLoadErrors.d7).toContain('无权访问')
  })

  it('收起和展开目录保留编辑器及未保存输入', async () => {
    const wrapper = await mountView('/kb/k3?doc=d7', false, true)
    await wrapper.get('.markdown-editor-stub').setValue('目录切换期间的草稿')
    const editor = wrapper.get('.markdown-editor-stub').element
    const toggle = wrapper.get('.directory-toggle').element
    await wrapper.get('[aria-label="收起知识库目录"]').trigger('click')
    expect(wrapper.get('[aria-label="展开知识库目录"]').element).toBe(toggle)
    expect(wrapper.get('.directory-toggle').attributes('aria-expanded')).toBe('false')
    expect(wrapper.get('#kb-directory').attributes('style')).toContain('display: none')
    expect(wrapper.get('.markdown-editor-stub').element).toBe(editor)
    await wrapper.get('[aria-label="展开知识库目录"]').trigger('click')
    expect(wrapper.get('#kb-directory').attributes('style')).not.toContain('display: none')
    expect((wrapper.get('.markdown-editor-stub').element as HTMLTextAreaElement).value).toBe('目录切换期间的草稿')
    expect(wrapper.get('.markdown-editor-stub').element).toBe(editor)
  })
  it('工作区右键可按目录或库名新建，跨库时只向点选的库提交', async () => {
    const data = useDataStore(pinia)
    const add = vi.spyOn(data, 'addDoc').mockResolvedValue(null)
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/knowledge', component: KnowledgeWorkspaceView }] })
    await router.push('/knowledge')
    const wrapper = mount(KnowledgeWorkspaceView, { attachTo: document.body, global: { plugins: [pinia, router], stubs: { MarkdownEditor: MarkdownEditorStub } } })
    async function choose(label: string) {
      await flushPromises()
      const action = document.querySelector<HTMLButtonElement>(`[role="menuitem"][aria-label="${label}"]`)
      expect(action).toBeTruthy()
      action!.click()
      await flushPromises()
    }
    await wrapper.get('.library-list').trigger('contextmenu')
    await choose('新增知识库')
    expect(document.querySelector('.create-form input[required]')).toBeTruthy()
    document.querySelector<HTMLButtonElement>('[aria-label="关闭新增知识库"]')?.click()
    await flushPromises()
    await wrapper.get('[data-tree-key="f:f4"]').trigger('contextmenu')
    await choose('新建文档')
    expect(add).toHaveBeenCalledWith('k3', 'f4', undefined, 'document')
    expect(router.currentRoute.value.query.kb).toBe('k3')
    await wrapper.get('.library-row.active').trigger('keydown', { key: 'F10', shiftKey: true })
    await choose('新建表格')
    expect(add).toHaveBeenLastCalledWith('k3', expect.any(String), undefined, 'spreadsheet')
    const other = data.kbById('k4')!
    await wrapper.get(`.library-row[title="${other.name}"]`).trigger('contextmenu')
    await choose('新建画板')
    expect(router.currentRoute.value.query.kb).toBe('k4')
    expect(add).toHaveBeenLastCalledWith('k4', other.folders[0]!.id, undefined, 'drawing')
    expect(add).toHaveBeenCalledTimes(3)
  })

  it('知识库清单和单库目录分栏，分别折叠和恢复时保留编辑器及树节点', async () => {
    const data = useDataStore(pinia)
    const library = data.kbById('k3')!
    library.folders.push({ id: 'empty', name: '空分组', docs: [] })
    library.directory = { 'f:empty': 'f:f4' }
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/knowledge', component: KnowledgeWorkspaceView }] })
    await router.push('/knowledge')
    const wrapper = mount(KnowledgeWorkspaceView, { attachTo: document.body, global: { plugins: [pinia, router], stubs: { MarkdownEditor: MarkdownEditorStub } } })
    const libraryButton = wrapper.get('.library-row[title="个人成长"]')
    await libraryButton.trigger('click')
    await flushPromises()
    expect(wrapper.find('.libraries .tree').exists()).toBe(false)
    expect(wrapper.get('#kb-directory').isVisible()).toBe(true)
    expect(wrapper.get('#kb-directory .library-home-link').text()).toBe('首页')
    expect(wrapper.get('#kb-directory .directory-heading').text()).toContain('目录')
    expect(wrapper.find('#kb-directory [aria-label="新增内容"]').exists()).toBe(true)
    const tree = wrapper.get('#kb-directory .tree')
    expect(tree.get('[data-node="f:empty"]').attributes('aria-level')).toBe('2')
    expect(tree.find('[data-node="d:d8"]').exists()).toBe(false)
    await tree.get('[data-node="f:f5"]').trigger('click')
    await tree.get('[data-node="d:d8"]').trigger('click')
    await flushPromises()
    const editor = wrapper.get('.markdown-editor-stub').element
    expect(tree.get('[data-node="d:d8"]').attributes('aria-current')).toBe('page')
    expect(libraryButton.attributes('aria-current')).toBe('true')
    expect(wrapper.find('.toc').exists()).toBe(false)
    expect(wrapper.get('.document-pane').element.previousElementSibling).toBe(wrapper.get('#kb-directory').element)
    await wrapper.get('[aria-label="收起知识库清单"]').trigger('click')
    expect(tree.isVisible()).toBe(true)
    await wrapper.get('[aria-label="展开知识库清单"]').trigger('click')
    await wrapper.get('[aria-label="收起知识库目录"]').trigger('click')
    expect(tree.isVisible()).toBe(false)
    expect(libraryButton.isVisible()).toBe(true)
    await libraryButton.trigger('click')
    expect(router.currentRoute.value.query.doc).toBe('d8')
    expect(tree.get('[data-node="d:d8"]').isVisible()).toBe(true)
    expect(wrapper.get('#kb-directory .tree').element).toBe(tree.element)
    expect(wrapper.get('.markdown-editor-stub').element).toBe(editor)

    const row = tree.get('[data-node="f:empty"]').element.closest('.directory-row')!
    const deleteFolder = vi.spyOn(data, 'deleteFolder')
    ;(row.querySelector('[aria-label="空分组的更多操作"]') as HTMLButtonElement).click()
    await flushPromises()
    const folderMenu = document.querySelector('[role="menu"][aria-label="空分组的更多操作"]')!
    const remove = [...folderMenu.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === '删除')!
    remove.click()
    await flushPromises()
    const dialog = wrapper.findComponent(ConfirmActionDialog)
    expect(deleteFolder).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('确认删除 空分组 吗？')
    expect(document.body.textContent).not.toContain('7 天内可恢复')
    await dialog.props('action').run()
    await flushPromises()
    expect(deleteFolder).toHaveBeenCalledWith('k3', 'empty')
    expect(tree.find('[data-node="f:empty"]').exists()).toBe(false)
    expect(wrapper.get('.markdown-editor-stub').element).toBe(editor)

    await wrapper.get('.library-row[title="群聊沉淀"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('#kb-directory .tree').attributes('aria-label')).toBe('目录 · 群聊沉淀')
    await router.push('/knowledge?kb=k3&doc=d7')
    await flushPromises()
    expect(wrapper.get('#kb-directory [data-node="d:d7"]').attributes('aria-current')).toBe('page')
  })
  it('左栏右键显示节点操作，拖到空分组保存失败可在原位重试', async () => {
    const data = useDataStore(pinia)
    const library = data.kbById('k3')!
    library.folders.push({ id: 'empty', name: '目标分组', docs: [] })
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/knowledge', component: KnowledgeWorkspaceView }] })
    await router.push('/knowledge?kb=k3&doc=d7')
    const wrapper = mount(KnowledgeWorkspaceView, { attachTo: document.body, global: { plugins: [pinia, router], stubs: { MarkdownEditor: MarkdownEditorStub } } })
    await flushPromises()
    const tree = wrapper.get('#kb-directory .tree')
    const documentNode = tree.get('[data-node="d:d7"]')
    await documentNode.trigger('contextmenu')
    await flushPromises()
    const menu = document.querySelector('.wao-context-menu')!
    expect(menu.textContent).toContain('分享到聊天')
    expect(menu.textContent).toEqual(expect.stringContaining('移动到...'))
    expect(menu.textContent).toEqual(expect.stringContaining('归档'))
    expect(menu.textContent).toEqual(expect.stringContaining('删除'))
    expect(menu.textContent).not.toContain('移入回收站')
    expect(menu.textContent).toEqual(expect.stringContaining('新建分组'))
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(document.activeElement).toBe(documentNode.element)
    const folder = tree.get('[data-node="f:empty"]')
    await folder.trigger('keydown', { key: 'F10', shiftKey: true })
    await flushPromises()
    const folderMenu = document.querySelector('.wao-context-menu')!
    expect(folderMenu.textContent).toEqual(expect.stringContaining('重命名'))
    expect(folderMenu.textContent).toEqual(expect.stringContaining('删除'))
    expect(folderMenu.textContent).not.toContain('移入回收站')
    folderMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    const source = tree.get('.doc-row.selected')
    const target = tree.findAll('.folder-row').find(row => row.find('[data-node="f:empty"]').exists())!
    vi.spyOn(target.element, 'getBoundingClientRect').mockReturnValue({ top: 100, height: 38 } as DOMRect)
    const saved = JSON.parse(JSON.stringify(library))
    saved.directory = { 'd:d7': 'f:empty' }
    saved.folders.find((item: { id: string }) => item.id === 'f4').docs = []
    saved.folders.find((item: { id: string }) => item.id === 'empty').docs = ['d7']
    const move = vi.mocked(apiMoveKnowledgeNode).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(saved)
    await source.trigger('dragstart')
    await target.trigger('dragover', { clientY: 119 })
    expect(target.classes()).toContain('drop-inside')
    await target.trigger('drop')
    await flushPromises()
    expect(move).toHaveBeenCalledWith('k3', 'd:d7', 'f:empty', 'f:f4', null)
    expect(data.kbById('k3')!.folders[0]!.docs).toContain('d7')
    const retry = tree.get('.tree-save.error button')
    await retry.trigger('click')
    await flushPromises()
    expect(tree.get('.tree-save.saved').text()).toContain('目录已保存')
    expect(data.kbById('k3')!.folders.find(item => item.id === 'empty')!.docs).toEqual(['d7'])
    expect(router.currentRoute.value.query.doc).toBe('d7')
    move.mockReset()
  })
  it('全部目录的收起偏好不隐藏本库的多级目录，本库可独立收起和恢复', async () => {
    const allDirectoryKey = 'wao-task-view-v1:account-m1:m1:knowledge-directory'
    sessionStorage.setItem(allDirectoryKey, '{"collapsed":true}')
    const library = useDataStore(pinia).kbById('k3')!
    const rootFolder = library.folders[0]!
    library.folders.push({ id: 'nested-folder', name: '子文件夹', docs: [] })
    library.directory = { ...library.directory, 'f:nested-folder': `f:${rootFolder.id}` }
    const wrapper = await mountView()
    expect(wrapper.get('#kb-directory').isVisible()).toBe(true)
    expect(wrapper.get('#kb-directory [data-node="f:nested-folder"]').attributes('aria-level')).toBe('2')

    await wrapper.get('[aria-label="收起知识库目录"]').trigger('click')
    wrapper.unmount()
    const reopened = await mountView()
    expect(reopened.get('#kb-directory').isVisible()).toBe(false)
    const toggle = reopened.get('[aria-label="展开知识库目录"]')
    expect(toggle.text()).toBe('展开目录')
    await toggle.trigger('click')
    expect(reopened.get('#kb-directory').isVisible()).toBe(true)
    expect(sessionStorage.getItem(allDirectoryKey)).toBe('{"collapsed":true}')
  })
  it('文档宽度切换保留未保存正文和同一个编辑器，重开恢复成员偏好', async () => {
    const wrapper = await mountView('/kb/k3?doc=d7', false, true)
    const data = useDataStore(pinia)
    await wrapper.get('.markdown-editor-stub').setValue('这份未保存输入需要保留')
    const editor = wrapper.get('.markdown-editor-stub').element
    const before = JSON.stringify(data.docOf('d7'))
    const edit = vi.spyOn(data, 'setDocEdit')
    await wrapper.get('[aria-label="更多文档操作"]').trigger('click')
    await wrapper.get('[aria-label="文档宽度"] button:last-child').trigger('click')
    expect(wrapper.get('.document-pane').classes()).toContain('content-narrow')
    expect(wrapper.get('.markdown-editor-stub').element).toBe(editor)
    expect(JSON.stringify(data.docOf('d7'))).toBe(before)
    expect((wrapper.get('.markdown-editor-stub').element as HTMLTextAreaElement).value).toBe('这份未保存输入需要保留')
    expect(edit).not.toHaveBeenCalled()
    wrapper.unmount()
    const reopened = await mountView('/kb/k3?doc=d7', false, true)
    expect(reopened.get('.document-pane').classes()).toContain('content-narrow')
    await reopened.get('[aria-label="更多文档操作"]').trigger('click')
    await reopened.get('[aria-label="文档宽度"] button:first-child').trigger('click')
    expect(reopened.get('.document-pane').classes()).not.toContain('content-narrow')
  })

  it('重命名期间后台刷新不覆盖输入，失败保留草稿并可重试', async () => {
    const wrapper = await mountView('/kb/k3')
    const data = useDataStore(pinia)
    const folder = data.kbById('k3')!.folders[0]!
    const menu = wrapper.findAllComponents({ name: 'ResourceMenu' }).find(item => item.props('label') === `${folder.name}的更多操作`)!
    menu.vm.$emit('select', 'rename')
    await flushPromises()
    await wrapper.get('.folder-input').setValue('尚未输入完成的新名称')
    data.kbById('k3')!.folders = data.kbById('k3')!.folders.map(f => ({ ...f }))
    await flushPromises()
    expect((wrapper.get('.folder-input').element as HTMLInputElement).value).toBe('尚未输入完成的新名称')
    const rename = vi.spyOn(data, 'renameFolder').mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await wrapper.get('.folder-input').trigger('keydown', { key: 'Enter', isComposing: true })
    expect(rename).not.toHaveBeenCalled()
    await wrapper.get('.folder-input').trigger('compositionstart')
    await wrapper.get('.folder-input').trigger('keydown', { key: 'Escape' })
    await wrapper.get('.folder-input').trigger('compositionend')
    await wrapper.get('.folder-input').trigger('keydown', { key: 'Escape', keyCode: 229 })
    expect((wrapper.get('.folder-input').element as HTMLInputElement).value).toBe('尚未输入完成的新名称')
    await wrapper.get('.folder-input').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(wrapper.text()).toContain('重命名失败')
    expect((wrapper.get('.folder-input').element as HTMLInputElement).value).toBe('尚未输入完成的新名称')
    await wrapper.get('.folder-input').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(wrapper.find('.folder-input').exists()).toBe(false)
  })

  it('保存失败显示服务端原因，成功后撤下错误与重试入口', async () => {
    const wrapper = await mountView('/kb/k3?doc=d7')
    const data = useDataStore(pinia)
    data.markSaved('doc:d7', false, '有序列表编号样式不受支持')
    await flushPromises()
    expect(wrapper.get('.doc-draft-warning').text()).toContain('有序列表编号样式不受支持')
    expect(wrapper.get('.save-retry').text()).toBe('重试')
    data.markSaved('doc:d7', true)
    await flushPromises()
    expect(wrapper.find('.doc-draft-warning').exists()).toBe(false)
    expect(wrapper.find('.save-retry').exists()).toBe(false)
  })

  it('目录条目不渲染空白编辑器，正文失败后重试才开放编辑', async () => {
    const data = useDataStore(pinia)
    const original = { ...data.docs.d7! }
    data.docs.d7 = { ...original, bodyLoaded: false, content: null, blocks: [] }
    data.loadStates.docs = 'loaded'
    vi.mocked(fetchDoc).mockRejectedValueOnce(new Error('正文超时'))
      .mockResolvedValueOnce({ ...original, bodyLoaded: true })
    const wrapper = await mountView('/kb/k3?doc=d7', false, true)
    expect(wrapper.find('.markdown-editor-stub').exists()).toBe(false)
    expect(wrapper.get('.doc-empty').text()).toContain('正文超时')
    await wrapper.get('.doc-empty button').trigger('click')
    await flushPromises()
    expect(wrapper.find('.markdown-editor-stub').exists()).toBe(true)
    expect(wrapper.find('.doc-empty').exists()).toBe(false)
  })

  it('普通知识库入口展示目录首页，点击文档后可返回首页', async () => {
    const data = useDataStore(pinia)
    data.loadStates.docs = 'loaded'
    const wrapper = await mountView('/kb/k3')
    expect(wrapper.find('.library-home').exists()).toBe(true)
    expect(wrapper.find('.doc-bar').exists()).toBe(false)
    await wrapper.get('.home-documents button:has(.home-document-name)').trigger('click')
    await flushPromises()
    expect(wrapper.find('.doc-bar').exists()).toBe(true)
    await wrapper.get('.library-home-link').trigger('click')
    await flushPromises()
    expect(wrapper.vm.$router.currentRoute.value.query.doc).toBeUndefined()
    expect(wrapper.find('.library-home').exists()).toBe(true)
  })

  // Regression: knowledge QA — 首页搜索、读取失败与归档提示，2026-10-29。
  it('首页与目录共享搜索，清空后恢复列表，排序不修改存储顺序', async () => {
    const data = useDataStore(pinia)
    data.docs.d7!.title = 'Alpha 方案'
    data.docs.d8!.title = 'Beta 方案'
    data.docs.d7!.updated = '2026-10-01T10:00:00Z'
    data.docs.d8!.updated = '2026-10-28T10:00:00Z'
    const before = JSON.stringify(data.kbById('k3')!.folders)
    const wrapper = await mountView()
    await wrapper.get('[aria-label="搜索目录"]').trigger('click')
    await wrapper.get('.tree-search input').setValue('Beta')
    expect(wrapper.findAll('.home-document-name').map(node => node.text())).toEqual(['Beta 方案'])
    expect(wrapper.get('.home-result-count').text()).toContain('1')
    await wrapper.get('[aria-label="搜索首页文档"]').setValue('不存在的文档')
    expect(wrapper.get('.library-home').text()).toContain('没有匹配的文件夹或文档')
    await wrapper.get('.home-clear-search').trigger('click')
    expect(wrapper.findAll('.home-document-name')).toHaveLength(2)
    await wrapper.get('[aria-label="首页文档排序"]').trigger('click')
    ;[...wrapper.findAll('[role="option"]').map(n => n.element as HTMLButtonElement), ...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find(el => el.textContent?.trim() === '最近更新')!.click()
    await flushPromises()
    expect(wrapper.findAll('.home-document-name').map(node => node.text())).toEqual(['Beta 方案', 'Alpha 方案'])
    await wrapper.get('[aria-label="首页文档排序"]').trigger('click')
    ;[...wrapper.findAll('[role="option"]').map(n => n.element as HTMLButtonElement), ...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find(el => el.textContent?.trim() === '按名称')!.click()
    await flushPromises()
    expect(wrapper.findAll('.home-document-name').map(node => node.text())).toEqual(['Alpha 方案', 'Beta 方案'])
    expect(JSON.stringify(data.kbById('k3')!.folders)).toBe(before)
  })

  it('目录加载失败显示原因并可重试，保留已有列表', async () => {
    const data = useDataStore(pinia)
    data.loadStates.docs = 'error'
    data.loadErrors.docs = '网络暂时不可用'
    const retry = vi.spyOn(data, 'refreshDocs').mockImplementation(async () => {
      data.loadStates.docs = 'loaded'
      return true
    })
    const wrapper = await mountView()
    expect(wrapper.get('.home-load-error').text()).toContain('网络暂时不可用')
    expect(wrapper.get('.library-home').text()).not.toContain('正在加载目录')
    expect(wrapper.findAll('.home-document-name')).toHaveLength(2)
    await wrapper.get('.home-load-error button').trigger('click')
    await flushPromises()
    expect(retry).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.home-load-error').exists()).toBe(false)
  })

  it('普通成员查看原自动归档库时不显示飞书任务或双人私聊设置', async () => {
    const wrapper = await mountView('/kb/k4')
    expect(wrapper.text()).not.toContain('飞书群聊 · 历史归档')
    expect(wrapper.text()).not.toContain('查看自动化')
    expect(wrapper.text()).not.toContain('WAO 双人私聊备份')
  })

  it('按需加载归档，切换知识库后旧请求失败不污染新库状态', async () => {
    const data = useDataStore(pinia)
    let finishOld!: (value: boolean) => void
    const archived = vi.spyOn(data, 'refreshArchivedDocs')
      .mockReturnValueOnce(new Promise<boolean>(resolve => { finishOld = resolve }))
      .mockResolvedValueOnce(true)
    const wrapper = await mountView('/kb/k3', true)
    expect(archived).not.toHaveBeenCalled()
    await wrapper.get('.archive-head').trigger('click')
    await wrapper.vm.$router.push('/kb/k4')
    await flushPromises()
    expect(wrapper.get('.archive-head').attributes('aria-expanded')).toBe('false')
    await wrapper.get('.archive-head').trigger('click')
    await flushPromises()
    expect(archived.mock.calls.map(args => args[0])).toEqual(['k3', 'k4'])
    finishOld(false)
    await flushPromises()
    expect(wrapper.get('.archive-tree').text()).toContain('还没有归档文档')
    expect(wrapper.get('.archive-tree').text()).not.toContain('归档读取失败')
  })

  it('小记知识库目录和首页默认按更新时间倒序，可切换正序', async () => {
    const data = useDataStore(pinia)
    data.kbById('kb-notes')!.folders[0]!.docs = ['d7', 'd8']
    data.docs.d7!.updated = '2026-09-01T10:00:00Z'
    data.docs.d8!.updated = '2026-09-20T10:00:00Z'
    const wrapper = await mountView('/kb/kb-notes')
    const titles = (selector: string) => wrapper.findAll(selector).map(node => node.text())
    expect(wrapper.get('[aria-label="小记目录时间排序"]').attributes('data-value')).toBe('desc')
    expect(titles('.tree .doc-node')).toEqual([data.docs.d8!.title, data.docs.d7!.title])
    expect(titles('.home-document-name')).toEqual([data.docs.d8!.title, data.docs.d7!.title])
    await wrapper.get('[aria-label="小记目录时间排序"]').trigger('click')
    ;[...wrapper.findAll('[role="option"]').map(n => n.element as HTMLButtonElement), ...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find(el => el.textContent?.trim() === '时间正序')!.click()
    await flushPromises()
    expect(titles('.tree .doc-node')).toEqual([data.docs.d7!.title, data.docs.d8!.title])
    expect(titles('.home-document-name')).toEqual([data.docs.d7!.title, data.docs.d8!.title])
  })

  it('首次进入展示分组、首页展示全部文档，并可按需展开', async () => {
    const wrapper = await mountView('/kb/k3')
    expect(wrapper.findAll('.folder-row')).toHaveLength(2)
    expect(wrapper.findAll('.tree .doc-node')).toHaveLength(0)
    expect(wrapper.findAll('.home-document-name')).toHaveLength(2)
    await wrapper.get('[aria-label="展开全部目录"]').trigger('click')
    expect(wrapper.findAll('.tree .doc-node')).toHaveLength(2)
    await wrapper.get('[aria-label="折叠全部目录"]').trigger('click')
    expect(wrapper.findAll('.tree .doc-node')).toHaveLength(0)
    useTabsStore(pinia).activeKey = 'notes'
    await wrapper.vm.$nextTick()
    useTabsStore(pinia).activeKey = 'kb:k3'
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('.tree .doc-node')).toHaveLength(0)
    wrapper.unmount()
  })

  it('搜索展开匹配文档，定位恢复当前文件夹，移动仍保留编辑内容', async () => {
    const wrapper = await mountView('/kb/k3?doc=d7', false, true)
    const data = useDataStore(pinia)
    const target = data.kbById('k3')!.folders.find(folder => !folder.docs.includes('d7'))!
    const scrolling = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = vi.fn()
    const move = vi.mocked(apiMoveDoc).mockImplementation(async (id, payload) => {
      const saved = JSON.parse(JSON.stringify(data.kbById('k3')!))
      for (const folder of saved.folders) folder.docs = folder.docs.filter((docId: string) => docId !== id)
      const folderId = payload.targetParent!.slice(2)
      saved.folders.find((f: { id: string }) => f.id === folderId).docs.push(id)
      saved.directory = { [`d:${id}`]: payload.targetParent! }
      return {
        doc: { ...data.docs[id]!, kbId: payload.targetKbId, folderId },
        sourceKb: saved,
        targetKb: saved,
        movedDocIds: [id],
      }
    })
    try {
      await wrapper.get('[aria-label="搜索目录"]').trigger('click')
      await wrapper.get('[aria-label="搜索本知识库文件夹和文档"]').setValue('卡片盒')
      expect(wrapper.findAll('.folder-row')).toHaveLength(1)
      expect(wrapper.get('.tree .doc-node').text()).toContain('卡片盒笔记法')
      await wrapper.get('[title="定位当前文档"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('.doc-node.on').exists()).toBe(true)
      const original = (wrapper.get('.markdown-editor-stub').element as HTMLTextAreaElement).value
      await wrapper.get('[aria-label="更多文档操作"]').trigger('click')
      await [...wrapper.findAll('.doc-more-menu button')].find(btn => btn.text().includes('移动到...'))!.trigger('click')
      await flushPromises()
      document.body.querySelector<HTMLButtonElement>(`[data-move-target="f:${target.id}"]`)!.click()
      await flushPromises()
      document.body.querySelector<HTMLButtonElement>('.move-dialog-actions .wao-button--success')!.click()
      await flushPromises()
      expect(move).toHaveBeenCalledWith('d7', {
        targetKbId: 'k3',
        targetParent: `f:${target.id}`,
        beforeSibling: null,
      })
      expect(data.kbById('k3')!.folders.find(folder => folder.id === target.id)?.docs).toContain('d7')
      expect((wrapper.get('.markdown-editor-stub').element as HTMLTextAreaElement).value).toBe(original)
      expect(wrapper.find('.doc-node.on').exists()).toBe(true)
    } finally { HTMLElement.prototype.scrollIntoView = scrolling; move.mockReset() }
  })

  it('从文档选区创建待办时不继承知识库项目并保留完整原文，并隔离不同选区草稿', async () => {
    const wrapper = await mountView('/kb/k3?doc=d7')
    useDataStore(pinia).kbById('k3')!.project = 'p2'
    const vm = wrapper.vm as unknown as { addSelectionToTask: (text: string) => Promise<void> }
    const text = '需要处理的事项\n' + '完整正文'.repeat(80)
    await vm.addSelectionToTask(text)
    const ui = useUiStore(pinia)
    expect(ui.modal).toBe('task')
    expect(ui.modalProject).toBe('')
    expect(ui.modalTaskSeed?.title).toHaveLength(200)
    expect(ui.modalTaskSeed?.desc).toContain(text)
    expect(ui.modalTaskSeed?.desc).toContain('[查看来源文档](/kb/k3?doc=d7)')
    expect(ui.modalTaskSeed?.sourceUrl).toBe('/kb/k3?doc=d7')
    const key = ui.modalTaskSeed?.draftKey
    await vm.addSelectionToTask('另一个待办')
    expect(ui.modalTaskSeed?.draftKey).not.toBe(key)
    await vm.addSelectionToTask(text)
    expect(ui.modalTaskSeed?.draftKey).toBe(key)
    ui.openModal('task')
    expect(ui.modalTaskSeed?.draftKey).toBe(key)
    ui.closeModal()
    ui.openModal('task')
    expect(ui.modalTaskSeed).toBeNull()
    wrapper.unmount()
  })

  it('从链接直达另一篇文档时展开它所在的文件夹', async () => {
    const wrapper = await mountView('/kb/k3?doc=d8')
    const folders = wrapper.findAll('.folder-row')

    expect(folders[0]!.get('.chev').classes()).toContain('ri-arrow-right-s-line')
    expect(folders[1]!.get('.chev').classes()).toContain('ri-arrow-down-s-line')
    expect(wrapper.get('.doc-node.on').text()).toContain('阅读笔记：卡片盒笔记法')
    wrapper.unmount()
  })

  it.each([
    ['上缘排序', 102, 'f:main', 'f:f4'],
    ['移入分组', 118, 'f:f4', null],
    ['移至顶层', 60, '', null],
    ['Esc 取消', 118, undefined, null],
    ['父级已变化', 118, undefined, null],
    ['移到后代', 118, undefined, null],
  ] as const)('直接按住文档下的分组名称拖动：%s', async (action, y, parent, before) => {
    const kb = useDataStore(pinia).kbById('k3')!
    kb.folders.unshift({ id: 'main', name: '文档', docs: [] })
    kb.directory = { 'f:f4': 'f:main', 'f:f5': 'f:main' }
    const wrapper = await mountView('/kb/k3')
    const source = action === '移到后代' ? 'f:main' : 'f:f5'
    const name = wrapper.get(`.tree [data-node="${source}"] .folder-name`)
    const target = wrapper.get('[data-directory-key="f:f4"]')
    vi.spyOn(target.element, 'getBoundingClientRect').mockReturnValue({ top: 100, height: 36 } as DOMRect)
    const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () =>
      action === '移至顶层' ? wrapper.get('.directory-heading').element : target.element })
    const move = vi.mocked(apiMoveKnowledgeNode).mockReset()
    const pointer = (el: EventTarget, type: string, clientY: number) =>
      el.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', button: 0, bubbles: true, clientX: 50, clientY }))
    try {
      pointer(name.element, 'pointerdown', 160)
      pointer(window, 'pointermove', 158)
      await wrapper.vm.$nextTick()
      expect(wrapper.find('.drag-source').exists()).toBe(false)
      pointer(window, 'pointermove', y)
      await wrapper.vm.$nextTick()
      expect(wrapper.find('.directory-heading .root-drop').exists()).toBe(true)
      if (action === '上缘排序') expect(target.classes()).toContain('drop-before')
      if (action === '移入分组') expect(target.classes()).toContain('drop-inside')
      if (action === '移至顶层') expect(wrapper.get('.root-drop').classes()).toContain('drop-inside')
      if (action === 'Esc 取消') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      if (action === '父级已变化') kb.directory['f:f5'] = ''
      if (parent !== undefined) {
        const saved = JSON.parse(JSON.stringify(kb))
        saved.directory['f:f5'] = parent
        if (before) saved.directoryOrder = ['f:main', 'f:f5', 'f:f4', 'd:d7', 'd:d8']
        move.mockResolvedValueOnce(saved)
      }
      pointer(window, 'pointerup', y)
      await flushPromises()
      expect(wrapper.find('.drag-source, .root-drop').exists()).toBe(false)
      if (parent === undefined) expect(move).not.toHaveBeenCalled()
      else {
        expect(move).toHaveBeenCalledWith('k3', 'f:f5', parent, 'f:main', before)
        if (before) expect(wrapper.findAll('.tree .folder-btn').map(row => row.attributes('data-node'))).toEqual(['f:main', 'f:f5', 'f:f4'])
      }
    } finally {
      if (original) Object.defineProperty(document, 'elementFromPoint', original)
      else Reflect.deleteProperty(document, 'elementFromPoint')
      move.mockReset()
    }
  })

  it('拖到行上缘显示排序线并保存同层顺序', async () => {
    const wrapper = await mountView('/kb/k3', false, false, 'm1', true, false)
    const data = useDataStore(pinia)
    const saved = JSON.parse(JSON.stringify(data.kbById('k3')!))
    saved.directory = { 'f:f5': '', 'd:d8': 'f:f5', 'f:f4': '', 'd:d7': 'f:f4' }
    saved.directoryOrder = ['f:f5', 'd:d8', 'f:f4', 'd:d7']
    const move = vi.mocked(apiMoveKnowledgeNode).mockResolvedValueOnce(saved)
    const source = wrapper.findAll('.folder-row')[1]!
    const target = wrapper.findAll('.folder-row')[0]!
    vi.spyOn(target.element, 'getBoundingClientRect').mockReturnValue({ top: 100, height: 38 } as DOMRect)
    await source.trigger('dragstart')
    await target.trigger('dragover', { clientY: 102 })
    expect(target.classes()).toContain('drop-before')
    await target.trigger('drop')
    await flushPromises()
    expect(move).toHaveBeenCalledWith('k3', 'f:f5', '', '', 'f:f4')
    expect(wrapper.findAll('.folder-row')[0]!.text()).toContain('学习笔记')
    move.mockReset()
  })

  it('展示所有关联当前文档的可见任务，并能直接打开任务详情', async () => {
    const data = useDataStore(pinia)
    data.tasks[0]!.docs = ['d7']
    data.tasks[1]!.docs = ['d7']
    const wrapper = await mountView('/kb/k3?doc=d7')

    const taskLinks = wrapper.findAll('.linked-tasks .dl-chip')
    expect(wrapper.get('.linked-tasks .dl-label').text()).toBe('关联任务')
    expect(taskLinks.map((link) => link.text())).toEqual([
      data.tasks[0]!.title,
      data.tasks[1]!.title,
    ])

    await taskLinks[1]!.trigger('click')
    expect(useUiStore(pinia).openTaskId).toBe(data.tasks[1]!.id)

    data.tasks[0]!.docs = []
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('.linked-tasks .dl-chip').map((link) => link.text())).toEqual([
      data.tasks[1]!.title,
    ])
    wrapper.unmount()
  })

  it('没有任务关联当前文档时不显示空入口', async () => {
    const data = useDataStore(pinia)
    data.tasks.forEach((task) => { task.docs = task.docs.filter((id) => id !== 'd7') })
    const wrapper = await mountView('/kb/k3?doc=d7')

    expect(wrapper.find('.linked-tasks').exists()).toBe(false)
    wrapper.unmount()
  })

  it('切换文档后同步地址，刷新仍打开所选文档', async () => {
    const wrapper = await mountView('/kb/k3?doc=d7')
    await wrapper.get('[aria-label="展开全部目录"]').trigger('click')
    const target = wrapper.findAll('.doc-node').find((node) => node.text().includes('阅读笔记：卡片盒笔记法'))!
    await target.trigger('click')
    await flushPromises()
    expect(wrapper.vm.$router.currentRoute.value.query.doc).toBe('d8')
    const path = wrapper.vm.$router.currentRoute.value.fullPath
    wrapper.unmount()
    const reopened = await mountView(path)
    expect(reopened.get('.doc-node.on').text()).toContain('阅读笔记：卡片盒笔记法')
  })

  it('删除文档必须二次确认，取消时不修改持久数据', async () => {
    const wrapper = await mountView('/kb/k3?doc=d7')
    const data = useDataStore(pinia)
    const remove = vi.spyOn(data, 'deleteDoc').mockResolvedValue(undefined)
    const removeAction = () => wrapper.find('.doc-row').findComponent({ name: 'ResourceMenu' }).vm.$emit('select', 'delete')

    removeAction()
    await flushPromises()
    expect(remove).not.toHaveBeenCalled()
    let dialog = wrapper.findComponent(ConfirmActionDialog)
    expect(dialog.props('action').description).toBe('确认删除 健康重启：训练与恢复笔记 吗？')
    expect(dialog.props('action').description).not.toContain('7 天内可恢复')
    expect(dialog.props('action').minimal).toBe(true)
    dialog.vm.$emit('close')
    await flushPromises()
    expect(wrapper.findComponent(ConfirmActionDialog).exists()).toBe(false)
    removeAction()
    await flushPromises()
    dialog = wrapper.findComponent(ConfirmActionDialog)
    await dialog.props('action').run()
    await flushPromises()

    expect(remove).toHaveBeenCalledWith('d7')
    wrapper.unmount()
  })

  it('阅读与专注保留编辑器、正文草稿和原来的目录偏好', async () => {
    const wrapper = await mountView('/kb/k3?doc=d7', false, true)
    const data = useDataStore(pinia)
    data.setDocEdit('d7', { text: '尚未落库的正文' })
    await flushPromises()
    const editor = wrapper.get('.markdown-editor-stub').element
    const original = JSON.stringify(data.docEdits.d7)
    const edit = vi.spyOn(data, 'setDocEdit')
    await wrapper.get('[aria-label="阅读文档"]').trigger('click')
    expect(wrapper.get('.markdown-editor-stub').attributes('readonly')).toBeDefined()
    expect(wrapper.get('.doc-title').attributes('readonly')).toBeDefined()
    await wrapper.get('[aria-label="专注模式"]').trigger('click')
    expect(wrapper.get('#kb-directory').isVisible()).toBe(false)
    expect(wrapper.emitted('focus-change')?.[0]).toEqual([true])
    expect(wrapper.find('.toc').exists()).toBe(false)
    await wrapper.get('[aria-label="退出专注"]').trigger('click')
    expect(wrapper.get('#kb-directory').attributes('style')).not.toContain('display: none')
    await wrapper.get('[aria-label="编辑文档"]').trigger('click')
    expect(wrapper.get('.markdown-editor-stub').element).toBe(editor)
    expect(wrapper.get('.markdown-editor-stub').attributes('readonly')).toBeUndefined()
    expect(JSON.stringify(data.docEdits.d7)).toBe(original)
    expect(edit).not.toHaveBeenCalled()
  })

  it('阅读模式点击目录重命名会进入编辑并聚焦标题', async () => {
    const wrapper = await mountView('/kb/k3?doc=d7', false, true)
    await wrapper.get('[aria-label="阅读文档"]').trigger('click')
    const menu = wrapper.findAllComponents({ name: 'ResourceMenu' }).find(item => item.props('label') === `${useDataStore(pinia).docOf('d7').title}的更多操作`)!
    menu.vm.$emit('select', 'rename')
    await flushPromises()
    expect(wrapper.get('.doc-title').attributes('readonly')).toBeUndefined()
    expect(document.activeElement).toBe(wrapper.get('.doc-title').element)
  })

  it('大目录分批渲染，搜索仍覆盖未渲染的文档并支持继续显示', async () => {
    const data = useDataStore(pinia)
    const library = data.kbById('k3')!
    library.folders = [{ id: 'large-folder', name: '大量文档', docs: Array.from({ length: 520 }, (_, index) => `large-${index}`) }]
    for (let index = 0; index < 520; index++) data.docs[`large-${index}`] = { ...data.docs.d7!, id: `large-${index}`, title: `资料 ${index}`, kbId: 'k3', folderId: 'large-folder' }
    const wrapper = await mountView('/kb/k3')
    await wrapper.get('[aria-label="展开全部目录"]').trigger('click')
    expect(wrapper.findAll('.tree .directory-row')).toHaveLength(500)
    await wrapper.get('.directory-load-more').trigger('click')
    expect(wrapper.findAll('.tree .directory-row')).toHaveLength(521)
    expect(document.activeElement?.getAttribute('data-node')).toBe('d:large-499')
    await wrapper.get('[aria-label="搜索目录"]').trigger('click')
    await wrapper.get('.tree-search input').setValue('资料 519')
    expect(wrapper.findAll('.tree .doc-node')).toHaveLength(1)
    expect(wrapper.get('.tree .doc-node').text()).toContain('资料 519')
    expect(wrapper.find('.directory-load-more').exists()).toBe(false)
  })

  it('专注快捷键不打断输入法，退出后仍保持原收起偏好', async () => {
    const wrapper = await mountView('/kb/k3?doc=d7', false, true)
    await wrapper.get('[aria-label="收起知识库目录"]').trigger('click')
    await wrapper.get('.kb-detail').trigger('keydown', { key: 'F', altKey: true, shiftKey: true, isComposing: true })
    expect(wrapper.find('[aria-label="退出专注"]').exists()).toBe(false)
    await wrapper.get('.kb-detail').trigger('keydown', { key: 'F', altKey: true, shiftKey: true })
    expect(wrapper.find('[aria-label="退出专注"]').exists()).toBe(true)
    await wrapper.get('.kb-detail').trigger('keydown', { key: 'Escape' })
    expect(wrapper.get('#kb-directory').isVisible()).toBe(false)
    expect(wrapper.get('.directory-toggle').attributes('aria-expanded')).toBe('false')
  })

  it('长标题使用可增长文本域，输入法回车不丢失标题', async () => {
    const wrapper = await mountView('/kb/k3?doc=d7')
    const title = wrapper.get('textarea.doc-title')
    const input = '长标题'.repeat(60)
    await title.setValue(input)
    expect(useDataStore(pinia).docOf('d7').title).toBe(input)
    const composing = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })
    title.element.dispatchEvent(composing)
    expect(composing.defaultPrevented).toBe(false)
    const ordinary = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    title.element.dispatchEvent(ordinary)
    expect(ordinary.defaultPrevented).toBe(true)
  })

  it('首页与正文共用任务标签，顶栏可分享，切换格式工具栏保留编辑器', async () => {
    const wrapper = await mountView('/kb/k3?doc=d7', false, true)
    const data = useDataStore(pinia)
    data.docs.d7 = { ...data.docs.d7!, tags: ['阅读', '资料', '项目'] }
    await flushPromises()
    expect(wrapper.findAll('.document-tags .label-chip').map(n => n.text())).toEqual(['阅读', '资料', '项目'])
    expect(wrapper.get('.doc-bar [aria-label="分享到聊天"]').attributes('aria-haspopup')).toBe('dialog')
    const editor = wrapper.get('.markdown-editor-stub').element
    const tools = wrapper.get('[aria-label="格式工具栏"]')
    expect(tools.attributes('aria-expanded')).toBe('true')
    await tools.trigger('click')
    expect(tools.attributes('aria-expanded')).toBe('false')
    expect(wrapper.get('.markdown-editor-stub').element).toBe(editor)
    await wrapper.get('.library-home-link').trigger('click')
    await flushPromises()
    const row = wrapper.get('[data-tree-key="d:d7"]')
    expect(row.findAll('.label-chip').map(n => n.text())).toEqual(['阅读', '资料'])
    expect(row.text()).toContain('+1')
    await wrapper.get('[aria-label="首页文档排序"]').trigger('click')
    ;[...wrapper.findAll('[role="option"]').map(n => n.element as HTMLButtonElement), ...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find(el => el.textContent?.trim() === '最近更新')!.click()
    await flushPromises()
    expect(wrapper.get('.home-documents .tag-summary').text()).toContain('阅读')
  })

  it('窄屏阅读宽度在收起目录后仍有效', async () => {
    const wrapper = await mountView('/kb/k3?doc=d7', false, true)
    await wrapper.get('[aria-label="更多文档操作"]').trigger('click')
    await wrapper.get('[aria-label="文档宽度"] button:last-child').trigger('click')
    await wrapper.get('[aria-label="收起知识库目录"]').trigger('click')
    expect(wrapper.get('.document-pane').classes()).toContain('content-narrow')
  })

  it('手机目录按需覆盖打开，选择当前文档也会收起且不重建编辑器', async () => {
    const original = window.matchMedia
    window.matchMedia = vi.fn(query => ({ matches: query === '(max-width: 760px)', media: query, onchange: null,
      addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn() })) as typeof window.matchMedia
    try {
      const wrapper = await mountView('/kb/k3?doc=d7', false, true)
      const editor = wrapper.get('.markdown-editor-stub').element
      expect(wrapper.get('.directory-toggle').attributes('aria-expanded')).toBe('false')
      await wrapper.get('.directory-toggle').trigger('click')
      expect(wrapper.get('.document-pane').attributes('inert')).toBeDefined()
      expect(document.activeElement).toBe(wrapper.get('.mobile-directory-close').element)
      await wrapper.get('.doc-node.on').trigger('click')
      expect(wrapper.get('.directory-toggle').attributes('aria-expanded')).toBe('false')
      expect(wrapper.get('.document-pane').attributes('inert')).toBeUndefined()
      expect(wrapper.get('.markdown-editor-stub').element).toBe(editor)
      wrapper.unmount()
    } finally { window.matchMedia = original }
  })

  it('本库目录支持方向键、首尾导航和搜索后进入结果', async () => {
    const wrapper = await mountView('/kb/k3?doc=d7', false, false, 'm1', true, false)
    const nodes = wrapper.findAll('.tree [data-node]')
    ;(nodes[0]!.element as HTMLElement).focus()
    await nodes[0]!.trigger('keydown', { key: 'ArrowDown' })
    expect(document.activeElement).toBe(nodes[1]!.element)
    await nodes[1]!.trigger('keydown', { key: 'End' })
    expect(document.activeElement).toBe(nodes[nodes.length - 1]!.element)
    const trigger = wrapper.get('[aria-label="搜索目录"]')
    expect(wrapper.find('.tree-search').exists()).toBe(false)
    await trigger.trigger('click')
    const search = wrapper.get('.tree-search input')
    expect(document.activeElement).toBe(search.element)
    await search.setValue('健康')
    await search.trigger('keydown', { key: 'ArrowDown' })
    expect(document.activeElement).toBe(wrapper.get('.tree [data-node]').element)
    await search.trigger('keydown', { key: 'Escape' })
    expect(document.activeElement).toBe(trigger.element)
    expect(wrapper.find('.tree-search').exists()).toBe(false)
    await trigger.trigger('click')
    expect(wrapper.get<HTMLInputElement>('.tree-search input').element.value).toBe('')
  })

  it('首页按真实父子关系与自定义顺序显示，文件夹搜索保留后代', async () => {
    const data = useDataStore(pinia)
    const library = data.kbById('k3')!
    const first = library.folders[0]!
    library.directory = { 'd:d8': 'd:d7' }
    library.directoryOrder = [`f:${first.id}`, 'd:d7', 'd:d8']
    const wrapper = await mountView('/kb/k3', false, false, 'm1', true, false)
    const child = wrapper.get('.home-directory-index [data-tree-key="d:d8"]')
    expect(child.attributes('aria-level')).toBe('3')
    await wrapper.get('[aria-label="搜索首页文档"]').setValue(first.name)
    expect(wrapper.findAll('.home-document-name').map(node => node.text())).toContain(data.docs.d8!.title)
    expect(wrapper.get('.home-result-count').text()).toContain('2')
  })

  it('删除失败保留文档和确认弹窗，可原位重试且成功后清理路由', async () => {
    const wrapper = await mountView('/kb/k3?doc=d7')
    const data = useDataStore(pinia)
    const remove = vi.spyOn(data, 'deleteDoc').mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(undefined)
    wrapper.find('.doc-row').findComponent({ name: 'ResourceMenu' }).vm.$emit('select', 'delete')
    await flushPromises()
    let buttons = wrapper.findComponent(ConfirmActionDialog).findAll('button')
    await buttons[buttons.length - 1]!.trigger('click')
    await flushPromises()
    expect(wrapper.findComponent(ConfirmActionDialog).text()).toContain('删除失败')
    expect(wrapper.vm.$router.currentRoute.value.query.doc).toBe('d7')
    expect(data.docs.d7).toBeDefined()
    buttons = wrapper.findComponent(ConfirmActionDialog).findAll('button')
    await buttons[buttons.length - 1]!.trigger('click')
    await flushPromises()
    expect(remove).toHaveBeenCalledTimes(2)
    expect(wrapper.findComponent(ConfirmActionDialog).exists()).toBe(false)
    expect(wrapper.vm.$router.currentRoute.value.query.doc).toBeUndefined()
  })

  it('右侧目录展示一至三级标题，并按三级缩进表达层级', async () => {
    const wrapper = await mountView('/kb/k3?doc=d7')
    const d7 = useDataStore(pinia).docs.d7!
    useDataStore(pinia).docs.d7 = {
      ...d7,
      blocks: [
        { h: '一级标题', hLevel: 1 },
        { h: '二级标题', hLevel: 2 },
        { h: '三级标题', hLevel: 3 },
        { h: '四级标题', hLevel: 4 },
      ],
    }
    await wrapper.vm.$nextTick()

    expect(wrapper.get('[title="文档大纲"]').attributes('aria-expanded')).toBe('false')
    await wrapper.get('[title="文档大纲"]').trigger('click')
    expect(wrapper.get('[title="文档大纲"]').attributes('aria-expanded')).toBe('true')
    expect(wrapper.findAll('.toc-item').map((item) => item.text())).toEqual([
      '一级标题',
      '二级标题',
      '三级标题',
    ])
    expect(wrapper.findAll('.toc-item')[2]!.classes()).toContain('deep')
    expect(wrapper.get('.toc').element.parentElement).toBe(wrapper.get('.document-content').element)
    expect(wrapper.find('.doc-wrap .toc').exists()).toBe(false)
    await wrapper.get('[aria-label="关闭文档大纲"]').trigger('click')
    expect(wrapper.find('.toc').exists()).toBe(false)
    await wrapper.get('[title="文档大纲"]').trigger('click')
    await wrapper.get('.toc').trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('.toc').exists()).toBe(false)
    // 切换文档和刷新重开均默认保留四栏。
    const router = wrapper.vm.$router
    await router.replace('/kb/k3?doc=d8')
    await flushPromises()
    expect(wrapper.find('.toc').exists()).toBe(false)
    await router.replace('/kb/k3?doc=d8&find=标题')
    await flushPromises()
    expect(wrapper.find('.toc').exists()).toBe(false)
    wrapper.unmount()
    const reopened = await mountView('/kb/k3?doc=d7')
    expect(reopened.find('.toc').exists()).toBe(false)
  })

  it('手机目录与大纲默认收起，临时展开、切换屏幕和跳篇不覆盖桌面选择或编辑器草稿', async () => {
    const resize = mobileViewport()
    sessionStorage.clear()
    const wrapper = await mountView('/kb/k3?doc=d7', false, true, 'm1', true)
    expect(wrapper.get('#kb-directory').isVisible()).toBe(false)
    expect(wrapper.find('.toc').exists()).toBe(false)
    await wrapper.get('.markdown-editor-stub').setValue('手机阅读中保留的草稿')
    const editor = wrapper.get('.markdown-editor-stub').element
    await wrapper.get('[aria-label="展开知识库目录"]').trigger('click'); await flushPromises()
    expect(wrapper.get('#kb-directory').isVisible()).toBe(true)
    expect(document.activeElement).toBe(wrapper.get('[aria-label="关闭知识库目录"]').element)
    await wrapper.get('.mobile-pane-mask').trigger('click'); await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('.directory-toggle').element)
    expect(wrapper.get('.markdown-editor-stub').element).toBe(editor)
    await resize(false)
    expect(wrapper.get('#kb-directory').isVisible()).toBe(true)
    expect(wrapper.find('.toc').exists()).toBe(false)
    await wrapper.get('[aria-label="文档大纲"]').trigger('click')
    await wrapper.get('[aria-label="收起知识库目录"]').trigger('click')
    await wrapper.get('[aria-label="关闭文档大纲"]').trigger('click')
    const desktopKey = 'wao-task-view-v1:account-m1:m1:knowledge-tree-pane'
    const desktopState = sessionStorage.getItem(desktopKey)
    expect(desktopState).toBe('{"collapsed":true}')
    await resize(true)
    await wrapper.get('[aria-label="文档大纲"]').trigger('click')
    expect(wrapper.find('.toc').exists()).toBe(true)
    await wrapper.get('[aria-label="展开知识库目录"]').trigger('click')
    expect(wrapper.find('.toc').exists()).toBe(false)
    await wrapper.get('.doc-node.on').trigger('click'); await flushPromises()
    expect(wrapper.get('#kb-directory').isVisible()).toBe(false)
    expect(wrapper.get('.markdown-editor-stub').element).toBe(editor)
    expect((editor as HTMLTextAreaElement).value).toBe('手机阅读中保留的草稿')
    await wrapper.vm.$router.replace('/kb/k3?doc=d8'); await flushPromises()
    expect(wrapper.find('.toc').exists()).toBe(false)
    await resize(false)
    expect(wrapper.get('#kb-directory').isVisible()).toBe(false)
    expect(wrapper.find('.toc').exists()).toBe(false)
    expect(sessionStorage.getItem(desktopKey)).toBe(desktopState)
  })

  it('手机大纲跳转后让出正文，Escape尊重输入法，关闭恢复入口焦点', async () => {
    mobileViewport()
    const wrapper = await mountView('/kb/k3?doc=d7', false, true, 'm1', true)
    const d7 = useDataStore(pinia).docs.d7!
    useDataStore(pinia).docs.d7 = { ...d7, blocks: [{ h: '验收标题', hLevel: 1 }] }
    await flushPromises()
    const trigger = wrapper.get('[aria-label="文档大纲"]')
    await trigger.trigger('click'); await flushPromises()
    const close = wrapper.get('[aria-label="关闭文档大纲"]')
    expect(document.activeElement).toBe(close.element)
    await close.trigger('keydown', { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(wrapper.get('.outline-progress button').element)
    await wrapper.get('.toc').trigger('keydown', { key: 'Escape', isComposing: true })
    await wrapper.get('.toc').trigger('keydown', { key: 'Escape', keyCode: 229 })
    expect(wrapper.find('.toc').exists()).toBe(true)
    await wrapper.get('.toc-item').trigger('click'); await flushPromises()
    expect(wrapper.find('.toc').exists()).toBe(false)
    expect(document.activeElement).toBe(trigger.element)
    await trigger.trigger('click'); await wrapper.get('.toc').trigger('keydown', { key: 'Escape' }); await flushPromises()
    expect(wrapper.find('.toc').exists()).toBe(false)
    expect(document.activeElement).toBe(trigger.element)
    await wrapper.get('[aria-label="展开知识库目录"]').trigger('click')
    await wrapper.get('[aria-label="搜索目录"]').trigger('click')
    const search = wrapper.get('[aria-label="搜索本知识库文件夹和文档"]')
    await search.trigger('compositionstart')
    await search.trigger('keydown', { key: 'Escape' })
    expect(wrapper.get('#kb-directory').isVisible()).toBe(true)
    await search.trigger('compositionend')
    await search.trigger('keydown', { key: 'Escape' }); await flushPromises()
    expect(wrapper.get('#kb-directory').isVisible()).toBe(true)
    await wrapper.get('[aria-label="搜索目录"]').trigger('keydown', { key: 'Escape' }); await flushPromises()
    expect(wrapper.get('#kb-directory').isVisible()).toBe(false)
    expect(document.activeElement).toBe(wrapper.get('.directory-toggle').element)
  })

  it('父子导航互斥且同账号切页保留编辑器，切账号清理临时面板和旧正文', async () => {
    mobileViewport(); sessionStorage.clear()
    const visible = ref(true)
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/knowledge', component: KnowledgeWorkspaceView }] })
    await router.push('/knowledge?kb=k3&doc=d7')
    const wrapper = mount(KnowledgeWorkspaceView, { attachTo: document.body, global: {
      plugins: [pinia, router], provide: { [pageVisibleKey as symbol]: visible }, stubs: { MarkdownEditor: MarkdownEditorStub },
    } })
    await flushPromises()
    const editor = wrapper.get('.markdown-editor-stub').element
    await wrapper.get('.directory-toggle').trigger('click')
    expect(wrapper.get('#kb-directory').isVisible()).toBe(true)
    const openLibraries = wrapper.get('.mobile-toolbar button:first-child')
    await openLibraries.trigger('click'); await flushPromises()
    expect(wrapper.get('#kb-directory').isVisible()).toBe(false)
    expect(wrapper.get('.libraries').isVisible()).toBe(true)
    await wrapper.get('.navigation-mask').trigger('click')
    expect(wrapper.get('.workspace-content').element.hasAttribute('inert')).toBe(false)
    await wrapper.get('[aria-label="文档大纲"]').trigger('click')
    expect(wrapper.find('.toc').exists()).toBe(true)
    await openLibraries.trigger('click'); await flushPromises()
    expect(wrapper.find('.toc').exists()).toBe(false)
    visible.value = false; await flushPromises()
    expect(wrapper.get('.libraries').isVisible()).toBe(false)
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    document.dispatchEvent(escape)
    expect(escape.defaultPrevented).toBe(false)
    visible.value = true; await flushPromises()
    expect(wrapper.get('.markdown-editor-stub').element).toBe(editor)
    await wrapper.get('.directory-toggle').trigger('click')
    useSessionStore().account!.accountId = 'different-account-same-member'
    await flushPromises()
    expect(wrapper.get('#kb-directory').isVisible()).toBe(false)
    expect(wrapper.find('.markdown-editor-stub').exists()).toBe(false)
    await openLibraries.trigger('click')
    useSessionStore().account!.accountId = 'third-account-same-member'
    await flushPromises()
    expect(wrapper.get('.libraries').isVisible()).toBe(false)
    expect(wrapper.find('.markdown-editor-stub').exists()).toBe(false)
  })

  it('模板管理展示真实正文，并把编辑后的正文块与名称说明一起保存', async () => {
    const template = {
      id: 'dt1',
      name: '周复盘',
      description: '每周日使用',
      blocks: [{ h: '本周进展', hLevel: 1 }, { p: '填写真实进展' }],
      sourceDocId: 'd7',
      createdAt: '2026-08-19T10:00:00',
      updatedAt: '2026-08-19T10:00:00',
    }
    vi.mocked(fetchDocTemplates).mockResolvedValue([template])
    vi.mocked(apiPatchDocTemplate).mockImplementation(async (_id, payload) => ({
      ...template,
      name: payload.name ?? template.name,
      description: payload.description ?? template.description,
      blocks: payload.blocks ?? template.blocks,
      updatedAt: '2026-08-20T13:00:00',
    }))
    const wrapper = await mountView('/kb/k3?doc=d7', true, true)
    await flushPromises()

    wrapper.get('.library-home-row').findComponent({ name: 'ResourceMenu' }).vm.$emit('select', 'templates')
    await flushPromises()
    expect(wrapper.get('.template-content-preview textarea').attributes('value')).toContain(
      '# 本周进展',
    )

    await wrapper.get('.template-row-actions button').trigger('click')
    const fields = wrapper.findAll('.template-modal.manager input, .template-modal.manager textarea')
    await fields[0]!.setValue('月度复盘')
    await fields[1]!.setValue('每月最后一天使用')
    await wrapper.get('textarea.template-content-editor').setValue('# 本月进展\n\n写入实际结果')
    await wrapper.findAll('.template-row-actions button')[1]!.trigger('click')
    await flushPromises()

    expect(apiPatchDocTemplate).toHaveBeenCalledWith('dt1', {
      name: '月度复盘',
      description: '每月最后一天使用',
      blocks: [{ h: '本月进展', hLevel: 1 }, { p: '写入实际结果' }],
      expectedUpdatedAt: '2026-08-19T10:00:00',
    })
    expect(wrapper.get('.template-edit-status').text()).toContain('已保存到服务器')
    expect(localStorage.getItem('wao-doc-template-draft-v1:m1:dt1')).toBeNull()
    await wrapper.get('.template-edit-footer .template-row-actions button').trigger('click')
    expect(wrapper.get('.template-copy').text()).toContain('月度复盘')
    expect(wrapper.get('.template-content-preview textarea').attributes('value')).toContain(
      '# 本月进展',
    )
    wrapper.unmount()
  })

  it('旧版本模板草稿进入明确冲突态，确认后才允许用最新版本号保存', async () => {
    const template = {
      id: 'dt1',
      name: '服务器新版',
      description: '',
      blocks: [{ p: '服务器刚保存的正文' }],
      sourceDocId: 'd7',
      createdAt: '2026-08-19T10:00:00',
      updatedAt: '2026-08-20T10:00:00',
    }
    localStorage.setItem('wao-doc-template-draft-v1:m1:dt1', JSON.stringify({
      name: '本机旧草稿',
      description: '',
      content: '不能静默覆盖的正文',
      templateUpdatedAt: '2026-08-19T10:00:00',
      savedAt: '2026-08-20T09:00:00',
    }))
    vi.mocked(fetchDocTemplates).mockResolvedValue([template])
    vi.mocked(apiPatchDocTemplate).mockResolvedValue({
      ...template,
      name: '本机旧草稿',
      blocks: [{ p: '不能静默覆盖的正文' }],
      updatedAt: '2026-08-20T10:00:01',
    })
    const wrapper = await mountView('/kb/k3?doc=d7', true, true)

    wrapper.get('.library-home-row').findComponent({ name: 'ResourceMenu' }).vm.$emit('select', 'templates')
    await flushPromises()
    await wrapper.get('.template-row-actions button').trigger('click')
    expect(wrapper.get('.template-edit-status').text()).toContain('其他窗口保存的新版本')
    expect(wrapper.get('textarea.template-content-editor').attributes('value')).toBe(
      '不能静默覆盖的正文',
    )
    expect(apiPatchDocTemplate).not.toHaveBeenCalled()

    await wrapper.findAll('.conflict-actions button')[1]!.trigger('click')
    await flushPromises()
    expect(wrapper.get('.template-edit-status').text()).toContain('尚未同步')
    expect(localStorage.getItem('wao-doc-template-draft-v1:m1:dt1')).toContain(
      '2026-08-20T10:00:00',
    )
    await wrapper.findAll('.template-edit-footer .template-row-actions button')[1]!.trigger('click')
    await flushPromises()

    expect(apiPatchDocTemplate).toHaveBeenCalledWith('dt1', expect.objectContaining({
      expectedUpdatedAt: '2026-08-20T10:00:00',
      blocks: [{ p: '不能静默覆盖的正文' }],
    }))
    expect(localStorage.getItem('wao-doc-template-draft-v1:m1:dt1')).toBeNull()
    wrapper.unmount()
  })

  it('文档和模板粘贴图片都要求真实图床地址，失败时不插入 data URL', async () => {
    const wrapper = await mountView('/kb/k3?doc=d7')
    const data = useDataStore(pinia)
    const upload = vi.spyOn(data, 'uploadImage').mockResolvedValue(null)
    const done = vi.fn<(url: string | null, name: string) => void>()
    const file = new File(['png'], '离线截图.png', { type: 'image/png' })
    const instance = wrapper.vm as unknown as {
      onUploadImage: (file: File, done: (url: string | null, name: string) => void) => Promise<void>
    }

    await instance.onUploadImage(file, done)

    expect(upload).toHaveBeenCalledWith(
      file,
      '文档 · 健康重启：训练与恢复笔记',
      { requirePersisted: true },
    )
    expect(done).toHaveBeenCalledWith(null, '离线截图.png')
    expect(done).not.toHaveBeenCalledWith(expect.stringContaining('data:'), expect.any(String))
    wrapper.unmount()
  })

  it.each(['kb-notes', 'k3'])('知识库入口编辑 %s 时，保存前的图片和附件也使用私有上传', async kbId => {
    const data = useDataStore(pinia)
    data.docs.d7!.kbId = kbId
    const wrapper = await mountView('/kb/k3?doc=d7')
    const image = vi.spyOn(data, 'uploadImage').mockResolvedValue(null)
    const attachment = vi.spyOn(data, 'uploadFile').mockResolvedValue(null)
    const file = new File(['private draft'], '草稿图.png', { type: 'image/png' })
    const instance = wrapper.vm as unknown as {
      onUploadImage: (file: File, done: (url: string | null, name: string) => void) => Promise<void>
      onUploadFile: (file: File, done: (item: null) => void) => Promise<void>
    }
    await instance.onUploadImage(file, vi.fn())
    await instance.onUploadFile(file, vi.fn())
    expect(image).toHaveBeenCalledWith(file, expect.stringMatching(kbId === 'kb-notes' ? /^小记 · / : /^文档 · /), { requirePersisted: true })
    expect(attachment).toHaveBeenCalledWith(file, undefined, true)
    wrapper.unmount()
  })

  it('按成员和模板保留本机草稿，关闭后重新进入会恢复', async () => {
    const template = {
      id: 'dt1',
      name: '周复盘',
      description: '每周日使用',
      blocks: [{ p: '服务端正文' }],
      sourceDocId: 'd7',
      createdAt: '2026-08-19T10:00:00',
      updatedAt: '2026-08-19T10:00:00',
    }
    vi.mocked(fetchDocTemplates).mockResolvedValue([template])
    let wrapper = await mountView('/kb/k3?doc=d7', true, true, 'm1')

    wrapper.get('.library-home-row').findComponent({ name: 'ResourceMenu' }).vm.$emit('select', 'templates')
    await flushPromises()
    await wrapper.get('.template-row-actions button').trigger('click')
    await wrapper.get('textarea.template-content-editor').setValue('只属于成员一的未保存正文')

    expect(localStorage.getItem('wao-doc-template-draft-v1:m1:dt1')).toContain(
      '只属于成员一的未保存正文',
    )
    expect(localStorage.getItem('wao-doc-template-draft-v1:m1:other-template')).toBeNull()
    expect(wrapper.get('.template-edit-status').text()).toContain('尚未同步')
    await wrapper.get('[aria-label="关闭文档模板管理"]').trigger('click')
    expect(wrapper.find('.template-modal.manager').exists()).toBe(false)
    wrapper.unmount()

    wrapper = await mountView('/kb/k3?doc=d7', true, true, 'm1')
    wrapper.get('.library-home-row').findComponent({ name: 'ResourceMenu' }).vm.$emit('select', 'templates')
    await flushPromises()
    await wrapper.get('.template-row-actions button').trigger('click')
    expect(wrapper.get('textarea.template-content-editor').attributes('value')).toBe(
      '只属于成员一的未保存正文',
    )
    expect(wrapper.get('.template-edit-status').text()).toContain('已恢复本机草稿')
    wrapper.unmount()

    wrapper = await mountView('/kb/k3?doc=d7', true, true, 'm2')
    wrapper.get('.library-home-row').findComponent({ name: 'ResourceMenu' }).vm.$emit('select', 'templates')
    await flushPromises()
    await wrapper.get('.template-row-actions button').trigger('click')
    expect(wrapper.get('textarea.template-content-editor').attributes('value')).toBe('服务端正文')
    expect(wrapper.get('.template-edit-status').text()).toContain('已保存到服务器')
    wrapper.unmount()
  })

  it('模板保存失败保留草稿并提供原地重试，成功后才清理草稿', async () => {
    const template = {
      id: 'dt1',
      name: '周复盘',
      description: '',
      blocks: [{ p: '服务端正文' }],
      sourceDocId: 'd7',
      createdAt: '2026-08-19T10:00:00',
      updatedAt: '2026-08-19T10:00:00',
    }
    vi.mocked(fetchDocTemplates).mockResolvedValue([template])
    vi.mocked(apiPatchDocTemplate)
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockImplementationOnce(async (_id, payload) => ({
        ...template,
        name: payload.name ?? template.name,
        description: payload.description ?? template.description,
        blocks: payload.blocks ?? template.blocks,
        updatedAt: '2026-08-20T13:00:00',
      }))
    const wrapper = await mountView('/kb/k3?doc=d7', true, true)

    wrapper.get('.library-home-row').findComponent({ name: 'ResourceMenu' }).vm.$emit('select', 'templates')
    await flushPromises()
    await wrapper.get('.template-row-actions button').trigger('click')
    await wrapper.get('.template-modal.manager input').setValue('失败后仍可重试')
    await wrapper.findAll('.template-edit-footer .template-row-actions button')[1]!.trigger('click')
    await flushPromises()

    expect(wrapper.get('.template-edit-status').text()).toContain('保存失败')
    expect(wrapper.findAll('.template-edit-footer .template-row-actions button')[1]!.text()).toBe('重试保存')
    expect(localStorage.getItem('wao-doc-template-draft-v1:m1:dt1')).toContain('失败后仍可重试')

    await wrapper.findAll('.template-edit-footer .template-row-actions button')[1]!.trigger('click')
    await flushPromises()
    expect(apiPatchDocTemplate).toHaveBeenCalledTimes(2)
    expect(wrapper.get('.template-edit-status').text()).toContain('已保存到服务器')
    expect(localStorage.getItem('wao-doc-template-draft-v1:m1:dt1')).toBeNull()
    wrapper.unmount()
  })

  it('把详情页限制在应用壳剩余视口，并为左右滚动容器阻止滚动串联', () => {
    const source = readFileSync(join(process.cwd(), 'src/views/KbDetailView.vue'), 'utf8')

    expect(source).toContain('height: calc(100dvh - var(--wao-header-h) - var(--wao-tabbar-h))')
    expect(source.match(/overscroll-behavior: contain/g)).toHaveLength(2)
  })
  it('加号和目录右键提供独立表格及画板，并传递页面类型', async () => {
    const wrapper = await mountView('/kb/k3')
    const add = vi.spyOn(useDataStore(pinia), 'addDoc').mockResolvedValue(null)
    await wrapper.get('[aria-label="新增内容"]').trigger('click')
    expect(document.body.textContent).toContain('新建表格')
    expect(document.body.textContent).toContain('新建画板')
    const button = [...document.querySelectorAll('button')].find(item => item.textContent?.trim() === '新建表格')
    button?.click()
    await flushPromises()
    expect(add).toHaveBeenCalledWith('k3', expect.any(String), undefined, 'spreadsheet')
    await wrapper.get('.tree').trigger('contextmenu', { clientX: 20, clientY: 30 })
    await flushPromises()
    const drawing = [...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent === '新建画板') as HTMLButtonElement
    expect(drawing).toBeTruthy()
    drawing.click()
    await flushPromises()
    expect(add).toHaveBeenLastCalledWith('k3', expect.any(String), undefined, 'drawing')
  })

  it('文档目录路径合并到顶部面包屑，移除正文重复路径并支持点击跳转到上级目录或文档', async () => {
    const data = useDataStore(pinia)
    const library = data.kbById('k3')!
    const rootFolder = library.folders[0]!
    const subFolder = { id: 'f-sub', name: '开发部署', docs: ['d8'] }
    library.folders.push(subFolder)
    rootFolder.docs = rootFolder.docs.filter(id => id !== 'd8')
    library.directory = {
      [`f:${subFolder.id}`]: `f:${rootFolder.id}`,
      'd:d7': `f:${subFolder.id}`,
      'd:d8': 'd:d7',
    }

    const wrapper = await mountView('/kb/k3?doc=d8', true, true)

    // 正文上方不再重复渲染独立目录路径
    expect(wrapper.find('.document-path').exists()).toBe(false)

    // 顶部面包屑按「知识库 > 根目录 > 子目录 > 上级文档 > 当前文档」顺序展示
    const links = wrapper.findAll('.doc-location .breadcrumb-link')
    expect(links.map(item => item.text())).toEqual([library.name, rootFolder.name, subFolder.name, data.docs.d7!.title])
    expect(wrapper.get('.doc-location .document-name').text()).toBe(data.docs.d8!.title)
    expect(wrapper.get('.doc-location').attributes('title')).toBe(
      `${library.name} / ${rootFolder.name} / ${subFolder.name} / ${data.docs.d7!.title} / ${data.docs.d8!.title}`,
    )

    // 收起左侧目录后点击顶部文件夹路径，展开目录并定位高亮到该文件夹
    await wrapper.get('.directory-toggle').trigger('click')
    await flushPromises()
    expect(wrapper.get('#kb-directory').isVisible()).toBe(false)
    await links[2]!.trigger('click')
    await flushPromises()
    expect(wrapper.get('#kb-directory').isVisible()).toBe(true)
    const folderNode = wrapper.get(`[data-node="f:${subFolder.id}"]`)
    expect(document.activeElement).toBe(folderNode.element)
    expect(wrapper.get(`[data-directory-key="f:${subFolder.id}"]`).classes()).toContain('located')

    // 点击顶部上级文档路径，直接跳转到该上级文档
    await links[3]!.trigger('click')
    await flushPromises()
    expect(wrapper.vm.$router.currentRoute.value.query.doc).toBe('d7')
    expect(wrapper.get('.doc-location .document-name').text()).toBe(data.docs.d7!.title)

    // 点击顶部知识库名称，返回知识库首页
    await wrapper.get('.doc-location .library-name').trigger('click')
    await flushPromises()
    expect(wrapper.vm.$router.currentRoute.value.query.doc).toBeUndefined()
  })

  it('保存失败时关闭页签提供保留草稿与放弃草稿逃生通道，绝不死锁且不堆叠错误提示', async () => {
    const data = useDataStore(pinia)
    const first = { kb: 'k3', doc: 'd7' }, second = { kb: 'k4', doc: 'd9' }
    data.docs.d7!.kbId = first.kb
    data.docs.d9!.kbId = second.kb
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/knowledge', component: KnowledgeWorkspaceView }] })
    await router.push({ path: '/knowledge', query: first })
    const host = defineComponent({
      setup() { useShortcuts(); provide(pageKey, 'knowledge') },
      template: '<aside data-wao-frame /><main data-wao-page="knowledge"><router-view /></main>',
    })
    const wrapper = mount(host, { attachTo: document.body, global: { plugins: [pinia, router], stubs: { MarkdownEditor: true } } })
    await flushPromises()
    await router.push({ path: '/knowledge', query: second })
    await flushPromises()
    await router.push({ path: '/knowledge', query: first })
    await flushPromises()

    data.apiLive = true
    const persistSpy = vi.spyOn(data, 'persistDocNow').mockImplementation(async (id) => {
      data.markSaved(`doc:${id}`, false, '请先联网下载此内容')
      return false
    })
    data.setDocEdit(first.doc, { title: '测试表格（失败草稿）' })
    await flushPromises()

    // 点击关闭第一个页签：弹出可逃生确认窗（Teleport 到 body），而不是死锁
    const closeBtn = wrapper.findAll('.knowledge-tabs .tab-close')[0]!
    await closeBtn.trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('文档尚未保存，是否关闭页签？')
    expect(document.body.textContent).toContain('测试表格（失败草稿）')
    expect(document.body.textContent).toContain('保留本机草稿并关闭')
    expect(document.body.textContent).toContain('放弃草稿并关闭')
    expect(wrapper.findAll('.knowledge-tabs [role=tab]')).toHaveLength(2)

    // 选择「保留本机草稿并关闭」：页签顺利关闭且切到相邻文档，本机草稿仍保留
    const keepBtn = [...document.querySelectorAll('button')].find(btn => btn.textContent?.trim() === '保留本机草稿并关闭') as HTMLButtonElement
    expect(keepBtn).toBeTruthy()
    keepBtn.click()
    await flushPromises()
    expect(router.currentRoute.value.query.doc).toBe(second.doc)
    expect(wrapper.findAll('.knowledge-tabs [role=tab]')).toHaveLength(1)
    expect(data.docEdits[first.doc]?.title).toBe('测试表格（失败草稿）')

    // 第二个页签同样保存失败时，选择「放弃草稿并关闭」：清空草稿并顺利关闭回首页
    data.setDocEdit(second.doc, { title: '待放弃草稿' })
    await flushPromises()
    const secondCloseBtn = wrapper.findAll('.knowledge-tabs .tab-close')[0]!
    await secondCloseBtn.trigger('click')
    await flushPromises()
    const discardBtn = [...document.querySelectorAll('button')].find(btn => btn.textContent?.trim() === '放弃草稿并关闭') as HTMLButtonElement
    expect(discardBtn).toBeTruthy()
    discardBtn.click()
    await flushPromises()
    expect(router.currentRoute.value.query.doc).toBeUndefined()
    expect(wrapper.findAll('.knowledge-tabs [role=tab]')).toHaveLength(0)
    expect(data.docEdits[second.doc]).toBeUndefined()
    expect(data.docPending(second.doc)).toBe(false)

    persistSpy.mockRestore()
    wrapper.unmount()
  })

  it('文档顶部更多菜单支持「移动到...」跨知识库移动并同步当前路由与目录', async () => {
    const data = useDataStore(pinia)
    const sourceKb = data.kbById('k3')!
    const targetKb = data.kbById('k4')!
    const updatedSource = {
      ...sourceKb,
      folders: sourceKb.folders.map(folder => ({ ...folder, docs: folder.docs.filter(id => id !== 'd7') })),
    }
    const targetFolder = targetKb.folders[0]!
    const updatedTarget = {
      ...targetKb,
      folders: targetKb.folders.map(folder =>
        folder.id === targetFolder.id ? { ...folder, docs: [...folder.docs, 'd7'] } : folder,
      ),
    }
    vi.mocked(apiMoveDoc).mockResolvedValueOnce({
      doc: { ...data.docs.d7!, kbId: 'k4', folderId: targetFolder.id },
      sourceKb: updatedSource,
      targetKb: updatedTarget,
      movedDocIds: ['d7'],
    })

    const wrapper = await mountView('/kb/k3?doc=d7', false, true)
    await wrapper.get('[aria-label="更多文档操作"]').trigger('click')
    await flushPromises()
    const moveButton = [...wrapper.findAll('.doc-more-menu button')].find(btn => btn.text().includes('移动到...'))!
    expect(moveButton).toBeTruthy()
    await moveButton.trigger('click')
    await flushPromises()

    const picker = document.body.querySelector<HTMLButtonElement>('.kb-picker-trigger')!
    expect(picker).toBeTruthy()
    picker.click()
    await flushPromises()
    const targetOption = [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find(opt => opt.textContent?.includes(targetKb.name))!
    expect(targetOption).toBeTruthy()
    targetOption.click()
    await flushPromises()

    const confirmBtn = document.body.querySelector<HTMLButtonElement>('.move-dialog-actions .wao-button--success')!
    expect(confirmBtn.textContent?.trim()).toBe('确认')
    confirmBtn.click()
    await flushPromises()

    expect(apiMoveDoc).toHaveBeenCalledWith('d7', {
      targetKbId: 'k4',
      targetParent: null,
      beforeSibling: null,
    })
    expect(wrapper.vm.$router.currentRoute.value.path).toBe('/knowledge')
    expect(wrapper.vm.$router.currentRoute.value.query).toEqual({ kb: 'k4', doc: 'd7' })
    expect(data.docs.d7!.kbId).toBe('k4')
  })

  it('文档删除弹窗采用极简语雀风：黄色感叹号、确认删除文案与语义绿色确认按钮', async () => {
    const data = useDataStore(pinia)
    const deleteSpy = vi.spyOn(data, 'deleteDoc').mockResolvedValue(undefined)
    const wrapper = await mountView('/kb/k3?doc=d7', false, true)
    const title = data.docs.d7!.title

    await wrapper.get('[aria-label="更多文档操作"]').trigger('click')
    await flushPromises()
    const deleteButton = [...wrapper.findAll('.doc-more-menu button')].find(btn => btn.text().trim() === '删除')!
    expect(deleteButton).toBeTruthy()
    await deleteButton.trigger('click')
    await flushPromises()

    const minimal = document.body.querySelector('.minimal-confirm')!
    expect(minimal).toBeTruthy()
    expect(minimal.querySelector('.minimal-confirm-icon.ri-error-warning-line')).toBeTruthy()
    expect(minimal.textContent).toContain(`确认删除 ${title} 吗？`)
    expect(minimal.textContent).not.toContain('放入回收站')
    expect(minimal.textContent).not.toContain('7 天内可恢复')
    expect(minimal.textContent).not.toContain('7 天后自动删除')

    const buttons = [...minimal.querySelectorAll<HTMLButtonElement>('.confirmation-actions button')]
    expect(buttons.map(btn => btn.textContent?.trim())).toEqual(['取消', '确认'])
    expect(buttons[1]!.classList.contains('wao-button--success')).toBe(true)

    buttons[1]!.click()
    await flushPromises()
    expect(deleteSpy).toHaveBeenCalledWith('d7')
  })

})
