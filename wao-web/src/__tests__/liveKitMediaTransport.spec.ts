import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { DisconnectReason, RoomEvent, Track, type LocalTrackPublication, type RoomOptions, type TrackPublishOptions } from 'livekit-client'
import type { AuthSession } from '@/api/auth'
import * as api from '@/api/directMedia'
import DirectMediaLinkStatus from '@/components/chat/media/DirectMediaLinkStatus.vue'
import { useDirectMedia } from '@/stores/directMedia'
import { useSessionStore } from '@/stores/session'
import { DIRECT_MEDIA_CONNECTION_ERROR_MAX_BYTES, type DirectMediaPipAction, type DirectMediaPipState, type WaoDirectMediaBridge } from '@/types/directMedia'
import {
  ANNOTATE_MAX_BYTES,
  ANNOTATE_MAX_POINTS,
  ANNOTATE_TOPIC,
  LiveKitMediaTransport,
  POINTER_MAX_BYTES,
  POINTER_MOVE_MIN_INTERVAL_MS,
  POINTER_TOPIC,
  REMOTE_CONTROL_TOPIC,
  buildLiveKitRoomOptions,
  buildTrackPublishOptions,
  decimateAnnotationPoints,
  encodeScreenAnnotationPayload,
  encodeScreenPointerPayload,
  extractLiveKitTelemetry,
  parseScreenAnnotationPayload,
  parseScreenPointerPayload,
  type DirectMediaAnnotationPayload,
  type LiveKitRoomLike,
} from '@/utils/liveKitMediaTransport'
import { FakeStream, FakeTrack } from './directMediaFakes'

/* ------------------------------------------------------------------ */
/* Fake LiveKit Room                                                   */
/* ------------------------------------------------------------------ */

type Listener = (...args: any[]) => void

class FakeLiveKitRoom implements LiveKitRoomLike {
  static instances: FakeLiveKitRoom[] = []
  state = 'disconnected'
  connectCalls: Array<{ url: string; token: string }> = []
  disconnectCalls: boolean[] = []
  published: Array<{ track: MediaStreamTrack; options?: TrackPublishOptions; senderParams: Record<string, unknown> }> = []
  unpublished: Array<{ track: MediaStreamTrack; stopOnUnpublish?: boolean }> = []
  dataPublished: Array<{ data: Uint8Array; options?: { reliable?: boolean; topic?: string } }> = []
  remoteParticipants = new Map<string, any>()
  listeners = new Map<string, Set<Listener>>()
  statsEntries: Array<Record<string, unknown>> = []
  failConnectWith: Error | null = null

  readonly options: RoomOptions

  constructor(options: RoomOptions) {
    this.options = options
    FakeLiveKitRoom.instances.push(this)
  }

  localParticipant = {
    identity: 'alice',
    publishTrack: vi.fn(async (track: MediaStreamTrack, options?: TrackPublishOptions) => {
      const senderParams: Record<string, unknown> = { encodings: [{}] }
      const sender = {
        getParameters: () => senderParams,
        setParameters: vi.fn(async (next: Record<string, unknown>) => {
          Object.assign(senderParams, next)
        }),
      }
      this.published.push({ track, options, senderParams })
      return {
        track: {
          mediaStreamTrack: track,
          sender,
          replaceTrack: vi.fn(async () => undefined),
        },
      } as unknown as LocalTrackPublication
    }),
    unpublishTrack: vi.fn(async (track: MediaStreamTrack, stopOnUnpublish?: boolean) => {
      this.unpublished.push({ track, stopOnUnpublish })
      return undefined
    }),
    publishData: vi.fn(async (data: Uint8Array, options?: { reliable?: boolean; topic?: string }) => {
      this.dataPublished.push({ data, options })
    }),
  }

  engine = {
    pcManager: {
      subscriber: {
        pc: {
          getStats: async () => new Map(this.statsEntries.map((entry, idx) => [String(entry.id ?? idx), entry])),
        } as unknown as RTCPeerConnection,
      },
    },
  }

  async connect(url: string, token: string): Promise<void> {
    this.connectCalls.push({ url, token })
    if (this.failConnectWith) throw this.failConnectWith
    this.state = 'connected'
  }

  async disconnect(stopTracks = false): Promise<void> {
    this.disconnectCalls.push(stopTracks)
    this.state = 'disconnected'
  }

  on(event: string, listener: Listener) {
    const set = this.listeners.get(event) ?? new Set()
    set.add(listener)
    this.listeners.set(event, set)
    return this
  }

  off(event: string, listener: Listener) {
    this.listeners.get(event)?.delete(listener)
    return this
  }

  emit(event: string, ...args: any[]) {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener(...args)
  }
}

vi.mock('livekit-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('livekit-client')>()
  return {
    ...actual,
    Room: vi.fn(function (options: RoomOptions) {
      return new FakeLiveKitRoom(options)
    }),
  }
})

