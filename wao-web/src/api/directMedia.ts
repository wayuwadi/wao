import { http, type ApiResponse } from './http'
import type { DirectMediaTransportMode } from '@/types/directMedia'

/** 双人私聊媒体信令（服务端内存态，复用 /api/conversations/events SSE 推送 `direct-media`）。 */

export interface DirectMediaParticipant {
  memberId: string
  sessionId: string
  cameraOn: boolean
  screenOn: boolean
  audioOn: boolean
  watching: boolean
  updatedAt: string | number | null
}

export interface DirectMediaIceServer {
  urls: string | string[]
  username?: string
  credential?: string
}

export interface DirectMediaState {
  roomId: string
  participants: DirectMediaParticipant[]
  iceServers: DirectMediaIceServer[]
  /** 接收方信令信箱游标；开启/观看时记下，用于补拉 SSE 不可达时错过的信令。 */
  signalCursor?: number
  /** 当前生效的媒体传输架构：`livekit`（SFU）或 `p2p`（默认回退）。 */
  transportMode?: DirectMediaTransportMode
  /** 当前活跃通话唯一 ID（direct-call-v1）；无活跃通话为 null。 */
  callId?: string | null
  /** 当前活跃通话开始时间戳（epoch ms）；无活跃通话为 null。 */
  startedAt?: number | null
}

export interface LiveKitTokenResponse {
  url: string
  token: string
  roomName: string
  identity: string
  expiresAt: number
}

export interface DirectMediaPresenceRequest {
  sessionId: string
  cameraOn: boolean
  screenOn: boolean
  audioOn: boolean
  watching: boolean
  forceTakeoverScreen?: boolean
}

export type DirectMediaSignalKind = 'offer' | 'answer' | 'ice' | 'reaction' | 'bye'

export interface DirectMediaSignalRequest {
  fromSessionId: string
  toMemberId: string
  toSessionId?: string
  kind: DirectMediaSignalKind
  payload: Record<string, unknown>
}

export interface DirectMediaSignalEnvelope {
  fromMemberId: string
  fromSessionId: string
  toMemberId: string
  toSessionId: string
  kind: DirectMediaSignalKind
  payload: Record<string, unknown>
  /** 服务端信箱序号：SSE 与补拉双通道去重。 */
  seq?: number
}

export interface DirectMediaTakeover {
  memberId: string
  oldSessionId: string
  newSessionId: string
  seq?: number
}

export interface DirectMediaInbox {
  cursor: number
  events: DirectMediaEvent[]
  state: DirectMediaState | null
}

export type DirectMediaEvent =
  | { roomId: string; event: 'state'; data: DirectMediaState }
  | { roomId: string; event: 'signal'; data: DirectMediaSignalEnvelope }
  | { roomId: string; event: 'takeover'; data: DirectMediaTakeover }

const base = (roomId: string) => `/api/conversations/${encodeURIComponent(roomId)}/media`
const SIGNAL_KINDS = new Set<DirectMediaSignalKind>(['offer', 'answer', 'ice', 'reaction', 'bye'])

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

export function normalizeParticipant(value: unknown): DirectMediaParticipant | null {
  const raw = record(value)
  if (!raw) return null
  const memberId = text(raw.memberId)
  if (!memberId) return null
  const updatedAt = raw.updatedAt
  return {
    memberId,
    sessionId: text(raw.sessionId),
    cameraOn: raw.cameraOn === true,
    screenOn: raw.screenOn === true,
    audioOn: raw.audioOn === true,
    watching: raw.watching === true,
    updatedAt: typeof updatedAt === 'string' || typeof updatedAt === 'number' ? updatedAt : null,
  }
}

export function normalizeIceServers(value: unknown): DirectMediaIceServer[] {
  if (!Array.isArray(value)) return []
  const servers: DirectMediaIceServer[] = []
  for (const item of value) {
    const raw = record(item)
    if (!raw) continue
    const urls = Array.isArray(raw.urls)
      ? raw.urls.filter((url): url is string => typeof url === 'string' && !!url.trim())
      : text(raw.urls)
    if (!urls || (Array.isArray(urls) && !urls.length)) continue
    const server: DirectMediaIceServer = { urls }
    if (text(raw.username)) server.username = text(raw.username)
    if (text(raw.credential)) server.credential = text(raw.credential)
    servers.push(server)
  }
  return servers
}

export function normalizeDirectMediaState(value: unknown, fallbackRoomId = ''): DirectMediaState {
  const raw = record(value) ?? {}
  const participants = Array.isArray(raw.participants)
    ? raw.participants.map(normalizeParticipant).filter((item): item is DirectMediaParticipant => !!item)
    : []
  const cursor = seqOf(raw.signalCursor)
  const mode = raw.transportMode === 'livekit' ? 'livekit' : raw.transportMode === 'p2p' ? 'p2p' : undefined
  const callIdText = text(raw.callId)
  const callId = callIdText ? callIdText : null
  const startedAt =
    typeof raw.startedAt === 'number' && Number.isFinite(raw.startedAt) && raw.startedAt > 0
      ? raw.startedAt
      : null
  return {
    roomId: text(raw.roomId) || fallbackRoomId,
    participants,
    iceServers: normalizeIceServers(raw.iceServers),
    ...(cursor !== undefined ? { signalCursor: cursor } : {}),
    ...(mode !== undefined ? { transportMode: mode } : {}),
    callId,
    startedAt,
  }
}

function seqOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

