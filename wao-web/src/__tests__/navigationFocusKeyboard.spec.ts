import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import NavigationView from '@/views/NavigationView.vue'
import FocusView from '@/views/FocusView.vue'
import { DEFAULT_BUILTIN_MENUS } from '@/config/nav'
import { fetchNavigationLayout } from '@/api/navigationLayout'
import { fetchBuiltinMenuRegistry, fetchExternalAppRegistry } from '@/api/system'
import { fetchPreference } from '@/api/favorites'
import { fetchFocus } from '@/api/focus'
import { useFocusStore } from '@/stores/focus'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { seedDataStore } from './helpers/seedDataStore'

vi.mock('@/api/navigationLayout', () => ({
  fetchNavigationLayout: vi.fn(),
  saveNavigationLayout: vi.fn(),
}))

vi.mock('@/api/system', () => ({
  fetchBuiltinMenuRegistry: vi.fn(),
  fetchExternalAppRegistry: vi.fn(),
  saveBuiltinMenuRegistry: vi.fn(),
  saveExternalAppRegistry: vi.fn(),
}))

vi.mock('@/api/favorites', () => ({
  fetchPreference: vi.fn(),
  savePreference: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/api/focus', async original => ({
  ...(await original<object>()),
  fetchFocus: vi.fn(),
  startFocus: vi.fn(),
  changeFocus: vi.fn(),
}))

enableAutoUnmount(afterEach)

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  document.body.innerHTML = ''
  setActivePinia(createPinia())
  useSessionStore().accept({
    accountId: 'acct-e13',
    member: { id: 'me', name: '成员', initial: '成', role: '', color: '' },
    identities: [],
    createdAt: '',
  })
  vi.mocked(fetchNavigationLayout).mockResolvedValue({ revision: 'none', layout: null })
  vi.mocked(fetchBuiltinMenuRegistry).mockResolvedValue({
    version: 24,
    menus: DEFAULT_BUILTIN_MENUS,
  })
  vi.mocked(fetchExternalAppRegistry).mockResolvedValue({ version: 1, apps: [] })
  vi.mocked(fetchPreference).mockResolvedValue('')
  vi.mocked(fetchFocus).mockResolvedValue({
    serverNow: Date.now(),
    active: null,
    history: [],
    stats: { todayCount: 0, todayMs: 0, totalCount: 0, totalMs: 0 },
  })
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

async function mountNavigation() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/navigation', component: NavigationView },
      { path: '/:pathMatch(.*)*', component: { template: '<div />' } },
    ],
  })
  await router.push('/navigation')
  await router.isReady()
  const host = document.createElement('div')
  document.body.append(host)
  const wrapper = mount(NavigationView, { attachTo: host, global: { plugins: [router] } })
  await flushPromises()
  return { router, wrapper }
}

async function mountFocus() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/focus', component: FocusView },
      { path: '/:pathMatch(.*)*', component: { template: '<div />' } },
    ],
  })
  await router.push('/focus')
  await router.isReady()
  seedDataStore()
  const host = document.createElement('div')
  document.body.append(host)
  const wrapper = mount(FocusView, { attachTo: host, global: { plugins: [router] } })
  await flushPromises()
  return { router, wrapper }
}

describe('NavigationView 键盘快启与卸载清理', () => {
  it('非输入态按 / 聚焦搜索框，Esc 一键清空，Enter 直达首个匹配模块', async () => {
    const { router, wrapper } = await mountNavigation()
    const input = wrapper.get<HTMLInputElement>('.search input')

    const slash = new KeyboardEvent('keydown', { key: '/', cancelable: true })
    window.dispatchEvent(slash)
    expect(slash.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(input.element)

    await input.setValue('小记')
    expect(input.element.value).toBe('小记')

    await input.trigger('keydown', { key: 'Escape' })
    expect(input.element.value).toBe('')

    await input.setValue('小记')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/notes')
  })

  it('有弹窗遮挡或处于输入态时不劫持 /，卸载后清理 keydown 监听', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const { wrapper } = await mountNavigation()
    const ui = useUiStore()
    const input = wrapper.get<HTMLInputElement>('.search input')

    ui.modal = 'task'
    const blocked = new KeyboardEvent('keydown', { key: '/', cancelable: true })
    window.dispatchEvent(blocked)
    expect(blocked.defaultPrevented).toBe(false)
    expect(document.activeElement).not.toBe(input.element)
    ui.modal = null

    const addedHandler = addSpy.mock.calls.find(([type]) => type === 'keydown')?.[1]
    expect(addedHandler).toBeTypeOf('function')
    wrapper.unmount()
    expect(removeSpy).toHaveBeenCalledWith('keydown', addedHandler)
  })
})

