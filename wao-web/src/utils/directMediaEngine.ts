/**
 * 双人私聊伴随媒体引擎（纯逻辑，可在 jsdom 中以假 RTCPeerConnection 单测）。
 *
 * - Perfect Negotiation：polite/impolite 角色、makingOffer / ignoreOffer / isSettingRemoteAnswerPending 消除 glare；
 * - 同一 RTCPeerConnection 动态 addTrack/removeTrack 承载 camera + screen + audio 三轨，
 *   offer/answer 显式携带 trackKinds（mid / streamId / trackId → 轨道类型）防止串轨；
 * - replaceTrack 热切换设备与静音，不触发重协商；
 * - getStats 三档网络质量、contentHint 与 sender 码率 / 降级策略差异化；
 * - disconnected 短窗 / failed / 网络恢复后的有限退避 ICE Restart；
 * - AudioContext 声波检测、Mac 原生 JPEG 帧 → canvas.captureStream 背压桥接。
 */
import type {
  DirectMediaConnectionStatus,
  DirectMediaQuality,
  DirectMediaQualityLevel,
  DirectMediaReaction,
  DirectMediaScreenFrame,
  DirectMediaTrackKind,
} from '@/types/directMedia'
import { DIRECT_MEDIA_REACTIONS, DIRECT_MEDIA_TRACK_KINDS } from '@/types/directMedia'

/* ------------------------------------------------------------------ */
/* 轨道提示与发送策略                                                     */
/* ------------------------------------------------------------------ */

export const TRACK_CONTENT_HINT: Record<DirectMediaTrackKind, string> = {
  camera: 'motion',
  screen: 'detail',
  audio: 'speech',
}

type VideoDegradation = 'maintain-framerate' | 'maintain-resolution' | 'balanced'

export const DEGRADATION_PREFERENCE: Record<Exclude<DirectMediaTrackKind, 'audio'>, VideoDegradation> = {
  camera: 'maintain-framerate',
  screen: 'maintain-resolution',
}

/** 弱网差异化码率：摄像头优先保流畅（大幅降码率），屏幕优先保文字锐利（保留更高码率）。 */
export const MAX_BITRATE: Record<DirectMediaTrackKind, Record<DirectMediaQualityLevel, number>> = {
  camera: { good: 1_200_000, fair: 650_000, poor: 280_000 },
  screen: { good: 2_500_000, fair: 1_600_000, poor: 900_000 },
  audio: { good: 48_000, fair: 40_000, poor: 32_000 },
}

export function applyTrackContentHint(track: MediaStreamTrack | null | undefined, kind: DirectMediaTrackKind) {
  if (!track) return
  try {
    track.contentHint = TRACK_CONTENT_HINT[kind]
  } catch {
    /* 个别内核不支持 contentHint，忽略即可。 */
  }
}

interface SendParametersLike {
  encodings?: Array<{ maxBitrate?: number; maxFramerate?: number }>
  degradationPreference?: VideoDegradation
  [key: string]: unknown
}

/** 按当前网络档位调整 sender 码率与降级偏好；能力不足时静默返回 false。 */
export async function applySenderPolicy(
  sender: RTCRtpSender | null | undefined,
  kind: DirectMediaTrackKind,
  level: DirectMediaQualityLevel,
): Promise<boolean> {
  if (!sender || typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') {
    return false
  }
  try {
    const params = sender.getParameters() as unknown as SendParametersLike
    if (!params.encodings || !params.encodings.length) return false
    params.encodings[0] = { ...params.encodings[0], maxBitrate: MAX_BITRATE[kind][level] }
    if (kind === 'camera' && level === 'poor') params.encodings[0].maxFramerate = 15
    if (kind !== 'audio') params.degradationPreference = DEGRADATION_PREFERENCE[kind]
    await sender.setParameters(params as unknown as RTCRtpSendParameters)
    return true
  } catch {
    return false
  }
}

/* ------------------------------------------------------------------ */
/* 网络质量                                                              */
/* ------------------------------------------------------------------ */

export interface StatsCounters {
  packetsLost: number
  packetsReceived: number
  framesDecoded: number
  timestamp: number
}

export function classifyNetworkQuality(sample: { rttMs: number | null; lossPct: number | null }): DirectMediaQualityLevel {
  const rtt = sample.rttMs ?? 0
  const loss = sample.lossPct ?? 0
  if (rtt > 400 || loss > 8) return 'poor'
  if (rtt > 150 || loss > 2) return 'fair'
  return 'good'
}

export const QUALITY_BARS: Record<DirectMediaQualityLevel, number> = { good: 3, fair: 2, poor: 1 }

export const QUALITY_LABEL: Record<DirectMediaQualityLevel, string> = {
  good: '网络流畅',
  fair: '网络一般',
  poor: '网络较弱',
}

