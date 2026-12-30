import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { AuthSession } from '@/api/auth'
import * as api from '@/api/directMedia'
import { confirmDialog } from '@/composables/confirmAction'
import { clearToasts, useToastHost } from '@/composables/toast'
import {
  DIRECT_MEDIA_HEARTBEAT_MS,
  DIRECT_MEDIA_PIP_SCOPE_KEY,
  NATIVE_PIP_HEARTBEAT_MS,
  REACTION_LIFETIME_MS,
  useDirectMedia,
} from '@/stores/directMedia'
import { useSessionStore } from '@/stores/session'
import type { DirectMediaParticipant, DirectMediaState } from '@/api/directMedia'
import type { WaoDirectMediaBridge } from '@/types/directMedia'
import { FakePeerConnection, FakeSender, FakeStream, FakeTrack, jpegFrame, settle } from './directMediaFakes'

vi.mock('@/api/directMedia', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/directMedia')>()
  return {
    ...actual,
    readDirectMediaState: vi.fn(),
    reportDirectMediaPresence: vi.fn(),
    sendDirectMediaSignal: vi.fn(),
    sendDirectMediaOfflineKeepalive: vi.fn(),
    readDirectMediaSignals: vi.fn(),
  }
})

vi.mock('@/composables/confirmAction', () => ({ confirmDialog: vi.fn() }))

const ROOM = 'room-direct-1'
const PEER = { memberId: 'bob', name: '娃弟' }
const readState = vi.mocked(api.readDirectMediaState)
const presence = vi.mocked(api.reportDirectMediaPresence)
const signal = vi.mocked(api.sendDirectMediaSignal)
const keepalive = vi.mocked(api.sendDirectMediaOfflineKeepalive)
const inbox = vi.mocked(api.readDirectMediaSignals)
const confirm = vi.mocked(confirmDialog)

function participant(overrides: Partial<DirectMediaParticipant> = {}): DirectMediaParticipant {
  return {
    memberId: 'bob',
    sessionId: 'bob-session',
    cameraOn: false,
    screenOn: false,
    audioOn: false,
    watching: false,
    updatedAt: 1,
    ...overrides,
  }
}

function state(participants: DirectMediaParticipant[]): DirectMediaState {
  return { roomId: ROOM, participants, iceServers: [{ urls: 'stun:stun.example.com:3478' }] }
}

function createMediaDevices() {
  const tracks: FakeTrack[] = []
  const media = {
    tracks,
    getUserMedia: vi.fn(async (constraints: MediaStreamConstraints) => {
      const isVideo = !!constraints.video
      const requested =
        typeof constraints.video === 'object'
          ? (constraints.video.deviceId as { exact?: string } | undefined)?.exact
          : typeof constraints.audio === 'object'
            ? (constraints.audio.deviceId as { exact?: string } | undefined)?.exact
            : undefined
      const track = new FakeTrack(isVideo ? 'video' : 'audio', {
        deviceId: requested ?? (isVideo ? 'cam-1' : 'mic-1'),
      })
      tracks.push(track)
      return new FakeStream([track])
    }),
    getDisplayMedia: vi.fn(async () => {
      const track = new FakeTrack('video', { label: 'screen:1:0' })
      tracks.push(track)
      return new FakeStream([track])
    }),
    enumerateDevices: vi.fn(async () => [
      { kind: 'videoinput', deviceId: 'cam-1', label: 'FaceTime 高清摄像头' },
      { kind: 'videoinput', deviceId: 'cam-2', label: '外接 USB 摄像头' },
      { kind: 'audioinput', deviceId: 'mic-1', label: 'MacBook 麦克风' },
      { kind: 'audiooutput', deviceId: 'spk-1', label: 'MacBook 扬声器' },
    ]),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }
  return media
}

let media: ReturnType<typeof createMediaDevices>

function last<T>(items: readonly T[]): T | undefined {
  return items[items.length - 1]
}

function lastPresence() {
  return last(presence.mock.calls)?.[1]
}

function senderFor(kind: 'audio' | 'video', index = 0) {
  const pc = last(FakePeerConnection.instances)!
  return pc.transceivers.filter((item) => item.kind === kind)[index]?.sender as FakeSender | undefined
}

function offersSent() {
  return signal.mock.calls.filter(([, body]) => body.kind === 'offer').length
}

function toastTexts() {
  return useToastHost().items.map((item) => item.text)
}

function installBridge(overrides: Partial<WaoDirectMediaBridge> = {}) {
  const handlers: {
    frame?: (frame: ReturnType<typeof jpegFrame>) => void
    system?: (reason: 'sleep' | 'lock' | 'window-close' | 'logout') => void
  } = {}
  const offFrame = vi.fn()
  const bridge = {
    getCapabilities: vi.fn(async () => ({ nativeScreenCapture: true, screenPermission: 'granted' })),
    listScreenSources: vi.fn(async () => [
      { id: 'display-1', kind: 'display' as const, title: '内建视网膜显示器', width: 2880, height: 1800 },
      { id: 'window-9', kind: 'window' as const, title: 'RoomThread.vue', appName: 'Cursor', width: 1600, height: 1000 },
    ]),
    startScreenCapture: vi.fn(async () => ({ captureId: 'cap-1', width: 2880, height: 1800 })),
    onScreenFrame: vi.fn((cb: (frame: ReturnType<typeof jpegFrame>) => void) => {
      handlers.frame = cb
      return offFrame
    }),
    stopScreenCapture: vi.fn(async () => undefined),
    openPrivacySettings: vi.fn(async () => undefined),
    onSystemStopRequested: vi.fn((cb: (reason: 'sleep' | 'lock' | 'window-close' | 'logout') => void) => {
      handlers.system = cb
      return () => undefined
    }),
    ...overrides,
  }
  window.waoDirectMedia = bridge
  return { bridge, handlers, offFrame }
}

