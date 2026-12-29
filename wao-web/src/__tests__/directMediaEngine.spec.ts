import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applySenderPolicy,
  applyTrackContentHint,
  base64ToBytes,
  candidateTypeOf,
  classifyMediaError,
  classifyNetworkQuality,
  decodeScreenFrame,
  describeIceServers,
  DirectMediaEngine,
  fitWithin,
  FrameCanvasBridge,
  IceRestartPolicy,
  listMediaDevices,
  MAX_BITRATE,
  normalizeTrackKinds,
  resolveTrackKind,
  rmsFromTimeDomain,
  selectedPairFromStats,
  summarizeStats,
  VoiceActivityMonitor,
  type EngineSignalKind,
} from '@/utils/directMediaEngine'
import type { DirectMediaTrackKind } from '@/types/directMedia'
import { FakePeerConnection, FakeSender, FakeStream, FakeTrack, jpegFrame, settle } from './directMediaFakes'

type Sent = { kind: EngineSignalKind; payload: Record<string, unknown> }

function createPair(options: { aId?: string; bId?: string; restartDelays?: number[] } = {}) {
  const sentByA: Sent[] = []
  const sentByB: Sent[] = []
  const errors: unknown[] = []
  const remoteA: Array<Partial<Record<DirectMediaTrackKind, MediaStream>>> = []
  const remoteB: Array<Partial<Record<DirectMediaTrackKind, MediaStream>>> = []
  const reactions: string[] = []
  // eslint-disable-next-line prefer-const
  let a: DirectMediaEngine
  // eslint-disable-next-line prefer-const
  let b: DirectMediaEngine
  const common = {
    createPeerConnection: (config: RTCConfiguration) => new FakePeerConnection(config) as unknown as RTCPeerConnection,
    createStream: (tracks: MediaStreamTrack[]) => new FakeStream(tracks as unknown as FakeTrack[]) as unknown as MediaStream,
    onError: (error: unknown) => errors.push(error),
    restartDelays: options.restartDelays,
  }
  a = new DirectMediaEngine({
    ...common,
    myMemberId: options.aId ?? 'alice',
    peerMemberId: options.bId ?? 'bob',
    sendSignal: async (kind, payload) => {
      sentByA.push({ kind, payload })
      setTimeout(() => void b?.handleSignal(kind, JSON.parse(JSON.stringify(payload))), 0)
    },
    onRemoteStreams: (streams) => remoteA.push(streams),
  })
  b = new DirectMediaEngine({
    ...common,
    myMemberId: options.bId ?? 'bob',
    peerMemberId: options.aId ?? 'alice',
    sendSignal: async (kind, payload) => {
      sentByB.push({ kind, payload })
      setTimeout(() => void a?.handleSignal(kind, JSON.parse(JSON.stringify(payload))), 0)
    },
    onRemoteStreams: (streams) => remoteB.push(streams),
    onReaction: (emoji) => reactions.push(emoji),
  })
  return { a, b, sentByA, sentByB, errors, remoteA, remoteB, reactions }
}

const video = (label = '') => new FakeTrack('video', { label }) as unknown as MediaStreamTrack
const audio = () => new FakeTrack('audio') as unknown as MediaStreamTrack
const remoteTrack = (engine: DirectMediaEngine, kind: DirectMediaTrackKind) => engine.remote(kind)?.getTracks()[0] ?? null
const pcOf = (engine: DirectMediaEngine) => engine.pc as unknown as FakePeerConnection