type StatEntry = Record<string, unknown> & { type?: string }

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** 汇总一次 getStats：RTT 取选中候选对，丢包率按两次采样的增量计算。 */
export function summarizeStats(
  report: { forEach(cb: (value: StatEntry) => void): void },
  previous?: StatsCounters | null,
): { quality: DirectMediaQuality; counters: StatsCounters } {
  let rttSeconds: number | null = null
  let remoteRttSeconds: number | null = null
  let remoteFractionLost: number | null = null
  let packetsLost = 0
  let packetsReceived = 0
  let framesDecoded = 0
  let fps: number | null = null
  let timestamp = 0
  report.forEach((entry) => {
    const ts = num(entry.timestamp)
    if (ts && ts > timestamp) timestamp = ts
    if (entry.type === 'candidate-pair') {
      const selected = entry.selected === true || entry.nominated === true
      if (selected && entry.state === 'succeeded') {
        const rtt = num(entry.currentRoundTripTime)
        if (rtt !== null) rttSeconds = rtt
      }
    } else if (entry.type === 'inbound-rtp') {
      packetsLost += Math.max(0, num(entry.packetsLost) ?? 0)
      packetsReceived += Math.max(0, num(entry.packetsReceived) ?? 0)
      if (entry.kind === 'video') {
        framesDecoded += Math.max(0, num(entry.framesDecoded) ?? 0)
        const entryFps = num(entry.framesPerSecond)
        if (entryFps !== null) fps = Math.max(fps ?? 0, entryFps)
      }
    } else if (entry.type === 'remote-inbound-rtp') {
      const rtt = num(entry.roundTripTime)
      if (rtt !== null) remoteRttSeconds = rtt
      const fraction = num(entry.fractionLost)
      if (fraction !== null) remoteFractionLost = Math.max(remoteFractionLost ?? 0, fraction)
    }
  })
  const rttSource = rttSeconds ?? remoteRttSeconds
  const rttMs = rttSource === null ? null : Math.round(rttSource * 1000)
  let lossPct: number | null = null
  if (previous) {
    const lost = Math.max(0, packetsLost - previous.packetsLost)
    const received = Math.max(0, packetsReceived - previous.packetsReceived)
    if (lost + received > 0) lossPct = Math.round((lost / (lost + received)) * 1000) / 10
    if (fps === null && timestamp > previous.timestamp) {
      const frames = Math.max(0, framesDecoded - previous.framesDecoded)
      fps = Math.round((frames / ((timestamp - previous.timestamp) / 1000)) * 10) / 10
    }
  }
  if (lossPct === null && remoteFractionLost !== null) lossPct = Math.round(remoteFractionLost * 1000) / 10
  const level = classifyNetworkQuality({ rttMs, lossPct })
  return {
    quality: { level, rttMs, lossPct, fps: fps === null ? null : Math.round(fps) },
    counters: { packetsLost, packetsReceived, framesDecoded, timestamp },
  }
}

/* ------------------------------------------------------------------ */
/* ICE Restart 有限退避                                                   */
/* ------------------------------------------------------------------ */

export const ICE_RESTART_DELAYS_MS: readonly number[] = [800, 2_000, 4_000, 8_000]

export class IceRestartPolicy {
  private attempts = 0
  constructor(private readonly delays: readonly number[] = ICE_RESTART_DELAYS_MS) {}
  /** 下一次重连的等待时长；超出上限返回 null。 */
  next(): number | null {
    if (this.attempts >= this.delays.length) return null
    const delay = this.delays[this.attempts] ?? null
    this.attempts += 1
    return delay
  }
  reset() {
    this.attempts = 0
  }
  get count() {
    return this.attempts
  }
  get exhausted() {
    return this.attempts >= this.delays.length
  }
}

/* ------------------------------------------------------------------ */
/* 声波检测（AudioContext + AnalyserNode）                                */
/* ------------------------------------------------------------------ */

export const SPEAKING_RMS_THRESHOLD = 0.045

export function rmsFromTimeDomain(data: ArrayLike<number>): number {
  if (!data.length) return 0
  let sum = 0
  for (let i = 0; i < data.length; i += 1) {
    const centered = ((data[i] ?? 128) - 128) / 128
    sum += centered * centered
  }
  return Math.sqrt(sum / data.length)
}

export type VoiceSource = 'local' | 'remote'

interface VoiceEntry {
  stream: MediaStream
  source: MediaStreamAudioSourceNode
  analyser: AnalyserNode
  buffer: Uint8Array<ArrayBuffer>
  above: number
  below: number
  speaking: boolean
}

export interface VoiceActivityOptions {
  onSpeakingChange: (source: VoiceSource, speaking: boolean) => void
  createContext?: () => AudioContext | null
  intervalMs?: number
  threshold?: number
}

