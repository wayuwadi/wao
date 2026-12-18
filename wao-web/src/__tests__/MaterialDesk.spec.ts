import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import {
  fetchChatMaterials,
  chatLocation,
  recentMaterials,
  readMaterial,
  fetchPrivateFiles,
  createShare,
  uploadPrivate,
} from '@/api/materials'
import { fetchPreference } from '@/api/favorites'
import { saveTaskOrganizationPreference } from '@/api/taskOrganization'
import { matchText, searchDocument } from '@/utils/materialSearch'
import { safeLink, decodeLibrary, materialMarkdown, materialRows } from '@/utils/materials'
import FilesView from '@/views/FilesView.vue'
import { fetchTextAsset } from '@/api/board'

vi.mock('@/api/materials', async (load) => ({
  ...(await load<typeof import('@/api/materials')>()),
  fetchChatMaterials: vi.fn(),
  recentMaterials: vi.fn(async () => []),
  fetchPrivateFiles: vi.fn(async () => []),
  createShare: vi.fn(),
  uploadPrivate: vi.fn(),
  readMaterial: vi.fn(),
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
const personal = {
  id: 'a'.repeat(32),
  name: '手册.zip',
  revision: 2,
  byteSize: 20,
  updatedAt: '2026-12-01T10:12:00',
  trashed: false,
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
  it('混合选择只发个人原件，不向接收者传递来源、资料夹或回收站项', async () => {
    vi.mocked(fetchPrivateFiles).mockResolvedValue([
      personal,
      { ...personal, id: 'b'.repeat(32), name: '已删除.zip', trashed: true },
    ])
    vi.mocked(createShare).mockResolvedValue('a'.repeat(64))
    const { wrapper: w } = await setup()
    expect(w.findAll('article')).toHaveLength(4)
    expect(w.text()).not.toContain('已删除.zip')
    await w.get('.heading input').setValue(true)
    await w
      .findAll('.batch button')
      .find((b) => b.text() === '分享')!
      .trigger('click')
    expect(w.get('.bundle').text()).toContain('已排除 3 项')
    await w.get('.bundle').trigger('submit')
    await flushPromises()
    expect(createShare).toHaveBeenCalledWith('手册.zip', 7, false, [personal])
    expect(
      w.get('[aria-label="分享链接"]').attributes('value') ||
        (w.get('[aria-label="分享链接"]').element as HTMLInputElement).value,
    ).toContain('/s/m/')
    w.unmount()
  })
  it('添加 HTML 默认只存个人资料，私有上传失败不自动降级到公开文件库', async () => {
    vi.mocked(uploadPrivate).mockRejectedValue(new Error('个人上传失败'))
    const { wrapper: w, data } = await setup()
    const legacy = vi.spyOn(data, 'uploadFile'),
      pages = vi.spyOn(data, 'saveHostedPage')
    const input = w.get('.desk input[type=file]')
    const file = new File(['<html></html>'], 'demo.html', { type: 'text/html' })
    Object.defineProperty(input.element, 'files', { value: [file] })
    await input.trigger('change')
    await flushPromises()
    expect(uploadPrivate).toHaveBeenCalledOnce()
    expect(legacy).not.toHaveBeenCalled()
    expect(pages).not.toHaveBeenCalled()
    expect(w.text()).toContain('个人上传失败')
    w.unmount()
  })
  it('切换账号时丢弃迟到的资料请求，不泄漏历史或个人名称', async () => {
    let resolve!: (rows: (typeof personal)[]) => void
    vi.mocked(fetchPrivateFiles).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
    const { wrapper: w } = await setup()
    login('another')
    resolve([personal])
    await flushPromises()
    expect(w.text()).not.toContain(personal.name)
    w.unmount()
  })
  it('已下线网页隐藏公网操作，确认后才使用原修订号重新发布', async () => {
    const { wrapper: w, data } = await setup()
    const page = { ...data.hostedPages[0]!, revision: 1, published: false }
    data.hostedPages = [page]
    const publish = vi.spyOn(data, 'setPublication').mockResolvedValue()
    await flushPromises()
    await w
      .findAll('article .name')
      .find((b) => b.text() === '网页')!
      .trigger('click')
    expect(w.get('aside').text()).toContain('已下线')
    expect(w.get('aside').text()).not.toContain('复制公网地址')
    await w
      .findAll('aside button')
      .find((b) => b.text() === '重新发布')!
      .trigger('click')
    expect(publish).not.toHaveBeenCalled()
    await w
      .findAll('button')
      .find((b) => b.text() === '确认公开')!
      .trigger('click')
    expect(publish).toHaveBeenCalledWith(page)
    w.unmount()
  })
  it('最近使用只显示当前可见的原件，切换成员后丢弃先前记录', async () => {
    vi.mocked(recentMaterials).mockResolvedValue(['private:gone', 'page:a', 'file:a'])
    const { wrapper: w } = await setup()
    await w
      .findAll('nav button')
      .find((b) => b.text().includes('最近使用'))!
      .trigger('click')
    await flushPromises()
    expect(w.findAll('article .name').map((b) => b.text())).toEqual(['网页', '资料清单.txt'])
    await w.get('article .name').trigger('click')
    await flushPromises()
    expect(recentMaterials).toHaveBeenCalledWith(expect.any(AbortSignal), 'page:a')
    vi.mocked(recentMaterials).mockResolvedValue([])
    login('another')
    await flushPromises()
    expect(w.get('nav').text()).not.toContain('gone')
    expect(w.find('aside').exists()).toBe(false)
    w.unmount()
  })

  it('查正文只按明确选择读取，限制大小与结果数量，跳过外站', async () => {
    expect(matchText('ＡBC  计划\nabc 计划', 'abc 计划', 2)).toHaveLength(2)
    expect(matchText('abcdef', '  ')).toHaveLength(0)
    expect(matchText('a'.repeat(500), 'a')).toHaveLength(4)
    const rows = materialRows([attachment], [], [], [], [], new Map(), new Map())
    const row = rows[0]!
    const controller = new AbortController()
    await expect(
      searchDocument({ ...row, bytes: 34000000 }, '文件', controller.signal),
    ).rejects.toThrow('32 MB')
    expect(fetchTextAsset).not.toHaveBeenCalled()
    const { wrapper: w } = await setup()
    await w.get('[aria-label="选择 资料清单.txt"]').setValue(true)
    await w.get('[aria-label="选择 网页"]').setValue(true)
    await w
      .findAll('.batch button')
      .find((b) => b.text() === '查正文')!
      .trigger('click')
    expect(w.get('[role=dialog]').text()).toContain('已跳过 1 项')
    expect(fetchTextAsset).not.toHaveBeenCalled()
    await w.get('form input').setValue('文件')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(fetchTextAsset).toHaveBeenCalledOnce()
    expect(w.get('[role=dialog]').text()).toContain('文件内容')
    w.unmount()
  })

  it('从私有 HTML 准备网页副本，确认前不发布也不执行脚本', async () => {
    const source = '<script>window.test=1</script>'
    vi.mocked(fetchPrivateFiles).mockResolvedValue([
      { ...personal, name: 'site.html', byteSize: source.length },
    ])
    vi.mocked(readMaterial).mockResolvedValue(new Blob([source]))
    const { wrapper: w, data } = await setup()
    const save = vi.spyOn(data, 'saveHostedPage')
    await w
      .findAll('article .name')
      .find((b) => b.text() === 'site.html')!
      .trigger('click')
    await flushPromises()
    expect(w.get('aside pre').text()).toContain(source)
    expect(w.find('iframe').exists()).toBe(false)
    await w
      .findAll('aside button')
      .find((b) => b.text() === '发布网页副本…')!
      .trigger('click')
    await flushPromises()
    expect(w.get('.page-dialog').text()).toContain('来自个人资料 v2')
    expect(w.text()).toContain('确认公开发布')
    expect(save).not.toHaveBeenCalled()
    w.unmount()
  })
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
  it('支持拖拽调整导航宽度，默认收起 AI 配图并提供类型快捷筛选与 AI 配图独立入口', async () => {
    const { wrapper: w, data } = await setup()
    data.imgs = [
      {
        id: 'ai-1',
        name: '思考图.png',
        url: '/api/images/ai-1',
        size: '12 KB',
        time: '今天',
        from: '小记思考图 · f9f8fa04beb1615be9d1679c90076abc',
        c1: '',
        c2: '',
      },
      {
        id: 'img-1',
        name: '架构草图.png',
        url: '/api/images/img-1',
        size: '24 KB',
        time: '今天',
        from: '小记',
        c1: '',
        c2: '',
      },
    ]
    await flushPromises()

    const separator = w.get('[role="separator"][aria-label="调整资料导航宽度"]')
    await separator.trigger('keydown', { key: 'ArrowRight' })
    expect((w.get('.nav-pane').element as HTMLElement).style.width).toBe('232px')

    // 默认隐藏思考图等 AI 配图，保留普通图片与文档
    expect(w.findAll('article .name').map((b) => b.text())).toContain('架构草图.png')
    expect(w.findAll('article .name').map((b) => b.text())).not.toContain('思考图.png')

    // 侧栏去重：不再重复展示旧版文件管理/图床管理/网页管理入口，也去掉项目资料
    const navText = w.get('nav').text()
    expect(navText).not.toContain('文件管理')
    expect(navText).not.toContain('图床管理')
    expect(navText).not.toContain('网页管理')
    expect(navText).not.toContain('项目资料')

    // 点击快捷类型胶囊筛选图片：自动切换图片宫格，点击图片直接弹预览不打开右侧详情抽屉
    const imagePill = w.findAll('.type-pill').find((b) => b.text().includes('图片'))!
    await imagePill.trigger('click')
    expect(w.find('.grid.image-gallery').exists()).toBe(true)
    expect(w.findAll('article .name').map((b) => b.text())).toEqual(['架构草图.png'])
    await w.get('article .name').trigger('click')
    expect(w.find('aside').exists()).toBe(false)
    expect(w.find('[role="dialog"]').exists()).toBe(true)

    // 切回 AI 配图入口：默认宫格只显示 AI 配图
    const aiNavBtn = w.findAll('nav button').find((b) => b.text().includes('AI 配图'))!
    await aiNavBtn.trigger('click')
    expect(w.find('.grid.image-gallery').exists()).toBe(true)
    expect(w.findAll('article .name').map((b) => b.text())).toEqual(['思考图.png'])

    // 网页发布：默认卡片预览，点击已发布网页直接通过浏览器打开链接，不弹出右侧详情抽屉
    const openExternal = vi.fn(async () => {})
    const prevOpenExternal = window.waoOpenExternalLink
    window.waoOpenExternalLink = openExternal
    try {
      const pageNavBtn = w.findAll('nav button').find((b) => b.text().includes('网页发布'))!
      await pageNavBtn.trigger('click')
      expect(w.find('.grid.page-gallery').exists()).toBe(true)
      expect(w.get('.page-thumb-frame').attributes('src')).toContain('/api/pages/a')
      await w.get('article .page-card-trigger').trigger('click')
      expect(openExternal).toHaveBeenCalledWith(expect.stringContaining('/api/pages/a'))
      expect(w.find('aside').exists()).toBe(false)
    } finally {
      window.waoOpenExternalLink = prevOpenExternal
    }
    w.unmount()
  })
})
