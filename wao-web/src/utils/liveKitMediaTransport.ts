/**
 * LiveKit SFU 伴随媒体传输模块（独立于旧 P2P DirectMediaEngine，便于回滚与单测）。
 *
 * - Room 开启 adaptiveStream + dynacast + 自动重连，stopLocalTrackOnUnpublish=false 保持调用方对轨道生命期的确定性掌控；
 * - 摄像头启用 simulcast 与 backupCodec 编码回退，平滑适应弱网；
 * - 屏幕共享（兼容浏览器 getDisplayMedia 与 Mac 原生 ScreenCaptureKit 自定义 MediaStreamTrack）
 *   强制设置 contentHint='detail'、simulcast=false、degradationPreference='maintain-resolution'；
 * - 实时读取底层 WebRTC getStats 提取协议（UDP/TCP/TLS 443）、分辨率、帧率、码率、RTT、丢包率；
 * - 预留默认关闭的受控 `wao-remote-control-v1` DataChannel 钩子，零推倒衔接后续远程控屏能力。
 */
import {
  ConnectionQuality,
  DisconnectReason,
  Room,
  RoomEvent,
  Track,
  type LocalTrackPublication,
  type RemoteParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
  type RoomOptions,
  type TrackPublishOptions,
} from 'livekit-client'
import type { LiveKitTokenResponse } from '@/api/directMedia'
import type {
  DirectMediaConnectionStatus,
  DirectMediaDiagnostics,
  DirectMediaPointerKind,
  DirectMediaPointerPayload,
  DirectMediaQuality,
  DirectMediaQualityLevel,
  DirectMediaScreenPreset,
  DirectMediaTrackKind,
} from '@/types/directMedia'
import { clampDirectMediaConnectionError, emptyDiagnostics } from '@/types/directMedia'
import {
  applyScreenSharePreset,
  applyTrackContentHint,
  classifyNetworkQuality,
  SCREEN_PRESET_CONFIG,
} from '@/utils/directMediaEngine'

/* ------------------------------------------------------------------ */
/* 常量与远程控屏 DataChannel 预留协议                                     */
/* ------------------------------------------------------------------ */

export const REMOTE_CONTROL_TOPIC = 'wao-remote-control-v1'
export const POINTER_TOPIC = 'wao.pointer.v1'
export const POINTER_MAX_BYTES = 256
/** 激光笔 move 事件最小发送间隔（约 66ms，严格限制 <= 15Hz）。 */
export const POINTER_MOVE_MIN_INTERVAL_MS = 67

export const ANNOTATE_TOPIC = 'wao.annotate.v1'
export const ANNOTATE_MAX_BYTES = 2048
export const ANNOTATE_MAX_POINTS = 60

export type DirectMediaAnnotationKind = 'stroke' | 'rect' | 'clear'
export type DirectMediaAnnotationColor = 'amber' | 'coral' | 'indigo'
export type DirectMediaAnnotationPoint = [number, number]

export interface DirectMediaAnnotationPayload {
  v: 1
  id: string
  kind: DirectMediaAnnotationKind
  color: DirectMediaAnnotationColor
  points: DirectMediaAnnotationPoint[]
  senderName: string
  ts: number
}

const POINTER_KINDS = new Set<DirectMediaPointerKind>(['move', 'pulse', 'clear'])
const ANNOTATION_KINDS = new Set<DirectMediaAnnotationKind>(['stroke', 'rect', 'clear'])
const ANNOTATION_COLORS = new Set<DirectMediaAnnotationColor>(['amber', 'coral', 'indigo'])

export type ScreenPointerHandler = (payload: DirectMediaPointerPayload, fromIdentity: string) => void
export type ScreenAnnotationHandler = (payload: DirectMediaAnnotationPayload, fromIdentity: string) => void

function roundCoord(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

function isNormalizedCoord(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
}

/**
 * 校验并解析 `wao.pointer.v1` DataChannel 载荷：
 * - 严格白名单 topic === 'wao.pointer.v1'
 * - 严格字节数 < 256B
 * - 严格坐标 0 <= x <= 1, 0 <= y <= 1
 * 任一校验失败即返回 null（静默丢弃）。
 */
export function parseScreenPointerPayload(
  payload: Uint8Array,
  topic: string | undefined,
): DirectMediaPointerPayload | null {
  if (topic !== POINTER_TOPIC) return null
  if (!payload || payload.byteLength === 0 || payload.byteLength >= POINTER_MAX_BYTES) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(payload))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const raw = parsed as Partial<DirectMediaPointerPayload>
  if (raw.v !== 1) return null
  if (typeof raw.kind !== 'string' || !POINTER_KINDS.has(raw.kind as DirectMediaPointerKind)) return null
  if (!isNormalizedCoord(raw.x) || !isNormalizedCoord(raw.y)) return null
  if (typeof raw.senderName !== 'string') return null
  if (typeof raw.ts !== 'number' || !Number.isFinite(raw.ts)) return null
  return {
    v: 1,
    kind: raw.kind as DirectMediaPointerKind,
    x: raw.x,
    y: raw.y,
    senderName: raw.senderName.trim().slice(0, 24),
    ts: raw.ts,
  }
}

/** 序列化激光笔载荷并保证 UTF-8 字节严格 < 256B。 */
export function encodeScreenPointerPayload(payload: DirectMediaPointerPayload): Uint8Array | null {
  if (payload.v !== 1 || !POINTER_KINDS.has(payload.kind)) return null
  if (!isNormalizedCoord(payload.x) || !isNormalizedCoord(payload.y)) return null
  if (!Number.isFinite(payload.ts)) return null
  const encoder = new TextEncoder()
  let senderName = (payload.senderName || '').trim().slice(0, 16)
  while (true) {
    const normalized: DirectMediaPointerPayload = {
      v: 1,
      kind: payload.kind,
      x: roundCoord(payload.x),
      y: roundCoord(payload.y),
      senderName,
      ts: Math.round(payload.ts),
    }
    const bytes = encoder.encode(JSON.stringify(normalized))
    if (bytes.byteLength < POINTER_MAX_BYTES) return bytes
    if (!senderName) return null
    senderName = senderName.slice(0, Math.max(0, Math.floor(senderName.length / 2)))
  }
}