/** 仅在存在活跃音轨时持有 AudioContext；全部解绑后立即 close，避免系统音频句柄泄漏。 */
export class VoiceActivityMonitor {
  private context: AudioContext | null = null
  private timer: ReturnType<typeof setInterval> | undefined
  private readonly entries = new Map<VoiceSource, VoiceEntry>()
  private readonly intervalMs: number
  private readonly threshold: number

  constructor(private readonly options: VoiceActivityOptions) {
    this.intervalMs = options.intervalMs ?? 120
    this.threshold = options.threshold ?? SPEAKING_RMS_THRESHOLD
  }

  get active() {
    return this.context !== null
  }

  attach(source: VoiceSource, stream: MediaStream | null) {
    const current = this.entries.get(source)
    if (current && current.stream === stream) return
    this.detach(source)
    if (!stream || !stream.getAudioTracks().length) return
    const context = this.ensureContext()
    if (!context) return
    try {
      const node = context.createMediaStreamSource(stream)
      const analyser = context.createAnalyser()
      analyser.fftSize = 512
      node.connect(analyser)
      this.entries.set(source, {
        stream,
        source: node,
        analyser,
        buffer: new Uint8Array(new ArrayBuffer(analyser.fftSize)),
        above: 0,
        below: 0,
        speaking: false,
      })
      this.ensureTimer()
    } catch {
      this.releaseIfIdle()
    }
  }

  detach(source: VoiceSource) {
    const entry = this.entries.get(source)
    if (!entry) return
    this.entries.delete(source)
    try {
      entry.source.disconnect()
    } catch {
      /* 已断开 */
    }
    if (entry.speaking) this.options.onSpeakingChange(source, false)
    this.releaseIfIdle()
  }

  dispose() {
    for (const source of [...this.entries.keys()]) this.detach(source)
    this.releaseIfIdle()
  }

  /** 供定时器与单测调用：采样一次全部音轨。 */
  sample() {
    for (const [source, entry] of this.entries) {
      entry.analyser.getByteTimeDomainData(entry.buffer)
      const loud = rmsFromTimeDomain(entry.buffer) >= this.threshold
      if (loud) {
        entry.above += 1
        entry.below = 0
      } else {
        entry.below += 1
        entry.above = 0
      }
      if (!entry.speaking && entry.above >= 2) {
        entry.speaking = true
        this.options.onSpeakingChange(source, true)
      } else if (entry.speaking && entry.below >= 6) {
        entry.speaking = false
        this.options.onSpeakingChange(source, false)
      }
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.context) return this.context
    try {
      const create =
        this.options.createContext ??
        (() => {
          const Ctor =
            typeof window === 'undefined'
              ? undefined
              : window.AudioContext ??
                (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
          return Ctor ? new Ctor() : null
        })
      this.context = create()
    } catch {
      this.context = null
    }
    return this.context
  }

  private ensureTimer() {
    if (this.timer !== undefined) return
    this.timer = setInterval(() => this.sample(), this.intervalMs)
  }

  private releaseIfIdle() {
    if (this.entries.size) return
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    const context = this.context
    this.context = null
    if (context && context.state !== 'closed') void context.close().catch(() => undefined)
  }
}

/* ------------------------------------------------------------------ */
/* Mac 原生 JPEG 帧 → canvas.captureStream 背压桥接                        */
/* ------------------------------------------------------------------ */

export const NATIVE_SCREEN_FPS = 12
export const NATIVE_SCREEN_MAX = { width: 1920, height: 1080 }

type Drawable = CanvasImageSource & { close?: () => void }

export interface FrameCanvasBridgeOptions {
  fps?: number
  maxWidth?: number
  maxHeight?: number
  createCanvas?: () => HTMLCanvasElement
  decode?: (frame: DirectMediaScreenFrame) => Promise<Drawable>
}

export function fitWithin(width: number, height: number, maxWidth: number, maxHeight: number) {
  const w = Math.max(1, Math.round(width || maxWidth))
  const h = Math.max(1, Math.round(height || maxHeight))
  const scale = Math.min(1, maxWidth / w, maxHeight / h)
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) }
}

async function defaultDecode(frame: DirectMediaScreenFrame): Promise<Drawable> {
  const src = `data:${frame.mime};base64,${frame.dataBase64}`
  if (typeof createImageBitmap === 'function' && typeof fetch === 'function') {
    const blob = await (await fetch(src)).blob()
    return createImageBitmap(blob)
  }
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('frame decode failed'))
    image.src = src
  })
}

/**
 * 只保留「正在解码的一帧 + 最新待画的一帧」，更旧的帧直接丢弃，
 * 避免主线程被高频 base64 帧堆积拖慢聊天输入。
 */
export class FrameCanvasBridge {
  readonly fps: number
  private readonly maxWidth: number
  private readonly maxHeight: number
  private readonly decode: (frame: DirectMediaScreenFrame) => Promise<Drawable>
  private canvas: HTMLCanvasElement | null = null
  private context: CanvasRenderingContext2D | null = null
  private stream: MediaStream | null = null
  private busy = false
  private pending: DirectMediaScreenFrame | null = null
  private stopped = false
  readonly stats = { received: 0, drawn: 0, dropped: 0 }