describe('DirectMediaEngine · Perfect Negotiation 与三轨映射', () => {
  beforeEach(() => {
    FakePeerConnection.instances = []
  })

  it('按 memberId 字典序确定 polite 端', () => {
    const { a, b } = createPair()
    expect(a.polite).toBe(true)
    expect(b.polite).toBe(false)
    a.close()
    b.close()
  })

  it('单向开启摄像头：offer 携带 mid / streamId / trackId 的 trackKinds，对端正确归类为 camera', async () => {
    const { a, b, sentByA } = createPair()
    const camera = video('cam')
    await a.setLocalTrack('camera', camera)
    await settle()
    const offer = sentByA.find((item) => item.kind === 'offer')!
    const kinds = normalizeTrackKinds(offer.payload.trackKinds)
    expect(kinds).toHaveLength(1)
    expect(kinds[0]).toMatchObject({ kind: 'camera', trackId: camera.id })
    expect(kinds[0]!.mid).toBeTruthy()
    expect(kinds[0]!.streamId).toBeTruthy()
    expect(remoteTrack(b, 'camera')).not.toBeNull()
    expect(b.remote('screen')).toBeNull()
    expect(pcOf(a).signalingState).toBe('stable')
    expect(pcOf(b).signalingState).toBe('stable')
    a.close()
    b.close()
  })

  it('双方同时开启（glare）：impolite 忽略冲突 offer，polite 回滚应答，双方各自收到对方轨道且不串轨', async () => {
    const { a, b, sentByA, sentByB, errors } = createPair()
    await Promise.all([a.setLocalTrack('camera', video('alice-cam')), b.setLocalTrack('screen', video('bob-screen'))])
    await settle(60)
    expect(sentByA.some((item) => item.kind === 'offer')).toBe(true)
    expect(sentByB.some((item) => item.kind === 'offer')).toBe(true)
    expect(sentByA.some((item) => item.kind === 'answer')).toBe(true)
    expect(pcOf(a).signalingState).toBe('stable')
    expect(pcOf(b).signalingState).toBe('stable')
    // Alice 看到 Bob 的屏幕、Bob 看到 Alice 的摄像头。
    expect(remoteTrack(a, 'screen')).not.toBeNull()
    expect(a.remote('camera')).toBeNull()
    expect(remoteTrack(b, 'camera')).not.toBeNull()
    expect(b.remote('screen')).toBeNull()
    // 被忽略 offer 的 ICE 候选失败不会冒泡为错误。
    expect(errors.map((e) => String((e as Error)?.message ?? e))).toEqual([])
    a.close()
    b.close()
  })

  it('先开屏再开摄像头：重协商后 camera 与 screen 各自独立，关闭任一轨不影响另一轨', async () => {
    const { a, b } = createPair()
    await a.setLocalTrack('screen', video('screen'))
    await settle()
    const screenTrack = remoteTrack(b, 'screen')
    expect(screenTrack).not.toBeNull()
    await a.setLocalTrack('camera', video('camera'))
    await settle()
    const cameraTrack = remoteTrack(b, 'camera')
    expect(cameraTrack).not.toBeNull()
    expect(cameraTrack).not.toBe(screenTrack)
    expect(remoteTrack(b, 'screen')).toBe(screenTrack)

    await a.setLocalTrack('camera', null)
    await settle()
    expect(b.remote('camera')).toBeNull()
    expect(remoteTrack(b, 'screen')).toBe(screenTrack)

    await a.setLocalTrack('audio', audio())
    await settle()
    expect(remoteTrack(b, 'audio')).not.toBeNull()
    expect(remoteTrack(b, 'screen')).toBe(screenTrack)
    a.close()
    b.close()
  })

  it('双方各开摄像头 + 一方共享屏幕：三条远端流归类正确', async () => {
    const { a, b } = createPair()
    await a.setLocalTrack('camera', video('a-cam'))
    await settle()
    await b.setLocalTrack('camera', video('b-cam'))
    await settle()
    await b.setLocalTrack('screen', video('b-screen'))
    await settle()
    expect(remoteTrack(a, 'camera')).not.toBeNull()
    expect(remoteTrack(a, 'screen')).not.toBeNull()
    expect(remoteTrack(a, 'camera')).not.toBe(remoteTrack(a, 'screen'))
    expect(remoteTrack(b, 'camera')).not.toBeNull()
    expect(b.remote('screen')).toBeNull()
    a.close()
    b.close()
  })

  it('replaceTrack 热切换设备不触发重协商，并保持 contentHint', async () => {
    const { a, b, sentByA } = createPair()
    await a.setLocalTrack('camera', video('front'))
    await settle()
    const offers = sentByA.filter((item) => item.kind === 'offer').length
    const next = video('usb')
    expect(await a.replaceTrack('camera', next)).toBe(true)
    await settle()
    const sender = a.sender('camera') as unknown as FakeSender
    expect(sender.track).toBe(next)
    expect(sender.replaceCount).toBe(1)
    expect(next.contentHint).toBe('motion')
    expect(sentByA.filter((item) => item.kind === 'offer').length).toBe(offers)
    // 静音：替换为空轨，sender 仍在，不重协商。
    await a.setLocalTrack('audio', audio())
    await settle()
    const offersAfterAudio = sentByA.filter((item) => item.kind === 'offer').length
    await a.replaceTrack('audio', null)
    await settle()
    expect((a.sender('audio') as unknown as FakeSender).track).toBeNull()
    expect(sentByA.filter((item) => item.kind === 'offer').length).toBe(offersAfterAudio)
    a.close()
    b.close()
  })

  it('轻表情通过 reaction 信令实时送达，非法表情被忽略', async () => {
    const { a, b, reactions } = createPair()
    await a.sendReaction('👍')
    await b.handleSignal('reaction', { emoji: '💣' })
    await settle()
    expect(reactions).toEqual(['👍'])
    a.close()
    b.close()
  })

  it('bye 清空远端画面', async () => {
    const { a, b } = createPair()
    await a.setLocalTrack('camera', video())
    await settle()
    expect(b.remote('camera')).not.toBeNull()
    await b.handleSignal('bye', {})
    expect(b.remote('camera')).toBeNull()
    a.close()
    b.close()
  })
})

