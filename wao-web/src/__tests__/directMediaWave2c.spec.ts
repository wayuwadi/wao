import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { AuthSession } from '@/api/auth'
import * as api from '@/api/directMedia'
import DirectCallMessageBubble from '@/components/chat/media/DirectCallMessageBubble.vue'
import DirectMediaLinkStatus from '@/components/chat/media/DirectMediaLinkStatus.vue'
import DirectMediaScreenStage from '@/components/chat/media/DirectMediaScreenStage.vue'
import DirectMediaSignal from '@/components/chat/media/DirectMediaSignal.vue'
import { useConversations } from '@/stores/conversations'
import { useDataStore } from '@/stores/data'
import { POINTER_PULSE_LIFETIME_MS, useDirectMedia } from '@/stores/directMedia'
import { useSessionStore } from '@/stores/session'

const push = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ push, currentRoute: { value: { name: 'communication', path: '/communication' } } }),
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

const ROOM = 'room-wave2c'
const PEER = { memberId: 'bob', name: '娃弟' }

function setupScreenStage(owner: 'me' | 'peer') {
  const store = useDirectMedia()
  store.peers = { [ROOM]: PEER }
  store.roomStates = {
    [ROOM]: {
      roomId: ROOM,
      transportMode: 'livekit',
      participants: [
        {
          memberId: 'bob',
          sessionId: 'bob-s1',
          cameraOn: false,
          screenOn: owner === 'peer',
          audioOn: false,
          watching: true,
          updatedAt: 1,
        },
      ],
      iceServers: [],
    },
  }
  store.activeRoomId = ROOM
  store.screenOn = owner === 'me'
  store.watching = owner === 'peer'
  store.connection = 'connected'
  return store
}