  constructor(private readonly options: FrameCanvasBridgeOptions = {}) {
    this.fps = Math.min(30, Math.max(1, options.fps ?? NATIVE_SCREEN_FPS))
    this.maxWidth = options.maxWidth ?? NATIVE_SCREEN_MAX.width
    this.maxHeight = options.maxHeight ?? NATIVE_SCREEN_MAX.height
    this.decode = options.decode ?? defaultDecode
  }

  start(width: number, height: number): MediaStreamTrack {
    const canvas = this.options.createCanvas?.() ?? document.createElement('canvas')
    const size = fitWithin(width, height, this.maxWidth, this.maxHeight)
    canvas.width = size.width
    canvas.height = size.height
    this.canvas = canvas
    this.context = canvas.getContext('2d')
    if (typeof canvas.captureStream !== 'function') throw new Error('canvas capture unsupported')
    this.stream = canvas.captureStream(this.fps)
    const track = this.stream.getVideoTracks()[0]
    if (!track) throw new Error('canvas capture unavailable')
    applyTrackContentHint(track, 'screen')
    return track
  }

  get track(): MediaStreamTrack | null {
    return this.stream?.getVideoTracks()[0] ?? null
  }

  push(frame: DirectMediaScreenFrame) {
    if (this.stopped) return
    this.stats.received += 1
    if (this.busy) {
      if (this.pending) this.stats.dropped += 1
      this.pending = frame
      return
    }
    void this.drawLoop(frame)
  }

  /** 等待当前解码链结束（单测用）。 */
  async idle() {
    while (this.busy) await new Promise((resolve) => setTimeout(resolve, 0))
  }

  stop() {
    this.stopped = true
    this.pending = null
    for (const track of this.stream?.getTracks() ?? []) track.stop()
    this.stream = null
    this.context = null
    this.canvas = null
  }

  private async drawLoop(first: DirectMediaScreenFrame) {
    this.busy = true
    let frame: DirectMediaScreenFrame | null = first
    try {
      while (frame && !this.stopped) {
        try {
          const image = await this.decode(frame)
          if (!this.stopped) this.draw(image, frame)
          image.close?.()
        } catch {
          this.stats.dropped += 1
        }
        frame = this.pending
        this.pending = null
      }
    } finally {
      this.busy = false
    }
  }

  private draw(image: Drawable, frame: DirectMediaScreenFrame) {
    const canvas = this.canvas
    if (!canvas) return
    const size = fitWithin(frame.width, frame.height, this.maxWidth, this.maxHeight)
    if (canvas.width !== size.width || canvas.height !== size.height) {
      canvas.width = size.width
      canvas.height = size.height
    }
    this.context?.drawImage(image, 0, 0, size.width, size.height)
    this.stats.drawn += 1
  }
}

/* ------------------------------------------------------------------ */
/* 设备采集                                                              */
/* ------------------------------------------------------------------ */

export const MICROPHONE_PROCESSING = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
} as const

export async function acquireCameraTrack(media: MediaDevices, deviceId?: string): Promise<MediaStreamTrack> {
  const stream = await media.getUserMedia({
    audio: false,
    video: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 24, max: 30 },
    },
  })
  const track = stream.getVideoTracks()[0]
  if (!track) throw Object.assign(new Error('no camera'), { name: 'NotFoundError' })
  applyTrackContentHint(track, 'camera')
  return track
}

export async function acquireMicrophoneTrack(media: MediaDevices, deviceId?: string): Promise<MediaStreamTrack> {
  const stream = await media.getUserMedia({
    video: false,
    audio: { ...MICROPHONE_PROCESSING, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) },
  })
  const track = stream.getAudioTracks()[0]
  if (!track) throw Object.assign(new Error('no microphone'), { name: 'NotFoundError' })
  applyTrackContentHint(track, 'audio')
  return track
}

export async function acquireDisplayTrack(media: MediaDevices): Promise<MediaStreamTrack> {
  const stream = await media.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false })
  for (const extra of stream.getAudioTracks()) extra.stop()
  const track = stream.getVideoTracks()[0]
  if (!track) throw Object.assign(new Error('no display'), { name: 'NotFoundError' })
  applyTrackContentHint(track, 'screen')
  return track
}

export type MediaFailureKind = 'denied' | 'missing' | 'busy' | 'cancelled' | 'unsupported' | 'unknown'

export function classifyMediaError(error: unknown): MediaFailureKind {
  const name = (error as { name?: string })?.name ?? ''
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'denied'
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') return 'missing'
  if (name === 'NotReadableError' || name === 'TrackStartError') return 'busy'
  if (name === 'AbortError') return 'cancelled'
  if (name === 'TypeError' || name === 'NotSupportedError') return 'unsupported'
  return 'unknown'
}

