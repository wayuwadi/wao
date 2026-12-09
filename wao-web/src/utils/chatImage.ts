const rasterTypes: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
}

export function chatImageType(name: string, type?: string | null) {
  if (type && type !== 'application/octet-stream') return type.startsWith('image/') ? type : ''
  const extension = /\.(png|jpe?g|gif|webp)$/i.exec(name)?.[1]?.toLowerCase()
  return extension ? rasterTypes[extension] : ''
}
