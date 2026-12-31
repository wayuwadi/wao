import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, provide, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'

const apiDocPresenceMock = vi.fn()
const apiLeaveDocMock = vi.fn()

vi.mock('@/api/board', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/board')>()),
  apiDocPresence: (...args: unknown[]) => apiDocPresenceMock(...args),
  apiLeaveDoc: (...args: unknown[]) => apiLeaveDocMock(...args),
  fetchVault: vi.fn(async () => []),
  apiPutTask: vi.fn(),
}))

vi.mock('@/api/agenda', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/agenda')>()),
  fetchAgenda: vi.fn(async () => []),
  fetchFeeds: vi.fn(async () => []),
  fetchFeed: vi.fn(async () => null),
  changeAgenda: vi.fn(),
}))

vi.mock('@/api/workdayRhythm', () => ({
  fetchWorkdayRhythm: vi.fn(async () => ({ blocks: [] })),
}))

vi.mock('@/api/caldav', () => ({
  fetchCaldavAccounts: vi.fn(async () => []),
  fetchCaldavEvents: vi.fn(async () => []),
}))

vi.mock('@/api/workSchedule', () => ({
  fetchAlternateWorkWeek: vi.fn(async (today: string) => ({
    enabled: false,
    anchorWeek: today,
    anchorType: 'small',
  })),
  saveAlternateWorkWeek: vi.fn(async (value: unknown) => value),
}))

vi.mock('@/api/holiday', () => ({
  fetchHolidayEvents: vi.fn(async () => ({ events: [], years: [] })),
  fetchHolidaySettings: vi.fn(async () => ({
    selectedInternationalCategories: [],
    availableInternationalCategories: [],
    reminderChannelAvailable: false,
    reminderChannelHint: '',
  })),
  saveHolidaySettings: vi.fn(),
  saveHolidayReminder: vi.fn(),
}))

vi.mock('@/api/importantDates', () => ({
  fetchFamilyImportantDates: vi.fn(async () => ({
    items: [],
    events: [],
    reminderChannelAvailable: false,
    reminderChannelHint: '',
    groupChannelAvailable: false,
    groupChannelHint: '',
  })),
  createFamilyImportantDate: vi.fn(),
  updateFamilyImportantDate: vi.fn(),
  deleteFamilyImportantDate: vi.fn(),
  convertCalendarDate: vi.fn(),
}))

vi.mock('@/api/system', () => ({
  fetchFeishuChats: vi.fn(async () => []),
}))

vi.mock('@/api/attendance', () => ({
  fetchAttendance: vi.fn(async () => ({ records: [] })),
  syncAttendance: vi.fn(),
  saveAttendanceConfig: vi.fn(),
  saveAttendanceDay: vi.fn(),
  clearAttendanceDay: vi.fn(),
}))

import * as presenceApi from '@/api/presence'
import type { AuthSession } from '@/api/auth'
import { useDocPresence } from '@/composables/docPresence'
import { pageVisibleKey } from '@/composables/pageVisibility'
import { useDataStore } from '@/stores/data'
import { usePresence } from '@/stores/presence'
import { useSessionStore } from '@/stores/session'
import CalendarView from '@/views/CalendarView.vue'

function setDocumentHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: hidden ? 'hidden' : 'visible',
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('E41 底层在线心跳与轮询失焦/隐藏态零脉冲加固', () => {
  let stopPresence: (() => void) | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 8, 8, 10, 0, 0))
    vi.clearAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    setDocumentHidden(false)

    apiDocPresenceMock.mockResolvedValue({ peers: [], rev: 3 })
    apiLeaveDocMock.mockResolvedValue(undefined)
  })

  afterEach(() => {
    stopPresence?.()
    stopPresence = undefined
    delete window.waoDesktopIdleSeconds
    delete (window as unknown as Record<string, unknown>).waoDesktop
    setDocumentHidden(false)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('docPresence 在 blur 与 hidden 期间零心跳请求，恢复聚焦/可见立即补发且卸载零泄漏', async () => {
    const winAddSpy = vi.spyOn(window, 'addEventListener')
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener')
    const docAddSpy = vi.spyOn(document, 'addEventListener')
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')

    const pinia = createPinia()
    setActivePinia(pinia)
    const data = useDataStore()
    data.apiLive = true
    const visible = ref(true)
    const docId = ref<string | null>('doc-e41')
    const timersBefore = vi.getTimerCount()
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')
    winAddSpy.mockClear()
    winRemoveSpy.mockClear()
    docAddSpy.mockClear()
    docRemoveSpy.mockClear()

    const Reader = defineComponent({
      setup() {
        useDocPresence(docId)
        return () => null
      },
    })

    const wrapper = mount(
      defineComponent({
        components: { Reader },
        setup() {
          provide(pageVisibleKey, visible)
        },
        template: '<Reader />',
      }),
      { global: { plugins: [pinia] } },
    )
    await flushPromises()
    expect(apiDocPresenceMock).toHaveBeenCalledTimes(1)

    // 活跃态每 5s 正常心跳一次
    await vi.advanceTimersByTimeAsync(5_000)
    expect(apiDocPresenceMock).toHaveBeenCalledTimes(2)

    // 窗口失焦期间（30s）零心跳请求
    window.dispatchEvent(new Event('blur'))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(apiDocPresenceMock).toHaveBeenCalledTimes(2)

    // 恢复聚焦立即补发一次心跳
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(apiDocPresenceMock).toHaveBeenCalledTimes(3)

    // 标签页隐藏期间（30s）零心跳请求
    setDocumentHidden(true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(apiDocPresenceMock).toHaveBeenCalledTimes(3)

    // 恢复可见立即补发一次心跳
    setDocumentHidden(false)
    await flushPromises()
    expect(apiDocPresenceMock).toHaveBeenCalledTimes(4)

    // 卸载彻底清理监听与定时器
    const clearBefore = clearIntervalSpy.mock.calls.length
    wrapper.unmount()
    expect(clearIntervalSpy.mock.calls.length).toBe(clearBefore + 1)
    expect(vi.getTimerCount()).toBeLessThanOrEqual(timersBefore)
    expect(winRemoveSpy.mock.calls.filter(([e]) => e === 'blur').length).toBe(
      winAddSpy.mock.calls.filter(([e]) => e === 'blur').length,
    )
    expect(winRemoveSpy.mock.calls.filter(([e]) => e === 'focus').length).toBe(
      winAddSpy.mock.calls.filter(([e]) => e === 'focus').length,
    )
    expect(docRemoveSpy.mock.calls.filter(([e]) => e === 'visibilitychange').length).toBe(
      docAddSpy.mock.calls.filter(([e]) => e === 'visibilitychange').length,
    )

    // 卸载后再触发恢复事件或推进时间零心跳
    await vi.advanceTimersByTimeAsync(30_000)
    window.dispatchEvent(new Event('focus'))
    setDocumentHidden(false)
    await flushPromises()
    expect(apiDocPresenceMock).toHaveBeenCalledTimes(4)
  })

  it('presence store 5s 轮询在 blur 与 hidden 期间零 XHR 脉冲与零重算，恢复聚焦/可见立即同步且销毁零泄漏', async () => {
    const winAddSpy = vi.spyOn(window, 'addEventListener')
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener')
    const docAddSpy = vi.spyOn(document, 'addEventListener')
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')

    const pinia = createPinia()
    setActivePinia(pinia)
    useSessionStore().account = { accountId: 'acc-e41', member: { id: 'wg' } } as AuthSession

    const fullPolicy = { mode: 'FULL', revision: 'r1' } as const
    const readPresenceSpy = vi.spyOn(presenceApi, 'readPresence').mockResolvedValue(fullPolicy)
    const reportPresenceSpy = vi.spyOn(presenceApi, 'reportPresence').mockResolvedValue(fullPolicy)
    vi.spyOn(presenceApi, 'reportPresenceOffline').mockResolvedValue(undefined)
    const idleReadSpy = vi.fn().mockResolvedValue(10)
    window.waoDesktopIdleSeconds = idleReadSpy

    const store = usePresence()
    const timersBefore = vi.getTimerCount()
    const clearIntervalSpy = vi.spyOn(window, 'clearInterval')
    winAddSpy.mockClear()
    winRemoveSpy.mockClear()
    docAddSpy.mockClear()
    docRemoveSpy.mockClear()
    stopPresence = store.start()
    await flushPromises()
    expect(readPresenceSpy).toHaveBeenCalledTimes(1)
    expect(reportPresenceSpy).toHaveBeenCalledTimes(1)
    expect(idleReadSpy).toHaveBeenCalledTimes(1)

    // 窗口失焦期间 2 分钟：跳过 5s 轮询与 idle 重算，零 XHR 脉冲
    window.dispatchEvent(new Event('blur'))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(reportPresenceSpy).toHaveBeenCalledTimes(1)
    expect(idleReadSpy).toHaveBeenCalledTimes(1)

    // 恢复聚焦立即触发一次同步
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(reportPresenceSpy).toHaveBeenCalledTimes(2)
    expect(idleReadSpy).toHaveBeenCalledTimes(2)

    // 标签页隐藏期间 30s（45s 离线阈值内）：跳过 5s 轮询与重算，零 XHR 脉冲
    setDocumentHidden(true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(reportPresenceSpy).toHaveBeenCalledTimes(2)
    expect(idleReadSpy).toHaveBeenCalledTimes(2)

    // 恢复可见立即触发一次同步
    setDocumentHidden(false)
    await flushPromises()
    expect(reportPresenceSpy).toHaveBeenCalledTimes(3)
    expect(idleReadSpy).toHaveBeenCalledTimes(3)

    // 停止/销毁彻底清理监听与定时器
    const clearBefore = clearIntervalSpy.mock.calls.length
    stopPresence()
    stopPresence = undefined
    expect(clearIntervalSpy.mock.calls.length).toBe(clearBefore + 1)
    expect(vi.getTimerCount()).toBeLessThanOrEqual(timersBefore)
    expect(winRemoveSpy.mock.calls.filter(([e]) => e === 'blur').length).toBe(
      winAddSpy.mock.calls.filter(([e]) => e === 'blur').length,
    )
    expect(winRemoveSpy.mock.calls.filter(([e]) => e === 'focus').length).toBe(
      winAddSpy.mock.calls.filter(([e]) => e === 'focus').length,
    )
    expect(docRemoveSpy.mock.calls.filter(([e]) => e === 'visibilitychange').length).toBe(
      docAddSpy.mock.calls.filter(([e]) => e === 'visibilitychange').length,
    )

    // 销毁后再推进时间或切回焦点零请求
    await vi.advanceTimersByTimeAsync(60_000)
    window.dispatchEvent(new Event('focus'))
    setDocumentHidden(false)
    await flushPromises()
    expect(reportPresenceSpy).toHaveBeenCalledTimes(3)
    expect(idleReadSpy).toHaveBeenCalledTimes(3)
  })

  it('CalendarView nowTimer 在 blur 与 hidden 期间暂停时钟更新，恢复聚焦/可见立即校正且卸载零泄漏', async () => {
    const winAddSpy = vi.spyOn(window, 'addEventListener')
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener')
    const docAddSpy = vi.spyOn(document, 'addEventListener')
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')

    const pinia = createPinia()
    setActivePinia(pinia)
    const data = useDataStore()
    data.today = '2026-09-08'
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
    })
    await router.push('/calendar?view=day&date=2026-09-08')
    await router.isReady()

    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')
    winAddSpy.mockClear()
    winRemoveSpy.mockClear()
    docAddSpy.mockClear()
    docRemoveSpy.mockClear()

    const wrapper = mount(CalendarView, {
      global: {
        plugins: [pinia, router],
        stubs: {
          WeatherPanel: true,
          AttendancePanel: true,
        },
      },
    })
    await flushPromises()

    const readNowLineTop = () => wrapper.find('.now-line').attributes('style') ?? ''
    const initialTop = readNowLineTop()
    expect(initialTop).toContain('top:')

    // 活跃态推进 2 分钟，now-line 正常前进
    await vi.advanceTimersByTimeAsync(120_000)
    await flushPromises()
    const activeTop = readNowLineTop()
    expect(activeTop).not.toBe(initialTop)

    // 窗口失焦推进 10 分钟：nowTimer 跳过更新，now-line 保持不动
    window.dispatchEvent(new Event('blur'))
    await vi.advanceTimersByTimeAsync(600_000)
    await flushPromises()
    expect(readNowLineTop()).toBe(activeTop)

    // 恢复聚焦立即校正 nowClock
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    const afterFocusTop = readNowLineTop()
    expect(afterFocusTop).not.toBe(activeTop)

    // 标签页隐藏推进 10 分钟：nowTimer 跳过更新
    setDocumentHidden(true)
    await vi.advanceTimersByTimeAsync(600_000)
    await flushPromises()
    expect(readNowLineTop()).toBe(afterFocusTop)

    // 恢复可见立即校正 nowClock
    setDocumentHidden(false)
    await flushPromises()
    const afterVisibleTop = readNowLineTop()
    expect(afterVisibleTop).not.toBe(afterFocusTop)

    // 卸载清理 blur/focus/visibilitychange 监听与定时器
    const blurHandlers = winAddSpy.mock.calls.filter(([e]) => e === 'blur').map(([, fn]) => fn)
    const focusHandlers = winAddSpy.mock.calls.filter(([e]) => e === 'focus').map(([, fn]) => fn)
    const clearCallsBeforeUnmount = clearIntervalSpy.mock.calls.length
    wrapper.unmount()
    const removedBlurHandlers = winRemoveSpy.mock.calls.filter(([e]) => e === 'blur').map(([, fn]) => fn)
    const removedFocusHandlers = winRemoveSpy.mock.calls.filter(([e]) => e === 'focus').map(([, fn]) => fn)
    const removedVisHandlers = docRemoveSpy.mock.calls
      .filter(([e]) => e === 'visibilitychange')
      .map(([, fn]) => fn)
    expect(removedBlurHandlers).toEqual(expect.arrayContaining(blurHandlers))
    expect(removedFocusHandlers).toEqual(expect.arrayContaining(focusHandlers))
    expect(blurHandlers.length).toBeGreaterThanOrEqual(1)
    expect(focusHandlers.length).toBeGreaterThanOrEqual(1)
    expect(removedVisHandlers.length).toBeGreaterThanOrEqual(1)
    expect(clearIntervalSpy.mock.calls.length).toBeGreaterThan(clearCallsBeforeUnmount)
  })
})