export interface MediaDeviceOption {
  deviceId: string
  label: string
}

export interface MediaDeviceInventory {
  cameras: MediaDeviceOption[]
  microphones: MediaDeviceOption[]
  speakers: MediaDeviceOption[]
}

export async function listMediaDevices(media: MediaDevices | undefined): Promise<MediaDeviceInventory> {
  const inventory: MediaDeviceInventory = { cameras: [], microphones: [], speakers: [] }
  if (!media || typeof media.enumerateDevices !== 'function') return inventory
  const devices = await media.enumerateDevices()
  for (const device of devices) {
    if (!device.deviceId) continue
    const bucket =
      device.kind === 'videoinput'
        ? inventory.cameras
        : device.kind === 'audioinput'
          ? inventory.microphones
          : device.kind === 'audiooutput'
            ? inventory.speakers
            : null
    if (!bucket || bucket.some((item) => item.deviceId === device.deviceId)) continue
    const fallback =
      device.kind === 'videoinput' ? '摄像头' : device.kind === 'audioinput' ? '麦克风' : '扬声器'
    bucket.push({ deviceId: device.deviceId, label: device.label || `${fallback} ${bucket.length + 1}` })
  }
  return inventory
}

export function supportsSpeakerSelection(): boolean {
  return typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype
}

export function isReaction(value: unknown): value is DirectMediaReaction {
  return typeof value === 'string' && (DIRECT_MEDIA_REACTIONS as readonly string[]).includes(value)
}

/* ------------------------------------------------------------------ */
/* Perfect Negotiation 引擎                                              */
/* ------------------------------------------------------------------ */

export interface TrackKindEntry {
  kind: DirectMediaTrackKind
  mid: string | null
  streamId: string
  trackId: string
}

export type EngineSignalKind = 'offer' | 'answer' | 'ice' | 'reaction' | 'bye'

export interface DirectMediaEngineOptions {
  myMemberId: string
  peerMemberId: string
  iceServers?: RTCIceServer[]
  sendSignal: (kind: EngineSignalKind, payload: Record<string, unknown>) => Promise<void>
  createPeerConnection?: (config: RTCConfiguration) => RTCPeerConnection
  createStream?: (tracks: MediaStreamTrack[]) => MediaStream
  onRemoteStreams?: (streams: Partial<Record<DirectMediaTrackKind, MediaStream>>) => void
  onStatus?: (status: DirectMediaConnectionStatus) => void
  onQuality?: (quality: DirectMediaQuality) => void
  onReaction?: (emoji: DirectMediaReaction) => void
  onError?: (error: unknown) => void
  statsIntervalMs?: number
  disconnectGraceMs?: number
  restartDelays?: readonly number[]
  restartVerifyMs?: number
}

export function normalizeTrackKinds(value: unknown): TrackKindEntry[] {
  if (!Array.isArray(value)) return []
  const entries: TrackKindEntry[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const raw = item as Record<string, unknown>
    const kind = raw.kind as DirectMediaTrackKind
    if (!DIRECT_MEDIA_TRACK_KINDS.includes(kind)) continue
    if (entries.some((entry) => entry.kind === kind)) continue
    entries.push({
      kind,
      mid: typeof raw.mid === 'string' && raw.mid ? raw.mid : null,
      streamId: typeof raw.streamId === 'string' ? raw.streamId : '',
      trackId: typeof raw.trackId === 'string' ? raw.trackId : '',
    })
  }
  return entries
}

function describe(description: RTCSessionDescription | RTCSessionDescriptionInit | null) {
  if (!description) return null
  return { type: description.type, sdp: description.sdp ?? '' }
}

/** 解析一端的轨道类型：优先 mid，其次 streamId，最后 trackId。 */
export function resolveTrackKind(
  entries: readonly TrackKindEntry[],
  hint: { mid?: string | null; streamIds?: readonly string[]; trackId?: string },
): DirectMediaTrackKind | null {
  if (hint.mid) {
    const byMid = entries.find((entry) => entry.mid === hint.mid)
    if (byMid) return byMid.kind
  }
  for (const streamId of hint.streamIds ?? []) {
    const byStream = entries.find((entry) => entry.streamId && entry.streamId === streamId)
    if (byStream) return byStream.kind
  }
  if (hint.trackId) {
    const byTrack = entries.find((entry) => entry.trackId && entry.trackId === hint.trackId)
    if (byTrack) return byTrack.kind
  }
  return null
}

