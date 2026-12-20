const rasterTypes: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
}

const CHAT_FILE_URL_PATTERN = /^\/api\/conversations\/([A-Za-z0-9_-]+)\/files\/(\d+)(?:\/(\d+))?$/

export function chatImageType(name: string, type?: string | null) {
  if (type && type !== 'application/octet-stream') return type.startsWith('image/') ? type : ''
  const extension = /\.(png|jpe?g|gif|webp)$/i.exec(name)?.[1]?.toLowerCase()
  return extension ? rasterTypes[extension] : ''
}

const supportedImageTypes = new Set(Object.values(rasterTypes))
export const chatImageAccept = [...supportedImageTypes].join(',')

export function prepareChatImages(files: File[], existingCount: number, existingBytes: number) {
  const types = files.map(file => chatImageType(file.name, file.type) || '')
  if (types.some(type => !supportedImageTypes.has(type)))
    return { error: '请选择 PNG、JPEG、GIF 或 WebP 图片。' }
  if (files.some(file => !file.size || file.size > 20 * 1024 * 1024))
    return { error: '图片须非空且不超过 20 MB。' }
  if (existingCount + files.length > 20) return { error: '单条消息最多添加 20 个附件。' }
  if (files.reduce((bytes, file) => bytes + file.size, existingBytes) > 60 * 1024 * 1024)
    return { error: '单条消息附件总大小不能超过 60 MB。' }
  return {
    images: files.map((file, i) => types[i] === file.type ? file :
      new File([file], file.name, { type: types[i], lastModified: file.lastModified })),
  }
}

// Some clipboard implementations expose screenshots only through items.
// Leave ordinary text paste to the editor.
export function takeChatFiles(event: ClipboardEvent | DragEvent) {
  const data = 'clipboardData' in event ? event.clipboardData : event.dataTransfer
  if (!data) return []
  const files = Array.from(data.files ?? [])
  if (!files.length) for (const item of Array.from(data.items ?? [])) {
    const file = item.kind === 'file' && item.getAsFile()
    if (file) files.push(file)
  }
  if (files.length) {
    event.preventDefault()
    event.stopPropagation()
  }
  return files
}

export function detectImageMime(bytes: Uint8Array): string {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return 'image/gif'
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  return ''
}

export function parseChatFileUrl(url: string): { roomId: string; seq: number; idx: number } | null {
  const match = CHAT_FILE_URL_PATTERN.exec(url)
  if (!match) return null
  return {
    roomId: match[1]!,
    seq: Number(match[2]!),
    idx: match[3] ? Number(match[3]) : 0,
  }
}

export function normalizeChatFilePath(src: string): string | null {
  if (!src) return null
  const format = (parsed: { roomId: string; seq: number; idx: number }) =>
    parsed.idx > 0
      ? `/api/conversations/${parsed.roomId}/files/${parsed.seq}/${parsed.idx}`
      : `/api/conversations/${parsed.roomId}/files/${parsed.seq}`
  const direct = parseChatFileUrl(src)
  if (direct) return format(direct)
  if (typeof window === 'undefined') return null
  if (/^(blob|data):/i.test(src)) return null
  try {
    const resolved = new URL(src, window.location.href)
    const current = new URL(window.location.href)
    const sameOrigin =
      resolved.origin !== 'null' && current.origin !== 'null'
        ? resolved.origin === current.origin
        : resolved.protocol === current.protocol && resolved.host === current.host
    if (!sameOrigin || resolved.search) return null
    const parsed = parseChatFileUrl(resolved.pathname)
    return parsed ? format(parsed) : null
  } catch {
    return null
  }
}
