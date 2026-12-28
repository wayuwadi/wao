import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import AppLayout from '@/layouts/AppLayout.vue'
import SiteFooter from '@/components/SiteFooter.vue'
import ProjectDetailView from '@/views/ProjectDetailView.vue'
import NewTaskModal from '@/components/overlays/NewTaskModal.vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { usePreferenceStore } from '@/stores/preferences'
import { useUiStore } from '@/stores/ui'
import { seedDataStore } from './helpers/seedDataStore'

// Entry behavior does not depend on SVG asset loading (Windows file:///brand resolution).
vi.mock('@/components/WaoLogo.vue', () => ({ default: { template: '<span />' } }))

// 本文件只验证入口与表单外壳，不验证编辑器。模块级 mock 可阻止 AppLayout 静态导入
// NewTaskModal 时在用例结束后继续解析 Tiptap，避免 CI 并行运行时发生环境销毁竞态。
vi.mock('@/components/ui/MarkdownEditor.vue', () => ({
  __esModule: true,
  default: { name: 'MarkdownEditor', template: '<div class="markdown-editor-stub" />' },
}))
vi.mock('@/components/task/TaskDrawer.vue', () => ({
  __esModule: true,
  default: { name: 'TaskDrawer', template: '<div class="task-drawer-stub" />' },
}))

function router() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/knowledge', meta: { module: 'knowledge' }, component: { template: '<div />' } },
      { path: '/projects/:id', name: 'project', component: { template: '<div />' } },
      { path: '/:pathMatch(.*)*', component: { template: '<div />' } },
    ],
  })
}

async function mountLayout() {
  const r = router()
  r.push('/')
  await r.isReady()
  return mount(AppLayout, {
    global: {
      plugins: [r],
      stubs: {
        TaskDrawer: true,
        NewTaskModal: true,
        NewProjectModal: true,
        QuickNoteModal: true,
        GlobalSearch: true,
        ShortcutsHelp: true,
        Celebration: true,
        NotificationCenter: true,
        FloatingChat: true,
        RouterView: true,
        PageSectionNav: { template: '<div class="page-section-nav-stub" />' },
      },
    },
  })
}

