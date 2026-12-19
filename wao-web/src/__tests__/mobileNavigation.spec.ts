import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { useNavStore } from '@/stores/nav'
import SideNav from '@/components/nav/SideNav.vue'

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
  fetchExternalAppRegistry: vi
    .fn<() => Promise<never>>()
    .mockRejectedValue(new Error('测试中保持默认菜单')),
  fetchBuiltinMenuRegistry: vi
    .fn<() => Promise<never>>()
    .mockRejectedValue(new Error('测试中保持默认菜单')),
}))

describe('手机按需完整导航', () => {
  const originalMatchMedia = window.matchMedia
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView
  const scrollIntoView = vi.fn<() => void>()

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    localStorage.setItem(
      'wao-nav-v1',
      JSON.stringify({
        collapsed: false,
        foldedGroups: { 个人: true, 工具: true },
      }),
    )
    window.matchMedia = ((query: string) => ({
      matches: query === '(max-width: 760px)',
      media: query,
      addEventListener: vi.fn<() => void>(),
      removeEventListener: vi.fn<() => void>(),
    })) as unknown as typeof window.matchMedia
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    })
    setActivePinia(createPinia())
  })

  afterEach(() => {
    window.matchMedia = originalMatchMedia
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: originalScrollIntoView,
    })
  })

  async function mountNavigation(path = '/calendar') {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' }, meta: { module: 'home' } },
        { path: '/projects', component: { template: '<div />' }, meta: { module: 'projects' } },
        { path: '/todo', component: { template: '<div />' }, meta: { module: 'todo' } },
        { path: '/calendar', component: { template: '<div />' }, meta: { module: 'calendar' } },
        { path: '/automation', component: { template: '<div />' }, meta: { module: 'automation' } },
        { path: '/settings', component: { template: '<div />' }, meta: { module: 'settings' } },
        { path: '/:pathMatch(.*)*', component: { template: '<div />' } },
      ],
    })
    await router.push(path)
    await router.isReady()
    const wrapper = mount(SideNav, {
      global: { plugins: [router], stubs: { QuickLinks: true } },
    })
    await flushPromises()
    return { router, wrapper }
  }

  it('复用 PC 完整菜单并忽略桌面分组折叠状态', async () => {
    const { wrapper } = await mountNavigation()
    const labels = wrapper.findAll('.item').map((item) => item.attributes('title'))

    expect(wrapper.findAll('.group-label')).toHaveLength(0)
    expect(labels).toEqual(expect.arrayContaining(['待办', '日程']))
    expect(wrapper.find('.mobile-more-item').exists()).toBe(false)
    expect(wrapper.get('.item.active').attributes('title')).toBe('日程')
    expect(wrapper.get('.item.active').attributes('draggable')).not.toBe('true')
    expect(scrollIntoView).toHaveBeenCalled()
    expect(JSON.parse(localStorage.getItem('wao-nav-v1')!).foldedGroups).toEqual({
      个人: true,
      工具: true,
    })
    wrapper.unmount()
  })

  it('手机菜单仍打开原真实路由，设置入口保持可用', async () => {
    const { router, wrapper } = await mountNavigation('/')
    await wrapper.get('[title="待办"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/todo')

    await wrapper.get('.user').trigger('click')
    await flushPromises()
    await wrapper.findAll('.menu-row').find((row) => row.text().includes('成员与系统设置'))!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/settings')
    wrapper.unmount()
  })

  it('手机完整菜单不受桌面侧栏折叠影响，打开当前菜单也发出导航事件', async () => {
    const nav = useNavStore()
    nav.collapsed = true
    const { wrapper } = await mountNavigation('/todo')
    expect(wrapper.classes()).not.toContain('collapsed')
    expect(wrapper.get('.search').isVisible()).toBe(true)
    await wrapper.get('[title="待办"]').trigger('click')
    expect(wrapper.emitted('navigate')).toHaveLength(1)
    expect(nav.collapsed).toBe(true)
    wrapper.unmount()
  })

  it('桌面忽略旧分组折叠偏好并禁用菜单拖拽', async () => {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn<() => void>(),
      removeEventListener: vi.fn<() => void>(),
    })) as unknown as typeof window.matchMedia
    setActivePinia(createPinia())

    const { wrapper } = await mountNavigation('/')
    const labels = wrapper.findAll('.item').map((item) => item.attributes('title'))
    expect(labels).toEqual(expect.arrayContaining(['待办', '日程']))
    for (const label of ['番茄钟', '倒数日', '算一卦']) expect(labels).not.toContain(label)
    expect(wrapper.get('[title="待办"]').attributes('draggable')).not.toBe('true')
    const nav = useNavStore()
    nav.builtinMenusState = 'loaded'
    nav.externalAppsState = 'loaded'
    nav.layoutLoaded = true
    await flushPromises()
    expect(wrapper.get('[title="待办"]').attributes('draggable')).not.toBe('true')
    wrapper.unmount()
  })

  it('折叠桌面侧栏仍直接提供搜索入口，提示当前平台快捷键', async () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })
    useNavStore().collapsed = true
    const { wrapper } = await mountNavigation('/')
    const search = wrapper.get('[aria-label="搜索功能与内容"]')
    expect(search.isVisible()).toBe(true)
    expect(search.text()).toBe('搜索')
    expect(search.attributes('title')).toContain(/Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent) ? '⌘K' : 'Ctrl+K')
    await search.trigger('click')
    expect(wrapper.emitted('open-search')).toHaveLength(1)
    await wrapper.get('[role=separator]').trigger('keydown', { key: 'End' })
    expect(wrapper.get('.search-text').text()).toBe('搜索功能与内容')
    expect(wrapper.get('.kbd').text()).toContain('K')
    wrapper.unmount()
  })
})

describe('手机内容优先与安全区', () => {
  it('主站继续可安装并声明完整安全区', () => {
    const index = readFileSync(join(process.cwd(), 'index.html'), 'utf8')
    const manifest = JSON.parse(
      readFileSync(join(process.cwd(), 'public/manifest.webmanifest'), 'utf8'),
    ) as { display: string; start_url: string; shortcuts: Array<{ url: string }> }

    expect(index).toContain('viewport-fit=cover')
    expect(index).toContain('rel="manifest"')
    expect(index).toContain('apple-mobile-web-app-capable')
    expect(manifest.display).toBe('standalone')
    expect(manifest.start_url).toBe('/notes')
    expect(manifest.shortcuts.map((item) => item.url)).toEqual(['/communication', '/notes', '/projects', '/navigation'])
  })

  it('持久会话 Cookie 与服务端会话统一为三十天', () => {
    const server = readFileSync(
      join(process.cwd(), '../wao-server/src/main/resources/application.yml'),
      'utf8',
    )
    expect(server).toMatch(/session:\n\s+timeout: 30d/)
    expect(server).toMatch(/same-site: lax\n\s+#[^\n]+\n\s+max-age: 30d/)
  })
})
