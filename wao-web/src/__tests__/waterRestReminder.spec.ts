import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { AuthSession } from '@/api/auth'
import * as im from '@/api/conversations'
import WaterRestReminderHost from '@/components/overlays/WaterRestReminderHost.vue'
import { clearToasts } from '@/composables/toast'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { useWaterReminder } from '@/stores/waterReminder'
import {
  formatRestClock,
  formatWaterOverdueLabel,
  REST_MEDITATION_DURATION_MS,
  useWaterRestReminder,
  WATER_REMINDER_SNOOZE_MS,
  WATER_REMINDER_THRESHOLD_MS,
  waterRestStorageKey,
} from '@/stores/waterRestReminder'

const directRoom: im.Room = {
  id: 'room-direct-1',
  title: '娃弟',
  direct: true,
  ownerId: 'me',
  joinedSeq: 0,
  readSeq: 0,
  lastSeq: 2,
  updatedAt: '2026-12-22T14:00:00Z',
  unread: 0,
  muted: false,
  pinned: false,
  preview: null,
}

function seedInbox(params: {
  lastReadyAt: number | null
  lastOfflineAt?: number | null
  lastWaterAt?: number
  lastMeditateAt?: number | null
  meditateTodayCount?: number
}) {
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
        lastReadyAt: params.lastReadyAt,
        lastOfflineAt: params.lastOfflineAt ?? null,
        lastWaterAt: params.lastWaterAt ?? 0,
        lastMeditateAt: params.lastMeditateAt !== undefined ? params.lastMeditateAt : null,
        meditateTodayCount: params.meditateTodayCount ?? 0,
      },
      {
        roomId: directRoom.id,
        memberId: 'wadi',
        name: '娃弟',
        joinedSeq: 0,
        readSeq: 0,
        lastReadyAt: params.lastReadyAt,
        lastOfflineAt: null,
        lastWaterAt: 0,
        lastMeditateAt: null,
        meditateTodayCount: 0,
      },
    ],
    calls: [],
  }
}