describe('右上角新建入口', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    seedDataStore()
    vi.spyOn(useDataStore(), 'hydrate').mockResolvedValue(undefined as never)
  })

  it('清单和视图变化不重复打开任务，新的子任务和评论链接仍能定位', async () => {
    const wrapper = await mountLayout()
    const router = wrapper.vm.$router
    const ui = useUiStore()
    const open = vi.spyOn(ui, 'openTask')
    const task = useDataStore().tasks[0]!.id
    await flushPromises()
    await router.push({ path: '/todo', query: { task, list: 'work' } })
    expect(ui.openTaskId).toBe(task)
    open.mockClear()
    await router.replace({ query: { task, list: 'wao' } })
    await router.replace({ query: { task, list: 'work', layout: 'quadrant' } })
    expect(open).not.toHaveBeenCalled()
    await router.push({ query: { task, sub: 's1' } })
    expect(ui.openTaskSubId).toBe('s1')
    open.mockClear()
    await router.push({ query: { task, sub: 's1', comment: 'c1' } })
    await flushPromises()
    expect(open).toHaveBeenCalledWith(task, 's1')
    wrapper.unmount()
  })

  it('关闭详情后清除任务定位，来回切换清单不会重弹，主动点击同一链接可重开', async () => {
    const wrapper = await mountLayout()
    const router = wrapper.vm.$router
    const ui = useUiStore()
    const task = useDataStore().tasks[0]!.id
    const link = { path: '/todo', query: { task, sub: 's1', comment: 'c1', run: 'r1', list: 'wao', layout: 'quadrant' }, hash: '#keep' }
    await router.push(link)
    await flushPromises()
    expect(ui.openTaskId).toBe(task)
    ui.closeTask()
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ list: 'wao', layout: 'quadrant' })
    expect(router.currentRoute.value.hash).toBe('#keep')
    for (const list of ['work', 'wao']) {
      await router.replace({ query: { ...router.currentRoute.value.query, list } })
      expect(ui.openTaskId).toBeNull()
    }
    await router.push(link)
    await flushPromises()
    expect(ui.openTaskId).toBe(task)
    ui.closeTask()
    await router.push('/knowledge')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/knowledge')
    wrapper.unmount()
  })

  it('主内容直接从顶部开始，动态铃铛移到侧栏，侧栏隐藏搜索按钮', async () => {
    const wrapper = await mountLayout()
    expect(wrapper.find('.side .tools-trigger').exists()).toBe(true)
    expect(wrapper.find('.side .search').exists()).toBe(false)
    expect(wrapper.find('.side [aria-label="搜索功能与内容"]').exists()).toBe(false)
    expect(wrapper.find('.main > .content:first-child').exists()).toBe(true)
    expect(wrapper.find('.main > header, .tabbar-shell').exists()).toBe(false)
    wrapper.unmount()
  })

  it('隐藏侧栏搜索按钮后，首页和其他页面仍可通过 Cmd/Ctrl+K 唤出与关闭全局搜索', async () => {
    const wrapper = await mountLayout()
    const ui = useUiStore()
    expect(ui.searchOpen).toBe(false)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, cancelable: true }))
    expect(ui.searchOpen).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, repeat: true, cancelable: true }))
    expect(ui.searchOpen).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, cancelable: true }))
    expect(ui.searchOpen).toBe(false)

    await wrapper.vm.$router.push('/knowledge')
    await flushPromises()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, cancelable: true }))
    expect(ui.searchOpen).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, isComposing: true, cancelable: true }))
    expect(ui.searchOpen).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, cancelable: true }))
    expect(ui.searchOpen).toBe(false)
    wrapper.unmount()
  })

  it('Cmd/Ctrl+Shift+J 和 Cmd/Ctrl+J 不再拦截按键或打开 WAO AI 对话面板，界面入口仍可打开', async () => {
    const wrapper = await mountLayout()
    const ui = useUiStore()
    for (const init of [
      { key: 'J', metaKey: true, shiftKey: true, cancelable: true },
      { key: 'J', ctrlKey: true, shiftKey: true, cancelable: true },
      { key: 'j', metaKey: true, cancelable: true },
      { key: 'j', ctrlKey: true, cancelable: true },
    ]) {
      const event = new KeyboardEvent('keydown', init)
      window.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
      expect(ui.assistantOpen).toBe(false)
    }
    ui.openAssistant()
    expect(ui.assistantOpen).toBe(true)
    ui.closeAssistant()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, cancelable: true }))
    expect(ui.searchOpen).toBe(true)
    wrapper.unmount()
  })

  it('Mac 快速操作保留任务和小记入口，记录小记不影响当前任务和页面', async () => {
    vi.stubGlobal('waoDesktop', {})
    const ui = useUiStore()
    const wrapper = await mountLayout()
    try {
      window.dispatchEvent(new CustomEvent('wao-local-quick', {detail:'task'}))
      expect(ui.modal).toBe('task')
      ui.closeModal()
      ui.openTask('existing-task')
      window.dispatchEvent(new CustomEvent('wao-local-quick', {detail:'note'}))
      await flushPromises()
      expect(ui.modal).toBe('note')
      expect(ui.openTaskId).toBe('existing-task')
      expect(wrapper.vm.$router.currentRoute.value.path).toBe('/')
      ui.closeModal()
      expect(ui.openTaskId).toBe('existing-task')
    } finally {
      wrapper.unmount()
      vi.unstubAllGlobals()
    }
  })

  it('Mac 快速操作支持 ⌘⇧T 跳转待办页且不强关锁定弹窗，⌘⇧H 支持主窗口与悬浮模式双链路切换', async () => {
    useSessionStore().accept({
      accountId: 'acc',
      member: { id: 'm1', name: '测试', initial: '测', color: '#4358D6', role: 'member' },
      identities: [],
      createdAt: '',
    })
    const channels: BroadcastChannel[] = []
    const drawingWindow = vi.fn(async (operation: string, token: string) => {
      if (operation === 'open') {
        const channel = new BroadcastChannel('wao-drawings-' + token)
        channels.push(channel)
        channel.postMessage({ type: 'ready' })
      }
    })
    vi.stubGlobal('waoDesktop', { drawingWindow })
    const ui = useUiStore()
    const wrapper = await mountLayout()
    try {
      ui.openSearch()
      ui.toggleHelp()
      window.dispatchEvent(new CustomEvent('wao-local-quick', { detail: 'todo' }))
      await flushPromises()
      expect(ui.searchOpen).toBe(false)
      expect(ui.helpOpen).toBe(false)
      expect(wrapper.vm.$router.currentRoute.value.path).toBe('/todo')

      // 画板开启悬浮模式时直接切换置顶画板墙悬浮窗，不改主窗路由
      window.dispatchEvent(
        new CustomEvent('wao-local-quick', { detail: { kind: 'drawing', floating: true } }),
      )
      await vi.waitFor(() =>
        expect(drawingWindow).toHaveBeenCalledWith('show', expect.any(String), { floating: true }),
      )
      expect(drawingWindow).toHaveBeenCalledWith('open', expect.any(String), { floating: true })
      expect(wrapper.vm.$router.currentRoute.value.path).toBe('/todo')

      window.dispatchEvent(
        new CustomEvent('wao-local-quick', { detail: { kind: 'drawing', floating: true } }),
      )
      await vi.waitFor(() =>
        expect(drawingWindow).toHaveBeenCalledWith('toggle', expect.any(String), { floating: true }),
      )

      // 画板默认主窗口模式（floating: false）直接导航到主窗 /drawings
      window.dispatchEvent(new CustomEvent('wao-local-quick', { detail: 'drawing' }))
      await flushPromises()
      expect(wrapper.vm.$router.currentRoute.value.path).toBe('/drawings')

      // ⌘⇧L 唤起主窗聊天（jumpLatest: true）时派发一次性 wao-chat-jump-latest；非快捷键不派发
      const jumpLatestEvents: Event[] = []
      const onJumpLatest = (event: Event) => jumpLatestEvents.push(event)
      window.addEventListener('wao-chat-jump-latest', onJumpLatest)
      try {
        window.dispatchEvent(
          new CustomEvent('wao-local-quick', { detail: { kind: 'toggle-chat', floating: false } }),
        )
        await flushPromises()
        expect(wrapper.vm.$router.currentRoute.value.path).toBe('/communication')
        expect(jumpLatestEvents).toHaveLength(0)

        window.dispatchEvent(
          new CustomEvent('wao-local-quick', {
            detail: { kind: 'toggle-chat', floating: false, jumpLatest: true },
          }),
        )
        await flushPromises()
        expect(wrapper.vm.$router.currentRoute.value.path).toBe('/communication')
        expect(jumpLatestEvents).toHaveLength(1)
        expect(window.waoPendingChatJumpLatest).toBe(true)
        delete window.waoPendingChatJumpLatest
      } finally {
        window.removeEventListener('wao-chat-jump-latest', onJumpLatest)
      }
    } finally {
      for (const channel of channels) channel.close()
      wrapper.unmount()
      vi.unstubAllGlobals()
    }
  })

  it('手机悬浮新建入口仍可直接打开任务表单', async () => {
    const ui = useUiStore()
    const wrapper = await mountLayout()

    const fab = wrapper.find('.fab')
    expect(fab.attributes('aria-label')).toBe('新建任务')
    await fab.trigger('click')

    expect(ui.modal).toBe('task')
    wrapper.unmount()
  })

  it('首页隐藏本页目录，其他页面仍保留分区导航', async () => {
    const wrapper = await mountLayout()
    expect(wrapper.find('.page-section-nav-stub').exists()).toBe(false)

    await wrapper.vm.$router.push('/projects/p1')
    await flushPromises()
    expect(wrapper.find('.page-section-nav-stub').exists()).toBe(true)
    wrapper.unmount()
  })

  it('桌面客户端通过本机桥接启用工作区布局，顶栏不显示同步面板入口', async () => {
    vi.stubGlobal('waoDesktop', { status: '存在冲突' })
    try {
      const wrapper = await mountLayout()
      expect(wrapper.classes()).toContain('native-app')
      expect(wrapper.find('.site-footer').exists()).toBe(false)
      expect(wrapper.find('[aria-label="同步与备份"]').exists()).toBe(false)
      wrapper.unmount()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('知识库使用紧凑手机页脚，离开后恢复普通页面策略', async () => {
    const wrapper = await mountLayout()
    expect(wrapper.getComponent(SiteFooter).props('compactMobile')).toBe(false)
    await wrapper.vm.$router.push('/knowledge')
    await flushPromises()
    expect(wrapper.getComponent(SiteFooter).props('compactMobile')).toBe(true)
    await wrapper.vm.$router.push('/')
    await flushPromises()
    expect(wrapper.getComponent(SiteFooter).props('compactMobile')).toBe(false)
    wrapper.unmount()
  })
})

describe('新建任务的所属项目', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    seedDataStore()
    usePreferenceStore().defaultProject = useDataStore().projects[0]!.id
  })

  it('项目页入口不被旧全局草稿覆盖，重开恢复该项目草稿', async () => {
    const data = useDataStore(), project = data.projects[1]!
    localStorage.setItem('wao-new-task-draft-v1', JSON.stringify({ title: '全局草稿', project: data.projects[0]!.id }))
    const r = router(); await r.push(`/projects/${project.id}`)
    const first = mount(NewTaskModal, { global: { plugins: [r] } })
    expect(first.get('[aria-label="所属清单"]').element).toHaveProperty('value', project.id)
    expect(first.get('.title-input').element).toHaveProperty('value', '')
    await first.get('.title-input').setValue('项目草稿'); first.unmount()
    await r.push(`/projects/${project.id}`)
    const second = mount(NewTaskModal, { global: { plugins: [r] } })
    expect(second.get('.title-input').element).toHaveProperty('value', '项目草稿')
    expect(JSON.parse(localStorage.getItem('wao-new-task-draft-v1')!).title).toBe('全局草稿'); second.unmount()
  })

  it('真实清单替换加载期间，未指定清单始终显示收集箱', async () => {
    const data = useDataStore()
    const fixtureProject = data.projects[0]!
    const realProject = { ...fixtureProject, id: 'real-project', name: '真实项目' }
    const wrapper = mount(NewTaskModal, {
      global: { stubs: { MarkdownEditor: true } },
    })

    expect(wrapper.get('[aria-label="所属清单"]').element).toHaveProperty('value', '')
    expect(wrapper.find('[aria-label="负责人"]').exists()).toBe(false)
    const details = wrapper.get('[aria-label="优先级"]').element.closest('details')
    expect(details?.open).toBe(false)
    expect(details?.querySelector('[aria-label="截止日期"]')).toBeTruthy()
    expect(wrapper.get('.foot').element.parentElement).toBe(wrapper.get('.modal').element)

    data.projects = [realProject]
    await flushPromises()

    expect(wrapper.get('[aria-label="所属清单"]').element).toHaveProperty('value', '')
    expect(wrapper.findAll('[aria-label="所属清单"] option').map((pill) => pill.text())).not.toContain(fixtureProject.name)
    wrapper.unmount()
  })

  it('新建任务不再提供 PDCA 入口，普通任务仍可正常创建', async () => {
    const data = useDataStore()
    const before = data.tasks.length
    const wrapper = mount(NewTaskModal, {
      global: { stubs: { MarkdownEditor: true } },
    })

    await wrapper.find('.title-input').setValue('连续一周早睡')
    expect(wrapper.find('.pdca-toggle').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('使用 PDCA 跟踪')
    await wrapper.find('.foot .btn-primary').trigger('click')

    expect(data.tasks).toHaveLength(before + 1)
    expect(data.tasks[0]!.pdcaCycles).toEqual([])
    expect(data.tasks[0]!.pr).toBe('P2')
    expect(data.tasks[0]!.owner).toBe(useSessionStore().currentUser.id)
    expect(data.tasks[0]!.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    wrapper.unmount()
  })
})

