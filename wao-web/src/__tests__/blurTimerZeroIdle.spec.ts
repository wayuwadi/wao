import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const fetchAiRunnersMock = vi.fn()
const fetchAiProjectConfigMock = vi.fn()
const fetchAiRunOptionsMock = vi.fn()
const fetchAiAccountsMock = vi.fn()
const fetchPreferenceMock = vi.fn()
const fetchRoutinesMock = vi.fn()

vi.mock('@/api/ai', () => ({
  fetchAiRunners: (...args: unknown[]) => fetchAiRunnersMock(...args),
  fetchAiProjectConfig: (...args: unknown[]) => fetchAiProjectConfigMock(...args),
  fetchAiRunOptions: (...args: unknown[]) => fetchAiRunOptionsMock(...args),
  saveAiRunDefaultExecutionMode: vi.fn(),
}))

vi.mock('@/api/aiAccount', () => ({
  fetchAiAccounts: (...args: unknown[]) => fetchAiAccountsMock(...args),
}))

vi.mock('@/api/favorites', () => ({
  fetchPreference: (...args: unknown[]) => fetchPreferenceMock(...args),
  savePreference: vi.fn(),
}))

vi.mock('@/api/personalRoutines', () => ({
  fetchRoutines: (...args: unknown[]) => fetchRoutinesMock(...args),
  saveRoutine: vi.fn(),
  saveHabitLog: vi.fn(),
}))

import AiRunLauncher from '@/components/ai/AiRunLauncher.vue'
import CodexBenefitsPanel from '@/components/ai/CodexBenefitsPanel.vue'
import TodayDates from '@/components/routines/TodayDates.vue'
import TaskAlarmPicker from '@/components/task/TaskAlarmPicker.vue'
import PolishProgress from '@/components/ui/PolishProgress.vue'
import { useSessionStore } from '@/stores/session'

function setDocumentHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: hidden ? 'hidden' : 'visible',
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

function setActiveSession(pinia: ReturnType<typeof createPinia>) {
  setActivePinia(pinia)
  const session = useSessionStore()
  session.$patch({
    account: {
      accountId: 'acc-e38',
      member: { id: 'wg', name: '娃哥' },
    },
  } as never)
}

