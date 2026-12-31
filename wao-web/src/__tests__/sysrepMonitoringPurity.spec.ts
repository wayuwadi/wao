import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SystemReportsView from '@/views/SystemReportsView.vue'
import RequestMonitoringView from '@/views/RequestMonitoringView.vue'
import {
  fetchSystemReport,
  fetchSystemReportSettings,
  generateSystemReport,
  saveSystemReportSettings,
  type SystemPeriodicReport,
} from '@/api/systemReports'
import {
  clearRequestMetricHistory,
  fetchRequestMetricOverview,
  type RequestMetricOverview,
} from '@/api/requestMetrics'

vi.mock('@/api/systemReports', () => ({
  fetchSystemReport: vi.fn<(typeof import('@/api/systemReports'))['fetchSystemReport']>(),
  fetchSystemReportSettings:
    vi.fn<(typeof import('@/api/systemReports'))['fetchSystemReportSettings']>(),
  generateSystemReport: vi.fn<(typeof import('@/api/systemReports'))['generateSystemReport']>(),
  saveSystemReportSettings:
    vi.fn<(typeof import('@/api/systemReports'))['saveSystemReportSettings']>(),
}))

vi.mock('@/api/requestMetrics', () => ({
  clearRequestMetricHistory:
    vi.fn<(typeof import('@/api/requestMetrics'))['clearRequestMetricHistory']>(),
  fetchRequestMetricOverview:
    vi.fn<(typeof import('@/api/requestMetrics'))['fetchRequestMetricOverview']>(),
}))

vi.mock('@/api/board', () => ({
  apiRunJob: vi.fn(),
  fetchAutomationJob: vi.fn(),
}))

const sampleReport: SystemPeriodicReport = {
  period: 'DAY',
  periodKey: '2026-12-30',
  periodLabel: '2026-12-30 日报',
  startDate: '2026-12-30',
  endDate: '2026-12-30',
  projectTotal: 6,
  taskTotal: 24,
  openTaskTotal: 7,
  aiRunTotal: 19,
  taskCreatedCount: 3,
  taskCompletedCount: 2,
  aiRunCount: 4,
  aiRunSuccessCount: 3,
  aiRunFailureCount: 1,
  aiRunMeteredCount: 4,
  totalTokens: 18420,
  tasks: [
    {
      id: 't1',
      title: '完成系统报告视觉减噪',
      projectId: 'p1',
      projectName: 'WAO Web',
      status: '已完成',
      events: ['CREATED', 'COMPLETED'],
      createdAt: '2026-12-30T09:15:00',
      completedAt: '2026-12-30T17:40:00',
    },
  ],
  runs: [
    {
      id: 'ar1',
      taskId: 't1',
      taskTitle: '完成系统报告视觉减噪',
      projectId: 'p1',
      projectName: 'WAO Web',
      engine: 'codex',
      status: 'succeeded',
      resultSummary: '已通过全部门禁',
      totalTokens: 4200,
      createdAt: '2026-12-30T10:20:00',
      finishedAt: '2026-12-30T10:35:00',
    },
  ],
  aggregationOptions: ['TASK_CREATED', 'TASK_COMPLETED', 'AI_RUN'],
  generatedAt: '2026-12-31T00:00:00',
  coverageMessage: '基于真实任务与 AI Run 数据',
}

const sampleOverview: RequestMetricOverview = {
  windowHours: 24,
  generatedAt: '2026-12-31T10:30:00',
  totalRequests: 12,
  averageDurationMs: 420,
  p95DurationMs: 1850,
  slowRequests: 2,
  failedRequests: 1,
  endpoints: [
    {
      method: 'GET',
      path: '/api/projects',
      requestCount: 5,
      averageDurationMs: 320,
      p95DurationMs: 650,
      slowCount: 0,
      failedCount: 0,
    },
    {
      method: 'POST',
      path: '/api/tasks/batch',
      requestCount: 4,
      averageDurationMs: 1320,
      p95DurationMs: 1850,
      slowCount: 2,
      failedCount: 1,
    },
    {
      method: 'GET',
      path: '/api/system-reports',
      requestCount: 3,
      averageDurationMs: 210,
      p95DurationMs: 410,
      slowCount: 0,
      failedCount: 0,
    },
  ],
  recentRequests: [
    {
      id: 1,
      method: 'POST',
      path: '/api/tasks/batch',
      statusCode: 502,
      durationMs: 1850,
      networkType: '4g',
      retryAttempt: 1,
      startedAt: '2026-12-31T10:25:00',
    },
  ],
}