describe('轨道类型解析', () => {
  it('优先 mid，其次 streamId，最后 trackId', () => {
    const entries = normalizeTrackKinds([
      { kind: 'camera', mid: '0', streamId: 's-cam', trackId: 't-cam' },
      { kind: 'screen', mid: '1', streamId: 's-screen', trackId: 't-screen' },
      { kind: 'bogus', mid: '2' },
    ])
    expect(entries).toHaveLength(2)
    expect(resolveTrackKind(entries, { mid: '1', streamIds: ['s-cam'] })).toBe('screen')
    expect(resolveTrackKind(entries, { mid: '9', streamIds: ['s-cam'] })).toBe('camera')
    expect(resolveTrackKind(entries, { trackId: 't-screen' })).toBe('screen')
    expect(resolveTrackKind(entries, { mid: '9' })).toBeNull()
  })
})

describe('弱网差异化策略与网络质量', () => {
  it('contentHint：摄像头 motion、共享屏幕 detail', () => {
    const cam = video()
    const screen = video()
    applyTrackContentHint(cam, 'camera')
    applyTrackContentHint(screen, 'screen')
    expect(cam.contentHint).toBe('motion')
    expect(screen.contentHint).toBe('detail')
  })

  it('sender 码率与降级偏好按轨道与档位区分', async () => {
    const camSender = new FakeSender(null)
    const screenSender = new FakeSender(null)
    await applySenderPolicy(camSender as unknown as RTCRtpSender, 'camera', 'poor')
    await applySenderPolicy(screenSender as unknown as RTCRtpSender, 'screen', 'poor')
    expect(camSender.params.degradationPreference).toBe('maintain-framerate')
    expect(camSender.params.encodings[0]).toMatchObject({ maxBitrate: MAX_BITRATE.camera.poor, maxFramerate: 15 })
    expect(screenSender.params.degradationPreference).toBe('maintain-resolution')
    expect(screenSender.params.encodings[0]).toMatchObject({ maxBitrate: MAX_BITRATE.screen.poor })
    expect(MAX_BITRATE.screen.poor).toBeGreaterThan(MAX_BITRATE.camera.poor)
    const empty = new FakeSender(null)
    empty.params.encodings = []
    expect(await applySenderPolicy(empty as unknown as RTCRtpSender, 'camera', 'good')).toBe(false)
  })

  it('3 格信号分级阈值', () => {
    expect(classifyNetworkQuality({ rttMs: 40, lossPct: 0 })).toBe('good')
    expect(classifyNetworkQuality({ rttMs: 220, lossPct: 0.5 })).toBe('fair')
    expect(classifyNetworkQuality({ rttMs: 60, lossPct: 4 })).toBe('fair')
    expect(classifyNetworkQuality({ rttMs: 520, lossPct: 0 })).toBe('poor')
    expect(classifyNetworkQuality({ rttMs: 80, lossPct: 12 })).toBe('poor')
    expect(classifyNetworkQuality({ rttMs: null, lossPct: null })).toBe('good')
  })

  it('getStats 汇总：选中候选对 RTT + 两次采样增量丢包率 + 帧率', () => {
    const first = summarizeStats(
      new Map<string, Record<string, unknown>>([
        ['p', { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.032, timestamp: 1000 }],
        ['v', { type: 'inbound-rtp', kind: 'video', packetsLost: 0, packetsReceived: 1000, framesDecoded: 0, timestamp: 1000 }],
      ]),
    )
    expect(first.quality).toMatchObject({ level: 'good', rttMs: 32, lossPct: null })
    const second = summarizeStats(
      new Map<string, Record<string, unknown>>([
        ['p', { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.26, timestamp: 3000 }],
        ['v', { type: 'inbound-rtp', kind: 'video', packetsLost: 50, packetsReceived: 1950, framesDecoded: 48, timestamp: 3000 }],
      ]),
      first.counters,
    )
    expect(second.quality.rttMs).toBe(260)
    expect(second.quality.lossPct).toBe(5)
    expect(second.quality.fps).toBe(24)
    expect(second.quality.level).toBe('fair')
  })

  it('引擎定期统计：档位变化时同步调整全部 sender 码率', async () => {
    const { a, b } = createPair()
    await a.setLocalTrack('camera', video())
    await settle()
    const qualities: string[] = []
    const pc = pcOf(a)
    pc.statsEntries = [
      { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.6, timestamp: 1 },
    ]
    ;(a as unknown as { options: { onQuality: (q: { level: string }) => void } }).options.onQuality = (q) =>
      qualities.push(q.level)
    await a.collectStats()
    expect(a.quality.level).toBe('poor')
    expect(qualities).toEqual(['poor'])
    const sender = a.sender('camera') as unknown as FakeSender
    expect(sender.params.encodings[0]).toMatchObject({ maxBitrate: MAX_BITRATE.camera.poor })
    a.close()
    b.close()
  })
})

