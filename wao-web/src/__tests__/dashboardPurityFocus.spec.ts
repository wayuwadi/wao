import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia } from 'pinia'
import DashboardView from '@/views/DashboardView.vue'
import {
  fetchAiRunTrend,
  fetchAiQuotaHistory,
  fetchAiUsageInsights,
  fetchDashboardSummary,
  fetchEngineUsage,
  fetchTaskTrend,
  type AiQuotaHistory,
  type AiRunTrendItem,
  type AiUsageInsights,
  type DashboardSummary,
  type EngineUsageItem,
  type TaskTrendItem,
} from '@/api/dashboard'

const chart = vi.hoisted(() => ({
  clear: vi.fn<() => void>(),
  setOption: vi.fn<(option: Record<string, unknown>, replace?: boolean) => void>(),
  resize: vi.fn<() => void>(),
  dispose: vi.fn<() => void>(),
}))
const initChart = vi.hoisted(() => vi.fn<() => typeof chart>(() => chart))

vi.mock('@/api/codexMemberships', () => ({
  fetchCodexMemberships: vi.fn().mockResolvedValue([]),
  saveCodexMembership: vi.fn(),
}))

vi.mock('echarts/core', () => ({
  use: vi.fn<(components: unknown[]) => void>(),
  init: initChart,
}))

const cleanSummary: DashboardSummary = {
  totalRuns: 24,
  activeRuns: 0,
  onlineRunners: 2,
  completedThisWeek: 6,
  succeededThisWeek: 8,
  failedThisWeek: 0,
}

vi.mock('@/api/dashboard', () => ({
  fetchDashboardSummary: vi.fn<() => Promise<DashboardSummary>>(),
  fetchAiRunTrend: vi.fn<() => Promise<AiRunTrendItem[]>>(),
  fetchTaskTrend: vi.fn<() => Promise<TaskTrendItem[]>>(),
  fetchEngineUsage: vi.fn<() => Promise<EngineUsageItem[]>>(),
  fetchAiQuotaHistory: vi.fn<() => Promise<AiQuotaHistory>>(),
  fetchAiUsageInsights: vi.fn<() => Promise<AiUsageInsights>>(),
}))

function seedDefaultMocks(summaryOverride: Partial<DashboardSummary> = {}) {
  vi.mocked(fetchDashboardSummary).mockResolvedValue({ ...cleanSummary, ...summaryOverride })
  vi.mocked(fetchAiRunTrend).mockResolvedValue([
    {
      date: '2026-12-30',
      total: 4,
      succeeded: 4,
      failed: 0,
      cancelled: 0,
      recordedRuns: 4,
      inputTokens: 12_000,
      outputTokens: 3_000,
      cachedInputTokens: 6_000,
      totalTokens: 21_000,
    },
  ])
  vi.mocked(fetchTaskTrend).mockResolvedValue([{ date: '2026-12-30', completed: 4, created: 5 }])
  vi.mocked(fetchEngineUsage).mockResolvedValue([{ engine: 'codex', label: 'Codex', count: 12 }])
  vi.mocked(fetchAiQuotaHistory).mockResolvedValue({
    recordedSamples: 4,
    series: [],
    refreshes: [],
    officialResets: [],
  })
  vi.mocked(fetchAiUsageInsights).mockResolvedValue({
    windowDays: 30,
    totalRuns: 4,
    completedRuns: 4,
    meteredRuns: 4,
    timedRuns: 4,
    deliveredRuns: 4,
    deliveredTasks: 4,
    verifiedTasks: 3,
    totalTokens: 21_000,
    failedTokens: 0,
    tokensPerDeliveredTask: 5_250,
    retryRuns: 0,
    retryTokens: 0,
    medianDurationSeconds: 240,
    medianAiExecutionSeconds: 95,
    advice: [],
  })
}

function mountDashboard() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })
  return mount(DashboardView, { global: { plugins: [router, createPinia()] } })
}

