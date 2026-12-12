import { ref } from 'vue'
import { desktopHost } from '@/utils/desktopHost'
import type { CaptureMode, Rect, ScreenshotFinishAction } from '@/utils/screenshot/types'

export interface WebCaptureSession {
  width: number
  height: number
  imageSrc: string
  targetMode: 'free' | 'return' | 'reference' | 'note'
}

export interface WebPinItem {
  id: string
  url: string
  x: number
  y: number
  width: number
  height: number
  opacity: number
}

const activeWebSession = ref<WebCaptureSession | null>(null)
const webPins = ref<WebPinItem[]>([])
let pendingResolve: ((file: File | null) => void) | null = null
let pendingReject: ((err: unknown) => void) | null = null

async function captureWebDisplayFrame(): Promise<{ imageSrc: string; width: number; height: number }> {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new Error('当前浏览器不支持屏幕共享截图，请使用系统截图快捷键或 WAO 桌面端')
  }
  const media = await navigator.mediaDevices.getDisplayMedia({ video: true })
  try {
    const video = document.createElement('video')
    video.srcObject = media
    await video.play()
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, video.videoWidth)
    canvas.height = Math.max(1, video.videoHeight)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('无法读取屏幕画面')
    ctx.drawImage(video, 0, 0)
    const imageSrc = canvas.toDataURL('image/png')
    return { imageSrc, width: canvas.width, height: canvas.height }
  } finally {
    media.getTracks().forEach((t) => t.stop())
  }
}

export function useScreenshotCapture() {
  async function captureForFile(filename = '截图.png', mode?: CaptureMode, acceptDraft?: (file: File) => string): Promise<File | null> {
    if (window.waoCaptureChat && acceptDraft) return window.waoCaptureChat(filename, mode, acceptDraft)
    if (window.waoCaptureChat) return mode ? window.waoCaptureChat(filename, mode) : window.waoCaptureChat(filename)
    const host = desktopHost()
    if (host?.startScreenshot) {
      return await host.startScreenshot({ target: 'return', filename, ...(acceptDraft ? { acceptDraft } : {}), ...(mode ? { mode } : {}) })
    }
    if (pendingResolve) {
      pendingResolve(null)
      pendingResolve = null
      pendingReject = null
    }
    const frame = await captureWebDisplayFrame()
    return await new Promise<File | null>((resolve, reject) => {
      pendingResolve = resolve
      pendingReject = reject
      activeWebSession.value = {
        ...frame,
        targetMode: 'return',
      }
    })
  }

  async function startFreeCapture(): Promise<void> {
    const host = desktopHost()
    if (host?.startScreenshot) {
      await host.startScreenshot({ target: 'free' })
      return
    }
    const frame = await captureWebDisplayFrame()
    activeWebSession.value = {
      ...frame,
      targetMode: 'free',
    }
  }

  async function pinClipboard(): Promise<void> {
    const host = desktopHost()
    if (host?.pinClipboard) {
      await host.pinClipboard()
      return
    }
    if (!navigator.clipboard?.read) {
      throw new Error('浏览器需使用 WAO 桌面端支持全局贴图剪贴板')
    }
    const items = await navigator.clipboard.read()
    for (const item of items) {
      const imgType = item.types.find((t) => t.startsWith('image/'))
      if (imgType) {
        const blob = await item.getType(imgType)
        addWebPin(blob, { width: 320, height: 220 })
        return
      }
    }
    throw new Error('剪贴板中没有可贴图的图片')
  }

  function addWebPin(blob: Blob, rect: Pick<Rect, 'width' | 'height'>) {
    const url = URL.createObjectURL(blob)
    const w = Math.max(180, Math.min(520, Math.round(rect.width)))
    const h = Math.max(120, Math.min(400, Math.round(rect.height)))
    webPins.value = [
      ...webPins.value,
      {
        id: crypto.randomUUID(),
        url,
        x: Math.max(24, Math.round((window.innerWidth - w) / 2)),
        y: Math.max(24, Math.round((window.innerHeight - h) / 2)),
        width: w,
        height: h,
        opacity: 1,
      },
    ]
  }

  function removeWebPin(id: string) {
    const target = webPins.value.find((p) => p.id === id)
    if (target) URL.revokeObjectURL(target.url)
    webPins.value = webPins.value.filter((p) => p.id !== id)
  }

  function resolveWebFinish(payload: {
    action: ScreenshotFinishAction
    blob: Blob
    rect: Rect
  }): File {
    const file = new File([payload.blob], `WAO截图-${Date.now()}.png`, { type: 'image/png' })
    activeWebSession.value = null
    if (payload.action === 'return' && pendingResolve) {
      const r = pendingResolve
      pendingResolve = null
      pendingReject = null
      r(file)
    } else if (pendingResolve) {
      pendingResolve(null)
      pendingResolve = null
      pendingReject = null
    }
    return file
  }

  function cancelWebCapture() {
    activeWebSession.value = null
    if (pendingResolve) {
      const r = pendingResolve
      pendingResolve = null
      pendingReject = null
      r(null)
    }
  }

  function failWebCapture(err: unknown) {
    activeWebSession.value = null
    if (pendingReject) {
      const r = pendingReject
      pendingResolve = null
      pendingReject = null
      r(err)
    }
  }

  return {
    activeWebSession,
    webPins,
    captureForFile,
    startFreeCapture,
    pinClipboard,
    addWebPin,
    removeWebPin,
    resolveWebFinish,
    cancelWebCapture,
    failWebCapture,
  }
}
