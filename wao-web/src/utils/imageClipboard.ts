import { getActivePinia } from 'pinia'
import { readClipboardImage } from '@/api/imageClipboard'
import { toast } from '@/composables/toast'
import { useConversations } from '@/stores/conversations'
import { detectImageMime, normalizeChatFilePath } from '@/utils/chatImage'

const NETWORK_ERROR_MESSAGE_PATTERN =
  /^(load failed|failed to fetch|networkerror|the internet connection appears to be offline|typeerror:\s*load failed)/i
const NON_RETRYABLE_NATIVE_MEDIA_ERROR_PATTERN =
  /撤回|权限|无权|解锁|工作区|账号已切换|上限|无效|不支持/

export function normalizeCopyError(cause: unknown, fallback = '图片复制失败，请重试'): Error {
  const raw = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : ''
  const message = raw.trim()
  if (!message) return new Error(fallback)
  if (NETWORK_ERROR_MESSAGE_PATTERN.test(message)) {
    return new Error('原图读取失败，请检查网络后重试')
  }
  return cause instanceof Error ? cause : new Error(message)
}

export function isNonRetryableNativeMediaError(message: string): boolean {
  return NON_RETRYABLE_NATIVE_MEDIA_ERROR_PATTERN.test(message)
}

function canvasPng(image: CanvasImageSource, width: number, height: number): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = width; canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('图片转换失败，请重试')
  context.drawImage(image, 0, 0)
  return new Promise<Blob>((resolve, reject) => canvas.toBlob(
    value => value ? resolve(value) : reject(new Error('图片转换失败，请重试')), 'image/png'))
}

export async function blobToPng(source: Blob): Promise<Blob> {
  if (source.type === 'image/png') return source
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(source)
      try { return await canvasPng(bitmap, bitmap.width, bitmap.height) }
      finally { bitmap.close() }
    } catch { /* 部分浏览器不能将 SVG 等格式解码为位图，改用图片元素。 */ }
  }
  const objectUrl = URL.createObjectURL(source)
  try {
    const image = new Image()
    image.src = objectUrl
    await image.decode()
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('图片解码失败，请重试')
    return await canvasPng(image, image.naturalWidth, image.naturalHeight)
  } finally { URL.revokeObjectURL(objectUrl) }
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  const mime = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/png'
  const base64 = await blobToBase64(blob)
  return `data:${mime};base64,${base64}`
}

function resolveCandidateUrl(value: string): string {
  try {
    return new URL(value, window.location.href).href
  } catch {
    return value
  }
}

export function findLoadedOriginalImage(candidates: string[]): HTMLImageElement | undefined {
  if (typeof document === 'undefined' || !document.images) return undefined
  const targets = new Set<string>()
  const chatTargets = new Set<string>()
  for (const raw of candidates) {
    if (!raw) continue
    targets.add(raw)
    targets.add(resolveCandidateUrl(raw))
    const normalized = normalizeChatFilePath(raw)
    if (normalized) chatTargets.add(normalized)
  }
  if (!targets.size && !chatTargets.size) return undefined
  // 只复用确实加载了原地址或显式标注 data-original-src 的图片；data-full-src 指向原图的预览不能代替原图。
  return [...document.images].find((image) => {
    if (!image.complete || image.naturalWidth <= 0 || image.naturalHeight <= 0) return false
    const activeSrc = image.currentSrc || image.src
    if (activeSrc && (targets.has(activeSrc) || targets.has(resolveCandidateUrl(activeSrc)))) {
      return true
    }
    const originalAttr = image.dataset?.originalSrc
    if (!originalAttr) return false
    if (targets.has(originalAttr) || targets.has(resolveCandidateUrl(originalAttr))) {
      return true
    }
    const normalizedOriginal = normalizeChatFilePath(originalAttr)
    return Boolean(normalizedOriginal && chatTargets.has(normalizedOriginal))
  })
}

export async function tryReadLoadedImagePng(candidates: string[]): Promise<Blob | null> {
  const loaded = findLoadedOriginalImage(candidates)
  if (!loaded) return null
  try {
    return await canvasPng(loaded, loaded.naturalWidth, loaded.naturalHeight)
  } catch {
    return null
  }
}

export async function tryReadLocalChatImageBlob(
  canonicalPath: string,
  resolvedSrc?: string,
): Promise<Blob | null> {
  if (getActivePinia()) {
    try {
      const cached = await useConversations().readCachedChatImageBlob(canonicalPath)
      if (cached && cached.size > 0) return cached
    } catch { /* 继续尝试复用已加载图像像素。 */ }
  }
  const candidates = resolvedSrc ? [canonicalPath, resolvedSrc] : [canonicalPath]
  const fromDom = await tryReadLoadedImagePng(candidates)
  if (fromDom && fromDom.size > 0) return fromDom
  if (resolvedSrc?.startsWith('blob:')) {
    try {
      return await readClipboardImage(resolvedSrc)
    } catch {
      return null
    }
  }
  return null
}