describe('E16 DashboardView 减噪与核心指标首屏聚焦', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-31T10:25:00Z'))
    vi.clearAllMocks()
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    seedDefaultMocks()
  })

  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  })

  it('极简单行顶栏无 DATA INSIGHTS 与副标题，常态无异常零占位且 KPI 直接置顶', async () => {
    const wrapper = mountDashboard()
    await flushPromises()

    const head = wrapper.get('.dash-head')
    expect(head.get('h1').text()).toBe('使用统计')
    expect(head.find('.eyebrow').exists()).toBe(false)
    expect(head.find('p').exists()).toBe(false)
    expect(head.text()).not.toContain('DATA INSIGHTS')
    expect(head.text()).not.toContain('每天的 AI 使用频次')
    expect(head.get('.dash-updated').text()).toMatch(/^更新于 \d{1,2}\/\d{1,2} \d{2}:\d{2}$/)
    expect(head.text()).toContain('刷新')
    expect(head.text()).toContain('返回控制台')

    // 常态无异常：无说教区、无状态条、无重复「打开首页」按钮
    expect(wrapper.find('.usage-guidance').exists()).toBe(false)
    expect(wrapper.find('.dash-status-strip').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('先查看运行，再判断消耗')
    expect(wrapper.text()).not.toContain('打开首页')

    // KPI 卡片置顶于 CodexMembershipPanel 之前，并精简防御性长句
    const html = wrapper.html()
    expect(html.indexOf('kpi-grid')).toBeLessThan(html.indexOf('membership-panel'))
    expect(wrapper.get('.kpi-grid').text()).toContain('近期在线节点')
    expect(wrapper.get('.kpi-grid').text()).not.toContain('仅表示近期在线，运行前仍需检查配置')

    wrapper.unmount()
  })

  it('在线节点为 0 时显示客观空态短字', async () => {
    seedDefaultMocks({ onlineRunners: 0 })
    const wrapper = mountDashboard()
    await flushPromises()

    expect(wrapper.get('.kpi-grid').text()).toContain('暂无在线节点')
    wrapper.unmount()
  })

  it('仅存在进行中或失败运行时显示 1 行紧凑摘要条，刷新图标仅在 refreshing=true 时旋转', async () => {
    seedDefaultMocks({ activeRuns: 2, failedThisWeek: 1 })
    const wrapper = mountDashboard()
    await flushPromises()

    const strip = wrapper.get('.dash-status-strip')
    expect(strip.attributes('role')).toBe('status')
    expect(strip.classes()).not.toContain('is-error')
    expect(strip.text()).toBe('进行中 2 次 · 本周失败 1 次')

    const refreshIcon = wrapper.get('.dash-actions button i.ri-refresh-line')
    expect(refreshIcon.classes()).not.toContain('spin')

    let resolveRefresh!: (summary: DashboardSummary) => void
    vi.mocked(fetchDashboardSummary).mockImplementationOnce(
      () => new Promise((resolve) => { resolveRefresh = resolve }),
    )
    await wrapper.get('.dash-actions button').trigger('click')
    expect(wrapper.get('.dash-actions button i.ri-refresh-line').classes()).toContain('spin')

    resolveRefresh({ ...cleanSummary, activeRuns: 0, failedThisWeek: 0 })
    await flushPromises()
    expect(wrapper.get('.dash-actions button i.ri-refresh-line').classes()).not.toContain('spin')
    expect(wrapper.find('.dash-status-strip').exists()).toBe(false)

    wrapper.unmount()
  })

  it('性能与稳定性守卫：无 backdrop-filter、卸载彻底 dispose 全部 6 个 ECharts 实例', async () => {
    const src = readFileSync(resolve(__dirname, '../views/DashboardView.vue'), 'utf8')
    expect(src).not.toMatch(/backdrop-filter/i)
    expect(src.slice(src.indexOf('<style'))).not.toMatch(/font-size:\s*1[01]px/)

    const wrapper = mountDashboard()
    await flushPromises()
    expect(initChart).toHaveBeenCalledTimes(6)

    wrapper.unmount()
    expect(chart.dispose).toHaveBeenCalledTimes(6)
  })
})
