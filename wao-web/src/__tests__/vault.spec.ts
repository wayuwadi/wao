import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useDataStore } from '@/stores/data'
import { apiCreateVaultItem, apiPatchVaultItem } from '@/api/board'
import VaultView from '@/views/VaultView.vue'
import type { VaultGroup, VaultItem } from '@/types'

/**
 * 密码库：读失败时不能拿演示数据顶上，默认分组按后端标记认而不是按名字认。
 *
 * 线上出现过一次「密码库一直显示演示数据」：后端默认分组被改名后 GET /api/vault 每次 409，
 * 前端静默退回 fixtures，看起来像「我的密码变成了别人的条目」（见 ADR-036）。
 */

const ok = vi.fn<() => Promise<never[]>>(async () => [])
const fetchVault = vi.fn<() => Promise<VaultGroup[]>>()
const revealApi = vi.fn<(id: string) => Promise<{ secret: string | null }>>()
const copySpy = vi.fn<(text: string, msg?: string) => void>()

vi.mock('@/api/board', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/board')>()
  return {
    ...actual,
    fetchAreas: () => ok(), fetchProjects: () => ok(), fetchTasks: () => ok(),
    fetchKbs: () => ok(), fetchKbGroups: () => ok(), fetchDocs: () => ok(),
    fetchJobs: () => ok(), fetchFiles: () => ok(), fetchImages: () => ok(),
    fetchSchedule: () => ok(), fetchSuggestions: () => ok(), fetchGoals: () => ok(),
    fetchVault: () => fetchVault(),
    apiCreateVaultItem: vi.fn(),
    apiPatchVaultItem: vi.fn(),
    apiRevealVaultItem: (id: string) => revealApi(id),
  }
})

vi.mock('@/utils/clipboard', () => ({
  copyToClipboard: async () => true,
  copyText: (text: string, msg?: string) => copySpy(text, msg),
}))

const group = (over: Partial<VaultGroup> = {}): VaultGroup => ({
  id: 'vg-default-wg',
  group: 'Amer',
  isDefault: true,
  items: [],
  ...over,
})

const item = (over: Partial<VaultItem> = {}): VaultItem => ({
  id: 'vi1',
  name: '家庭 Wi-Fi',
  icon: 'ri-wifi-line',
  user: 'wadi',
  site: 'router.local',
  note: '',
  updated: '2026-07-30',
  hasSecret: true,
  ...over,
})

describe('密码库读取失败', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    fetchVault.mockReset()
  })

  it('后端在线但密码库读不出来时，清空列表并报错，不留演示凭据', async () => {
    fetchVault.mockRejectedValue(new Error('409'))
    const data = useDataStore()

    await data.hydrate()
    await data.hydrate(['vault'])

    expect(data.apiLive).toBe(true)
    expect(data.vault).toEqual([])
    expect(data.vaultError).toBe(true)
  })

  it('读到真实数据时不报错，也不再混入演示数据', async () => {
    fetchVault.mockResolvedValue([group()])
    const data = useDataStore()

    await data.hydrate(['vault'])

    expect(data.vaultError).toBe(false)
    expect(data.vault.map((g) => g.id)).toEqual(['vg-default-wg'])
  })

  it('重试成功后横幅消失', async () => {
    fetchVault.mockRejectedValueOnce(new Error('409')).mockResolvedValueOnce([group()])
    const data = useDataStore()
    await data.hydrate(['vault'])

    await expect(data.reloadVault()).resolves.toBe(true)

    expect(data.vaultError).toBe(false)
    expect(data.vault).toHaveLength(1)
  })

  it('后端返回含 null 字段及缺失 items 时，hydrate 与 reloadVault 规范化为空字符串与空数组', async () => {
    const rawGroups = [
      {
        id: 'vg-raw',
        group: null,
        isDefault: true,
        items: [
          {
            id: 'vi-device',
            name: 'MySQL MCP · 设备授权',
            icon: null,
            user: null,
            site: null,
            note: null,
            updated: null,
            hasSecret: true,
          },
        ],
      },
      {
        id: 'vg-no-items',
        group: '空分组',
        isDefault: false,
      },
    ] as unknown as VaultGroup[]

    fetchVault.mockResolvedValueOnce(rawGroups).mockResolvedValueOnce(rawGroups)
    const data = useDataStore()

    await data.hydrate(['vault'])
    expect(data.vault).toEqual([
      {
        id: 'vg-raw',
        group: '',
        isDefault: true,
        items: [
          {
            id: 'vi-device',
            name: 'MySQL MCP · 设备授权',
            icon: '',
            user: '',
            site: '',
            note: '',
            updated: '',
            hasSecret: true,
          },
        ],
      },
      {
        id: 'vg-no-items',
        group: '空分组',
        isDefault: false,
        items: [],
      },
    ])

    await expect(data.reloadVault()).resolves.toBe(true)
    expect(data.vault[0]!.items[0]!.user).toBe('')
    expect(data.vault[0]!.items[0]!.site).toBe('')
    expect(data.vault[0]!.items[0]!.note).toBe('')
    expect(data.vault[1]!.items).toEqual([])
  })
})

