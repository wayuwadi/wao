import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import HomeOverviewCard from '@/components/home/HomeOverviewCard.vue'
import { useSessionStore } from '@/stores/session'
import { fetchCodexMemberships } from '@/api/codexMemberships'
import { fetchAgyQuotas, type AgyQuotaAccount } from '@/api/agyQuota'
import { fetchPreference, savePreference } from '@/api/favorites'
import type { CodexQuotaAccount } from '@/api/ai'

vi.mock('@/api/codexMemberships', () => ({ fetchCodexMemberships: vi.fn() }))
vi.mock('@/api/agyQuota', () => ({ fetchAgyQuotas: vi.fn() }))
vi.mock('@/api/favorites', () => ({ fetchPreference: vi.fn(), savePreference: vi.fn() }))
vi.mock('@/api/tianren', () => ({
  fetchTodayTianrenReading: vi.fn().mockResolvedValue({ primary: { name: '巽', symbol: '☴' } }),
  fetchSharedTodayTianrenReading: vi.fn().mockResolvedValue({ date: '2026-10-02', primary: { name: '巽', symbol: '☴' } }),
}))
const wrappers: ReturnType<typeof mount>[] = []
const account = (key = 'a', fresh = true): CodexQuotaAccount => ({ key, accountEmail: `${key}@example.test`, plan: 'pro', credits: null, runnerNames: [],
  lastSyncedAt: '2026-10-02T12:00:00+08:00', fresh, resetCredits: { availableCount: 0, credits: [] },
  limits: [{ id: 'codex', label: '通用', windows: [{ usedPercent: 32, windowDurationMinutes: 10080, resetsAt: 1791200000 }] }],
})
const agyAccount = (key = 'agy', fresh = true): AgyQuotaAccount => ({
  key,
  accountLabel: key === 'agy' ? 'Agy' : `Agy-${key}`,
  sources: ['mac'],
  lastSyncedAt: '2026-10-02T12:00:00+08:00',
  fresh,
  groups: [
    {
      name: 'Gemini Models',
      buckets: [
        { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remainingPercent: 79, resetsAt: 1791200000 },
        { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remainingPercent: 91, resetsAt: 1791100000 },
      ],
    },
    {
      name: 'Claude and GPT models',
      buckets: [
        { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remainingPercent: 100, resetsAt: null },
        { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remainingPercent: 100, resetsAt: null },
      ],
    },
  ],
})
function respond(accounts: CodexQuotaAccount[]) {
  vi.mocked(fetchCodexMemberships).mockResolvedValue(accounts.map(account => ({ account, membership: { accountKey: account.key, purchasedAt: null, proExpiresAt: null, revision: '' } })))
}
function respondAgy(accounts: AgyQuotaAccount[]) {
  vi.mocked(fetchAgyQuotas).mockResolvedValue(accounts)
}
function setup(accountId = 'home-account') {
  const pinia = createPinia()
  setActivePinia(pinia)
  const session = useSessionStore()
  session.$patch({ account: { accountId, member: { id: 'home-test' } } } as never)
  const wrapper = mount(HomeOverviewCard, { attachTo: document.body, global: { plugins: [pinia], stubs: { RouterLink: RouterLinkStub } } })
  wrappers.push(wrapper)
  return { wrapper, session }
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-02T12:00:00+08:00'))
  localStorage.clear()
  vi.mocked(fetchCodexMemberships).mockReset()
  vi.mocked(fetchAgyQuotas).mockReset()
  respond([account()])
  respondAgy([agyAccount()])
  vi.mocked(fetchPreference).mockReset().mockResolvedValue(JSON.stringify({ resetCards: 3, proExpiresOn: '2026-10-20' }))
  vi.mocked(savePreference).mockReset().mockResolvedValue()
  delete window.waoDesktop
})
afterEach(() => { delete window.waoDesktop; wrappers.splice(0).forEach(wrapper => wrapper.unmount()); vi.useRealTimers() })