describe('useDirectMedia · 双人私聊伴随媒体', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    setActivePinia(createPinia())
    useSessionStore().account = { accountId: 'acc-1', member: { id: 'alice', name: '娃哥' } } as AuthSession
    FakePeerConnection.instances = []
    vi.stubGlobal('MediaStream', FakeStream)
    vi.stubGlobal('RTCPeerConnection', FakePeerConnection)
    media = createMediaDevices()
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: media })
    readState.mockResolvedValue(state([]))
    presence.mockResolvedValue(null)
    signal.mockResolvedValue()
    confirm.mockResolvedValue(true)
    clearToasts()
  })

  afterEach(() => {
    try {
      useDirectMedia().$dispose()
    } catch {
      /* 已释放 */
    }
    delete window.waoDirectMedia
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined })
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    vi.useRealTimers()
    clearToasts()
  })

  it('开启摄像头默认静音：只请求视频不请求麦克风，上报 cameraOn + watching，并以 10 秒心跳保活', async () => {
    const store = useDirectMedia()
    await store.startCamera(ROOM, PEER)
    expect(media.getUserMedia).toHaveBeenCalledTimes(1)
    const constraints = media.getUserMedia.mock.calls[0]![0]
    expect(constraints.audio).toBe(false)
    expect(constraints.video).toBeTruthy()
    expect(lastPresence()).toEqual({
      sessionId: store.sessionId,
      cameraOn: true,
      screenOn: false,
      audioOn: false,
      watching: true,
    })
    expect(store.micOn).toBe(false)
    expect(store.engaged).toBe(true)
    const before = presence.mock.calls.length
    await vi.advanceTimersByTimeAsync(DIRECT_MEDIA_HEARTBEAT_MS)
    await vi.advanceTimersByTimeAsync(DIRECT_MEDIA_HEARTBEAT_MS)
    expect(presence.mock.calls.length).toBe(before + 2)

    const track = media.tracks[0]!
    await store.stopCamera()
    expect(track.readyState).toBe('ended')
    expect(store.engaged).toBe(false)
    expect(lastPresence()).toMatchObject({ cameraOn: false, screenOn: false, audioOn: false, watching: false })
    const afterStop = presence.mock.calls.length
    await vi.advanceTimersByTimeAsync(DIRECT_MEDIA_HEARTBEAT_MS * 3)
    expect(presence.mock.calls.length).toBe(afterStop)
  })

  it('对方开启只显示柔和提示，绝不自动采集；未观看时收到 offer 不建立连接', async () => {
    readState.mockResolvedValue(state([participant({ cameraOn: true, watching: true })]))
    const store = useDirectMedia()
    store.attachSurface(ROOM, PEER)
    await settle(2)
    expect(store.peerInvite(ROOM)).toEqual({
      audio: false,
      camera: true,
      screen: false,
      mode: 'video',
      callId: null,
      startedAt: null,
    })
    expect(media.getUserMedia).not.toHaveBeenCalled()
    store.handleEvent({
      roomId: ROOM,
      event: 'signal',
      data: {
        fromMemberId: 'bob',
        fromSessionId: 'bob-session',
        toMemberId: 'alice',
        toSessionId: store.sessionId,
        kind: 'offer',
        payload: { description: { type: 'offer', sdp: '{"sections":[]}' }, trackKinds: [] },
      },
    })
    await settle(2)
    expect(FakePeerConnection.instances).toHaveLength(0)

    await store.watchPeer(ROOM, PEER)
    expect(lastPresence()).toMatchObject({ cameraOn: false, screenOn: false, audioOn: false, watching: true })
    expect(FakePeerConnection.instances).toHaveLength(1)
    expect(FakePeerConnection.instances[0]!.config.iceServers).toEqual([{ urls: 'stun:stun.example.com:3478' }])
    expect(media.getUserMedia).not.toHaveBeenCalled()
    expect(store.peerInvite(ROOM)).toEqual({
      audio: false,
      camera: false,
      screen: false,
      mode: null,
      callId: null,
      startedAt: null,
    })
  })

  it('用户点击开麦才申请麦克风（AEC/NS/AGC），静音走 replaceTrack(null) 不重协商', async () => {
    readState.mockResolvedValue(state([participant({ watching: true })]))
    const store = useDirectMedia()
    store.attachSurface(ROOM, PEER)
    await settle(2)
    await store.startCamera(ROOM, PEER)
    await settle()
    expect(senderFor('video')?.track?.kind).toBe('video')

    await store.toggleMicrophone()
    const micConstraints = media.getUserMedia.mock.calls[1]![0]
    expect(micConstraints.video).toBe(false)
    expect(micConstraints.audio).toMatchObject({ echoCancellation: true, noiseSuppression: true, autoGainControl: true })
    await settle()
    expect(store.micOn).toBe(true)
    expect(senderFor('audio')?.track?.kind).toBe('audio')
    expect(lastPresence()).toMatchObject({ audioOn: true })

    const offers = offersSent()
    await store.toggleMicrophone()
    await settle()
    expect(store.micOn).toBe(false)
    expect(senderFor('audio')?.track).toBeNull()
    expect(media.tracks[1]!.readyState).toBe('live')
    expect(offersSent()).toBe(offers)
    expect(lastPresence()).toMatchObject({ audioOn: false })
  })

  it('静音时检测到连续开口出现「你当前处于静音状态」轻提醒', async () => {
    class LoudContext {
      state = 'running'
      createMediaStreamSource() {
        return { connect: () => undefined, disconnect: () => undefined }
      }
      createAnalyser() {
        return { fftSize: 512, getByteTimeDomainData: (buffer: Uint8Array) => buffer.fill(220) }
      }
      async close() {
        this.state = 'closed'
      }
    }
    vi.stubGlobal('AudioContext', LoudContext)
    const store = useDirectMedia()
    await store.startCamera(ROOM, PEER)
    await store.toggleMicrophone()
    await store.toggleMicrophone()
    expect(store.micOn).toBe(false)
    await vi.advanceTimersByTimeAsync(400)
    expect(store.mutedSpeechHint).toBe(true)
  })

  it('收到 takeover 且旧会话是本端：立即停全部轨道并提示「已在其他设备开启」', async () => {
    const store = useDirectMedia()
    await store.startCamera(ROOM, PEER)
    const track = media.tracks[0]!
    store.handleEvent({ roomId: ROOM, event: 'takeover', data: { memberId: 'alice', oldSessionId: 'other', newSessionId: 'x' } })
    expect(store.cameraOn).toBe(true)
    presence.mockClear()
    store.handleEvent({
      roomId: ROOM,
      event: 'takeover',
      data: { memberId: 'alice', oldSessionId: store.sessionId, newSessionId: 'new-device' },
    })
    await settle(2)
    expect(track.readyState).toBe('ended')
    expect(store.cameraOn).toBe(false)
    expect(store.engaged).toBe(false)
    expect(toastTexts()).toContain('已在其他设备开启')
    expect(presence).not.toHaveBeenCalled()
  })

  it('普通浏览器回退 getDisplayMedia（15/30 帧、不含声音），浏览器停止共享时同步关闭', async () => {
    const store = useDirectMedia()
    await store.startScreenShare(ROOM, PEER)
    expect(media.getDisplayMedia).toHaveBeenCalledWith({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false })
    expect(store.screenOn).toBe(true)
    expect(store.screenOwner).toBe('me')
    const track = media.tracks[0]!
    expect(track.contentHint).toBe('detail')
    expect(lastPresence()).toMatchObject({ screenOn: true, watching: true })
    track.end()
    await settle(2)
    expect(store.screenOn).toBe(false)
  })

  it('HTTP 409 屏幕共享冲突：确认后携带 forceTakeoverScreen 重发；取消则释放屏幕', async () => {
    const store = useDirectMedia()
    presence.mockRejectedValueOnce({ response: { status: 409 } })
    await store.startScreenShare(ROOM, PEER)
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ description: '对方正在共享屏幕，是否接管并切换为你的屏幕？' }))
    expect(lastPresence()).toMatchObject({ screenOn: true, forceTakeoverScreen: true })
    expect(store.screenOn).toBe(true)
    await store.stopAll()

    presence.mockReset()
    presence.mockResolvedValue(null)
    presence.mockRejectedValueOnce({ response: { status: 409 } })
    confirm.mockResolvedValueOnce(false)
    await store.startScreenShare(ROOM, PEER)
    const declined = last(media.tracks)!
    expect(declined.readyState).toBe('ended')
    expect(store.screenOn).toBe(false)
    expect(presence.mock.calls.some(([, body]) => body.forceTakeoverScreen)).toBe(false)
  })

  it('已知对方正在共享时先确认再选屏，取消则不弹出系统选屏', async () => {
    readState.mockResolvedValue(state([participant({ screenOn: true })]))
    const store = useDirectMedia()
    confirm.mockResolvedValueOnce(false)
    await store.startScreenShare(ROOM, PEER)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(media.getDisplayMedia).not.toHaveBeenCalled()
    expect(store.activeRoomId).toBe('')
  })

  it('Mac 原生选屏：区分屏幕 / 窗口，12fps 1080p 启动，帧回调接入，停止时解除回调并释放原生采集', async () => {
    const { bridge, handlers, offFrame } = installBridge()
    const canvasTrack = new FakeTrack('video')
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never)
    Object.defineProperty(HTMLCanvasElement.prototype, 'captureStream', {
      configurable: true,
      value: () => new FakeStream([canvasTrack]),
    })
    const store = useDirectMedia()
    await store.startScreenShare(ROOM, PEER)
    expect(media.getDisplayMedia).not.toHaveBeenCalled()
    expect(store.picker.open).toBe(true)
    expect(store.picker.sources.map((item) => item.kind)).toEqual(['display', 'window'])

    await store.chooseScreenSource(store.picker.sources[1]!)
    expect(bridge.startScreenCapture).toHaveBeenCalledWith({ sourceId: 'window-9', maxWidth: 1920, maxHeight: 1080, fps: 12 })
    expect(store.picker.open).toBe(false)
    expect(store.screenOn).toBe(true)
    expect(store.screenSourceLabel).toBe('Cursor')
    expect(canvasTrack.contentHint).toBe('detail')
    expect(typeof handlers.frame).toBe('function')
    expect(() => handlers.frame?.(jpegFrame('cap-1', 1))).not.toThrow()

    await store.stopScreenShare()
    expect(offFrame).toHaveBeenCalled()
    expect(bridge.stopScreenCapture).toHaveBeenCalledWith('cap-1')
    expect(canvasTrack.readyState).toBe('ended')
    delete (HTMLCanvasElement.prototype as { captureStream?: unknown }).captureStream
  })

  it('Mac 原生选屏没有权限时给出打开系统设置引导', async () => {
    const { bridge } = installBridge({
      listScreenSources: vi.fn(async () => {
        throw Object.assign(new Error('denied'), { name: 'NotAllowedError' })
      }),
    })
    const store = useDirectMedia()
    await store.startScreenShare(ROOM, PEER)
    expect(store.picker.error).toBe('denied')
    expect(bridge.listScreenSources).toHaveBeenCalled()
    store.closeScreenPicker()
    expect(store.activeRoomId).toBe('')
  })

  it('Mac 休眠 / 锁屏：onSystemStopRequested 立即全停、释放原生采集并下线', async () => {
    const { handlers } = installBridge()
    const store = useDirectMedia()
    await store.startCamera(ROOM, PEER)
    const track = media.tracks[0]!
    handlers.system?.('lock')
    await settle(2)
    expect(track.readyState).toBe('ended')
    expect(store.engaged).toBe(false)
    expect(lastPresence()).toMatchObject({ cameraOn: false, screenOn: false, audioOn: false, watching: false })
    expect(toastTexts()).toContain('屏幕已锁定，已停止摄像头与共享')
  })

  it('关窗 pagehide：keepalive 下线并停止全部轨道', async () => {
    const store = useDirectMedia()
    await store.startCamera(ROOM, PEER)
    const track = media.tracks[0]!
    window.dispatchEvent(new Event('pagehide'))
    await settle(1)
    expect(keepalive).toHaveBeenCalledWith(ROOM, store.sessionId)
    expect(track.readyState).toBe('ended')
    expect(store.engaged).toBe(false)
  })

  it('切换账号或退出登录：立即停止全部采集并重置会话', async () => {
    const store = useDirectMedia()
    await store.startCamera(ROOM, PEER)
    const first = store.sessionId
    const track = media.tracks[0]!
    useSessionStore().account = { accountId: 'acc-2', member: { id: 'carol', name: '小卡' } } as AuthSession
    await settle(1)
    expect(track.readyState).toBe('ended')
    expect(store.engaged).toBe(false)
    expect(store.sessionId).not.toBe(first)

    await store.startCamera(ROOM, PEER)
    const second = last(media.tracks)!
    useSessionStore().account = null
    await settle(1)
    expect(second.readyState).toBe('ended')
  })

  it('4 枚轻表情：本地立即飘浮并经 reaction 信令送达对方，1.6 秒后自动消失', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    readState.mockResolvedValue(state([participant({ cameraOn: true, watching: true })]))
    const store = useDirectMedia()
    store.attachSurface(ROOM, PEER)
    await vi.advanceTimersByTimeAsync(1)
    await store.watchPeer(ROOM, PEER)
    await store.sendReaction('🎉')
    expect(store.reactions.map((item) => [item.emoji, item.from])).toEqual([['🎉', 'me']])
    expect(signal).toHaveBeenCalledWith(
      ROOM,
      expect.objectContaining({ kind: 'reaction', payload: { emoji: '🎉' }, toMemberId: 'bob', toSessionId: 'bob-session' }),
    )
    store.handleEvent({
      roomId: ROOM,
      event: 'signal',
      data: { fromMemberId: 'bob', fromSessionId: 'bob-session', toMemberId: 'alice', toSessionId: '', kind: 'reaction', payload: { emoji: '❤️' } },
    })
    expect(store.reactions.map((item) => item.from)).toEqual(['me', 'peer'])
    await vi.advanceTimersByTimeAsync(REACTION_LIFETIME_MS + 10)
    expect(store.reactions).toEqual([])
  })

  it('跨页防忘关：切离私聊显示悬浮条，回到私聊隐藏；切到角落模式时常显，停止后消失', async () => {
    const store = useDirectMedia()
    store.attachSurface(ROOM, PEER)
    await store.startCamera(ROOM, PEER)
    expect(store.showFloatingPip).toBe(false)
    store.detachSurface(ROOM)
    expect(store.showFloatingPip).toBe(true)
    store.attachSurface(ROOM, PEER)
    expect(store.showFloatingPip).toBe(false)
    store.setLayoutMode('corner')
    expect(store.showFloatingPip).toBe(true)
    await store.stopAll()
    expect(store.showFloatingPip).toBe(false)
    expect(store.layoutMode).toBe('docked')
  })

  it('权限被拒：浏览器只给文字指引；Mac 端附「打开系统设置」并调用原生桥接', async () => {
    media.getUserMedia.mockRejectedValueOnce(Object.assign(new Error('denied'), { name: 'NotAllowedError' }))
    let store = useDirectMedia()
    await store.startCamera(ROOM, PEER)
    expect(store.notice?.text).toContain('没有摄像头权限')
    expect(store.notice?.action).toBeUndefined()
    expect(store.engaged).toBe(false)
    store.$dispose()

    setActivePinia(createPinia())
    useSessionStore().account = { accountId: 'acc-1', member: { id: 'alice', name: '娃哥' } } as AuthSession
    const { bridge } = installBridge()
    media.getUserMedia.mockRejectedValueOnce(Object.assign(new Error('denied'), { name: 'NotAllowedError' }))
    store = useDirectMedia()
    await store.startCamera(ROOM, PEER)
    expect(store.notice).toMatchObject({ action: 'open-settings', settingsKind: 'camera' })
    await store.runNoticeAction()
    expect(bridge.openPrivacySettings).toHaveBeenCalledWith('camera')

    media.getUserMedia.mockRejectedValueOnce(Object.assign(new Error('none'), { name: 'NotFoundError' }))
    await store.startCamera(ROOM, PEER)
    expect(store.notice?.text).toBe('没有检测到摄像头，请连接后重试')
  })

  it('设备热切换：replaceTrack 不断线、释放旧轨；热插拔拔出时自动切到剩余设备', async () => {
    readState.mockResolvedValue(state([participant({ watching: true })]))
    const store = useDirectMedia()
    store.attachSurface(ROOM, PEER)
    await settle(2)
    await store.startCamera(ROOM, PEER)
    await settle()
    const first = media.tracks[0]!
    const offers = offersSent()
    await store.switchCamera('cam-2')
    const second = last(media.tracks)!
    expect(last(media.getUserMedia.mock.calls)![0].video).toMatchObject({ deviceId: { exact: 'cam-2' } })
    expect(senderFor('video')?.track).toBe(second)
    expect(first.readyState).toBe('ended')
    expect(store.selectedDevices.camera).toBe('cam-2')
    await settle()
    expect(offersSent()).toBe(offers)

    second.end()
    await settle(4)
    const third = last(media.tracks)!
    expect(third).not.toBe(second)
    expect(third.deviceId).toBe('cam-1')
    expect(senderFor('video')?.track).toBe(third)
    expect(store.cameraOn).toBe(true)
  })

  it('单活跃房：在另一间私聊开启时先结束原房间的伴随', async () => {
    const store = useDirectMedia()
    await store.startCamera(ROOM, PEER)
    const first = media.tracks[0]!
    await store.startCamera('room-2', { memberId: 'carol', name: '小卡' })
    expect(first.readyState).toBe('ended')
    expect(store.activeRoomId).toBe('room-2')
    expect(toastTexts()).toContain('已结束与娃弟的伴随画面')
  })

  it('对方强制接管屏幕共享后，收到服务端 state 将本端 screenOn 置为 false 时立即停流并提示', async () => {
    const store = useDirectMedia()
    await store.startScreenShare(ROOM, PEER)
    expect(store.screenOn).toBe(true)
    const screenTrack = media.tracks[0]!
    store.handleEvent({
      roomId: ROOM,
      event: 'state',
      data: state([
        participant({ screenOn: true, watching: true }),
        participant({ memberId: 'alice', sessionId: store.sessionId, screenOn: false, watching: true }),
      ]),
    })
    await settle(2)
    expect(screenTrack.readyState).toBe('ended')
    expect(store.screenOn).toBe(false)
    expect(toastTexts()).toContain('对方开始共享屏幕，你的共享已结束')
  })
})

