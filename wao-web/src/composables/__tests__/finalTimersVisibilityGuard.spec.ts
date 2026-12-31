import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { useAiModelCatalog } from '@/composables/aiModelCatalog'
import { useNoteDiscoveries } from '@/composables/useNoteDiscoveries'
import { reauthenticateWithFeishu } from '@/utils/reauthPopup'
import { startDrawingDetach } from '@/components/drawings/detachDrawing'
import { fetchCodexModels } from '@/api/codexModels'
import { fetchDiscoveryCurrent } from '@/api/noteDiscoveries'
import { getFeishuAuthorizationUrl } from '@/api/feishu'

vi.mock('@/api/codexModels', () => ({
  fetchCodexModels: vi.fn(),
}))

vi.mock('@/api/noteDiscoveries', () => ({
  fetchDiscoveryCurrent: vi.fn(),
  discoveryHttpStatus: (error: { status?: number; response?: { status?: number } }) =>
    error?.status ?? error?.response?.status,
}))

vi.mock('@/api/feishu', () => ({
  getFeishuAuthorizationUrl: vi.fn(),
}))

function setDocumentHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: hidden ? 'hidden' : 'visible',
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

function makeMockPopup() {
  return {
    closed: false,
    document: { title: '', body: { textContent: '' } },
    sessionStorage: { setItem: vi.fn() },
    location: { replace: vi.fn() },
    close: vi.fn(),
  }
}