describe('waterRestReminder 全局喝水与 5 分钟闭眼静息提醒闭环', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    clearToasts()
    setActivePinia(createPinia())
    useSessionStore().account = {
      accountId: 'acc-1',
      member: { id: 'me', name: '娃哥' },
    } as AuthSession
  })

  afterEach(() => {
    clearToasts()
    localStorage.clear()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('文案与倒计时格式化准确', () => {
    expect(formatWaterOverdueLabel(60 * 60_000)).toBe('已专注 1 小时没喝水了')
    expect(formatWaterOverdueLabel(68 * 60_000)).toBe('已专注 1 小时 08 分没喝水了')
    expect(formatRestClock(REST_MEDITATION_DURATION_MS)).toBe('05:00')
    expect(formatRestClock((4 * 60 + 32) * 1000)).toBe('04:32')
    expect(formatRestClock(0)).toBe('00:00')
  })

  it('仅在今日有效就位且 max(lastWaterAt, lastReadyAt) 满 60 分钟时聚焦触发', () => {
    const now = Date.parse('2026-12-22T15:08:00+08:00')
    vi.setSystemTime(now)

    // 场景 1：刚就位 10 分钟（哪怕 3 小时前喝过水），起算基准是 lastReadyAt，不得误弹
    seedInbox({
      lastReadyAt: now - 10 * 60_000,
      lastWaterAt: now - 180 * 60_000,
    })
    const store = useWaterRestReminder()
    expect(store.evaluateTrigger(now)).toBe(false)
    expect(store.mode).toBe('hidden')

    // 场景 2：隔夜昨日就位未下线（跨日已重置为 idle），不得误弹
    seedInbox({
      lastReadyAt: Date.parse('2026-12-21T20:00:00+08:00'),
      lastWaterAt: Date.parse('2026-12-21T18:00:00+08:00'),
    })
    expect(store.evaluateTrigger(now)).toBe(false)
    expect(store.mode).toBe('hidden')

    // 场景 3：已下线态，不得触发
    seedInbox({
      lastReadyAt: now - 120 * 60_000,
      lastOfflineAt: now - 5 * 60_000,
      lastWaterAt: now - 100 * 60_000,
    })
    expect(store.evaluateTrigger(now)).toBe(false)
    expect(store.mode).toBe('hidden')

    // 场景 4：今日就位 92 分钟、上次喝水 68 分钟前 -> 精准触发
    seedInbox({
      lastReadyAt: now - 92 * 60_000,
      lastWaterAt: now - 68 * 60_000,
    })
    expect(store.evaluateTrigger(now)).toBe(true)
    expect(store.mode).toBe('prompt')
    expect(store.overdueLabel).toBe('已专注 1 小时 08 分没喝水了')
  })

  it('15 分钟冷却与跨标签防双弹通过 localStorage + storage 事件协同', () => {
    const now = Date.parse('2026-12-22T16:00:00+08:00')
    vi.setSystemTime(now)
    seedInbox({
      lastReadyAt: now - 90 * 60_000,
      lastWaterAt: now - 70 * 60_000,
    })

    const store = useWaterRestReminder()
    const key = waterRestStorageKey('acc-1', 'me')

    // 另一窗口刚接管展示提醒 -> 本窗不双弹
    localStorage.setItem(
      key,
      JSON.stringify({
        snoozeUntil: 0,
        lastWaterAt: 0,
        promptOwnerId: 'other-window',
        promptShownAt: now - 5_000,
        restEndsAt: null,
        restStartedAt: null,
        restOwnerId: null,
        restCompletedAt: null,
        updatedAt: now - 5_000,
      }),
    )
    expect(store.evaluateTrigger(now)).toBe(false)
    expect(store.mode).toBe('hidden')

    // 另一窗口释放后，本窗触发，点击 15 分钟后再提醒
    localStorage.removeItem(key)
    expect(store.evaluateTrigger(now)).toBe(true)
    store.snooze(now)
    expect(store.mode).toBe('hidden')

    // 14 分 59 秒内聚焦仍被冷却拦住
    expect(store.evaluateTrigger(now + WATER_REMINDER_SNOOZE_MS - 1_000)).toBe(false)
    // 满 15 分钟后聚焦可再次提醒
    expect(store.evaluateTrigger(now + WATER_REMINDER_SNOOZE_MS)).toBe(true)
    expect(store.mode).toBe('prompt')

    // 另一窗口广播喝水事件 -> 本窗提醒立即消失
    const remoteWater = JSON.stringify({
      snoozeUntil: 0,
      lastWaterAt: now + WATER_REMINDER_SNOOZE_MS + 1000,
      promptOwnerId: null,
      promptShownAt: 0,
      restEndsAt: null,
      restStartedAt: null,
      restOwnerId: null,
      restCompletedAt: null,
      updatedAt: now + WATER_REMINDER_SNOOZE_MS + 1000,
    })
    localStorage.setItem(key, remoteWater)
    store.handleStorageEvent(new StorageEvent('storage', { key, newValue: remoteWater }))
    expect(store.mode).toBe('hidden')
  })

  it('喝水打卡（提醒卡与聊天顶栏）均重置 60 分钟计时，失败时原位保留可重试', async () => {
    const now = Date.parse('2026-12-22T16:10:00+08:00')
    vi.setSystemTime(now)
    seedInbox({
      lastReadyAt: now - 90 * 60_000,
      lastWaterAt: now - 68 * 60_000,
    })
    vi.spyOn(im, 'send').mockResolvedValue(1)
    vi.spyOn(useConversations(), 'refresh').mockResolvedValue()
    const recordWaterSpy = vi
      .spyOn(im, 'recordWater')
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(now)
      .mockResolvedValueOnce(now + 10 * 60_000)

    const store = useWaterRestReminder()
    expect(store.evaluateTrigger(now)).toBe(true)

    // 首次失败保留提醒卡并展示错误提示
    expect(await store.drinkNow()).toBe(false)
    expect(store.mode).toBe('prompt')
    expect(store.drinkError).toContain('喝水记录未能确认')

    // 重试成功清除提醒并重置 60 分钟计时
    expect(await store.drinkNow()).toBe(true)
    expect(recordWaterSpy).toHaveBeenCalledTimes(2)
    expect(store.mode).toBe('hidden')
    expect(store.evaluateTrigger(now + WATER_REMINDER_THRESHOLD_MS - 1_000)).toBe(false)

    // 聊天顶栏打卡同样通过 watch(water.lastGlobalDrinkAt) 清除提醒
    const later = now + 70 * 60_000
    vi.setSystemTime(later)
    expect(store.evaluateTrigger(later)).toBe(true)
    expect(store.mode).toBe('prompt')

    await useWaterReminder().drink(directRoom, now)
    await flushPromises()
    expect(store.mode).toBe('hidden')
  })

  it('5 分钟静息倒计时：启动、推进、收起迷你胶囊、展开、提前结束与自然归零完成态', async () => {
    const now = Date.parse('2026-12-22T16:30:00+08:00')
    vi.setSystemTime(now)
    seedInbox({
      lastReadyAt: now - 90 * 60_000,
      lastWaterAt: now - 68 * 60_000,
    })

    const wrapper = mount(WaterRestReminderHost, {
      global: {
        stubs: {
          Teleport: { template: '<div data-teleport-stub><slot /></div>' },
        },
      },
    })
    const store = useWaterRestReminder()

    // 触发 focus 显示温和提醒浮层
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(wrapper.find('[data-testid="water-rest-reminder-card"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('已专注 1 小时 08 分没喝水了')

    // 点击「歇 5 分钟（闭眼冥想）」进入 05:00 倒计时展开态
    await wrapper.find('[data-testid="water-rest-start-rest"]').trigger('click')
    expect(store.mode).toBe('resting-expanded')
    expect(wrapper.find('[data-testid="water-rest-countdown-card"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="water-rest-clock"]').text()).toBe('05:00')

    // 推进 28 秒 -> 04:32
    await vi.advanceTimersByTimeAsync(28_000)
    expect(wrapper.find('[data-testid="water-rest-clock"]').text()).toBe('04:32')

    // 收起为迷你胶囊并再次展开
    await wrapper.find('[data-testid="water-rest-collapse"]').trigger('click')
    expect(store.mode).toBe('resting-collapsed')
    expect(wrapper.find('[data-testid="water-rest-mini-capsule"]').exists()).toBe(true)
    await wrapper.find('[data-testid="water-rest-expand"]').trigger('click')
    expect(store.mode).toBe('resting-expanded')

    // 倒计时自然归零进入完成态
    await vi.advanceTimersByTimeAsync(REST_MEDITATION_DURATION_MS)
    expect(store.mode).toBe('rest-complete')
    expect(wrapper.find('[data-testid="water-rest-complete-card"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('5 分钟静息完成，喝口水再继续')

    // 点击「关闭」写入 15 分钟冷却并收起
    await wrapper.find('[data-testid="water-rest-complete-close"]').trigger('click')
    expect(store.mode).toBe('hidden')

    // 再测提前结束
    const nextTime = now + REST_MEDITATION_DURATION_MS + WATER_REMINDER_SNOOZE_MS + 60_000
    vi.setSystemTime(nextTime)
    store.startMeditationRest(nextTime)
    await flushPromises()
    await wrapper.find('[data-testid="water-rest-end-early"]').trigger('click')
    expect(store.mode).toBe('hidden')
    expect(store.evaluateTrigger(nextTime + 60_000)).toBe(false)

    wrapper.unmount()
  })

  it('无 .im-compose 时保持 52px 页脚避让，有 .im-compose 时动态抬升至输入栏上方 16px，并展示喝水失败报错态', async () => {
    const now = Date.parse('2026-12-22T16:40:00+08:00')
    vi.setSystemTime(now)
    seedInbox({
      lastReadyAt: now - 90 * 60_000,
      lastWaterAt: now - 68 * 60_000,
    })
    vi.spyOn(im, 'recordWater').mockRejectedValueOnce(new Error('network'))

    const wrapper = mount(WaterRestReminderHost, {
      global: {
        stubs: {
          Teleport: { template: '<div data-teleport-stub><slot /></div>' },
        },
      },
    })

    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    const host = wrapper.find('[data-testid="water-rest-host"]')
    expect(host.attributes('style')).toContain('--water-rest-bottom-offset: 52px')

    // 模拟私聊底部 .im-compose-wrap（底距 0，高 92px，位于 900px 视口底部）
    const origInnerHeight = window.innerHeight
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
    const compose = document.createElement('div')
    compose.className = 'im-compose-wrap'
    compose.getBoundingClientRect = () =>
      ({
        top: 808,
        bottom: 900,
        left: 320,
        right: 1440,
        width: 1120,
        height: 92,
        x: 320,
        y: 808,
        toJSON: () => ({}),
      }) as DOMRect
    document.body.appendChild(compose)

    try {
      window.dispatchEvent(new Event('resize'))
      await nextTick()
      await flushPromises()
      // 900 - 808 + 16 = 108px
      expect(wrapper.find('[data-testid="water-rest-host"]').attributes('style')).toContain(
        '--water-rest-bottom-offset: 108px',
      )

      // 点击喝水失败后原位显示 role="alert" 报错且保留卡片可重试
      await wrapper.find('[data-testid="water-rest-drink-now"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('[role="alert"]').text()).toContain('喝水记录未能确认')
      expect(wrapper.find('[data-testid="water-rest-reminder-card"]').exists()).toBe(true)
    } finally {
      compose.remove()
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      wrapper.unmount()
    }
  })

  it('未就位主动启动冥想：绑定 restRoomId，满 1 分钟可提前完成记冥想，00:00 完成态支持「记冥想并喝水 / 仅记冥想」并在喝水冷却时降级文案', async () => {
    const now = Date.parse('2026-12-23T11:00:00+08:00')
    vi.setSystemTime(now)
    // 当前处于 idle（未就位）态
    seedInbox({
      lastReadyAt: null,
      lastOfflineAt: null,
      lastWaterAt: now - 30 * 60_000,
      lastMeditateAt: null,
    })
    const recordMeditateSpy = vi
      .spyOn(im, 'recordMeditate')
      .mockResolvedValue({ lastMeditateAt: now + REST_MEDITATION_DURATION_MS, todayCount: 1 })
    const recordWaterSpy = vi
      .spyOn(im, 'recordWater')
      .mockResolvedValue(now + REST_MEDITATION_DURATION_MS)
    vi.spyOn(im, 'send').mockResolvedValue(10)
    vi.spyOn(useConversations(), 'refresh').mockResolvedValue()

    const wrapper = mount(WaterRestReminderHost, {
      global: {
        stubs: {
          Teleport: { template: '<div data-teleport-stub><slot /></div>' },
        },
      },
    })
    const store = useWaterRestReminder()
    store.startMeditationRest(now, directRoom)
    await flushPromises()

    expect(store.activeContext).toBeNull()
    expect(store.shared.restRoomId).toBe(directRoom.id)
    // 未满 1 分钟不显示「完成并记冥想」
    expect(wrapper.find('[data-testid="water-rest-meditate-finish"]').exists()).toBe(false)

    // 推进 61 秒 -> 出现「完成并记冥想」
    await vi.advanceTimersByTimeAsync(61_000)
    expect(wrapper.find('[data-testid="water-rest-meditate-finish"]').exists()).toBe(true)

    // 自然归零 -> 出现「记冥想并喝水」「仅记冥想」「关闭」
    await vi.advanceTimersByTimeAsync(REST_MEDITATION_DURATION_MS)
    expect(store.mode).toBe('rest-complete')
    expect(wrapper.find('[data-testid="water-rest-complete-drink"]').text()).toContain('记冥想并喝水')
    expect(wrapper.find('[data-testid="water-rest-complete-meditate-only"]').text()).toContain('仅记冥想')

    // 点击「记冥想并喝水」-> 即使无 activeContext，也回落到 restRoomId 真实调用两个接口
    await wrapper.find('[data-testid="water-rest-complete-drink"]').trigger('click')
    await flushPromises()
    expect(recordMeditateSpy).toHaveBeenCalledTimes(1)
    expect(recordWaterSpy).toHaveBeenCalledTimes(1)
    expect(store.mode).toBe('hidden')

    // 当喝水仍在 5 分钟冷却内时，完成态主按钮自动降级为「记录本次冥想」并隐藏「仅记冥想」
    const later = now + REST_MEDITATION_DURATION_MS + 60_000
    vi.setSystemTime(later)
    store.startMeditationRest(later, directRoom)
    // 模拟静息快结束前（距完成仅 1 分钟）刚喝过水 -> 完成时喝水仍在 5 分钟冷却内
    seedInbox({
      lastReadyAt: null,
      lastOfflineAt: null,
      lastWaterAt: later + REST_MEDITATION_DURATION_MS - 60_000,
      lastMeditateAt: null,
    })
    await vi.advanceTimersByTimeAsync(REST_MEDITATION_DURATION_MS)
    await flushPromises()
    expect(store.waterCoolingForTarget).toBe(true)
    expect(wrapper.find('[data-testid="water-rest-complete-drink"]').text()).toContain('记录本次冥想')
    expect(wrapper.find('[data-testid="water-rest-complete-meditate-only"]').exists()).toBe(false)

    wrapper.unmount()
  })
})