describe('项目任务视图', () => {
  let data: ReturnType<typeof useDataStore>

  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    data = useDataStore()
    seedDataStore(data)
  })

  async function mountProject() {
    const r = router()
    r.push(`/projects/${data.projects[0]!.id}`)
    await r.isReady()
    return mount(ProjectDetailView, {
      global: { plugins: [r], stubs: { ProjectSettingsModal: true } },
    })
  }

  it('普通入口默认进入表格，不是看板', async () => {
    const wrapper = await mountProject()

    expect(wrapper.find('.board').exists()).toBe(false)
    expect(wrapper.find('.task-list-card').exists()).toBe(true)
    wrapper.unmount()
  })

  it('手动切到看板后，从普通入口重新打开恢复看板', async () => {
    const first = await mountProject()
    await first.findAll('.seg-btn').find(button => button.text() === '看板')!.trigger('click')
    await flushPromises()
    expect(first.find('.board').exists()).toBe(true)
    first.unmount()

    // 重开普通入口恢复持久化的项目视图。
    setActivePinia(createPinia())
    data = useDataStore()
    seedDataStore(data)
    const second = await mountProject()
    expect(second.find('.board').exists()).toBe(true)
    second.unmount()
  })

  it('看板「待办」列头有加号，点它直接新建这个项目的任务', async () => {
    const ui = useUiStore()
    const wrapper = await mountProject()
    await wrapper.findAll('.seg-btn').find(button => button.text() === '看板')!.trigger('click')
    await flushPromises()

    const adds = wrapper.findAll('.board-col-add')
    // 只有「待办」一列有加号
    expect(adds).toHaveLength(1)
    expect(wrapper.findAll('.board-col')[0]!.text()).toContain('待办')

    await adds[0]!.trigger('click')
    expect(ui.modal).toBe('task')
    expect(ui.modalProject).toBe(data.projects[0]!.id)
    wrapper.unmount()
  })
})

vi.mock('@/api/favorites', async original => ({ ...await original<typeof import('@/api/favorites')>(), fetchPreference: vi.fn().mockResolvedValue(''), savePreference: vi.fn().mockResolvedValue(undefined) }))