export class DirectMediaEngine {
  readonly polite: boolean
  readonly pc: RTCPeerConnection
  private makingOffer = false
  private ignoreOffer = false
  private isSettingRemoteAnswerPending = false
  private readonly senders = new Map<DirectMediaTrackKind, RTCRtpSender>()
  private readonly localStreams = new Map<DirectMediaTrackKind, MediaStream>()
  private remoteKinds: TrackKindEntry[] = []
  private readonly remoteStreams = new Map<DirectMediaTrackKind, MediaStream>()
  private readonly receivedTracks: Array<{ mid: string | null; streamIds: string[]; track: MediaStreamTrack }> = []
  private readonly restartPolicy: IceRestartPolicy
  private statsTimer: ReturnType<typeof setInterval> | undefined
  private disconnectTimer: ReturnType<typeof setTimeout> | undefined
  private restartTimer: ReturnType<typeof setTimeout> | undefined
  private previousCounters: StatsCounters | null = null
  private closed = false
  private signalQueue: Promise<void> = Promise.resolve()
  private sendQueue: Promise<void> = Promise.resolve()
  private pendingCandidates: RTCIceCandidateInit[] = []
  private _status: DirectMediaConnectionStatus = 'connecting'
  private _quality: DirectMediaQuality = { level: 'good', rttMs: null, lossPct: null, fps: null }

  constructor(private readonly options: DirectMediaEngineOptions) {
    this.polite = options.myMemberId.localeCompare(options.peerMemberId) < 0
    this.restartPolicy = new IceRestartPolicy(options.restartDelays)
    const config: RTCConfiguration = { iceServers: options.iceServers ?? [] }
    this.pc = options.createPeerConnection ? options.createPeerConnection(config) : new RTCPeerConnection(config)
    this.pc.onnegotiationneeded = () => void this.negotiate()
    this.pc.onicecandidate = (event) => {
      if (!event.candidate) return
      const candidate =
        typeof event.candidate.toJSON === 'function' ? event.candidate.toJSON() : (event.candidate as RTCIceCandidateInit)
      void this.send('ice', { candidate: candidate as unknown as Record<string, unknown> })
    }
    this.pc.ontrack = (event) => this.onTrack(event)
    this.pc.onconnectionstatechange = () => this.onConnectionState()
    this.pc.oniceconnectionstatechange = () => this.onConnectionState()
  }

  get status() {
    return this._status
  }

  get quality() {
    return this._quality
  }

  get restartAttempts() {
    return this.restartPolicy.count
  }

  hasSender(kind: DirectMediaTrackKind) {
    return this.senders.has(kind)
  }

  sender(kind: DirectMediaTrackKind) {
    return this.senders.get(kind) ?? null
  }

  remote(kind: DirectMediaTrackKind) {
    return this.remoteStreams.get(kind) ?? null
  }

  /** 添加 / 替换 / 移除某类本地轨道。替换走 replaceTrack 不重协商；增删触发 negotiationneeded。 */
  async setLocalTrack(kind: DirectMediaTrackKind, track: MediaStreamTrack | null) {
    if (this.closed) return
    const existing = this.senders.get(kind)
    if (track && existing) {
      applyTrackContentHint(track, kind)
      await existing.replaceTrack(track)
      return
    }
    if (track) {
      applyTrackContentHint(track, kind)
      const stream = this.createStream([track])
      this.localStreams.set(kind, stream)
      const sender = this.pc.addTrack(track, stream)
      this.senders.set(kind, sender)
      return
    }
    if (existing) {
      this.senders.delete(kind)
      this.localStreams.delete(kind)
      try {
        this.pc.removeTrack(existing)
      } catch (error) {
        this.options.onError?.(error)
      }
    }
  }

  /** 设备热切换 / 静音：仅替换 sender 上的轨道，连接不中断。 */
  async replaceTrack(kind: DirectMediaTrackKind, track: MediaStreamTrack | null) {
    const sender = this.senders.get(kind)
    if (!sender) return false
    if (track) applyTrackContentHint(track, kind)
    await sender.replaceTrack(track)
    return true
  }

  localTrackKinds(): TrackKindEntry[] {
    const transceivers = this.pc.getTransceivers()
    const entries: TrackKindEntry[] = []
    for (const [kind, sender] of this.senders) {
      const transceiver = transceivers.find((item) => item.sender === sender)
      entries.push({
        kind,
        mid: transceiver?.mid ?? null,
        streamId: this.localStreams.get(kind)?.id ?? '',
        trackId: sender.track?.id ?? '',
      })
    }
    return entries
  }

  async handleSignal(kind: EngineSignalKind, payload: Record<string, unknown>): Promise<void> {
    // 信令串行处理：同一端的 offer / answer / ice 不会交错执行 setRemoteDescription。
    const run = () => this.processSignal(kind, payload)
    const next = this.signalQueue.then(run, run)
    this.signalQueue = next.catch(() => undefined)
    return next
  }

