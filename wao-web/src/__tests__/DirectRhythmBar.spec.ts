import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { AuthSession } from '@/api/auth'
import * as im from '@/api/conversations'
import DirectRhythmBar from '@/components/chat/DirectRhythmBar.vue'
import { clearToasts } from '@/composables/toast'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { useWaterRestReminder } from '@/stores/waterRestReminder'

const directRoom: im.Room = {
  id: 'room-direct-1',
  title: '星野',
  direct: true,
  ownerId: 'me',
  joinedSeq: 0,
  readSeq: 0,
  lastSeq: 3,
  updatedAt: '2026-12-23T10:51:00Z',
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

describe('DirectRhythmBar 与 DirectRhythmPopover 单行胶囊与分段浮层交互', () => {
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

  it('渲染 3 枚状态胶囊与极窄聚合胶囊，点击不同胶囊落在对应分段并可切换', async () => {
    const now = Date.parse('2026-12-23T11:15:00+08:00')
    vi.setSystemTime(now)
    const peer: im.Participant = {
      roomId: directRoom.id,
      memberId: 'xingye',
      name: '星野',
      joinedSeq: 0,
      readSeq: 0,
      lastWaterAt: Date.parse('2026-12-23T10:32:00+08:00'),
      lastReadyAt: Date.parse('2026-12-23T09:47:00+08:00'),
      lastOfflineAt: null,
      lastMeditateAt: Date.parse('2026-12-22T16:40:00+08:00'),
      meditateTodayCount: 0,
    }
    const mine: im.Participant = {
      roomId: directRoom.id,
      memberId: 'me',
      name: '林晓',
      joinedSeq: 0,
      readSeq: 0,
      lastWaterAt: Date.parse('2026-12-23T10:51:00+08:00'),
      lastReadyAt: Date.parse('2026-12-23T09:00:00+08:00'),
      lastOfflineAt: null,
      lastMeditateAt: Date.parse('2026-12-23T10:15:00+08:00'),
      meditateTodayCount: 1,
    }

    const wrapper = mount(DirectRhythmBar, {
      props: { room: directRoom, peer, mine },
      global: { stubs: { WaoPopover: popoverStub } },
    })

    expect(wrapper.find('[data-testid="rhythm-pill-water"]').text()).toContain('喝水')
    expect(wrapper.find('[data-testid="rhythm-pill-meditate"]').text()).toContain('1次')
    expect(wrapper.find('[data-testid="rhythm-pill-ready"]').text()).toContain('已就位')
    expect(wrapper.find('[data-testid="rhythm-pill-summary"]').exists()).toBe(true)

    // 点击喝水胶囊 -> 展开喝水面板，提醒文案紧凑且 aria-label 保留对方完整昵称
    await wrapper.find('[data-testid="rhythm-pill-water"]').trigger('click')
    expect(wrapper.find('[data-testid="rhythm-panel-water"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rhythm-action-drink"]').exists()).toBe(true)
    const remindWaterBtn = wrapper.find('[data-testid="rhythm-action-remind-water"]')
    expect(remindWaterBtn.text()).toContain('提醒喝水')
    expect(remindWaterBtn.attributes('aria-label')).toBe('提醒星野喝水')
    expect(wrapper.find('[data-testid="rhythm-pill-water"]').classes()).toContain('is-open')

    // 浮层内切到冥想分段，含提醒图标并保持同一锚点不关闭
    await wrapper.find('[data-testid="rhythm-tab-meditate"]').trigger('click')
    expect(wrapper.find('[data-testid="rhythm-panel-meditate"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('今日 1 次')
    expect(wrapper.text()).toContain('今日未冥想')
    expect(wrapper.find('[data-testid="rhythm-action-remind-meditate"] i.ri-notification-3-line').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rhythm-pill-meditate"]').classes()).toContain('is-open')

    // 浮层内切到就位分段：已就位态仅展示合法转换「我下线了」，无禁用假按钮
    await wrapper.find('[data-testid="rhythm-tab-ready"]').trigger('click')
    expect(wrapper.find('[data-testid="rhythm-panel-ready"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rhythm-action-offline"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rhythm-action-ready"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="rhythm-action-remind-ready"]').text()).toContain('提醒就位')
  })

  it('跨日重置或已下线态：就位面板仅展示「我就位了」，对方隔夜旧就位也按跨日重置识别', async () => {
    const now = Date.parse('2026-12-23T09:10:00+08:00')
    vi.setSystemTime(now)
    const peer: im.Participant = {
      roomId: directRoom.id,
      memberId: 'xingye',
      name: '星野',
      joinedSeq: 0,
      readSeq: 0,
      lastWaterAt: 0,
      lastReadyAt: Date.parse('2026-12-22T20:00:00+08:00'),
      lastOfflineAt: null,
      lastMeditateAt: null,
      meditateTodayCount: 0,
    }
    const mine: im.Participant = {
      roomId: directRoom.id,
      memberId: 'me',
      name: '林晓',
      joinedSeq: 0,
      readSeq: 0,
      lastWaterAt: 0,
      lastReadyAt: Date.parse('2026-12-22T09:00:00+08:00'),
      lastOfflineAt: Date.parse('2026-12-22T19:20:00+08:00'),
      lastMeditateAt: null,
      meditateTodayCount: 0,
    }

    const wrapper = mount(DirectRhythmBar, {
      props: { room: directRoom, peer, mine },
      global: { stubs: { WaoPopover: popoverStub } },
    })

    expect(wrapper.find('[data-testid="rhythm-pill-ready"]').text()).toContain('已下线')
    await wrapper.find('[data-testid="rhythm-pill-ready"]').trigger('click')
    expect(wrapper.find('[data-testid="rhythm-action-ready"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rhythm-action-offline"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('跨日已重置')
  })

  it('未就位也可从顶栏启动 5 分钟冥想并实时同步倒计时胶囊，旧服务端缺省 lastMeditateAt 优雅降级', async () => {
    const now = Date.parse('2026-12-23T11:20:00+08:00')
    vi.setSystemTime(now)
    const peer: im.Participant = {
      roomId: directRoom.id,
      memberId: 'xingye',
      name: '星野',
      joinedSeq: 0,
      readSeq: 0,
      lastWaterAt: 0,
      lastReadyAt: null,
      lastOfflineAt: null,
    }
    // 旧服务端：lastMeditateAt 为 undefined
    const mine: im.Participant = {
      roomId: directRoom.id,
      memberId: 'me',
      name: '林晓',
      joinedSeq: 0,
      readSeq: 0,
      lastWaterAt: 0,
      lastReadyAt: null,
      lastOfflineAt: null,
    }

    const wrapper = mount(DirectRhythmBar, {
      props: { room: directRoom, peer, mine },
      global: { stubs: { WaoPopover: popoverStub } },
    })

    await wrapper.find('[data-testid="rhythm-pill-meditate"]').trigger('click')
    // 旧服务端自动禁用「记一次冥想」，但本地 5 分钟静息与提醒对方仍可用
    expect(wrapper.find('[data-testid="rhythm-action-record-meditate"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="rhythm-action-remind-meditate"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.text()).toContain('服务端尚未支持冥想同步')

    // 启动 5 分钟闭眼冥想 -> 绑定 restRoomId 且顶栏胶囊切换为实时倒计时 05:00（风图标呼吸，无多余圆点）
    await wrapper.find('[data-testid="rhythm-action-start-meditate"]').trigger('click')
    await flushPromises()
    const restStore = useWaterRestReminder()
    expect(restStore.mode).toBe('resting-expanded')
    expect(restStore.shared.restRoomId).toBe(directRoom.id)
    expect(wrapper.find('[data-testid="rhythm-pill-meditate"]').classes()).toContain('is-resting')
    expect(wrapper.find('[data-testid="rhythm-pill-meditate"]').text()).toContain('05:00')
    expect(wrapper.find('[data-testid="rhythm-pill-meditate"] i.ri-windy-line.is-breathing').exists()).toBe(true)
    expect(wrapper.find('.im-rhythm-breath-dot').exists()).toBe(false)
  })

  it('长昵称压力、喝水冷却态 is-cooling 与静息满 60 秒冥想浮层三按钮栈渲染正确', async () => {
    const now = Date.parse('2026-12-23T11:30:00+08:00')
    vi.setSystemTime(now)
    const peer: im.Participant = {
      roomId: directRoom.id,
      memberId: 'long-peer',
      name: '产品研发小王同学',
      joinedSeq: 0,
      readSeq: 0,
      lastWaterAt: Date.parse('2026-12-22T22:15:00+08:00'),
      lastReadyAt: Date.parse('2026-12-23T09:47:00+08:00'),
      lastOfflineAt: null,
      lastMeditateAt: Date.parse('2026-12-22T16:40:00+08:00'),
      meditateTodayCount: 0,
    }
    const mine: im.Participant = {
      roomId: directRoom.id,
      memberId: 'me',
      name: '林晓',
      joinedSeq: 0,
      readSeq: 0,
      lastWaterAt: now - 45_000, // 5 分钟冷却内
      lastReadyAt: Date.parse('2026-12-23T09:00:00+08:00'),
      lastOfflineAt: null,
      lastMeditateAt: Date.parse('2026-12-23T10:15:00+08:00'),
      meditateTodayCount: 1,
    }

    const wrapper = mount(DirectRhythmBar, {
      props: { room: directRoom, peer, mine },
      global: { stubs: { WaoPopover: popoverStub } },
    })

    // 喝水页签：冷却按钮携带 is-cooling，提醒按钮精简为「提醒喝水」并保留完整昵称 aria-label
    await wrapper.find('[data-testid="rhythm-pill-water"]').trigger('click')
    const drinkBtn = wrapper.find('[data-testid="rhythm-action-drink"]')
    expect(drinkBtn.classes()).toContain('is-cooling')
    expect(drinkBtn.text()).toContain('后可记')
    expect(wrapper.find('[data-testid="rhythm-action-remind-water"]').text()).toBe('提醒喝水')
    expect(wrapper.find('[data-testid="rhythm-action-remind-water"]').attributes('aria-label')).toBe(
      '提醒产品研发小王同学喝水',
    )

    // 静息满 75 秒 -> 切入冥想页签展示实时横幅与 3 按钮栈
    const restStore = useWaterRestReminder()
    restStore.startMeditationRest(now - 75_000, directRoom)
    restStore.tickRest(now)
    await flushPromises()
    await wrapper.find('[data-testid="rhythm-tab-meditate"]').trigger('click')
    expect(wrapper.find('[data-testid="rhythm-meditate-live-banner"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rhythm-meditate-expand"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rhythm-meditate-finish-record"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rhythm-meditate-end-early"]').exists()).toBe(true)
  })
})