/**
 * LiveKit DataChannel 激光笔轻标注通道（`wao.pointer.v1`）：
 * - move 使用 reliable: false 且发送节流 <= 15Hz（>= 67ms）
 * - pulse / clear 使用 reliable: true
 * - 接收端严格校验白名单 topic、字节 < 256B 与归一化坐标 [0, 1]
 */
export class ScreenPointerChannel {
  private lastMoveSentAt = -Infinity
  private readonly handlers = new Set<ScreenPointerHandler>()

  constructor(
    private readonly publishBytes: (payload: Uint8Array, reliable: boolean, topic: string) => Promise<void>,
  ) {}

  get topic(): typeof POINTER_TOPIC {
    return POINTER_TOPIC
  }

  async send(
    kind: DirectMediaPointerKind,
    x: number,
    y: number,
    senderName: string,
    now = Date.now(),
  ): Promise<boolean> {
    if (!isNormalizedCoord(x) || !isNormalizedCoord(y)) return false
    if (kind === 'move') {
      if (now - this.lastMoveSentAt < POINTER_MOVE_MIN_INTERVAL_MS) return false
      this.lastMoveSentAt = now
    }
    const bytes = encodeScreenPointerPayload({
      v: 1,
      kind,
      x,
      y,
      senderName,
      ts: now,
    })
    if (!bytes) return false
    const reliable = kind !== 'move'
    await this.publishBytes(bytes, reliable, POINTER_TOPIC)
    return true
  }

  onMessage(handler: ScreenPointerHandler): () => void {
    this.handlers.add(handler)
    return () => this.handlers.delete(handler)
  }

  handleIncoming(payload: Uint8Array, topic: string | undefined, fromIdentity: string): boolean {
    const parsed = parseScreenPointerPayload(payload, topic)
    if (!parsed) return false
    for (const handler of [...this.handlers]) {
      try {
        handler(parsed, fromIdentity)
      } catch {
        /* 单个订阅者异常不影响其余监听者 */
      }
    }
    return true
  }

  dispose(): void {
    this.lastMoveSentAt = -Infinity
    this.handlers.clear()
  }
}

/** 将归一化画笔轨迹点集抽稀至 <= maxPoints（保留首尾点），并四舍五入至 4 位小数。 */
export function decimateAnnotationPoints(
  points: ReadonlyArray<DirectMediaAnnotationPoint>,
  maxPoints = ANNOTATE_MAX_POINTS,
): DirectMediaAnnotationPoint[] {
  const valid: DirectMediaAnnotationPoint[] = []
  for (const pt of points) {
    if (!Array.isArray(pt) || pt.length !== 2) continue
    const [x, y] = pt
    if (!isNormalizedCoord(x) || !isNormalizedCoord(y)) continue
    valid.push([roundCoord(x), roundCoord(y)])
  }
  if (valid.length <= maxPoints || maxPoints < 2) return valid
  const sampled: DirectMediaAnnotationPoint[] = []
  const last = valid.length - 1
  for (let i = 0; i < maxPoints; i += 1) {
    const idx = Math.round((i * last) / (maxPoints - 1))
    sampled.push(valid[idx]!)
  }
  return sampled
}

/**
 * 校验并解析 `wao.annotate.v1` DataChannel 载荷：
 * - 严格白名单 topic === 'wao.annotate.v1'
 * - 严格字节数 < 2048B
 * - 严格坐标 0 <= x <= 1, 0 <= y <= 1，画笔点集 <= 60 点
 * 任一校验失败即返回 null（静默丢弃）。
 */
export function parseScreenAnnotationPayload(
  payload: Uint8Array,
  topic: string | undefined,
): DirectMediaAnnotationPayload | null {
  if (topic !== ANNOTATE_TOPIC) return null
  if (!payload || payload.byteLength === 0 || payload.byteLength >= ANNOTATE_MAX_BYTES) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(payload))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const raw = parsed as Partial<DirectMediaAnnotationPayload>
  if (raw.v !== 1) return null
  if (typeof raw.id !== 'string') return null
  const id = raw.id.trim()
  if (!id || id.length > 64) return null
  if (typeof raw.kind !== 'string' || !ANNOTATION_KINDS.has(raw.kind as DirectMediaAnnotationKind)) return null
  if (typeof raw.color !== 'string' || !ANNOTATION_COLORS.has(raw.color as DirectMediaAnnotationColor)) return null
  if (!Array.isArray(raw.points)) return null
  if (typeof raw.senderName !== 'string') return null
  if (typeof raw.ts !== 'number' || !Number.isFinite(raw.ts)) return null

  const kind = raw.kind as DirectMediaAnnotationKind
  const points: DirectMediaAnnotationPoint[] = []
  if (kind === 'clear') {
    if (raw.points.length > 0) return null
  } else {
    if (kind === 'rect' && raw.points.length !== 2) return null
    if (kind === 'stroke' && (raw.points.length < 2 || raw.points.length > ANNOTATE_MAX_POINTS)) return null
    for (const item of raw.points) {
      if (!Array.isArray(item) || item.length !== 2) return null
      const [x, y] = item
      if (!isNormalizedCoord(x) || !isNormalizedCoord(y)) return null
      points.push([x, y])
    }
  }

  return {
    v: 1,
    id,
    kind,
    color: raw.color as DirectMediaAnnotationColor,
    points,
    senderName: raw.senderName.trim().slice(0, 24),
    ts: raw.ts,
  }
}

