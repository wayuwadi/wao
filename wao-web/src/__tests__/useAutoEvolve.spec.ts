import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTO_EVOLVE_GUARDRAILS,
  formatAutoEvolveEventStage,
  formatAutoEvolveStopReason,
  formatRemainingShort,
  resetAutoEvolveStateForTest,
  useAutoEvolve,
} from '@/composables/useAutoEvolve'
import * as api from '@/api/autoEvolve'

vi.mock('@/api/autoEvolve', () => ({
  fetchAutoEvolveCurrent: vi.fn(),
  startAutoEvolveRun: vi.fn(),
  stopAutoEvolveRun: vi.fn(),
}))

vi.mock('@/api/conversationEvents', () => ({
  connectConversationEvents: vi.fn(() => () => undefined),
}))

describe('useAutoEvolve', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetAutoEvolveStateForTest()
  })

  it('exposes the 4 non-closable safety guardrails and formats remaining time & stop reasons', () => {
    expect(AUTO_EVOLVE_GUARDRAILS).toEqual([
      '仅限个人 WAO',
      '必过单测与视觉门禁',
      '截止前 20–30 分钟自动收口',
      '随时一键急停与自动战报',
    ])
    const base = Date.parse('2026-12-30T21:00:00+08:00')
    expect(formatRemainingShort('2026-12-30T22:30:00+08:00', base)).toBe('1h30m')
    expect(formatRemainingShort('2026-12-30T21:45:00+08:00', base)).toBe('45m')
    expect(formatAutoEvolveStopReason('MANUAL_STOP')).toBe('手动一键急停')
    expect(formatAutoEvolveStopReason('QUOTA_FLOOR_REACHED')).toBe('触及剩余额度保护底线')
    expect(formatAutoEvolveEventStage('STARTED')).toBe('已启动')
    expect(formatAutoEvolveEventStage('ROUND_1')).toBe('第 1 轮')
    expect(formatAutoEvolveEventStage('ROUND_10')).toBe('第 10 轮')
    expect(formatAutoEvolveEventStage('HEARTBEAT')).toBe('心跳上报')
    expect(formatAutoEvolveEventStage('COMPLETED')).toBe('已完成')
    expect(formatAutoEvolveEventStage('FAILED')).toBe('异常中止')
  })

  it('loads current run, computes compact capsule label, and handles start + kill switch stop', async () => {
    const runningRun: api.AutoEvolveRun = {
      id: 'run-1',
      ownerMemberId: 'm1',
      status: 'RUNNING',
      scope: 'all',
      focusPrompt: '打磨待办体验',
      autoDecide: true,
      stopAt: new Date(Date.now() + 90 * 60_000).toISOString(),
      maxRounds: 5,
      currentRound: 2,
      minQuotaPct: 15,
      dispatchId: 'disp-1',
      stopReason: null,
      deliveredPrs: [{ number: 421, title: 'feat: polish', url: 'https://example.com/421', sha: 'abcdef1' }],
      events: [{ at: new Date().toISOString(), stage: 'STARTED', summary: '已启动' }],
      summaryMarkdown: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
      updatedAt: new Date().toISOString(),
      orcaOnline: true,
      notice: null,
    }

    vi.mocked(api.fetchAutoEvolveCurrent).mockResolvedValue({
      active: null,
      recent: [],
      quotaHint: { agyWeeklyRemainPct: 72, agyFiveHourRemainPct: 88, codexRemainPct: 65 },
      orcaOnline: true,
    })
    vi.mocked(api.startAutoEvolveRun).mockResolvedValue(runningRun)
    vi.mocked(api.stopAutoEvolveRun).mockResolvedValue({
      ...runningRun,
      status: 'STOPPED',
      stopReason: 'MANUAL_STOP',
      endedAt: new Date().toISOString(),
    })

    const ae = useAutoEvolve()
    await ae.refresh()
    expect(ae.isActive.value).toBe(false)
    expect(ae.compactCapsuleLabel.value).toBe('自进化')
    expect(ae.quotaHint.value.agyWeeklyRemainPct).toBe(72)

    const started = await ae.start({
      durationMinutes: 120,
      maxRounds: 5,
      minQuotaPct: 15,
      scope: 'all',
      autoDecide: true,
    })
    expect(started?.id).toBe('run-1')
    expect(ae.isActive.value).toBe(true)
    expect(ae.compactCapsuleLabel.value).toMatch(/^自进化 · 剩 .+ · 1 PR$/)

    const stopped = await ae.stop()
    expect(stopped?.status).toBe('STOPPED')
    expect(ae.isActive.value).toBe(false)
    expect(ae.recentRuns.value[0]?.id).toBe('run-1')
  })
})