  private async processSignal(kind: EngineSignalKind, payload: Record<string, unknown>) {
    if (this.closed) return
    try {
      if (kind === 'offer' || kind === 'answer') {
        const description = payload.description as RTCSessionDescriptionInit | undefined
        if (!description || (description.type !== 'offer' && description.type !== 'answer')) return
        await this.acceptDescription(description, normalizeTrackKinds(payload.trackKinds))
      } else if (kind === 'ice') {
        const candidate = payload.candidate as RTCIceCandidateInit | undefined
        if (!candidate) return
        // 信令经 HTTP + SSE 转发可能乱序：远端描述尚未就绪时先缓存候选。
        if (!this.pc.remoteDescription) {
          this.pendingCandidates.push(candidate)
          return
        }
        try {
          await this.pc.addIceCandidate(candidate)
        } catch (error) {
          if (!this.ignoreOffer) throw error
        }
      } else if (kind === 'reaction') {
        if (isReaction(payload.emoji)) this.options.onReaction?.(payload.emoji)
      } else if (kind === 'bye') {
        this.remoteKinds = []
        this.reconcileRemote()
      }
    } catch (error) {
      this.options.onError?.(error)
    }
  }

  /** 自动重连：按退避计划发起 iceRestart 重协商；返回 false 表示已超过上限。 */
  scheduleIceRestart(immediate = false): boolean {
    if (this.closed) return false
    if (this.restartTimer !== undefined) return true
    const delay = this.restartPolicy.next()
    if (delay === null) {
      this.setStatus('failed')
      return false
    }
    this.setStatus('reconnecting')
    this.restartTimer = setTimeout(
      () => {
        this.restartTimer = undefined
        void this.restartIceNow()
      },
      immediate ? 0 : delay,
    )
    return true
  }

  /** 用户点击「重试」：清零退避次数后立即重连。 */
  retry() {
    this.restartPolicy.reset()
    if (this.restartTimer !== undefined) clearTimeout(this.restartTimer)
    this.restartTimer = undefined
    return this.scheduleIceRestart(true)
  }

  startStats() {
    if (this.statsTimer !== undefined || this.closed) return
    this.statsTimer = setInterval(() => void this.collectStats(), this.options.statsIntervalMs ?? 2_000)
  }

  async collectStats() {
    if (this.closed) return this._quality
    try {
      const report = await this.pc.getStats()
      const { quality, counters } = summarizeStats(report as unknown as { forEach(cb: (value: StatEntry) => void): void }, this.previousCounters)
      this.previousCounters = counters
      const changed = quality.level !== this._quality.level
      this._quality = quality
      this.options.onQuality?.(quality)
      if (changed) await this.applySenderPolicies()
    } catch {
      /* 统计失败不影响通话。 */
    }
    return this._quality
  }

  async applySenderPolicies() {
    await Promise.all(
      [...this.senders.entries()].map(([kind, sender]) => applySenderPolicy(sender, kind, this._quality.level)),
    )
  }

  async sendReaction(emoji: DirectMediaReaction) {
    await this.send('reaction', { emoji })
  }

  close(sendBye = false) {
    if (this.closed) return
    if (sendBye) void this.send('bye', {})
    this.closed = true
    if (this.statsTimer !== undefined) clearInterval(this.statsTimer)
    if (this.disconnectTimer !== undefined) clearTimeout(this.disconnectTimer)
    if (this.restartTimer !== undefined) clearTimeout(this.restartTimer)
    this.statsTimer = this.disconnectTimer = this.restartTimer = undefined
    this.pc.onnegotiationneeded = null
    this.pc.onicecandidate = null
    this.pc.ontrack = null
    this.pc.onconnectionstatechange = null
    this.pc.oniceconnectionstatechange = null
    try {
      this.pc.close()
    } catch {
      /* 已关闭 */
    }
    this.senders.clear()
    this.localStreams.clear()
    this.remoteKinds = []
    this.remoteStreams.clear()
    this.receivedTracks.length = 0
    this.options.onRemoteStreams?.({})
    this._status = 'idle'
  }

  private createStream(tracks: MediaStreamTrack[]) {
    return this.options.createStream ? this.options.createStream(tracks) : new MediaStream(tracks)
  }

  private async send(kind: EngineSignalKind, payload: Record<string, unknown>) {
    // 发送串行：保证 offer 先于其 ICE 候选到达服务端。
    const run = async () => {
      try {
        await this.options.sendSignal(kind, payload)
      } catch (error) {
        this.options.onError?.(error)
      }
    }
    const next = this.sendQueue.then(run, run)
    this.sendQueue = next
    return next
  }

  private async flushPendingCandidates() {
    const candidates = this.pendingCandidates
    this.pendingCandidates = []
    for (const candidate of candidates) {
      try {
        await this.pc.addIceCandidate(candidate)
      } catch {
        /* 过期候选（如被忽略的 offer）丢弃即可。 */
      }
    }
  }

