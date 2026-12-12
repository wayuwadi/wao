import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import NavigationView from '@/views/NavigationView.vue'
import { fetchPreference, savePreference } from '@/api/favorites'
import { useWorkbenchRecents, workbenchRouteKey } from '@/stores/workbench'
import { useSessionStore } from '@/stores/session'
import { useQuickLinks } from '@/composables/quickLinks'
import { fetchExternalAppRegistry } from '@/api/system'
import type { ExternalAppRegistry } from '@/config/nav'
import { NAVIGATION_CATALOG } from '@/config/navigationCatalog'

vi.mock('@/api/system', () => ({ fetchExternalAppRegistry: vi.fn() }))
vi.mock('@/api/favorites', () => ({
  fetchPreference: vi.fn(async () => JSON.stringify({ version: 2, links: [] })),
  savePreference: vi.fn(),
}))
const apps: ExternalAppRegistry = {
  version: 1,
  apps: Array.from({ length: 76 }, (_, index) => ({
    id: `catalog-${index}`, label: `目录应用 ${index}`, icon: 'ri-apps-line', group: 'TOOLS',
    order: index, visible: true, appUrl: `https://example.com/app-${index}`, healthUrl: '', openMode: 'NEW_PAGE',
  })),
}
const login = (id: string) => useSessionStore().accept({ accountId: id, member: { id, name: id, initial: id, role: '', color: '' }, identities: [], createdAt: '' })
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear(); sessionStorage.clear(); setActivePinia(createPinia())
  vi.mocked(fetchPreference).mockImplementation(async key => key === 'workbench-common-v1' ? '' : JSON.stringify({ version: 2, links: [] }))
  vi.mocked(fetchExternalAppRegistry).mockResolvedValue(apps)
  const links = useQuickLinks(); links.loaded.value = false; links.loading.value = false; links.loadError.value = ''
  login('first')
})
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks() })
async function render() {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }] })
  await router.push('/navigation')
  const container = document.createElement('div'); container.className = 'content'; document.body.append(container)
  const wrapper = mount(NavigationView, { attachTo: container, global: { plugins: [router] } })
  await flushPromises()
  return { wrapper, container, router }
}

it('离开后恢复搜索、分类、页码和滚动，选择内容保持安全新开行为', async () => {
  const first = await render()
  await first.wrapper.findAll('.domains button').find(button => button.text() === '应用与链接')!.trigger('click')
  await first.wrapper.get('input[type="search"]').setValue('目录应用')
  await first.wrapper.get('[aria-label="下一页"]').trigger('click')
  first.container.dispatchEvent(new Event('wheel'))
  first.container.scrollTop = 420; first.container.dispatchEvent(new Event('scroll'))
  first.wrapper.unmount()
  const second = await render()
  expect(second.wrapper.get<HTMLInputElement>('input[type="search"]').element.value).toBe('目录应用')
  expect(second.wrapper.get('[aria-current="page"]').text()).toBe('2')
  expect(second.wrapper.get('.domains button[aria-pressed="true"]').text()).toBe('全部')
  expect(second.wrapper.get('.hint').text()).toContain('清空搜索后返回「应用与链接」')
  expect(second.container.scrollTop).toBe(420)
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  await second.wrapper.get('.function-open').trigger('click')
  expect(open).toHaveBeenCalledWith('https://example.com/app-36', '_blank', 'noopener,noreferrer')
})

it('切换账号恢复各自查询，不把另一个账号的页码或关键词带过去', async () => {
  const { wrapper } = await render()
  await wrapper.get('input[type="search"]').setValue('目录应用')
  await wrapper.get('[aria-label="下一页"]').trigger('click')
  login('second'); await flushPromises()
  expect(wrapper.get<HTMLInputElement>('input[type="search"]').element.value).toBe('')
  expect(wrapper.get('.domains button[aria-pressed="true"]').text()).toBe('全部')
  await wrapper.get('input[type="search"]').setValue('小记')
  login('first'); await flushPromises()
  expect(wrapper.get<HTMLInputElement>('input[type="search"]').element.value).toBe('目录应用')
  expect(wrapper.get('[aria-current="page"]').text()).toBe('2')
})