describe('自动 ICE Restart', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('退避策略有上限，可重置', () => {
    const policy = new IceRestartPolicy([10, 20])
    expect(policy.next()).toBe(10)
    expect(policy.next()).toBe(20)
    expect(policy.next()).toBeNull()
    expect(policy.exhausted).toBe(true)
    policy.reset()
    expect(policy.next()).toBe(10)
  })

  it('disconnected 短窗后发起 iceRestart offer；failed 立即重连；超限后进入 failed 并可手动重试', async () => {
    vi.useFakeTimers()
    const sent: Sent[] = []
    const statuses: string[] = []
    const engine = new DirectMediaEngine({
      myMemberId: 'bob',
      peerMemberId: 'alice',
      createPeerConnection: (config) => new FakePeerConnection(config) as unknown as RTCPeerConnection,
      createStream: (tracks) => new FakeStream(tracks as unknown as FakeTrack[]) as unknown as MediaStream,
      sendSignal: async (kind, payload) => {
        sent.push({ kind, payload })
      },
      onStatus: (status) => statuses.push(status),
      disconnectGraceMs: 2000,
      restartDelays: [100, 200],
      restartVerifyMs: 500,
    })
    const pc = pcOf(engine)
    pc.setConnection('connected')
    expect(engine.status).toBe('connected')

    pc.setConnection('disconnected')
    expect(engine.status).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(1999)
    expect(sent.filter((item) => item.payload.iceRestart === true)).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(10)
    await vi.advanceTimersByTimeAsync(10)
    expect(sent.filter((item) => item.kind === 'offer' && item.payload.iceRestart === true)).toHaveLength(1)
    expect(pc.iceRestarts).toBe(1)
    // 重协商后仍未恢复：按下一档退避继续。
    pc.signalingState = 'stable'
    await vi.advanceTimersByTimeAsync(500 + 200 + 20)
    expect(sent.filter((item) => item.payload.iceRestart === true)).toHaveLength(2)
    pc.signalingState = 'stable'
    await vi.advanceTimersByTimeAsync(600)
    expect(engine.status).toBe('failed')
    expect(statuses).toContain('failed')

    pc.signalingState = 'stable'
    expect(engine.retry()).toBe(true)
    await vi.advanceTimersByTimeAsync(5)
    expect(sent.filter((item) => item.payload.iceRestart === true)).toHaveLength(3)
    pc.setConnection('connected')
    expect(engine.status).toBe('connected')
    expect(engine.restartAttempts).toBe(0)

    pc.signalingState = 'stable'
    pc.setConnection('failed')
    await vi.advanceTimersByTimeAsync(5)
    expect(sent.filter((item) => item.payload.iceRestart === true)).toHaveLength(4)
    engine.close()
  })
})

