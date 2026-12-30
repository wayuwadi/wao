import type { WeReadChapterNotes } from '@/api/weread'

export interface SpeechSegment {
  id: string
  text: string
  label?: string
  noteId?: string
  blockIndex?: number
}

const READABLE_BLOCK_SELECTOR = 'h1, h2, h3, h4, h5, h6, p, li, blockquote'
const MAX_SENTENCE_CHARS = 120

/** 将长段落按中英文标点自然切分为朗读句，便于高亮跟随与上下句切换。 */
export function splitIntoSentences(rawText: string, maxChars = MAX_SENTENCE_CHARS): string[] {
  const normalized = (rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim()
  if (!normalized) return []

  const rough = normalized
    .split(/(?<=[。！？!?；;])|\n+/)
    .map(part => part.trim())
    .filter(Boolean)

  const result: string[] = []
  for (const part of rough) {
    if (part.length <= maxChars) {
      result.push(part)
      continue
    }
    const subParts = part
      .split(/(?<=[，,、：:])/)
      .map(s => s.trim())
      .filter(Boolean)
    let buffer = ''
    for (const piece of subParts) {
      if (buffer && buffer.length + piece.length > maxChars) {
        result.push(buffer.trim())
        buffer = piece
      } else {
        buffer += piece
      }
    }
    if (buffer.trim()) result.push(buffer.trim())
  }
  return result
}

/** 清理 Markdown 语法保留纯净可读文本。 */
export function stripMarkdownForSpeech(markdown: string): string {
  return (markdown || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_~]+/g, '')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

/** 将微信读书单书按章节分组的划线与想法构造成可高亮跟随的朗读队列。 */
export function buildWeReadNoteSegments(
  chapters: WeReadChapterNotes[],
): SpeechSegment[] {
  const segments: SpeechSegment[] = []
  for (const chapter of chapters ?? []) {
    for (const item of chapter.items ?? []) {
      const parts: string[] = []
      const quote = (item.markText || '').trim()
      const thought = (item.thoughtText || '').trim()
      if (quote) parts.push(quote)
      if (thought) parts.push(`想法：${thought}`)
      const text = parts.join('。').trim()
      if (!text) continue
      segments.push({
        id: `note-${item.id}`,
        text,
        label: chapter.chapterTitle || undefined,
        noteId: item.id,
      })
    }
  }
  return segments
}

/** 获取文档阅读容器内的可读块级元素（与高亮索引 1:1 对齐）。 */
export function queryReadableBlocks(container: HTMLElement | null): HTMLElement[] {
  if (!container) return []
  const root = container.querySelector<HTMLElement>('.ProseMirror') ?? container
  const candidates = Array.from(root.querySelectorAll<HTMLElement>(READABLE_BLOCK_SELECTOR))
  return candidates.filter(el => {
    if (el.closest('pre, code, .code-block-header, [aria-hidden="true"]')) return false
    // 跳过仅作为 li / blockquote 包装壳且内部包含更细子块的容器，避免重复朗读
    if ((el.tagName === 'LI' || el.tagName === 'BLOCKQUOTE') && el.querySelector('p, h1, h2, h3, h4')) {
      return false
    }
    return (el.textContent || '').replace(/\s+/g, ' ').trim().length > 0
  })
}

/** 从已渲染的知识库文档/小记 DOM 提取分段（保留 blockIndex 精确高亮跟随），无 DOM 时回退 Markdown。 */
export function buildDocumentSpeechSegments(
  container: HTMLElement | null,
  fallbackMarkdown = '',
  title = '',
): SpeechSegment[] {
  const segments: SpeechSegment[] = []
  const blocks = queryReadableBlocks(container)
  if (blocks.length > 0) {
    blocks.forEach((block, blockIndex) => {
      const text = (block.textContent || '').replace(/\s+/g, ' ').trim()
      const sentences = splitIntoSentences(text)
      sentences.forEach((sentence, sentenceIdx) => {
        segments.push({
          id: `doc-b${blockIndex}-s${sentenceIdx}`,
          text: sentence,
          blockIndex,
        })
      })
    })
    return segments
  }

  const clean = stripMarkdownForSpeech(fallbackMarkdown)
  const paragraphs = clean
    .split(/\n+/)
    .map(p => p.trim())
    .filter(Boolean)
  if (!paragraphs.length && title.trim()) {
    return [{ id: 'doc-title-0', text: title.trim(), blockIndex: 0 }]
  }
  paragraphs.forEach((paragraph, blockIndex) => {
    const sentences = splitIntoSentences(paragraph)
    sentences.forEach((sentence, sentenceIdx) => {
      segments.push({
        id: `doc-md-${blockIndex}-${sentenceIdx}`,
        text: sentence,
        blockIndex,
      })
    })
  })
  return segments
}