/** 序列化白板批注载荷：松手前自动抽稀至 <= 60 点并确保 UTF-8 字节严格 < 2048B。 */
export function encodeScreenAnnotationPayload(payload: DirectMediaAnnotationPayload): Uint8Array | null {
  if (payload.v !== 1 || !ANNOTATION_KINDS.has(payload.kind) || !ANNOTATION_COLORS.has(payload.color)) return null
  const id = (payload.id || '').trim().slice(0, 64)
  if (!id || !Number.isFinite(payload.ts)) return null

  const encoder = new TextEncoder()
  const senderName = (payload.senderName || '').trim().slice(0, 16)

  if (payload.kind === 'clear') {
    const bytes = encoder.encode(
      JSON.stringify({
        v: 1,
        id,
        kind: 'clear',
        color: payload.color,
        points: [],
        senderName,
        ts: Math.round(payload.ts),
      }),
    )
    return bytes.byteLength < ANNOTATE_MAX_BYTES ? bytes : null
  }

  for (const pt of payload.points) {
    if (!Array.isArray(pt) || pt.length !== 2 || !isNormalizedCoord(pt[0]) || !isNormalizedCoord(pt[1])) {
      return null
    }
  }

  if (payload.kind === 'rect') {
    if (payload.points.length !== 2) return null
    const points: DirectMediaAnnotationPoint[] = [
      [roundCoord(payload.points[0]![0]), roundCoord(payload.points[0]![1])],
      [roundCoord(payload.points[1]![0]), roundCoord(payload.points[1]![1])],
    ]
    const bytes = encoder.encode(
      JSON.stringify({
        v: 1,
        id,
        kind: 'rect',
        color: payload.color,
        points,
        senderName,
        ts: Math.round(payload.ts),
      }),
    )
    return bytes.byteLength < ANNOTATE_MAX_BYTES ? bytes : null
  }

  if (payload.points.length < 2) return null
  let maxPoints = ANNOTATE_MAX_POINTS
  while (maxPoints >= 2) {
    const points = decimateAnnotationPoints(payload.points, maxPoints)
    if (points.length < 2) return null
    const bytes = encoder.encode(
      JSON.stringify({
        v: 1,
        id,
        kind: 'stroke',
        color: payload.color,
        points,
        senderName,
        ts: Math.round(payload.ts),
      }),
    )
    if (bytes.byteLength < ANNOTATE_MAX_BYTES) return bytes
    maxPoints = Math.floor(maxPoints * 0.75)
  }
  return null
}

/**
 * LiveKit DataChannel 临时白板批注通道（`wao.annotate.v1`）：
 * - 统一使用 reliable: true、topic: 'wao.annotate.v1'
 * - 发送前自动抽稀至 <= 60 点并严格限制载荷 < 2KB
 * - 接收端严格校验白名单 topic、字节 < 2KB 与归一化坐标 [0, 1]
 */
export class ScreenAnnotationChannel {
  private readonly handlers = new Set<ScreenAnnotationHandler>()

  constructor(
    private readonly publishBytes: (payload: Uint8Array, reliable: boolean, topic: string) => Promise<void>,
  ) {}

  get topic(): typeof ANNOTATE_TOPIC {
    return ANNOTATE_TOPIC
  }

  async send(
    input: Omit<DirectMediaAnnotationPayload, 'v' | 'ts'> & { ts?: number },
  ): Promise<boolean> {
    const bytes = encodeScreenAnnotationPayload({
      v: 1,
      id: input.id,
      kind: input.kind,
      color: input.color,
      points: input.points,
      senderName: input.senderName,
      ts: input.ts ?? Date.now(),
    })
    if (!bytes) return false
    await this.publishBytes(bytes, true, ANNOTATE_TOPIC)
    return true
  }

  onMessage(handler: ScreenAnnotationHandler): () => void {
    this.handlers.add(handler)
    return () => this.handlers.delete(handler)
  }

  handleIncoming(payload: Uint8Array, topic: string | undefined, fromIdentity: string): boolean {
    const parsed = parseScreenAnnotationPayload(payload, topic)
    if (!parsed) return false
    for (const handler of [...this.handlers]) {
      try {
        handler(parsed, fromIdentity)
      } catch {
        /* 单个订阅者异常不影响其余监听者 */
      }
    }
    return true
  }

  dispose(): void {
    this.handlers.clear()
  }
}

export const LIVEKIT_SCREEN_ENCODING = {
  maxBitrate: 3_000_000,
  maxFramerate: 15,
  priority: 'high' as const,
}

export const LIVEKIT_CAMERA_ENCODING = {
  maxBitrate: 1_200_000,
  maxFramerate: 24,
}

export type RemoteControlMessageType =
  | 'control-request'
  | 'control-grant'
  | 'control-revoke'
  | 'pointer-move'
  | 'pointer-down'
  | 'pointer-up'
  | 'pointer-wheel'
  | 'key-down'
  | 'key-up'

export interface RemoteControlEnvelope {
  protocol: typeof REMOTE_CONTROL_TOPIC
  version: 1
  type: RemoteControlMessageType
  seq: number
  ts: number
  payload?: Record<string, unknown>
}

export type RemoteControlHandler = (envelope: RemoteControlEnvelope, fromIdentity: string) => void

function isReliableControlMessage(type: RemoteControlMessageType): boolean {
  return type !== 'pointer-move'
}

/**
 * 受控远程控屏 DataChannel 钩子（默认关闭）。
 * 关闭状态下：拒绝发送任何控屏指令，且在协议边界静默丢弃所有来自远端的 `wao-remote-control-v1` 数据包。
 */
export class RemoteControlChannel {
  private _enabled = false
  private seq = 0
  private readonly handlers = new Set<RemoteControlHandler>()
  private readonly encoder = new TextEncoder()
  private readonly decoder = new TextDecoder()

  constructor(
    private readonly publishBytes: (payload: Uint8Array, reliable: boolean, topic: string) => Promise<void>,
  ) {}

  get topic(): typeof REMOTE_CONTROL_TOPIC {
    return REMOTE_CONTROL_TOPIC
  }

  get enabled(): boolean {
    return this._enabled
  }

  setEnabled(enabled: boolean): void {
    this._enabled = Boolean(enabled)
  }

  async send(type: RemoteControlMessageType, payload?: Record<string, unknown>): Promise<boolean> {
    if (!this._enabled) return false
    const envelope: RemoteControlEnvelope = {
      protocol: REMOTE_CONTROL_TOPIC,
      version: 1,
      type,
      seq: ++this.seq,
      ts: Date.now(),
      ...(payload ? { payload } : {}),
    }
    const bytes = this.encoder.encode(JSON.stringify(envelope))
    await this.publishBytes(bytes, isReliableControlMessage(type), REMOTE_CONTROL_TOPIC)
    return true
  }

  onMessage(handler: RemoteControlHandler): () => void {
    this.handlers.add(handler)
    return () => this.handlers.delete(handler)
  }