describe('首页概览胶囊', () => {
  it('额度浮层按首页可见空间调整，切换额度继续适配，关闭时停止测量', async () => {
    const { wrapper } = setup()
    await flushPromises()
    const anchor = wrapper.get<HTMLElement>('.home-overview').element
    const scene = anchor.parentElement!
    scene.classList.add('home-rest-welcome', 'is-wao-time')
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 50, 320, 180))
    const bounds = vi.spyOn(scene, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 360, 500))
    const room = () => anchor.style.getPropertyValue('--overview-room')
    await wrapper.get('[aria-controls="home-codex-details"]').trigger('click')
    expect(room()).toBe('438px')
    await wrapper.get('[aria-controls="home-agy-details"]').trigger('click')
    bounds.mockReturnValue(new DOMRect(0, 0, 360, 410))
    window.dispatchEvent(new Event('resize'))
    expect(room()).toBe('348px')
    await wrapper.get('[aria-label="关闭 Agy 额度详情"]').trigger('click')
    window.dispatchEvent(new Event('resize'))
    expect(room()).toBe('')
  })

  it('顶栏展示连接胶囊（卦象、AGY 周/5h | Codex），详情保留完整窗口与官方零张优先', async () => {
    const { wrapper } = setup()
    await flushPromises()
    const card = wrapper.get('.overview-card')
    const codexResetShort = new Date(1791200000 * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    expect(card.text()).toContain('巽卦')
    const group = wrapper.get('.overview-quota-group')
    expect(group.findAll('.overview-pill-segment')).toHaveLength(2)
    expect(group.find('.overview-pill-divider').exists()).toBe(true)
    const agyTrigger = wrapper.get('[aria-controls="home-agy-details"]')
    expect(agyTrigger.text()).toContain('AGY')
    expect(agyTrigger.text()).toContain('周')
    expect(agyTrigger.text()).toContain('79%')
    expect(agyTrigger.text()).toContain('5h')
    expect(agyTrigger.text()).toContain('91%')
    expect(agyTrigger.attributes('title')).toContain('Claude / GPT 100%')
    expect(agyTrigger.attributes('title')).toContain('重置')
    expect(card.text()).toContain('Codex')
    expect(card.text()).toContain('68%')
    expect(wrapper.get('[aria-controls="home-codex-details"]').attributes('title')).toContain(codexResetShort)
    expect(card.text()).not.toContain('2026/10/20')
    expect(wrapper.get('#home-codex-details').isVisible()).toBe(false)
    await wrapper.get('[aria-controls="home-codex-details"]').trigger('click')
    const codexDetails = wrapper.get('#home-codex-details').text()
    expect(codexDetails).toContain('0 张')
    expect(codexDetails).not.toContain('手工值')
  })
  it('新实例首屏直接回显缓存数字，兼容旧 Agy 缓存键且不串账号', async () => {
    const first = setup()
    await flushPromises()
    let finish!: (value: Awaited<ReturnType<typeof fetchCodexMemberships>>) => void
    vi.mocked(fetchCodexMemberships).mockImplementation(() => new Promise(resolve => { finish = resolve }))
    vi.mocked(fetchAgyQuotas).mockImplementation(() => new Promise(() => {}))
    const same = setup()
    expect(same.wrapper.get('.overview-card').text()).toContain('68%')
    expect(same.wrapper.get('.overview-card').text()).toContain('79%')
    expect(same.wrapper.get('.overview-card').text()).toContain('91%')
    expect(same.wrapper.get('.overview-card').text()).not.toContain('读取中')
    expect(localStorage.getItem('wao-home-summary-v1:codex')).not.toContain('@example.test')
    const metric = same.wrapper.get('[aria-controls="home-codex-details"]').element
    const updated = account()
    updated.limits[0]!.windows[0]!.usedPercent = 43
    finish([{ account: updated, membership: { accountKey: updated.key, purchasedAt: null, proExpiresAt: null, revision: '' } }])
    await flushPromises()
    expect(same.wrapper.get('[aria-controls="home-codex-details"]').text()).toContain('57%')
    expect(same.wrapper.get('[aria-controls="home-codex-details"]').element).toBe(metric)
    const other = setup('other-account')
    expect(other.wrapper.get('.overview-card').text()).not.toMatch(/57%|68%|79%|91%/)
    expect(first.wrapper.get('.overview-card').text()).toContain('68%')

    localStorage.setItem('wao-home-summary-v1:agy', JSON.stringify({
      owner: JSON.stringify(['legacy-account', 'home-test']),
      updatedAt: Date.now(),
      values: { remaining: '55%' },
    }))
    vi.mocked(fetchCodexMemberships).mockImplementation(() => new Promise(() => {}))
    vi.mocked(fetchAgyQuotas).mockImplementation(() => new Promise(() => {}))
    const legacy = setup('legacy-account')
    expect(legacy.wrapper.get('.overview-card').text()).toContain('55%')
  })

  it('历史和多账号分别显示，不合计；刷新失败保留旧快照并可重试', async () => {
    respond([account('a', false), account('b', false)])
    const { wrapper } = setup()
    await flushPromises()
    expect(wrapper.get('.overview-card').text()).toContain('2 个账号')
    expect(wrapper.get('[aria-controls="home-codex-details"]').attributes('title')).toContain('历史快照')
    await wrapper.get('[aria-controls="home-codex-details"]').trigger('click')
    expect(wrapper.findAll('.quota-account')).toHaveLength(2)
    vi.mocked(fetchCodexMemberships).mockRejectedValueOnce(new Error('读取失败'))
    await wrapper.get('#home-codex-details > button').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('已有快照仅供参考')
    expect(wrapper.findAll('.quota-account')).toHaveLength(2)
    await wrapper.get('#home-codex-details > button').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })
  it('收起、外部点击和 Escape 不丢手工草稿，保存不覆盖官方统计', async () => {
    respond([])
    const { wrapper } = setup()
    await flushPromises()
    const trigger = wrapper.get('[aria-controls="home-codex-details"]')
    await trigger.trigger('click')
    wrapper.get('.manual-benefits').element.setAttribute('open', '')
    await wrapper.get('[aria-label="编辑 Codex 权益"]').trigger('click')
    await wrapper.get('[aria-label="重置卡数量"]').setValue('2')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.get('#home-codex-details').isVisible()).toBe(false)
    expect(document.activeElement).toBe(trigger.element)
    await trigger.trigger('click')
    expect(wrapper.get('input[type="number"]').element).toHaveProperty('value', '2')
    expect(wrapper.get('[aria-controls="home-codex-details"]').text()).toContain('暂无快照')
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await flushPromises()
    expect(wrapper.get('#home-codex-details').isVisible()).toBe(false)
    await trigger.trigger('click')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('.overview-card').text()).not.toContain('2 张')
    expect(wrapper.text()).toContain('已保存')
  })
  it('无通用周窗口不猜测额度；权益读取失败不伪造零张', async () => {
    const item = account()
    item.limits[0]!.id = 'codex-model-specific'
    item.resetCredits = null
    respond([item])
    vi.mocked(fetchPreference).mockRejectedValue(new Error('权益读取失败'))
    const { wrapper } = setup()
    await flushPromises()
    expect(wrapper.get('.overview-card').text()).toContain('暂无快照')
    await wrapper.get('[aria-controls="home-codex-details"]').trigger('click')
    expect(wrapper.get('#home-codex-details').text()).toContain('重置卡：官方尚未返回')
    expect(wrapper.get('.overview-card').text()).not.toContain('0 张')
    expect(wrapper.get('.overview-card').text()).not.toContain('68%')
  })
  it('切换成员后不接受上个成员迟到的额度响应', async () => {
    let finish!: (value: Awaited<ReturnType<typeof fetchCodexMemberships>>) => void
    vi.mocked(fetchCodexMemberships).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const { wrapper, session } = setup()
    respond([])
    session.$patch({ account: { member: { id: 'other' } } } as never)
    await flushPromises()
    finish([{ account: account(), membership: { accountKey: 'a', purchasedAt: null, proExpiresAt: null, revision: '' } }])
    await flushPromises()
    expect(wrapper.get('[aria-controls="home-codex-details"]').text()).toContain('暂无快照')
    expect(wrapper.get('[aria-controls="home-codex-details"]').text()).not.toContain('68%')
  })
  it('旧采样即使返回 fresh 也明确标为历史快照', async () => {
    respond([{ ...account(), lastSyncedAt: '2026-10-01T12:00:00' }])
    const { wrapper } = setup()
    await flushPromises()
    expect(wrapper.get('[aria-controls="home-codex-details"]').attributes('title')).toContain('历史快照')
    expect(wrapper.find('[aria-controls="home-codex-details"] .pill-dot.muted').exists()).toBe(true)
  })
  it('跨过官方重置时刻的旧周窗口不再标为最近同步', async () => {
    const item = account()
    item.limits[0]!.windows[0]!.resetsAt = Date.now() / 1000 - 1
    respond([item])
    const { wrapper } = setup()
    await flushPromises()
    expect(wrapper.get('[aria-controls="home-codex-details"]').attributes('title')).toContain('历史快照')
    expect(wrapper.find('[aria-controls="home-codex-details"] .pill-dot.muted').exists()).toBe(true)
  })
  it('展示单枚 AGY 胶囊（周与 5h）并与 Codex 竖线连接，展开查看两组全部窗口且互斥', async () => {
    const custom = agyAccount()
    custom.groups[1]!.buckets[1]!.remainingPercent = 82
    respondAgy([custom])
    const { wrapper } = setup()
    await flushPromises()
    const triggers = wrapper.findAll('[aria-controls="home-agy-details"]')
    expect(triggers).toHaveLength(1)
    const agyTrigger = triggers[0]!
    expect(agyTrigger.text()).toContain('AGY')
    expect(agyTrigger.text()).toContain('周')
    expect(agyTrigger.text()).toContain('79%')
    expect(agyTrigger.text()).toContain('5h')
    expect(agyTrigger.text()).toContain('91%')
    expect(agyTrigger.attributes('title')).toContain('Claude / GPT 100%')
    expect(agyTrigger.attributes('title')).toContain('重置')

    await wrapper.get('[aria-controls="home-codex-details"]').trigger('click')
    expect(wrapper.get('#home-codex-details').isVisible()).toBe(true)
    expect(wrapper.get('#home-agy-details').isVisible()).toBe(false)

    await agyTrigger.trigger('click')
    expect(wrapper.get('#home-codex-details').isVisible()).toBe(false)
    expect(wrapper.get('#home-agy-details').isVisible()).toBe(true)
    const details = wrapper.get('#home-agy-details').text()
    expect(details).toContain('Gemini · 周额度 · 剩余 79%')
    expect(details).toContain('Gemini · 5 小时 · 剩余 91%')
    expect(details).toContain('Claude / GPT · 周额度 · 剩余 100%')
    expect(details).toContain('Claude / GPT · 5 小时 · 剩余 82%')

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.get('#home-agy-details').isVisible()).toBe(false)
    expect(document.activeElement).toBe(agyTrigger.element)
  })
  it('Agy 多账号分别展示不合计，刷新失败保留旧快照且不影响 Codex', async () => {
    respondAgy([agyAccount('a', true), agyAccount('b', false)])
    const { wrapper } = setup()
    await flushPromises()
    const agyTrigger = wrapper.get('[aria-controls="home-agy-details"]')
    expect(agyTrigger.text()).toContain('2 个账号')
    expect(agyTrigger.text()).not.toMatch(/周.*5h/)
    expect(agyTrigger.attributes('title')).toContain('历史快照')
    await agyTrigger.trigger('click')
    expect(wrapper.findAll('#home-agy-details .agy-quota-account')).toHaveLength(2)

    vi.mocked(fetchAgyQuotas).mockRejectedValueOnce(new Error('Agy 不可用'))
    await wrapper.get('#home-agy-details > button').trigger('click')
    await flushPromises()
    expect(wrapper.get('#home-agy-details [role="alert"]').text()).toContain('已有快照仅供参考')
    expect(wrapper.findAll('#home-agy-details .agy-quota-account')).toHaveLength(2)
    expect(wrapper.get('[aria-controls="home-codex-details"]').text()).toContain('68%')
  })
  it('桌面端点击刷新先触发本机采集并处理本机失败回退，收到后台同步事件自动刷新', async () => {
    const stale = agyAccount('agy', false)
    stale.lastSyncedAt = '2026-10-01T12:00:00Z'
    respondAgy([stale])
    const syncAgyQuota = vi.fn().mockResolvedValueOnce({ accountLabel: 'Agy' })
    window.waoDesktop = { syncAgyQuota } as unknown as Window['waoDesktop']
    const { wrapper } = setup()
    await flushPromises()

    const refreshed = agyAccount('agy', true)
    refreshed.groups[0]!.buckets[0]!.remainingPercent = 93
    respondAgy([refreshed])
    await wrapper.get('[aria-controls="home-agy-details"]').trigger('click')
    await wrapper.get('#home-agy-details > button').trigger('click')
    await flushPromises()
    expect(syncAgyQuota).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[aria-controls="home-agy-details"]').text()).toContain('93%')
    expect(wrapper.find('#home-agy-details [role="alert"]').exists()).toBe(false)

    syncAgyQuota.mockRejectedValueOnce(new Error('未找到本机 agy 命令'))
    respondAgy([stale])
    await wrapper.get('#home-agy-details > button').trigger('click')
    await flushPromises()
    expect(wrapper.get('#home-agy-details [role="alert"]').text()).toContain('未找到本机 agy 命令')
    expect(wrapper.findAll('#home-agy-details .agy-quota-account')).toHaveLength(1)

    const pushed = agyAccount('agy', true)
    pushed.groups[0]!.buckets[0]!.remainingPercent = 95
    respondAgy([pushed])
    window.dispatchEvent(new Event('wao-agy-quota-synced'))
    await flushPromises()
    expect(wrapper.get('[aria-controls="home-agy-details"]').text()).toContain('95%')
  })
  it('切换成员后不接受上个成员迟到的 Agy 响应', async () => {
    let finish!: (value: AgyQuotaAccount[]) => void
    vi.mocked(fetchAgyQuotas).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const { wrapper, session } = setup()
    respondAgy([])
    session.$patch({ account: { member: { id: 'other' } } } as never)
    await flushPromises()
    finish([agyAccount()])
    await flushPromises()
    expect(wrapper.get('[aria-controls="home-agy-details"]').text()).toContain('暂无快照')
  })
  it('无 waoOrcaBridge 时不渲染 Orca 胶囊；有桥接时展示待决、运行态并支持直跳与推送更新', async () => {
    delete window.waoOrcaBridge
    respondAgy([])
    const plain = setup().wrapper
    await flushPromises()
    expect(plain.find('[aria-controls="home-orca-details"]').exists()).toBe(false)
    plain.unmount()

    const openBot = vi.fn().mockResolvedValue(true)
    const getNeedsYouSnapshot = vi.fn().mockResolvedValue({
      installed: true,
      running: true,
      updatedAt: Date.now(),
      worktreesUpdatedAt: Date.now(),
      needsYouCount: 1,
      workingCount: 1,
      error: undefined,
      items: [
        {
          uid: 'u1',
          number: 7,
          botId: 'bot-wao',
          botName: 'WAO-研发负责人',
          title: '确认发布节奏',
          status: 'needs_you',
          lastEventId: 'e12',
          questionEventId: 'e10',
          questionGist: '是否直接合入 main？',
          questionText: '是否直接合入 main？',
          decisions: [
            {
              question: '合并策略',
              multi: false,
              replies: [{ label: '快进合并', recommended: true }],
            },
          ],
          lastActivityAt: Date.now(),
          createdAt: Date.now(),
          updatedAt: Date.now(),
          dedupeKey: 'u1:e10',
        },
      ],
      bots: [
        {
          id: 'bot-wao',
          name: 'WAO-研发负责人',
          agent: 'antigravity',
          paused: false,
          specialty: '负责开发 WAO',
          needsYouCount: 1,
          working: true,
          state: 'working',
          unread: true,
          lastSummary: '等待确认合并策略',
          lastActivityAt: Date.now(),
        },
      ],
    })
    window.waoOrcaBridge = {
      listBots: vi.fn(),
      send: vi.fn(),
      openBot,
      getNeedsYouSnapshot,
    }
    try {
      const { wrapper } = setup()
      await flushPromises()
      const pill = wrapper.get('[aria-controls="home-orca-details"]')
      expect(pill.text()).toContain('Orca')
      expect(pill.text()).toContain('待决 1')
      expect(pill.find('.pill-dot.alert').exists()).toBe(true)

      await pill.trigger('click')
      await flushPromises()
      expect(wrapper.get('#home-orca-details').text()).toContain('确认发布节奏')
      expect(wrapper.get('#home-orca-details').text()).toContain('快进合并 · 推荐')
      await wrapper.get('.orca-item-head button').trigger('click')
      expect(openBot).toHaveBeenCalledWith({ botId: 'bot-wao', botItem: 7 })

      window.dispatchEvent(new CustomEvent('wao-orca-needs-you-updated', {
        detail: {
          installed: true,
          running: true,
          updatedAt: Date.now(),
          worktreesUpdatedAt: Date.now(),
          needsYouCount: 0,
          workingCount: 0,
          items: [],
          bots: [],
        },
      }))
      await flushPromises()
      expect(pill.text()).toContain('空闲')
      expect(pill.find('.pill-dot.alert').exists()).toBe(false)
    } finally {
      delete window.waoOrcaBridge
    }
  })
})
