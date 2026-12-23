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

    // 点击喝水胶囊 -> 展开喝水面板
    await wrapper.find('[data-testid="rhythm-pill-water"]').trigger('click')
    expect(wrapper.find('[data-testid="rhythm-panel-water"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rhythm-action-drink"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rhythm-action-remind-water"]').text()).toContain('提醒星野喝水')

    // 浮层内切到冥想分段
    await wrapper.find('[data-testid="rhythm-tab-meditate"]').trigger('click')
    expect(wrapper.find('[data-testid="rhythm-panel-meditate"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('今日 1 次')
    expect(wrapper.text()).toContain('今日未冥想')

    // 浮层内切到就位分段：已就位态仅展示合法转换「我下线了」，无禁用假按钮
    await wrapper.find('[data-testid="rhythm-tab-ready"]').trigger('click')
    expect(wrapper.find('[data-testid="rhythm-panel-ready"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rhythm-action-offline"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rhythm-action-ready"]').exists()).toBe(false)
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

    // 启动 5 分钟闭眼冥想 -> 绑定 restRoomId 且顶栏胶囊切换为实时倒计时 05:00
    await wrapper.find('[data-testid="rhythm-action-start-meditate"]').trigger('click')
    await flushPromises()
    const restStore = useWaterRestReminder()
    expect(restStore.mode).toBe('resting-expanded')
    expect(restStore.shared.restRoomId).toBe(directRoom.id)
    expect(wrapper.find('[data-testid="rhythm-pill-meditate"]').classes()).toContain('is-resting')
    expect(wrapper.find('[data-testid="rhythm-pill-meditate"]').text()).toContain('05:00')
  })
})
