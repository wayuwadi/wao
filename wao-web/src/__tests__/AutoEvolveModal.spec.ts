import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import AutoEvolveModal from '@/components/autoEvolve/AutoEvolveModal.vue'
import { resetAutoEvolveStateForTest, useAutoEvolve } from '@/composables/useAutoEvolve'
import * as api from '@/api/autoEvolve'

vi.mock('@/api/autoEvolve', () => ({
  fetchAutoEvolveCurrent: vi.fn(),
  startAutoEvolveRun: vi.fn(),
  stopAutoEvolveRun: vi.fn(),
}))

vi.mock('@/api/conversationEvents', () => ({
  connectConversationEvents: vi.fn(() => () => undefined),
}))

describe('AutoEvolveModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetAutoEvolveStateForTest()
  })

  it('renders 3-second configuration defaults, quota hint, and 4 non-closable guardrails, then starts a run', async () => {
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
      events: [{ at: new Date().toISOString(), stage: 'STARTED', summary: '已通过既有 Orca 中继下发' }],
      summaryMarkdown: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
      updatedAt: new Date().toISOString(),
      orcaOnline: true,
      notice: null,
    })

    const ae = useAutoEvolve()
    const wrapper = mount(AutoEvolveModal, {
      global: { stubs: { Teleport: true } },
    })

    ae.openModal()
    await flushPromises()

    expect(wrapper.find('[data-testid="ae-config-panel"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('AGY 周余量')
    expect(wrapper.text()).toContain('78%')
    expect(wrapper.text()).toContain('仅限个人 WAO')
    expect(wrapper.text()).toContain('必过单测与视觉门禁')
    expect(wrapper.text()).toContain('截止前 20–30 分钟自动收口')
    expect(wrapper.text()).toContain('随时一键急停与自动战报')

    await wrapper.get('[data-testid="ae-start-btn"]').trigger('click')
    await flushPromises()

    expect(api.startAutoEvolveRun).toHaveBeenCalledWith(
      expect.objectContaining({
        durationMinutes: 120,
        maxRounds: 5,
        minQuotaPct: 15,
        scope: 'all',
        autoDecide: true,
      }),
    )
    expect(wrapper.find('[data-testid="ae-live-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="ae-kill-switch-btn"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('shows live telemetry, delivered PRs, and triggers Kill Switch stop', async () => {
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
      orcaOnline: true,
      notice: null,
    }
    vi.mocked(api.fetchAutoEvolveCurrent).mockResolvedValue({
      active: activeRun,
      recent: [],
      quotaHint: { agyWeeklyRemainPct: 60, agyFiveHourRemainPct: 75, codexRemainPct: 55 },
      orcaOnline: true,
    })
    vi.mocked(api.stopAutoEvolveRun).mockResolvedValue({
      ...activeRun,
      status: 'STOPPING',
      stopReason: 'MANUAL_STOP',
    })

    const ae = useAutoEvolve()
    const wrapper = mount(AutoEvolveModal, {
      global: { stubs: { Teleport: true } },
    })

    ae.openModal()
    await flushPromises()

    expect(wrapper.get('[data-testid="ae-round-progress"]').text()).toContain('2 / 5 轮')
    expect(wrapper.get('[data-testid="ae-pr-list"]').text()).toContain('#421')
    expect(wrapper.get('[data-testid="ae-event-timeline"]').text()).toContain('ROUND_2')

    await wrapper.get('[data-testid="ae-kill-switch-btn"]').trigger('click')
    await flushPromises()

    expect(api.stopAutoEvolveRun).toHaveBeenCalledWith('run-2')
    expect(wrapper.text()).toContain('正在安全收口')
    wrapper.unmount()
  })
})