describe('Mac 原生帧画布桥接背压', () => {
  it('解码期间只保留最新一帧，旧帧计入丢弃；输出 detail 轨且分辨率封顶 1080p', async () => {
    const resolvers: Array<() => void> = []
    const drawn: number[] = []
    const track = new FakeTrack('video')
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage: () => drawn.push(Date.now()) }),
      captureStream: (fps: number) => {
        expect(fps).toBe(12)
        return new FakeStream([track])
      },
    }
    const bridge = new FrameCanvasBridge({
      createCanvas: () => canvas as unknown as HTMLCanvasElement,
      decode: () =>
        new Promise((resolve) => {
          resolvers.push(() => resolve({} as CanvasImageSource))
        }),
    })
    const out = bridge.start(2880, 1800)
    expect(out.contentHint).toBe('detail')
    expect(canvas.width).toBe(1728)
    expect(canvas.height).toBe(1080)
    for (let i = 0; i < 5; i += 1) bridge.push(jpegFrame('cap-1', i))
    expect(resolvers).toHaveLength(1)
    resolvers.shift()!()
    await settle(3)
    expect(resolvers).toHaveLength(1)
    resolvers.shift()!()
    await bridge.idle()
    expect(bridge.stats).toEqual({ received: 5, drawn: 2, dropped: 3 })
    bridge.stop()
    expect(track.readyState).toBe('ended')
    bridge.push(jpegFrame('cap-1', 9))
    expect(bridge.stats.received).toBe(5)
  })

  it('fitWithin 保持比例并限制在 1080p 内', () => {
    expect(fitWithin(1280, 720, 1920, 1080)).toEqual({ width: 1280, height: 720 })
    expect(fitWithin(3840, 2160, 1920, 1080)).toEqual({ width: 1920, height: 1080 })
    expect(fitWithin(1000, 3000, 1920, 1080)).toEqual({ width: 360, height: 1080 })
  })
})

