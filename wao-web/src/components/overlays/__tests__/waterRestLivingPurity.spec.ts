import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { AuthSession } from '@/api/auth'
import type { Room } from '@/api/conversations'
import type { WeatherDay } from '@/api/weather'
import WaterRestReminderHost from '@/components/overlays/WaterRestReminderHost.vue'
import HomeLivingCorner from '@/components/home/HomeLivingCorner.vue'
import { livingWeather } from '@/components/home/livingWeather'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { REST_MEDITATION_DURATION_MS, useWaterRestReminder } from '@/stores/waterRestReminder'

const directRoom: Room = {
  id: 'room-direct-e77',
  title: '娃弟',
  direct: true,
  ownerId: 'me',
  joinedSeq: 0,
  readSeq: 0,
  lastSeq: 1,
  updatedAt: '2026-12-31T14:00:00Z',
  unread: 0,
  muted: false,
  pinned: false,
  preview: null,
}

function setDocumentVisibility(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: hidden ? 'hidden' : 'visible',
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

function seedOverdueInbox(now: number) {
  const inbox = useConversations()
  inbox.ready = true
  inbox.state = {
    rooms: [directRoom],
    people: [
      {
        roomId: directRoom.id,
        memberId: 'me',
        name: '娃哥',
        joinedSeq: 0,
        readSeq: 0,
        lastReadyAt: now - 90 * 60_000,
        lastOfflineAt: null,
        lastWaterAt: now - 68 * 60_000,
        lastMeditateAt: null,
        meditateTodayCount: 0,
      },
    ],
    calls: [],
  }
}

describe('E77 喝水提醒宿主与首页生活角静态纯净化与隐藏态停摆', () => {
  const mountedWrappers: Array<{ unmount: () => void }> = []

  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    sessionStorage.clear()
    setDocumentVisibility(false)
    setActivePinia(createPinia())
    useSessionStore().account = {
      accountId: 'acc-e77',
      member: { id: 'me', name: '娃哥' },
    } as AuthSession
  })

  afterEach(() => {
    while (mountedWrappers.length) {
      mountedWrappers.pop()?.unmount()
    }
    setDocumentVisibility(false)
    localStorage.clear()
    sessionStorage.clear()
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.replaceChildren()
  })

  it('两组件源码清零全部 infinite 动画、backdrop-filter 与 will-change', () => {
    const waterHostSrc = readFileSync(
      resolve(__dirname, '../WaterRestReminderHost.vue'),
      'utf8',
    )
    const livingCornerSrc = readFileSync(
      resolve(__dirname, '../../home/HomeLivingCorner.vue'),
      'utf8',
    )

    for (const [name, src] of [
      ['WaterRestReminderHost.vue', waterHostSrc],
      ['HomeLivingCorner.vue', livingCornerSrc],
    ] as const) {
      expect(src, `${name} 不得包含 infinite 动画`).not.toMatch(/\binfinite\b/i)
      expect(src, `${name} 不得包含 backdrop-filter`).not.toMatch(/backdrop-filter/i)
      expect(src, `${name} 不得包含 will-change`).not.toMatch(/will-change/i)
    }

    expect(waterHostSrc).not.toContain('waterRestBreathe')
    expect(waterHostSrc).not.toContain('waoPulse')
    expect(livingCornerSrc).not.toContain('living-cloud')
    expect(livingCornerSrc).not.toContain('living-rain')
    expect(livingCornerSrc).not.toContain('living-wind')
  })

  it('WaterRestReminderHost 单焦点主按钮约束与 Esc 键盘收口', async () => {
    const now = Date.parse('2026-12-31T15:00:00+08:00')
    vi.setSystemTime(now)
    seedOverdueInbox(now)

    const wrapper = mount(WaterRestReminderHost, {
      global: {
        stubs: {
          Teleport: { template: '<div data-teleport-stub><slot /></div>' },
        },
      },
    })
    mountedWrappers.push(wrapper)
    const store = useWaterRestReminder()

    // 1. 提醒态最多 1 个实心主按钮，按 Esc 关闭并写入冷却
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(store.mode).toBe('prompt')
    expect(wrapper.findAll('.water-rest-btn--primary').length).toBe(1)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    await flushPromises()
    expect(store.mode).toBe('hidden')

    // 2. 静息展开态最多 1 个实心主按钮，按 Esc 收起为迷你胶囊
    store.startMeditationRest(now, directRoom)
    await flushPromises()
    expect(store.mode).toBe('resting-expanded')
    expect(wrapper.findAll('.water-rest-btn--primary').length).toBe(1)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    await flushPromises()
    expect(store.mode).toBe('resting-collapsed')

    // 3. 静息完成态最多 1 个实心主按钮，按 Esc 关闭
    await vi.advanceTimersByTimeAsync(REST_MEDITATION_DURATION_MS)
    await flushPromises()
    expect(store.mode).toBe('rest-complete')
    expect(wrapper.findAll('.water-rest-btn--primary').length).toBe(1)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    await flushPromises()
    expect(store.mode).toBe('hidden')
  })

  it('WaterRestReminderHost 在 hidden 态立即 clearInterval 零脉冲，回 visible 后按墙钟刷新恢复', async () => {
    const now = Date.parse('2026-12-31T16:00:00+08:00')
    vi.setSystemTime(now)
    seedOverdueInbox(now)

    const wrapper = mount(WaterRestReminderHost, {
      global: {
        stubs: {
          Teleport: { template: '<div data-teleport-stub><slot /></div>' },
        },
      },
    })
    mountedWrappers.push(wrapper)
    const store = useWaterRestReminder()
    const tickSpy = vi.spyOn(store, 'tickRest')
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')

    setIntervalSpy.mockClear()
    store.startMeditationRest(now, directRoom)
    await flushPromises()
    expect(store.mode).toBe('resting-expanded')
    expect(wrapper.find('[data-testid="water-rest-clock"]').text()).toBe('05:00')
    expect(setIntervalSpy).toHaveBeenCalledTimes(1)

    // 切到后台 hidden：立即 clearInterval 停摆，推进 30 秒无任何脉冲
    tickSpy.mockClear()
    clearIntervalSpy.mockClear()
    setDocumentVisibility(true)
    await flushPromises()
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(30_000)
    expect(tickSpy).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)

    // 切回前台 visible：按墙钟差值立刻刷新为 04:30 并重新挂载计时器
    setIntervalSpy.mockClear()
    setDocumentVisibility(false)
    await flushPromises()
    expect(tickSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="water-rest-clock"]').text()).toBe('04:30')
    expect(setIntervalSpy).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(1)

    wrapper.unmount()
    mountedWrappers.pop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('HomeLivingCorner 在 hidden 态立即 clearInterval 零脉冲，回 visible 恢复且卸载归零', async () => {
    const now = Date.parse('2026-12-31T16:30:00+08:00')
    vi.setSystemTime(now)
    vi.spyOn(Math, 'random').mockReturnValue(0)

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: { template: '<div />' } }],
    })
    await router.push('/')

    const day: WeatherDay = { date: '2026-12-31', code: 61, low: 8, high: 15, rain: 4, wind: 22 }
    const wrapper = mount(HomeLivingCorner, {
      attachTo: document.body,
      props: {
        weather: livingWeather(day, true),
        member: 'me',
        date: day.date,
        quiet: false,
        blocked: false,
        idle: () => true,
        anchors: () => [],
      },
      global: { plugins: [router] },
    })
    mountedWrappers.push(wrapper)
    await flushPromises()
    expect(vi.getTimerCount()).toBeGreaterThan(0)

    // 切到 hidden：立即清除定时器，0 脉冲
    setDocumentVisibility(true)
    await flushPromises()
    expect(vi.getTimerCount()).toBe(0)

    await vi.advanceTimersByTimeAsync(40_000)
    expect(wrapper.find('.living-speech').exists()).toBe(false)

    // 切回 visible：恢复计时器并在静置窗口后正常冒泡
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    setDocumentVisibility(false)
    await flushPromises()
    expect(vi.getTimerCount()).toBeGreaterThan(0)

    await vi.advanceTimersByTimeAsync(25_000)
    await flushPromises()
    expect(wrapper.find('.living-speech').exists()).toBe(true)

    wrapper.unmount()
    mountedWrappers.pop()
    expect(vi.getTimerCount()).toBe(0)
  })
})
