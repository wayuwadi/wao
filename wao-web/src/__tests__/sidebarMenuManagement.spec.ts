import { useConversations } from '@/stores/conversations'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { useFavoritesStore } from '@/stores/favorites'
import { useKnowledgeFavoritesStore } from '@/stores/knowledgeFavorites'
import { seedDataStore } from './helpers/seedDataStore'
import SideNav from '@/components/nav/SideNav.vue'
import { FIXED_NAV_IDS, mainNavigationPath } from '@/config/nav'
import { useNavStore } from '@/stores/nav'
import { useSessionStore } from '@/stores/session'
import type { AuthSession } from '@/api/auth'
vi.mock('@/api/system', () => ({ fetchExternalAppRegistry: vi.fn().mockResolvedValue({ apps: [] }) }))
const labels = ['消息', '待办', '知识库', '资料', '密码本', '日程', '全部功能', '查词']
describe('统一主菜单', () => {
  beforeEach(() => {
    localStorage.clear(); setActivePinia(createPinia())
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  })
  it('左上角品牌在两种宽度都回首页，仅用分隔线调整和收起侧栏', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }] })
    await router.push('/todo')
    const view = mount(SideNav, { global: { plugins: [router] } })
    expect(view.find('.wao-logo-symbol').exists()).toBe(true)
    expect(view.find('.wao-logo-name').exists()).toBe(false)
    expect(view.find('.user-name').exists()).toBe(false)
    expect(view.find('.item[aria-label="首页"]').exists()).toBe(false)
    await view.get('.side-brand').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/')
    expect(view.find('.side-toggle').exists()).toBe(false)
    const resize = view.get('[role="separator"]')
    expect(resize.attributes('aria-valuenow')).toBe('68')
    await resize.trigger('keydown', { key: 'End' })
    expect(view.find('.wao-logo-name').exists()).toBe(true)
    expect(view.find('.user-name').exists()).toBe(true)
    await resize.trigger('keydown', { key: 'Home' })
    expect(resize.attributes('aria-valuenow')).toBe('236')
    await resize.trigger('keydown', { key: 'ArrowRight' })
    expect(resize.attributes('aria-valuenow')).toBe('252')
    expect(view.find('.side-toggle').exists()).toBe(false)
    const drag = (type: string, clientX: number) =>
      resize.element.dispatchEvent(new PointerEvent(type, { pointerId: 1, button: 0, clientX }))
    drag('pointerdown', 252)
    drag('pointermove', 68)
    drag('pointerup', 68)
    await view.vm.$nextTick()
    expect(view.find('.user-name').exists()).toBe(false)
    expect(resize.attributes('aria-valuenow')).toBe('68')
    await resize.trigger('keydown', { key: 'End' })
    await router.push('/todo')
    await view.get('.side-brand').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/')
    view.unmount()
  })
  it('消息未读数附着在图标内，清零后移除角标', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div />' } }] })
    await router.push('/')
    const store = useConversations()
    store.state = {
      ...store.state,
      rooms: [{ id: 'room', unread: 101, muted: false } as typeof store.state.rooms[number]],
    }
    const view = mount(SideNav, { global: { plugins: [router], stubs: { Popover: { template: '<slot />' } } } })
    const badge = view.get('[aria-label="消息，101 条未读"] .side-nav-icon .side-chat-unread')
    expect(badge.text()).toBe('99+')
    store.state = { ...store.state, rooms: [] }
    await view.vm.$nextTick()
    expect(view.find('.side-chat-unread').exists()).toBe(false)
    view.unmount()
  })
  it('桌面单击消息进主窗口，双击才打开独立窗口并在失败时保留原页', async () => {
    vi.useFakeTimers()
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
    })
    await router.push('/todo?view=today')
    const openCommunication = vi.fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('窗口不可用'))
    const store = useConversations()
    store.state = {
      ...store.state,
      rooms: [{ id: 'room', unread: 2, latestUnreadSeq: 7, muted: false } as typeof store.state.rooms[number]],
    }
    vi.stubGlobal('waoDesktop', { openCommunication })
    const view = mount(SideNav, { global: { plugins: [router] } })
    try {
      const button = view.get('[aria-label="消息，2 条未读"]')
      // 双击打开独立窗口且不切走主窗口
      button.element.dispatchEvent(new MouseEvent('click', { detail: 1 }))
      button.element.dispatchEvent(new MouseEvent('click', { detail: 2 }))
      await button.trigger('dblclick')
      await vi.advanceTimersByTimeAsync(300)
      await flushPromises()
      expect(openCommunication).toHaveBeenCalledTimes(1)
      expect(openCommunication).toHaveBeenLastCalledWith('room', 7)
      expect(router.currentRoute.value.fullPath).toBe('/todo?view=today')

      // 再次双击（打开失败场景）仍保留原页面
      button.element.dispatchEvent(new MouseEvent('click', { detail: 1 }))
      button.element.dispatchEvent(new MouseEvent('click', { detail: 2 }))
      await button.trigger('dblclick')
      await vi.advanceTimersByTimeAsync(300)
      await flushPromises()
      expect(openCommunication).toHaveBeenCalledTimes(2)
      expect(router.currentRoute.value.fullPath).toBe('/todo?view=today')

      // 单击则在主窗口导航至 /communication，不再弹独立窗
      button.element.dispatchEvent(new MouseEvent('click', { detail: 1 }))
      await vi.advanceTimersByTimeAsync(300)
      await flushPromises()
      expect(openCommunication).toHaveBeenCalledTimes(2)
      expect(router.currentRoute.value.path).toBe('/communication')
      expect(view.emitted('navigate')).toHaveLength(1)
    } finally {
      vi.useRealTimers()
      view.unmount()
      vi.unstubAllGlobals()
    }
  })
  it.each(['网页', 'Mac'])('%s 侧栏展开或折叠都隐藏音乐，不调用旧播放器', async (platform) => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div />' } }] })
    await router.push('/')
    const music = vi.fn()
    if (platform === 'Mac') vi.stubGlobal('waoMusic', music)
    const nav = useNavStore()
    const view = mount(SideNav, { global: { plugins: [router] } })
    try {
      for (const compact of [false, true]) {
        if (nav.collapsed !== compact) nav.toggleCollapse()
        await flushPromises()
        expect(view.find('[aria-label="网易云音乐"], [aria-label="音乐播放控制"], a[href*="music.163.com"]').exists()).toBe(false)
        expect(view.find('.user-row').exists()).toBe(true)
      }
      expect(music).not.toHaveBeenCalled()
    } finally {
      view.unmount()
      vi.unstubAllGlobals()
    }
  })
  it('桌面版的升级按钮始终留在菜单下方，切换侧栏时保持可用', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div />' } }] })
    await router.push('/')
    const host = { update: { phase: 'ready', version: '2.0.1', notes: '', message: '' }, restartUpdate: vi.fn() }
    vi.stubGlobal('waoDesktop', host)
    try {
      const view = mount(SideNav, { global: { plugins: [router], stubs: { Popover: { template: '<slot />' } } } })
      for (const compact of [true, false]) {
        const button = view.get('.update-trigger')
        expect(button.element.previousElementSibling).toBe(view.get('.menu').element)
        expect(button.classes().includes('compact')).toBe(compact)
        await view.get('[role=separator]').trigger('keydown', { key: 'End' })
      }
      expect(host.restartUpdate).not.toHaveBeenCalled()
      view.unmount()
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('主菜单不再显示知识库或任务清单收藏', async () => {
    const data = seedDataStore()
    const favorites = useFavoritesStore()
    const knowledge = useKnowledgeFavoritesStore()
    vi.spyOn(favorites, 'load').mockResolvedValue()
    vi.spyOn(knowledge, 'load').mockResolvedValue()
    const project = data.projects[0]!
    const kb = data.kbs.find(item => !item.notes)!
    favorites.items = [{ type: 'project', targetId: project.id, label: project.name, parentId: null }]
    knowledge.ids = [kb.id, 'missing-kb']
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }] })
    await router.push('/')
    const w = mount(SideNav, { global: { plugins: [router] } })
    expect(w.findAll('.favorite-link')).toHaveLength(0)
    favorites.items = []; knowledge.ids = []; await flushPromises()
    expect(w.findAll('.favorite-link')).toHaveLength(0)
    expect(w.findAll('.item').map(item => item.attributes('aria-label'))).toEqual(labels)
    expect(w.findAll('.compact-label').map(label => label.text())).toEqual(labels)
    await w.get('[role=separator]').trigger('keydown', { key: 'End' })
    expect(w.findAll('.item').map(item => item.text())).toEqual(labels)
    w.unmount()
  })
  it('旧个人偏好和账号切换不影响菜单顺序，也不提供右键或拖拽编辑', async () => {
    localStorage.setItem('wao-nav-v1', JSON.stringify({ collapsed: false, personalOrder: ['vault'], foldedGroups: { ROOT: true } }))
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }] })
    await router.push('/')
    const w = mount(SideNav, { global: { plugins: [router] } })
    expect(w.findAll('.item').map(x => x.text())).toEqual(labels)
    await w.get('[title="待办"]').trigger('contextmenu')
    expect(w.find('.menu-actions').exists()).toBe(false)
    expect(w.find('[draggable="true"]').exists()).toBe(false)
    const nav = useNavStore()
    for (const id of FIXED_NAV_IDS) {
      const item = nav.itemMeta(id)!
      await w.get(`[aria-label="${item.label}"]`).trigger('click'); await flushPromises()
      expect(router.currentRoute.value.path).toBe(mainNavigationPath(id, item.path))
    }
    useSessionStore().account = { member: { id: 'another-member' } } as AuthSession
    await flushPromises()
    expect(w.findAll('.item').map(x => x.text())).toEqual(labels)
    for (const id of FIXED_NAV_IDS) {
      const icon = w.get(`[data-icon="${id}"]`)
      expect(icon.classes()).toContain('nav-icon')
      expect(icon.attributes('aria-hidden')).toBe('true')
    }
    await w.get('.user').trigger('click'); await flushPromises()
    await w.findAll('.menu-row').find(row => row.text().includes('成员与系统设置'))!.trigger('click'); await flushPromises()
    expect(router.currentRoute.value.path).toBe('/settings')
    w.unmount()
  })
})