describe('E84 残余轮询与弹窗句柄隐藏态零空转收官', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-31T10:00:00Z'))
    vi.clearAllMocks()
    setDocumentHidden(false)
    vi.mocked(fetchCodexModels).mockResolvedValue({
      defaultModel: 'gpt-6-astra',
      defaultReasoningEffort: 'medium',
      models: [{ id: 'gpt-6-astra', label: 'GPT-6 Astra', reasoningEfforts: ['medium', 'high'] }],
    } as never)
    vi.mocked(fetchDiscoveryCurrent).mockResolvedValue({
      discovery: null,
      automationState: 'READY',
      lastOutcome: null,
      revision: '1',
    })
    vi.mocked(getFeishuAuthorizationUrl).mockResolvedValue(
      'https://example.invalid/oauth?state=e84-state-1',
    )
  })

  afterEach(() => {
    setDocumentHidden(false)
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.restoreAllMocks()
    delete (window as { waoDesktop?: unknown }).waoDesktop
  })

  it('aiModelCatalog: hidden 暂停周期轮询（0 回调），visible 立刻校正并续跑，卸载后移除监听并清空定时器', async () => {
    const docAddSpy = vi.spyOn(document, 'addEventListener')
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')

    const Host = defineComponent({
      setup() {
        const draft = ref({ model: 'gpt-6-astra', reasoningEffort: 'medium' })
        useAiModelCatalog(draft)
        return () => null
      },
    })

    const wrapper = mount(Host)
    await flushPromises()
    expect(fetchCodexModels).toHaveBeenCalledTimes(1)
    expect(docAddSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    expect(vi.getTimerCount()).toBe(1)

    // 切入 hidden：立即 clearInterval，推进 5 分钟 0 周期回调
    clearIntervalSpy.mockClear()
    setDocumentHidden(true)
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)

    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(fetchCodexModels).toHaveBeenCalledTimes(1)

    // 切回 visible：立刻校正拉取一次并重启 60s 定时器
    setDocumentHidden(false)
    await flushPromises()
    expect(fetchCodexModels).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(1)

    await vi.advanceTimersByTimeAsync(60_000)
    await flushPromises()
    expect(fetchCodexModels).toHaveBeenCalledTimes(3)

    // 卸载后彻底移除监听并清空定时器，后续可见性变化不再触发
    docRemoveSpy.mockClear()
    clearIntervalSpy.mockClear()
    wrapper.unmount()
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)
    expect(docRemoveSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    expect(vi.getTimerCount()).toBe(0)

    setDocumentHidden(true)
    setDocumentHidden(false)
    await vi.advanceTimersByTimeAsync(120_000)
    await flushPromises()
    expect(fetchCodexModels).toHaveBeenCalledTimes(3)
  })

  it('useNoteDiscoveries: hidden 暂停周期轮询（0 回调），visible 立刻校正并续跑，卸载后移除监听并清空定时器', async () => {
    const docAddSpy = vi.spyOn(document, 'addEventListener')
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')

    const Host = defineComponent({
      setup() {
        useNoteDiscoveries(
          () => 'member-e84',
          () => true,
          () => true,
        )
        return () => null
      },
    })

    const wrapper = mount(Host)
    await flushPromises()
    expect(fetchDiscoveryCurrent).toHaveBeenCalledTimes(1)
    expect(docAddSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    expect(vi.getTimerCount()).toBe(1)

    // 切入 hidden：立即 clearInterval，推进 5 分钟 0 周期回调
    clearIntervalSpy.mockClear()
    setDocumentHidden(true)
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)

    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(fetchDiscoveryCurrent).toHaveBeenCalledTimes(1)

    // 切回 visible：立刻校正拉取一次并重启 60s 定时器
    setDocumentHidden(false)
    await flushPromises()
    expect(fetchDiscoveryCurrent).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(1)

    await vi.advanceTimersByTimeAsync(60_000)
    await flushPromises()
    expect(fetchDiscoveryCurrent).toHaveBeenCalledTimes(3)

    // 卸载后移除监听并清空定时器
    docRemoveSpy.mockClear()
    clearIntervalSpy.mockClear()
    wrapper.unmount()
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)
    expect(docRemoveSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    expect(vi.getTimerCount()).toBe(0)

    setDocumentHidden(true)
    setDocumentHidden(false)
    await vi.advanceTimersByTimeAsync(120_000)
    await flushPromises()
    expect(fetchDiscoveryCurrent).toHaveBeenCalledTimes(3)
  })

  it('reauthPopup: hidden 暂停关闭态轮询，重复唤起先清理前一次轮询与监听，完成/关闭/超时均零残留', async () => {
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener')
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')

    const popup1 = makeMockPopup()
    const popup2 = makeMockPopup()
    vi.spyOn(window, 'open')
      .mockReturnValueOnce(popup1 as unknown as Window)
      .mockReturnValueOnce(popup2 as unknown as Window)
    vi.mocked(getFeishuAuthorizationUrl)
      .mockResolvedValueOnce('https://example.invalid/oauth?state=e84-s1')
      .mockResolvedValueOnce('https://example.invalid/oauth?state=e84-s2')

    const req1 = reauthenticateWithFeishu()
    const req1Reject = expect(req1).rejects.toThrow('已关闭')
    await flushPromises()
    expect(popup1.location.replace).toHaveBeenCalledOnce()
    // 1 个 500ms watch interval + 1 个 deadline timeout
    expect(vi.getTimerCount()).toBe(2)

    // 切入 hidden：暂停 500ms watch interval，仅保留 deadline timeout
    setDocumentHidden(true)
    expect(vi.getTimerCount()).toBe(1)

    // 切回 visible：恢复 500ms watch interval
    setDocumentHidden(false)
    expect(vi.getTimerCount()).toBe(2)

    // 重复唤起第 2 次：应立即清理第 1 次的 interval/timeout/message 监听并关闭 popup1，不叠加轮询
    clearIntervalSpy.mockClear()
    clearTimeoutSpy.mockClear()
    winRemoveSpy.mockClear()
    docRemoveSpy.mockClear()
    const req2 = reauthenticateWithFeishu()
    await req1Reject
    await flushPromises()
    expect(popup1.close).toHaveBeenCalled()
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1)
    expect(winRemoveSpy).toHaveBeenCalledWith('message', expect.any(Function))
    expect(docRemoveSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    // 仅存在第 2 次唤起的 2 个定时器（绝不叠加为 4 个）
    expect(vi.getTimerCount()).toBe(2)

    // 弹窗关闭后统一清理全部定时器与监听
    clearIntervalSpy.mockClear()
    clearTimeoutSpy.mockClear()
    winRemoveSpy.mockClear()
    docRemoveSpy.mockClear()
    popup2.closed = true
    const req2Reject = expect(req2).rejects.toThrow('已关闭')
    await vi.advanceTimersByTimeAsync(500)
    await req2Reject
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1)
    expect(winRemoveSpy).toHaveBeenCalledWith('message', expect.any(Function))
    expect(docRemoveSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reauthPopup: 超时分支同样完整清理 interval、timeout 与 message 监听', async () => {
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener')
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')

    const popup = makeMockPopup()
    vi.spyOn(window, 'open').mockReturnValueOnce(popup as unknown as Window)
    vi.mocked(getFeishuAuthorizationUrl).mockResolvedValueOnce(
      'https://example.invalid/oauth?state=e84-timeout',
    )

    const req = reauthenticateWithFeishu()
    const reqReject = expect(req).rejects.toThrow('已过期')
    await flushPromises()
    expect(vi.getTimerCount()).toBe(2)

    clearIntervalSpy.mockClear()
    clearTimeoutSpy.mockClear()
    winRemoveSpy.mockClear()
    // 默认过期窗口为 10 分钟
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 100)
    await reqReject
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1)
    expect(winRemoveSpy).toHaveBeenCalledWith('message', expect.any(Function))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('detachDrawing: 跟踪 suppressTimer 并在二次触发或取消/点击时立即 clearTimeout 且移除临时 click 监听', () => {
    ;(window as { waoDesktop?: unknown }).waoDesktop = { drawingWindow: {} }
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')

    const button = document.createElement('button')
    let capturedPointer: number | null = null
    button.setPointerCapture = vi.fn((id: number) => {
      capturedPointer = id
    })
    button.hasPointerCapture = vi.fn((id: number) => capturedPointer === id)
    button.releasePointerCapture = vi.fn((id: number) => {
      if (capturedPointer === id) capturedPointer = null
    })
    const removeClickSpy = vi.spyOn(button, 'removeEventListener')
    document.body.appendChild(button)

    const detach = vi.fn()
    const makePointerEvent = (type: string, props: { pointerId: number; clientX: number; clientY: number }) => {
      const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent
      Object.defineProperties(ev, {
        button: { value: 0 },
        ctrlKey: { value: false },
        pointerType: { value: 'mouse' },
        pointerId: { value: props.pointerId },
        clientX: { value: props.clientX },
        clientY: { value: props.clientY },
        currentTarget: { value: button },
      })
      return ev
    }

    // 第 1 次拖拽到窗口外并抬起：注册 suppress click 与 suppressTimer
    startDrawingDetach(makePointerEvent('pointerdown', { pointerId: 1, clientX: 100, clientY: 100 }), detach)
    window.dispatchEvent(makePointerEvent('pointerup', { pointerId: 1, clientX: 100, clientY: 200 }))
    expect(detach).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(1)

    // 在 0ms suppressTimer 尚未触发前二次调用 startDrawingDetach：应立即 clearTimeout 并移除临时 click 监听
    clearTimeoutSpy.mockClear()
    removeClickSpy.mockClear()
    startDrawingDetach(makePointerEvent('pointerdown', { pointerId: 2, clientX: 100, clientY: 100 }), detach)
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1)
    expect(removeClickSpy).toHaveBeenCalledWith('click', expect.any(Function), true)
    expect(vi.getTimerCount()).toBe(0)

    // 中途按 Escape 取消：释放捕获、清理属性且无残留定时器
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(capturedPointer).toBeNull()
    expect(button.hasAttribute('data-detaching')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)

    // 验证点击在 timeout 前到达时同样立即 clearTimeout
    startDrawingDetach(makePointerEvent('pointerdown', { pointerId: 3, clientX: 100, clientY: 100 }), detach)
    window.dispatchEvent(makePointerEvent('pointerup', { pointerId: 3, clientX: 100, clientY: 200 }))
    expect(detach).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(1)

    clearTimeoutSpy.mockClear()
    const clickEv = new MouseEvent('click', { bubbles: true, cancelable: true })
    button.dispatchEvent(clickEv)
    expect(clickEv.defaultPrevented).toBe(true)
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)

    button.remove()
  })
})
