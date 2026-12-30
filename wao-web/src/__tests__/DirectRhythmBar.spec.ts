import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { AuthSession } from '@/api/auth'
import * as im from '@/api/conversations'
import DirectRhythmBar from '@/components/chat/DirectRhythmBar.vue'
import { clearToasts } from '@/composables/toast'
import { useConversations } from '@/stores/conversations'
import { meditateCooldownMs } from '@/stores/meditateStatus'
import { useConversationOutbox } from '@/stores/conversationOutbox'
import { useSessionStore } from '@/stores/session'
import { waterCooldownMs } from '@/stores/waterReminder'
import { useWaterRestReminder } from '@/stores/waterRestReminder'

const directRoom: im.Room = {
  id: 'room-direct-1',
  title: '星野',
  direct: true,
  ownerId: 'me',
  joinedSeq: 0,
  readSeq: 0,
  lastSeq: 3,
  updatedAt: '2026-12-30T10:51:00Z',
  unread: 0,
  muted: false,
  pinned: false,
  preview: null,
}

const popoverStub = {
  name: 'WaoPopover',
  template: '<div class="wao-popover-stub"><slot /></div>',
  props: ['anchor', 'width'],
  emits: ['close'],
}

describe('DirectRhythmBar 单胶囊 5 级互斥优先级与方案 A 一屏三合一面板', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    localStorage.clear()
    clearToasts()
    setActivePinia(createPinia())
    useSessionStore().account = {
      accountId: 'acc-1',
      member: { id: 'me', name: '林晓' },
    } as AuthSession
    const inbox = useConversations()
    inbox.ready = true
    inbox.state = {
      rooms: [directRoom],
      people: [],
      calls: [],
    }
  })

  afterEach(() => {
    clearToasts()
    localStorage.clear()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('全宽幅仅渲染 1 枚智能节奏胶囊，保留三行 summaryTitle，点开 1 次即一屏展示三合一总览（无 Tab 切换）', async () => {
    const now = Date.parse('2026-12-30T11:15:00+08:00')
    vi.setSystemTime(now)
    const peer: im.Participant = {
      roomId: directRoom.id,
      memberId: 'xingye',
      name: '星野',
      joinedSeq: 0,
      readSeq: 0,
      lastWaterAt: Date.parse('2026-12-30T10:32:00+08:00'),
      lastReadyAt: Date.parse('2026-12-30T09:47:00+08:00'),
      lastOfflineAt: null,
      lastMeditateAt: Date.parse('2026-12-29T16:40:00+08:00'),
      meditateTodayCount: 0,
    }
    const mine: im.Participant = {
      roomId: directRoom.id,
      memberId: 'me',
      name: '林晓',
      joinedSeq: 0,
      readSeq: 0,
      lastWaterAt: Date.parse('2026-12-30T10:51:00+08:00'),
      lastReadyAt: Date.parse('2026-12-30T09:00:00+08:00'),
      lastOfflineAt: null,
      lastMeditateAt: Date.parse('2026-12-30T10:15:00+08:00'),
      meditateTodayCount: 1,
    }

    const wrapper = mount(DirectRhythmBar, {
      props: { room: directRoom, peer, mine },
      global: { stubs: { WaoPopover: popoverStub } },
    })

    // 彻底移除宽/中屏 3 枚独立胶囊，仅留 1 枚聚合胶囊
    expect(wrapper.find('[data-testid="rhythm-pill-water"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="rhythm-pill-meditate"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="rhythm-pill-ready"]').exists()).toBe(false)

    const pill = wrapper.find('[data-testid="rhythm-pill-summary"]')
    expect(pill.exists()).toBe(true)
    expect(pill.attributes('data-rhythm-state')).toBe('ready')
    expect(pill.classes()).toContain('is-ready')
    expect(pill.text()).toContain('已就位')
    expect(pill.find('.im-rhythm-dot.is-ready').exists()).toBe(true)
    expect(pill.find('.im-rhythm-aux').text()).toBe('已就位')

    // 悬停 Tooltip 完整展示三行摘要
    const titleLines = (pill.attributes('title') ?? '').split('\n')
    expect(titleLines).toHaveLength(3)
    expect(titleLines[0]).toContain('喝水：')
    expect(titleLines[1]).toContain('冥想：')
    expect(titleLines[2]).toContain('就位：')

    // 点击 1 次即展开方案 A 一屏三合一总览面板，无三 Tab 栏
    await pill.trigger('click')
    expect(pill.classes()).toContain('is-open')
    expect(wrapper.find('[role="tablist"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="rhythm-overview"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rhythm-row-ready"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rhythm-row-water"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rhythm-row-meditate"]').exists()).toBe(true)

    // 已就位态仅展示合法动作「下线」，无假按钮
    expect(wrapper.find('[data-testid="rhythm-action-offline"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rhythm-action-ready"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="rhythm-action-drink"]').text()).toContain('记一杯')
    expect(wrapper.find('[data-testid="rhythm-action-start-meditate"]').text()).toContain('5分钟')
    expect(wrapper.find('[data-testid="rhythm-action-record-meditate"]').text()).toContain('记一次')

    // 三行提醒按钮保留完整对方昵称 aria-label
    expect(wrapper.find('[data-testid="rhythm-action-remind-ready"]').attributes('aria-label')).toBe(
      '提醒星野就位',
    )
    expect(wrapper.find('[data-testid="rhythm-action-remind-water"]').attributes('aria-label')).toBe(
      '提醒星野喝水',
    )
    expect(
      wrapper.find('[data-testid="rhythm-action-remind-meditate"]').attributes('aria-label'),
    ).toBe('提醒星野冥想')
  })

  it('严格遵守 5 级互斥优先级：P1 冥想中 > P2 喝水满 1h > P3 冷却环 > P4 已下线 > P5 已就位/未就位', async () => {
    const now = Date.parse('2026-12-30T11:30:00+08:00')
    vi.setSystemTime(now)
    const peer: im.Participant = {
      roomId: directRoom.id,
      memberId: 'xingye',
      name: '星野',
      joinedSeq: 0,
      readSeq: 0,
      lastWaterAt: now - 30 * 60_000,
      lastReadyAt: Date.parse('2026-12-30T09:00:00+08:00'),
      lastOfflineAt: null,
      lastMeditateAt: null,
      meditateTodayCount: 0,
    }

    // P5-idle：今日未就位
    const wrapper = mount(DirectRhythmBar, {
      props: {
        room: directRoom,
        peer,
        mine: {
          roomId: directRoom.id,
          memberId: 'me',
          name: '林晓',
          joinedSeq: 0,
          readSeq: 0,
          lastWaterAt: 0,
          lastReadyAt: null,
          lastOfflineAt: null,
          lastMeditateAt: null,
          meditateTodayCount: 0,
        },
      },
      global: { stubs: { WaoPopover: popoverStub } },
    })
    const pill = () => wrapper.find('[data-testid="rhythm-pill-summary"]')
    expect(pill().attributes('data-rhythm-state')).toBe('idle')
    expect(pill().text()).toContain('未就位')
    expect(pill().find('.im-rhythm-dot.is-idle').exists()).toBe(true)

    // P4：已下线
    await wrapper.setProps({
      mine: {
        roomId: directRoom.id,
        memberId: 'me',
        name: '林晓',
        joinedSeq: 0,
        readSeq: 0,
        lastWaterAt: now - 2 * 3600_000,
        lastReadyAt: Date.parse('2026-12-30T09:00:00+08:00'),
        lastOfflineAt: Date.parse('2026-12-30T11:00:00+08:00'),
        lastMeditateAt: null,
        meditateTodayCount: 0,
      },
    })
    expect(pill().attributes('data-rhythm-state')).toBe('offline')
    expect(pill().find('i.ri-moon-clear-fill').exists()).toBe(true)
    expect(pill().text()).toContain('已下线')

    // P3：冥想冷却环高于已下线（且极窄屏仅隐藏 .im-rhythm-aux，保留 .im-rhythm-value 倒计时）
    await wrapper.setProps({
      mine: {
        roomId: directRoom.id,
        memberId: 'me',
        name: '林晓',
        joinedSeq: 0,
        readSeq: 0,
        lastWaterAt: now - 2 * 3600_000,
        lastReadyAt: Date.parse('2026-12-30T09:00:00+08:00'),
        lastOfflineAt: Date.parse('2026-12-30T11:00:00+08:00'),
        lastMeditateAt: now - (meditateCooldownMs - 45_000),
        meditateTodayCount: 1,
      },
    })
    expect(pill().attributes('data-rhythm-state')).toBe('cooling-meditate')
    expect(pill().find('svg.im-rhythm-ring').exists()).toBe(true)
    expect(pill().find('.im-rhythm-aux').text()).toBe('冥想')
    expect(pill().find('.im-rhythm-value').text()).toBe('0:45')

    // P3：喝水冷却环
    await wrapper.setProps({
      mine: {
        roomId: directRoom.id,
        memberId: 'me',
        name: '林晓',
        joinedSeq: 0,
        readSeq: 0,
        lastWaterAt: now - (waterCooldownMs - 39_000),
        lastReadyAt: Date.parse('2026-12-30T09:00:00+08:00'),
        lastOfflineAt: null,
        lastMeditateAt: null,
        meditateTodayCount: 0,
      },
    })
    expect(pill().attributes('data-rhythm-state')).toBe('cooling-water')
    expect(pill().find('svg.im-rhythm-ring').exists()).toBe(true)
    expect(pill().find('.im-rhythm-aux').text()).toBe('喝水')
    expect(pill().find('.im-rhythm-value').text()).toBe('0:39')

    // P2：喝水满 1h「该喝水了」高于冥想冷却环与常态已就位
    await wrapper.setProps({
      mine: {
        roomId: directRoom.id,
        memberId: 'me',
        name: '林晓',
        joinedSeq: 0,
        readSeq: 0,
        lastWaterAt: now - 72 * 60_000,
        lastReadyAt: now - 90 * 60_000,
        lastOfflineAt: null,
        lastMeditateAt: now - 15_000,
        meditateTodayCount: 1,
      },
    })
    expect(pill().attributes('data-rhythm-state')).toBe('water-due')
    expect(pill().classes()).toContain('is-water-due')
    expect(pill().find('i.ri-drop-fill').exists()).toBe(true)
    expect(pill().text()).toContain('该喝水了')

    // 展开面板时，喝水行带有语义高亮
    await pill().trigger('click')
    expect(wrapper.find('[data-testid="rhythm-row-water"]').classes()).toContain('is-water-due')
    expect(wrapper.find('[data-testid="rhythm-action-drink"]').classes()).toContain(
      'rhythm-btn--water-solid',
    )

    // P1：冥想中倒计时高于喝水满 1h 与冷却环
    const restStore = useWaterRestReminder()
    restStore.startMeditationRest(now - 28_000, directRoom)
    restStore.tickRest(now)
    await flushPromises()
    expect(pill().attributes('data-rhythm-state')).toBe('meditating')
    expect(pill().classes()).toContain('is-meditating')
    expect(pill().find('i.ri-windy-line.is-breathing').exists()).toBe(true)
    expect(pill().find('.im-rhythm-aux').text()).toBe('冥想中')
    expect(pill().find('.im-rhythm-value').text()).toBe('04:32')
  })

  it('跨日重置与已下线态展示「就位」，旧服务端缺省 lastMeditateAt 优雅降级，并可一键启动冥想', async () => {
    const now = Date.parse('2026-12-30T09:10:00+08:00')
    vi.setSystemTime(now)
    const peer: im.Participant = {
      roomId: directRoom.id,
      memberId: 'xingye',
      name: '星野',
      joinedSeq: 0,
      readSeq: 0,
      lastWaterAt: 0,
      lastReadyAt: Date.parse('2026-12-29T20:00:00+08:00'),
      lastOfflineAt: null,
    }
    const mine: im.Participant = {
      roomId: directRoom.id,
      memberId: 'me',
      name: '林晓',
      joinedSeq: 0,
      readSeq: 0,
      lastWaterAt: 0,
      lastReadyAt: Date.parse('2026-12-29T09:00:00+08:00'),
      lastOfflineAt: Date.parse('2026-12-29T19:20:00+08:00'),
    }

    const wrapper = mount(DirectRhythmBar, {
      props: { room: directRoom, peer, mine },
      global: { stubs: { WaoPopover: popoverStub } },
    })

    const pill = wrapper.find('[data-testid="rhythm-pill-summary"]')
    expect(pill.attributes('data-rhythm-state')).toBe('offline')
    await pill.trigger('click')

    // 就位行展示「就位」与对方「跨日已重置」
    expect(wrapper.find('[data-testid="rhythm-action-ready"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rhythm-action-offline"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('跨日已重置')

    // 旧服务端自动禁用「记一次」，但 5 分钟静息与提醒对方仍可用
    expect(
      wrapper.find('[data-testid="rhythm-action-record-meditate"]').attributes('disabled'),
    ).toBeDefined()
    expect(
      wrapper.find('[data-testid="rhythm-action-remind-meditate"]').attributes('disabled'),
    ).toBeUndefined()
    expect(wrapper.text()).toContain('服务端尚未支持冥想同步')

    // 点击「5分钟」启动冥想 -> 顶栏胶囊立即切至 P1 冥想倒计时 05:00
    await wrapper.find('[data-testid="rhythm-action-start-meditate"]').trigger('click')
    await flushPromises()
    const restStore = useWaterRestReminder()
    expect(restStore.mode).toBe('resting-expanded')
    expect(restStore.shared.restRoomId).toBe(directRoom.id)
    expect(pill.attributes('data-rhythm-state')).toBe('meditating')
    expect(pill.find('.im-rhythm-value').text()).toBe('05:00')
  })

  it('覆盖长昵称、喝水冷却、10 秒提醒防连点与静息满 60 秒冥想操作栏', async () => {
    const now = Date.parse('2026-12-30T11:30:00+08:00')
    vi.setSystemTime(now)
    const enqueueSpy = vi.spyOn(useConversationOutbox(), 'enqueue').mockImplementation(() => ({}) as never)

    const peer: im.Participant = {
      roomId: directRoom.id,
      memberId: 'long-peer',
      name: '产品研发小王同学',
      joinedSeq: 0,
      readSeq: 0,
      lastWaterAt: Date.parse('2026-12-29T22:15:00+08:00'),
      lastReadyAt: Date.parse('2026-12-30T09:47:00+08:00'),
      lastOfflineAt: null,
      lastMeditateAt: Date.parse('2026-12-29T16:40:00+08:00'),
      meditateTodayCount: 0,
    }
    const mine: im.Participant = {
      roomId: directRoom.id,
      memberId: 'me',
      name: '林晓',
      joinedSeq: 0,
      readSeq: 0,
      lastWaterAt: now - (waterCooldownMs - 35_000), // 冷却内
      lastReadyAt: Date.parse('2026-12-30T09:00:00+08:00'),
      lastOfflineAt: null,
      lastMeditateAt: Date.parse('2026-12-30T10:15:00+08:00'),
      meditateTodayCount: 1,
    }

    const wrapper = mount(DirectRhythmBar, {
      props: { room: directRoom, peer, mine },
      global: { stubs: { WaoPopover: popoverStub } },
    })

    await wrapper.find('[data-testid="rhythm-pill-summary"]').trigger('click')

    // 喝水冷却按钮禁用且带冷却环
    const drinkBtn = wrapper.find('[data-testid="rhythm-action-drink"]')
    expect(drinkBtn.classes()).toContain('is-cooling')
    expect(drinkBtn.attributes('disabled')).toBeDefined()
    expect(drinkBtn.find('svg.rhythm-ring').exists()).toBe(true)
    expect(drinkBtn.text()).toContain('0:35')

    // 提醒喝水点击后立即进入 10s 防连点禁用态
    const remindWaterBtn = wrapper.find('[data-testid="rhythm-action-remind-water"]')
    expect(remindWaterBtn.attributes('aria-label')).toBe('提醒产品研发小王同学喝水')
    await remindWaterBtn.trigger('click')
    await flushPromises()
    expect(enqueueSpy).toHaveBeenCalledTimes(1)
    expect(remindWaterBtn.attributes('disabled')).toBeDefined()
    expect(remindWaterBtn.classes()).toContain('is-reminded')

    // 静息满 75 秒 -> 冥想行薄荷青高亮并展示展开 / 完成并记 / 提前结束三按钮
    const restStore = useWaterRestReminder()
    restStore.startMeditationRest(now - 75_000, directRoom)
    restStore.tickRest(now)
    await flushPromises()
    expect(wrapper.find('[data-testid="rhythm-row-meditate"]').classes()).toContain('is-meditating')
    expect(wrapper.find('[data-testid="rhythm-meditate-live-banner"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rhythm-meditate-expand"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rhythm-meditate-finish-record"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rhythm-meditate-end-early"]').exists()).toBe(true)
  })
})