describe('useDirectMedia · 真机联调修复（信令补拉 / 麦克风授权 / 主副画面 / 悬浮工作区 / 连接阶段）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useSessionStore().account = { accountId: 'acc-1', member: { id: 'alice', name: '娃哥' } } as AuthSession
    FakePeerConnection.instances = []
    vi.stubGlobal('MediaStream', FakeStream)
    vi.stubGlobal('RTCPeerConnection', FakePeerConnection)
    media = createMediaDevices()
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: media })
    readState.mockResolvedValue(state([]))
    presence.mockResolvedValue(null)
    signal.mockResolvedValue()
    inbox.mockResolvedValue({ cursor: 0, events: [], state: null })
    confirm.mockResolvedValue(true)
    clearToasts()
  })

  afterEach(() => {
    try {
      useDirectMedia().$dispose()
    } catch {
      /* 已释放 */
    }
    delete window.waoDirectMedia
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined })
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    clearToasts()
  })

  it('Mac 原生协议无 SSE：凭 presence 游标补拉 /media/signals 完成 offer→answer 并渲染远端屏幕；SSE 同 seq 去重；离开即停', async () => {
    const sharer = participant({ screenOn: true, watching: true })
    readState.mockResolvedValue(state([sharer]))
    const store = useDirectMedia()
    presence.mockImplementation(async (_room, body) => ({
      ...state([sharer, participant({ memberId: 'alice', sessionId: body.sessionId, watching: true })]),
      signalCursor: 41,
    }))
    const offer: api.DirectMediaEvent = {
      roomId: ROOM,
      event: 'signal',
      data: {
        fromMemberId: 'bob',
        fromSessionId: 'bob-session',
        toMemberId: 'alice',
        toSessionId: '',
        kind: 'offer',
        seq: 42,
        payload: {
          cid: 'bob-cid',
          description: {
            type: 'offer',
            sdp: JSON.stringify({ sections: [{ mid: 'bob:0', kind: 'video', sending: true, streamIds: ['bob-screen'] }] }),
          },
          trackKinds: [{ kind: 'screen', mid: 'bob:0', streamId: 'bob-screen', trackId: '' }],
        },
      },
    }
    let delivered = false
    inbox.mockImplementation(async (_room, after) => {
      if (!delivered && after === 41) {
        delivered = true
        const event = { ...offer, data: { ...offer.data, toSessionId: store.sessionId } } as api.DirectMediaEvent
        return { cursor: 42, events: [event], state: null }
      }
      return { cursor: Math.max(after, 42), events: [], state: null }
    })

    await store.watchPeer(ROOM, PEER)
    await vi.waitFor(() => expect(signal.mock.calls.some(([, body]) => body.kind === 'answer')).toBe(true), { timeout: 3000 })
    expect(inbox).toHaveBeenCalledWith(ROOM, 41)
    expect(store.remoteScreen).not.toBeNull()
    const answers = signal.mock.calls.filter(([, body]) => body.kind === 'answer').length

    // 同一 seq 再经 SSE 到达：不重复处理。
    store.handleEvent({ ...offer, data: { ...offer.data, toSessionId: store.sessionId } } as api.DirectMediaEvent)
    await settle(10)
    expect(signal.mock.calls.filter(([, body]) => body.kind === 'answer').length).toBe(answers)

    await store.stopAll('user')
    const calls = inbox.mock.calls.length
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(inbox.mock.calls.length).toBe(calls)
  })

  it('WebKit 授权前 0 个 audioinput：标记未授权（不判定没有麦克风），一键授权探测后立即停轨并刷新列表，不偷偷开麦', async () => {
    let granted = false
    media.enumerateDevices.mockImplementation(async () =>
      granted
        ? [
            { kind: 'videoinput', deviceId: 'cam-1', label: 'MacBook Pro的相机' },
            { kind: 'audioinput', deviceId: 'mic-1', label: 'MacBook Pro麦克风' },
          ]
        : [
            { kind: 'videoinput', deviceId: 'cam-1', label: 'MacBook Pro的相机' },
            { kind: 'audioinput', deviceId: '', label: '' },
          ],
    )
    media.getUserMedia.mockImplementation(async (constraints: MediaStreamConstraints) => {
      granted = true
      const track = new FakeTrack(constraints.video ? 'video' : 'audio', { deviceId: 'mic-1' })
      media.tracks.push(track)
      return new FakeStream([track])
    })
    const store = useDirectMedia()
    store.setDevicePanel(true)
    await settle(3)
    expect(store.devices.microphones).toEqual([])
    expect(store.microphoneNeedsPermission).toBe(true)

    expect(await store.authorizeMicrophone()).toBe(true)
    expect(media.getUserMedia).toHaveBeenCalledWith({ audio: true, video: false })
    expect(media.tracks[0]!.readyState).toBe('ended')
    expect(store.devices.microphones.map((item) => item.deviceId)).toEqual(['mic-1'])
    expect(store.microphoneNeedsPermission).toBe(false)
    expect(store.micOn).toBe(false)
  })

  it('开麦成功与 devicechange 后都重新枚举设备', async () => {
    readState.mockResolvedValue(state([participant({ watching: true })]))
    const store = useDirectMedia()
    await store.startCamera(ROOM, PEER)
    await settle(3)
    const before = media.enumerateDevices.mock.calls.length
    await store.toggleMicrophone()
    await settle(3)
    expect(store.micOn).toBe(true)
    expect(media.enumerateDevices.mock.calls.length).toBeGreaterThan(before)
    const listener = media.addEventListener.mock.calls.find(([name]) => name === 'devicechange')?.[1] as () => Promise<void>
    const afterMic = media.enumerateDevices.mock.calls.length
    await listener()
    expect(media.enumerateDevices.mock.calls.length).toBeGreaterThan(afterMic)
  })

  it('共享屏幕态主副画面互换：再次点击切回；画面不可用时自动回落共享屏幕', async () => {
    const store = useDirectMedia()
    store.peers = { [ROOM]: PEER }
    store.roomStates = { [ROOM]: state([participant({ cameraOn: true, watching: true })]) }
    store.activeRoomId = ROOM
    store.watching = true
    store.screenOn = true
    store.cameraOn = true
    expect(store.stageFocus).toBe('screen')
    store.setStageFocus('peer-camera')
    expect(store.stageFocus).toBe('peer-camera')
    store.setStageFocus('peer-camera')
    expect(store.stageFocus).toBe('screen')
    store.setStageFocus('my-camera')
    expect(store.stageFocus).toBe('my-camera')
    store.setStageFocus('screen')
    expect(store.stageFocus).toBe('screen')
    store.setStageFocus('my-camera')
    store.cameraOn = false
    expect(store.stageFocus).toBe('screen')
  })

  it('整个共享屏幕工作区悬浮：私聊页可见时也常驻悬浮窗，进入全屏或共享结束后自动还原', async () => {
    const store = useDirectMedia()
    store.peers = { [ROOM]: PEER }
    store.roomStates = { [ROOM]: state([participant({ watching: true })]) }
    store.activeRoomId = ROOM
    store.watching = true
    store.screenOn = true
    store.surfaces = [ROOM]
    expect(store.showFloatingPip).toBe(false)
    store.toggleStageFloating(true)
    expect(store.stageFloating).toBe(true)
    expect(store.showFloatingPip).toBe(true)
    store.surfaces = []
    expect(store.showFloatingPip).toBe(true)
    store.toggleStageFullscreen(true)
    expect(store.stageFloating).toBe(false)
    store.toggleStageFloating(true)
    store.screenOn = false
    await settle(1)
    expect(store.stageFloating).toBe(false)
  })

  it('连接阶段与本地采集解耦：等待对方 / 信令协商 / ICE 穿透 / 已连接 / NAT 穿透失败', () => {
    const store = useDirectMedia()
    store.peers = { [ROOM]: PEER }
    store.activeRoomId = ROOM
    store.watching = true
    store.screenOn = true
    expect(store.linkPhase).toBe('waiting-peer')
    store.connection = 'connecting'
    expect(store.linkPhase).toBe('signaling')
    store.diagnostics = { ...store.diagnostics, phase: 'ice' }
    expect(store.linkPhase).toBe('ice')
    store.connection = 'connected'
    expect(store.linkPhase).toBe('connected')
    store.connection = 'reconnecting'
    store.diagnostics = { ...store.diagnostics, phase: 'failed', iceFailed: true }
    expect(store.linkPhase).toBe('nat-failed')
    store.connection = 'failed'
    expect(store.linkPhase).toBe('nat-failed')
  })

  it('Mac 原生 3 秒无帧（SCREEN_CAPTURE_NO_FRAME）给出无帧引导；首帧到达即本地预览就绪', async () => {
    const { bridge } = installBridge({
      startScreenCapture: vi.fn(async () => {
        throw new Error('SCREEN_CAPTURE_NO_FRAME:启动屏幕共享后 3 秒内未收到有效画面帧')
      }),
    })
    const store = useDirectMedia()
    await store.startScreenShare(ROOM, PEER)
    await store.chooseScreenSource(store.picker.sources[0]!)
    expect(bridge.startScreenCapture).toHaveBeenCalled()
    expect(store.picker.error).toBe('no-frame')
    expect(store.screenOn).toBe(false)
    expect(store.localScreenReady).toBe(false)
  })

  it('回归：对端未加入 / 双端均无活跃媒体时切离私聊不展示悬浮窗，watchPeer 不进入僵死观看态，开麦静音再关摄自动清零', async () => {
    readState.mockResolvedValue(state([]))
    const store = useDirectMedia()
    store.attachSurface(ROOM, PEER)
    await settle(2)

    // 对端未加入时调用 watchPeer：拒绝进入观看态，不建立连接，不残留 activeRoomId
    await store.watchPeer(ROOM, PEER)
    expect(store.watching).toBe(false)
    expect(store.engaged).toBe(false)
    expect(store.activeRoomId).toBe('')
    expect(store.showFloatingPip).toBe(false)
    expect(FakePeerConnection.instances).toHaveLength(0)

    // 切离私聊（模拟切到知识库）：浮框绝不出现
    store.detachSurface(ROOM)
    expect(store.showFloatingPip).toBe(false)

    // 本端开摄像头 → 开麦 → 静音（micTrack 仍在）→ 关摄像头：双端均无活跃媒体时自动 stopAll，切去知识库无残留浮框
    store.attachSurface(ROOM, PEER)
    await store.startCamera(ROOM, PEER)
    await store.toggleMicrophone()
    await store.toggleMicrophone()
    expect(store.micOn).toBe(false)
    await store.stopCamera()
    expect(store.cameraOn).toBe(false)
    expect(store.watching).toBe(false)
    expect(store.engaged).toBe(false)
    expect(store.activeRoomId).toBe('')
    store.detachSurface(ROOM)
    expect(store.showFloatingPip).toBe(false)
  })

  it('回归：正在观看对端共享并切离私聊后，对端停流或 /media/state 返回空 participants（服务端重启/TTL）自动重置状态、关连接并停轮询', async () => {
    const sharer = participant({ screenOn: true, watching: true })
    readState.mockResolvedValue(state([sharer]))
    const store = useDirectMedia()
    presence.mockImplementation(async (_room, body) => ({
      ...state([sharer, participant({ memberId: 'alice', sessionId: body.sessionId, watching: true })]),
      signalCursor: 10,
    }))
    inbox.mockResolvedValue({ cursor: 10, events: [], state: null })

    store.attachSurface(ROOM, PEER)
    await settle(2)
    await store.watchPeer(ROOM, PEER)
    store.toggleStageFloating(true)
    store.detachSurface(ROOM)
    expect(store.watching).toBe(true)
    expect(store.stageFloating).toBe(true)
    expect(store.showFloatingPip).toBe(true)
    expect(FakePeerConnection.instances).toHaveLength(1)
    const pc = FakePeerConnection.instances[0]!

    // 模拟服务端重启或对端退出后 /media/state 返回空 participants
    readState.mockResolvedValueOnce(state([]))
    await store.refreshRoomState(ROOM)
    await settle(2)
    expect(store.showFloatingPip).toBe(false)
    expect(store.watching).toBe(false)
    expect(store.stageFloating).toBe(false)
    expect(store.layoutMode).toBe('docked')
    expect(store.activeRoomId).toBe('')
    expect(store.engaged).toBe(false)
    expect(pc.closed).toBe(true)

    const inboxCallsAfterStop = inbox.mock.calls.length
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(inbox.mock.calls.length).toBe(inboxCallsAfterStop)
  })

  it('回归：本端开启摄像头或共享屏幕（即使对端未进入）切离私聊后，悬浮窗正常保留；全部停止后清零', async () => {
    readState.mockResolvedValue(state([]))
    const store = useDirectMedia()
    store.attachSurface(ROOM, PEER)
    await settle(2)

    await store.startCamera(ROOM, PEER)
    store.detachSurface(ROOM)
    expect(store.hasLocalActiveMedia).toBe(true)
    expect(store.hasPeerActiveMedia).toBe(false)
    expect(store.showFloatingPip).toBe(true)
    await store.stopAll('user')
    expect(store.showFloatingPip).toBe(false)
    expect(store.activeRoomId).toBe('')

    store.attachSurface(ROOM, PEER)
    await store.startScreenShare(ROOM, PEER)
    store.detachSurface(ROOM)
    expect(store.hasLocalActiveMedia).toBe(true)
    expect(store.showFloatingPip).toBe(true)
    await store.stopAll('user')
    expect(store.showFloatingPip).toBe(false)
    expect(store.watching).toBe(false)
    expect(store.stageFloating).toBe(false)
    expect(store.activeRoomId).toBe('')
  })

  it('回归：点击全部停止后状态、连接与 /media/signals 轮询全部清零且不残留悬浮窗', async () => {
    const sharer = participant({ cameraOn: true, watching: true })
    readState.mockResolvedValue(state([sharer]))
    const store = useDirectMedia()
    presence.mockImplementation(async (_room, body) => ({
      ...state([sharer, participant({ memberId: 'alice', sessionId: body.sessionId, watching: true })]),
      signalCursor: 20,
    }))
    inbox.mockResolvedValue({ cursor: 20, events: [], state: null })

    store.attachSurface(ROOM, PEER)
    await settle(2)
    await store.watchPeer(ROOM, PEER)
    store.detachSurface(ROOM)
    expect(store.showFloatingPip).toBe(true)
    const pc = FakePeerConnection.instances[0]!

    await store.stopAll('user')
    expect(store.showFloatingPip).toBe(false)
    expect(store.watching).toBe(false)
    expect(store.engaged).toBe(false)
    expect(store.stageFloating).toBe(false)
    expect(store.layoutMode).toBe('docked')
    expect(store.activeRoomId).toBe('')
    expect(pc.closed).toBe(true)
    const inboxCalls = inbox.mock.calls.length
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(inbox.mock.calls.length).toBe(inboxCalls)
  })

  it('真全屏联动 Mac 原生窗口全屏：进入时默认收起聊天抽屉，系统退出时同步回落，停止共享自动恢复窗口态且不中断摄像头', async () => {
    const fsListeners: Array<(fs: boolean) => void> = []
    const setWindowFullscreen = vi.fn(async (fs: boolean) => fs)
    installBridge({
      getCapabilities: vi.fn(async () => ({ nativeScreenCapture: true, nativeWindowFullscreen: true })),
      setWindowFullscreen,
      onFullscreenChanged: vi.fn((cb: (fs: boolean) => void) => {
        fsListeners.push(cb)
        return () => {
          const idx = fsListeners.indexOf(cb)
          if (idx >= 0) fsListeners.splice(idx, 1)
        }
      }),
    })

    const store = useDirectMedia()
    store.attachSurface(ROOM, PEER)
    await store.startCamera(ROOM, PEER)
    store.screenOn = true
    store.screenSourceLabel = '主屏幕'

    // 进入全屏：默认关闭聊天抽屉并调用原生全屏
    store.toggleChatDrawer(true)
    store.toggleStageFullscreen(true)
    expect(store.stageFullscreen).toBe(true)
    expect(store.chatDrawerOpen).toBe(false)
    expect(setWindowFullscreen).toHaveBeenCalledWith(true)

    // 用户按系统快捷键退出全屏：同步 stageFullscreen = false，不重复调退出命令
    for (const cb of [...fsListeners]) cb(false)
    expect(store.stageFullscreen).toBe(false)
    expect(setWindowFullscreen).toHaveBeenCalledTimes(1)

    // 再次进入全屏后停止共享：自动退出全屏并恢复窗口态，但保留已开启的摄像头
    store.toggleStageFullscreen(true)
    expect(setWindowFullscreen).toHaveBeenCalledTimes(2)
    await store.stopScreenShare()
    expect(store.stageFullscreen).toBe(false)
    expect(store.cameraOn).toBe(true)
    expect(setWindowFullscreen).toHaveBeenLastCalledWith(false)
  })

  it('Mac 原生悬浮窗：本端启动共享自动弹出、响应还原停靠/互换/全屏/停止动作，停止与断连自动关闭浮窗', async () => {
    const pipListeners: Array<(action: 'dock' | 'fullscreen' | 'toggle-mic' | 'toggle-camera' | 'swap-focus' | 'stop') => void> = []
    const openFloatingPip = vi.fn(async () => true)
    const updateFloatingPip = vi.fn(async () => true)
    const closeFloatingPip = vi.fn(async () => undefined)
    const canvasTrack = new FakeTrack('video')
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never)
    Object.defineProperty(HTMLCanvasElement.prototype, 'captureStream', {
      configurable: true,
      value: () => new FakeStream([canvasTrack]),
    })
    installBridge({
      getCapabilities: vi.fn(async () => ({
        nativeScreenCapture: true,
        nativeFloatingPip: true,
        nativeShareBorder: true,
        nativeWindowFullscreen: true,
      })),
      openFloatingPip,
      updateFloatingPip,
      closeFloatingPip,
      onFloatingPipAction: vi.fn((cb) => {
        pipListeners.push(cb)
        return () => {
          const i = pipListeners.indexOf(cb)
          if (i >= 0) pipListeners.splice(i, 1)
        }
      }),
    })

    try {
      const store = useDirectMedia()
      store.attachSurface(ROOM, PEER)
      await store.startCamera(ROOM, PEER)
      await store.startScreenShare(ROOM, PEER)
      await store.chooseScreenSource(store.picker.sources[0]!)

      // 启动共享后自动切出独立置顶原生悬浮窗，且不污染 layoutMode（停屏后摄像头可回到停靠栏）
      expect(store.screenOn).toBe(true)
      expect(store.stageFloating).toBe(true)
      expect(store.layoutMode).toBe('docked')
      expect(store.nativeFloatingPipActive).toBe(true)
      expect(openFloatingPip).toHaveBeenCalledWith(
        expect.objectContaining({
          visible: true,
          mainSource: 'local-screen',
          screenOn: true,
          hasThumb: true,
          thumbSource: 'local-camera',
          thumbSwappable: true,
        }),
      )

      // 互换主副画面
      for (const cb of [...pipListeners]) cb('swap-focus')
      expect(store.stageFocus).toBe('my-camera')
      for (const cb of [...pipListeners]) cb('swap-focus')
      expect(store.stageFocus).toBe('screen')

      // 还原停靠 → 关闭原生浮窗，切回聊天顶部舞台
      for (const cb of [...pipListeners]) cb('dock')
      expect(store.stageFloating).toBe(false)
      expect(store.layoutMode).toBe('docked')
      expect(closeFloatingPip).toHaveBeenCalledTimes(1)

      // 再次弹出后点全屏 → 还原并进入真全屏
      store.toggleStageFloating(true)
      expect(store.nativeFloatingPipActive).toBe(true)
      for (const cb of [...pipListeners]) cb('fullscreen')
      expect(store.stageFloating).toBe(false)
      expect(store.stageFullscreen).toBe(true)

      // 再次弹出后点击停止共享 → 停止屏幕共享并调用 closeFloatingPip，残留摄像头回到停靠栏（layoutMode=docked）
      store.toggleStageFloating(true)
      for (const cb of [...pipListeners]) cb('stop')
      await settle(3)
      expect(store.screenOn).toBe(false)
      expect(store.cameraOn).toBe(true)
      expect(store.stageFloating).toBe(false)
      expect(store.layoutMode).toBe('docked')
      expect(store.nativeFloatingPipActive).toBe(false)
      expect(closeFloatingPip.mock.calls.length).toBeGreaterThanOrEqual(2)
    } finally {
      delete (HTMLCanvasElement.prototype as { captureStream?: unknown }).captureStream
    }
  })

  it('回归 P0-3：旧版 Mac 壳热更新缺少能力字段时显式收敛为 false，且 syncNativeFloatingPip 失败时自动回退 DOM 浮窗', async () => {
    const canvasTrack = new FakeTrack('video')
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never)
    Object.defineProperty(HTMLCanvasElement.prototype, 'captureStream', {
      configurable: true,
      value: () => new FakeStream([canvasTrack]),
    })
    try {
      // 场景 1：旧版二进制仅返回 nativeScreenCapture，未返回 nativeFloatingPip / nativeWindowFullscreen
      const oldShellOpen = vi.fn(async () => true)
      installBridge({
        getCapabilities: vi.fn(async () => ({ nativeScreenCapture: true })),
        openFloatingPip: oldShellOpen,
        updateFloatingPip: oldShellOpen,
        closeFloatingPip: vi.fn(async () => undefined),
        setWindowFullscreen: vi.fn(async () => true),
      })
      const oldStore = useDirectMedia()
      oldStore.attachSurface(ROOM, PEER)
      await oldStore.startScreenShare(ROOM, PEER)
      await oldStore.chooseScreenSource(oldStore.picker.sources[0]!)
      expect(oldStore.screenOn).toBe(true)
      // 严禁误接管：舞台保持停靠，DOM 浮窗不隐藏，也不调用原生浮窗
      expect(oldStore.stageFloating).toBe(false)
      expect(oldStore.nativeFloatingPipActive).toBe(false)
      expect(oldStore.nativeWindowFullscreenSupported).toBe(false)
      expect(oldShellOpen).not.toHaveBeenCalled()
      await oldStore.stopAll('user')
      oldStore.$dispose()

      // 场景 2：新版壳声明支持但 openFloatingPip 返回 false → 自动降级回 DOM 浮窗，绝不让界面双双消失
      setActivePinia(createPinia())
      useSessionStore().account = { accountId: 'acc-1', member: { id: 'alice', name: '娃哥' } } as AuthSession
      const failingOpen = vi.fn(async () => false)
      installBridge({
        getCapabilities: vi.fn(async () => ({
          nativeScreenCapture: true,
          nativeFloatingPip: true,
          nativeWindowFullscreen: true,
        })),
        openFloatingPip: failingOpen,
        updateFloatingPip: failingOpen,
        closeFloatingPip: vi.fn(async () => undefined),
      })
      const fallbackStore = useDirectMedia()
      fallbackStore.attachSurface(ROOM, PEER)
      await fallbackStore.startScreenShare(ROOM, PEER)
      await fallbackStore.chooseScreenSource(fallbackStore.picker.sources[0]!)
      await settle(3)
      expect(failingOpen).toHaveBeenCalled()
      expect(fallbackStore.showFloatingPip).toBe(true)
      expect(fallbackStore.nativeFloatingPipActive).toBe(false)
      await fallbackStore.stopAll('user')
    } finally {
      delete (HTMLCanvasElement.prototype as { captureStream?: unknown }).captureStream
    }
  })

  it('回归 P1-1 / P2-2：纯摄像头双人浮窗支持 swap-focus 互换，收到 watchdog-closed 自动降级回 DOM 防状态撕裂', async () => {
    const pipListeners: Array<(action: 'swap-focus' | 'watchdog-closed') => void> = []
    installBridge({
      getCapabilities: vi.fn(async () => ({
        nativeScreenCapture: true,
        nativeFloatingPip: true,
      })),
      openFloatingPip: vi.fn(async () => true),
      updateFloatingPip: vi.fn(async () => true),
      closeFloatingPip: vi.fn(async () => undefined),
      onFloatingPipAction: vi.fn((cb) => {
        pipListeners.push(cb as (action: 'swap-focus' | 'watchdog-closed') => void)
        return () => undefined
      }),
    })
    readState.mockResolvedValue(state([participant({ cameraOn: true, watching: true })]))
    const store = useDirectMedia()
    store.attachSurface(ROOM, PEER)
    await settle(2)
    await store.startCamera(ROOM, PEER)
    store.setLayoutMode('corner')
    await settle(2)

    expect(store.nativeFloatingPipActive).toBe(true)
    expect(store.nativeFloatingPipState.mainSource).toBe('remote-camera')
    expect(store.nativeFloatingPipState.thumbSource).toBe('local-camera')
    expect(store.nativeFloatingPipState.thumbSwappable).toBe(true)

    for (const cb of [...pipListeners]) cb('swap-focus')
    expect(store.focusMine).toBe(true)
    expect(store.nativeFloatingPipState.mainSource).toBe('local-camera')
    expect(store.nativeFloatingPipState.thumbSource).toBe('remote-camera')

    for (const cb of [...pipListeners]) cb('watchdog-closed')
    expect(store.nativeFloatingPipActive).toBe(false)
    expect(store.showFloatingPip).toBe(true)
  })
})