it('目录尚未读取时保留保存页码，异步完成后再恢复结果', async () => {
  sessionStorage.setItem('wao-browse-v1:first:first:navigation', JSON.stringify({ query: '目录应用', selected: 'links', catalogPage: 3, scroll: 240 }))
  let resolve!: (value: ExternalAppRegistry) => void
  vi.mocked(fetchExternalAppRegistry).mockImplementationOnce(() => new Promise(done => { resolve = done }))
  const { wrapper, container } = await render()
  expect(wrapper.find('.empty').exists()).toBe(false)
  expect(JSON.parse(sessionStorage.getItem('wao-browse-v1:first:first:navigation')!).catalogPage).toBe(3)
  resolve(apps); await flushPromises()
  expect(wrapper.get('[aria-current="page"]').text()).toBe('3')
  expect(wrapper.findAll('.function-open')).toHaveLength(4)
  expect(container.scrollTop).toBe(240)
})

it('搜索覆盖全部分类；空态清除回到全部并把焦点交回搜索', async () => {
  const { wrapper, container } = await render()
  await wrapper.findAll('.domains button').find(button => button.text() === '应用与链接')!.trigger('click')
  await wrapper.get('input[type="search"]').setValue('小记')
  expect(wrapper.get('.function-open').text()).toContain('小记')
  expect(wrapper.get('.domains button[aria-pressed="true"]').text()).toBe('全部')
  await wrapper.get('input[type="search"]').setValue('完全不匹配的关键词')
  await wrapper.get('.empty button').trigger('click'); await flushPromises()
  expect(wrapper.get<HTMLInputElement>('input[type="search"]').element.value).toBe('')
  expect(document.activeElement).toBe(wrapper.get('input[type="search"]').element)
  expect(wrapper.get('.domains button[aria-pressed="true"]').text()).toBe('全部')
  expect(container.scrollTop).toBe(0)
})

it('目录读取失败后收口失效页码，仍能浏览已知功能并重试', async () => {
  const builtInCount = NAVIGATION_CATALOG.reduce((total, section) => total + section.items.length, 0)
  const savedPage = Math.ceil((builtInCount + apps.apps.length) / 36)
  sessionStorage.setItem('wao-browse-v1:first:first:navigation', JSON.stringify({ query: '', selected: 'all', catalogPage: savedPage, scroll: 0 }))
  vi.mocked(fetchExternalAppRegistry).mockRejectedValueOnce(new Error('目录连接失败'))
  const { wrapper } = await render()
  expect(wrapper.get('[role="alert"]').text()).toContain('目录连接失败')
  expect(wrapper.findAll('.function-open').length).toBeGreaterThan(0)
  expect(JSON.parse(sessionStorage.getItem('wao-browse-v1:first:first:navigation')!).catalogPage).toBe(Math.ceil(builtInCount / 36))
  await wrapper.get('[role="alert"] button').trigger('click'); await flushPromises()
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  expect(wrapper.findAll('.function-open').length).toBeGreaterThan(0)
})

it('损坏浏览状态逐项回退，不影响功能目录加载', async () => {
  sessionStorage.setItem('wao-browse-v1:first:first:navigation', JSON.stringify({ query: {}, selected: 'unknown', catalogPage: -7, scroll: -10 }))
  const { wrapper } = await render()
  expect(wrapper.get<HTMLInputElement>('input[type="search"]').element.value).toBe('')
  expect(wrapper.findAll('.function-open').length).toBeGreaterThan(0)
  expect(wrapper.get('.domains button[aria-pressed="true"]').text()).toBe('全部')
})

