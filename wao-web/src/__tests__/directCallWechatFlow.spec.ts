import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { AuthSession } from '@/api/auth'
import type { MessageMeta } from '@/api/conversations'
import * as api from '@/api/directMedia'
import DirectCallFloatingBanner from '@/components/chat/media/DirectCallFloatingBanner.vue'
import DirectCallMessageBubble from '@/components/chat/media/DirectCallMessageBubble.vue'
import DirectMediaTopbarControls from '@/components/chat/media/DirectMediaTopbarControls.vue'
import { useConversations } from '@/stores/conversations'
import {
  DIRECT_CALL_BANNER_DURATION_MS,
  DIRECT_CALL_COOLDOWN_MS,
  useDirectCallAlerts,
} from '@/stores/directCallAlerts'
import { useDirectMedia } from '@/stores/directMedia'
import { useSessionStore } from '@/stores/session'

const push = vi.fn(async () => undefined)
const mockRoute = { name: 'todo', path: '/todo', query: {} as Record<string, string> }
vi.mock('vue-router', () => ({ useRouter: () => ({ push, currentRoute: { value: mockRoute } }) }))

const playSoundMock = vi.fn(async () => undefined)
vi.mock('@/utils/notificationSound', () => ({
  playNotificationSound: () => playSoundMock(),
}))

vi.mock('@/api/directMedia', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/directMedia')>()
  return {
    ...actual,
    readDirectMediaState: vi.fn(),
    reportDirectMediaPresence: vi.fn(async () => null),
    sendDirectMediaSignal: vi.fn(async () => undefined),
    sendDirectMediaOfflineKeepalive: vi.fn(),
  }
})

const ROOM_A = 'dm-room-a'
const ROOM_B = 'dm-room-b'
const PEER = { memberId: 'bob', name: '娃弟' }

function makeState(
  roomId: string,
  participants: api.DirectMediaParticipant[],
  extra: { callId?: string | null; startedAt?: number | null } = {},
): api.DirectMediaState {
  return {
    roomId,
    participants,
    iceServers: [],
    callId: extra.callId ?? null,
    startedAt: extra.startedAt ?? null,
  }
}