vi.mock('@/api/directMedia', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/directMedia')>()
  return {
    ...actual,
    readDirectMediaState: vi.fn(),
    reportDirectMediaPresence: vi.fn(),
    requestLiveKitToken: vi.fn(),
    sendDirectMediaSignal: vi.fn(async () => undefined),
    sendDirectMediaOfflineKeepalive: vi.fn(),
    readDirectMediaSignals: vi.fn(async () => ({ cursor: 0, events: [], state: null })),
  }
})

const ROOM_ID = 'dm-livekit-room'
const PEER = { memberId: 'bob', name: '娃弟' }

const ALLOWED_BRIDGE_STATES = new Set([
  'idle',
  'waiting-peer',
  'signaling',
  'ice',
  'connecting',
  'connected',
  'reconnecting',
  'disconnected',
  'nat-failed',
  'failed',
])

function last<T>(items: readonly T[]): T | undefined {
  return items[items.length - 1]
}

function mockLiveKitToken(seq = 1): api.LiveKitTokenResponse {
  return {
    url: 'wss://wao.wayuwa.cn/livekit-rtc',
    token: `jwt.token.${seq}`,
    roomName: `wao-dm-${ROOM_ID}`,
    identity: 'alice',
    expiresAt: Date.now() + 900_000,
  }
}