describe('useDirectMedia · direct-media-pip-v2（防幽灵弹窗 / 显式纯语音 / 单调 epoch / 最小化 / scope 持久化）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useSessionStore().account = { accountId: 'acc-1', member: { id: 'alice', name: '娃哥' } } as AuthSession
    FakePeerConnection.instances = []
    vi.stubGlobal('MediaStream', FakeStream)
    vi.stubGlobal('RTCPeerConnection', FakePeerConnection)
    localStorage.removeItem(DIRECT_MEDIA_PIP_SCOPE_KEY)
    media = createMediaDevices()
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: media })
    readState.mockResolvedValue(state([]))
    presence.mockResolvedValue(null)
    signal.mockResolvedValue()
    inbox.mockResolvedValue({ cursor: 0, events: [], state: null })
    confirm.mockResolvedValue(true)
    clearToasts()
  })

  afterEach(() => {
    try {
      useDirectMedia().$dispose()
    } catch {
      /* 已释放 */
    }
    delete window.waoDirectMedia
    localStorage.removeItem(DIRECT_MEDIA_PIP_SCOPE_KEY)
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined })
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    vi.useRealTimers()
    clearToasts()
  })

  it('纯单人本地预览（无远端且未开麦、未共享屏幕）：关闭摄像头正常退出预览，切【待办】零幽灵弹窗', async () => {
    const store = useDirectMedia()
    store.attachSurface(ROOM, PEER)
    await store.startCamera(ROOM, PEER)
    expect(store.cameraOn).toBe(true)
    expect(store.micOn).toBe(false)
    expect(store.screenOn).toBe(false)
    expect(store.explicitAudioOnly).toBe(false)

    // 纯单人本地摄像头预览：关闭摄像头顺畅退出预览态
    await store.stopCamera()
    expect(store.cameraOn).toBe(false)
    expect(store.micOn).toBe(false)
    expect(store.engaged).toBe(false)
    expect(store.watching).toBe(false)
    expect(store.activeRoomId).toBe('')
    // 模拟切去【待办】：严禁弹出幽灵浮窗
    store.detachSurface(ROOM)
    expect(store.showFloatingPip).toBe(false)

    // 纯单人共享屏幕预览（无远端且未开麦、未开摄像头）：停止共享顺畅退出，切【待办】零幽灵弹窗
    store.attachSurface(ROOM, PEER)
    await store.startScreenShare(ROOM, PEER)
    expect(store.screenOn).toBe(true)
    expect(store.micOn).toBe(false)
    await store.stopScreenShare()
    expect(store.screenOn).toBe(false)
    expect(store.engaged).toBe(false)
    expect(store.activeRoomId).toBe('')
    store.detachSurface(ROOM)
    expect(store.showFloatingPip).toBe(false)
  })

  it('通话中对方共享屏幕+摄像头+音频且本端静音：关闭摄像头仅关本地摄像头，通话/远端画面与音频保持连接且可重新开启', async () => {
    const pipListeners: Array<(action: Parameters<NonNullable<WaoDirectMediaBridge['onFloatingPipAction']>>[0] extends (a: infer A) => void ? A : never) => void> = []
    const openFloatingPip = vi.fn(async () => true)
    const updateFloatingPip = vi.fn(async () => true)
    const closeFloatingPip = vi.fn(async () => undefined)
    installBridge({
      getCapabilities: vi.fn(async () => ({ nativeScreenCapture: true, nativeFloatingPip: true })),
      openFloatingPip,
      updateFloatingPip,
      closeFloatingPip,
      onFloatingPipAction: vi.fn((cb) => {
        pipListeners.push(cb)
        return () => undefined
      }),
    })

    const peerActive = state([
      {
        memberId: 'bob',
        sessionId: 'bob-s1',
        cameraOn: true,
        screenOn: true,
        audioOn: true,
        watching: true,
        updatedAt: Date.now(),
      },
    ])
    vi.mocked(api.readDirectMediaState).mockResolvedValue(peerActive)
    vi.mocked(api.reportDirectMediaPresence).mockResolvedValue(peerActive)

    const store = useDirectMedia()
    await settle(2)
    store.attachSurface(ROOM, PEER)
    await store.startCamera(ROOM, PEER)
    await settle(2)

    expect(store.cameraOn).toBe(true)
    expect(store.micOn).toBe(false)
    expect(store.screenOwner).toBe('peer')
    expect(store.peerCameraVisible).toBe(true)
    expect(store.engaged).toBe(true)
    expect(FakePeerConnection.instances.length).toBeGreaterThanOrEqual(1)
    const pcBefore = FakePeerConnection.instances[FakePeerConnection.instances.length - 1]!

    // 1. 直接点击关闭摄像头：仅取消发布并停止本端摄像头轨，绝不 stopAll 或断开连接
    await store.stopCamera()
    await settle(2)
    expect(store.cameraOn).toBe(false)
    expect(store.localCamera).toBeNull()
    expect(store.engaged).toBe(true)
    expect(store.watching).toBe(true)
    expect(store.activeRoomId).toBe(ROOM)
    expect(store.screenOwner).toBe('peer')
    expect(store.peerCameraVisible).toBe(true)
    expect(pcBefore.closed).toBe(false)
    expect(closeFloatingPip).not.toHaveBeenCalled()

    // 2. 再次开启摄像头，再通过原生浮窗 IPC 'toggle-camera' 关闭：同样保持通话连接
    await store.startCamera(ROOM, PEER)
    await settle(2)
    expect(store.cameraOn).toBe(true)
    store.detachSurface(ROOM)
    await settle(2)
    expect(store.nativeFloatingPipActive).toBe(true)
    const epochWhileActive = store.pipSyncEpoch

    for (const cb of [...pipListeners]) cb('toggle-camera')
    await settle(3)
    expect(store.cameraOn).toBe(false)
    expect(store.engaged).toBe(true)
    expect(store.screenOwner).toBe('peer')
    expect(store.nativeFloatingPipActive).toBe(true)
    expect(store.nativeFloatingPipState.cameraOn).toBe(false)
    expect(closeFloatingPip).not.toHaveBeenCalled()

    // 3. 明确点击挂断（stopAll）：彻底退场并推进单调递增 epoch，切【待办】零幽灵
    await store.stopAll('user')
    await settle(2)
    expect(store.engaged).toBe(false)
    expect(store.activeRoomId).toBe('')
    expect(store.showFloatingPip).toBe(false)
    expect(store.pipSyncEpoch).toBeGreaterThan(epochWhileActive)
    expect(closeFloatingPip).toHaveBeenCalledWith(store.pipSyncEpoch)
  })

  it('双方语音+视频通话中：关闭本端摄像头仍保持语音与通话连接，离页不断麦，点击明确挂断后彻底退场', async () => {
    const peerVoiceVideo = state([
      {
        memberId: 'bob',
        sessionId: 'bob-s2',
        cameraOn: true,
        screenOn: false,
        audioOn: true,
        watching: true,
        updatedAt: Date.now(),
      },
    ])
    vi.mocked(api.readDirectMediaState).mockResolvedValue(peerVoiceVideo)
    vi.mocked(api.reportDirectMediaPresence).mockResolvedValue(peerVoiceVideo)

    const store = useDirectMedia()
    store.attachSurface(ROOM, PEER)
    await store.startCamera(ROOM, PEER)
    await store.toggleMicrophone()
    await settle(2)
    expect(store.cameraOn).toBe(true)
    expect(store.micOn).toBe(true)
    expect(store.engaged).toBe(true)
    const pcBefore = FakePeerConnection.instances[FakePeerConnection.instances.length - 1]!

    // 关闭本端摄像头：保持麦克风与通话连接不断开
    await store.stopCamera()
    await settle(2)
    expect(store.cameraOn).toBe(false)
    expect(store.micOn).toBe(true)
    expect(store.engaged).toBe(true)
    expect(store.activeRoomId).toBe(ROOM)
    expect(pcBefore.closed).toBe(false)

    // 切离聊天页（如切到【待办】）：不误释放麦克风，浮窗持续存活
    store.detachSurface(ROOM)
    await settle(2)
    expect(store.micOn).toBe(true)
    expect(store.engaged).toBe(true)
    expect(store.showFloatingPip).toBe(true)

    // 明确挂断：彻底清零，无幽灵通话条
    await store.stopAll('user')
    await settle(2)
    expect(store.micOn).toBe(false)
    expect(store.engaged).toBe(false)
    expect(store.activeRoomId).toBe('')
    expect(store.showFloatingPip).toBe(false)
  })

  it('显式纯语音态：单点麦克风进入 explicitAudioOnly，静音不断开，离开聊天页自动缩为 1 行隐私微胶囊', async () => {
    const store = useDirectMedia()
    store.attachSurface(ROOM, PEER)
    await store.startAudioCall(ROOM, PEER)
    expect(store.explicitAudioOnly).toBe(true)
    expect(store.micOn).toBe(true)
    expect(store.engaged).toBe(true)
    expect(store.showFloatingPip).toBe(false)

    // 显式纯语音中点静音：保持通话不断线，便于再次开麦或点击挂断
    await store.toggleMicrophone()
    expect(store.micOn).toBe(false)
    expect(store.explicitAudioOnly).toBe(true)
    expect(store.engaged).toBe(true)

    // 离开聊天页：自动以 1 行隐私微胶囊伴随而非黑屏视频框
    store.detachSurface(ROOM)
    expect(store.showFloatingPip).toBe(true)
    expect(store.pipMinimized).toBe(true)

    // 挂断后彻底清零
    await store.stopAll('user')
    expect(store.explicitAudioOnly).toBe(false)
    expect(store.pipMinimized).toBe(false)
    expect(store.showFloatingPip).toBe(false)
  })

  it('离页强校验防幽灵：已 ended 本地轨道、孤立非显式麦与残留 watching 在 detachSurface 时全部清理，绝不弹浮窗', async () => {
    const store = useDirectMedia()
    store.attachSurface(ROOM, PEER)
    await store.startCamera(ROOM, PEER)
    const camTrack = media.tracks[0]!
    // 模拟底层轨道悄然 ended 但未触发 onended
    camTrack.onended = null
    camTrack.readyState = 'ended'
    store.detachSurface(ROOM)
    await settle(2)
    expect(store.cameraOn).toBe(false)
    expect(store.watching).toBe(false)
    expect(store.showFloatingPip).toBe(false)
    expect(store.activeRoomId).toBe('')

    // 残留 watching 且远端无活跃媒体：离页立即清理
    store.attachSurface(ROOM, PEER)
    store.activeRoomId = ROOM
    store.watching = true
    store.roomStates = { [ROOM]: state([]) }
    store.detachSurface(ROOM)
    await settle(2)
    expect(store.watching).toBe(false)
    expect(store.showFloatingPip).toBe(false)
  })

  it('单调递增 pipSyncEpoch 防复活：open/close 严格递增，stopAll 立即停 5s 心跳并传 epoch 给 closeFloatingPip', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    let resolveSlowOpen: ((ok: boolean) => void) | undefined
    const openFloatingPip = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSlowOpen = resolve
        }),
    )
    const updateFloatingPip = vi.fn(async () => true)
    const closeFloatingPip = vi.fn(async () => undefined)
    installBridge({
      getCapabilities: vi.fn(async () => ({ nativeScreenCapture: true, nativeFloatingPip: true })),
      openFloatingPip,
      updateFloatingPip,
      closeFloatingPip,
    })

    const store = useDirectMedia()
    await settle(2)
    store.attachSurface(ROOM, PEER)
    await store.startCamera(ROOM, PEER)
    store.detachSurface(ROOM)

    expect(store.nativeFloatingPipActive).toBe(true)
    const openEpoch1 = store.pipSyncEpoch
    expect(openEpoch1).toBeGreaterThan(0)
    expect(openFloatingPip).toHaveBeenCalledWith(
      expect.objectContaining({
        visible: true,
        epoch: openEpoch1,
        minimized: false,
        scope: 'wao-only',
        peerInitial: '娃',
      }),
    )

    // 在异步 openFloatingPip 尚未返回前立刻 stopAll：自增 epoch 并传给 closeFloatingPip
    await store.stopAll('user')
    const closeEpoch1 = store.pipSyncEpoch
    expect(closeEpoch1).toBeGreaterThan(openEpoch1)
    expect(closeFloatingPip).toHaveBeenCalledWith(closeEpoch1)

    // 迟到的异步 open 回调返回 + 推进 5s 心跳：绝不复活浮窗，也不再发送心跳 update
    resolveSlowOpen?.(true)
    await settle(2)
    const updatesAfterClose = updateFloatingPip.mock.calls.length
    await vi.advanceTimersByTimeAsync(NATIVE_PIP_HEARTBEAT_MS * 3)
    expect(updateFloatingPip.mock.calls.length).toBe(updatesAfterClose)
    expect(store.nativeFloatingPipActive).toBe(false)

    // 第二轮重新开启：epoch 继续严格大于 closeEpoch1
    openFloatingPip.mockImplementation(async () => true)
    store.attachSurface(ROOM, PEER)
    await store.startCamera(ROOM, PEER)
    store.detachSurface(ROOM)
    expect(store.pipSyncEpoch).toBeGreaterThan(closeEpoch1)
    expect(openFloatingPip).toHaveBeenLastCalledWith(
      expect.objectContaining({ epoch: store.pipSyncEpoch }),
    )
  })

  it('scope 默认 wao-only、localStorage 持久化与 toggle-minimize / toggle-scope / hangup / swap-streams 桥接动作', async () => {
    const pipListeners: Array<(action: Parameters<NonNullable<WaoDirectMediaBridge['onFloatingPipAction']>>[0] extends (a: infer A) => void ? A : never) => void> = []
    installBridge({
      getCapabilities: vi.fn(async () => ({ nativeScreenCapture: true, nativeFloatingPip: true })),
      openFloatingPip: vi.fn(async () => true),
      updateFloatingPip: vi.fn(async () => true),
      closeFloatingPip: vi.fn(async () => undefined),
      onFloatingPipAction: vi.fn((cb) => {
        pipListeners.push(cb)
        return () => undefined
      }),
    })

    const store = useDirectMedia()
    await settle(2)
    expect(store.pipScope).toBe('wao-only')
    expect(store.pipMinimized).toBe(false)

    store.attachSurface(ROOM, PEER)
    await store.startCamera(ROOM, PEER)
    store.detachSurface(ROOM)

    // 桥接动作 toggle-scope：切换并持久化到 localStorage
    for (const cb of [...pipListeners]) cb('toggle-scope')
    expect(store.pipScope).toBe('always-on-top')
    expect(localStorage.getItem(DIRECT_MEDIA_PIP_SCOPE_KEY)).toBe('always-on-top')
    expect(store.nativeFloatingPipState.scope).toBe('always-on-top')

    // 桥接动作 toggle-minimize：切为 1 行隐私微胶囊态，通话不断流
    for (const cb of [...pipListeners]) cb('toggle-minimize')
    expect(store.pipMinimized).toBe(true)
    expect(store.nativeFloatingPipState.minimized).toBe(true)
    expect(store.cameraOn).toBe(true)
    for (const cb of [...pipListeners]) cb('toggle-minimize')
    expect(store.pipMinimized).toBe(false)

    // 桥接动作 hangup：彻底结束通话，但保留已持久化的 scope 偏好
    for (const cb of [...pipListeners]) cb('hangup')
    await settle(2)
    expect(store.engaged).toBe(false)
    expect(store.pipScope).toBe('always-on-top')
    store.$dispose()

    // 新 Pinia 实例自动恢复 localStorage 中的 always-on-top 偏好
    setActivePinia(createPinia())
    useSessionStore().account = { accountId: 'acc-1', member: { id: 'alice', name: '娃哥' } } as AuthSession
    const restored = useDirectMedia()
    expect(restored.pipScope).toBe('always-on-top')
  })

  it('L1 止血：原生浮窗透传 connectionState / connectionError，并响应 retry / retry-connection 触发重连', async () => {
    const pipListeners: Array<(action: Parameters<NonNullable<WaoDirectMediaBridge['onFloatingPipAction']>>[0] extends (a: infer A) => void ? A : never) => void> = []
    const openFloatingPip = vi.fn(async () => true)
    const updateFloatingPip = vi.fn(async () => true)
    installBridge({
      getCapabilities: vi.fn(async () => ({ nativeScreenCapture: true, nativeFloatingPip: true })),
      openFloatingPip,
      updateFloatingPip,
      closeFloatingPip: vi.fn(async () => undefined),
      onFloatingPipAction: vi.fn((cb) => {
        pipListeners.push(cb)
        return () => undefined
      }),
    })

    const store = useDirectMedia()
    await settle(2)

    store.attachSurface(ROOM, PEER)
    await store.startCamera(ROOM, PEER)
    store.detachSurface(ROOM)
    await settle(2)

    // 正常等待/连接态：透传 connectionState，不附带 connectionError
    expect(store.nativeFloatingPipState.connectionState).toBe('waiting-peer')
    expect(store.nativeFloatingPipState.connectionError).toBeUndefined()
    expect(openFloatingPip).toHaveBeenCalledWith(
      expect.objectContaining({
        visible: true,
        connectionState: 'waiting-peer',
        placeholder: '等待画面…',
      }),
    )

    // 切换到 NAT 穿透失败态：同步透传 connectionState='nat-failed' 与 connectionError
    store.connection = 'failed'
    store.diagnostics = {
      ...store.diagnostics,
      phase: 'failed',
      iceState: 'failed',
      iceFailed: true,
    }
    await settle(2)

    expect(store.nativeFloatingPipState.connectionState).toBe('nat-failed')
    expect(store.nativeFloatingPipState.connectionError).toBe(
      'NAT 穿透失败：当前网络受限或代理拦截，需中继服务 TURN',
    )
    expect(store.nativeFloatingPipState.placeholder).toBe(
      'NAT 穿透失败：当前网络受限或代理拦截，需中继服务 TURN',
    )
    expect(updateFloatingPip).toHaveBeenLastCalledWith(
      expect.objectContaining({
        connectionState: 'nat-failed',
        connectionError: 'NAT 穿透失败：当前网络受限或代理拦截，需中继服务 TURN',
      }),
    )

    // 监听原生浮窗回传 retry 与 retry-connection，均触发重连（且不中断当前会话）
    const peerWatching = {
      roomId: ROOM,
      iceServers: [],
      participants: [
        {
          sessionId: 'peer-s1',
          memberId: PEER.memberId,
          name: PEER.name,
          cameraOn: false,
          screenOn: false,
          audioOn: false,
          watching: true,
          updatedAt: Date.now(),
        },
      ],
    }
    const countOffers = () => signal.mock.calls.filter(([, body]) => body.kind === 'offer').length
    store.roomStates[ROOM] = peerWatching
    const offersBefore = countOffers()
    store.connection = 'failed'
    for (const cb of [...pipListeners]) cb('retry')
    await settle(3)
    expect(store.engaged).toBe(true)
    expect(store.cameraOn).toBe(true)
    expect(countOffers()).toBeGreaterThan(offersBefore)

    // 同时兼容 'retry-connection' 事件名：对已有引擎调用 engine.retry() 触发重连
    const { DirectMediaEngine } = await import('@/utils/directMediaEngine')
    const engineRetrySpy = vi.spyOn(DirectMediaEngine.prototype, 'retry')
    store.connection = 'failed'
    for (const cb of [...pipListeners]) cb('retry-connection')
    await settle(3)
    expect(store.engaged).toBe(true)
    expect(store.cameraOn).toBe(true)
    expect(engineRetrySpy).toHaveBeenCalledTimes(1)
    engineRetrySpy.mockRestore()
  })

  it('对齐 #377 锁定契约：看屏标题优先于本地摄像头/麦克风，connectionError 受 512 字节 UTF-8 上限保护且恢复后清空', async () => {
    const { buildDirectMediaPipTitle, clampDirectMediaConnectionError, DIRECT_MEDIA_CONNECTION_ERROR_MAX_BYTES } =
      await import('@/types/directMedia')

    // 1. 标题优先级：观看远端屏幕优先于本地摄像头/麦克风
    expect(
      buildDirectMediaPipTitle({
        peerName: '娃弟',
        screenOwner: 'peer',
        screenOn: false,
        cameraOn: true,
        micOn: false,
        explicitAudioOnly: false,
      }),
    ).toBe('正在查看娃弟的屏幕 · 摄像头已开启')
    expect(
      buildDirectMediaPipTitle({
        peerName: '娃弟',
        screenOwner: 'peer',
        screenOn: false,
        cameraOn: false,
        micOn: true,
        explicitAudioOnly: false,
      }),
    ).toBe('正在查看娃弟的屏幕 · 麦克风已开启')
    expect(
      buildDirectMediaPipTitle({
        peerName: '娃弟',
        screenOwner: 'peer',
        screenOn: false,
        cameraOn: false,
        micOn: false,
        explicitAudioOnly: false,
      }),
    ).toBe('正在查看娃弟的屏幕')

    // 2. UTF-8 512 字节安全截断（不切碎多字节中文字符）
    const longCn = '穿透失败'.repeat(100)
    const clamped = clampDirectMediaConnectionError(longCn)
    expect(clamped).toBeDefined()
    expect(new TextEncoder().encode(clamped!).byteLength).toBeLessThanOrEqual(DIRECT_MEDIA_CONNECTION_ERROR_MAX_BYTES)
    expect(clamped).not.toContain('\uFFFD')

    // 3. Store 原生浮窗态：观看对端共享屏幕同时开启本地摄像头时标题不覆写；恢复连接态自动清空 connectionError
    const store = useDirectMedia()
    store.attachSurface(ROOM, PEER)
    store.activeRoomId = ROOM
    store.watching = true
    store.cameraOn = true
    store.roomStates[ROOM] = {
      roomId: ROOM,
      iceServers: [],
      participants: [
        {
          sessionId: 'peer-s1',
          memberId: PEER.memberId,
          cameraOn: false,
          screenOn: true,
          audioOn: false,
          watching: true,
          updatedAt: Date.now(),
        },
      ],
    }
    expect(store.nativeFloatingPipState.title).toBe('正在查看娃弟的屏幕 · 摄像头已开启')

    store.connection = 'failed'
    store.diagnostics = { ...store.diagnostics, phase: 'failed', iceState: 'failed', iceFailed: true }
    expect(store.nativeFloatingPipState.connectionState).toBe('nat-failed')
    expect(store.nativeFloatingPipState.connectionError).toContain('NAT 穿透失败')

    store.connection = 'reconnecting'
    store.diagnostics = { ...store.diagnostics, phase: 'ice', iceState: 'checking', iceFailed: false }
    expect(store.nativeFloatingPipState.connectionState).toBe('reconnecting')
    expect(store.nativeFloatingPipState.connectionError).toBeUndefined()

    store.connection = 'connected'
    expect(store.nativeFloatingPipState.connectionState).toBe('connected')
    expect(store.nativeFloatingPipState.connectionError).toBeUndefined()
  })
})
