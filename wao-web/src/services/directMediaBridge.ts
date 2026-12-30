/**
 * Mac 原生媒体桥接（`window.waoDirectMedia`）的安全访问层。
 *
 * 浏览器与旧版 Mac 客户端没有注入桥接时全部方法安全降级：
 * - `detectNativeScreenCapture()` 返回 false → 走标准 getDisplayMedia；
 * - `openPrivacySettings()` 返回 false → 界面只展示文字指引。
 */
import type {
  DirectMediaCapabilities,
  DirectMediaCaptureHandle,
  DirectMediaPipAction,
  DirectMediaPipSlot,
  DirectMediaPipState,
  DirectMediaPrivacyKind,
  DirectMediaScreenFrame,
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
  if (!bridge || typeof bridge.getCapabilities !== 'function') {
    return {
      nativeScreenCapture: false,
      nativeWindowFullscreen: false,
      nativeShareBorder: false,
      nativeFloatingPip: false,
    }
  }
  try {
    const caps = await bridge.getCapabilities()
    return {
      nativeScreenCapture: caps?.nativeScreenCapture === true,
      nativeWindowFullscreen: caps?.nativeWindowFullscreen === true,
      nativeShareBorder: caps?.nativeShareBorder === true,
      nativeFloatingPip: caps?.nativeFloatingPip === true,
      ...(caps?.cameraPermission ? { cameraPermission: caps.cameraPermission } : {}),
      ...(caps?.microphonePermission ? { microphonePermission: caps.microphonePermission } : {}),
      ...(caps?.screenPermission ? { screenPermission: caps.screenPermission } : {}),
    }
  } catch {
    return {
      nativeScreenCapture: false,
      nativeWindowFullscreen: false,
      nativeShareBorder: false,
      nativeFloatingPip: false,
    }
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

export function canSetNativeWindowFullscreen(): boolean {
  return typeof getDirectMediaBridge()?.setWindowFullscreen === 'function'
}

export async function setNativeWindowFullscreen(fullscreen: boolean): Promise<boolean> {
  const bridge = getDirectMediaBridge()
  if (!bridge || typeof bridge.setWindowFullscreen !== 'function') return false
  try {
    return Boolean(await bridge.setWindowFullscreen(fullscreen))
  } catch {
    return false
  }
}

export function listenNativeFullscreenChanged(cb: (fullscreen: boolean) => void): () => void {
  const bridge = getDirectMediaBridge()
  if (!bridge || typeof bridge.onFullscreenChanged !== 'function') return () => undefined
  try {
    const off = bridge.onFullscreenChanged(cb)
    return typeof off === 'function' ? off : () => undefined
  } catch {
    return () => undefined
  }
}

export function canUseNativeFloatingPip(): boolean {
  const bridge = getDirectMediaBridge()
  return !!bridge && typeof bridge.openFloatingPip === 'function' && typeof bridge.closeFloatingPip === 'function'
}

export async function syncNativeFloatingPip(state: DirectMediaPipState, isUpdate = false): Promise<boolean> {
  const bridge = getDirectMediaBridge()
  const fn = isUpdate ? bridge?.updateFloatingPip ?? bridge?.openFloatingPip : bridge?.openFloatingPip
  if (typeof fn !== 'function') return false
  try {
    return Boolean(await fn(state))
  } catch {
    return false
  }
}

export async function pushNativeFloatingPipFrame(slot: DirectMediaPipSlot, dataBase64: string): Promise<void> {
  const bridge = getDirectMediaBridge()
  if (!bridge || typeof bridge.pushFloatingPipFrame !== 'function' || !dataBase64) return
  try {
    await bridge.pushFloatingPipFrame(slot, dataBase64)
  } catch {
    /* 单帧投递失败静默降级 */
  }
}

export async function closeNativeFloatingPip(epoch?: number): Promise<void> {
  const bridge = getDirectMediaBridge()
  if (!bridge || typeof bridge.closeFloatingPip !== 'function') return
  try {
    if (typeof epoch === 'number' && epoch > 0) await bridge.closeFloatingPip(epoch)
    else await bridge.closeFloatingPip()
  } catch {
    /* 浮窗已关闭 */
  }
}

export function listenNativeFloatingPipAction(cb: (action: DirectMediaPipAction) => void): () => void {
  const bridge = getDirectMediaBridge()
  if (!bridge || typeof bridge.onFloatingPipAction !== 'function') return () => undefined
  try {
    const off = bridge.onFloatingPipAction(cb)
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
 * 启动原生采集并把 JPEG 帧画到挂载在渲染树里的采集 canvas，输出可直接 addTrack 的 `screen` 轨。
 * 帧回调在 startScreenCapture 之前注册，首帧早于句柄返回时先暂存最新一帧，拿到 captureId 后立即绘入。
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
  let captureId: string | null = null
  let frames: FrameCanvasBridge | null = null
  let early: DirectMediaScreenFrame | null = null
  let off: (() => void) | undefined
  const unsubscribe = () => {
    try {
      if (typeof off === 'function') off()
    } catch {
      /* 原生端已解绑 */
    }
    off = undefined
  }
  try {
    const result = bridge.onScreenFrame((frame) => {
      if (!frame || typeof frame.captureId !== 'string') return
      if (captureId === null || !frames) {
        early = frame
        return
      }
      if (frame.captureId === captureId) frames.push(frame)
    })
    off = typeof result === 'function' ? result : undefined
  } catch {
    off = undefined
  }
  let handle: DirectMediaCaptureHandle
  try {
    handle = await bridge.startScreenCapture({
      sourceId: source.id,
      maxWidth: NATIVE_SCREEN_MAX.width,
      maxHeight: NATIVE_SCREEN_MAX.height,
      fps,
    })
  } catch (error) {
    unsubscribe()
    throw error
  }
  const canvasBridge = new FrameCanvasBridge({ ...options, fps })
  let track: MediaStreamTrack
  try {
    track = canvasBridge.start(handle.width || source.width, handle.height || source.height)
  } catch (error) {
    unsubscribe()
    await bridge.stopScreenCapture?.(handle.captureId).catch(() => undefined)
    throw error
  }
  frames = canvasBridge
  captureId = handle.captureId
  const pending = early as DirectMediaScreenFrame | null
  early = null
  if (pending && pending.captureId === captureId) canvasBridge.push(pending)
  let stopped = false
  return {
    captureId: handle.captureId,
    track,
    bridge: canvasBridge,
    stop: async () => {
      if (stopped) return
      stopped = true
      unsubscribe()
      canvasBridge.stop()
      try {
        await bridge.stopScreenCapture?.(handle.captureId)
      } catch {
        /* 原生端已停止 */
      }
    },
  }
}