  /** 由传输层在收到 `RoomEvent.DataReceived` 时调用；未开启控屏能力时严格丢弃。 */
  handleIncoming(payload: Uint8Array, topic: string | undefined, fromIdentity: string): boolean {
    if (!this._enabled || topic !== REMOTE_CONTROL_TOPIC) return false
    let parsed: unknown
    try {
      parsed = JSON.parse(this.decoder.decode(payload))
    } catch {
      return false
    }
    if (!parsed || typeof parsed !== 'object') return false
    const raw = parsed as Partial<RemoteControlEnvelope>
    if (raw.protocol !== REMOTE_CONTROL_TOPIC || raw.version !== 1 || typeof raw.type !== 'string') return false
    const envelope: RemoteControlEnvelope = {
      protocol: REMOTE_CONTROL_TOPIC,
      version: 1,
      type: raw.type as RemoteControlMessageType,
      seq: typeof raw.seq === 'number' ? raw.seq : 0,
      ts: typeof raw.ts === 'number' ? raw.ts : Date.now(),
      ...(raw.payload && typeof raw.payload === 'object' ? { payload: raw.payload } : {}),
    }
    for (const handler of [...this.handlers]) {
      try {
        handler(envelope, fromIdentity)
      } catch {
        /* 单个订阅者异常不影响其余监听者 */
      }
    }
    return true
  }

  dispose(): void {
    this._enabled = false
    this.handlers.clear()
  }
}

/* ------------------------------------------------------------------ */
/* LiveKit 房间接口抽象（便于单测注入 FakeRoom）                            */
/* ------------------------------------------------------------------ */

export interface LiveKitRoomLike {
  state: string
  localParticipant: {
    identity?: string
    publishTrack(track: MediaStreamTrack, options?: TrackPublishOptions): Promise<LocalTrackPublication>
    unpublishTrack(track: MediaStreamTrack, stopOnUnpublish?: boolean): Promise<LocalTrackPublication | undefined>
    publishData(
      data: Uint8Array,
      options?: { reliable?: boolean; topic?: string },
    ): Promise<void>
    trackPublications?: Map<string, LocalTrackPublication>
  }
  remoteParticipants: Map<string, RemoteParticipant>
  engine?: {
    pcManager?: {
      subscriber?: { pc?: RTCPeerConnection }
      publisher?: { pc?: RTCPeerConnection }
    }
  }
  connect(url: string, token: string): Promise<void>
  disconnect(stopTracks?: boolean): Promise<void>
  on(event: string, listener: (...args: any[]) => void): unknown
  off(event: string, listener: (...args: any[]) => void): unknown
}

export interface LiveKitMediaTransportOptions {
  myMemberId: string
  fetchToken: () => Promise<LiveKitTokenResponse>
  createRoom?: (options: RoomOptions) => LiveKitRoomLike
  createStream?: (tracks: MediaStreamTrack[]) => MediaStream
  onRemoteStreams?: (streams: Partial<Record<DirectMediaTrackKind, MediaStream>>) => void
  onStatus?: (status: DirectMediaConnectionStatus) => void
  onQuality?: (quality: DirectMediaQuality) => void
  onDiagnostics?: (diagnostics: DirectMediaDiagnostics) => void
  onFailureReason?: (reason: string | undefined) => void
  onError?: (error: unknown) => void
  statsIntervalMs?: number
}

/* ------------------------------------------------------------------ */
/* 统计采样与诊断解析                                                     */
/* ------------------------------------------------------------------ */

export interface LiveKitStatsSnapshot {
  bytes: number
  packetsLost: number
  packetsReceived: number
  timestamp: number
}

type StatEntry = Record<string, unknown> & { type?: string }

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function detectTransportProtocol(report: { forEach(cb: (entry: StatEntry) => void): void }): string | null {
  const byId = new Map<string, StatEntry>()
  let selectedPairId: string | null = null
  report.forEach((entry) => {
    if (typeof entry.id === 'string') byId.set(entry.id, entry)
    if (entry.type === 'transport' && typeof entry.selectedCandidatePairId === 'string') {
      selectedPairId = entry.selectedCandidatePairId
    }
  })
  let pair: StatEntry | undefined = selectedPairId ? byId.get(selectedPairId) : undefined
  if (!pair) {
    for (const entry of byId.values()) {
      if (entry.type === 'candidate-pair' && entry.state === 'succeeded' && (entry.selected === true || entry.nominated === true)) {
        pair = entry
        break
      }
    }
  }
  if (!pair) return null
  const local = byId.get(String(pair.localCandidateId ?? ''))
  const remote = byId.get(String(pair.remoteCandidateId ?? ''))
  const relayProto = String(local?.relayProtocol ?? '').toLowerCase()
  const localProto = String(local?.protocol ?? remote?.protocol ?? '').toLowerCase()
  const remotePort = num(remote?.port)
  const localPort = num(local?.port)
  if (relayProto === 'tls' || (localProto === 'tcp' && (remotePort === 443 || localPort === 443))) {
    return 'TLS 443'
  }
  if (relayProto === 'tcp' || localProto === 'tcp') return 'TCP'
  if (relayProto === 'udp' || localProto === 'udp') return 'UDP'
  return null
}

