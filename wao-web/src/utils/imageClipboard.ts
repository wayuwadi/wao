import { readClipboardImage } from '@/api/imageClipboard'
import { toast } from '@/composables/toast'
import { parseChatFileUrl } from '@/utils/chatImage'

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

async function originalPng(src: string): Promise<Blob> {
  const url = new URL(src, window.location.href).href
  // 只复用确实加载了原地址的图片；data-full-src 指向原图的预览不能代替原图。
  const loaded = [...document.images].find(image => image.complete && image.naturalWidth > 0
    && image.naturalHeight > 0 && (image.currentSrc || image.src) === url)
  if (loaded) {
    try { return await canvasPng(loaded, loaded.naturalWidth, loaded.naturalHeight) }
    catch { /* 跨域画布或解码失败时继续尝试尝试读取原始地址。 */ }
  }
  const source = await readClipboardImage(src)
  return blobToPng(source)
}

/** 点击时立即请求剪贴板写入，图片读取和完整尺寸转换在该请求内完成。 */
export async function copyOriginalImage(src: string): Promise<void> {
  if (typeof window !== 'undefined' && typeof window.waoCopyChatMedia === 'function') {
    if (parseChatFileUrl(src)) {
      await window.waoCopyChatMedia({
        mode: 'image',
        text: '',
        segments: [{ kind: 'image', imageIndex: 0 }],
        images: [{ path: src, fileName: 'image.png', mediaType: '' }],
      })
      return
    }
    if (src.startsWith('blob:')) {
      const source = await readClipboardImage(src)
      const dataBase64 = await blobToBase64(source)
      await window.waoCopyChatMedia({
        mode: 'image',
        text: '',
        segments: [{ kind: 'image', imageIndex: 0 }],
        images: [{ dataBase64, fileName: 'image.png', mediaType: source.type || 'image/png' }],
      })
      return
    }
  }
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('当前浏览器不支持复制图片，请在 HTTPS 或本机浏览器中重试')
  const png = originalPng(src)
  let imageError: unknown
  void png.catch(cause => { imageError = cause })
  // 在点击手势内调用 write，把异步读取放入 ClipboardItem，以兼容手势限制。
  try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]) }
  catch (cause) {
    if (imageError instanceof Error) throw imageError
    if (cause && typeof cause === 'object' && 'name' in cause && cause.name === 'NotAllowedError')
      throw new Error('浏览器未允许复制图片，请保持页面在前台后重试')
    throw new Error('图片复制失败，请重试')
  }
}

export async function copyImageWithToast(src: string) {
  try {
    await copyOriginalImage(src)
    toast('图片已复制', 'ri-file-copy-line')
  } catch (cause) {
    toast(cause instanceof Error ? cause.message : '图片复制失败，请重试', 'ri-error-warning-line')
  }
}