describe('E38 失焦/隐藏态定时器与后台轮询零空转加固', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 8, 8, 10, 0, 0))
    vi.clearAllMocks()
    localStorage.clear()
    setDocumentHidden(false)

    fetchAiRunnersMock.mockResolvedValue([
      {
        id: 'rn-win',
        name: '测试电脑',
        platform: 'Windows 11',
        engines: ['codex'],
        maxConcurrency: 2,
        activeRuns: 0,
        online: true,
        lastSeenAt: '2026-09-08T10:00:00',
      },
    ])
    fetchAiProjectConfigMock.mockResolvedValue({
      projectId: 'p1',
      enabled: true,
      repoUrl: 'https://github.com/acme/wao.git',
      defaultBranch: 'main',
      workspaceDir: 'wao',
      defaultEngine: 'codex',
      preferredRunnerId: 'rn-win',
      maxParallelRuns: 2,
      failureRetryCount: 2,
    })
    fetchAiRunOptionsMock.mockResolvedValue({
      codexModels: [{ id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol', description: '旗舰模型' }],
      reasoningEfforts: [{ id: 'high', label: '高', description: '高推理' }],
      defaultCodexModel: 'gpt-5.6-sol',
      defaultReasoningEffort: 'high',
      defaultExecutionMode: 'plan',
      serviceTier: 'default',
    })
    fetchAiAccountsMock.mockResolvedValue([])
    fetchPreferenceMock.mockResolvedValue(JSON.stringify({ resetCards: 2, proExpiresOn: '2026-09-09' }))
    fetchRoutinesMock.mockResolvedValue({ today: '2026-09-08', month: '2026-09', items: [], summaries: [], logs: [] })
  })

  afterEach(() => {
    setDocumentHidden(false)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('AiRunLauncher 在 blur 与 hidden 期间零轮询，恢复焦点按节流补刷且卸载零泄漏', async () => {
    const winAddSpy = vi.spyOn(window, 'addEventListener')
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener')
    const docAddSpy = vi.spyOn(document, 'addEventListener')
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')

    const pinia = createPinia()
    setActivePinia(pinia)
    const wrapper = mount(AiRunLauncher, {
      props: { projectId: 'p1' },
      global: { plugins: [pinia] },
    })
    await flushPromises()
    expect(fetchAiRunnersMock).toHaveBeenCalledTimes(1)

    // 活跃态 5s 正常轮询一次
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fetchAiRunnersMock).toHaveBeenCalledTimes(2)

    // 窗口失焦期间（15s）零轮询
    window.dispatchEvent(new Event('blur'))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(fetchAiRunnersMock).toHaveBeenCalledTimes(2)

    // 恢复聚焦立即补刷一次，且短时间内重复 focus/visibilitychange 节流不重复请求
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(fetchAiRunnersMock).toHaveBeenCalledTimes(3)
    window.dispatchEvent(new Event('focus'))
    setDocumentHidden(false)
    await flushPromises()
    expect(fetchAiRunnersMock).toHaveBeenCalledTimes(3)

    // 标签页隐藏期间（15s）零轮询
    setDocumentHidden(true)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(fetchAiRunnersMock).toHaveBeenCalledTimes(3)

    // 恢复可见立即补刷一次
    setDocumentHidden(false)
    await flushPromises()
    expect(fetchAiRunnersMock).toHaveBeenCalledTimes(4)

    // 卸载清理全部定时器与监听
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
    expect(winRemoveSpy.mock.calls.filter(([e]) => e === 'blur').length).toBe(
      winAddSpy.mock.calls.filter(([e]) => e === 'blur').length,
    )
    expect(winRemoveSpy.mock.calls.filter(([e]) => e === 'focus').length).toBe(
      winAddSpy.mock.calls.filter(([e]) => e === 'focus').length,
    )
    expect(docRemoveSpy.mock.calls.filter(([e]) => e === 'visibilitychange').length).toBe(
      docAddSpy.mock.calls.filter(([e]) => e === 'visibilitychange').length,
    )

    // 卸载后再触发恢复事件和推进时间零调用
    await vi.advanceTimersByTimeAsync(15_000)
    window.dispatchEvent(new Event('focus'))
    setDocumentHidden(false)
    await flushPromises()
    expect(fetchAiRunnersMock).toHaveBeenCalledTimes(4)
  })

  it('TodayDates 在 blur 与 hidden 期间零 XHR 脉冲，恢复聚焦补刷且卸载零泄漏', async () => {
    const winAddSpy = vi.spyOn(window, 'addEventListener')
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener')
    const docAddSpy = vi.spyOn(document, 'addEventListener')
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')

    const pinia = createPinia()
    setActiveSession(pinia)
    const wrapper = mount(TodayDates, {
      global: { plugins: [pinia], stubs: { RouterLink: true } },
    })
    await flushPromises()
    expect(fetchRoutinesMock).toHaveBeenCalledTimes(1)

    // 窗口失焦期间 3 分钟零请求
    window.dispatchEvent(new Event('blur'))
    await vi.advanceTimersByTimeAsync(180_000)
    expect(fetchRoutinesMock).toHaveBeenCalledTimes(1)

    // 恢复聚焦立即补刷一次
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(fetchRoutinesMock).toHaveBeenCalledTimes(2)

    // 标签页隐藏期间 3 分钟零请求
    setDocumentHidden(true)
    await vi.advanceTimersByTimeAsync(180_000)
    expect(fetchRoutinesMock).toHaveBeenCalledTimes(2)

    // 恢复可见立即补刷一次
    setDocumentHidden(false)
    await flushPromises()
    expect(fetchRoutinesMock).toHaveBeenCalledTimes(3)

    // 卸载清理全部定时器与监听
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
    expect(winRemoveSpy.mock.calls.filter(([e]) => e === 'blur').length).toBe(
      winAddSpy.mock.calls.filter(([e]) => e === 'blur').length,
    )
    expect(winRemoveSpy.mock.calls.filter(([e]) => e === 'focus').length).toBe(
      winAddSpy.mock.calls.filter(([e]) => e === 'focus').length,
    )
    expect(docRemoveSpy.mock.calls.filter(([e]) => e === 'visibilitychange').length).toBe(
      docAddSpy.mock.calls.filter(([e]) => e === 'visibilitychange').length,
    )

    await vi.advanceTimersByTimeAsync(180_000)
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(fetchRoutinesMock).toHaveBeenCalledTimes(3)
  })

  it('CodexBenefitsPanel 在 blur 与 hidden 期间暂停时钟与轮询，恢复聚焦/可见立即同步且卸载零泄漏', async () => {
    const winAddSpy = vi.spyOn(window, 'addEventListener')
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener')
    const docAddSpy = vi.spyOn(document, 'addEventListener')
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')

    const pinia = createPinia()
    setActiveSession(pinia)
    const wrapper = mount(CodexBenefitsPanel, {
      global: { plugins: [pinia] },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('剩 1 天')
    expect(fetchPreferenceMock).toHaveBeenCalledTimes(1)

    // 失焦后跨越 24 小时：不推进 now，也不触发后台轮询
    window.dispatchEvent(new Event('blur'))
    await vi.advanceTimersByTimeAsync(86_400_000)
    expect(wrapper.text()).toContain('剩 1 天')
    expect(fetchPreferenceMock).toHaveBeenCalledTimes(1)

    // 恢复聚焦后立即同步最新时间
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(wrapper.text()).toContain('今天到期')

    // 隐藏态再跨越 24 小时：不推进 now，也不触发后台轮询
    const callsBeforeHide = fetchPreferenceMock.mock.calls.length
    setDocumentHidden(true)
    await vi.advanceTimersByTimeAsync(86_400_000)
    expect(wrapper.text()).toContain('今天到期')
    expect(fetchPreferenceMock).toHaveBeenCalledTimes(callsBeforeHide)

    // 恢复可见后立即同步最新时间
    setDocumentHidden(false)
    await flushPromises()
    expect(wrapper.text()).toContain('已到期 1 天')

    // 卸载清理全部定时器与监听
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
    expect(winRemoveSpy.mock.calls.filter(([e]) => e === 'blur').length).toBe(
      winAddSpy.mock.calls.filter(([e]) => e === 'blur').length,
    )
    expect(winRemoveSpy.mock.calls.filter(([e]) => e === 'focus').length).toBe(
      winAddSpy.mock.calls.filter(([e]) => e === 'focus').length,
    )
    expect(docRemoveSpy.mock.calls.filter(([e]) => e === 'visibilitychange').length).toBe(
      docAddSpy.mock.calls.filter(([e]) => e === 'visibilitychange').length,
    )
  })

  it('TaskAlarmPicker 在 blur 与 hidden 期间暂停 15s 时钟，恢复聚焦/可见立即同步且卸载零泄漏', async () => {
    const winAddSpy = vi.spyOn(window, 'addEventListener')
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener')
    const docAddSpy = vi.spyOn(document, 'addEventListener')
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')

    const wrapper = mount(TaskAlarmPicker, {
      props: {
        modelValue: '2026-09-08T10:05',
        disabled: false,
      },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('今天 10:05 提醒')
    expect(wrapper.emitted('valid')?.slice(-1)[0]).toEqual([true])

    // 失焦后推进 10 分钟（已超过 10:05），期间不推进 now
    window.dispatchEvent(new Event('blur'))
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(wrapper.text()).toContain('今天 10:05 提醒')

    // 恢复聚焦立即同步时间，立刻识别已过期
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(wrapper.text()).toContain('请选择未来的提醒时间')
    expect(wrapper.emitted('valid')?.slice(-1)[0]).toEqual([false])

    // 更新到未来时间 10:15，测试 hidden 态暂停与可见立即同步
    await wrapper.setProps({ modelValue: '2026-09-08T10:15' })
    expect(wrapper.text()).toContain('今天 10:15 提醒')
    setDocumentHidden(true)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(wrapper.text()).toContain('今天 10:15 提醒')

    setDocumentHidden(false)
    await flushPromises()
    expect(wrapper.text()).toContain('请选择未来的提醒时间')

    // 卸载清理全部定时器与监听
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
    expect(winRemoveSpy.mock.calls.filter(([e]) => e === 'blur').length).toBe(
      winAddSpy.mock.calls.filter(([e]) => e === 'blur').length,
    )
    expect(winRemoveSpy.mock.calls.filter(([e]) => e === 'focus').length).toBe(
      winAddSpy.mock.calls.filter(([e]) => e === 'focus').length,
    )
    expect(docRemoveSpy.mock.calls.filter(([e]) => e === 'visibilitychange').length).toBe(
      docAddSpy.mock.calls.filter(([e]) => e === 'visibilitychange').length,
    )
  })

  it('PolishProgress 在 hidden 态暂停 1s 计时，切回可见立即精准同步秒数且卸载零泄漏', async () => {
    const docAddSpy = vi.spyOn(document, 'addEventListener')
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')

    const wrapper = mount(PolishProgress, {
      props: { message: '正在润色…' },
    })
    expect(wrapper.text()).toContain('已等待 0 秒')

    // 可见态正常每秒递增
    await vi.advanceTimersByTimeAsync(3_000)
    expect(wrapper.text()).toContain('已等待 3 秒')

    // 隐藏态推进 35 秒：不更新 now，避免无意义重渲染
    setDocumentHidden(true)
    await vi.advanceTimersByTimeAsync(35_000)
    expect(wrapper.text()).toContain('已等待 3 秒')

    // 切回可见立即同步 now = Date.now()，秒数 100% 精准
    setDocumentHidden(false)
    await flushPromises()
    expect(wrapper.text()).toContain('已等待 38 秒')
    expect(wrapper.text()).toContain('这次等待较长')

    // 卸载清理定时器与 visibilitychange 监听
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
    expect(docRemoveSpy.mock.calls.filter(([e]) => e === 'visibilitychange').length).toBe(
      docAddSpy.mock.calls.filter(([e]) => e === 'visibilitychange').length,
    )
  })
})