export function extractLiveKitTelemetry(
  reports: ReadonlyArray<{ forEach(cb: (entry: StatEntry) => void): void }>,
  previous: LiveKitStatsSnapshot | null,
): {
  protocol: string | null
  resolution: string | null
  fps: number | null
  bitrateKbps: number | null
  rttMs: number | null
  lossPct: number | null
  quality: DirectMediaQuality
  snapshot: LiveKitStatsSnapshot
} {
  let protocol: string | null = null
  let bestWidth = 0
  let bestHeight = 0
  let fps: number | null = null
  let rttSec: number | null = null
  let remoteRttSec: number | null = null
  let remoteFractionLost: number | null = null
  let totalBytes = 0
  let packetsLost = 0
  let packetsReceived = 0
  let maxTs = 0

  for (const report of reports) {
    if (!protocol) protocol = detectTransportProtocol(report)
    report.forEach((entry) => {
      const ts = num(entry.timestamp)
      if (ts && ts > maxTs) maxTs = ts
      if (entry.type === 'candidate-pair') {
        const active = entry.selected === true || entry.nominated === true
        if (active && entry.state === 'succeeded') {
          const rtt = num(entry.currentRoundTripTime)
          if (rtt !== null) rttSec = rttSec === null ? rtt : Math.min(rttSec, rtt)
        }
      } else if (entry.type === 'inbound-rtp' || entry.type === 'outbound-rtp') {
        const bytes = num(entry.type === 'inbound-rtp' ? entry.bytesReceived : entry.bytesSent)
        if (bytes !== null) totalBytes += Math.max(0, bytes)
        if (entry.type === 'inbound-rtp') {
          packetsLost += Math.max(0, num(entry.packetsLost) ?? 0)
          packetsReceived += Math.max(0, num(entry.packetsReceived) ?? 0)
        }
        if (entry.kind === 'video') {
          const w = num(entry.frameWidth) ?? 0
          const h = num(entry.frameHeight) ?? 0
          if (w * h > bestWidth * bestHeight) {
            bestWidth = Math.round(w)
            bestHeight = Math.round(h)
          }
          const entryFps = num(entry.framesPerSecond)
          if (entryFps !== null) fps = Math.max(fps ?? 0, Math.round(entryFps))
        }
      } else if (entry.type === 'remote-inbound-rtp') {
        const rtt = num(entry.roundTripTime)
        if (rtt !== null) remoteRttSec = rtt
        const frac = num(entry.fractionLost)
        if (frac !== null) remoteFractionLost = Math.max(remoteFractionLost ?? 0, frac)
      }
    })
  }

  const rttSource = rttSec ?? remoteRttSec
  const rttMs = rttSource === null ? null : Math.round(rttSource * 1000)

  let lossPct: number | null = null
  let bitrateKbps: number | null = null
  if (previous) {
    const dtSec = (maxTs - previous.timestamp) / 1000
    if (dtSec > 0 && totalBytes >= previous.bytes) {
      bitrateKbps = Math.round(((totalBytes - previous.bytes) * 8) / (dtSec * 1000))
    }
    const lost = Math.max(0, packetsLost - previous.packetsLost)
    const recv = Math.max(0, packetsReceived - previous.packetsReceived)
    if (lost + recv > 0) {
      lossPct = Math.round((lost / (lost + recv)) * 1000) / 10
    }
  }
  if (lossPct === null && remoteFractionLost !== null) {
    lossPct = Math.round(remoteFractionLost * 1000) / 10
  }

  const resolution = bestWidth > 0 && bestHeight > 0 ? `${bestWidth}×${bestHeight}` : null
  const level = classifyNetworkQuality({ rttMs, lossPct })
  return {
    protocol,
    resolution,
    fps,
    bitrateKbps,
    rttMs,
    lossPct,
    quality: { level, rttMs, lossPct, fps },
    snapshot: { bytes: totalBytes, packetsLost, packetsReceived, timestamp: maxTs },
  }
}

export function describeDisconnectReason(reason?: DisconnectReason): string {
  switch (reason) {
    case DisconnectReason.DUPLICATE_IDENTITY:
      return '已在其他设备加入同一媒体房间'
    case DisconnectReason.SIGNAL_CLOSE:
    case DisconnectReason.JOIN_FAILURE:
      return 'LiveKit 信令连接失败'
    case DisconnectReason.PARTICIPANT_REMOVED:
    case DisconnectReason.ROOM_DELETED:
    case DisconnectReason.ROOM_CLOSED:
      return '媒体房间已结束'
    case DisconnectReason.STATE_MISMATCH:
      return '房间状态同步异常'
    case DisconnectReason.MIGRATION:
      return '媒体节点切换中断'
    default:
      return 'LiveKit 媒体连接已中断'
  }
}

function mapConnectionQuality(q: ConnectionQuality): DirectMediaQualityLevel | null {
  if (q === ConnectionQuality.Excellent || q === ConnectionQuality.Good) return 'good'
  if (q === ConnectionQuality.Poor) return 'poor'
  if (q === ConnectionQuality.Lost) return 'poor'
  return null
}

function trackKindFromSource(source: Track.Source | undefined, kind: Track.Kind | string | undefined): DirectMediaTrackKind | null {
  if (source === Track.Source.ScreenShare) return 'screen'
  if (source === Track.Source.Camera) return 'camera'
  if (source === Track.Source.Microphone) return 'audio'
  if (kind === Track.Kind.Audio || kind === 'audio') return 'audio'
  if (kind === Track.Kind.Video || kind === 'video') return 'camera'
  return null
}

export function buildLiveKitRoomOptions(): RoomOptions {
  return {
    adaptiveStream: true,
    dynacast: true,
    stopLocalTrackOnUnpublish: false,
    publishDefaults: {
      simulcast: true,
      videoCodec: 'vp8',
      backupCodec: true,
      videoEncoding: { ...LIVEKIT_CAMERA_ENCODING },
      screenShareEncoding: { ...LIVEKIT_SCREEN_ENCODING },
    },
  }
}

export function buildTrackPublishOptions(kind: DirectMediaTrackKind): TrackPublishOptions {
  if (kind === 'screen') {
    return {
      source: Track.Source.ScreenShare,
      simulcast: false,
      degradationPreference: 'maintain-resolution',
      videoEncoding: { ...LIVEKIT_SCREEN_ENCODING },
    }
  }
  if (kind === 'camera') {
    return {
      source: Track.Source.Camera,
      simulcast: true,
      backupCodec: true,
      degradationPreference: 'maintain-framerate',
      videoEncoding: { ...LIVEKIT_CAMERA_ENCODING },
    }
  }
  return {
    source: Track.Source.Microphone,
    dtx: true,
    red: true,
  }
}

/* ------------------------------------------------------------------ */
/* LiveKitMediaTransport 主实现                                          */
/* ------------------------------------------------------------------ */

export class LiveKitMediaTransport {
  readonly transportMode = 'livekit' as const
  readonly remoteControl: RemoteControlChannel
  readonly pointer: ScreenPointerChannel
  readonly annotation: ScreenAnnotationChannel

  private room: LiveKitRoomLike | null = null
  private connected = false
  private closed = false
  private connecting = false
  private connectTokenSeq = 0
  private screenPreset: DirectMediaScreenPreset = 'detail'
  private readonly desiredTracks = new Map<DirectMediaTrackKind, MediaStreamTrack>()
  private readonly publishedTracks = new Map<DirectMediaTrackKind, { track: MediaStreamTrack; pub: LocalTrackPublication }>()
  private readonly remoteTracks = new Map<DirectMediaTrackKind, MediaStreamTrack>()
  private readonly remoteStreams = new Map<DirectMediaTrackKind, MediaStream>()
  private statsTimer: ReturnType<typeof setInterval> | undefined
  private previousStats: LiveKitStatsSnapshot | null = null
  private publishQueue: Promise<void> = Promise.resolve()

