/**
 * 双人私聊伴随摄像头与共享屏幕的跨端共享类型。
 *
 * - `DirectMediaTrackKind`：同一条 RTCPeerConnection 上并发的三类轨道。
 * - `WaoDirectMediaBridge`：Mac 桌面端（wao-client）按需注入的 `window.waoDirectMedia`，
 *   浏览器中不存在时自动回退标准 `getDisplayMedia()`。
 */

export type DirectMediaTrackKind = 'camera' | 'screen' | 'audio'

export type DirectMediaTransportMode = 'livekit' | 'p2p'

/** 共享屏幕画质档位：文档清晰（默认，保分辨率 15fps） vs 视频流畅（保帧率 30fps）。 */
export type DirectMediaScreenPreset = 'detail' | 'motion'

/** LiveKit DataChannel 激光笔轻标注协议事件类型（wao.pointer.v1）。 */
export type DirectMediaPointerKind = 'move' | 'pulse' | 'clear'

export interface DirectMediaPointerPayload {
  v: 1
  kind: DirectMediaPointerKind
  x: number
  y: number
  senderName: string
  ts: number
}

export const DIRECT_MEDIA_TRACK_KINDS: readonly DirectMediaTrackKind[] = ['camera', 'screen', 'audio']

export type DirectMediaReaction = '👍' | '❤️' | '😂' | '🎉'

export const DIRECT_MEDIA_REACTIONS: readonly DirectMediaReaction[] = ['👍', '❤️', '😂', '🎉']

export type DirectMediaPrivacyKind = 'camera' | 'screen' | 'microphone'

export type DirectMediaSystemStopReason = 'sleep' | 'lock' | 'window-close' | 'logout'

export type DirectMediaPipSlot = 'main' | 'thumb'

export type DirectMediaPipScope = 'wao-only' | 'always-on-top'

export type DirectMediaPipConnectionState =
  | 'idle'
  | 'waiting-peer'
  | 'signaling'
  | 'ice'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'nat-failed'
  | 'failed'

export const DIRECT_MEDIA_CONNECTION_ERROR_MAX_BYTES = 512

export type DirectMediaPipAction =
  | 'dock'
  | 'dock-to-chat'
  | 'fullscreen'
  | 'open-fullscreen'
  | 'toggle-mic'
  | 'toggle-camera'
  | 'toggle-screen'
  | 'swap-focus'
  | 'swap-streams'
  | 'stop'
  | 'hangup'
  | 'toggle-minimize'
  | 'toggle-scope'
  | 'retry'
  | 'retry-connection'
  | 'watchdog-closed'

export interface DirectMediaPipState {
  visible: boolean
  title: string
  placeholder: string
  dockLabel: string
  stopLabel: string
  quality: DirectMediaQualityLevel
  mainSource: string
  thumbSource: string
  screenOn: boolean
  micOn: boolean
  cameraOn: boolean
  canFullscreen: boolean
  hasThumb: boolean
  mainMirrored: boolean
  thumbMirrored: boolean
  mainSwappable: boolean
  thumbSwappable?: boolean
  /** 单调递增正整数；每次 open / close 均先自增，防止陈旧 IPC 复活已关浮窗。 */
  epoch: number
  /** true = 1 行隐私微胶囊（隐藏画面 + 暂停原生帧推送，不断流）。 */
  minimized: boolean
  /** 默认 'wao-only'（仅 WAO 内显示），'always-on-top' 为跨应用桌面悬浮。 */
  scope: DirectMediaPipScope
  /** true = 显示柔和静音开口提醒。 */
  mutedSpeechHint?: boolean
  /** 无视频画面时的柔和头像首字（杜绝死黑块）。 */
  peerInitial?: string
  /** 连接阶段（与 Mac 端 DirectMediaPipConnectionState 白名单严格对齐），供原生浮窗展示连接态与重试入口。 */
  connectionState?: DirectMediaPipConnectionState
  /** 连接失败或 NAT 穿透受阻时的可读错误原因（UTF-8 上限 512 字节）；健康或重连态省略。 */
  connectionError?: string
}