describe('WAO 微信风通话图标、3 层通知感知与消息流通话气泡', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-30T17:00:00Z'))
    setActivePinia(createPinia())
    useSessionStore().account = { accountId: 'acc-1', member: { id: 'alice', name: '娃哥' } } as AuthSession
    const conv = useConversations()
    conv.state = {
      rooms: [
        {
          id: ROOM_A,
          direct: true,
          title: '娃弟',
          ownerId: 'alice',
          lastSeq: 10,
          updatedAt: '2026-12-30T17:00:00Z',
          joinedSeq: 0,
          readSeq: 10,
          pinned: false,
          muted: false,
          preview: 'hi',
          unread: 0,
        },
        {
          id: ROOM_B,
          direct: true,
          title: '静音好友',
          ownerId: 'alice',
          lastSeq: 5,
          updatedAt: '2026-12-30T17:00:00Z',
          joinedSeq: 0,
          readSeq: 5,
          pinned: false,
          muted: true,
          preview: 'muted',
          unread: 0,
        },
      ],
      people: [
        { roomId: ROOM_A, memberId: 'alice', name: '娃哥', joinedSeq: 0, readSeq: 10 },
        { roomId: ROOM_A, memberId: 'bob', name: '娃弟', joinedSeq: 0, readSeq: 10 },
        { roomId: ROOM_B, memberId: 'alice', name: '娃哥', joinedSeq: 0, readSeq: 5 },
        { roomId: ROOM_B, memberId: 'carol', name: '小卡', joinedSeq: 0, readSeq: 5 },
      ],
      calls: [],
    }
    vi.mocked(api.readDirectMediaState).mockResolvedValue(makeState(ROOM_A, []))
    push.mockClear()
    playSoundMock.mockClear()
    mockRoute.name = 'todo'
    mockRoute.path = '/todo'
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    delete window.waoDesktop
  })

  afterEach(() => {
    useDirectMedia().$dispose()
    useDirectCallAlerts().reset()
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    delete window.waoDesktop
  })

  it('API 归一化：normalizeDirectMediaState 保留 callId 与 startedAt，缺省归一为 null', () => {
    const active = api.normalizeDirectMediaState({
      roomId: ROOM_A,
      participants: [],
      iceServers: [],
      callId: 'call-uuid-123',
      startedAt: 1798620000000,
    })
    expect(active.callId).toBe('call-uuid-123')
    expect(active.startedAt).toBe(1798620000000)

    const idle = api.normalizeDirectMediaState({ roomId: ROOM_A, participants: [], iceServers: [] })
    expect(idle.callId).toBeNull()
    expect(idle.startedAt).toBeNull()
  })

  it('顶栏微信风复合图标 + 3 项直达轻菜单：点击立即主动开启语音/视频/共享屏幕，并覆盖聊天页内三态 peerInvite', async () => {
    const store = useDirectMedia()
    const startAudio = vi.spyOn(store, 'startAudioCall').mockResolvedValue()
    const startCamera = vi.spyOn(store, 'startCamera').mockResolvedValue()
    const startScreen = vi.spyOn(store, 'startScreenShare').mockResolvedValue()
    const watchPeer = vi.spyOn(store, 'watchPeer').mockResolvedValue()

    const wrapper = mount(DirectMediaTopbarControls, {
      props: { roomId: ROOM_A, peer: PEER, visible: true },
    })
    await flushPromises()

    // 语音通话
    await wrapper.get('[data-testid="dm-call-menu-trigger"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="dm-menu-audio"]').trigger('click')
    expect(startAudio).toHaveBeenCalledWith(ROOM_A, PEER)

    // 视频通话
    await wrapper.get('[data-testid="dm-call-menu-trigger"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="dm-menu-video"]').trigger('click')
    expect(startCamera).toHaveBeenCalledWith(ROOM_A, PEER)

    // 共享屏幕
    await wrapper.get('[data-testid="dm-call-menu-trigger"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="dm-menu-screen"]').trigger('click')
    expect(startScreen).toHaveBeenCalledWith(ROOM_A, PEER)

    // 三态 peerInvite：纯语音 -> 摄像头 -> 共享屏幕
    store.handleEvent({
      roomId: ROOM_A,
      event: 'state',
      data: makeState(
        ROOM_A,
        [{ memberId: 'bob', sessionId: 'b1', cameraOn: false, screenOn: false, audioOn: true, watching: true, updatedAt: 1 }],
        { callId: 'c-audio', startedAt: Date.now() },
      ),
    })
    await flushPromises()
    expect(wrapper.get('[data-testid="dm-invite-audio"]').text()).toContain('对方正在语音通话')
    expect(store.roomLiveCallMode(ROOM_A)).toBe('audio')
    await wrapper.get('[data-testid="dm-invite-audio"] button').trigger('click')
    expect(watchPeer).toHaveBeenCalledWith(ROOM_A, PEER)

    store.handleEvent({
      roomId: ROOM_A,
      event: 'state',
      data: makeState(
        ROOM_A,
        [{ memberId: 'bob', sessionId: 'b1', cameraOn: true, screenOn: false, audioOn: true, watching: true, updatedAt: 2 }],
        { callId: 'c-audio', startedAt: Date.now() },
      ),
    })
    await flushPromises()
    expect(wrapper.get('[data-testid="dm-invite-camera"]').text()).toContain('对方已开启摄像头')
    expect(store.roomLiveCallMode(ROOM_A)).toBe('video')

    store.handleEvent({
      roomId: ROOM_A,
      event: 'state',
      data: makeState(
        ROOM_A,
        [{ memberId: 'bob', sessionId: 'b1', cameraOn: true, screenOn: true, audioOn: true, watching: true, updatedAt: 3 }],
        { callId: 'c-audio', startedAt: Date.now() },
      ),
    })
    await flushPromises()
    expect(wrapper.get('[data-testid="dm-invite-screen"]').text()).toContain('对方正在共享屏幕')
    expect(store.roomLiveCallMode(ROOM_A)).toBe('screen')

    wrapper.unmount()
  })

  it('3 层克制通知：前台非聊天页弹可加入轻浮条、12s 自动收起、忽略静默同 callId、一键加入直达会话', async () => {
    const store = useDirectMedia()
    const watchPeer = vi.spyOn(store, 'watchPeer').mockResolvedValue()
    const wrapper = mount(DirectCallFloatingBanner)

    // 跨房间 SSE 到达（用户当前在 /todo，未打开 ROOM_A）
    store.handleEvent({
      roomId: ROOM_A,
      event: 'state',
      data: makeState(
        ROOM_A,
        [{ memberId: 'bob', sessionId: 'b1', cameraOn: true, screenOn: false, audioOn: false, watching: true, updatedAt: 1 }],
        { callId: 'call-1', startedAt: Date.now() },
      ),
    })
    await flushPromises()

    const banner = wrapper.get('[data-testid="dm-cross-page-banner"]')
    expect(banner.text()).toContain('娃弟')
    expect(banner.text()).toContain('正在视频通话')
    expect(playSoundMock).toHaveBeenCalledTimes(1)

    // 同 callId 升级到共享屏幕 -> 原地更新文案，不重复响铃
    store.handleEvent({
      roomId: ROOM_A,
      event: 'state',
      data: makeState(
        ROOM_A,
        [{ memberId: 'bob', sessionId: 'b1', cameraOn: true, screenOn: true, audioOn: false, watching: true, updatedAt: 2 }],
        { callId: 'call-1', startedAt: Date.now() },
      ),
    })
    await flushPromises()
    expect(wrapper.get('[data-testid="dm-cross-page-banner"]').text()).toContain('正在共享屏幕')
    expect(playSoundMock).toHaveBeenCalledTimes(1)

    // 点击「一键加入」-> 跳转私聊并触发 watchPeer，收起浮条
    await wrapper.get('[data-testid="dm-banner-join"]').trigger('click')
    await flushPromises()
    expect(push).toHaveBeenCalledWith({ path: '/communication', query: { room: ROOM_A } })
    expect(watchPeer).toHaveBeenCalledWith(ROOM_A, { memberId: 'bob', name: '娃弟' })
    expect(wrapper.find('[data-testid="dm-cross-page-banner"]').exists()).toBe(false)

    // 15s 冷却后新通话到达 -> 12s 自动收起
    vi.advanceTimersByTime(DIRECT_CALL_COOLDOWN_MS + 100)
    store.handleEvent({
      roomId: ROOM_A,
      event: 'state',
      data: makeState(
        ROOM_A,
        [{ memberId: 'bob', sessionId: 'b2', cameraOn: false, screenOn: false, audioOn: true, watching: true, updatedAt: 3 }],
        { callId: 'call-2', startedAt: Date.now() },
      ),
    })
    await flushPromises()
    expect(wrapper.get('[data-testid="dm-cross-page-banner"]').text()).toContain('正在语音通话')
    vi.advanceTimersByTime(DIRECT_CALL_BANNER_DURATION_MS + 50)
    await flushPromises()
    expect(wrapper.find('[data-testid="dm-cross-page-banner"]').exists()).toBe(false)

    // 再过 15s 冷却后新通话到达 -> 点忽略静默本次 callId
    vi.advanceTimersByTime(DIRECT_CALL_COOLDOWN_MS + 100)
    store.handleEvent({
      roomId: ROOM_A,
      event: 'state',
      data: makeState(
        ROOM_A,
        [{ memberId: 'bob', sessionId: 'b3', cameraOn: true, screenOn: false, audioOn: false, watching: true, updatedAt: 4 }],
        { callId: 'call-3', startedAt: Date.now() },
      ),
    })
    await flushPromises()
    await wrapper.get('[data-testid="dm-banner-dismiss"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="dm-cross-page-banner"]').exists()).toBe(false)
    // 同 callId 再次收到 SSE 不再弹出
    store.handleEvent({
      roomId: ROOM_A,
      event: 'state',
      data: makeState(
        ROOM_A,
        [{ memberId: 'bob', sessionId: 'b3', cameraOn: true, screenOn: true, audioOn: false, watching: true, updatedAt: 5 }],
        { callId: 'call-3', startedAt: Date.now() },
      ),
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="dm-cross-page-banner"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('3 层克制通知护栏：静音房免打扰、15s 同房冷却、绝不给自己发起弹通知、后台发桌面通知', async () => {
    const store = useDirectMedia()
    const notifyCommunication = vi.fn(async () => undefined)
    window.waoDesktop = { notifyCommunication } as unknown as Window['waoDesktop']
    const wrapper = mount(DirectCallFloatingBanner)

    // 1. 静音房（ROOM_B.muted = true）完全免打扰
    store.handleEvent({
      roomId: ROOM_B,
      event: 'state',
      data: makeState(
        ROOM_B,
        [{ memberId: 'carol', sessionId: 'c1', cameraOn: true, screenOn: false, audioOn: false, watching: true, updatedAt: 1 }],
        { callId: 'muted-call', startedAt: Date.now() },
      ),
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="dm-cross-page-banner"]').exists()).toBe(false)
    expect(notifyCommunication).not.toHaveBeenCalled()
    expect(playSoundMock).not.toHaveBeenCalled()

    // 2. 自己独自发起绝不弹通知
    store.handleEvent({
      roomId: ROOM_A,
      event: 'state',
      data: makeState(
        ROOM_A,
        [{ memberId: 'alice', sessionId: 'a1', cameraOn: true, screenOn: false, audioOn: false, watching: true, updatedAt: 1 }],
        { callId: 'self-call', startedAt: Date.now() },
      ),
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="dm-cross-page-banner"]').exists()).toBe(false)
    expect(notifyCommunication).not.toHaveBeenCalled()

    // 3. 后台非聚焦窗口 -> 触发 desktopHost().notifyCommunication
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    store.handleEvent({
      roomId: ROOM_A,
      event: 'state',
      data: makeState(
        ROOM_A,
        [{ memberId: 'bob', sessionId: 'b1', cameraOn: true, screenOn: false, audioOn: false, watching: true, updatedAt: 2 }],
        { callId: 'bg-call-1', startedAt: Date.now() },
      ),
    })
    await flushPromises()
    expect(notifyCommunication).toHaveBeenCalledTimes(1)
    expect(notifyCommunication).toHaveBeenCalledWith(ROOM_A, '娃弟 开启了视频通话，点击加入')

    // 4. 15s 冷却内新 callId 被抑制
    vi.advanceTimersByTime(5_000)
    store.handleEvent({
      roomId: ROOM_A,
      event: 'state',
      data: makeState(
        ROOM_A,
        [{ memberId: 'bob', sessionId: 'b2', cameraOn: false, screenOn: true, audioOn: false, watching: true, updatedAt: 3 }],
        { callId: 'bg-call-2', startedAt: Date.now() },
      ),
    })
    await flushPromises()
    expect(notifyCommunication).toHaveBeenCalledTimes(1)

    // 5. 前台位于 /communication 聊天页时，不弹跨页浮条（避免遮挡顶栏，改由左侧列表微标与页内提示承载）
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    useDirectCallAlerts().setOnChatPage(true)
    vi.advanceTimersByTime(DIRECT_CALL_COOLDOWN_MS + 100)
    store.handleEvent({
      roomId: ROOM_A,
      event: 'state',
      data: makeState(
        ROOM_A,
        [{ memberId: 'bob', sessionId: 'b3', cameraOn: true, screenOn: false, audioOn: false, watching: true, updatedAt: 4 }],
        { callId: 'chat-page-call-1', startedAt: Date.now() },
      ),
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="dm-cross-page-banner"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('微信风消息流通话气泡：完整覆盖进行中实时计时/行内加入、通话时长、共享屏幕、伴随视频/语音与已取消', async () => {
    const store = useDirectMedia()
    const watchPeer = vi.spyOn(store, 'watchPeer').mockResolvedValue()
    const startedAt = Date.now() - 84_000 // 01:24

    // 1. 接收方看到的进行中视频气泡：呼吸绿点 + 实时计时 + 行内「加入」按钮
    const livePeer = mount(DirectCallMessageBubble, {
      props: {
        meta: {
          kind: 'direct_call',
          version: 1,
          callId: 'c-live',
          mode: 'video',
          status: 'active',
          startedAt,
          endedAt: null,
          durationSec: 0,
          peerJoined: false,
          initiatorId: 'bob',
        },
        roomId: ROOM_A,
        mine: false,
        peer: PEER,
      },
    })
    expect(livePeer.get('[data-testid="direct-call-bubble-label"]').text()).toBe('视频通话中 01:24')
    expect(livePeer.find('.dc-live-dot').exists()).toBe(true)
    const joinBtn = livePeer.get('[data-testid="direct-call-bubble-join"]')
    await joinBtn.trigger('click')
    expect(watchPeer).toHaveBeenCalledWith(ROOM_A, PEER)

    // 1 秒后实时递增为 01:25
    vi.advanceTimersByTime(1000)
    await flushPromises()
    expect(livePeer.get('[data-testid="direct-call-bubble-label"]').text()).toBe('视频通话中 01:25')
    livePeer.unmount()

    // 2. 发起方自己看到的进行中气泡不显示「加入」按钮
    const liveMine = mount(DirectCallMessageBubble, {
      props: {
        meta: { kind: 'direct_call', version: 1, callId: 'c-live', mode: 'screen', status: 'active', startedAt, peerJoined: false, initiatorId: 'alice' },
        roomId: ROOM_A,
        mine: true,
        peer: PEER,
      },
    })
    expect(liveMine.get('[data-testid="direct-call-bubble-label"]').text()).toBe('共享屏幕中 01:25')
    expect(liveMine.find('[data-testid="direct-call-bubble-join"]').exists()).toBe(false)
    liveMine.unmount()

    // 3. 结束定格态（双方均加入 / 共享屏幕 / 伴随视频 / 伴随语音 / 已取消）
    const cases: Array<{ meta: MessageMeta; expected: string }> = [
      {
        meta: { kind: 'direct_call', version: 1, callId: 'e1', mode: 'video', status: 'ended', durationSec: 846, peerJoined: true },
        expected: '通话时长 14:06',
      },
      {
        meta: { kind: 'direct_call', version: 1, callId: 'e2', mode: 'screen', status: 'ended', durationSec: 495, peerJoined: true },
        expected: '共享屏幕 08:15',
      },
      {
        meta: { kind: 'direct_call', version: 1, callId: 'e3', mode: 'video', status: 'ended', durationSec: 42, peerJoined: false },
        expected: '伴随视频 00:42',
      },
      {
        meta: { kind: 'direct_call', version: 1, callId: 'e4', mode: 'audio', status: 'ended', durationSec: 30, peerJoined: false },
        expected: '伴随语音 00:30',
      },
      {
        meta: { kind: 'direct_call', version: 1, callId: 'e5', mode: 'video', status: 'canceled', durationSec: 3, peerJoined: false },
        expected: '已取消',
      },
    ]

    for (const c of cases) {
      const w = mount(DirectCallMessageBubble, {
        props: { meta: c.meta, roomId: ROOM_A, mine: true, peer: PEER },
      })
      expect(w.get('[data-testid="direct-call-bubble-label"]').text()).toBe(c.expected)
      expect(w.find('.dc-live-dot').exists()).toBe(false)
      expect(w.find('[data-testid="direct-call-bubble-join"]').exists()).toBe(false)
      w.unmount()
    }
  })

  it('R2 回归：顶栏活跃复合图标无 .dm-call-icon-dot 叠压、3 项菜单收紧为 136px/16px 图标且窄宽断点为 760px', async () => {
    const store = useDirectMedia()
    store.peers = { [ROOM_A]: PEER }
    store.activeRoomId = ROOM_A
    store.cameraOn = true
    store.watching = true

    const wrapper = mount(DirectMediaTopbarControls, {
      props: { roomId: ROOM_A, peer: PEER, visible: true },
    })
    await flushPromises()

    const trigger = wrapper.get('[data-testid="dm-call-menu-trigger"]')
    expect(trigger.classes()).toContain('is-live')
    expect(trigger.find('.dm-call-icon-dot').exists()).toBe(false)

    await trigger.trigger('click')
    await flushPromises()
    const menu = wrapper.get('[data-testid="dm-call-menu"]')
    expect(menu.classes()).toContain('dm-call-popover')
    expect(menu.attributes('style')).toContain('width: 136px')
    expect(wrapper.get('[data-testid="dm-menu-video"]').classes()).toContain('is-active')
    expect(wrapper.find('[data-testid="dm-menu-video"] .dm-call-menu-active-dot').exists()).toBe(true)
    for (const svg of wrapper.findAll('.dm-call-menu-item svg')) {
      expect(svg.attributes('width')).toBe('16')
      expect(svg.attributes('height')).toBe('16')
    }
    wrapper.unmount()

    const sfcPath = resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../components/chat/media/DirectMediaTopbarControls.vue',
    )
    const sfcSource = readFileSync(sfcPath, 'utf8')
    expect(sfcSource).toContain('@container water-heading (max-width: 760px)')
    expect(sfcSource).not.toContain('dm-call-icon-dot')
  })

  it('R2 回归：跨页轻浮条动态避让顶部搜索框（宽屏右上 / 窄屏底部）并截断超长昵称保留完整动作文案', async () => {
    const origWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })

    // 在顶部居中放置模拟 /todo 搜索框障碍物
    const searchInput = document.createElement('input')
    searchInput.type = 'search'
    searchInput.placeholder = '搜索任务'
    searchInput.getBoundingClientRect = () =>
      ({ left: 560, right: 880, top: 12, bottom: 44, width: 320, height: 32, x: 560, y: 12, toJSON: () => ({}) }) as DOMRect
    document.body.appendChild(searchInput)

    const longName = '欧阳星河·跨端架构设计与视觉终审超长昵称测试'
    const alerts = useDirectCallAlerts()
    alerts.showBanner({
      roomId: ROOM_A,
      callId: 'r2-placement-1',
      peer: { memberId: 'dave', name: longName },
      mode: 'video',
      startedAt: Date.now(),
    })

    const wrapper = mount(DirectCallFloatingBanner, { attachTo: document.body })
    await flushPromises()

    const banner = wrapper.get('[data-testid="dm-cross-page-banner"]')
    expect(banner.attributes('data-placement')).toBe('top-right')
    expect(wrapper.get('[data-testid="dm-banner-peer"]').text()).toBe(longName)
    expect(wrapper.get('[data-testid="dm-banner-peer"]').attributes('title')).toBe(longName)
    expect(wrapper.get('[data-testid="dm-banner-action"]').text()).toBe('正在视频通话')

    // 切到窄屏（760px）顶部居中仍有障碍物 -> 自动退居底部居中 bottom-center
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 760 })
    searchInput.getBoundingClientRect = () =>
      ({ left: 220, right: 540, top: 12, bottom: 44, width: 320, height: 32, x: 220, y: 12, toJSON: () => ({}) }) as DOMRect
    window.dispatchEvent(new Event('resize'))
    vi.advanceTimersByTime(50)
    await flushPromises()
    expect(wrapper.get('[data-testid="dm-cross-page-banner"]').attributes('data-placement')).toBe('bottom-center')

    // 移除障碍物恢复宽屏 -> 回到 top-center
    searchInput.remove()
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
    window.dispatchEvent(new Event('resize'))
    vi.advanceTimersByTime(50)
    await flushPromises()
    expect(wrapper.get('[data-testid="dm-cross-page-banner"]').attributes('data-placement')).toBe('top-center')

    wrapper.unmount()
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth })
  })
})
