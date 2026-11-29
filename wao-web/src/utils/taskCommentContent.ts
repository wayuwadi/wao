export function commentParts(text: string) {
  const pattern = /!\[[^\]\n]*\]\((\/api\/images\/[A-Za-z0-9_-]+\/raw)\)/g
  const parts: { text?: string; image?: string }[] = []
  let start = 0
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0
    if (index > start) parts.push({ text: text.slice(start, index) })
    parts.push({ image: match[1] })
    start = index + match[0].length
  }
  if (start < text.length) parts.push({ text: text.slice(start) })
  return parts
}