  private async negotiate(iceRestart = false) {
    if (this.closed) return
    try {
      this.makingOffer = true
      if (iceRestart) {
        const offer = await this.pc.createOffer({ iceRestart: true })
        if (this.pc.signalingState !== 'stable') return
        await this.pc.setLocalDescription(offer)
      } else {
        await this.pc.setLocalDescription()
      }
      await this.send('offer', {
        description: describe(this.pc.localDescription),
        trackKinds: this.localTrackKinds(),
        iceRestart,
      })
    } catch (error) {
      this.options.onError?.(error)
    } finally {
      this.makingOffer = false
    }
  }

  private async acceptDescription(description: RTCSessionDescriptionInit, trackKinds: TrackKindEntry[]) {
    const readyForOffer =
      !this.makingOffer && (this.pc.signalingState === 'stable' || this.isSettingRemoteAnswerPending)
    const offerCollision = description.type === 'offer' && !readyForOffer
    this.ignoreOffer = !this.polite && offerCollision
    if (this.ignoreOffer) return
    // 先登记对端轨道映射，再 setRemoteDescription：期间触发的 ontrack 即可正确归类。
    this.remoteKinds = trackKinds
    this.isSettingRemoteAnswerPending = description.type === 'answer'
    try {
      await this.pc.setRemoteDescription(description)
    } finally {
      this.isSettingRemoteAnswerPending = false
    }
    await this.flushPendingCandidates()
    this.reconcileRemote()
    if (description.type === 'offer') {
      await this.pc.setLocalDescription()
      await this.send('answer', { description: describe(this.pc.localDescription), trackKinds: this.localTrackKinds() })
    }
    void this.applySenderPolicies()
  }

  private onTrack(event: RTCTrackEvent) {
    const mid = event.transceiver?.mid ?? null
    const streamIds = (event.streams ?? []).map((stream) => stream.id)
    const existing = this.receivedTracks.findIndex((item) => item.track === event.track)
    if (existing >= 0) this.receivedTracks.splice(existing, 1)
    this.receivedTracks.push({ mid, streamIds, track: event.track })
    this.reconcileRemote()
  }

  private reconcileRemote() {
    const transceivers = this.pc.getTransceivers()
    const next = new Map<DirectMediaTrackKind, MediaStream>()
    for (const entry of this.remoteKinds) {
      let track: MediaStreamTrack | null = null
      if (entry.mid) {
        const transceiver = transceivers.find((item) => item.mid === entry.mid)
        if (transceiver && transceiver.receiver?.track) track = transceiver.receiver.track
      }
      if (!track) {
        const received = [...this.receivedTracks].reverse().find(
          (item) =>
            resolveTrackKind([entry], { mid: item.mid, streamIds: item.streamIds, trackId: item.track.id }) ===
            entry.kind,
        )
        track = received?.track ?? null
      }
      if (!track) continue
      const previous = this.remoteStreams.get(entry.kind)
      const sameTrack = previous?.getTracks()[0] === track
      next.set(entry.kind, sameTrack && previous ? previous : this.createStream([track]))
    }
    const changed =
      next.size !== this.remoteStreams.size ||
      [...next.entries()].some(([kind, stream]) => this.remoteStreams.get(kind) !== stream)
    this.remoteStreams.clear()
    for (const [kind, stream] of next) this.remoteStreams.set(kind, stream)
    if (changed) this.options.onRemoteStreams?.(Object.fromEntries(next))
  }

  private onConnectionState() {
    if (this.closed) return
    const state = this.pc.connectionState ?? this.pc.iceConnectionState
    const ice = this.pc.iceConnectionState
    if (state === 'connected' || ice === 'connected' || ice === 'completed') {
      if (this.disconnectTimer !== undefined) clearTimeout(this.disconnectTimer)
      if (this.restartTimer !== undefined) clearTimeout(this.restartTimer)
      this.disconnectTimer = this.restartTimer = undefined
      this.restartPolicy.reset()
      this.setStatus('connected')
      this.startStats()
      void this.applySenderPolicies()
      return
    }
    if (state === 'failed' || ice === 'failed') {
      this.scheduleIceRestart(true)
      return
    }
    if (state === 'disconnected' || ice === 'disconnected') {
      this.setStatus('reconnecting')
      if (this.disconnectTimer !== undefined) return
      this.disconnectTimer = setTimeout(() => {
        this.disconnectTimer = undefined
        const current = this.pc.connectionState ?? this.pc.iceConnectionState
        if (current === 'disconnected' || current === 'failed') this.scheduleIceRestart(true)
      }, this.options.disconnectGraceMs ?? 2_500)
    }
  }

  private async restartIceNow() {
    if (this.closed) return
    await this.negotiate(true)
    if (this.closed || this.restartTimer !== undefined) return
    // 重协商后仍未恢复则继续下一档退避，直到上限后给出「重试」。
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined
      if (this.closed || this._status === 'connected') return
      this.scheduleIceRestart()
    }, this.options.restartVerifyMs ?? 6_000)
  }

  private setStatus(status: DirectMediaConnectionStatus) {
    if (this._status === status) return
    this._status = status
    this.options.onStatus?.(status)
  }
}