export interface DirectMediaCapabilities {
  nativeScreenCapture: boolean
  nativeWindowFullscreen?: boolean
  nativeShareBorder?: boolean
  nativeFloatingPip?: boolean
  cameraPermission?: string
  /** Mac PR #359 起提供：granted / denied / prompt / restricted。 */
  microphonePermission?: string
  screenPermission?: string
}

export interface DirectMediaScreenSource {
  id: string
  kind: 'display' | 'window'
  title: string
  appName?: string
  width: number
  height: number
  thumbnailDataUrl?: string
}

export interface DirectMediaCaptureOptions {
  sourceId: string
  maxWidth?: number
  maxHeight?: number
  fps?: number
}

export interface DirectMediaCaptureHandle {
  captureId: string
  width: number
  height: number
}

export interface DirectMediaScreenFrame {
  captureId: string
  width: number
  height: number
  mime: 'image/jpeg'
  dataBase64: string
  ts: number
}

/** Mac 原生桥接契约（与 wao-client 严格对齐，所有方法均可能缺席或抛错）。 */
export interface WaoDirectMediaBridge {
  getCapabilities(): Promise<DirectMediaCapabilities>
  listScreenSources(): Promise<DirectMediaScreenSource[]>
  startScreenCapture(opts: DirectMediaCaptureOptions): Promise<DirectMediaCaptureHandle>
  onScreenFrame(cb: (frame: DirectMediaScreenFrame) => void): () => void
  stopScreenCapture(captureId?: string): Promise<void>
  openPrivacySettings(kind: DirectMediaPrivacyKind): Promise<void>
  onSystemStopRequested(cb: (reason: DirectMediaSystemStopReason) => void): () => void
  setWindowFullscreen?(fullscreen: boolean): Promise<boolean>
  onFullscreenChanged?(cb: (fullscreen: boolean) => void): () => void
  openFloatingPip?(state: DirectMediaPipState): Promise<boolean>
  updateFloatingPip?(state: DirectMediaPipState): Promise<boolean>
  pushFloatingPipFrame?(slot: DirectMediaPipSlot, dataBase64: string): Promise<void>
  closeFloatingPip?(epoch?: number): Promise<void>
  onFloatingPipAction?(cb: (action: DirectMediaPipAction) => void): () => void
}

declare global {
  interface Window {
    waoDirectMedia?: Partial<WaoDirectMediaBridge>
  }
}

/** 网络质量三档：3 格 / 2 格 / 1 格。 */
export type DirectMediaQualityLevel = 'good' | 'fair' | 'poor'

export interface DirectMediaQuality {
  level: DirectMediaQualityLevel
  rttMs: number | null
  lossPct: number | null
  fps: number | null
}

export type DirectMediaConnectionStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'failed'

/**
 * 面向界面的连接阶段：本地采集就绪与远端连接解耦。
 * waiting-peer：对方尚未观看；signaling：信令协商中；ice：ICE 穿透中；
 * nat-failed：NAT 穿透失败（需 TURN 中继）。
 */
export type DirectMediaLinkPhase =
  | 'idle'
  | 'waiting-peer'
  | 'signaling'
  | 'ice'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'nat-failed'
  | 'failed'

export function clampDirectMediaConnectionError(
  text: string | undefined,
  maxBytes = DIRECT_MEDIA_CONNECTION_ERROR_MAX_BYTES,
): string | undefined {
  const trimmed = text?.trim()
  if (!trimmed) return undefined
  const encoder = new TextEncoder()
  if (encoder.encode(trimmed).byteLength <= maxBytes) return trimmed
  let out = ''
  let bytes = 0
  for (const ch of trimmed) {
    const size = encoder.encode(ch).byteLength
    if (bytes + size > maxBytes) break
    out += ch
    bytes += size
  }
  return out || undefined
}

