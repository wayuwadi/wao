import { reactive, watch } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import WeReadStudyView from '@/views/WeReadStudyView.vue'
import VoiceRecapSandboxFrame from '@/components/voice/VoiceRecapSandboxFrame.vue'
import { useSessionStore } from '@/stores/session'
import { useWeReadStore } from '@/stores/weread'
import { useDailyRitualsStore } from '@/stores/dailyRituals'
import { buildSandboxedRecapHtml } from '@/utils/voiceRecordingContent'
import { DAILY_RITUALS_CAPSULE_AUTO_FADE_MS } from '@/utils/dailyRituals'
import type { AuthSession } from '@/api/auth'
import * as favoritesApi from '@/api/favorites'
import {
  fetchWeReadBinding,
  fetchWeReadBookNotes,
  fetchWeReadOverview,
  type WeReadOverview,
} from '@/api/weread'

const mockRoute = reactive<{ name: string; params: Record<string, unknown>; query: Record<string, unknown> }>({
  name: 'reading',
  params: {},
  query: {},
})

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useRoute: () => mockRoute,
}))

vi.mock('@/api/conversations', () => ({
  inbox: vi.fn().mockResolvedValue({ rooms: [], people: [], calls: [] }),
}))

vi.mock('@/api/weread', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/weread')>()
  return {
    ...actual,
    fetchWeReadBinding: vi.fn(),
    fetchWeReadOverview: vi.fn(),
    fetchWeReadBookNotes: vi.fn(),
  }
})

function setDocumentHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: hidden ? 'hidden' : 'visible',
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

function makeSession(): AuthSession {
  return {
    accountId: 'acc-perf',
    member: { id: 'm1', name: '娃哥', initial: '哥', color: '#4358d6', role: '管理员' },
  } as AuthSession
}

const sampleOverview: WeReadOverview = {
  stale: false,
  error: null,
  weeklyDurationSec: 3600,
  weeklyCompareSec: 600,
  weeklyActiveDays: 3,
  streakDays: 5,
  dailyBars: [],
  shelfTotalCount: 1,
  ebookCount: 1,
  albumCount: 0,
  mpCount: 0,
  topBooks: [],
  books: [
    {
      bookId: 'b1',
      title: '性能工程手册',
      author: '测试作者',
      cover: '',
      category: '技术',
      progress: 50,
      readingTimeSec: 3600,
      readUpdateTime: 1798560000,
      finishReading: false,
      isTop: false,
      secret: 0,
      noteCount: 1,
      reviewCount: 0,
      bookmarkCount: 0,
      totalNoteCount: 1,
      readerLink: 'https://weread.qq.com/web/reader/b1',
      deepLink: '',
    },
  ],
  albums: [],
  syncedAt: '2026-12-31T12:00:00',
  cooldownRemainingSec: 30,
}

