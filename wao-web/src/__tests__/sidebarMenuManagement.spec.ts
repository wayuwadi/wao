import { useConversations } from '@/stores/conversations'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { useFavoritesStore } from '@/stores/favorites'
import { useKnowledgeFavoritesStore } from '@/stores/knowledgeFavorites'
import { seedDataStore } from './helpers/seedDataStore'
import SideNav from '@/components/nav/SideNav.vue'
import { FIXED_NAV_IDS, MODULES } from '@/config/nav'
import { useSessionStore } from '@/stores/session'
import type { AuthSession } from '@/api/auth'
vi.mock('@/components/WaoLogo.vue', () => ({ default: { template: '<span />' } }))
vi.mock('@/api/system', () => ({ fetchExternalAppRegistry: vi.fn().mockResolvedValue({ apps: [] }) }))
const labels = ['工作台', '消息', '小记', '待办', '知识库', '资源库', '草图', '密码本', '日历']
describe('统一主菜单', () => {
  beforeEach(() => {
    localStorage.clear(); setActivePinia(createPinia())
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  })
  it('消息未读数附着在图标内，清零后移除角标', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div />' } }] })
    await router.push('/')
    const store = useConversations()
    store.state.rooms = [{ id: 'room', unread: 101, muted: false } as typeof store.state.rooms[number]]
    const view = mount(SideNav, { global: { plugins: [router], stubs: { Popover: { template: '<slot />' } } } })
    const badge = view.get('[aria-label="消息，101 条未读"] .side-nav-icon .side-chat-unread')
    expect(badge.text()).toBe('99+')
    store.state.rooms = []
    await view.vm.$nextTick()
    expect(view.find('.side-chat-unread').exists()).toBe(false)
    view.unmount()
  })
  it('桌面版的升级按钮紧邻头像上方，切换侧栏时保持位置', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div />' } }] })
    await router.push('/')
    const host = { update: { phase: 'ready', version: '2.0.1', notes: '', message: '' }, restartUpdate: vi.fn() }
    vi.stubGlobal('waoDesktop', host)
    try {
      const view = mount(SideNav, { global: { plugins: [router], stubs: { Popover: { template: '<slot />' } } } })
      for (const compact of [true, false]) {
        const button = view.get('.update-trigger')
        expect(button.element.nextElementSibling).toBe(view.get('.user-row').element)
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
    expect(w.findAll('.item').map(item => item.text())).toEqual(labels)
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
    for (const id of FIXED_NAV_IDS) {
      await w.get(`[aria-label="${MODULES[id].label}"]`).trigger('click'); await flushPromises()
      expect(router.currentRoute.value.path).toBe(MODULES[id].path)
    }
    useSessionStore().account = { member: { id: 'another-member' } } as AuthSession
    await flushPromises()
    expect(w.findAll('.item').map(x => x.text())).toEqual(labels)
    await w.get('.user').trigger('click'); await flushPromises()
    expect(router.currentRoute.value.path).toBe('/settings')
    w.unmount()
  })
})
