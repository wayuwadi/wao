/**
 * Mac 原生媒体桥接（`window.waoDirectMedia`）的安全访问层。
 *
 * 浏览器与旧版 Mac 客户端没有注入桥接时全部方法安全降级：
 * - `detectNativeScreenCapture()` 返回 false → 走标准 getDisplayMedia；
 * - `openPrivacySettings()` 返回 false → 界面只展示文字指引。
 */
import type {
  DirectMediaCapabilities,
  DirectMediaPrivacyKind,
  DirectMediaScreenSource,
  DirectMediaSystemStopReason,
  WaoDirectMediaBridge,
} from '@/types/directMedia'
import { FrameCanvasBridge, NATIVE_SCREEN_FPS, NATIVE_SCREEN_MAX, type FrameCanvasBridgeOptions } from '@/utils/directMediaEngine'

export function getDirectMediaBridge(): Partial<WaoDirectMediaBridge> | null {
  if (typeof window === 'undefined') return null
  const bridge = window.waoDirectMedia
  return bridge && typeof bridge === 'object' ? bridge : null
}

export async function readDirectMediaCapabilities(): Promise<DirectMediaCapabilities> {
  const bridge = getDirectMediaBridge()
  if (!bridge || typeof bridge.getCapabilities !== 'function') return { nativeScreenCapture: false }
  try {
    const caps = await bridge.getCapabilities()
    return {
      nativeScreenCapture: caps?.nativeScreenCapture === true,
      ...(caps?.cameraPermission ? { cameraPermission: caps.cameraPermission } : {}),
      ...(caps?.screenPermission ? { screenPermission: caps.screenPermission } : {}),
    }
  } catch {
    return { nativeScreenCapture: false }
  }
}

/** 原生选屏要求桥接声明能力且具备完整的列源 / 启停 / 帧回调方法。 */
export async function detectNativeScreenCapture(): Promise<boolean> {
  const bridge = getDirectMediaBridge()
  if (
    !bridge ||
    typeof bridge.listScreenSources !== 'function' ||
    typeof bridge.startScreenCapture !== 'function' ||
    typeof bridge.onScreenFrame !== 'function'
  ) {
    return false
  }
  return (await readDirectMediaCapabilities()).nativeScreenCapture
}

export async function listNativeScreenSources(): Promise<DirectMediaScreenSource[]> {
  const bridge = getDirectMediaBridge()
  if (!bridge || typeof bridge.listScreenSources !== 'function') return []
  const sources = await bridge.listScreenSources()
  if (!Array.isArray(sources)) return []
  return sources.filter(
    (source): source is DirectMediaScreenSource =>
      !!source && typeof source.id === 'string' && (source.kind === 'display' || source.kind === 'window'),
  )
}

export function canOpenPrivacySettings(): boolean {
  return typeof getDirectMediaBridge()?.openPrivacySettings === 'function'
}

export async function openPrivacySettings(kind: DirectMediaPrivacyKind): Promise<boolean> {
  const bridge = getDirectMediaBridge()
  if (!bridge || typeof bridge.openPrivacySettings !== 'function') return false
  try {
    await bridge.openPrivacySettings(kind)
    return true
  } catch {
    return false
  }
}

export function listenSystemStop(cb: (reason: DirectMediaSystemStopReason) => void): () => void {
  const bridge = getDirectMediaBridge()
  if (!bridge || typeof bridge.onSystemStopRequested !== 'function') return () => undefined
  try {
    const off = bridge.onSystemStopRequested(cb)
    return typeof off === 'function' ? off : () => undefined
  } catch {
    return () => undefined
  }
}

export interface NativeScreenCapture {
  captureId: string
  track: MediaStreamTrack
  bridge: FrameCanvasBridge
  stop: () => Promise<void>
}

/**
 * 启动原生采集并把 JPEG 帧画到离屏 canvas，输出可直接 addTrack 的 `screen` 轨。
 * stop() 幂等：解除帧回调、停止 canvas 轨并通知原生端释放 SCStream。
 */
export async function startNativeScreenCapture(
  source: DirectMediaScreenSource,
  options: FrameCanvasBridgeOptions = {},
): Promise<NativeScreenCapture> {
  const bridge = getDirectMediaBridge()
  if (!bridge || typeof bridge.startScreenCapture !== 'function' || typeof bridge.onScreenFrame !== 'function') {
    throw Object.assign(new Error('native capture unavailable'), { name: 'NotSupportedError' })
  }
  const fps = options.fps ?? NATIVE_SCREEN_FPS
  const handle = await bridge.startScreenCapture({
    sourceId: source.id,
    maxWidth: NATIVE_SCREEN_MAX.width,
    maxHeight: NATIVE_SCREEN_MAX.height,
    fps,
  })
  const frames = new FrameCanvasBridge({ ...options, fps })
  let track: MediaStreamTrack
  try {
    track = frames.start(handle.width || source.width, handle.height || source.height)
  } catch (error) {
    await bridge.stopScreenCapture?.(handle.captureId).catch(() => undefined)
    throw error
  }
  const off = bridge.onScreenFrame((frame) => {
    if (frame && frame.captureId === handle.captureId) frames.push(frame)
  })
  let stopped = false
  return {
    captureId: handle.captureId,
    track,
    bridge: frames,
    stop: async () => {
      if (stopped) return
      stopped = true
      try {
        if (typeof off === 'function') off()
      } catch {
        /* 原生端已解绑 */
      }
      frames.stop()
      try {
        await bridge.stopScreenCapture?.(handle.captureId)
      } catch {
        /* 原生端已停止 */
      }
    },
  }
}