describe('默认分组', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    fetchVault.mockReset()
  })

  function mountVault() {
    return mount(VaultView, { global: { stubs: { DemoBanner: true } } })
  }

  it('改过名的默认分组仍然不给删', async () => {
    const data = useDataStore()
    data.vault = [group()]
    const view = mountVault()

    await view.find('.group-manage').trigger('click')

    const del = view.findAll('.group-action.danger')
    expect(del).toHaveLength(1)
    expect(del[0]!.attributes('disabled')).toBeDefined()
  })

  it('名叫「未分组」的普通分组不再被当成默认分组', async () => {
    const data = useDataStore()
    data.vault = [group({ id: 'vg9', group: '未分组', isDefault: false })]
    const view = mountVault()

    await view.find('.group-manage').trigger('click')

    expect(view.findAll('.group-action.danger')[0]!.attributes('disabled')).toBeUndefined()
  })
})

describe('九宫格卡片内直接查看、复制与编辑', () => {
  const desktopMatchMedia = window.matchMedia

  beforeEach(() => {
    setActivePinia(createPinia())
    fetchVault.mockReset()
    revealApi.mockReset()
    copySpy.mockReset()
    vi.mocked(apiPatchVaultItem).mockReset()
  })

  afterEach(() => {
    window.matchMedia = desktopMatchMedia
  })

  it('不展示侧边编辑栏，直接以九宫格卡片展示每页最多 9 条并在卡片上查看和复制密码', async () => {
    revealApi.mockResolvedValue({ secret: 'hunter2' })
    const data = useDataStore()
    data.apiLive = true
    data.vault = [
      group({
        items: Array.from({ length: 10 }, (_, idx) =>
          item({ id: `vi${idx + 1}`, name: `条目 ${idx + 1}`, user: `user-${idx + 1}` }),
        ),
      }),
    ]
    const view = mount(VaultView, { global: { stubs: { DemoBanner: true } } })

    expect(view.find('.detail-col').exists()).toBe(false)
    expect(view.find('.detail-page').exists()).toBe(false)
    expect(view.find('.item-list-wrap.card-grid').exists()).toBe(true)
    const cards = view.findAll('.vault-card')
    expect(cards).toHaveLength(9)

    const second = cards[1]!
    expect((second.get('textarea[aria-label="条目名称"]').element as HTMLTextAreaElement).value).toBe('条目 2')
    expect((second.get('textarea[aria-label="用户名"]').element as HTMLTextAreaElement).value).toBe('user-2')

    await second.get('button[aria-label="查看密码"]').trigger('click')
    await flushPromises()
    expect(revealApi).toHaveBeenCalledWith('vi2')
    expect((second.get('textarea[aria-label="密码"]').element as HTMLTextAreaElement).value).toBe('hunter2')

    await second.get('button[aria-label="复制密码"]').trigger('click')
    await flushPromises()
    expect(copySpy).toHaveBeenCalledWith('hunter2', '已复制密码')

    view.unmount()
  })

  it('没点开过「查看」也能在卡片上直接复制：复制时按需解密一次', async () => {
    revealApi.mockResolvedValue({ secret: 's3cret' })
    const data = useDataStore()
    data.apiLive = true
    data.vault = [group({ items: [item()] })]
    const view = mount(VaultView, { global: { stubs: { DemoBanner: true } } })

    await view.get('.vault-card button[aria-label="复制密码"]').trigger('click')
    await flushPromises()

    expect(copySpy).toHaveBeenCalledWith('s3cret', '已复制密码')
    view.unmount()
  })

  it('窄屏同样直接在卡片内操作，无盖屏详情抽屉', async () => {
    window.matchMedia = ((query: string) => ({
      matches: true, media: query, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {},
      addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
    revealApi.mockResolvedValue({ secret: 'mob-pass' })
    const data = useDataStore()
    data.apiLive = true
    data.vault = [group({ items: [item(), item({ id: 'vi2', name: '路由器后台', user: 'admin' })] })]
    const view = mount(VaultView, { global: { stubs: { DemoBanner: true } } })

    expect(view.find('.detail-page').exists()).toBe(false)
    expect(view.findAll('.vault-card')).toHaveLength(2)
    await view.findAll('.vault-card')[1]!.get('button[aria-label="查看密码"]').trigger('click')
    await flushPromises()
    expect((view.findAll('.vault-card')[1]!.get('textarea[aria-label="密码"]').element as HTMLTextAreaElement).value).toBe('mob-pass')

    view.unmount()
  })

  it('长账号、长网址与多行备注通过自适应文本域完整展示，空备注默认单行紧凑且单行字段过滤换行', async () => {
    const longUser = 'CRMDev@amerpowerbi.partner.onmicrosoft.com'
    const longSite = 'https://portal.example.com/tenant/amer/powerbi/workspace?tab=credentials'
    const multiNote = '第一行说明\n第二行说明\n第三行说明'
    const data = useDataStore()
    data.apiLive = true
    data.vault = [
      group({
        items: [
          item({ id: 'vi-long', name: '加权限组的超长账号密码条目名称', user: longUser, site: longSite, note: multiNote }),
          item({ id: 'vi-empty-note', name: '无备注条目', user: 'root', site: '', note: '' }),
        ],
      }),
    ]
    const view = mount(VaultView, { global: { stubs: { DemoBanner: true } } })
    const [longCard, emptyCard] = view.findAll('.vault-card')

    // 账号、网址、备注均采用 rows="1" + 镜像层自适应高度，完整承载全部文本
    const userArea = longCard!.get('textarea[aria-label="用户名"]')
    expect(userArea.attributes('rows')).toBe('1')
    expect((userArea.element as HTMLTextAreaElement).value).toBe(longUser)
    expect(userArea.element.parentElement?.querySelector('.vc-grow-mirror')?.textContent).toBe(longUser)

    const siteArea = longCard!.get('textarea[aria-label="网址"]')
    expect(siteArea.attributes('rows')).toBe('1')
    expect((siteArea.element as HTMLTextAreaElement).value).toBe(longSite)
    expect(siteArea.element.parentElement?.querySelector('.vc-grow-mirror')?.textContent).toBe(longSite)

    const noteArea = longCard!.get('textarea[aria-label="备注"]')
    expect(noteArea.attributes('rows')).toBe('1')
    expect((noteArea.element as HTMLTextAreaElement).value).toBe(multiNote)
    expect(noteArea.element.parentElement?.querySelector('.vc-grow-mirror')?.textContent).toBe(multiNote)

    // 备注末尾输入换行时，镜像层补齐占位字符以实时撑开新行
    await noteArea.setValue(`${multiNote}\n`)
    expect(noteArea.element.parentElement?.querySelector('.vc-grow-mirror')?.textContent).toBe(`${multiNote}\n\u00a0`)

    // 空备注默认只占 1 行紧凑占位
    const emptyNoteArea = emptyCard!.get('textarea[aria-label="备注"]')
    expect(emptyNoteArea.attributes('rows')).toBe('1')
    expect(emptyNoteArea.element.parentElement?.querySelector('.vc-grow-mirror')?.textContent).toBe('\u00a0')

    // 单行语义字段粘贴含换行内容时自动清理换行符
    await userArea.setValue('line1\nline2')
    expect((userArea.element as HTMLTextAreaElement).value).toBe('line1line2')

    view.unmount()
  })
})


describe('密码本快速录入', () => {
  beforeEach(() => { setActivePinia(createPinia()); vi.mocked(apiCreateVaultItem).mockReset(); vi.mocked(apiPatchVaultItem).mockReset() })
  it('搜索结果跨组编辑后切到目标组并保留修改后的条目可见', async () => {
    const data = useDataStore()
    data.apiLive = true
    data.vault = [group({ items: [item()] }), group({ id: 'work', group: '工作', isDefault: false, items: [item({ id: 'other', name: '其他条目' })] })]
    vi.mocked(apiPatchVaultItem).mockResolvedValue(item())
    const view = mount(VaultView, { global: { stubs: { DemoBanner: true } } })
    await view.get('.vault-search').setValue('家庭')
    await view.get('.vault-card button[aria-label="所属分组"]').trigger('click')
    const workOpt = view.findAll('[role="option"]').find((o) => o.text().includes('工作'))!
    await workOpt.trigger('click')
    await flushPromises()
    expect(view.findAll('.vault-card')).toHaveLength(2)
    expect(view.findAll('textarea[aria-label="条目名称"]').map((el) => (el.element as HTMLTextAreaElement).value)).toContain('家庭 Wi-Fi')
    view.unmount()
  })
  it('切换搜索结果后不展示前一条目的迟到密码响应', async () => {
    const data = useDataStore()
    data.apiLive = true
    data.vault = [group({ items: [item(), item({ id: 'vi2', name: '其他条目' })] })]
    let finish!: (value: { secret: string }) => void
    revealApi.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    const view = mount(VaultView, { global: { stubs: { DemoBanner: true } } })
    await view.findAll('.vault-card')[0]!.get('button[aria-label="查看密码"]').trigger('click')
    await view.get('.vault-search').setValue('其他')
    finish({ secret: 'test-only-secret' })
    await flushPromises()
    expect(view.findAll('.vault-card')).toHaveLength(1)
    expect((view.get('textarea[aria-label="条目名称"]').element as HTMLTextAreaElement).value).toBe('其他条目')
    expect((view.get('[aria-label="密码"]').element as HTMLInputElement | HTMLTextAreaElement).value).not.toBe('test-only-secret')
    view.unmount()
  })
  it('在当前分组新建，保存失败保留输入，成功后展示新条目', async () => {
    const data = useDataStore()
    data.apiLive = true
    data.vault = [group(), group({ id: 'work', group: '工作', isDefault: false })]
    vi.mocked(apiCreateVaultItem).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(item({ id: 'new', name: '验收条目' }))
    const wrapper = mount(VaultView, { global: { stubs: { DemoBanner: true } } })
    await wrapper.findAll('.group-btn')[2]!.trigger('click')
    await wrapper.get('.vtop .btn-primary').trigger('click')
    expect(wrapper.findAll('.group-choices button')[1]!.attributes('aria-pressed')).toBe('true')
    await wrapper.get('input[placeholder="例如「家庭 Wi-Fi」"]').setValue('验收条目')
    await wrapper.get('.modal-foot .btn-primary').trigger('click')
    await flushPromises()
    expect(wrapper.find('.modal').exists()).toBe(true)
    expect(wrapper.get('[role="alert"]').text()).toContain('输入已保留')
    expect(data.vault[1]!.items).toEqual([])
    await wrapper.get('.modal-foot .btn-primary').trigger('click')
    await flushPromises()
    expect(apiCreateVaultItem).toHaveBeenLastCalledWith(expect.objectContaining({ groupId: 'work', name: '验收条目' }))
    expect(wrapper.find('.modal').exists()).toBe(false)
    expect(wrapper.findAll('textarea[aria-label="条目名称"]').map((el) => (el.element as HTMLTextAreaElement).value)).toContain('验收条目')
    wrapper.unmount()
  })
  it('跨组编辑失败不改变原条目，成功后只出现在目标组', async () => {
    const data = useDataStore()
    data.apiLive = true
    data.vault = [group({ items: [item()] }), group({ id: 'work', group: '工作', isDefault: false })]
    vi.mocked(apiPatchVaultItem).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(item({ name: '新名称' }))
    expect(await data.updateVaultItem('vi1', { groupId: 'work', name: '新名称' })).toBe(false)
    expect(data.vault[0]!.items[0]!.name).toBe('家庭 Wi-Fi')
    expect(await data.updateVaultItem('vi1', { groupId: 'work', name: '新名称' })).toBe(true)
    expect(data.vault[0]!.items).toEqual([])
    expect(data.vault[1]!.items[0]!.name).toBe('新名称')
  })
})

describe('密码条目拖拽换组', () => {
  beforeEach(() => { setActivePinia(createPinia()); vi.mocked(apiPatchVaultItem).mockReset() })

  it('拖到目标分组后只提交分组并更新计数，原分组和全部不是有效目标', async () => {
    const data = useDataStore()
    data.apiLive = true
    data.vault = [group({ items: [item()] }), group({ id: 'work', group: '工作', isDefault: false })]
    vi.mocked(apiPatchVaultItem).mockResolvedValue(item())
    const view = mount(VaultView)
    await view.get('.vault-card').trigger('dragstart')
    await view.findAll('.group-btn')[0]!.trigger('dragover')
    await view.findAll('.group-btn')[1]!.trigger('dragover')
    expect(view.find('.drop-target').exists()).toBe(false)
    await view.findAll('.group-btn')[2]!.trigger('dragover')
    expect(view.findAll('.group-btn')[2]!.classes()).toContain('drop-target')
    await view.findAll('.group-btn')[2]!.trigger('drop')
    await flushPromises()
    expect(apiPatchVaultItem).toHaveBeenCalledExactlyOnceWith('vi1', { groupId: 'work' })
    expect(data.vault[0]!.items).toHaveLength(0)
    expect(data.vault[1]!.items[0]!.id).toBe('vi1')
    expect(view.findAll('.gb-count').map((count) => count.text())).toEqual(['1', '0', '1'])
    view.unmount()
  })

  it('保存失败保留原分组并允许重试', async () => {
    const data = useDataStore()
    data.apiLive = true
    data.vault = [group({ items: [item()] }), group({ id: 'work', group: '工作', isDefault: false })]
    vi.mocked(apiPatchVaultItem).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(item())
    const view = mount(VaultView)
    await view.get('.vault-card').trigger('dragstart')
    await view.findAll('.group-btn')[2]!.trigger('drop')
    await flushPromises()
    expect(view.get('[role="alert"]').text()).toContain('条目仍在原分组')
    expect(data.vault[0]!.items).toHaveLength(1)
    await view.get('[role="alert"] .retry').trigger('click')
    await flushPromises()
    expect(data.vault[1]!.items[0]!.id).toBe('vi1')
    expect(view.find('[role="alert"]').exists()).toBe(false)
    view.unmount()
  })

  it('保留分组栏拖拽分隔线，并支持卡片内直接复制、修改自动保存、失败重试与视图切换', async () => {
    const data = useDataStore()
    data.apiLive = true
    data.vault = [group({ items: [item()] })]
    revealApi.mockResolvedValueOnce({ secret: 'demo-secret' })
    vi.mocked(apiPatchVaultItem).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(item({ user: 'wadi-new' }))
    copySpy.mockReset()
    const view = mount(VaultView)
    const separators = view.findAll('[role="separator"]')
    expect(separators.map((s) => s.attributes('aria-label'))).toEqual([
      '调整密码库分组栏宽度',
    ])
    await separators[0]!.trigger('keydown', { key: 'ArrowRight' })
    expect((view.get('.group-col').element as HTMLElement).style.width).toBe('216px')

    expect(view.find('.item-list-wrap.card-grid').exists()).toBe(true)
    await view.get('.vault-card button[aria-label="复制用户名"]').trigger('click')
    expect(copySpy).toHaveBeenCalledWith('wadi', '已复制用户名')
    await view.get('.vault-card button[aria-label="复制密码"]').trigger('click')
    await flushPromises()
    expect(copySpy).toHaveBeenCalledWith('demo-secret', '已复制密码')

    // 卡片内直接修改，失焦自动保存；失败保留输入并支持原位重试
    const userInput = view.get('.vault-card textarea[aria-label="用户名"]')
    await userInput.setValue('wadi-new')
    await userInput.trigger('blur')
    await flushPromises()
    expect(view.get('.inline-error').text()).toContain('保存失败')
    expect((userInput.element as HTMLTextAreaElement).value).toBe('wadi-new')

    await view.get('.retry-inline').trigger('click')
    await flushPromises()
    expect(apiPatchVaultItem).toHaveBeenLastCalledWith('vi1', expect.objectContaining({ user: 'wadi-new' }))
    expect(view.find('.inline-error').exists()).toBe(false)

    await view.get('button[aria-label="列表视图"]').trigger('click')
    expect(view.find('.item-list-wrap.card-grid').exists()).toBe(false)
    expect(view.find('.vault-card.is-list').exists()).toBe(true)
    view.unmount()
  })
})

describe('可空字段防白屏回归', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    fetchVault.mockReset()
    vi.mocked(apiPatchVaultItem).mockReset()
  })

  it('预加载缓存含设备授权/CLI 的 null 字段条目时正常渲染，不触发白屏或误保存', async () => {
    const data = useDataStore()
    data.apiLive = true
    data.vault = [
      group({
        items: [
          {
            id: 'vc-device',
            name: '星狮 DevOps · 设备授权',
            icon: null,
            user: null,
            site: null,
            note: null,
            updated: null,
            hasSecret: true,
          } as unknown as VaultItem,
        ],
      }),
    ]
    vi.mocked(apiPatchVaultItem).mockResolvedValue(
      item({ id: 'vc-device', name: '星狮 DevOps · 设备授权', user: 'alice', site: '', note: '' }),
    )

    const view = mount(VaultView, { global: { stubs: { DemoBanner: true } } })
    const cards = view.findAll('.vault-card')
    expect(cards).toHaveLength(1)
    const card = cards[0]!

    expect((card.get('textarea[aria-label="条目名称"]').element as HTMLTextAreaElement).value).toBe('星狮 DevOps · 设备授权')
    expect((card.get('textarea[aria-label="用户名"]').element as HTMLTextAreaElement).value).toBe('')
    expect(card.find('textarea[aria-label="网址"]').exists()).toBe(false)
    expect(card.find('button[aria-label="补充网址"]').exists()).toBe(false)
    expect(card.find('button[aria-label="删除条目"]').exists()).toBe(false)
    expect(card.find('button[aria-label="更多操作"]').exists()).toBe(true)
    expect((card.get('textarea[aria-label="备注"]').element as HTMLTextAreaElement).value).toBe('')
    expect(card.get('button[aria-label="复制用户名"]').attributes('disabled')).toBeDefined()
    expect(card.find('button[aria-label="在浏览器打开网址"]').exists()).toBe(false)

    // 悬停移出不会因 null vs '' 误判 dirty 发起 PATCH
    await card.trigger('mouseleave')
    await flushPromises()
    expect(apiPatchVaultItem).not.toHaveBeenCalled()

    // 搜索 "null" 不会误命中该条目
    await view.get('.vault-search').setValue('null')
    expect(view.findAll('.vault-card')).toHaveLength(0)
    await view.get('.vault-search').setValue('')
    expect(view.findAll('.vault-card')).toHaveLength(1)

    // 就地补充账号并失焦可正常保存
    const userInput = view.get('.vault-card textarea[aria-label="用户名"]')
    await userInput.setValue('alice')
    await userInput.trigger('blur')
    await flushPromises()
    expect(apiPatchVaultItem).toHaveBeenCalledWith(
      'vc-device',
      expect.objectContaining({ name: '星狮 DevOps · 设备授权', user: 'alice', site: '', note: '' }),
    )
    view.unmount()
  })
})