describe('说话声波检测', () => {
  function fakeContext(levels: number[][]) {
    const closed = { value: false }
    const context = {
      state: 'running',
      createMediaStreamSource: () => ({ connect: () => undefined, disconnect: () => undefined }),
      createAnalyser: () => ({
        fftSize: 512,
        getByteTimeDomainData: (buffer: Uint8Array) => {
          const next = levels.shift() ?? [128]
          buffer.fill(next[0] ?? 128)
        },
      }),
      close: async () => {
        closed.value = true
        context.state = 'closed'
      },
    }
    return { context, closed }
  }

  it('RMS 计算：静音为 0，满幅接近 1', () => {
    expect(rmsFromTimeDomain(new Uint8Array([128, 128, 128]))).toBe(0)
    expect(rmsFromTimeDomain(new Uint8Array([255, 1, 255, 1]))).toBeGreaterThan(0.9)
  })

  it('连续两次超过阈值点亮声波环，安静后熄灭；全部解绑立即关闭 AudioContext', async () => {
    const loud = [200]
    const quiet = [128]
    const { context, closed } = fakeContext([loud, loud, quiet, quiet, quiet, quiet, quiet, quiet])
    const changes: Array<[string, boolean]> = []
    const monitor = new VoiceActivityMonitor({
      createContext: () => context as unknown as AudioContext,
      onSpeakingChange: (source, speaking) => changes.push([source, speaking]),
      intervalMs: 60_000,
    })
    monitor.attach('local', new FakeStream([new FakeTrack('audio')]) as unknown as MediaStream)
    expect(monitor.active).toBe(true)
    monitor.sample()
    expect(changes).toEqual([])
    monitor.sample()
    expect(changes).toEqual([['local', true]])
    for (let i = 0; i < 6; i += 1) monitor.sample()
    expect(changes).toEqual([
      ['local', true],
      ['local', false],
    ])
    monitor.detach('local')
    await settle(1)
    expect(monitor.active).toBe(false)
    expect(closed.value).toBe(true)
  })

  it('没有音轨时不创建 AudioContext', () => {
    const create = vi.fn()
    const monitor = new VoiceActivityMonitor({ createContext: create, onSpeakingChange: () => undefined })
    monitor.attach('remote', new FakeStream([new FakeTrack('video')]) as unknown as MediaStream)
    monitor.attach('remote', null)
    expect(create).not.toHaveBeenCalled()
    monitor.dispose()
  })
})

