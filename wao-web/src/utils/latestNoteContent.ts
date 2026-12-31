import { toRaw } from 'vue'
import type { Doc, RichDocContent, RichDocNode } from '@/types'
import { resolvedRichContent } from '@/utils/richDoc'
import { notePolishVersions } from '@/utils/autoNoteEnrichment'

export type NoteDraftSnapshot = { content: RichDocContent; title?: string; tags?: string[] }

function containsDrawing(node?: RichDocNode | null): boolean {
  if (!node) return false
  const raw = toRaw(node)
  if (raw.type === 'drawingCard') return true
  const children = raw.content ? toRaw(raw.content) : undefined
  return !!children?.some(containsDrawing)
}

/** 兼容历史阅读润色记录，编辑和预览始终自动使用同一份有效正文。 */
export function latestNoteContent(note: Pick<Doc, 'id' | 'blocks' | 'content'>): RichDocContent {
  const source = resolvedRichContent(toRaw(note))
  const polish = notePolishVersions[note.id]
  if (!polish || polish.sourceMarkdown !== source.markdown || containsDrawing(source.document)) return source
  const cover = source.markdown.match(/^!\[文章总览图]\([^\n]+\)\s*/)?.[0] ?? ''
  const body = polish.polishedMarkdown.replace(/^!\[文章总览图]\([^\n]+\)\s*/, '')
  return { version: 1, document: null, markdown: cover + body }
}
