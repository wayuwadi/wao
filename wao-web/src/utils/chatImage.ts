const rasterTypes: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
}

const CHAT_FILE_URL_PATTERN = /^\/api\/conversations\/([A-Za-z0-9_-]+)\/files\/(\d+)(?:\/(\d+))?$/

export function chatImageType(name: string, type?: string | null) {
  if (type && type !== 'application/octet-stream') return type.startsWith('image/') ? type : ''
  const extension = /\.(png|jpe?g|gif|webp)$/i.exec(name)?.[1]?.toLowerCase()
  return extension ? rasterTypes[extension] : ''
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