describe('网址长度对齐与防御校验', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    fetchVault.mockReset()
    vi.mocked(apiCreateVaultItem).mockReset()
    vi.mocked(apiPatchVaultItem).mockReset()
  })

  it('新建与就地编辑均对齐 maxlength=2048，长 URL 正常提交，超限拦截并提示中文错误', async () => {
    const data = useDataStore()
    data.apiLive = true
    data.vault = [group({ items: [item({ id: 'vi1', site: 'https://short.example' })] })]
    const longUrl = `https://sso.example.com/oauth2/authorize?token=${'a'.repeat(1000)}`
    const overLimitUrl = `https://sso.example.com/oauth2/authorize?token=${'b'.repeat(2050)}`
    vi.mocked(apiCreateVaultItem).mockResolvedValue(item({ id: 'vi-long', name: '长链接条目', site: longUrl }))
    vi.mocked(apiPatchVaultItem).mockResolvedValue(item({ id: 'vi1', site: longUrl }))

    const view = mount(VaultView, { global: { stubs: { DemoBanner: true } } })

    const cardSite = view.get('.vault-card textarea[aria-label="网址"]')
    expect(cardSite.attributes('maxlength')).toBe('2048')

    await cardSite.setValue(overLimitUrl)
    await cardSite.trigger('blur')
    await flushPromises()
    expect(apiPatchVaultItem).not.toHaveBeenCalled()
    expect(view.get('.inline-error').text()).toContain('网址长度不能超过 2048 个字符')

    await cardSite.setValue(`  ${longUrl}  `)
    await cardSite.trigger('blur')
    await flushPromises()
    expect(apiPatchVaultItem).toHaveBeenCalledWith('vi1', expect.objectContaining({ site: longUrl }))
    expect(view.find('.inline-error').exists()).toBe(false)

    await view.get('.vtop .btn-primary').trigger('click')
    await flushPromises()
    const modalSite = view.get('.modal input[name="vault-site"]')
    expect(modalSite.attributes('maxlength')).toBe('2048')

    await view.get('.modal input[placeholder*="Wi-Fi"]').setValue('长链接条目')
    await modalSite.setValue(overLimitUrl)
    await view.get('.modal-foot .btn-primary').trigger('click')
    await flushPromises()
    expect(apiCreateVaultItem).not.toHaveBeenCalled()
    expect(view.get('.modal-foot [role="alert"]').text()).toContain('网址长度不能超过 2048 个字符')

    await modalSite.setValue(`  ${longUrl}  `)
    await view.get('.modal-foot .btn-primary').trigger('click')
    await flushPromises()
    expect(apiCreateVaultItem).toHaveBeenCalledWith(expect.objectContaining({ name: '长链接条目', site: longUrl }))
    view.unmount()
  })
})

