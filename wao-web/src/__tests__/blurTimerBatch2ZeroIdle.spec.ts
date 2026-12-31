import { defineComponent } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { Doc } from '@/types'
import type { OrcaNeedsYouSnapshot } from '@/utils/desktopHost'
import type { RhythmDashboard, RhythmOccurrence } from '@/api/workdayRhythm'

const fetchRoutinesMock = vi.fn()
const fetchRhythmDashboardMock = vi.fn()
const updateRhythmTimerMock = vi.fn()
const fetchCompanionMock = vi.fn()
const fetchAiResultsMock = vi.fn()

vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {} }),
}))

vi.mock('@/api/personalRoutines', async (original) => ({
  ...(await original<object>()),
  fetchRoutines: (...args: unknown[]) => fetchRoutinesMock(...args),
  saveRoutine: vi.fn(),
  saveHabitLog: vi.fn(),
}))

vi.mock('@/api/importantDates', () => ({
  convertCalendarDate: vi.fn(),
}))

vi.mock('@/api/workdayRhythm', () => ({
  fetchRhythmDashboard: (...args: unknown[]) => fetchRhythmDashboardMock(...args),
  setRhythmOccurrenceCompleted: vi.fn(),
  setRhythmWorkdayStatus: vi.fn(),
  updateRhythmTimer: (...args: unknown[]) => updateRhythmTimerMock(...args),
}))

vi.mock('@/api/noteAiCompanion', () => ({
  fetchCompanion: (...args: unknown[]) => fetchCompanionMock(...args),
  fetchAiResults: (...args: unknown[]) => fetchAiResultsMock(...args),
  actOnArtifact: vi.fn(),
  cancelNoteAi: vi.fn(),
  fetchNoteChat: vi.fn(),
  askNoteChat: vi.fn(),
  companionError: () => '请求失败',
}))

vi.mock('@/api/noteDiscoveries', () => ({
  fetchDiscoveryCurrent: vi.fn().mockResolvedValue({
    discovery: null,
    automationState: 'OFF',
    lastOutcome: null,
    revision: '',
  }),
}))

vi.mock('@/composables/toast', () => ({
  toast: vi.fn(),
}))

vi.mock('@/composables/useAskAiModelPool', () => ({
  useAskAiModelPool: () => ({
    selectedModel: { value: '' },
    options: { value: [] },
    loading: { value: false },
  }),
}))

import CountdownsView from '@/views/CountdownsView.vue'
import HabitsView from '@/views/HabitsView.vue'
import OrcaNeedsYouPicker from '@/components/orca/OrcaNeedsYouPicker.vue'
import QuickNotePopover from '@/components/overlays/QuickNotePopover.vue'
import WorkdayRhythmDailyPanel from '@/components/workday/WorkdayRhythmDailyPanel.vue'
import NoteAiCompanion from '@/components/notes/NoteAiCompanion.vue'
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
      accountId: 'acc-e40',
      member: { id: 'wg', name: '娃哥', initial: '娃', role: '成员', color: '#4358d6' },
    },
  } as never)
}

function makeCountdownOccurrence(overrides: Partial<RhythmOccurrence> = {}): RhythmOccurrence {
  return {
    id: 'occ-timer-1',
    itemId: 'item-timer-1',
    kind: 'HABIT',
    itemType: 'COUNTDOWN',
    title: '番茄专注',
    occurrenceDate: '2026-09-08',
    startTime: '09:00',
    dueTime: '18:00',
    dueNextDay: false,
    status: 'PENDING',
    completedAt: null,
    completionSource: null,
    durationSeconds: 60,
    timerRunning: true,
    timerRemainingSeconds: 10,
    ...overrides,
  } as RhythmOccurrence
}

function makeDashboard(item: RhythmOccurrence): RhythmDashboard {
  return {
    date: '2026-09-08',
    workday: true,
    workdayOverride: null,
    workWeekLabel: '周一至周五',
    completedCount: item.completedAt ? 1 : 0,
    checklist: [item],
  } as RhythmDashboard
}

