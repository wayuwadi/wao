import { detectImageMime } from '@/utils/chatImage'

export class ClipboardImageFetchError extends Error {
  readonly retryable: boolean
  readonly status?: number

  constructor(message: string, options: { retryable: boolean; status?: number }) {
    super(message)
    this.name = 'ClipboardImageFetchError'
    this.retryable = options.retryable
    this.status = options.status
  }
}

/** 按原始地址读取图片，沿用同源登录身份，不将预览图当作原图。 */
export async function readClipboardImage(src: string): Promise<Blob> {
  let response: Response
  try {
    response = await fetch(src, { credentials: 'same-origin' })
  } catch {
    throw new ClipboardImageFetchError('原图读取失败，请检查网络后重试', { retryable: true })
  }
  if (!response.ok) {
    if (response.status === 403 || response.status === 404) {
      throw new ClipboardImageFetchError('原图读取失败，图片可能已撤回或无权访问', {
        retryable: false,
        status: response.status,
      })
    }
    throw new ClipboardImageFetchError('原图读取失败，请重试', {
      retryable: false,
      status: response.status,
    })
  }
  const raw = await response.blob()
  if (!raw || !raw.size) {
    throw new ClipboardImageFetchError('图片内容读取失败，请重试', { retryable: false })
  }
  let source = raw
  if (!source.type || source.type === 'application/octet-stream') {
    if (typeof source.slice === 'function' && typeof source.arrayBuffer === 'function') {
      try {
        const header = new Uint8Array(await source.slice(0, 12).arrayBuffer())
        const mime = detectImageMime(header)
        if (mime) source = new Blob([source], { type: mime })
      } catch { /* 继续校验 MIME 类型。 */ }
    }
  }
  if (!source.type.startsWith('image/')) {
    throw new ClipboardImageFetchError('图片内容读取失败，请重试', { retryable: false })
  }
  return source
}
