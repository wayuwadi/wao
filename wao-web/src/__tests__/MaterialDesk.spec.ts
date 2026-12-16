import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { fetchChatMaterials, chatLocation } from '@/api/materials'
import { fetchPreference } from '@/api/favorites'
import { saveTaskOrganizationPreference } from '@/api/taskOrganization'
import { safeLink, decodeLibrary, materialMarkdown, materialRows } from '@/utils/materials'
import FilesView from '@/views/FilesView.vue'
import { fetchTextAsset } from '@/api/board'

vi.mock('@/api/materials', async (load) => ({
  ...(await load<typeof import('@/api/materials')>()),
  fetchChatMaterials: vi.fn(),
}))
vi.mock('@/api/board', async (load) => ({
  ...(await load<typeof import('@/api/board')>()),
  fetchTextAsset: vi.fn(),
}))
vi.mock('@/api/system', () => ({
  fetchFileSettings: vi.fn(async () => ({ fileMaxMb: 100, imageMaxMb: 10 })),
}))
vi.mock('@/api/favorites', () => ({ fetchPreference: vi.fn() }))
vi.mock('@/api/taskOrganization', () => ({ saveTaskOrganizationPreference: vi.fn() }))
const chat = {
  room: 'group',
  seq: 7,
  idx: 2,
  name: '活动方案.pdf',
  author: '小林',
  title: '企划组',
  contentType: 'application/pdf',
  createdAt: '2026-11-01T01:00:00',
}
const attachment = {
  id: 'a',
  name: '资料清单.txt',
  by: 'me',
  time: '今天',
  icon: '',
  link: '/api/files/a/download',
  size: '9 B',
}
const login = (id: string) =>
  useSessionStore().accept({
    accountId: id,
    member: { id, name: id, initial: id, color: '', role: '' },
    identities: [],
    createdAt: '',
  })
async function setup() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/files', component: FilesView }],
  })
  await router.push('/files')
  const data = useDataStore()
  data.apiLive = true
  data.files = [attachment]
  data.hostedPages = [
    {
      id: 'a',
      fileName: 'a.html',
      title: '网页',
      url: '/api/pages/a',
      updatedAt: '今天',
      slug: 'a',
      hasIcon: false,
    },
  ]
  data.fileLoadState = data.loadStates.images = data.hostedPageLoadState = 'loaded'
  for (const fn of ['refreshImages', 'refreshFiles', 'refreshHostedPages'] as const)
    vi.spyOn(data, fn).mockResolvedValue(true)
  const wrapper = mount(FilesView, {
    props: { startSection: 'all' },
    global: { plugins: [router], stubs: { teleport: true } },
  })
  await flushPromises()
  return { wrapper, data, router }
}
beforeEach(() => {
  vi.resetAllMocks()
  sessionStorage.clear()
  localStorage.clear()
  setActivePinia(createPinia())
  login('me')
  vi.mocked(fetchPreference).mockResolvedValue('')
  vi.mocked(fetchChatMaterials).mockResolvedValue([chat])
  vi.mocked(fetchTextAsset).mockResolvedValue(new Blob(['文件内容']))
})
describe('资料工作区', () => {
  it('跨来源检索并按实体类型区分相同编号，只保存引用', async () => {
    const { wrapper: w } = await setup()
    expect(w.findAll('article')).toHaveLength(3)
    const search = w.get('.search input')
    await search.setValue('小林 企划')
    expect(w.findAll('article')).toHaveLength(1)
    await w.get('article .star').trigger('click')
    await flushPromises()
    expect(saveTaskOrganizationPreference).toHaveBeenCalledWith(
      'material-library-v1',
      JSON.stringify({ stars: ['chat:group:7:2'], folders: [], links: [] }),
      '',
    )
    await search.setValue('')
    await w.get('.heading input').setValue(true)
    await w
      .findAll('.batch button')
      .find((b) => b.text() === '加入资料夹')!
      .trigger('click')
    await w.get('.fields button').trigger('click')
    await w.get('.fields input').setValue('工作坊')
    await w.get('form').trigger('submit')
    await flushPromises()
    const last = vi.mocked(saveTaskOrganizationPreference).mock.calls.slice(-1)[0]!
    expect(decodeLibrary(last[1]).folders[0]?.keys.sort()).toEqual([
      'chat:group:7:2',
      'file:a',
      'page:a',
    ])
    expect(w.get('h2').text()).toBe('工作坊')
    w.unmount()
  })
  it('站内定位可直接阅读并引用，账号切换清空详情与原附件', async () => {
    const { wrapper: w, router } = await setup()
    await router.push('/files?material=file%3Aa')
    await flushPromises()
    expect(w.get('aside').text()).toContain('文件内容')
    vi.mocked(fetchChatMaterials).mockResolvedValue([])
    login('another')
    await flushPromises()
    expect(w.find('aside').exists()).toBe(false)
    expect(w.text()).not.toContain('活动方案')
    w.unmount()
  })
  it('同步冲突时保留草稿，用户选择使用远端版本后恢复', async () => {
    const { wrapper: w } = await setup()
    vi.mocked(saveTaskOrganizationPreference).mockRejectedValueOnce({ status: 409 })
    vi.mocked(fetchPreference).mockResolvedValue(
      JSON.stringify({ stars: ['file:a'], folders: [], links: [] }),
    )
    await w.findAll('article .star')[0]!.trigger('click')
    await flushPromises()
    expect(w.text()).toContain('其他窗口')
    await w
      .findAll('button')
      .find((b) => b.text() === '使用账号版本')!
      .trigger('click')
    expect(w.get('article:has(.gold)').text()).toContain('资料清单')
    w.unmount()
  })
  it('拒绝脚本地址和未授权附件路径，聊天引用指向消息，不含下载地址', () => {
    expect(safeLink('javascript:alert(1)')).toBe('')
    expect(safeLink('https://someone@example.com')).toBe('')
    expect(chatLocation('/api/conversations/group/files/7/2')).toBe('/api/materials/chat/group/7/2')
    expect(chatLocation('/api/conversations/group/files/7/2?foo')).toBe('')
    const md = materialMarkdown(
      materialRows([attachment], [], [], [chat], [], new Map(), new Map()),
    )
    expect(md).toContain('/communication?room=group&message=7')
    expect(md).toContain('/files?material=file%3Aa')
    expect(md).not.toContain('download')
  })
})
