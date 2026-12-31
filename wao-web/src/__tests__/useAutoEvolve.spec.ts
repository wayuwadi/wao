import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTO_EVOLVE_GUARDRAILS,
  formatAutoEvolveConcurrencySummary,
  formatAutoEvolveEventStage,
  formatAutoEvolveLaneStatusLabel,
  formatAutoEvolveStatusLabel,
  formatAutoEvolveStopReason,
  formatQuotaResetClock,
  formatQuotaResetCountdown,
  formatRemainingShort,
  formatRunArchiveMarkdown,
  formatRunDuration,
  formatRunShareSummary,
  normalizeAutoEvolveConcurrency,
  normalizeAutoEvolveLanes,
  resetAutoEvolveStateForTest,
  resolveAutoEvolveAutoLanes,
  useAutoEvolve,
} from '@/composables/useAutoEvolve'
import * as api from '@/api/autoEvolve'

vi.mock('@/api/autoEvolve', () => ({
  fetchAutoEvolveCurrent: vi.fn(),
  fetchAutoEvolveRuns: vi.fn(),
  startAutoEvolveRun: vi.fn(),
  stopAutoEvolveRun: vi.fn(),
}))

vi.mock('@/api/conversationEvents', () => ({
  connectConversationEvents: vi.fn(() => () => undefined),
}))