  private _status: DirectMediaConnectionStatus = 'connecting'
  private _quality: DirectMediaQuality = { level: 'good', rttMs: null, lossPct: null, fps: null }
  private _diagnostics: DirectMediaDiagnostics = {
    ...emptyDiagnostics(),
    transportMode: 'livekit',
    roomState: 'connecting',
    protocol: null,
    resolution: null,
    bitrateKbps: null,
    rttMs: null,
    lossPct: null,
    fps: null,
    failureReason: null,
  }

  private readonly onConnected = () => {
    if (this.closed) return
    this.connected = true
    this.setFailureReason(undefined)
    this.patchDiagnostics({
      phase: 'connected',
      roomState: 'connected',
      iceState: 'connected',
      failureReason: null,
    })
    this.setStatus('connected')
    this.startStats()
    void this.syncAllPublishedTracks()
    this.reconcileRemoteParticipants()
  }

  private readonly onReconnecting = () => {
    if (this.closed) return
    this.setFailureReason(undefined)
    this.patchDiagnostics({
      roomState: 'reconnecting',
      iceState: 'disconnected',
      failureReason: null,
    })
    this.setStatus('reconnecting')
  }

  private readonly onReconnected = () => {
    if (this.closed) return
    this.connected = true
    this.setFailureReason(undefined)
    this.patchDiagnostics({
      phase: 'connected',
      roomState: 'connected',
      iceState: 'connected',
      failureReason: null,
    })
    this.setStatus('connected')
    this.startStats()
    void this.syncAllPublishedTracks()
    void this.collectStats()
  }

  private readonly onDisconnected = (reason?: DisconnectReason) => {
    this.connected = false
    this.stopStats()
    this.publishedTracks.clear()
    if (this.closed) return
    const text = clampDirectMediaConnectionError(describeDisconnectReason(reason))
    this.setFailureReason(text)
    this.patchDiagnostics({
      phase: 'failed',
      roomState: 'disconnected',
      iceState: 'disconnected',
      failureReason: text ?? null,
    })
    this.setStatus('failed')
    this.clearRemoteStreams()
  }

  private readonly onTrackSubscribed = (
    track: RemoteTrack,
    publication: RemoteTrackPublication,
    participant: RemoteParticipant,
  ) => {
    if (this.closed || participant?.identity === this.options.myMemberId) return
    const kind = trackKindFromSource(publication?.source ?? track?.source, track?.kind)
    if (!kind || !track?.mediaStreamTrack) return
    this.remoteTracks.set(kind, track.mediaStreamTrack)
    this.emitRemoteStreams()
  }

  private readonly onTrackUnsubscribed = (
    track: RemoteTrack,
    publication: RemoteTrackPublication,
    participant: RemoteParticipant,
  ) => {
    if (this.closed || participant?.identity === this.options.myMemberId) return
    const kind = trackKindFromSource(publication?.source ?? track?.source, track?.kind)
    if (!kind) return
    if (this.remoteTracks.get(kind) === track?.mediaStreamTrack || !track?.mediaStreamTrack) {
      this.remoteTracks.delete(kind)
      this.emitRemoteStreams()
    }
  }

  private readonly onParticipantDisconnected = (participant: RemoteParticipant) => {
    if (this.closed || participant?.identity === this.options.myMemberId) return
    this.reconcileRemoteParticipants()
  }

  private readonly onConnectionQualityChanged = (quality: ConnectionQuality, participant: { identity?: string }) => {
    if (this.closed) return
    if (participant?.identity && participant.identity !== this.options.myMemberId) return
    const mapped = mapConnectionQuality(quality)
    if (!mapped || mapped === this._quality.level) return
    this._quality = { ...this._quality, level: mapped }
    this.options.onQuality?.(this._quality)
  }

  private readonly onDataReceived = (
    payload: Uint8Array,
    participant?: RemoteParticipant,
    _kind?: unknown,
    topic?: string,
  ) => {
    if (this.closed) return
    const identity = participant?.identity ?? ''
    if (topic === POINTER_TOPIC) {
      this.pointer.handleIncoming(payload, topic, identity)
      return
    }
    if (topic === ANNOTATE_TOPIC) {
      this.annotation.handleIncoming(payload, topic, identity)
      return
    }
    this.remoteControl.handleIncoming(payload, topic, identity)
  }

  constructor(private readonly options: LiveKitMediaTransportOptions) {
    const publishBytes = async (payload: Uint8Array, reliable: boolean, topic: string) => {
      if (this.closed || !this.room || !this.connected) return
      await this.room.localParticipant.publishData(payload, { reliable, topic })
    }
    this.remoteControl = new RemoteControlChannel(publishBytes)
    this.pointer = new ScreenPointerChannel(publishBytes)
    this.annotation = new ScreenAnnotationChannel(publishBytes)
    void this.connect()
  }

  get status(): DirectMediaConnectionStatus {
    return this._status
  }

  get quality(): DirectMediaQuality {
    return this._quality
  }

  get diagnostics(): DirectMediaDiagnostics {
    return this._diagnostics
  }

  hasSender(kind: DirectMediaTrackKind): boolean {
    return this.publishedTracks.has(kind) || this.desiredTracks.has(kind)
  }

  async setLocalTrack(kind: DirectMediaTrackKind, track: MediaStreamTrack | null): Promise<void> {
    if (this.closed) return
    if (track) {
      applyTrackContentHint(track, kind)
      this.desiredTracks.set(kind, track)
    } else {
      this.desiredTracks.delete(kind)
    }
    return this.enqueuePublish(() => this.applyTrack(kind))
  }

  async replaceTrack(kind: DirectMediaTrackKind, track: MediaStreamTrack | null): Promise<boolean> {
    if (this.closed) return false
    if (track) {
      applyTrackContentHint(track, kind, kind === 'screen' ? SCREEN_PRESET_CONFIG[this.screenPreset].contentHint : undefined)
      this.desiredTracks.set(kind, track)
    } else {
      this.desiredTracks.delete(kind)
    }
    await this.enqueuePublish(() => this.applyTrack(kind))
    return true
  }

  getScreenPreset(): DirectMediaScreenPreset {
    return this.screenPreset
  }

  /** 原地热切换共享屏幕画质档位（文档清晰 vs 视频流畅），不断流。 */
  async setScreenPreset(preset: DirectMediaScreenPreset): Promise<boolean> {
    this.screenPreset = preset
    const published = this.publishedTracks.get('screen')
    const track = published?.track ?? this.desiredTracks.get('screen') ?? null
    const sender = (published?.pub?.track as { sender?: RTCRtpSender } | undefined)?.sender
    return applyScreenSharePreset(track, sender, preset)
  }