describe('FocusView 快捷控时与收口', () => {
  it('非输入态按 Space 一键开始/暂停/继续专注并阻止默认滚动', async () => {
    const { wrapper } = await mountFocus()
    const focus = useFocusStore()
    const startSpy = vi.spyOn(focus, 'start').mockResolvedValue()
    const actSpy = vi.spyOn(focus, 'act').mockResolvedValue()

    const spaceStart = new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true })
    window.dispatchEvent(spaceStart)
    expect(spaceStart.defaultPrevented).toBe(true)
    expect(startSpy).toHaveBeenCalledTimes(1)

    focus.active = {
      id: 'f1',
      mode: 'pomodoro',
      status: 'running',
      revision: 1,
      taskId: '',
      subId: '',
      taskTitle: '',
      note: '',
      noteId: null,
      startedAt: Date.now(),
      runningSince: Date.now(),
      elapsedMs: 0,
      plannedMs: 1500000,
      endedAt: 0,
    }
    await flushPromises()

    const spacePause = new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true })
    window.dispatchEvent(spacePause)
    expect(spacePause.defaultPrevented).toBe(true)
    expect(actSpy).toHaveBeenCalledWith('pause')

    focus.active = { ...focus.active, status: 'paused' }
    await flushPromises()

    const spaceResume = new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true })
    window.dispatchEvent(spaceResume)
    expect(actSpy).toHaveBeenCalledWith('resume')
    wrapper.unmount()
  })

  it('输入态或弹窗遮挡时不触发 Space，Esc 立即关闭任务选择浮层', async () => {
    const { wrapper } = await mountFocus()
    const focus = useFocusStore()
    const startSpy = vi.spyOn(focus, 'start').mockResolvedValue()

    const textarea = wrapper.get<HTMLTextAreaElement>('textarea')
    textarea.element.focus()
    const inTextarea = new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true })
    window.dispatchEvent(inTextarea)
    expect(inTextarea.defaultPrevented).toBe(false)
    expect(startSpy).not.toHaveBeenCalled()
    textarea.element.blur()

    await wrapper.get('.task-trigger').trigger('click')
    expect(wrapper.find('.task-popover').exists()).toBe(true)

    const whilePickerOpen = new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true })
    window.dispatchEvent(whilePickerOpen)
    expect(startSpy).not.toHaveBeenCalled()

    const esc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    window.dispatchEvent(esc)
    await flushPromises()
    expect(esc.defaultPrevented).toBe(true)
    expect(wrapper.find('.task-popover').exists()).toBe(false)
  })

  it('历史记录搜索框支持 / 聚焦与 Esc 一键清空，卸载后清理监听', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const { wrapper } = await mountFocus()
    const focus = useFocusStore()
    const base = {
      mode: 'pomodoro' as const,
      status: 'finished' as const,
      revision: 1,
      taskId: '',
      subId: '',
      note: '',
      noteId: null,
      startedAt: Date.now() - 1500000,
      runningSince: 0,
      elapsedMs: 1500000,
      plannedMs: 1500000,
      endedAt: Date.now(),
    }
    focus.history = Array.from({ length: 7 }, (_, i) => ({
      ...base,
      id: `h-${i}`,
      taskTitle: `专注任务 ${i}`,
    }))
    await flushPromises()

    const historyInput = wrapper.get<HTMLInputElement>('.history-search')
    const slash = new KeyboardEvent('keydown', { key: '/', cancelable: true })
    window.dispatchEvent(slash)
    expect(slash.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(historyInput.element)

    await historyInput.setValue('任务 3')
    expect(historyInput.element.value).toBe('任务 3')
    await historyInput.trigger('keydown', { key: 'Escape' })
    expect(historyInput.element.value).toBe('')

    const addedHandler = addSpy.mock.calls.find(([type]) => type === 'keydown')?.[1]
    expect(addedHandler).toBeTypeOf('function')
    wrapper.unmount()
    expect(removeSpy).toHaveBeenCalledWith('keydown', addedHandler)
  })
})
