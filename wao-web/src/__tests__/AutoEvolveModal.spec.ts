import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import AutoEvolveModal from '@/components/autoEvolve/AutoEvolveModal.vue'
import { resetAutoEvolveStateForTest, useAutoEvolve } from '@/composables/useAutoEvolve'
import * as api from '@/api/autoEvolve'
import { ensureSelfRoom, send as sendConversationMessage } from '@/api/conversations'
import { useDataStore } from '@/stores/data'

const pushMock = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: pushMock }),
}))

vi.mock('@/api/autoEvolve', () => ({
  fetchAutoEvolveCurrent: vi.fn(),
  fetchAutoEvolveRuns: vi.fn(),
  startAutoEvolveRun: vi.fn(),
  stopAutoEvolveRun: vi.fn(),
}))

vi.mock('@/api/conversations', () => ({
  ensureSelfRoom: vi.fn(),
  send: vi.fn(),
}))

vi.mock('@/api/conversationEvents', () => ({
  connectConversationEvents: vi.fn(() => () => undefined),
}))

describe('AutoEvolveModal', () => {
  let pinia: ReturnType<typeof createPinia>

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    pinia = createPinia()
    setActivePinia(pinia)
    resetAutoEvolveStateForTest()
  })

  it('renders single-focal-point minimal idle view with collapsed advanced settings, zero jargon, and starts with defaults', async () => {
    vi.mocked(api.fetchAutoEvolveCurrent).mockResolvedValue({
      active: null,
      recent: [],
      quotaHint: { agyWeeklyRemainPct: 78, agyFiveHourRemainPct: 90, codexRemainPct: 64 },
      orcaOnline: true,
    })
    vi.mocked(api.startAutoEvolveRun).mockResolvedValue({
      id: 'run-live',
      ownerMemberId: 'm1',
      status: 'RUNNING',
      scope: 'all',
      focusPrompt: null,
      autoDecide: true,
      stopAt: new Date(Date.now() + 120 * 60_000).toISOString(),
      maxRounds: 5,
      currentRound: 0,
      minQuotaPct: 15,
      dispatchId: 'disp-1',
      stopReason: null,
      deliveredPrs: [],
      events: [{ at: new Date().toISOString(), stage: 'STARTED', summary: '已启动' }],
      summaryMarkdown: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
      updatedAt: new Date().toISOString(),
      orcaOnline: true,
      notice: null,
    })

    const ae = useAutoEvolve()
    const wrapper = mount(AutoEvolveModal, {
      global: { plugins: [pinia], stubs: { Teleport: true } },
    })

    ae.openModal()
    await flushPromises()

    expect(wrapper.find('[data-testid="ae-config-panel"]').exists()).toBe(true)
    // 1 行紧凑额度条
    expect(wrapper.get('[data-testid="ae-quota-strip"]').text()).toContain('Gemini 周余')
    expect(wrapper.get('[data-testid="ae-quota-strip"]').text()).toContain('78%')
    // 零工程黑话、零常驻绿点、零护栏大卡、零复用横幅
    expect(wrapper.text()).not.toContain('Auto-Evolve')
    expect(wrapper.text()).not.toContain('本机 Orca 在线')
    expect(wrapper.text()).not.toContain('沿用上次配置')
    expect(wrapper.text()).not.toContain('物理互斥零冲突')
    expect(wrapper.text()).not.toContain('服务端硬上限')
    expect(wrapper.text()).not.toContain('内置不可关闭安全护栏')
    expect(wrapper.find('[data-testid="ae-orca-offline-badge"]').exists()).toBe(false)
    // 高级设置默认严格收起
    expect(wrapper.find('[data-testid="ae-advanced-panel"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="ae-advanced-toggle"]').text()).toContain(
      '高级设置 · 智能分轨 · 留底 15% · 最多 5 轮 · 全端',
    )

    await wrapper.get('[data-testid="ae-start-btn"]').trigger('click')
    await flushPromises()

    expect(api.startAutoEvolveRun).toHaveBeenCalledWith(
      expect.objectContaining({
        durationMinutes: 120,
        maxRounds: 5,
        minQuotaPct: 15,
        scope: 'all',
        autoDecide: true,
        maxConcurrency: 2,
        laneMode: 'auto',
      }),
    )
    expect(wrapper.find('[data-testid="ae-live-panel"]').exists()).toBe(true)
    // 0 PR 运行中按 PR #477 规范显示「进行中」
    expect(wrapper.get('[data-testid="ae-pr-count"]').text()).toBe('进行中')
    expect(wrapper.find('[data-testid="ae-kill-switch-btn"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('shows offline hint only when Orca is offline, and supports live telemetry + Kill Switch stop', async () => {
    const activeRun: api.AutoEvolveRun = {
      id: 'run-2',
      ownerMemberId: 'm1',
      status: 'RUNNING',
      scope: 'pc',
      focusPrompt: '清零 P1 视觉细节',
      autoDecide: true,
      stopAt: new Date(Date.now() + 75 * 60_000).toISOString(),
      maxRounds: 5,
      currentRound: 2,
      minQuotaPct: 15,
      dispatchId: 'disp-2',
      stopReason: null,
      deliveredPrs: [
        { number: 421, title: 'feat: auto-evolve', url: 'https://github.com/wayuwadi/wao/pull/421', sha: '1234567' },
      ],
      events: [{ at: new Date().toISOString(), stage: 'ROUND_2', summary: '完成第 2 轮并合入 PR #421' }],
      summaryMarkdown: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
      updatedAt: new Date().toISOString(),
      orcaOnline: false,
      notice: null,
    }
    vi.mocked(api.fetchAutoEvolveCurrent).mockResolvedValue({
      active: activeRun,
      recent: [],
      quotaHint: { agyWeeklyRemainPct: 60, agyFiveHourRemainPct: 75, codexRemainPct: 55 },
      orcaOnline: false,
    })
    vi.mocked(api.stopAutoEvolveRun).mockResolvedValue({
      ...activeRun,
      status: 'STOPPING',
      stopReason: 'MANUAL_STOP',
    })

    const ae = useAutoEvolve()
    const wrapper = mount(AutoEvolveModal, {
      global: { plugins: [pinia], stubs: { Teleport: true } },
    })

    ae.openModal()
    await flushPromises()

    expect(wrapper.get('[data-testid="ae-orca-offline-badge"]').text()).toBe('本机 Orca 离线')
    expect(wrapper.get('[data-testid="ae-round-progress"]').text()).toContain('2 / 5 轮')
    expect(wrapper.get('[data-testid="ae-pr-count"]').text()).toBe('1 PR')
    expect(wrapper.get('[data-testid="ae-pr-list"]').text()).toContain('#421')
    expect(wrapper.get('[data-testid="ae-event-timeline"]').text()).toContain('第 2 轮')

    await wrapper.get('[data-testid="ae-kill-switch-btn"]').trigger('click')
    await flushPromises()

    expect(api.stopAutoEvolveRun).toHaveBeenCalledWith('run-2')
    expect(wrapper.text()).toContain('正在收口')
    wrapper.unmount()
  })

  it('silently prefills last config on open, shows subtle recommendation in advanced panel, and supports archive save-to-note + share-to-self-chat + silent reuse', async () => {
    const futureWeeklyReset = Math.floor(Date.now() / 1000) + 12 * 3600 + 30 * 60
    const recentRun: api.AutoEvolveRun = {
      id: 'run-hist-1',
      ownerMemberId: 'm1',
      status: 'COMPLETED',
      scope: 'pc',
      focusPrompt: '打磨快捷键与复盘体验',
      autoDecide: true,
      stopAt: '2026-12-30T24:00:00+08:00',
      maxRounds: 8,
      currentRound: 5,
      minQuotaPct: 20,
      dispatchId: 'disp-h1',
      stopReason: 'DEADLINE_REACHED',
      deliveredPrs: [
        { number: 441, title: 'polish(web): Wave 5C', url: 'https://github.com/wayuwadi/wao/pull/441', sha: 'ec2eecd9' },
      ],
      events: [{ at: '2026-12-30T23:30:00+08:00', stage: 'COMPLETED', summary: '按计划收口' }],
      summaryMarkdown: '### WAO 自进化收口战报\n- 交付 #441',
      startedAt: '2026-12-30T20:00:00+08:00',
      endedAt: '2026-12-30T23:30:00+08:00',
      updatedAt: '2026-12-30T23:30:00+08:00',
      orcaOnline: true,
      notice: null,
      maxConcurrency: 4,
      laneMode: 'auto',
      lanes: ['web_ux', 'perf_stability', 'ios_native', 'mac_desktop'],
      laneStates: [],
    }

    vi.mocked(api.fetchAutoEvolveCurrent).mockResolvedValue({
      active: null,
      recent: [recentRun],
      quotaHint: {
        agyWeeklyRemainPct: 62,
        agyFiveHourRemainPct: 88,
        codexRemainPct: 71,
        agyWeeklyResetAt: futureWeeklyReset,
        agyFiveHourResetAt: Math.floor(Date.now() / 1000) + 3 * 3600,
        codexResetAt: Math.floor(Date.now() / 1000) + 48 * 3600,
        recommendedMinQuotaPct: 10,
        recommendReason: '临近刷新且余量充裕，可放宽至 10% 充分释放额度',
      },
      orcaOnline: true,
    })
    vi.mocked(api.fetchAutoEvolveRuns).mockResolvedValue([recentRun])
    vi.mocked(api.startAutoEvolveRun).mockResolvedValue({
      ...recentRun,
      id: 'run-new',
      status: 'RUNNING',
      minQuotaPct: 10,
    })
    vi.mocked(ensureSelfRoom).mockResolvedValue('room-self-1')
    vi.mocked(sendConversationMessage).mockResolvedValue({} as never)

    const data = useDataStore()
    const addNoteSpy = vi.spyOn(data, 'addNote').mockResolvedValue('note-ae-1')

    const ae = useAutoEvolve()
    const wrapper = mount(AutoEvolveModal, {
      global: { plugins: [pinia], stubs: { Teleport: true } },
    })

    ae.openModal()
    await flushPromises()

    // 1. 打开即静默预填上次配置（4 线程、留底 20%、最多 8 轮、仅 Web），无横幅
    expect(wrapper.find('[data-testid="ae-quota-countdown"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="ae-concurrency-4"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('[data-testid="ae-advanced-toggle"]').text()).toContain(
      '高级设置 · 智能分轨 · 留底 20% · 最多 8 轮 · 仅 Web',
    )

    // 展开高级设置：10% 旁仅轻灰字「建议」
    await wrapper.get('[data-testid="ae-advanced-toggle"]').trigger('click')
    expect(wrapper.get('[data-testid="ae-quota-floor-10"]').text()).toContain('建议')
    await wrapper.get('[data-testid="ae-quota-floor-10"]').trigger('click')

    // 2. 切换「战报」并测试存小记与发到自我对话
    await wrapper.get('[data-testid="ae-tab-archive"]').trigger('click')
    await flushPromises()

    expect(api.fetchAutoEvolveRuns).toHaveBeenCalledWith(20)
    expect(wrapper.find('[data-testid="ae-archive-panel"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('#441')
    expect(wrapper.text()).toContain('polish(web): Wave 5C')

    await wrapper.get('[data-testid="ae-archive-save-note-btn"]').trigger('click')
    await flushPromises()
    expect(addNoteSpy).toHaveBeenCalledWith(
      expect.stringContaining('#441 polish(web): Wave 5C'),
      expect.stringContaining('自进化战报'),
      undefined,
      undefined,
      ['自进化', '战报档案'],
    )

    await wrapper.get('[data-testid="ae-archive-share-chat-btn"]').trigger('click')
    await flushPromises()
    expect(ensureSelfRoom).toHaveBeenCalled()
    expect(sendConversationMessage).toHaveBeenCalledWith(
      'room-self-1',
      expect.objectContaining({
        body: expect.stringContaining('【WAO 自进化战报】'),
      }),
    )

    // 3. 切回控制并启动，确认静默预填 + 改选 10% 均生效
    await wrapper.get('[data-testid="ae-tab-control"]').trigger('click')
    await wrapper.get('[data-testid="ae-start-btn"]').trigger('click')
    await flushPromises()
    expect(api.startAutoEvolveRun).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: 'pc',
        maxRounds: 8,
        minQuotaPct: 10,
        maxConcurrency: 4,
        laneMode: 'auto',
        focusPrompt: '打磨快捷键与复盘体验',
      }),
    )

    wrapper.unmount()
  })

  it('expands advanced custom lanes with convergence hint, renders running lanes, optimistically stops non-terminal lanes, and unmounts via v-if on close', async () => {
    vi.mocked(api.fetchAutoEvolveCurrent).mockResolvedValue({
      active: null,
      recent: [],
      quotaHint: { agyWeeklyRemainPct: 76, agyFiveHourRemainPct: 88, codexRemainPct: 68 },
      orcaOnline: true,
    })
    vi.mocked(api.startAutoEvolveRun).mockResolvedValue({
      id: 'run-custom-new',
      ownerMemberId: 'm1',
      status: 'RUNNING',
      scope: 'all',
      focusPrompt: null,
      autoDecide: true,
      stopAt: new Date(Date.now() + 120 * 60_000).toISOString(),
      maxRounds: 5,
      currentRound: 1,
      minQuotaPct: 15,
      dispatchId: 'disp-c',
      stopReason: null,
      deliveredPrs: [],
      events: [],
      summaryMarkdown: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
      updatedAt: new Date().toISOString(),
      orcaOnline: true,
      notice: null,
      maxConcurrency: 4,
      laneMode: 'custom',
      lanes: ['web_ux', 'ios_native'],
      laneStates: [
        {
          lane: 'web_ux',
          label: 'Web 体验与减噪',
          exclusivePaths: ['wao-web/src/components/'],
          status: 'RUNNING',
          currentTask: '收口单焦点配置态',
          mergedPrCount: 0,
        },
        {
          lane: 'ios_native',
          label: 'iOS 原生端',
          exclusivePaths: ['wao-ios/'],
          status: 'QUEUED',
          currentTask: null,
          mergedPrCount: 0,
        },
      ],
    })

    const ae = useAutoEvolve()
    const wrapper = mount(AutoEvolveModal, {
      global: { plugins: [pinia], stubs: { Teleport: true } },
    })

    ae.openModal()
    await flushPromises()

    // 选 4 线程并展开高级设置 -> 切至自选方向 -> 6 枚中性胶囊 + 2 < 4 显示收敛提示
    await wrapper.get('[data-testid="ae-concurrency-4"]').trigger('click')
    await wrapper.get('[data-testid="ae-advanced-toggle"]').trigger('click')
    await wrapper.get('[data-testid="ae-lane-mode-custom"]').trigger('click')

    expect(wrapper.find('[data-testid="ae-lane-picker"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid^="ae-lane-chip-"]')).toHaveLength(6)
    expect(wrapper.get('[data-testid="ae-lane-convergence-hint"]').text()).toBe(
      '已按所选 2 个方向收敛并发，确保零冲突',
    )

    await wrapper.get('[data-testid="ae-start-btn"]').trigger('click')
    await flushPromises()

    expect(api.startAutoEvolveRun).toHaveBeenCalledWith(
      expect.objectContaining({
        maxConcurrency: 4,
        laneMode: 'custom',
        lanes: ['web_ux', 'ios_native'],
      }),
    )

    expect(wrapper.find('[data-testid="ae-lanes-section"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="ae-lane-row-web_ux"]').text()).toContain('Web 体验与减噪')
    expect(wrapper.get('[data-testid="ae-lane-status-ios_native"]').text()).toBe('排队中')

    // 点击一键急停立即乐观切换全部非终态泳道为「收口中」
    let resolveStop!: (val: api.AutoEvolveRun) => void
    vi.mocked(api.stopAutoEvolveRun).mockImplementation(
      () =>
        new Promise<api.AutoEvolveRun>((resolve) => {
          resolveStop = resolve
        }),
    )
    await wrapper.get('[data-testid="ae-kill-switch-btn"]').trigger('click')
    expect(wrapper.get('[data-testid="ae-lane-status-web_ux"]').text()).toBe('收口中')
    expect(wrapper.get('[data-testid="ae-lane-status-ios_native"]').text()).toBe('收口中')

    resolveStop({
      id: 'run-custom-new',
      ownerMemberId: 'm1',
      status: 'STOPPING',
      scope: 'all',
      focusPrompt: null,
      autoDecide: true,
      stopAt: new Date(Date.now() + 120 * 60_000).toISOString(),
      maxRounds: 5,
      currentRound: 1,
      minQuotaPct: 15,
      dispatchId: 'disp-c',
      stopReason: 'MANUAL_STOP',
      deliveredPrs: [],
      events: [],
      summaryMarkdown: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
      updatedAt: new Date().toISOString(),
      orcaOnline: true,
      notice: null,
      maxConcurrency: 4,
      laneMode: 'custom',
      lanes: ['web_ux', 'ios_native'],
      laneStates: [
        {
          lane: 'web_ux',
          label: 'Web 体验与减噪',
          exclusivePaths: ['wao-web/src/components/'],
          status: 'STOPPING',
          currentTask: '正在收口',
          mergedPrCount: 0,
        },
        {
          lane: 'ios_native',
          label: 'iOS 原生端',
          exclusivePaths: ['wao-ios/'],
          status: 'STOPPING',
          currentTask: null,
          mergedPrCount: 0,
        },
      ],
    })
    await flushPromises()

    // 收起弹窗 v-if 完整卸载
    ae.closeModal()
    await flushPromises()
    expect(wrapper.find('[data-testid="auto-evolve-modal"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