  retry(): boolean {
    if (this.closed) return false
    this.setFailureReason(undefined)
    this.patchDiagnostics({
      phase: 'signaling',
      roomState: 'reconnecting',
      failureReason: null,
    })
    this.setStatus('reconnecting')
    void this.connect(true)
    return true
  }

  scheduleIceRestart(_immediate = false): boolean {
    if (this.closed) return false
    if (this.connected && this.room?.state === 'connected') return true
    return this.retry()
  }

  async collectStats(): Promise<DirectMediaQuality> {
    if (this.closed || !this.room) return this._quality
    try {
      const reports: Array<{ forEach(cb: (entry: StatEntry) => void): void }> = []
      const pcManager = this.room.engine?.pcManager
      const pcs = [pcManager?.subscriber?.pc, pcManager?.publisher?.pc].filter(
        (pc, idx, arr): pc is RTCPeerConnection => !!pc && typeof pc.getStats === 'function' && arr.indexOf(pc) === idx,
      )
      for (const pc of pcs) {
        const rep = await pc.getStats()
        reports.push(rep as unknown as { forEach(cb: (entry: StatEntry) => void): void })
      }
      if (!reports.length) return this._quality

      const telemetry = extractLiveKitTelemetry(reports, this.previousStats)
      this.previousStats = telemetry.snapshot
      this._quality = telemetry.quality
      this.options.onQuality?.(telemetry.quality)
      this.patchDiagnostics({
        transportMode: 'livekit',
        roomState: this.room.state || (this.connected ? 'connected' : 'connecting'),
        protocol: telemetry.protocol,
        resolution: telemetry.resolution,
        fps: telemetry.fps,
        bitrateKbps: telemetry.bitrateKbps,
        rttMs: telemetry.rttMs,
        lossPct: telemetry.lossPct,
      })
    } catch {
      /* 单次统计采集异常不影响通话 */
    }
    return this._quality
  }

  close(_sendBye = false): void {
    if (this.closed) return
    this.closed = true
    this.connectTokenSeq += 1
    this.connected = false
    this.stopStats()
    this.remoteControl.dispose()
    this.pointer.dispose()
    this.annotation.dispose()
    const current = this.room
    this.room = null
    if (current) {
      this.unbindRoom(current)
      void current.disconnect(false).catch(() => undefined)
    }
    this.desiredTracks.clear()
    this.publishedTracks.clear()
    this.clearRemoteStreams()
    this.setFailureReason(undefined)
    this._status = 'idle'
  }

  /* ================= 内部实现 ================= */

  private async connect(isRetry = false): Promise<void> {
    if (this.closed) return
    if (this.connecting && !isRetry) return
    const seq = ++this.connectTokenSeq
    this.connecting = true
    this.stopStats()
    this.previousStats = null

    if (this.room) {
      const previous = this.room
      this.room = null
      this.connected = false
      this.publishedTracks.clear()
      this.unbindRoom(previous)
      await previous.disconnect(false).catch(() => undefined)
    }

    try {
      const tokenInfo = await this.options.fetchToken()
      if (this.closed || seq !== this.connectTokenSeq) return

      const roomOptions = buildLiveKitRoomOptions()
      const room = this.options.createRoom ? this.options.createRoom(roomOptions) : (new Room(roomOptions) as unknown as LiveKitRoomLike)
      if (this.closed || seq !== this.connectTokenSeq) {
        void room.disconnect(false).catch(() => undefined)
        return
      }

      this.room = room
      this.bindRoom(room)
      this.patchDiagnostics({
        transportMode: 'livekit',
        roomState: isRetry ? 'reconnecting' : 'connecting',
        failureReason: null,
      })

      await room.connect(tokenInfo.url, tokenInfo.token)
      if (this.closed || seq !== this.connectTokenSeq || this.room !== room) {
        void room.disconnect(false).catch(() => undefined)
        return
      }
      this.onConnected()
    } catch (error) {
      if (this.closed || seq !== this.connectTokenSeq) return
      const rawMessage = error instanceof Error ? error.message : String(error ?? '')
      const readable = clampDirectMediaConnectionError(
        rawMessage ? `LiveKit 连接失败：${rawMessage}` : 'LiveKit 媒体连接失败，请点击重试连接',
      )
      this.setFailureReason(readable)
      this.patchDiagnostics({
        phase: 'failed',
        roomState: 'disconnected',
        failureReason: readable ?? null,
      })
      this.setStatus('failed')
      this.options.onError?.(error)
    } finally {
      if (seq === this.connectTokenSeq) this.connecting = false
    }
  }

  private bindRoom(room: LiveKitRoomLike): void {
    room.on(RoomEvent.Connected, this.onConnected)
    room.on(RoomEvent.Reconnecting, this.onReconnecting)
    room.on(RoomEvent.SignalReconnecting, this.onReconnecting)
    room.on(RoomEvent.Reconnected, this.onReconnected)
    room.on(RoomEvent.Disconnected, this.onDisconnected)
    room.on(RoomEvent.TrackSubscribed, this.onTrackSubscribed)
    room.on(RoomEvent.TrackUnsubscribed, this.onTrackUnsubscribed)
    room.on(RoomEvent.ParticipantDisconnected, this.onParticipantDisconnected)
    room.on(RoomEvent.ConnectionQualityChanged, this.onConnectionQualityChanged)
    room.on(RoomEvent.DataReceived, this.onDataReceived)
  }

  private unbindRoom(room: LiveKitRoomLike): void {
    room.off(RoomEvent.Connected, this.onConnected)
    room.off(RoomEvent.Reconnecting, this.onReconnecting)
    room.off(RoomEvent.SignalReconnecting, this.onReconnecting)
    room.off(RoomEvent.Reconnected, this.onReconnected)
    room.off(RoomEvent.Disconnected, this.onDisconnected)
    room.off(RoomEvent.TrackSubscribed, this.onTrackSubscribed)
    room.off(RoomEvent.TrackUnsubscribed, this.onTrackUnsubscribed)
    room.off(RoomEvent.ParticipantDisconnected, this.onParticipantDisconnected)
    room.off(RoomEvent.ConnectionQualityChanged, this.onConnectionQualityChanged)
    room.off(RoomEvent.DataReceived, this.onDataReceived)
  }