describe('E46 书房 1s 定时器、仪式 250ms 倒计时与 ResizeObserver 泄漏根治', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    setDocumentHidden(false)
    mockRoute.name = 'reading'
    mockRoute.params = {}
    mockRoute.query = {}
  })

  afterEach(() => {
    setDocumentHidden(false)
    document.body.innerHTML = ''
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('WeReadStudyView：失焦/隐藏态零 1s 响应式更新，focus/visibilitychange 立即校正，卸载彻底清理', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(Date.parse('2026-12-31T12:00:00+08:00'))

    const pinia = createPinia()
    setActivePinia(pinia)
    const session = useSessionStore()
    session.$patch({
      account: makeSession(),
      currentUser: makeSession().member,
    } as never)

    vi.mocked(fetchWeReadBinding).mockResolvedValue({
      bound: true,
      keyHint: 'wrk-***1234',
      shareReadingEnabled: true,
      lastSyncedAt: '2026-12-31T12:00:00',
    })
    vi.mocked(fetchWeReadOverview).mockResolvedValue(sampleOverview)
    vi.mocked(fetchWeReadBookNotes).mockResolvedValue({
      book: {
        bookId: 'b1',
        title: '性能工程手册',
        author: '测试作者',
        cover: '',
        progress: 50,
        readingTimeSec: 3600,
        secret: 0,
        readerLink: 'https://weread.qq.com/web/reader/b1',
      },
      chapters: [],
    })

    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')
    const removeWinListenerSpy = vi.spyOn(window, 'removeEventListener')
    const removeDocListenerSpy = vi.spyOn(document, 'removeEventListener')

    const wrapper = mount(WeReadStudyView, {
      attachTo: document.body,
      global: { plugins: [pinia] },
    })
    await flushPromises()

    const weread = useWeReadStore()
    weread.cooldownUntil = Date.now() + 30_000
    await flushPromises()

    const getCooldownText = () => wrapper.find('span.wao-tabular').text()
    expect(getCooldownText()).toBe('30s')

    // 可见且聚焦态：每 1s 正常推进
    await vi.advanceTimersByTimeAsync(2000)
    expect(getCooldownText()).toBe('28s')

    // 窗口失焦：5s 内零响应式更新
    window.dispatchEvent(new Event('blur'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(getCooldownText()).toBe('28s')

    // 恢复聚焦：立即按当前时间校正，不等下一个 1s tick
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(getCooldownText()).toBe('23s')

    // 页面隐藏：6s 内零响应式更新
    setDocumentHidden(true)
    await vi.advanceTimersByTimeAsync(6000)
    expect(getCooldownText()).toBe('23s')

    // 恢复可见：立即按当前时间校正
    setDocumentHidden(false)
    await flushPromises()
    expect(getCooldownText()).toBe('17s')

    // 卸载时彻底清理 ticker 与 blur/focus/visibilitychange 监听
    wrapper.unmount()
    expect(clearIntervalSpy).toHaveBeenCalled()
    expect(removeWinListenerSpy).toHaveBeenCalledWith('blur', expect.any(Function))
    expect(removeWinListenerSpy).toHaveBeenCalledWith('focus', expect.any(Function))
    expect(removeDocListenerSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
  })

  it('dailyRituals：document.hidden 时跳过 250ms 高频写入，切回可见立即精准校正，停止后清理监听与定时器', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(Date.parse('2026-12-31T09:05:00+08:00'))

    const pinia = createPinia()
    setActivePinia(pinia)
    vi.spyOn(favoritesApi, 'fetchPreference').mockResolvedValue('')
    vi.spyOn(favoritesApi, 'savePreference').mockResolvedValue(undefined)

    const session = useSessionStore()
    session.account = makeSession()

    const store = useDailyRitualsStore()
    await flushPromises()
    store.syncRoute('/communication', false)

    const removeDocListenerSpy = vi.spyOn(document, 'removeEventListener')
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')

    store.presentCapsule('morning-todo', Date.now())
    const initialSec = Math.ceil(DAILY_RITUALS_CAPSULE_AUTO_FADE_MS / 1000)
    expect(store.countdownSeconds).toBe(initialSec)

    const observedValues: number[] = []
    const stopWatch = watch(
      () => store.countdownSeconds,
      (val) => {
        observedValues.push(val)
      },
      { flush: 'sync' },
    )

    // 隐藏态：20 次 250ms 定时器均跳过写入，零响应式更新
    setDocumentHidden(true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(observedValues).toEqual([])
    expect(store.countdownSeconds).toBe(initialSec)

    // 切回可见：立即按 Date.now() - fadeStartedAt 校正剩余秒数
    setDocumentHidden(false)
    expect(store.countdownSeconds).toBe(initialSec - 5)
    expect(observedValues).toEqual([initialSec - 5])

    // 可见态继续正常递减
    await vi.advanceTimersByTimeAsync(2000)
    expect(store.countdownSeconds).toBe(initialSec - 7)

    // 停止/收起：彻底清理定时器与 visibilitychange 监听
    observedValues.length = 0
    store.dismissCapsuleTemporarily()
    expect(clearIntervalSpy).toHaveBeenCalled()
    expect(removeDocListenerSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))

    await vi.advanceTimersByTimeAsync(20_000)
    expect(observedValues).toEqual([])
    stopWatch()
  })

  it('voiceRecordingContent：注入的 ResizeObserver 桥接脚本在 pagehide/unload 时必调 disconnect() 并清理监听', () => {
    vi.useFakeTimers()
    const html = buildSandboxedRecapHtml('<html><body><div>语音纪要内容</div></body></html>')
    const match = html.match(/<script>([\s\S]*?)<\/script>/)
    expect(match?.[1]).toBeTruthy()
    const scriptBody = match![1]!

    const runInMockSandbox = (teardownEvent: 'pagehide' | 'unload') => {
      const observeSpy = vi.fn()
      const disconnectSpy = vi.fn()
      const postMessageSpy = vi.fn()
      const winListeners = new Map<string, Set<EventListener>>()
      const docListeners = new Map<string, Set<EventListener>>()

      class MockResizeObserver {
        cb: () => void
        constructor(cb: () => void) {
          this.cb = cb
        }
        observe = observeSpy
        disconnect = disconnectSpy
      }

      const fakeWindow = {
        parent: { postMessage: postMessageSpy },
        addEventListener(type: string, fn: EventListener) {
          if (!winListeners.has(type)) winListeners.set(type, new Set())
          winListeners.get(type)!.add(fn)
        },
        removeEventListener(type: string, fn: EventListener) {
          winListeners.get(type)?.delete(fn)
        },
        dispatch(type: string) {
          for (const fn of Array.from(winListeners.get(type) ?? [])) {
            fn(new Event(type))
          }
        },
      }

      const fakeDocument = {
        readyState: 'complete',
        body: {
          getBoundingClientRect: () => ({ height: 640 }),
        },
        addEventListener(type: string, fn: EventListener) {
          if (!docListeners.has(type)) docListeners.set(type, new Set())
          docListeners.get(type)!.add(fn)
        },
        removeEventListener(type: string, fn: EventListener) {
          docListeners.get(type)?.delete(fn)
        },
      }

      const runner = new Function('window', 'document', 'ResizeObserver', scriptBody)
      runner(fakeWindow, fakeDocument, MockResizeObserver)

      expect(observeSpy).toHaveBeenCalledTimes(1)
      expect(observeSpy).toHaveBeenCalledWith(fakeDocument.body)

      fakeWindow.dispatch(teardownEvent)
      expect(disconnectSpy).toHaveBeenCalledTimes(1)
      expect(winListeners.get('load')?.size ?? 0).toBe(0)
      expect(winListeners.get('resize')?.size ?? 0).toBe(0)
      expect(winListeners.get('pagehide')?.size ?? 0).toBe(0)
      expect(winListeners.get('unload')?.size ?? 0).toBe(0)
      expect(docListeners.get('click')?.size ?? 0).toBe(0)

      // 销毁后推进定时器不会再 postMessage
      vi.advanceTimersByTime(1000)
      expect(postMessageSpy).not.toHaveBeenCalled()
    }

    runInMockSandbox('pagehide')
    runInMockSandbox('unload')
  })

  it('VoiceRecapSandboxFrame：宿主容器卸载时必调 ResizeObserver.disconnect()', () => {
    const observeSpy = vi.fn()
    const disconnectSpy = vi.fn()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = observeSpy
        disconnect = disconnectSpy
      },
    )

    const wrapper = mount(VoiceRecapSandboxFrame, {
      props: {
        rawHtml: '<html><body><p>测试内容</p></body></html>',
        title: '测试纪要',
      },
      attachTo: document.body,
    })

    expect(observeSpy).toHaveBeenCalledTimes(1)
    wrapper.unmount()
    expect(disconnectSpy).toHaveBeenCalledTimes(1)
  })
})