it('最近使用按成员隔离，去重，只保留功能标识并跳过失效入口', async () => {
  const { wrapper, router } = await render()
  const recent = useWorkbenchRecents()
  router.addRoute({ path: '/notes/:noteId', meta: { module: 'notes' }, component: { template: '<div />' } })
  const key = workbenchRouteKey(router.resolve('/notes/private-document?q=private-query'))
  recent.remember(key)
  recent.remember('retired')
  recent.remember('calendar')
  recent.remember(key)
  expect(recent.ids).toEqual(['notes', 'calendar', 'retired'])
  await wrapper.findAll('.domains button').find(button => button.text() === '最近使用')!.trigger('click')
  expect(wrapper.findAll('.function-open').map(item => item.text())).toEqual(['小记', '日历'])
  login('second'); await flushPromises()
  expect(recent.ids).toEqual([])
  login('first'); await flushPromises()
  expect(recent.ids).toEqual(['notes', 'calendar', 'retired'])
})

async function editCommon() {
  const { wrapper } = await render()
  await wrapper.get('.common .add').trigger('click')
  await vi.waitFor(() => expect(document.querySelector('.manager .pick')).toBeTruthy())
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  const click = async (selector: string) => {
    dialog.querySelector<HTMLButtonElement>(selector)!.click()
    await flushPromises()
  }
  Array.from(dialog.querySelectorAll<HTMLButtonElement>('.pick')).find(item => item.textContent === '查词')!.click()
  await flushPromises()
  await click('[aria-label="上移查词"]')
  await click('[aria-label="移除消息"]')
  return { wrapper, dialog, save: () => click('.actions button:last-child') }
}

it('管理常用支持排序和移除，保存失败保留顺序并能重试', async () => {
  const { wrapper, dialog, save } = await editCommon()
  vi.mocked(savePreference).mockRejectedValueOnce(new Error('offline'))
  await save()
  expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('本机选择已保留')
  await save()
  const ids = ['home', 'notes', 'todo', 'calendar', 'knowledge', 'files', 'lookup', 'drawings']
  expect(savePreference).toHaveBeenLastCalledWith('workbench-common-v1', JSON.stringify(ids))
  expect(document.body.contains(dialog)).toBe(false)
  expect(wrapper.get('.common').text()).toContain('查词')
  expect(wrapper.get('.common').text()).not.toContain('消息')
})

it('其他设备更新常用后保留当前草稿，确认前不覆盖，切换账号关闭管理窗口', async () => {
  const { dialog, save } = await editCommon()
  vi.mocked(fetchPreference).mockResolvedValueOnce('["notes"]')
  await save()
  expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('已在别处更新')
  expect(savePreference).not.toHaveBeenCalled()
  expect(dialog.querySelector('[aria-label="移除查词"]')).toBeTruthy()
  login('second'); await flushPromises()
  expect(document.body.contains(dialog)).toBe(false)
})

it('切换账号清空链接，忽略上一账号迟到的响应', async () => {
  const { wrapper } = await render()
  const links = useQuickLinks()
  const config = (label: string) => JSON.stringify({ version: 2, links: [{
    id: 'portal', label, subtitle: '', icon: 'ri-links-line', url: '/docs/', openMode: 'TAB', keywords: [],
  }] })
  vi.mocked(fetchPreference).mockResolvedValueOnce(config('旧账号链接'))
  await links.load(true)
  await wrapper.get('.search input').setValue('旧账号链接')
  expect(wrapper.get('.function-open').text()).toContain('旧账号链接')
  let resolve!: (value: string) => void
  vi.mocked(fetchPreference).mockImplementationOnce(() => new Promise(done => { resolve = done }))
  const previous = links.load(true)
  vi.mocked(fetchPreference).mockImplementation(async key => key === 'quick-links' ? config('新账号链接') : '')
  login('second')
  expect(links.links.value).toEqual([])
  await flushPromises()
  resolve(config('旧账号链接'))
  await previous
  await wrapper.get('.search input').setValue('账号链接')
  expect(wrapper.findAll('.function-open')).toHaveLength(1)
  expect(wrapper.get('.function-open').text()).toContain('新账号链接')
})