describe('晚间自进化 E1：高频复制体验与卡片减噪', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    fetchVault.mockReset()
    revealApi.mockReset()
    copySpy.mockReset()
    vi.mocked(apiCreateVaultItem).mockReset()
    vi.mocked(apiPatchVaultItem).mockReset()
    document.body.innerHTML = ''
  })

  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    document.body.innerHTML = ''
  })

  it('每卡无常驻补充网址与裸露删除，单实例 ··· 菜单收纳全部动作且删除走二次确认', async () => {
    const data = useDataStore()
    data.apiLive = true
    data.vault = [
      group({
        items: [
          item({ id: 'v-nosite', name: '无网址卡', user: 'alice', site: '' }),
          item({ id: 'v-site', name: '有网址卡', user: 'bob', site: 'https://example.com' }),
        ],
      }),
    ]
    const view = mount(VaultView, { attachTo: document.body, global: { stubs: { DemoBanner: true } } })
    const cards = view.findAll('.vault-card')
    expect(cards).toHaveLength(2)

    // 卡片头部零常驻补充网址与裸露删除，仅 1 枚 ··· 按钮
    for (const card of cards) {
      expect(card.find('.vc-add-site-btn').exists()).toBe(false)
      expect(card.find('.vc-del-btn').exists()).toBe(false)
      expect(card.find('button[aria-label="更多操作"]').exists()).toBe(true)
    }

    // 点开无网址卡的 ··· 菜单：包含「补充网址」「复制完整条目」「删除条目」
    await cards[0]!.get('button[aria-label="更多操作"]').trigger('click')
    await flushPromises()
    expect(document.body.querySelectorAll('.wao-context-menu')).toHaveLength(1)
    const noSiteMenuLabels = [...document.body.querySelectorAll('.wao-context-menu [role="menuitem"]')].map((el) =>
      el.textContent?.trim(),
    )
    expect(noSiteMenuLabels).toEqual(['补充网址', '复制完整条目', '删除条目'])

    // 点击「补充网址」展开该卡网址输入框
    const addSiteBtn = document.body.querySelector('.wao-context-menu button[aria-label="补充网址"]') as HTMLButtonElement
    addSiteBtn.click()
    await flushPromises()
    expect(cards[0]!.find('textarea[aria-label="网址"]').exists()).toBe(true)

    // 点开有网址卡的 ··· 菜单：不重复展示「补充网址」，点击「复制完整条目」复制账号+网址
    await cards[1]!.get('button[aria-label="更多操作"]').trigger('click')
    await flushPromises()
    expect(document.body.querySelectorAll('.wao-context-menu')).toHaveLength(1)
    const withSiteLabels = [...document.body.querySelectorAll('.wao-context-menu [role="menuitem"]')].map((el) =>
      el.textContent?.trim(),
    )
    expect(withSiteLabels).toEqual(['复制完整条目', '删除条目'])
    ;(document.body.querySelector('.wao-context-menu button[aria-label="复制完整条目"]') as HTMLButtonElement).click()
    await flushPromises()
    expect(copySpy).toHaveBeenCalledWith('账号：bob\n网址：https://example.com', '已复制完整条目')

    // 点击「删除条目」弹出二次确认框（ConfirmActionDialog Teleport 到 body）
    await cards[1]!.get('button[aria-label="更多操作"]').trigger('click')
    await flushPromises()
    ;(document.body.querySelector('.wao-context-menu button[aria-label="删除条目"]') as HTMLButtonElement).click()
    await flushPromises()
    expect(document.body.textContent).toContain('删除密码库条目')
    expect(document.body.textContent).toContain('有网址卡')

    view.unmount()
  })

  it('新建弹窗去除冗余副说明，具备 dialog 无障碍与 Esc 关闭，支持 16 位强密码生成与显隐切换', async () => {
    const data = useDataStore()
    data.apiLive = true
    data.vault = [group(), group({ id: 'work', group: '工作', isDefault: false })]
    const view = mount(VaultView, { attachTo: document.body, global: { stubs: { DemoBanner: true } } })

    await view.get('.vtop .btn-primary').trigger('click')
    await flushPromises()

    const dialog = view.get('.modal')
    expect(dialog.attributes('role')).toBe('dialog')
    expect(dialog.attributes('aria-modal')).toBe('true')
    expect(dialog.text()).not.toContain('点选分组；全部视图默认放入')

    const secretInput = dialog.get('input[name="vault-secret"]')
    expect(secretInput.attributes('type')).toBe('password')

    // 点击「生成 16 位强密码」填入并切为明文方便核对
    await dialog.get('button[aria-label="生成 16 位强密码"]').trigger('click')
    const generated = (secretInput.element as HTMLInputElement).value
    expect(generated).toHaveLength(16)
    expect(generated).toMatch(/[A-Z]/)
    expect(generated).toMatch(/[a-z]/)
    expect(generated).toMatch(/[0-9]/)
    expect(generated).toMatch(/[!@#$%^&*_\-+=?]/)
    expect(secretInput.attributes('type')).toBe('text')

    // 显隐切换按钮切回密文
    await dialog.get('button[aria-label="隐藏密码"]').trigger('click')
    expect(secretInput.attributes('type')).toBe('password')

    // 未修改内容按 Esc 直接关闭弹窗
    await secretInput.setValue('')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(view.find('.modal').exists()).toBe(false)

    view.unmount()
  })

  it('卡片明文查看后 30s 自动静默重掩码，失焦/切后台/卸载即时清零且零定时器残留', async () => {
    vi.useFakeTimers()
    revealApi.mockResolvedValue({ secret: 'top-secret-99' })
    const data = useDataStore()
    data.apiLive = true
    data.vault = [group({ items: [item({ id: 'v1', name: '银行后台' })] })]
    const view = mount(VaultView, { attachTo: document.body, global: { stubs: { DemoBanner: true } } })
    const card = view.get('.vault-card')
    const baselineTimers = vi.getTimerCount()

    // 1) 30s 到期自动静默重掩码（无倒计时噪音）
    await card.get('button[aria-label="查看密码"]').trigger('click')
    await flushPromises()
    expect((card.get('textarea[aria-label="密码"]').element as HTMLTextAreaElement).value).toBe('top-secret-99')
    expect(card.text()).not.toMatch(/30\s*s|秒后|倒计时/)
    expect(vi.getTimerCount()).toBe(baselineTimers + 1)

    await vi.advanceTimersByTimeAsync(29_900)
    expect(card.find('textarea[aria-label="密码"]').exists()).toBe(true)

    await vi.advanceTimersByTimeAsync(200)
    expect(card.find('textarea[aria-label="密码"]').exists()).toBe(false)
    expect((card.get('input[aria-label="密码"]').element as HTMLInputElement).value).toBe('')
    expect(vi.getTimerCount()).toBe(baselineTimers)

    // 2) window blur 立即静默重掩码并清定时器
    await card.get('button[aria-label="查看密码"]').trigger('click')
    await flushPromises()
    expect(card.find('textarea[aria-label="密码"]').exists()).toBe(true)
    expect(vi.getTimerCount()).toBe(baselineTimers + 1)
    window.dispatchEvent(new Event('blur'))
    await flushPromises()
    expect(card.find('textarea[aria-label="密码"]').exists()).toBe(false)
    expect(vi.getTimerCount()).toBe(baselineTimers)

    // 3) visibilitychange hidden 立即静默重掩码并清定时器
    await card.get('button[aria-label="查看密码"]').trigger('click')
    await flushPromises()
    expect(card.find('textarea[aria-label="密码"]').exists()).toBe(true)
    expect(vi.getTimerCount()).toBe(baselineTimers + 1)
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(card.find('textarea[aria-label="密码"]').exists()).toBe(false)
    expect(vi.getTimerCount()).toBe(baselineTimers)

    // 4) 卡片内置强密码生成 -> 明文展示且卸载清理定时器
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    await card.get('button[aria-label="生成 16 位强密码"]').trigger('click')
    await flushPromises()
    const cardGenVal = (card.get('textarea[aria-label="密码"]').element as HTMLTextAreaElement).value
    expect(cardGenVal).toHaveLength(16)
    expect(vi.getTimerCount()).toBe(baselineTimers + 1)

    view.unmount()
    expect(vi.getTimerCount()).toBeLessThanOrEqual(baselineTimers)
  })

  it('搜索框支持 / 聚焦、Esc 清空失焦、Enter 快捷复制首条密码（无密码回退账号）', async () => {
    revealApi.mockResolvedValue({ secret: 'wifi-pass-123' })
    const data = useDataStore()
    data.apiLive = true
    data.vault = [
      group({
        items: [
          item({ id: 'v1', name: '家庭 Wi-Fi', user: 'home', hasSecret: true }),
          item({ id: 'v2', name: '纯账号记录', user: 'only-user', hasSecret: false }),
        ],
      }),
    ]
    const view = mount(VaultView, { attachTo: document.body, global: { stubs: { DemoBanner: true } } })
    const searchEl = view.get('.vault-search').element as HTMLInputElement

    // 按 / 聚焦搜索框
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }))
    expect(document.activeElement).toBe(searchEl)

    // 输入筛选并按 Enter 复制首条密码
    await view.get('.vault-search').setValue('家庭')
    await view.get('.vault-search').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(copySpy).toHaveBeenCalledWith('wifi-pass-123', '已复制「家庭 Wi-Fi」密码')

    // 无密码条目按 Enter 回退复制账号
    copySpy.mockClear()
    await view.get('.vault-search').setValue('纯账号')
    await view.get('.vault-search').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(copySpy).toHaveBeenCalledWith('only-user', '已复制「纯账号记录」账号')

    // Esc 清空搜索并失焦
    await view.get('.vault-search').trigger('keydown', { key: 'Escape' })
    expect(searchEl.value).toBe('')
    expect(document.activeElement).not.toBe(searchEl)

    view.unmount()
  })
})