export function directMediaLinkError(phase: DirectMediaLinkPhase, reason?: string): string | undefined {
  if (phase === 'nat-failed') {
    return clampDirectMediaConnectionError(reason || 'NAT 穿透失败：当前网络受限或代理拦截，需中继服务 TURN')
  }
  if (phase === 'failed' || phase === 'disconnected') {
    return clampDirectMediaConnectionError(reason || '连接已中断')
  }
  return undefined
}

export interface DirectMediaPipTitleOptions {
  peerName: string
  screenOwner: 'me' | 'peer' | null
  screenOn: boolean
  cameraOn: boolean
  micOn: boolean
  explicitAudioOnly: boolean
}

/** 浮窗顶栏标题优先级（与 Mac 原生 PipTitleResolver 严格一致）：观看远端屏幕优先于本地摄像头/麦克风开启。 */
export function buildDirectMediaPipTitle(opts: DirectMediaPipTitleOptions): string {
  if (opts.screenOwner === 'peer') {
    const base = `正在查看${opts.peerName}的屏幕`
    if (opts.cameraOn) return `${base} · 摄像头已开启`
    if (opts.micOn) return `${base} · 麦克风已开启`
    return base
  }
  const parts: string[] = []
  if (opts.screenOn) parts.push('正在共享屏幕')
  if (opts.cameraOn) parts.push('摄像头已开启')
  if (opts.explicitAudioOnly && !parts.length) parts.push('语音通话中')
  if (opts.micOn && !parts.length) parts.push('麦克风已开启')
  if (!parts.length) parts.push(`正在观看${opts.peerName}`)
  return parts.join(' · ')
}

export type DirectMediaCandidateType = 'host' | 'srflx' | 'prflx' | 'relay'

export const DIRECT_MEDIA_CANDIDATE_TYPES: readonly DirectMediaCandidateType[] = ['host', 'srflx', 'prflx', 'relay']

/**
 * 连接诊断：区分「信令协商中 / ICE 穿透中 / 已连接 / NAT 穿透失败」，
 * 并统计双方候选类型，帮助判断是否需要 TURN 中继。
 */
export interface DirectMediaDiagnostics {
  phase: 'signaling' | 'ice' | 'connected' | 'failed'
  iceState: string
  signalingState: string
  localCandidates: Record<DirectMediaCandidateType, number>
  remoteCandidates: Record<DirectMediaCandidateType, number>
  stunConfigured: boolean
  turnConfigured: boolean
  /** 曾出现 ICE failed 或穿透超时（对称 NAT / CGNAT / 代理拦截 UDP）。 */
  iceFailed: boolean
  /** 选中候选对类型，如 `srflx ↔ relay`。 */
  selectedPair: string | null
  /** 当前传输架构：`livekit`（SFU）或 `p2p`。 */
  transportMode?: DirectMediaTransportMode
  /** LiveKit 房间连接态（connecting / connected / reconnecting / disconnected）。 */
  roomState?: string
  /** 实时媒体传输协议（UDP / TCP / TLS 443）。 */
  protocol?: string | null
  /** 当前视频/共享分辨率（如 `1920×1080`）。 */
  resolution?: string | null
  /** 当前实时码率（kbps）。 */
  bitrateKbps?: number | null
  /** 当前往返时延（ms）。 */
  rttMs?: number | null
  /** 当前丢包率（%）。 */
  lossPct?: number | null
  /** 当前帧率（fps）。 */
  fps?: number | null
  /** LiveKit 断连或建连失败原因（UTF-8 <= 512 字节）。 */
  failureReason?: string | null
}

export function emptyCandidateCounts(): Record<DirectMediaCandidateType, number> {
  return { host: 0, srflx: 0, prflx: 0, relay: 0 }
}

export function emptyDiagnostics(): DirectMediaDiagnostics {
  return {
    phase: 'signaling',
    iceState: 'new',
    signalingState: 'stable',
    localCandidates: emptyCandidateCounts(),
    remoteCandidates: emptyCandidateCounts(),
    stunConfigured: false,
    turnConfigured: false,
    iceFailed: false,
    selectedPair: null,
  }
}
