const rasterTypes: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
}

const CHAT_FILE_URL_PATTERN = /^\/api\/conversations\/([A-Za-z0-9_-]+)\/files\/(\d+)(?:\/(\d+))?$/

export function chatImageType(name: string, type?: string | null) {
  if (type && type !== 'application/octet-stream') return type.startsWith('image/') ? type : ''
  const extension = /\.(png|jpe?g|gif|webp)$/i.exec(name)?.[1]?.toLowerCase()
  return extension ? rasterTypes[extension] : ''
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