describe('E40 第 2 批组件/视图失焦与隐藏态定时器零空转加固', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 8, 8, 10, 0, 0))
    vi.clearAllMocks()
    localStorage.clear()
    setDocumentHidden(false)

    fetchRoutinesMock.mockResolvedValue({
      today: '2026-09-08',
      month: '2026-09',
      items: [],
      summaries: [],
      logs: [],
    })

    const running = makeCountdownOccurrence()
    fetchRhythmDashboardMock.mockResolvedValue(makeDashboard(running))
    updateRhythmTimerMock.mockResolvedValue(
      makeCountdownOccurrence({
        timerRunning: false,
        timerRemainingSeconds: 0,
        completedAt: '2026-09-08T10:00:10',
        status: 'ON_TIME',
      }),
    )

    fetchCompanionMock.mockResolvedValue({
      available: true,
      message: '执行器就绪',
      mode: 'AUTO',
      version: 1,
      queued: 0,
      running: 0,
      unread: 0,
    })
    fetchAiResultsMock.mockResolvedValue({
      items: [],
      attempts: [],
      nextCursor: null,
    })
  })

  afterEach(() => {
    setDocumentHidden(false)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('CountdownsView 在 blur 与 hidden 期间零 XHR 脉冲，恢复聚焦节流补刷且卸载零泄漏', async () => {
    const winAddSpy = vi.spyOn(window, 'addEventListener')
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener')
    const docAddSpy = vi.spyOn(document, 'addEventListener')
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')

    const pinia = createPinia()
    setActiveSession(pinia)
    const wrapper = mount(CountdownsView, {
      global: { plugins: [pinia], stubs: { RouterLink: true, RoutineEditor: true } },
    })
    await flushPromises()
    expect(fetchRoutinesMock).toHaveBeenCalledTimes(1)

    // 窗口失焦期间 3 分钟零请求
    window.dispatchEvent(new Event('blur'))
    await vi.advanceTimersByTimeAsync(180_000)
    expect(fetchRoutinesMock).toHaveBeenCalledTimes(1)

    // 恢复聚焦立即补刷一次，短时间重复 focus/visibilitychange 节流去重
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(fetchRoutinesMock).toHaveBeenCalledTimes(2)
    window.dispatchEvent(new Event('focus'))
    setDocumentHidden(false)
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

    // 卸载清理全部定时器与事件监听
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
    setDocumentHidden(false)
    await flushPromises()
    expect(fetchRoutinesMock).toHaveBeenCalledTimes(3)
  })

  it('HabitsView 在 blur 与 hidden 期间零 XHR 脉冲，恢复聚焦节流补刷且卸载零泄漏', async () => {
    const winAddSpy = vi.spyOn(window, 'addEventListener')
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener')
    const docAddSpy = vi.spyOn(document, 'addEventListener')
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')

    const pinia = createPinia()
    setActiveSession(pinia)
    const wrapper = mount(HabitsView, {
      global: {
        plugins: [pinia],
        stubs: { RouterLink: true, RoutineEditor: true, SettingsDialogShell: true },
      },
    })
    await flushPromises()
    expect(fetchRoutinesMock).toHaveBeenCalledTimes(1)

    // 窗口失焦期间 3 分钟零请求
    window.dispatchEvent(new Event('blur'))
    await vi.advanceTimersByTimeAsync(180_000)
    expect(fetchRoutinesMock).toHaveBeenCalledTimes(1)

    // 恢复聚焦立即补刷一次，短时间重复 focus/visibilitychange 节流去重
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(fetchRoutinesMock).toHaveBeenCalledTimes(2)
    window.dispatchEvent(new Event('focus'))
    setDocumentHidden(false)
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

    // 卸载清理全部定时器与事件监听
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
    setDocumentHidden(false)
    await flushPromises()
    expect(fetchRoutinesMock).toHaveBeenCalledTimes(3)
  })

  it('OrcaNeedsYouPicker 在 blur 与 hidden 期间暂停 30s 相对时间时钟，恢复聚焦/可见立即同步且卸载零泄漏', async () => {
    const winAddSpy = vi.spyOn(window, 'addEventListener')
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener')
    const docAddSpy = vi.spyOn(document, 'addEventListener')
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')

    const baseTime = Date.now()
    const snapshot: OrcaNeedsYouSnapshot = {
      online: true,
      count: 1,
      items: [
        {
          uid: 'bot-1:42',
          botId: 'bot-1',
          botName: 'WAO Bot',
          number: 42,
          title: '发布确认',
          questionText: '是否继续？',
          questionGist: '是否继续？',
          lastActivityAt: baseTime,
          decisions: [],
        },
      ],
    } as unknown as OrcaNeedsYouSnapshot

    const wrapper = mount(OrcaNeedsYouPicker, {
      props: {
        getSnapshot: vi.fn().mockResolvedValue(snapshot),
        refresh: vi.fn().mockResolvedValue(snapshot),
        openItem: vi.fn().mockResolvedValue(undefined),
        hide: vi.fn().mockResolvedValue(undefined),
      },
    })
    await flushPromises()
    expect(wrapper.find('.row-age').text()).toBe('刚刚')

    // 失焦后推进 5 分钟：时钟暂停，不触发响应式写入
    window.dispatchEvent(new Event('blur'))
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(wrapper.find('.row-age').text()).toBe('刚刚')

    // 恢复聚焦立即同步相对时间
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(wrapper.find('.row-age').text()).toBe('5 分钟前')

    // 隐藏态再推进 5 分钟：时钟暂停
    setDocumentHidden(true)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(wrapper.find('.row-age').text()).toBe('5 分钟前')

    // 恢复可见立即同步最新相对时间
    setDocumentHidden(false)
    await flushPromises()
    expect(wrapper.find('.row-age').text()).toBe('10 分钟前')

    // 卸载清理全部定时器与事件监听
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

  it('QuickNotePopover 在 blur 与 hidden 期间暂停 80ms 图片重试定时器，恢复聚焦即时同步且卸载零泄漏', async () => {
    const winAddSpy = vi.spyOn(window, 'addEventListener')
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener')
    const docAddSpy = vi.spyOn(document, 'addEventListener')
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')

    let composerReady = false
    const insertImageFilesMock = vi.fn(() => composerReady)
    const ComposerStub = defineComponent({
      name: 'NoteComposer',
      setup(_, { expose }) {
        expose({ insertImageFiles: insertImageFilesMock })
        return {}
      },
      template: '<div class="stub-composer" />',
    })

    const wrapper = mount(QuickNotePopover, {
      props: { open: true },
      global: {
        stubs: {
          Teleport: true,
          NoteComposer: ComposerStub,
        },
      },
    })
    await flushPromises()

    // 失焦后派发图片事件：初始尝试返回 false，启动 80ms 重试定时器
    window.dispatchEvent(new Event('blur'))
    const file = new File(['abc'], 'shot.png', { type: 'image/png' })
    window.dispatchEvent(new CustomEvent('wao-quick-note-image', { detail: file }))
    expect(insertImageFilesMock).toHaveBeenCalledTimes(1)

    // 失焦期间推进 3 秒（超过 25 * 80ms）：定时器早退，零重试且不耗尽重试次数
    await vi.advanceTimersByTimeAsync(3_000)
    expect(insertImageFilesMock).toHaveBeenCalledTimes(1)

    // 编辑器就绪后恢复聚焦：立即补刷一次并清空重试定时器
    composerReady = true
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(insertImageFilesMock).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)

    // 再次模拟隐藏态未就绪队列并直接卸载：验证 hidden 零空转与 unmount 彻底清理定时器与监听
    composerReady = false
    setDocumentHidden(true)
    const file2 = new File(['xyz'], 'shot2.png', { type: 'image/png' })
    window.dispatchEvent(new CustomEvent('wao-quick-note-image', { detail: file2 }))
    expect(insertImageFilesMock).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(insertImageFilesMock).toHaveBeenCalledTimes(3)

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

  it('WorkdayRhythmDailyPanel 在 blur 与 hidden 期间暂停 250ms 倒计时心跳，恢复聚焦即时同步完成态且卸载零泄漏', async () => {
    const winAddSpy = vi.spyOn(window, 'addEventListener')
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener')
    const docAddSpy = vi.spyOn(document, 'addEventListener')
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')

    const wrapper = mount(WorkdayRhythmDailyPanel, {
      props: { date: '2026-09-08' },
    })
    await flushPromises()
    expect(wrapper.find('.timer-value').text()).toBe('00:10')

    // 失焦后推进 5 秒：250ms 定时器早退，不刷新展示也不触发 XHR
    window.dispatchEvent(new Event('blur'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(wrapper.find('.timer-value').text()).toBe('00:10')
    expect(updateRhythmTimerMock).not.toHaveBeenCalled()

    // 恢复聚焦立即同步剩余时间（00:05）
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(wrapper.find('.timer-value').text()).toBe('00:05')
    expect(updateRhythmTimerMock).not.toHaveBeenCalled()

    // 标签页隐藏后推进 10 秒（已到 00:00）：隐藏期间零响应式更新、零完成 XHR
    setDocumentHidden(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(wrapper.find('.timer-value').text()).toBe('00:05')
    expect(updateRhythmTimerMock).not.toHaveBeenCalled()

    // 恢复可见立即同步并触发一次 PAUSE 完成上报，短时间重复 focus 节流不重复触发
    setDocumentHidden(false)
    await flushPromises()
    expect(updateRhythmTimerMock).toHaveBeenCalledTimes(1)
    expect(updateRhythmTimerMock).toHaveBeenCalledWith('occ-timer-1', 'PAUSE')
    expect(wrapper.find('.timer-value').text()).toBe('00:00')

    // 卸载清理全部定时器与事件监听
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

  it('NoteAiCompanion 在 blur 与 hidden 期间零 10s 轮询，恢复聚焦节流补刷且卸载零泄漏', async () => {
    const winAddSpy = vi.spyOn(window, 'addEventListener')
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener')
    const docAddSpy = vi.spyOn(document, 'addEventListener')
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')

    const pinia = createPinia()
    setActiveSession(pinia)
    const doc = {
      id: 'n-e40',
      title: '测试小记',
      author: 'wg',
      rev: 1,
      blocks: [],
      links: [],
      kbId: 'kb-notes',
    } as unknown as Doc

    const wrapper = mount(NoteAiCompanion, {
      props: { notes: [doc], activeId: 'n-e40', blocked: false },
      global: {
        plugins: [pinia],
        stubs: {
          NoteDiscoveryInline: true,
          NoteDiscoveryPreference: true,
          AskAiModelPicker: true,
        },
      },
    })
    await flushPromises()
    expect(fetchCompanionMock).toHaveBeenCalledTimes(1)

    // 活跃态 10s 正常轮询一次
    await vi.advanceTimersByTimeAsync(10_000)
    await flushPromises()
    expect(fetchCompanionMock).toHaveBeenCalledTimes(2)

    // 窗口失焦期间 30s 零轮询
    window.dispatchEvent(new Event('blur'))
    await vi.advanceTimersByTimeAsync(30_000)
    await flushPromises()
    expect(fetchCompanionMock).toHaveBeenCalledTimes(2)

    // 恢复聚焦立即补刷一次，短时间重复 focus/visibilitychange 节流去重
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(fetchCompanionMock).toHaveBeenCalledTimes(3)
    window.dispatchEvent(new Event('focus'))
    setDocumentHidden(false)
    await flushPromises()
    expect(fetchCompanionMock).toHaveBeenCalledTimes(3)

    // 标签页隐藏期间 30s 零轮询
    setDocumentHidden(true)
    await vi.advanceTimersByTimeAsync(30_000)
    await flushPromises()
    expect(fetchCompanionMock).toHaveBeenCalledTimes(3)

    // 恢复可见立即补刷一次
    setDocumentHidden(false)
    await flushPromises()
    expect(fetchCompanionMock).toHaveBeenCalledTimes(4)

    // 卸载清理全部定时器与事件监听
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

    await vi.advanceTimersByTimeAsync(30_000)
    window.dispatchEvent(new Event('focus'))
    setDocumentHidden(false)
    await flushPromises()
    expect(fetchCompanionMock).toHaveBeenCalledTimes(4)
  })
})