/** 解析 SSE `direct-media` 事件；任何畸形载荷都返回 null，不影响其他事件分发。 */
export function parseDirectMediaEvent(value: unknown): DirectMediaEvent | null {
  let parsed: unknown = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      return null
    }
  }
  const raw = record(parsed)
  if (!raw) return null
  const roomId = text(raw.roomId)
  const data = record(raw.data)
  if (!roomId || !data) return null
  if (raw.event === 'state') {
    return { roomId, event: 'state', data: normalizeDirectMediaState(data, roomId) }
  }
  if (raw.event === 'signal') {
    const kind = data.kind as DirectMediaSignalKind
    if (!SIGNAL_KINDS.has(kind)) return null
    const fromSessionId = text(data.fromSessionId)
    if (!fromSessionId) return null
    const seq = seqOf(data.seq)
    return {
      roomId,
      event: 'signal',
      data: {
        fromMemberId: text(data.fromMemberId),
        fromSessionId,
        toMemberId: text(data.toMemberId),
        toSessionId: text(data.toSessionId),
        kind,
        payload: record(data.payload) ?? {},
        ...(seq !== undefined ? { seq } : {}),
      },
    }
  }
  if (raw.event === 'takeover') {
    const oldSessionId = text(data.oldSessionId)
    if (!oldSessionId) return null
    const seq = seqOf(data.seq)
    return {
      roomId,
      event: 'takeover',
      data: {
        memberId: text(data.memberId),
        oldSessionId,
        newSessionId: text(data.newSessionId),
        ...(seq !== undefined ? { seq } : {}),
      },
    }
  }
  return null
}

export async function readDirectMediaState(roomId: string): Promise<DirectMediaState> {
  const response = await http.get<ApiResponse<DirectMediaState>>(`${base(roomId)}/state`)
  return normalizeDirectMediaState(response.data.data, roomId)
}

export async function reportDirectMediaPresence(
  roomId: string,
  body: DirectMediaPresenceRequest,
): Promise<DirectMediaState | null> {
  const response = await http.post<ApiResponse<DirectMediaState | null>>(`${base(roomId)}/presence`, body)
  const value = response.data?.data
  return value ? normalizeDirectMediaState(value, roomId) : null
}

export async function sendDirectMediaSignal(roomId: string, body: DirectMediaSignalRequest): Promise<void> {
  await http.post<ApiResponse<null>>(`${base(roomId)}/signal`, body)
}

/** 申请当前双人私聊的短期 LiveKit SFU AccessToken（HS256 JWT）。 */
export async function requestLiveKitToken(roomId: string): Promise<LiveKitTokenResponse> {
  const response = await http.post<ApiResponse<unknown>>(`${base(roomId)}/livekit-token`)
  const raw = record(response.data?.data) ?? {}
  const url = text(raw.url)
  const token = text(raw.token)
  const roomName = text(raw.roomName)
  const identity = text(raw.identity)
  const expiresAt = typeof raw.expiresAt === 'number' && Number.isFinite(raw.expiresAt) ? raw.expiresAt : 0
  if (!url || !token) {
    throw new Error('LiveKit 令牌响应不完整')
  }
  return { url, token, roomName, identity, expiresAt }
}

/**
 * 补拉信令信箱：Mac 原生协议与缓冲代理收不到 SSE 时，仅在开启/观看期间轮询。
 * 返回的事件与 SSE `direct-media` 同构，由调用方按 seq 去重。
 */
export async function readDirectMediaSignals(roomId: string, after: number): Promise<DirectMediaInbox> {
  const response = await http.get<ApiResponse<unknown>>(`${base(roomId)}/signals`, { params: { after } })
  const raw = record(response.data?.data) ?? {}
  const events = Array.isArray(raw.events)
    ? raw.events.map((item) => parseDirectMediaEvent(item)).filter((item): item is DirectMediaEvent => !!item)
    : []
  const cursor = seqOf(raw.cursor) ?? after
  const state = record(raw.state) ? normalizeDirectMediaState(raw.state, roomId) : null
  return { cursor, events, state }
}

/** 取事件的信箱序号；state 事件与旧服务端没有序号。 */
export function directMediaEventSeq(event: DirectMediaEvent): number | undefined {
  return event.event === 'state' ? undefined : event.data.seq
}

/** 关窗 / 刷新时的最后一次下线上报：keepalive 保证页面卸载后请求仍能送达。 */
export function sendDirectMediaOfflineKeepalive(roomId: string, sessionId: string): void {
  const body: DirectMediaPresenceRequest = {
    sessionId,
    cameraOn: false,
    screenOn: false,
    audioOn: false,
    watching: false,
  }
  const serialized = JSON.stringify(body)
  if (typeof fetch === 'function') {
    try {
      void fetch(`${base(roomId)}/presence`, {
        method: 'POST',
        credentials: 'include',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: serialized,
      }).catch(() => undefined)
      return
    } catch {
      /* 同步异常时回落到 sendBeacon。 */
    }
  }
  if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    try {
      navigator.sendBeacon(`${base(roomId)}/presence`, new Blob([serialized], { type: 'application/json' }))
    } catch {
      /* 页面卸载阶段忽略信标异常，服务端 30 秒心跳超时兜底。 */
    }
  }
}

/** 服务端以 HTTP 409 表示对方正在共享屏幕，需要用户确认后携带 forceTakeoverScreen 重发。 */
export function isScreenShareConflict(error: unknown): boolean {
  const status =
    (error as { status?: number })?.status ?? (error as { response?: { status?: number } })?.response?.status
  return status === 409
}

// SSE 事件总线：conversations store 负责连接，directMedia store 订阅，二者互不耦合。
type DirectMediaListener = (event: DirectMediaEvent) => void
const listeners = new Set<DirectMediaListener>()

export function subscribeDirectMediaEvents(listener: DirectMediaListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function dispatchDirectMediaEvent(event: DirectMediaEvent): void {
  for (const listener of [...listeners]) {
    try {
      listener(event)
    } catch {
      /* 单个订阅者异常不影响其他订阅者。 */
    }
  }
}
