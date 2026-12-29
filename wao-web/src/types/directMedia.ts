/**
 * 双人私聊伴随摄像头与共享屏幕的跨端共享类型。
 *
 * - `DirectMediaTrackKind`：同一条 RTCPeerConnection 上并发的三类轨道。
 * - `WaoDirectMediaBridge`：Mac 桌面端（wao-client）按需注入的 `window.waoDirectMedia`，
 *   浏览器中不存在时自动回退标准 `getDisplayMedia()`。
 */

export type DirectMediaTrackKind = 'camera' | 'screen' | 'audio'

export const DIRECT_MEDIA_TRACK_KINDS: readonly DirectMediaTrackKind[] = ['camera', 'screen', 'audio']

export type DirectMediaReaction = '👍' | '❤️' | '😂' | '🎉'

export const DIRECT_MEDIA_REACTIONS: readonly DirectMediaReaction[] = ['👍', '❤️', '😂', '🎉']

export type DirectMediaPrivacyKind = 'camera' | 'screen'

export type DirectMediaSystemStopReason = 'sleep' | 'lock' | 'window-close' | 'logout'

export interface DirectMediaCapabilities {
  nativeScreenCapture: boolean
  cameraPermission?: string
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