describe('useAutoEvolve', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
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

    // 0 PR 运行中胶囊语义修正：不再展示误导性的「0 PR」，改为「进行中」
    ae.activeRun.value = { ...runningRun, deliveredPrs: [] }
    expect(ae.deliveredPrCount.value).toBe(0)
    expect(ae.compactCapsuleLabel.value).toMatch(/^自进化 · 剩 .+ · 进行中$/)
    expect(ae.compactCapsuleLabel.value).not.toContain('0 PR')

    const stopped = await ae.stop()
    expect(stopped?.status).toBe('STOPPED')
    expect(ae.isActive.value).toBe(false)
    expect(ae.recentRuns.value[0]?.id).toBe('run-1')
  })

  it('formats quota reset countdown, run duration, archive markdown/share summary, and loads archive + lastReusableConfig', async () => {
    const baseMs = Date.parse('2026-12-31T08:26:00+08:00')
    const tonightResetSec = Math.floor(Date.parse('2026-12-31T22:21:00+08:00') / 1000)
    expect(formatQuotaResetCountdown(tonightResetSec, baseMs)).toBe('今晚 22:21 刷新 · 剩 13h 55m')
    expect(formatQuotaResetClock(tonightResetSec, baseMs)).toBe('今晚 22:21 刷新')
    expect(formatQuotaResetClock(Math.floor((baseMs - 1000) / 1000), baseMs)).toBe('即将刷新')
    expect(formatQuotaResetClock(null, baseMs)).toBe('')
    expect(formatQuotaResetCountdown(Math.floor((baseMs - 1000) / 1000), baseMs)).toBe('即将刷新')
    expect(formatQuotaResetCountdown(null, baseMs)).toBe('')

    expect(formatRunDuration('2026-12-30T20:00:00+08:00', '2026-12-30T21:24:00+08:00')).toBe('1h 24m')
    expect(formatAutoEvolveStatusLabel('COMPLETED')).toBe('已完成')
    expect(formatAutoEvolveStatusLabel('STOPPED')).toBe('已停止')

    const archivedRun: api.AutoEvolveRun = {
      id: 'run-archive-1',
      ownerMemberId: 'm1',
      status: 'COMPLETED',
      scope: 'polish',
      focusPrompt: '清零 P1 视觉细节',
      autoDecide: true,
      stopAt: '2026-12-30T22:00:00+08:00',
      maxRounds: 8,
      currentRound: 4,
      minQuotaPct: 10,
      dispatchId: 'disp-arch',
      stopReason: 'DEADLINE_REACHED',
      deliveredPrs: [
        { number: 441, title: 'polish(web): Wave 5C', url: 'https://github.com/wayuwadi/wao/pull/441', sha: 'ec2eecd9' },
      ],
      events: [{ at: '2026-12-30T21:30:00+08:00', stage: 'COMPLETED', summary: '按计划收口' }],
      summaryMarkdown: '### WAO 自进化收口战报\n- 交付 1 PR',
      startedAt: '2026-12-30T20:00:00+08:00',
      endedAt: '2026-12-30T21:30:00+08:00',
      updatedAt: '2026-12-30T21:30:00+08:00',
      orcaOnline: true,
      notice: null,
    }

    expect(formatRunArchiveMarkdown(archivedRun)).toContain('#441 polish(web): Wave 5C')
    expect(formatRunShareSummary(archivedRun)).toContain('【WAO 自进化战报】已完成')

    vi.mocked(api.fetchAutoEvolveCurrent).mockResolvedValue({
      active: null,
      recent: [archivedRun],
      quotaHint: {
        agyWeeklyRemainPct: 62,
        agyFiveHourRemainPct: 88,
        codexRemainPct: 70,
        agyWeeklyResetAt: tonightResetSec,
        recommendedMinQuotaPct: 10,
        recommendReason: '临近刷新且余量充裕，可放宽至 10% 充分释放额度',
      },
      orcaOnline: true,
    })
    vi.mocked(api.fetchAutoEvolveRuns).mockResolvedValue([archivedRun])

    const ae = useAutoEvolve()
    await ae.refresh()
    expect(ae.lastReusableConfig.value).toEqual({
      scope: 'polish',
      durationMinutes: 120,
      maxRounds: 8,
      minQuotaPct: 10,
      focusPrompt: '清零 P1 视觉细节',
      autoDecide: true,
      maxConcurrency: 2,
      laneMode: 'auto',
      lanes: [],
      source: 'recent',
    })

    const runs = await ae.loadArchive(20)
    expect(api.fetchAutoEvolveRuns).toHaveBeenCalledWith(20)
    expect(runs).toHaveLength(1)
    expect(ae.archiveRuns.value[0]?.id).toBe('run-archive-1')
  })

  it('normalizes concurrency/lanes, persists them in lastReusableConfig, and optimistically marks non-terminal lanes STOPPING on kill switch', async () => {
    expect(normalizeAutoEvolveConcurrency(4)).toBe(4)
    expect(normalizeAutoEvolveConcurrency(99)).toBe(2)
    expect(normalizeAutoEvolveLanes(['web_ux', 'invalid', 'web_ux', 'ios_native'])).toEqual(['web_ux', 'ios_native'])
    expect(resolveAutoEvolveAutoLanes(4)).toEqual(['web_ux', 'perf_stability', 'ios_native', 'mac_desktop'])
    expect(formatAutoEvolveConcurrencySummary(4, 'auto')).toBe('4 线程 · 智能分轨')
    expect(formatAutoEvolveConcurrencySummary(4, 'custom', ['web_ux', 'ios_native'])).toBe('2 线程 · 自选 2 方向')
    expect(formatAutoEvolveLaneStatusLabel('QUEUED')).toBe('排队中')
    expect(formatAutoEvolveLaneStatusLabel('STOPPING')).toBe('收口中')

    const multiLaneRun: api.AutoEvolveRun = {
      id: 'run-multi-1',
      ownerMemberId: 'm1',
      status: 'RUNNING',
      scope: 'all',
      focusPrompt: null,
      autoDecide: true,
      stopAt: new Date(Date.now() + 120 * 60_000).toISOString(),
      maxRounds: 5,
      currentRound: 1,
      minQuotaPct: 15,
      dispatchId: 'disp-multi',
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
      lanes: ['web_ux', 'perf_stability', 'ios_native'],
      laneStates: [
        {
          lane: 'web_ux',
          label: 'Web 体验与减噪',
          exclusivePaths: ['wao-web/src/components/'],
          status: 'RUNNING',
          currentTask: '减噪改造',
          mergedPrCount: 1,
        },
        {
          lane: 'perf_stability',
          label: '性能与稳定性',
          exclusivePaths: ['wao-web/src/composables/'],
          status: 'QUEUED',
          currentTask: null,
          mergedPrCount: 0,
        },
        {
          lane: 'ios_native',
          label: 'iOS 原生端',
          exclusivePaths: ['wao-ios/'],
          status: 'COMPLETED',
          currentTask: '已完成 SwiftUI 拉齐',
          mergedPrCount: 2,
        },
      ],
    }

    vi.mocked(api.startAutoEvolveRun).mockResolvedValue(multiLaneRun)
    let resolveStop!: (val: api.AutoEvolveRun) => void
    vi.mocked(api.stopAutoEvolveRun).mockImplementation(
      () =>
        new Promise<api.AutoEvolveRun>((resolve) => {
          resolveStop = resolve
        }),
    )

    const ae = useAutoEvolve()
    await ae.start({
      durationMinutes: 120,
      maxRounds: 5,
      minQuotaPct: 15,
      scope: 'all',
      autoDecide: true,
      maxConcurrency: 4,
      laneMode: 'custom',
      lanes: ['web_ux', 'perf_stability', 'ios_native'],
    })

    expect(ae.lastReusableConfig.value).toMatchObject({
      maxConcurrency: 4,
      laneMode: 'custom',
      lanes: ['web_ux', 'perf_stability', 'ios_native'],
      source: 'local',
    })

    const stopPromise = ae.stop()
    // 立即乐观更新：RUNNING & QUEUED -> STOPPING，COMPLETED 保持不变
    expect(ae.activeRun.value?.status).toBe('STOPPING')
    expect(ae.activeRun.value?.laneStates?.map((l) => l.status)).toEqual(['STOPPING', 'STOPPING', 'COMPLETED'])

    resolveStop({
      ...multiLaneRun,
      status: 'STOPPED',
      stopReason: 'MANUAL_STOP',
      endedAt: new Date().toISOString(),
      laneStates: multiLaneRun.laneStates?.map((l) => (l.status === 'COMPLETED' ? l : { ...l, status: 'STOPPED' })),
    })
    await stopPromise
    expect(ae.isActive.value).toBe(false)
  })
})
