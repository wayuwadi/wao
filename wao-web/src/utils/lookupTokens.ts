export interface LookupTokenSegment {
  text: string
  word?: string
}

const ENGLISH_LOOKUP_TOKEN_RE = /[A-Za-z]+(?:[-’'][A-Za-z]+)*/g

/**
 * 将文本拆分为普通片段与可下钻英文词元（支持连字符与直/弯撇号，如 real-time、don't）。
 * 不做中文分词，保持原始空格与标点不变。
 */
export function splitLookupTokens(text: string): LookupTokenSegment[] {
  if (!text) return []
  const segments: LookupTokenSegment[] = []
  let lastIndex = 0
  for (const match of text.matchAll(ENGLISH_LOOKUP_TOKEN_RE)) {
    const index = match.index ?? 0
    if (index > lastIndex) {
      segments.push({ text: text.slice(lastIndex, index) })
    }
    const token = match[0]
    segments.push({ text: token, word: token })
    lastIndex = index + token.length
  }
  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex) })
  }
  return segments
}

/** 统计文本中包含的英文词元数量。 */
export function countEnglishLookupTokens(text: string): number {
  if (!text) return 0
  let count = 0
  for (const _match of text.matchAll(ENGLISH_LOOKUP_TOKEN_RE)) {
    count++
  }
  return count
}

/** 忽略大小写与首尾空白判断两个查词词元是否一致。 */
export function isSameLookupWord(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase()
}
