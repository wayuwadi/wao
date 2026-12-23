import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import SideNav from '@/components/nav/SideNav.vue'
import KnowledgeQuickLinks from '@/components/knowledge/KnowledgeQuickLinks.vue'
import { KNOWLEDGE_NAV_ENTRY_PATH, mainNavigationPath } from '@/config/nav'
import { installKnowledgeResume } from '@/utils/knowledgeResume'

vi.mock('@/api/navigationLayout', () => ({
  fetchNavigationLayout: vi.fn().mockResolvedValue({ revision: 'none', layout: null }),
  saveNavigationLayout: vi.fn(),
}))
vi.mock('@/api/favorites', () => ({
  fetchPreference: vi.fn<() => Promise<string>>().mockResolvedValue(''),
  savePreference: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  fetchFavorites: vi.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
  apiAddFavorite: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  apiRemoveFavorite: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
}))
vi.mock('@/api/system', () => ({
  fetchExternalAppRegistry: vi.fn<() => Promise<never>>().mockRejectedValue(new Error('测试中保持默认菜单')),
  fetchBuiltinMenuRegistry: vi.fn<() => Promise<never>>().mockRejectedValue(new Error('测试中保持默认菜单')),
}))

const view = { template: '<div />' }
const shortcuts = [
  { id: 'notes', label: '小记', icon: 'ri-quill-pen-fill' },
  { id: 'drawings', label: '草图', icon: 'ri-artboard-line' },
] as const
const identity = 'account:member'

function buildRouter() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: view, meta: { module: 'home' } },
      { path: '/communication', name: 'communication', component: view, meta: { module: 'communication' } },
      { path: '/todo', component: view, meta: { module: 'todo' } },
      { path: '/calendar', component: view, meta: { module: 'calendar' } },
      { path: '/notes', name: 'notes', component: view, meta: { module: 'notes' } },
      { path: '/drawings', name: 'drawings', component: view, meta: { module: 'drawings' } },
      { path: '/knowledge', name: 'knowledge', component: view, meta: { module: 'knowledge' } },
      { path: '/kb/:id', name: 'kb', component: view, meta: { module: 'knowledge' } },
      { path: '/:pathMatch(.*)*', component: view },
    ],
  })
  installKnowledgeResume(router, () => identity)
  return router
}

async function mountNavigation(path: string, router = buildRouter()) {
  await router.push(path)
  await router.isReady()
  const wrapper = mount({
    components: { SideNav, KnowledgeQuickLinks },
    setup: () => ({ shortcuts }),
    template: '<SideNav /><KnowledgeQuickLinks :shortcuts="shortcuts" />',
  }, { global: { plugins: [router], stubs: { QuickLinks: true } } })
  await flushPromises()
  return { router, wrapper }
}

const knowledgeIcon = (wrapper: ReturnType<typeof mount>) => wrapper.get('.item[title="知识库"]')
const quick = (wrapper: ReturnType<typeof mount>, label: string) => wrapper.get(`.quick-section[aria-label="${label}"]`)

async function clickKnowledge(wrapper: ReturnType<typeof mount>) {
  await knowledgeIcon(wrapper).trigger('click')
  await flushPromises()
}