async function normalizeFileImage(file: File): Promise<{ blob: Blob; mime: string }> {
  if (!file.size) throw new Error('图片内容读取失败，请重试')
  if (file.type && file.type.startsWith('image/')) {
    return { blob: file, mime: file.type }
  }
  if (typeof file.slice === 'function' && typeof file.arrayBuffer === 'function') {
    try {
      const header = new Uint8Array(await file.slice(0, 12).arrayBuffer())
      const detected = detectImageMime(header)
      if (detected) return { blob: new Blob([file], { type: detected }), mime: detected }
    } catch { /* 继续按内容无效处理。 */ }
  }
  throw new Error('图片内容读取失败，请重试')
}

async function originalPng(src: string): Promise<Blob> {
  const loaded = findLoadedOriginalImage([src])
  if (loaded) {
    try { return await canvasPng(loaded, loaded.naturalWidth, loaded.naturalHeight) }
    catch { /* 跨域画布或解码失败时继续尝试读取本地缓存或原始地址。 */ }
  }
  const chatPath = normalizeChatFilePath(src)
  if (chatPath && getActivePinia()) {
    try {
      const cached = await useConversations().readCachedChatImageBlob(chatPath)
      if (cached && cached.size > 0) return await blobToPng(cached)
    } catch { /* 缓存读取失败时继续尝试读取原始地址。 */ }
  }
  const source = await readClipboardImage(src)
  return blobToPng(source)
}

/** 点击时立即请求剪贴板写入，图片读取和完整尺寸转换在该请求内完成。 */
export async function copyOriginalImage(src: string | File): Promise<void> {
  if (src instanceof File) {
    const { blob, mime } = await normalizeFileImage(src)
    if (typeof window !== 'undefined' && typeof window.waoCopyChatMedia === 'function') {
      const dataBase64 = await blobToBase64(blob)
      try {
        await window.waoCopyChatMedia({
          mode: 'image',
          text: '',
          segments: [{ kind: 'image', imageIndex: 0 }],
          images: [{ dataBase64, fileName: src.name || 'image.png', mediaType: mime }],
        })
        return
      } catch (cause) {
        throw normalizeCopyError(cause)
      }
    }
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
      throw new Error('当前浏览器不支持复制图片，请在 HTTPS 或本机浏览器中重试')
    }
    const png = blobToPng(blob)
    let imageError: unknown
    void png.catch(cause => { imageError = cause })
    try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]) }
    catch (cause) {
      if (imageError) throw normalizeCopyError(imageError)
      if (cause && typeof cause === 'object' && 'name' in cause && cause.name === 'NotAllowedError')
        throw new Error('浏览器未允许复制图片，请保持页面在前台后重试')
      throw new Error('图片复制失败，请重试')
    }
    return
  }

  if (typeof window !== 'undefined' && typeof window.waoCopyChatMedia === 'function') {
    const chatPath = normalizeChatFilePath(src)
    if (chatPath) {
      try {
        await window.waoCopyChatMedia({
          mode: 'image',
          text: '',
          segments: [{ kind: 'image', imageIndex: 0 }],
          images: [{ path: chatPath, fileName: 'image.png', mediaType: '' }],
        })
        return
      } catch (cause) {
        const err = normalizeCopyError(cause)
        if (isNonRetryableNativeMediaError(err.message)) throw err
        const local = await tryReadLocalChatImageBlob(chatPath)
        if (!local) throw err
        const dataBase64 = await blobToBase64(local)
        try {
          await window.waoCopyChatMedia({
            mode: 'image',
            text: '',
            segments: [{ kind: 'image', imageIndex: 0 }],
            images: [{ dataBase64, fileName: 'image.png', mediaType: local.type || 'image/png' }],
          })
          return
        } catch (retryCause) {
          throw normalizeCopyError(retryCause)
        }
      }
    }
    if (src.startsWith('blob:')) {
      let source: Blob | null = null
      try {
        source = await readClipboardImage(src)
      } catch (cause) {
        source = await tryReadLoadedImagePng([src])
        if (!source) throw normalizeCopyError(cause)
      }
      const dataBase64 = await blobToBase64(source)
      try {
        await window.waoCopyChatMedia({
          mode: 'image',
          text: '',
          segments: [{ kind: 'image', imageIndex: 0 }],
          images: [{ dataBase64, fileName: 'image.png', mediaType: source.type || 'image/png' }],
        })
        return
      } catch (cause) {
        throw normalizeCopyError(cause)
      }
    }
  }
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('当前浏览器不支持复制图片，请在 HTTPS 或本机浏览器中重试')
  const png = originalPng(src)
  let imageError: unknown
  void png.catch(cause => { imageError = cause })
  // 在点击手势内调用 write，把异步读取放入 ClipboardItem，以兼容手势限制。
  try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]) }
  catch (cause) {
    if (imageError) throw normalizeCopyError(imageError)
    if (cause && typeof cause === 'object' && 'name' in cause && cause.name === 'NotAllowedError')
      throw new Error('浏览器未允许复制图片，请保持页面在前台后重试')
    throw new Error('图片复制失败，请重试')
  }
}

export async function copyImageWithToast(src: string | File) {
  try {
    await copyOriginalImage(src)
    toast('图片已复制', 'ri-file-copy-line')
  } catch (cause) {
    toast(normalizeCopyError(cause, '图片复制失败，请重试').message, 'ri-error-warning-line')
  }
}
