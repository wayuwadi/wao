import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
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
vi.mock('@/api/weread', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/weread')>()
  return {
    ...actual,
    fetchWeReadBinding: vi.fn().mockResolvedValue({ bound: false, keyHint: null, shareReadingEnabled: true, lastSyncedAt: null }),
    fetchWeReadOverview: vi.fn().mockResolvedValue(null),
  }
})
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
    await wrapper.get('[aria-label="关闭 AGY 额度详情"]').trigger('click')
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
    await wrapper.get('#home-codex-details .orca-head-actions button:first-child').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('已有快照仅供参考')
    expect(wrapper.findAll('.quota-account')).toHaveLength(2)
    await wrapper.get('#home-codex-details .orca-head-actions button:first-child').trigger('click')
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
    await wrapper.get('#home-agy-details .orca-head-actions button:first-child').trigger('click')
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
    await wrapper.get('#home-agy-details .orca-head-actions button:first-child').trigger('click')
    await flushPromises()
    expect(syncAgyQuota).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[aria-controls="home-agy-details"]').text()).toContain('93%')
    expect(wrapper.find('#home-agy-details [role="alert"]').exists()).toBe(false)

    syncAgyQuota.mockRejectedValueOnce(new Error('未找到本机 agy 命令'))
    respondAgy([stale])
    await wrapper.get('#home-agy-details .orca-head-actions button:first-child').trigger('click')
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

/** 取出样式表中包含指定选择器的所有规则声明（只支持扁平规则，足够做结构断言）。 */
function cssDeclarations(css: string, selector: string) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors!.split(',').some(item => item.trim() === selector))
    .map(([, , body]) => body!)
    .join(';')
}