describe('主导航「知识库」图标精准恢复上次打开位置', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
  })

  it('主导航知识库入口走 /knowledge，由 knowledgeResume 决定落点', () => {
    expect(KNOWLEDGE_NAV_ENTRY_PATH).toBe('/knowledge')
    expect(mainNavigationPath('knowledge', '/knowledge')).toBe('/knowledge')
    expect(mainNavigationPath('todo', '/todo')).toBe('/todo')
    expect(mainNavigationPath('communication', '/communication')).toBe('/communication')
  })

  it.each([
    ['待办', '/todo'],
    ['消息', '/communication'],
    ['日程', '/calendar'],
    ['首页', '/'],
  ])('首次全新使用从「%s」切入点击知识库图标，安全回退到小记', async (_name, path) => {
    const { router, wrapper } = await mountNavigation(path)
    await clickKnowledge(wrapper)
    expect(router.currentRoute.value.path).toBe('/notes')
    expect(router.currentRoute.value.query).toEqual({})
    wrapper.unmount()
  })

  it.each([
    ['具体文档', '/knowledge?kb=kb1&doc=doc1', '/knowledge', { kb: 'kb1', doc: 'doc1' }],
    ['具体画板', '/drawings?drawing=dr1', '/drawings', { drawing: 'dr1' }],
    ['画板墙', '/drawings', '/drawings', {}],
    ['具体知识库首页', '/knowledge?kb=kb1', '/knowledge', { kb: 'kb1' }],
    ['小记', '/notes', '/notes', {}],
  ])('切去待办后再点知识库图标，精准恢复上次打开的%s（含冷重启）', async (_label, visited, expectedPath, expectedQuery) => {
    const first = await mountNavigation(visited)
    await first.router.push('/todo')
    await clickKnowledge(first.wrapper)
    expect(first.router.currentRoute.value.path).toBe(expectedPath)
    expect(first.router.currentRoute.value.query).toEqual(expectedQuery)
    first.wrapper.unmount()

    // 模拟冷重启（清空 sessionStorage，重新创建 router）
    sessionStorage.clear()
    const restarted = await mountNavigation('/todo')
    await clickKnowledge(restarted.wrapper)
    expect(restarted.router.currentRoute.value.path).toBe(expectedPath)
    expect(restarted.router.currentRoute.value.query).toEqual(expectedQuery)
    restarted.wrapper.unmount()
  })

  it.each([
    '/knowledge?kb=kb1&doc=doc1',
    '/knowledge?kb=kb1',
    '/knowledge?home=1',
    '/kb/legacy?doc=old',
    '/drawings?drawing=dr1',
    '/drawings',
    '/notes',
  ])('已身处知识库页面 %s 时再次点击知识库图标，保持当前页面不变，绝不强跳小记', async (path) => {
    const { router, wrapper } = await mountNavigation(path)
    const before = router.currentRoute.value.fullPath
    await clickKnowledge(wrapper)
    expect(router.currentRoute.value.fullPath).toBe(before)
    wrapper.unmount()
  })

  it('小记页中主导航图标与第二栏「小记」同时高亮，草图不高亮', async () => {
    const { wrapper } = await mountNavigation('/todo')
    await clickKnowledge(wrapper)
    expect(wrapper.findAll('.item.active').map(item => item.attributes('title'))).toEqual(['知识库'])
    expect(quick(wrapper, '小记').classes()).toContain('active')
    expect(quick(wrapper, '小记').attributes('aria-current')).toBe('page')
    expect(quick(wrapper, '草图').classes()).not.toContain('active')
    wrapper.unmount()
  })

  it('进入具体知识库或草图后，知识库图标保持高亮且二级入口同步切换', async () => {
    const { router, wrapper } = await mountNavigation('/notes')
    await router.push({ path: '/knowledge', query: { kb: 'kb-chat' } })
    await flushPromises()
    expect(wrapper.findAll('.item.active').map(item => item.attributes('title'))).toEqual(['知识库'])
    expect(quick(wrapper, '小记').classes()).not.toContain('active')
    await router.push({ name: 'drawings' })
    await flushPromises()
    expect(quick(wrapper, '草图').classes()).toContain('active')
    expect(quick(wrapper, '小记').classes()).not.toContain('active')
    wrapper.unmount()
  })

  it('点击其他主导航图标不受影响', async () => {
    const { router, wrapper } = await mountNavigation('/')
    await wrapper.get('.item[title="待办"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/todo')
    wrapper.unmount()
  })
})

describe('知识库深链、二级目录与快捷跳转不受影响', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
  })

  it.each([
    ['聊天转存标识 / 分享卡片 / 命令面板直达文档', '/knowledge?kb=kb1&doc=doc1', { kb: 'kb1', doc: 'doc1' }],
    ['直达具体知识库', '/knowledge?kb=kb1', { kb: 'kb1' }],
    ['旧版知识库链接', '/kb/kb2?doc=d2', { doc: 'd2' }],
    ['直达具体画板', '/drawings?drawing=dr9', { drawing: 'dr9' }],
  ])('%s：目标路由原样保留', async (_name, path, query) => {
    const { router, wrapper } = await mountNavigation('/todo')
    await router.push(path)
    await flushPromises()
    expect(router.currentRoute.value.path).toBe(path.split('?')[0])
    expect(router.currentRoute.value.query).toEqual(query)
    wrapper.unmount()
  })

  it('二级目录点击「草图」「小记」按各自目标打开', async () => {
    const { router, wrapper } = await mountNavigation('/knowledge?kb=kb1&doc=doc1')
    await quick(wrapper, '小记').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/notes')
    await router.push('/knowledge?kb=kb1')
    await flushPromises()
    await quick(wrapper, '草图').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/drawings')
    wrapper.unmount()
  })

  it('刷新或窗口恢复到具体路由时保持原路由，不被改写', async () => {
    for (const path of ['/knowledge?kb=kb1&doc=doc1', '/kb/kb1?doc=doc1', '/knowledge?home=1', '/drawings', '/drawings?drawing=dr1']) {
      const { router, wrapper } = await mountNavigation(path)
      expect(router.currentRoute.value.fullPath).toBe(path)
      wrapper.unmount()
    }
  })
})
