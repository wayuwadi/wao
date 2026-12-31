import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, defineComponent } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { syncCurrentDay, useCurrentDay, useNow } from '@/composables/now'
import { resetAutoEvolveStateForTest, useAutoEvolve } from '@/composables/useAutoEvolve'
import { createNativeTypingPoller, TYPING_NATIVE_POLL_MS } from '@/utils/chatTyping'
import type { TypingMember } from '@/api/conversations'

vi.mock('@/api/autoEvolve', () => ({
  fetchAutoEvolveCurrent: vi.fn().mockResolvedValue({
    active: null,
    recent: [],
    quotaHint: {},
    orcaOnline: false,
  }),
  fetchAutoEvolveRuns: vi.fn().mockResolvedValue([]),
  startAutoEvolveRun: vi.fn(),
  stopAutoEvolveRun: vi.fn(),
}))

vi.mock('@/api/conversationEvents', () => ({
  connectConversationEvents: vi.fn(() => () => undefined),
}))

function setDocumentHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: hidden ? 'hidden' : 'visible',
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('E73 后台隐藏态零空转收官：now.ts / useAutoEvolve.ts / chatTyping.ts', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 31, 10, 0, 0))
    setDocumentHidden(false)
    resetAutoEvolveStateForTest()
  })

  afterEach(() => {
    resetAutoEvolveStateForTest()
    setDocumentHidden(false)
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('useAutoEvolve.ts: hidden 暂停 15s 定时器（0 周期回调），visible 立即同步并续跑，卸载后监听与定时器归零', () => {
    const addDocSpy = vi.spyOn(document, 'addEventListener')
    const removeDocSpy = vi.spyOn(document, 'removeEventListener')
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')

    const scope = effectScope()
    const ae = scope.run(() => useAutoEvolve())!
    ae.modalOpen.value = true

    expect(addDocSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    expect(setIntervalSpy).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(1)

    const beforeHiddenMs = ae.nowMs.value

    // 切入 hidden：立即 clearInterval，推进 5 分钟 0 周期回调
    clearIntervalSpy.mockClear()
    setDocumentHidden(true)
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)

    vi.advanceTimersByTime(5 * 60_000)
    expect(ae.nowMs.value).toBe(beforeHiddenMs)

    // 切回 visible：立刻同步 nowMs 并恢复 15s 定时器
    setIntervalSpy.mockClear()
    setDocumentHidden(false)
    expect(ae.nowMs.value).toBe(beforeHiddenMs + 5 * 60_000)
    expect(setIntervalSpy).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(1)

    vi.advanceTimersByTime(15_000)
    expect(ae.nowMs.value).toBe(beforeHiddenMs + 5 * 60_000 + 15_000)

    // 卸载 scope：移除 visibilitychange 监听并 clearInterval，后续可见性切换不重启
    removeDocSpy.mockClear()
    clearIntervalSpy.mockClear()
    scope.stop()
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)
    expect(removeDocSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    expect(vi.getTimerCount()).toBe(0)

    setIntervalSpy.mockClear()
    setDocumentHidden(true)
    setDocumentHidden(false)
    expect(setIntervalSpy).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('chatTyping.ts createNativeTypingPoller: hidden 立即停止轮询（0 周期回调），visible 立刻同步重启，stop 后监听与定时器归零', async () => {
    const addDocSpy = vi.spyOn(document, 'addEventListener')
    const removeDocSpy = vi.spyOn(document, 'removeEventListener')
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')

    let active = true
    const results: TypingMember[][] = []
    const fetchMock = vi
      .fn<() => Promise<TypingMember[]>>()
      .mockResolvedValue([{ memberId: 'bob', memberName: '娃弟', expiresAt: Date.now() + 6000 }])

    const poller = createNativeTypingPoller({
      enabled: () => active,
      fetch: fetchMock,
      onResult: (typers) => results.push(typers),
    })

    poller.sync()
    await flushPromises()
    expect(poller.isRunning()).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(results).toHaveLength(1)
    expect(addDocSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    expect(vi.getTimerCount()).toBe(1)

    // 切入 hidden：自动 clearInterval，推进 30 秒 0 次回调、0 次 fetch
    clearIntervalSpy.mockClear()
    setDocumentHidden(true)
    expect(poller.isRunning()).toBe(false)
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)

    vi.advanceTimersByTime(TYPING_NATIVE_POLL_MS * 15)
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // 切回 visible：立即触发一次拉取并重启周期轮询
    setDocumentHidden(false)
    await flushPromises()
    expect(poller.isRunning()).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(1)

    vi.advanceTimersByTime(TYPING_NATIVE_POLL_MS)
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(3)

    // stop() 后移除监听并清空定时器，后续 visibilitychange 不再重启
    removeDocSpy.mockClear()
    clearIntervalSpy.mockClear()
    poller.stop()
    expect(poller.isRunning()).toBe(false)
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)
    expect(removeDocSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    expect(vi.getTimerCount()).toBe(0)

    setDocumentHidden(true)
    setDocumentHidden(false)
    await flushPromises()
    expect(poller.isRunning()).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(3)

    // enabled 变为 false 时不启动定时器
    active = false
    poller.sync()
    expect(poller.isRunning()).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('now.ts useNow: hidden/blur 态清除定时器（0 周期回调），恢复可见立即对时，卸载后定时器与监听归零', () => {
    const addDocSpy = vi.spyOn(document, 'addEventListener')
    const removeDocSpy = vi.spyOn(document, 'removeEventListener')
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')

    let exposedNow!: ReturnType<typeof useNow>
    const Host = defineComponent({
      setup() {
        exposedNow = useNow(30_000)
        return () => null
      },
    })

    const wrapper = mount(Host)
    const initialMs = exposedNow.value.getTime()
    expect(addDocSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    expect(vi.getTimerCount()).toBe(1)

    // 隐藏态：清除 interval，推进 5 分钟 0 回调、时间不推进
    clearIntervalSpy.mockClear()
    setDocumentHidden(true)
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(5 * 60_000)
    expect(exposedNow.value.getTime()).toBe(initialMs)

    // 切回可见：立刻对时并恢复周期
    setDocumentHidden(false)
    expect(exposedNow.value.getTime()).toBe(initialMs + 5 * 60_000)
    expect(vi.getTimerCount()).toBe(1)

    vi.advanceTimersByTime(30_000)
    expect(exposedNow.value.getTime()).toBe(initialMs + 5 * 60_000 + 30_000)

    // 卸载后彻底清理 interval 与 visibilitychange 监听
    removeDocSpy.mockClear()
    clearIntervalSpy.mockClear()
    wrapper.unmount()
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)
    expect(removeDocSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('now.ts: hidden 态停止 60s fallbackTimer（推进 10 分钟 0 周期回调），切回 visible/focus/pageshow 立即同步并恢复', () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')

    const day = useCurrentDay()
    expect(day.value).toBe('2026-12-31')
    expect(setIntervalSpy).toHaveBeenCalledTimes(1)
    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 60_000)

    // 切入 hidden：立刻清除 60s fallbackTimer
    clearIntervalSpy.mockClear()
    setIntervalSpy.mockClear()
    setDocumentHidden(true)
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)

    // 推进 10 分钟（未跨午夜）：0 次 setInterval 周期触发，也未重挂 fallbackTimer
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    setTimeoutSpy.mockClear()
    vi.advanceTimersByTime(10 * 60_000)
    expect(setTimeoutSpy).not.toHaveBeenCalled()
    expect(setIntervalSpy).not.toHaveBeenCalled()

    // 即使在 hidden 态被外部调用 syncCurrentDay，也不会重挂 fallbackTimer
    syncCurrentDay()
    expect(setIntervalSpy).not.toHaveBeenCalled()

    // 模拟跨日后切回 visible：立刻同步自然日并重新挂起 fallbackTimer
    vi.setSystemTime(new Date(2027, 0, 1, 9, 0, 0))
    setDocumentHidden(false)
    expect(day.value).toBe('2027-01-01')
    expect(setIntervalSpy).toHaveBeenCalledTimes(1)
    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 60_000)

    // focus / pageshow 唤醒同样立即同步
    vi.setSystemTime(new Date(2027, 0, 2, 8, 0, 0))
    window.dispatchEvent(new Event('focus'))
    expect(day.value).toBe('2027-01-02')

    vi.setSystemTime(new Date(2027, 0, 3, 8, 0, 0))
    window.dispatchEvent(new Event('pageshow'))
    expect(day.value).toBe('2027-01-03')
  })
})