describe('首页 Orca · 待我决定弹层结构', () => {
  const source = readFileSync(resolve(process.cwd(), 'src/components/home/HomeOverviewCard.vue'), 'utf8')
  const css = source.slice(source.indexOf('<style scoped>'))
  const now = Date.now()
  const snapshot = (overrides: Record<string, unknown> = {}) => ({
    installed: true,
    running: true,
    updatedAt: now,
    worktreesUpdatedAt: now,
    needsYouCount: 0,
    workingCount: 1,
    items: [],
    bots: [
      { id: 'b1', name: 'WAO-研发负责人（Mac）', agent: 'antigravity', paused: false, specialty: '', needsYouCount: 0, working: false, state: 'idle', unread: true, lastActivityAt: now,
        lastSummary: '已由 `WAO-研发负责人（24h）` 完成并合入 `origin/main`（[GitHub PR](https://github.com/wayuwadi/wao/pull/290)，提交 `' },
      { id: 'b2', name: '娃哥', agent: 'codex', paused: false, specialty: '', needsYouCount: 0, working: false, state: 'idle', unread: false, lastActivityAt: now,
        lastSummary: '这个路线**非常可行**\n---\n### 一、目标' },
      { id: 'b3', name: '能良研发主管', agent: 'codex', paused: false, specialty: '', needsYouCount: 2, working: true, state: 'working', unread: true, lastActivityAt: now,
        lastSummary: '挂在 [【小狮达-REQ26120321】POS购买套餐](it' },
    ],
    ...overrides,
  })
  async function openPanel(getNeedsYouSnapshot = vi.fn().mockResolvedValue(snapshot())) {
    respondAgy([])
    window.waoOrcaBridge = { listBots: vi.fn(), send: vi.fn(), openBot: vi.fn().mockResolvedValue(true), getNeedsYouSnapshot }
    const { wrapper } = setup()
    await flushPromises()
    await wrapper.get('[aria-controls="home-orca-details"]').trigger('click')
    await flushPromises()
    return { wrapper, getNeedsYouSnapshot, panel: wrapper.get('#home-orca-details') }
  }
  afterEach(() => { delete window.waoOrcaBridge })

  it('刷新与关闭并入标题栏，不再单独占一整行，并带无障碍名称', async () => {
    const { panel } = await openPanel()
    const head = panel.get('header.orca-head')
    expect(head.get('.orca-title').text()).toBe('Orca · 待我决定')
    const refresh = head.get('button[aria-label="刷新 Orca 状态"]')
    expect(refresh.attributes('title')).toBe('刷新 Orca 状态')
    expect(refresh.text()).toBe('')
    expect(head.find('button[aria-label="关闭 Orca 详情"]').exists()).toBe(true)
    expect(panel.get('.orca-body').text()).not.toContain('刷新 Orca 状态')
    expect(panel.findAll('button').filter(button => button.text() === '刷新 Orca 状态')).toHaveLength(0)
  })

  it('点击刷新强制拉取并在加载期间显示 loading 态，完成后恢复', async () => {
    let finish!: (value: unknown) => void
    const getNeedsYouSnapshot = vi.fn().mockResolvedValue(snapshot())
    const { panel } = await openPanel(getNeedsYouSnapshot)
    getNeedsYouSnapshot.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await panel.get('button[aria-label="刷新 Orca 状态"]').trigger('click')
    expect(getNeedsYouSnapshot).toHaveBeenLastCalledWith({ forceRefresh: true, includeWorktrees: true })
    const refresh = panel.get('button[aria-label="刷新 Orca 状态"]')
    expect(refresh.attributes('aria-busy')).toBe('true')
    expect(refresh.attributes('disabled')).toBeDefined()
    expect(refresh.get('i').classes()).toContain('is-spinning')
    finish(snapshot())
    await flushPromises()
    expect(panel.get('button[aria-label="刷新 Orca 状态"]').attributes('disabled')).toBeUndefined()
    expect(panel.get('button[aria-label="刷新 Orca 状态"] i').classes()).not.toContain('is-spinning')
  })

  it('Bot 摘要经过 Markdown 清洗，不再露出反引号、加粗、半截链接和分隔线', async () => {
    const { panel } = await openPanel()
    const summaries = panel.findAll('.orca-bot-summary').map(node => node.text())
    expect(summaries).toEqual([
      '已由 WAO-研发负责人（24h）完成并合入 origin/main（GitHub PR，提交',
      '这个路线非常可行 一、目标',
      '挂在【小狮达-REQ26120321】POS购买套餐',
    ])
    expect(panel.text()).not.toMatch(/[`]|\*\*|\]\(|---|###/)
  })

  it('「打开对话」每个 Bot 一个按钮，带可读名称，点击打开对应 Bot', async () => {
    const { panel, wrapper } = await openPanel()
    const buttons = panel.findAll('.orca-open-btn')
    expect(buttons).toHaveLength(3)
    expect(buttons[0]!.attributes('aria-label')).toBe('打开 WAO-研发负责人（Mac） 对话')
    expect(buttons[0]!.get('.orca-action-label').text()).toBe('打开对话')
    await buttons[1]!.trigger('click')
    expect(window.waoOrcaBridge!.openBot).toHaveBeenCalledWith({ botId: 'b2' })
    expect(wrapper.exists()).toBe(true)
  })

  it('状态用「语义点 + 文字」，未读与待决是独立徽标', async () => {
    const { panel } = await openPanel()
    const rows = panel.findAll('.orca-bot-row')
    expect(rows[0]!.get('.orca-state').classes()).toContain('is-idle')
    expect(rows[0]!.get('.orca-state').text()).toBe('空闲')
    expect(rows[0]!.find('.orca-state .orca-state-dot').exists()).toBe(true)
    expect(rows[0]!.get('.orca-badge.is-unread').text()).toBe('未读')
    expect(rows[1]!.find('.orca-badge').exists()).toBe(false)
    expect(rows[2]!.get('.orca-state').classes()).toContain('is-working')
    expect(rows[2]!.get('.orca-state').text()).toBe('工作中')
    expect(rows[2]!.get('.orca-badge.is-need').text()).toBe('待决 2')
  })

  it('样式约束：按钮单行且不被挤压、文本区可收缩、标题栏与内容区右缘对齐、空态弱化与内收焦点环', () => {
    const action = cssDeclarations(css, '.orca-details .orca-action-btn')
    expect(action).toMatch(/white-space:\s*nowrap/)
    expect(action).toMatch(/flex-shrink:\s*0/)
    expect(action).toMatch(/min-height:\s*32px/)
    expect(cssDeclarations(css, '.orca-bot-main')).toMatch(/min-width:\s*0/)
    expect(cssDeclarations(css, '.orca-bot-summary')).toMatch(/-webkit-line-clamp:\s*3/)
    const head = cssDeclarations(css, '.orca-details .orca-head')
    expect(head).toMatch(/flex-shrink:\s*0/)
    expect(head).toMatch(/padding:\s*var\(--wao-space-1\)\s+var\(--wao-space-2\)/)
    const body = cssDeclarations(css, '.orca-body')
    expect(body).toMatch(/overflow-y:\s*auto/)
    expect(body).toMatch(/padding:\s*var\(--wao-space-1\)\s+var\(--wao-space-2\)\s+var\(--wao-space-2\)/)
    expect(body).not.toMatch(/margin-inline-end/)
    expect(cssDeclarations(css, '.orca-empty-hint')).toMatch(/color:\s*var\(--wao-text-3\)/)
    expect(cssDeclarations(css, '.overview-details:focus')).toMatch(/outline:\s*none/)
    expect(cssDeclarations(css, '.orca-details .orca-icon-btn:focus-visible')).toMatch(/outline-offset:\s*-2px/)
    expect(cssDeclarations(css, '.orca-details')).toMatch(/overflow:\s*hidden/)
    expect(css).toMatch(/@container \(max-width: \d+px\)\s*\{[^}]*\.orca-open-btn/s)
    // 状态点只用语义令牌，不写死颜色
    expect(css.slice(css.indexOf('.orca-state-dot'))).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/)
  })

  it('鼠标点击打开 Orca 弹层聚焦容器而非关闭按钮，键盘触发打开才聚焦关闭按钮；空态使用弱化样式类', async () => {
    respondAgy([])
    window.waoOrcaBridge = { listBots: vi.fn(), send: vi.fn(), openBot: vi.fn().mockResolvedValue(true), getNeedsYouSnapshot: vi.fn().mockResolvedValue(snapshot()) }
    const { wrapper } = setup()
    await flushPromises()
    const trigger = wrapper.get('[aria-controls="home-orca-details"]')
    trigger.element.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await flushPromises()
    const panel = wrapper.get('#home-orca-details')
    expect(panel.attributes('tabindex')).toBe('-1')
    expect(document.activeElement).toBe(panel.element)
    expect(panel.get('.orca-empty-hint').text()).toBe('当前没有待决定问题。')

    trigger.element.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await flushPromises()
    trigger.element.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
    await flushPromises()
    expect(document.activeElement).toBe(panel.get('button[aria-label="关闭 Orca 详情"]').element)
  })

  it('待决定条目的标题与摘要同样清洗，「去 Orca 处理」按钮单行不收缩', async () => {
    const withItem = snapshot({
      needsYouCount: 1,
      items: [{
        uid: 'u1', number: 7, botId: 'b1', botName: 'WAO-研发负责人', title: '确认 **发布节奏**', status: 'needs_you',
        lastEventId: 'e1', questionGist: '是否合入 `main`？详见 [PR](https://x.test/1', questionText: '', decisions: [],
        lastActivityAt: now, createdAt: now, updatedAt: now, dedupeKey: 'k',
      }],
    })
    const { panel } = await openPanel(vi.fn().mockResolvedValue(withItem))
    expect(panel.get('.orca-item-title').text()).toBe('确认 发布节奏')
    expect(panel.get('.orca-item-gist').text()).toBe('是否合入 main？详见 PR')
    expect(panel.get('.orca-item-head button').classes()).toContain('orca-action-btn')
  })
})