describe('Mac 原生帧黑屏防护（WKWebView）', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    delete (HTMLCanvasElement.prototype as { captureStream?: unknown }).captureStream
    document.body.innerHTML = ''
  })

  it('解码不依赖 fetch(data:)：CSP connect-src 不含 data: 也能解出帧；容忍 data: 前缀', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new TypeError('Refused to connect: CSP connect-src')))
    vi.stubGlobal('fetch', fetchSpy)
    const blobs: Blob[] = []
    vi.stubGlobal('createImageBitmap', vi.fn(async (blob: Blob) => {
      blobs.push(blob)
      return { width: 2, height: 2, close: vi.fn() }
    }))
    const image = await decodeScreenFrame(jpegFrame('cap-1', 1))
    expect(image).toBeTruthy()
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(blobs[0]!.type).toBe('image/jpeg')
    expect(Array.from(base64ToBytes('data:image/jpeg;base64,QUJD'))).toEqual([65, 66, 67])
    expect(Array.from(base64ToBytes('QU\nJD'))).toEqual([65, 66, 67])
  })

  it('采集 canvas 挂在可见渲染树（非 display:none / visibility:hidden），停止后移除', () => {
    const track = new FakeTrack('video')
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never)
    Object.defineProperty(HTMLCanvasElement.prototype, 'captureStream', {
      configurable: true,
      value: () => new FakeStream([track]),
    })
    const bridge = new FrameCanvasBridge({ keepAliveMs: 0 })
    bridge.start(1920, 1080)
    const canvas = document.querySelector('canvas[data-wao-direct-media-capture]') as HTMLCanvasElement
    expect(canvas).not.toBeNull()
    expect(canvas.isConnected).toBe(true)
    expect(canvas.style.display).not.toBe('none')
    expect(canvas.style.visibility).not.toBe('hidden')
    expect(canvas.style.position).toBe('fixed')
    expect(Number(canvas.style.opacity)).toBeGreaterThan(0)
    bridge.stop()
    expect(canvas.isConnected).toBe(false)
  })

  it('同尺寸帧不重写 width/height；首帧立即 requestFrame 并回调就绪；乱序旧帧丢弃；静止屏幕保活重绘', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    let widthWrites = 0
    let width = 0
    const drawImage = vi.fn()
    const track = Object.assign(new FakeTrack('video'), { requestFrame: vi.fn() })
    const canvas = {
      get width() {
        return width
      },
      set width(value: number) {
        widthWrites += 1
        width = value
      },
      height: 0,
      getContext: () => ({ drawImage }),
      captureStream: () => new FakeStream([track]),
    }
    const onFirstFrame = vi.fn()
    const bridge = new FrameCanvasBridge({
      createCanvas: () => canvas as unknown as HTMLCanvasElement,
      decode: async () => ({}) as CanvasImageSource,
      keepAliveMs: 1000,
      onFirstFrame,
    })
    bridge.start(1280, 720)
    expect(widthWrites).toBe(1)
    bridge.push(jpegFrame('cap-1', 10, 1280, 720))
    await bridge.idle()
    expect(bridge.hasFrame).toBe(true)
    expect(onFirstFrame).toHaveBeenCalledTimes(1)
    expect(track.requestFrame).toHaveBeenCalledTimes(1)
    for (let i = 11; i < 15; i += 1) {
      bridge.push(jpegFrame('cap-1', i, 1280, 720))
      await bridge.idle()
    }
    expect(widthWrites).toBe(1)
    bridge.push(jpegFrame('cap-1', 5, 1280, 720))
    await bridge.idle()
    expect(bridge.stats.dropped).toBe(1)
    const draws = drawImage.mock.calls.length
    await vi.advanceTimersByTimeAsync(2100)
    expect(drawImage.mock.calls.length).toBeGreaterThan(draws)
    expect(track.requestFrame.mock.calls.length).toBeGreaterThan(1)
    bridge.stop()
  })

  it('识别 Mac PR #359 的结构化错误前缀', () => {
    expect(classifyMediaError(new Error('SCREEN_PERMISSION_REQUIRED:请先允许录屏'))).toBe('denied')
    expect(classifyMediaError(new Error('SCREEN_CAPTURE_NO_FRAME:3 秒内未收到画面'))).toBe('no-frame')
    expect(classifyMediaError(Object.assign(new Error('x'), { name: 'NotAllowedError' }))).toBe('denied')
  })
})

describe('设备枚举：WebKit 授权前不误判没有麦克风', () => {
  it('空 deviceId 占位项只计数为未授权，带 label 的设备标记为已暴露', async () => {
    const before = await listMediaDevices({
      enumerateDevices: async () => [
        { kind: 'videoinput', deviceId: 'cam-1', label: 'MacBook Pro的相机' },
        { kind: 'audioinput', deviceId: '', label: '' },
      ],
    } as unknown as MediaDevices)
    expect(before.microphones).toEqual([])
    expect(before.hidden?.microphone).toBe(1)
    expect(before.revealed).toEqual({ camera: true, microphone: false })
    const after = await listMediaDevices({
      enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'mic-1', label: 'MacBook Pro麦克风' }],
    } as unknown as MediaDevices)
    expect(after.microphones).toEqual([{ deviceId: 'mic-1', label: 'MacBook Pro麦克风' }])
    expect(after.revealed?.microphone).toBe(true)
  })
})