describe('Wave 2C：LiveKit 看屏轻标注、画质热切换、质量灯与通话结束气泡收口', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setActivePinia(createPinia())
    useSessionStore().account = { accountId: 'acc-1', member: { id: 'alice', name: '娃哥' } } as AuthSession
    push.mockClear()
  })

  afterEach(() => {
    useDirectMedia().$dispose()
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('观看方默认关闭激光笔；开启后移动/点击渲染光点与 1.2s 波纹；共享方关闭「允许对方标注」立即清屏并拒收', async () => {
    // 1. 观看方视角
    const viewerStore = setupScreenStage('peer')
    const viewer = mount(DirectMediaScreenStage, { props: { roomId: ROOM, peerName: PEER.name } })
    const toggle = viewer.get('[data-testid="dm-pointer-toggle"]')
    expect(toggle.attributes('aria-pressed')).toBe('false')
    expect(viewer.find('[data-testid="dm-screen-preset"]').exists()).toBe(false)

    // 开启激光笔
    await toggle.trigger('click')
    expect(viewerStore.pointerEnabled).toBe(true)
    expect(toggle.attributes('aria-pressed')).toBe('true')
    expect(viewer.get('[data-testid="dm-stage-main"]').classes()).toContain('is-pointer-active')

    // 模拟在共享画面上点击发射波纹（波纹激活时微角标仅展示一次，不与光点重复叠压）
    viewerStore.sendPointerEvent('pulse', 0.42, 0.36)
    await flushPromises()
    expect(viewer.find('[data-testid="dm-pointer-dot"]').exists()).toBe(true)
    expect(viewer.findAll('[data-testid="dm-pointer-pulse"]')).toHaveLength(1)
    expect(viewer.get('[data-testid="dm-pointer-pulse"]').text()).toContain('娃哥')
    expect(viewer.findAll('.dm-pointer-badge')).toHaveLength(1)

    // 1.2s 后波纹自动淡出移除
    vi.advanceTimersByTime(POINTER_PULSE_LIFETIME_MS + 20)
    await flushPromises()
    expect(viewer.findAll('[data-testid="dm-pointer-pulse"]')).toHaveLength(0)
    viewer.unmount()

    // 2. 共享方视角：默认允许对方标注，关闭后立即清屏并停止渲染远端光点
    const sharerStore = setupScreenStage('me')
    const sharer = mount(DirectMediaScreenStage, { props: { roomId: ROOM, peerName: PEER.name } })
    const allowBtn = sharer.get('[data-testid="dm-allow-pointer-toggle"]')
    expect(allowBtn.attributes('aria-pressed')).toBe('true')
    expect(sharer.find('[data-testid="dm-pointer-toggle"]').exists()).toBe(false)

    sharerStore.receivePointerEvent({ v: 1, kind: 'pulse', x: 0.5, y: 0.5, senderName: '娃弟', ts: Date.now() })
    await flushPromises()
    expect(sharer.find('[data-testid="dm-pointer-dot"]').exists()).toBe(true)
    expect(sharer.findAll('[data-testid="dm-pointer-pulse"]')).toHaveLength(1)

    // 关闭「允许对方标注」
    await allowBtn.trigger('click')
    await flushPromises()
    expect(sharerStore.allowRemotePointer).toBe(false)
    expect(sharer.find('[data-testid="dm-pointer-layer"]').exists()).toBe(false)
    expect(sharerStore.remotePointerDot).toBeNull()
    expect(sharerStore.pointerPulses).toHaveLength(0)

    // 关闭期间收到远端标注直接丢弃
    sharerStore.receivePointerEvent({ v: 1, kind: 'pulse', x: 0.3, y: 0.3, senderName: '娃弟', ts: Date.now() })
    expect(sharerStore.remotePointerDot).toBeNull()
    expect(sharerStore.pointerPulses).toHaveLength(0)
    sharer.unmount()
  })

  it('共享方「文档清晰 / 视频流畅」胶囊切换触发 setScreenPreset', async () => {
    const store = setupScreenStage('me')
    const spy = vi.spyOn(store, 'setScreenPreset')
    const wrapper = mount(DirectMediaScreenStage, { props: { roomId: ROOM, peerName: PEER.name } })

    const detailBtn = wrapper.get('[data-testid="dm-screen-preset-detail"]')
    const motionBtn = wrapper.get('[data-testid="dm-screen-preset-motion"]')
    expect(detailBtn.attributes('aria-checked')).toBe('true')
    expect(motionBtn.attributes('aria-checked')).toBe('false')

    await motionBtn.trigger('click')
    await flushPromises()
    expect(spy).toHaveBeenCalledWith('motion')
    expect(store.screenPreset).toBe('motion')
    expect(motionBtn.attributes('aria-checked')).toBe('true')

    await detailBtn.trigger('click')
    await flushPromises()
    expect(spy).toHaveBeenCalledWith('detail')
    expect(store.screenPreset).toBe('detail')
    wrapper.unmount()
  })

  it('3 色质量指示灯准确映射 good / poor / reconnecting，轻点展开统计浮卡展示 RTT / 丢包 / FPS / 码率', async () => {
    const good = mount(DirectMediaSignal, {
      props: {
        quality: { level: 'good', rttMs: 28, lossPct: 0.2, fps: 30 },
        status: 'connected',
        bitrateKbps: 2400,
      },
    })
    expect(good.get('[data-testid="dm-quality-lamp"]').attributes('data-lamp')).toBe('good')
    await good.get('[data-testid="dm-signal"]').trigger('click')
    expect(good.get('[data-testid="dm-signal"]').classes()).toContain('is-open')
    const cardText = good.get('[data-testid="dm-signal-card"]').text()
    expect(cardText).toContain('流畅')
    expect(cardText).toContain('28 毫秒')
    expect(cardText).toContain('30 帧/秒')
    expect(cardText).toContain('2400 kbps')
    good.unmount()

    const poor = mount(DirectMediaSignal, {
      props: {
        quality: { level: 'poor', rttMs: 460, lossPct: 9.5, fps: 12 },
        status: 'connected',
        bitrateKbps: 620,
      },
    })
    expect(poor.get('[data-testid="dm-quality-lamp"]').attributes('data-lamp')).toBe('poor')
    expect(poor.get('[data-testid="dm-signal-card"]').text()).toContain('波动')
    expect(poor.get('[data-testid="dm-signal-card"]').text()).toContain('620 kbps')
    poor.unmount()

    const reconnecting = mount(DirectMediaSignal, {
      props: {
        quality: { level: 'poor', rttMs: null, lossPct: null, fps: null },
        status: 'reconnecting',
        phase: 'reconnecting',
      },
    })
    expect(reconnecting.get('[data-testid="dm-quality-lamp"]').attributes('data-lamp')).toBe('reconnecting')
    expect(reconnecting.get('[data-testid="dm-signal-card"]').text()).toContain('重连中')
    expect(reconnecting.get('[data-testid="dm-signal-reconnecting-note"]').text()).toContain(
      '正在恢复媒体链路，重连后自动恢复统计',
    )
    reconnecting.unmount()
  })

  it('Wave 3A：重连态诊断浮卡补充 12px 弱色说明，且 align=start 透传给 WaoPopover 避让实时角标', async () => {
    const store = setupScreenStage('me')
    store.connection = 'reconnecting'
    const wrapper = mount(DirectMediaLinkStatus, {
      props: { tone: 'dark', align: 'start' },
      global: {
        stubs: {
          WaoPopover: {
            props: ['alignStart', 'width'],
            template: '<div data-testid="stub-popover" :data-align-start="String(alignStart)"><slot /></div>',
          },
        },
      },
    })
    await wrapper.get('[data-testid="dm-diag-toggle"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="stub-popover"]').attributes('data-align-start')).toBe('true')
    expect(wrapper.get('[data-testid="dm-diag-reconnecting-note"]').text()).toContain(
      '正在恢复媒体链路，重连后自动恢复统计',
    )
    wrapper.unmount()
  })

  it('DirectCallMessageBubble 仅在 status===ended 展示「记待办 / 录音纪要」微按钮，预填标题并挂接原消息', async () => {
    const data = useDataStore()
    const conversations = useConversations()
    const addTaskSpy = vi.spyOn(data, 'addTask').mockResolvedValue({
      task: { id: 't-call-1' } as never,
      persisted: true,
    })
    const stageConvSpy = vi.spyOn(conversations, 'stageOptimisticConversions').mockImplementation(() => undefined)
    const syncConvSpy = vi.spyOn(conversations, 'syncTodoConversion').mockResolvedValue(true)

    // 进行中与已取消严禁展示微按钮
    for (const status of ['active', 'canceled'] as const) {
      const w = mount(DirectCallMessageBubble, {
        props: {
          meta: { kind: 'direct_call', version: 1, callId: `c-${status}`, mode: 'video', status, durationSec: 90, startedAt: Date.now() },
          roomId: ROOM,
          mine: true,
          peer: PEER,
          sourceSeq: 88,
        },
      })
      expect(w.find('[data-testid="direct-call-ended-actions"]').exists()).toBe(false)
      w.unmount()
    }

    // 已结束态：展示「记待办」与「录音纪要」
    const ended = mount(DirectCallMessageBubble, {
      props: {
        meta: { kind: 'direct_call', version: 1, callId: 'c-ended-1', mode: 'screen', status: 'ended', durationSec: 495, peerJoined: true },
        roomId: ROOM,
        mine: false,
        peer: PEER,
        sourceSeq: 128,
      },
      global: {
        mocks: {
          $router: { push },
        },
      },
    })
    const endedActions = ended.get('[data-testid="direct-call-ended-actions"]')
    expect(endedActions.classes()).toContain('dc-ended-actions')
    expect(ended.get('[data-testid="direct-call-bubble"]').classes()).toContain('dc-bubble')

    await ended.get('[data-testid="direct-call-action-todo"]').trigger('click')
    await flushPromises()
    expect(addTaskSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '跟进「娃弟」共享屏幕（08:15）',
        owner: 'alice',
        sourceConversation: { roomId: ROOM, seqs: [128] },
      }),
    )
    expect(stageConvSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: ROOM }),
      [128],
      expect.objectContaining({ kind: 'todo', targetId: 't-call-1', targetTitle: '跟进「娃弟」共享屏幕（08:15）' }),
    )
    expect(syncConvSpy).toHaveBeenCalledWith(expect.objectContaining({ id: ROOM }), [128], 't-call-1', false)
    expect(ended.get('[data-testid="direct-call-action-todo"]').text()).toContain('已记待办')

    await ended.get('[data-testid="direct-call-action-recordings"]').trigger('click')
    expect(push).toHaveBeenCalledWith('/voice-recordings')
    ended.unmount()
  })
})