describe('LiveKitMediaTransport 单元测试', () => {
  beforeEach(() => {
    FakeLiveKitRoom.instances = []
    vi.stubGlobal('MediaStream', FakeStream)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('Room 默认开启 adaptiveStream、dynacast 与摄像头 simulcast/backupCodec，不自动销毁本地轨道', () => {
    const opts = buildLiveKitRoomOptions()
    expect(opts.adaptiveStream).toBe(true)
    expect(opts.dynacast).toBe(true)
    expect(opts.stopLocalTrackOnUnpublish).toBe(false)
    expect(opts.publishDefaults?.simulcast).toBe(true)
    expect(opts.publishDefaults?.backupCodec).toBe(true)

    const camOpts = buildTrackPublishOptions('camera')
    expect(camOpts.source).toBe(Track.Source.Camera)
    expect(camOpts.simulcast).toBe(true)
    expect(camOpts.backupCodec).toBe(true)
    expect(camOpts.degradationPreference).toBe('maintain-framerate')
  })

  it('自定义 ScreenCaptureKit 屏幕轨道强制 contentHint=detail、simulcast=false 与 maintain-resolution', async () => {
    const statuses: string[] = []
    let latestRoom!: FakeLiveKitRoom
    const transport = new LiveKitMediaTransport({
      myMemberId: 'alice',
      fetchToken: async () => mockLiveKitToken(1),
      createRoom: (opts) => {
        latestRoom = new FakeLiveKitRoom(opts)
        return latestRoom
      },
      createStream: (tracks) => new FakeStream(tracks as unknown as FakeTrack[]) as unknown as MediaStream,
      onStatus: (status) => statuses.push(status),
    })

    // 模拟 Mac 原生 ScreenCaptureKit -> FrameCanvasBridge 产出的自定义 MediaStreamTrack
    const sckTrack = new FakeTrack('video', { label: 'ScreenCaptureKit-Display-1' }) as unknown as MediaStreamTrack
    await transport.setLocalTrack('screen', sckTrack)
    await flushPromises()

    expect(statuses).toContain('connected')
    expect(latestRoom.connectCalls).toEqual([{ url: 'wss://wao.wayuwa.cn/livekit-rtc', token: 'jwt.token.1' }])
    expect(sckTrack.contentHint).toBe('detail')
    expect(latestRoom.published).toHaveLength(1)
    expect(latestRoom.published[0]?.track).toBe(sckTrack)
    expect(latestRoom.published[0]?.options).toMatchObject({
      source: Track.Source.ScreenShare,
      simulcast: false,
      degradationPreference: 'maintain-resolution',
    })
    expect(latestRoom.published[0]?.senderParams.degradationPreference).toBe('maintain-resolution')

    // 静音麦克风时 unpublishTrack(..., false) 不停止本地轨
    const micTrack = new FakeTrack('audio', { label: 'MacBook Mic' }) as unknown as MediaStreamTrack
    await transport.setLocalTrack('audio', micTrack)
    await transport.replaceTrack('audio', null)
    expect(latestRoom.unpublished).toContainEqual({ track: micTrack, stopOnUnpublish: false })
    expect(micTrack.readyState).toBe('live')

    transport.close()
    expect(latestRoom.disconnectCalls).toEqual([false])
  })

  it('Reconnecting / Reconnected / Disconnected 状态与原因正确同步，retry 拉取新令牌重连并重发轨道', async () => {
    let tokenCalls = 0
    const statuses: string[] = []
    const reasons: Array<string | undefined> = []
    const rooms: FakeLiveKitRoom[] = []

    const transport = new LiveKitMediaTransport({
      myMemberId: 'alice',
      fetchToken: async () => mockLiveKitToken(++tokenCalls),
      createRoom: (opts) => {
        const room = new FakeLiveKitRoom(opts)
        rooms.push(room)
        return room
      },
      createStream: (tracks) => new FakeStream(tracks as unknown as FakeTrack[]) as unknown as MediaStream,
      onStatus: (s) => statuses.push(s),
      onFailureReason: (r) => reasons.push(r),
    })

    const camTrack = new FakeTrack('video', { label: 'FaceTime HD' }) as unknown as MediaStreamTrack
    await transport.setLocalTrack('camera', camTrack)
    await flushPromises()
    expect(rooms).toHaveLength(1)
    expect(transport.status).toBe('connected')

    // 波动重连：清空错误原因
    rooms[0]!.state = 'reconnecting'
    rooms[0]!.emit(RoomEvent.Reconnecting)
    expect(transport.status).toBe('reconnecting')
    expect(last(reasons)).toBeUndefined()

    rooms[0]!.state = 'connected'
    rooms[0]!.emit(RoomEvent.Reconnected)
    expect(transport.status).toBe('connected')
    expect(last(reasons)).toBeUndefined()

    // 断线失败：推送清晰可读错误原因（<= 512 字节）
    rooms[0]!.state = 'disconnected'
    rooms[0]!.emit(RoomEvent.Disconnected, DisconnectReason.SIGNAL_CLOSE)
    expect(transport.status).toBe('failed')
    expect(last(reasons)).toContain('LiveKit 信令连接失败')
    expect(new TextEncoder().encode(last(reasons) ?? '').byteLength).toBeLessThanOrEqual(
      DIRECT_MEDIA_CONNECTION_ERROR_MAX_BYTES,
    )

    // 用户点击重试：重新拿 token、建新房并自动重新发布先前活跃摄像头轨
    transport.retry()
    await flushPromises()
    expect(tokenCalls).toBe(2)
    expect(rooms).toHaveLength(2)
    expect(transport.status).toBe('connected')
    expect(last(reasons)).toBeUndefined()
    expect(rooms[1]!.published.map((p) => p.track)).toContain(camTrack)

    transport.close()
  })

  it('collectStats 正确解析传输协议（UDP / TCP / TLS 443）、分辨率、帧率、码率、RTT 与丢包率', async () => {
    let room!: FakeLiveKitRoom
    const transport = new LiveKitMediaTransport({
      myMemberId: 'alice',
      fetchToken: async () => mockLiveKitToken(1),
      createRoom: (opts) => {
        room = new FakeLiveKitRoom(opts)
        return room
      },
      createStream: (tracks) => new FakeStream(tracks as unknown as FakeTrack[]) as unknown as MediaStream,
    })
    await flushPromises()

    room.statsEntries = [
      { id: 't1', type: 'transport', selectedCandidatePairId: 'pair1' },
      {
        id: 'pair1',
        type: 'candidate-pair',
        state: 'succeeded',
        selected: true,
        localCandidateId: 'lc1',
        remoteCandidateId: 'rc1',
        currentRoundTripTime: 0.032,
      },
      { id: 'lc1', type: 'local-candidate', protocol: 'tcp', relayProtocol: 'tls', port: 443 },
      { id: 'rc1', type: 'remote-candidate', protocol: 'tcp', port: 443 },
      {
        id: 'v1',
        type: 'inbound-rtp',
        kind: 'video',
        frameWidth: 1920,
        frameHeight: 1080,
        framesPerSecond: 15,
        bytesReceived: 100_000,
        packetsReceived: 100,
        packetsLost: 0,
        timestamp: 1_000,
      },
    ]
    await transport.collectStats()

    // 第二次采样计算码率与丢包率增量（2 秒增量 500KB = 2000 kbps，1/200 = 0.5% 丢包）
    room.statsEntries[4] = {
      id: 'v1',
      type: 'inbound-rtp',
      kind: 'video',
      frameWidth: 1920,
      frameHeight: 1080,
      framesPerSecond: 15,
      bytesReceived: 600_000,
      packetsReceived: 299,
      packetsLost: 1,
      timestamp: 3_000,
    }
    await transport.collectStats()

    expect(transport.diagnostics).toMatchObject({
      transportMode: 'livekit',
      roomState: 'connected',
      protocol: 'TLS 443',
      resolution: '1920×1080',
      fps: 15,
      bitrateKbps: 2000,
      rttMs: 32,
      lossPct: 0.5,
    })

    // 校验 UDP 协议识别
    const udpReport = new Map([
      ['p', { id: 'p', type: 'candidate-pair', state: 'succeeded', selected: true, localCandidateId: 'l', remoteCandidateId: 'r' }],
      ['l', { id: 'l', type: 'local-candidate', protocol: 'udp', port: 50000 }],
      ['r', { id: 'r', type: 'remote-candidate', protocol: 'udp', port: 7882 }],
    ])
    expect(extractLiveKitTelemetry([udpReport], null).protocol).toBe('UDP')

    transport.close()
  })

  it('预留 wao-remote-control-v1 DataChannel 钩子默认关闭，开启后按 topic 收发受控指令', async () => {
    let room!: FakeLiveKitRoom
    const transport = new LiveKitMediaTransport({
      myMemberId: 'alice',
      fetchToken: async () => mockLiveKitToken(1),
      createRoom: (opts) => {
        room = new FakeLiveKitRoom(opts)
        return room
      },
      createStream: (tracks) => new FakeStream(tracks as unknown as FakeTrack[]) as unknown as MediaStream,
    })
    await flushPromises()

    const received: Array<{ type: string; from: string }> = []
    transport.remoteControl.onMessage((env, from) => received.push({ type: env.type, from }))

    // 默认关闭：发不出去，收也直接丢弃
    expect(transport.remoteControl.topic).toBe(REMOTE_CONTROL_TOPIC)
    expect(transport.remoteControl.enabled).toBe(false)
    expect(await transport.remoteControl.send('pointer-move', { x: 0.5, y: 0.5 })).toBe(false)
    expect(room.dataPublished).toHaveLength(0)

    const samplePayload = new TextEncoder().encode(
      JSON.stringify({ protocol: REMOTE_CONTROL_TOPIC, version: 1, type: 'control-request', seq: 1, ts: 100 }),
    )
    room.emit(RoomEvent.DataReceived, samplePayload, { identity: 'bob' }, undefined, REMOTE_CONTROL_TOPIC)
    expect(received).toHaveLength(0)

    // 显式开启后按 wao-remote-control-v1 正常收发
    transport.remoteControl.setEnabled(true)
    expect(await transport.remoteControl.send('control-grant', { session: 's1' })).toBe(true)
    expect(room.dataPublished).toHaveLength(1)
    expect(room.dataPublished[0]?.options).toEqual({ reliable: true, topic: REMOTE_CONTROL_TOPIC })
    expect(await transport.remoteControl.send('pointer-move', { x: 0.2, y: 0.8 })).toBe(true)
    expect(room.dataPublished[1]?.options).toEqual({ reliable: false, topic: REMOTE_CONTROL_TOPIC })

    room.emit(RoomEvent.DataReceived, samplePayload, { identity: 'bob' }, undefined, REMOTE_CONTROL_TOPIC)
    expect(received).toEqual([{ type: 'control-request', from: 'bob' }])

    // 关闭传输层后自动复位为禁用
    transport.close()
    expect(transport.remoteControl.enabled).toBe(false)
  })
})

describe('useDirectMedia + LiveKit SFU 集成、桥接契约与诊断面板', () => {
  beforeEach(() => {
    FakeLiveKitRoom.instances = []
    vi.stubGlobal('MediaStream', FakeStream)
    setActivePinia(createPinia())
    useSessionStore().account = { accountId: 'acc-1', member: { id: 'alice', name: '娃哥' } } as AuthSession
    vi.mocked(api.requestLiveKitToken).mockResolvedValue(mockLiveKitToken(1))
    vi.mocked(api.reportDirectMediaPresence).mockResolvedValue(null)
  })

  afterEach(() => {
    useDirectMedia().$dispose()
    delete window.waoDirectMedia
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('transportMode=livekit 自动接入 LiveKit，透传状态到 Mac 桥接，响应 retry，关闭最后画面自动静麦退场并递增 epoch', async () => {
    const pipStates: DirectMediaPipState[] = []
    const closedEpochs: Array<number | undefined> = []
    let pipActionHandler: ((action: DirectMediaPipAction) => void) | undefined

    const bridge: Partial<WaoDirectMediaBridge> = {
      getCapabilities: vi.fn(async () => ({ nativeScreenCapture: false, nativeFloatingPip: true })),
      openFloatingPip: vi.fn(async (s) => {
        pipStates.push(s)
        return true
      }),
      updateFloatingPip: vi.fn(async (s) => {
        pipStates.push(s)
        return true
      }),
      closeFloatingPip: vi.fn(async (epoch) => {
        closedEpochs.push(epoch)
      }),
      onFloatingPipAction: vi.fn((cb) => {
        pipActionHandler = cb
        return () => undefined
      }),
    }
    window.waoDirectMedia = bridge

    const camTrack = new FakeTrack('video', { deviceId: 'cam-1' })
    const micTrack = new FakeTrack('audio', { deviceId: 'mic-1' })
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn(async (constraints: MediaStreamConstraints) =>
          new FakeStream([constraints.video ? camTrack : micTrack]),
        ),
        enumerateDevices: vi.fn(async () => []),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    })

    const liveKitState: api.DirectMediaState = {
      roomId: ROOM_ID,
      transportMode: 'livekit',
      participants: [
        {
          memberId: 'bob',
          sessionId: 'bob-s1',
          cameraOn: true,
          screenOn: false,
          audioOn: false,
          watching: true,
          updatedAt: Date.now(),
        },
      ],
      iceServers: [],
    }
    vi.mocked(api.readDirectMediaState).mockResolvedValue(liveKitState)
    vi.mocked(api.reportDirectMediaPresence).mockResolvedValue(liveKitState)

    const store = useDirectMedia()
    await store.startCamera(ROOM_ID, PEER)
    await store.toggleMicrophone()
    await flushPromises()

    expect(store.transportMode).toBe('livekit')
    expect(api.requestLiveKitToken).toHaveBeenCalledWith(ROOM_ID)
    expect(FakeLiveKitRoom.instances).toHaveLength(1)
    expect(store.connection).toBe('connected')
    expect(store.getRemoteControlChannel()?.enabled).toBe(false)

    // 切离私聊页打开原生浮窗：校验桥接契约
    store.setLayoutMode('corner')
    await flushPromises()
    const connectedPip = last(pipStates)!
    expect(ALLOWED_BRIDGE_STATES.has(connectedPip.connectionState!)).toBe(true)
    expect(connectedPip.connectionState).toBe('connected')
    expect(connectedPip.connectionError).toBeUndefined()
    const openEpoch = connectedPip.epoch
    expect(openEpoch).toBeGreaterThan(0)

    // 模拟 LiveKit 断线 → 错误态透传到桥接（UTF-8 <= 512）
    FakeLiveKitRoom.instances[0]!.emit(RoomEvent.Disconnected, DisconnectReason.SIGNAL_CLOSE)
    await flushPromises()
    const failedPip = last(pipStates)!
    expect(failedPip.connectionState).toBe('failed')
    expect(failedPip.connectionError).toContain('LiveKit')
    expect(new TextEncoder().encode(failedPip.connectionError ?? '').byteLength).toBeLessThanOrEqual(
      DIRECT_MEDIA_CONNECTION_ERROR_MAX_BYTES,
    )

    // 原生浮窗回传 'retry' 动作 → 触发重连并清空 connectionError
    vi.mocked(api.requestLiveKitToken).mockResolvedValueOnce(mockLiveKitToken(2))
    pipActionHandler?.('retry')
    await flushPromises()
    expect(api.requestLiveKitToken).toHaveBeenCalledTimes(2)
    expect(store.connection).toBe('connected')
    expect(store.connectionError).toBeUndefined()
    expect(last(pipStates)?.connectionError).toBeUndefined()

    // 通话活跃态关闭本端摄像头：仅取消发布摄像头轨，保持 LiveKit 连接、麦与浮窗存活
    await store.stopCamera()
    await flushPromises()
    expect(store.cameraOn).toBe(false)
    expect(store.micOn).toBe(true)
    expect(store.engaged).toBe(true)
    expect(store.activeRoomId).toBe(ROOM_ID)
    expect(store.connection).toBe('connected')
    expect(closedEpochs).toHaveLength(0)

    // 点击明确挂断入口（stopAll）：彻底退场、断开 LiveKit 并递增 epoch 杜绝幽灵弹框
    await store.stopAll('user')
    await flushPromises()
    expect(store.cameraOn).toBe(false)
    expect(store.micOn).toBe(false)
    expect(store.engaged).toBe(false)
    expect(store.activeRoomId).toBe('')
    expect(store.pipSyncEpoch).toBeGreaterThan(openEpoch)
    expect(last(closedEpochs)).toBe(store.pipSyncEpoch)
    expect(last(FakeLiveKitRoom.instances)?.disconnectCalls.length).toBeGreaterThanOrEqual(1)
  })

  it('LiveKit 诊断面板真实展示 LiveKit SFU / 房间状态 / 协议 / 分辨率帧率 / 码率 / RTT丢包，不出现旧 TURN 提示', async () => {
    const store = useDirectMedia()
    store.peers = { [ROOM_ID]: PEER }
    store.roomStates = {
      [ROOM_ID]: {
        roomId: ROOM_ID,
        transportMode: 'livekit',
        participants: [
          { memberId: 'bob', sessionId: 'bob-s1', cameraOn: false, screenOn: true, audioOn: false, watching: true, updatedAt: 1 },
        ],
        iceServers: [],
      },
    }
    store.activeRoomId = ROOM_ID
    store.watching = true
    store.connection = 'connected'
    store.diagnostics = {
      ...store.diagnostics,
      transportMode: 'livekit',
      roomState: 'connected',
      protocol: 'UDP',
      resolution: '1920×1080',
      fps: 15,
      bitrateKbps: 2150,
      rttMs: 24,
      lossPct: 0.1,
    }

    const wrapper = mount(DirectMediaLinkStatus, { attachTo: document.body })
    await wrapper.get('[data-testid="dm-diag-toggle"]').trigger('click')
    await flushPromises()

    const diag = document.body.querySelector('[data-testid="dm-diag"]')!
    expect(diag).not.toBeNull()
    expect(diag.querySelector('[data-testid="dm-diag-arch"]')?.textContent).toBe('LiveKit SFU')
    expect(diag.querySelector('[data-testid="dm-diag-room-state"]')?.textContent).toBe('已连接')
    expect(diag.querySelector('[data-testid="dm-diag-protocol"]')?.textContent).toBe('UDP')
    expect(diag.querySelector('[data-testid="dm-diag-video"]')?.textContent).toBe('1920×1080 · 15 fps')
    expect(diag.querySelector('[data-testid="dm-diag-bitrate"]')?.textContent).toBe('2150 kbps')
    expect(diag.querySelector('[data-testid="dm-diag-net"]')?.textContent).toBe('24 ms · 0.1%')

    // 失败态不出现旧的「请联系管理员部署 TURN」文案
    store.connection = 'failed'
    store.connectionError = 'LiveKit 信令连接失败，请检查网络或代理后重试'
    store.diagnostics = { ...store.diagnostics, roomState: 'disconnected', failureReason: store.connectionError }
    await flushPromises()
    const advice = document.body.querySelector('[data-testid="dm-diag-advice"]')?.textContent ?? ''
    expect(advice).toContain('LiveKit')
    expect(advice).not.toContain('TURN')
    wrapper.unmount()
  })

  it('wao.pointer.v1 DataChannel：白名单 topic 过滤、超 256B 丢弃、坐标越界丢弃与 move <= 15Hz 节流', async () => {
    let latestRoom!: FakeLiveKitRoom
    const transport = new LiveKitMediaTransport({
      myMemberId: 'alice',
      fetchToken: async () => mockLiveKitToken(9),
      createRoom: (opts) => {
        latestRoom = new FakeLiveKitRoom(opts)
        return latestRoom
      },
      createStream: (tracks) => new FakeStream(tracks as unknown as FakeTrack[]) as unknown as MediaStream,
    })
    await flushPromises()

    const received: Array<{ kind: string; x: number; y: number; senderName: string; from: string }> = []
    transport.pointer.onMessage((payload, from) => {
      received.push({ kind: payload.kind, x: payload.x, y: payload.y, senderName: payload.senderName, from })
    })

    // 1. 发送端：move 使用 reliable: false 且严格节流 <= 15Hz (>= 67ms)
    const sent1 = await transport.pointer.send('move', 0.25, 0.5, '娃哥', 1000)
    const sent2 = await transport.pointer.send('move', 0.3, 0.5, '娃哥', 1000 + POINTER_MOVE_MIN_INTERVAL_MS - 1)
    const sent3 = await transport.pointer.send('move', 0.4, 0.6, '娃哥', 1000 + POINTER_MOVE_MIN_INTERVAL_MS)
    const sentPulse = await transport.pointer.send('pulse', 0.4, 0.6, '娃哥', 1000 + POINTER_MOVE_MIN_INTERVAL_MS + 5)
    const sentClear = await transport.pointer.send('clear', 0, 0, '娃哥', 1000 + POINTER_MOVE_MIN_INTERVAL_MS + 10)
    const sentInvalid = await transport.pointer.send('move', 1.2, 0.5, '娃哥', 2000)

    expect(sent1).toBe(true)
    expect(sent2).toBe(false)
    expect(sent3).toBe(true)
    expect(sentPulse).toBe(true)
    expect(sentClear).toBe(true)
    expect(sentInvalid).toBe(false)

    expect(latestRoom.dataPublished).toHaveLength(4)
    expect(latestRoom.dataPublished[0]!.options).toEqual({ reliable: false, topic: POINTER_TOPIC })
    expect(latestRoom.dataPublished[1]!.options).toEqual({ reliable: false, topic: POINTER_TOPIC })
    expect(latestRoom.dataPublished[2]!.options).toEqual({ reliable: true, topic: POINTER_TOPIC })
    expect(latestRoom.dataPublished[3]!.options).toEqual({ reliable: true, topic: POINTER_TOPIC })
    for (const item of latestRoom.dataPublished) {
      expect(item.data.byteLength).toBeLessThan(POINTER_MAX_BYTES)
    }

    // 2. 接收端：合法载荷放行，非白名单 topic / >= 256B / 坐标越界一律丢弃
    const validBytes = encodeScreenPointerPayload({ v: 1, kind: 'pulse', x: 0.5, y: 0.75, senderName: '娃弟', ts: 1234 })!
    latestRoom.emit(RoomEvent.DataReceived, validBytes, { identity: 'bob' }, undefined, POINTER_TOPIC)
    expect(received).toHaveLength(1)
    expect(received[0]).toEqual({ kind: 'pulse', x: 0.5, y: 0.75, senderName: '娃弟', from: 'bob' })

    // 非白名单 topic
    latestRoom.emit(RoomEvent.DataReceived, validBytes, { identity: 'bob' }, undefined, 'wao.evil.v1')
    expect(received).toHaveLength(1)

    // 超过 256B 载荷
    const oversized = new TextEncoder().encode(
      JSON.stringify({ v: 1, kind: 'move', x: 0.5, y: 0.5, senderName: 'x'.repeat(240), ts: 1234 }),
    )
    expect(oversized.byteLength).toBeGreaterThanOrEqual(POINTER_MAX_BYTES)
    expect(parseScreenPointerPayload(oversized, POINTER_TOPIC)).toBeNull()
    latestRoom.emit(RoomEvent.DataReceived, oversized, { identity: 'bob' }, undefined, POINTER_TOPIC)
    expect(received).toHaveLength(1)

    // 坐标越界（x < 0 / y > 1）
    const outOfBoundsX = new TextEncoder().encode(
      JSON.stringify({ v: 1, kind: 'move', x: -0.01, y: 0.5, senderName: '娃弟', ts: 1234 }),
    )
    const outOfBoundsY = new TextEncoder().encode(
      JSON.stringify({ v: 1, kind: 'move', x: 0.5, y: 1.05, senderName: '娃弟', ts: 1234 }),
    )
    latestRoom.emit(RoomEvent.DataReceived, outOfBoundsX, { identity: 'bob' }, undefined, POINTER_TOPIC)
    latestRoom.emit(RoomEvent.DataReceived, outOfBoundsY, { identity: 'bob' }, undefined, POINTER_TOPIC)
    expect(received).toHaveLength(1)

    transport.close()
  })

  it('共享屏幕「文档清晰 vs 视频流畅」原地热切换不断流，不支持 setParameters 时静默优雅降级', async () => {
    let latestRoom!: FakeLiveKitRoom
    const transport = new LiveKitMediaTransport({
      myMemberId: 'alice',
      fetchToken: async () => mockLiveKitToken(10),
      createRoom: (opts) => {
        latestRoom = new FakeLiveKitRoom(opts)
        return latestRoom
      },
      createStream: (tracks) => new FakeStream(tracks as unknown as FakeTrack[]) as unknown as MediaStream,
    })
    await flushPromises()

    const screenTrack = new FakeTrack('video', { label: 'screen-1' }) as unknown as MediaStreamTrack
    await transport.setLocalTrack('screen', screenTrack)
    expect(latestRoom.published).toHaveLength(1)
    expect(screenTrack.contentHint).toBe('detail')
    expect(latestRoom.published[0]!.senderParams.degradationPreference).toBe('maintain-resolution')
    expect((latestRoom.published[0]!.senderParams.encodings as Array<{ maxFramerate?: number }>)[0]?.maxFramerate).toBe(15)

    // 热切「视频流畅」：原地修改参数，不触发 unpublish / publish
    const okMotion = await transport.setScreenPreset('motion')
    expect(okMotion).toBe(true)
    expect(transport.getScreenPreset()).toBe('motion')
    expect(screenTrack.contentHint).toBe('motion')
    expect(latestRoom.published[0]!.senderParams.degradationPreference).toBe('maintain-framerate')
    expect((latestRoom.published[0]!.senderParams.encodings as Array<{ maxFramerate?: number }>)[0]?.maxFramerate).toBe(30)
    expect(latestRoom.unpublished).toHaveLength(0)
    expect(latestRoom.published).toHaveLength(1)

    // 热切回「文档清晰」
    const okDetail = await transport.setScreenPreset('detail')
    expect(okDetail).toBe(true)
    expect(screenTrack.contentHint).toBe('detail')
    expect(latestRoom.published[0]!.senderParams.degradationPreference).toBe('maintain-resolution')
    expect((latestRoom.published[0]!.senderParams.encodings as Array<{ maxFramerate?: number }>)[0]?.maxFramerate).toBe(15)

    // 优雅降级：sender.setParameters 抛错时不中断调用
    const pub = (transport as unknown as { publishedTracks: Map<string, { pub: { track: { sender: RTCRtpSender } } }> }).publishedTracks.get('screen')
    pub!.pub.track.sender.setParameters = vi.fn(async () => {
      throw new Error('unsupported')
    })
    await expect(transport.setScreenPreset('motion')).resolves.toBe(false)
    expect(screenTrack.contentHint).toBe('motion')

    transport.close()
  })

  it('wao.annotate.v1 DataChannel：reliable=true、< 2KB、画笔抽稀 <= 60 点、非白名单 topic 与非法载荷静默丢弃', async () => {
    let latestRoom!: FakeLiveKitRoom
    const transport = new LiveKitMediaTransport({
      myMemberId: 'alice',
      fetchToken: async () => mockLiveKitToken(11),
      createRoom: (opts) => {
        latestRoom = new FakeLiveKitRoom(opts)
        return latestRoom
      },
      createStream: (tracks) => new FakeStream(tracks as unknown as FakeTrack[]) as unknown as MediaStream,
    })
    await flushPromises()

    const received: Array<{ payload: DirectMediaAnnotationPayload; from: string }> = []
    transport.annotation.onMessage((payload, from) => {
      received.push({ payload, from })
    })

    // 1. 超过 60 点的自由画笔发送前自动抽稀至 <= 60 点，且载荷 < 2048B、reliable: true
    const densePoints: Array<[number, number]> = Array.from({ length: 120 }, (_, i) => [
      i / 119,
      Math.min(1, Math.max(0, 0.2 + 0.6 * (i / 119))),
    ])
    const decimated = decimateAnnotationPoints(densePoints)
    expect(decimated).toHaveLength(ANNOTATE_MAX_POINTS)
    expect(decimated[0]).toEqual([0, 0.2])
    expect(decimated[decimated.length - 1]).toEqual([1, 0.8])

    const sentStroke = await transport.annotation.send({
      id: 'stroke-1',
      kind: 'stroke',
      color: 'amber',
      points: densePoints,
      senderName: '娃哥',
      ts: 1001,
    })
    const sentRect = await transport.annotation.send({
      id: 'rect-1',
      kind: 'rect',
      color: 'coral',
      points: [[0.15, 0.2], [0.65, 0.72]],
      senderName: '娃哥',
      ts: 1002,
    })
    const sentClear = await transport.annotation.send({
      id: 'clear-1',
      kind: 'clear',
      color: 'indigo',
      points: [],
      senderName: '娃哥',
      ts: 1003,
    })

    expect(sentStroke).toBe(true)
    expect(sentRect).toBe(true)
    expect(sentClear).toBe(true)
    expect(latestRoom.dataPublished).toHaveLength(3)
    for (const item of latestRoom.dataPublished) {
      expect(item.options).toEqual({ reliable: true, topic: ANNOTATE_TOPIC })
      expect(item.data.byteLength).toBeLessThan(ANNOTATE_MAX_BYTES)
    }
    const decodedStroke = JSON.parse(new TextDecoder().decode(latestRoom.dataPublished[0]!.data)) as DirectMediaAnnotationPayload
    expect(decodedStroke.points.length).toBeLessThanOrEqual(ANNOTATE_MAX_POINTS)

    // 2. 接收端：合法载荷放行，非白名单 topic / 超 2KB / 越界坐标 / 非法枚举一律静默丢弃
    const validRectBytes = encodeScreenAnnotationPayload({
      v: 1,
      id: 'remote-rect-1',
      kind: 'rect',
      color: 'indigo',
      points: [[0.2, 0.25], [0.7, 0.8]],
      senderName: '娃弟',
      ts: 2001,
    })!
    latestRoom.emit(RoomEvent.DataReceived, validRectBytes, { identity: 'bob' }, undefined, ANNOTATE_TOPIC)
    expect(received).toHaveLength(1)
    expect(received[0]!.from).toBe('bob')
    expect(received[0]!.payload.id).toBe('remote-rect-1')

    // 非白名单 topic
    latestRoom.emit(RoomEvent.DataReceived, validRectBytes, { identity: 'bob' }, undefined, 'wao.annotate.v99')
    expect(received).toHaveLength(1)

    // 超 2KB 载荷
    const oversized = new TextEncoder().encode(
      JSON.stringify({
        v: 1,
        id: 'oversized-1',
        kind: 'stroke',
        color: 'amber',
        points: Array.from({ length: 180 }, () => [0.1234, 0.5678]),
        senderName: '娃弟',
        ts: 2002,
      }),
    )
    expect(oversized.byteLength).toBeGreaterThanOrEqual(ANNOTATE_MAX_BYTES)
    expect(parseScreenAnnotationPayload(oversized, ANNOTATE_TOPIC)).toBeNull()
    latestRoom.emit(RoomEvent.DataReceived, oversized, { identity: 'bob' }, undefined, ANNOTATE_TOPIC)
    expect(received).toHaveLength(1)

    // 越界坐标（< 0 或 > 1）
    const outOfBounds = new TextEncoder().encode(
      JSON.stringify({
        v: 1,
        id: 'oob-1',
        kind: 'rect',
        color: 'coral',
        points: [[-0.05, 0.2], [0.8, 1.2]],
        senderName: '娃弟',
        ts: 2003,
      }),
    )
    latestRoom.emit(RoomEvent.DataReceived, outOfBounds, { identity: 'bob' }, undefined, ANNOTATE_TOPIC)
    expect(received).toHaveLength(1)

    // 超过 60 点的非法远端 stroke
    const tooManyPoints = new TextEncoder().encode(
      JSON.stringify({
        v: 1,
        id: 'too-many-1',
        kind: 'stroke',
        color: 'amber',
        points: Array.from({ length: 61 }, () => [0.5, 0.5]),
        senderName: '娃弟',
        ts: 2004,
      }),
    )
    latestRoom.emit(RoomEvent.DataReceived, tooManyPoints, { identity: 'bob' }, undefined, ANNOTATE_TOPIC)
    expect(received).toHaveLength(1)

    transport.close()
  })
})