describe('连接诊断：信令协商 / ICE 穿透 / 已连接 / NAT 穿透失败', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('候选类型解析、STUN/TURN 配置识别与选中候选对', () => {
    expect(candidateTypeOf({ candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ srflx raddr 0.0.0.0 rport 0' })).toBe('srflx')
    expect(candidateTypeOf({ type: 'relay' })).toBe('relay')
    expect(candidateTypeOf({ candidate: 'garbage' })).toBeNull()
    expect(describeIceServers([{ urls: 'stun:stun.qq.com:3478' }])).toEqual({ stunConfigured: true, turnConfigured: false })
    expect(describeIceServers([{ urls: ['turns:t.example:5349'], username: 'u', credential: 'c' }]).turnConfigured).toBe(true)
    const report = new Map<string, Record<string, unknown>>([
      ['t', { id: 't', type: 'transport', selectedCandidatePairId: 'p' }],
      ['p', { id: 'p', type: 'candidate-pair', localCandidateId: 'l', remoteCandidateId: 'r', state: 'succeeded' }],
      ['l', { id: 'l', type: 'local-candidate', candidateType: 'srflx' }],
      ['r', { id: 'r', type: 'remote-candidate', candidateType: 'relay' }],
    ])
    expect(selectedPairFromStats(report)).toBe('srflx ↔ relay')
  })

  it('统计双方候选并在远端描述就绪后进入 ICE 穿透，连通后为已连接', async () => {
    const { a, b } = createPair()
    const diagsB: string[] = []
    await a.setLocalTrack('camera', video('cam'))
    await settle(40)
    expect(a.diagnostics.localCandidates.host).toBeGreaterThan(0)
    expect(b.diagnostics.remoteCandidates.host).toBeGreaterThan(0)
    expect(b.diagnostics.phase).toBe('ice')
    diagsB.push(b.diagnostics.phase)
    pcOf(b).setConnection('connected')
    expect(b.diagnostics.phase).toBe('connected')
    expect(b.diagnostics.iceFailed).toBe(false)
    a.close()
    b.close()
  })

  it('ICE 超时未连通判定 NAT 穿透失败并自动重连；ICE failed 同样标记；连通后清除', async () => {
    vi.useFakeTimers()
    const diags: boolean[] = []
    const engine = new DirectMediaEngine({
      myMemberId: 'bob',
      peerMemberId: 'alice',
      iceServers: [{ urls: 'stun:stun.qq.com:3478' }],
      createPeerConnection: (config) => new FakePeerConnection(config) as unknown as RTCPeerConnection,
      createStream: (tracks) => new FakeStream(tracks as unknown as FakeTrack[]) as unknown as MediaStream,
      sendSignal: async () => undefined,
      onDiagnostics: (value) => diags.push(value.iceFailed),
      iceTimeoutMs: 5000,
      restartDelays: [100],
      restartVerifyMs: 500,
    })
    expect(engine.diagnostics.stunConfigured).toBe(true)
    expect(engine.diagnostics.turnConfigured).toBe(false)
    await engine.handleSignal('offer', { description: { type: 'offer', sdp: JSON.stringify({ sections: [] }) } })
    await vi.advanceTimersByTimeAsync(10)
    expect(engine.diagnostics.phase).toBe('ice')
    await vi.advanceTimersByTimeAsync(5000)
    expect(engine.diagnostics.iceFailed).toBe(true)
    expect(engine.diagnostics.phase).toBe('failed')
    expect(engine.status).toBe('reconnecting')
    pcOf(engine).setConnection('connected')
    expect(engine.diagnostics.iceFailed).toBe(false)
    pcOf(engine).signalingState = 'stable'
    pcOf(engine).setConnection('failed')
    expect(engine.diagnostics.iceFailed).toBe(true)
    expect(diags).toContain(true)
    engine.close()
  })
})