  private enqueuePublish(task: () => Promise<void>): Promise<void> {
    const next = this.publishQueue.then(task, task)
    this.publishQueue = next.catch(() => undefined)
    return next
  }

  private async syncAllPublishedTracks(): Promise<void> {
    await this.enqueuePublish(async () => {
      for (const kind of ['camera', 'screen', 'audio'] as const) {
        await this.applyTrack(kind)
      }
    })
  }

  private async applyTrack(kind: DirectMediaTrackKind): Promise<void> {
    if (this.closed || !this.room || !this.connected) return
    const desired = this.desiredTracks.get(kind) ?? null
    const existing = this.publishedTracks.get(kind)

    if (!desired) {
      if (existing) {
        this.publishedTracks.delete(kind)
        try {
          await this.room.localParticipant.unpublishTrack(existing.track, false)
        } catch (error) {
          this.options.onError?.(error)
        }
      }
      return
    }

    if (existing && existing.track === desired) return

    // 热切换同类设备轨（如换摄像头/换麦）：优先走底层 replaceTrack 避免重协商。
    if (existing && existing.pub?.track && typeof existing.pub.track.replaceTrack === 'function') {
      applyTrackContentHint(
        desired,
        kind,
        kind === 'screen' ? SCREEN_PRESET_CONFIG[this.screenPreset].contentHint : undefined,
      )
      try {
        await existing.pub.track.replaceTrack(desired)
        this.publishedTracks.set(kind, { track: desired, pub: existing.pub })
        if (kind === 'screen') await this.enforceScreenSenderPreset(desired, existing.pub)
        return
      } catch {
        // replaceTrack 失败时降级为 unpublish + 重新 publish
      }
    }

    if (existing) {
      this.publishedTracks.delete(kind)
      await this.room.localParticipant.unpublishTrack(existing.track, false).catch(() => undefined)
    }

    applyTrackContentHint(
      desired,
      kind,
      kind === 'screen' ? SCREEN_PRESET_CONFIG[this.screenPreset].contentHint : undefined,
    )
    const publishOptions = buildTrackPublishOptions(kind)
    if (kind === 'screen') {
      const cfg = SCREEN_PRESET_CONFIG[this.screenPreset]
      publishOptions.degradationPreference = cfg.degradationPreference
      publishOptions.videoEncoding = { ...LIVEKIT_SCREEN_ENCODING, maxFramerate: cfg.maxFramerate }
    }
    try {
      const pub = await this.room.localParticipant.publishTrack(desired, publishOptions)
      if (this.closed || this.desiredTracks.get(kind) !== desired) {
        await this.room?.localParticipant.unpublishTrack(desired, false).catch(() => undefined)
        return
      }
      this.publishedTracks.set(kind, { track: desired, pub })
      if (kind === 'screen') await this.enforceScreenSenderPreset(desired, pub)
    } catch (error) {
      this.options.onError?.(error)
    }
  }

  /** 双重保障：在底层 RTCRtpSender 上按当前画质档位写入 degradationPreference 与 maxFramerate。 */
  private async enforceScreenSenderPreset(
    track: MediaStreamTrack,
    pub: LocalTrackPublication | undefined,
  ): Promise<void> {
    const sender = (pub?.track as { sender?: RTCRtpSender } | undefined)?.sender
    await applyScreenSharePreset(track, sender, this.screenPreset)
  }

  private reconcileRemoteParticipants(): void {
    if (!this.room) return
    const next = new Map<DirectMediaTrackKind, MediaStreamTrack>()
    for (const participant of this.room.remoteParticipants.values()) {
      if (participant.identity === this.options.myMemberId) continue
      const pubs = participant.trackPublications?.values?.()
      if (!pubs) continue
      for (const pub of pubs) {
        if (!pub.isSubscribed || !pub.track?.mediaStreamTrack) continue
        const kind = trackKindFromSource(pub.source ?? pub.track.source, pub.track.kind)
        if (kind) next.set(kind, pub.track.mediaStreamTrack)
      }
    }
    this.remoteTracks.clear()
    for (const [k, v] of next) this.remoteTracks.set(k, v)
    this.emitRemoteStreams()
  }

  private emitRemoteStreams(): void {
    const next = new Map<DirectMediaTrackKind, MediaStream>()
    for (const [kind, track] of this.remoteTracks) {
      const existing = this.remoteStreams.get(kind)
      const same = existing?.getTracks()[0] === track
      next.set(kind, same && existing ? existing : this.createStream([track]))
    }
    const changed =
      next.size !== this.remoteStreams.size ||
      [...next.entries()].some(([kind, stream]) => this.remoteStreams.get(kind) !== stream)
    this.remoteStreams.clear()
    for (const [kind, stream] of next) this.remoteStreams.set(kind, stream)
    if (changed) this.options.onRemoteStreams?.(Object.fromEntries(next))
  }

  private clearRemoteStreams(): void {
    this.remoteTracks.clear()
    const hadAny = this.remoteStreams.size > 0
    this.remoteStreams.clear()
    if (hadAny) this.options.onRemoteStreams?.({})
  }

  private createStream(tracks: MediaStreamTrack[]): MediaStream {
    return this.options.createStream ? this.options.createStream(tracks) : new MediaStream(tracks)
  }

  private startStats(): void {
    if (this.statsTimer !== undefined || this.closed) return
    this.statsTimer = setInterval(() => void this.collectStats(), this.options.statsIntervalMs ?? 2_000)
  }

  private stopStats(): void {
    if (this.statsTimer !== undefined) clearInterval(this.statsTimer)
    this.statsTimer = undefined
  }

  private setStatus(status: DirectMediaConnectionStatus): void {
    if (this._status === status) return
    this._status = status
    this.options.onStatus?.(status)
  }

  private setFailureReason(reason: string | undefined): void {
    this.options.onFailureReason?.(reason)
  }

  private patchDiagnostics(patch: Partial<DirectMediaDiagnostics>): void {
    const current = this._diagnostics
    const changed = (Object.keys(patch) as Array<keyof DirectMediaDiagnostics>).some((key) => current[key] !== patch[key])
    if (!changed) return
    this._diagnostics = { ...current, ...patch }
    this.options.onDiagnostics?.(this._diagnostics)
  }
}