describe('E20 系统报告与请求监控去 Eyebrow 减噪与快筛升级', () => {
  beforeEach(() => {
    vi.mocked(fetchSystemReport).mockReset()
    vi.mocked(fetchSystemReport).mockResolvedValue(sampleReport)
    vi.mocked(generateSystemReport).mockReset()
    vi.mocked(generateSystemReport).mockResolvedValue(sampleReport)
    vi.mocked(fetchSystemReportSettings).mockReset()
    vi.mocked(fetchSystemReportSettings).mockResolvedValue({
      automaticEnabled: true,
      refreshTime: '00:00',
      refreshFrequencyHours: 24,
      periods: ['DAY', 'WEEK', 'MONTH'],
      aggregationOptions: ['TASK_CREATED', 'TASK_COMPLETED', 'AI_RUN'],
    })
    vi.mocked(saveSystemReportSettings).mockImplementation(async (v) => v)
    vi.mocked(fetchRequestMetricOverview).mockReset()
    vi.mocked(fetchRequestMetricOverview).mockResolvedValue(sampleOverview)
    vi.mocked(clearRequestMetricHistory).mockReset()
    vi.mocked(clearRequestMetricHistory).mockResolvedValue({ cleared: 12 })
  })

  it('SystemReportsView 清除 SYSTEM DELIVERY 与冗余副标题/设置长说明，支持 Esc 收起设置并卸载清理监听', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const wrapper = mount(SystemReportsView, { attachTo: document.body })
    await flushPromises()

    expect(wrapper.text()).not.toContain('SYSTEM DELIVERY')
    expect(wrapper.text()).not.toContain('从真实任务和 AI Run 自动形成 WAO 建设日报、周报与月报。')
    expect(wrapper.text()).not.toContain('TASK ACTIVITY')
    expect(wrapper.text()).not.toContain('AI RUN ACTIVITY')
    expect(wrapper.get('.hero h1').text()).toBe('系统报告')

    await wrapper.get('.hero button').trigger('click')
    expect(wrapper.find('.settings-card').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('设置由团队共享，主节点按上海时间读取')
    expect(wrapper.text()).not.toContain('保存后用于后续自动刷新和手动重新统计')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.settings-card').exists()).toBe(false)

    const keydownAdds = addSpy.mock.calls.filter(([type]) => type === 'keydown')
    wrapper.unmount()
    const keydownRemoves = removeSpy.mock.calls.filter(([type]) => type === 'keydown')
    expect(keydownAdds.length).toBeGreaterThanOrEqual(1)
    expect(keydownRemoves.length).toBeGreaterThanOrEqual(keydownAdds.length)

    addSpy.mockRestore()
    removeSpy.mockRestore()
  })

  it('RequestMonitoringView 清除 NETWORK EXPERIENCE 与冗余副标题，并支持路径/方法快搜与清空重置', async () => {
    const wrapper = mount(RequestMonitoringView, { attachTo: document.body })
    await flushPromises()

    expect(wrapper.text()).not.toContain('NETWORK EXPERIENCE')
    expect(wrapper.text()).not.toContain('浏览器端到端实测，包含当前网络、网关与服务端的完整等待时间。')
    expect(wrapper.text()).not.toContain('ENDPOINTS')
    expect(wrapper.text()).not.toContain('RECENT REQUESTS')
    expect(wrapper.get('.hero h1').text()).toBe('HTTP 请求监控')

    const input = wrapper.get('.endpoint-search-input')
    expect(wrapper.findAll('.table-card:first-child tbody tr')).toHaveLength(3)

    await input.setValue('tasks')
    expect(wrapper.findAll('.table-card:first-child tbody tr')).toHaveLength(1)
    expect(wrapper.get('.table-card:first-child tbody').text()).toContain('/api/tasks/batch')
    expect(wrapper.get('.endpoint-match-count').text()).toContain('匹配 1 / 3 项')

    await input.setValue('post')
    expect(wrapper.findAll('.table-card:first-child tbody tr')).toHaveLength(1)
    expect(wrapper.get('.table-card:first-child tbody').text()).toContain('POST')

    await input.setValue('nonexistent-endpoint')
    expect(wrapper.findAll('.table-card:first-child tbody tr')).toHaveLength(0)
    expect(wrapper.get('.filter-empty').text()).toContain('未找到匹配')

    await wrapper.get('.filter-reset-btn').trigger('click')
    expect(wrapper.findAll('.table-card:first-child tbody tr')).toHaveLength(3)
    wrapper.unmount()
  })

  it('RequestMonitoringView 支持非输入态 / 聚焦搜索、Esc 清空，且卸载彻底清理全局 keydown 监听', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const wrapper = mount(RequestMonitoringView, { attachTo: document.body })
    await flushPromises()

    const inputEl = wrapper.get('.endpoint-search-input').element as HTMLInputElement
    expect(document.activeElement).not.toBe(inputEl)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }))
    expect(document.activeElement).toBe(inputEl)

    await wrapper.get('.endpoint-search-input').setValue('projects')
    expect(wrapper.findAll('.table-card:first-child tbody tr')).toHaveLength(1)

    await wrapper.get('.endpoint-search-input').trigger('keydown', { key: 'Escape' })
    expect(inputEl.value).toBe('')
    expect(wrapper.findAll('.table-card:first-child tbody tr')).toHaveLength(3)

    const keydownAdds = addSpy.mock.calls.filter(([type]) => type === 'keydown')
    wrapper.unmount()
    const keydownRemoves = removeSpy.mock.calls.filter(([type]) => type === 'keydown')
    expect(keydownAdds.length).toBeGreaterThanOrEqual(1)
    expect(keydownRemoves.length).toBeGreaterThanOrEqual(keydownAdds.length)

    addSpy.mockRestore()
    removeSpy.mockRestore()
  })

  it('两页时间展示准确使用本地时区，无 UTC 偏移', async () => {
    const localDate = new Date(2026, 11, 30, 9, 5, 0)
    const pad = (n: number) => String(n).padStart(2, '0')
    const expectedHm = `${pad(localDate.getHours())}:${pad(localDate.getMinutes())}`

    vi.mocked(fetchSystemReport).mockResolvedValueOnce({
      ...sampleReport,
      tasks: [{ ...sampleReport.tasks[0]!, createdAt: localDate.toISOString() }],
    })
    const reportWrapper = mount(SystemReportsView)
    await flushPromises()
    expect(reportWrapper.text()).toContain(expectedHm)
    reportWrapper.unmount()

    vi.mocked(fetchRequestMetricOverview).mockResolvedValueOnce({
      ...sampleOverview,
      generatedAt: localDate.toISOString(),
      recentRequests: [{ ...sampleOverview.recentRequests[0]!, startedAt: localDate.toISOString() }],
    })
    const monWrapper = mount(RequestMonitoringView)
    await flushPromises()
    expect(monWrapper.get('.sample-context').text()).toContain(expectedHm)
    monWrapper.unmount()
  })

  it('源码严守无 backdrop-filter 与无 infinite 无限动画红线', () => {
    for (const rel of ['src/views/SystemReportsView.vue', 'src/views/RequestMonitoringView.vue']) {
      const source = readFileSync(resolve(process.cwd(), rel), 'utf8')
      expect(source, `${rel} 不得包含 backdrop-filter`).not.toMatch(/backdrop-filter/i)
      expect(source, `${rel} 不得包含 infinite 动画`).not.toMatch(/\binfinite\b/i)
    }
  })
})
