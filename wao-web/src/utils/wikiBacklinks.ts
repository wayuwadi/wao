import type { Backlink, Doc, RichDocNode, Task } from '@/types'
import { blocksToText } from '@/utils/doc'
import { parseWaoInternalUrl, type WaoInternalLinkType } from '@/utils/contentLinks'

export type { WaoInternalLinkType }

export interface ParsedWaoLink {
  type: WaoInternalLinkType
  id: string
  label: string
  snippet: string
}

export interface WikiBacklinkItem {
  sourceId: string
  sourceType: 'doc' | 'note'
  sourceKbId?: string
  title: string
  snippet: string
  fromServer?: boolean
}

export interface WikiLinkCandidate {
  type: WaoInternalLinkType
  id: string
  title: string
  subtitle?: string
  kbId?: string
}

const MARKDOWN_WAO_LINK_RE = /\[([^\]]+)\]\((wao:\/\/(?:doc|note|task)\/[A-Za-z0-9._-]+)\)/gi

function compactSnippet(raw: string, maxLength = 88): string {
  const cleaned = raw
    .replace(/\[([^\]]+)\]\((wao:\/\/(?:doc|note|task)\/[A-Za-z0-9._-]+)\)/gi, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/[#>*`~_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length <= maxLength) return cleaned
  return `${cleaned.slice(0, maxLength - 1).trimEnd()}…`
}

/** 从 Markdown 文本中提取所有 wao://(doc|note|task)/<id> 引用及单行上下文摘录。 */
export function extractWaoLinksFromText(markdown: string): ParsedWaoLink[] {
  if (!markdown || !markdown.includes('wao://')) return []
  const result: ParsedWaoLink[] = []
  const lines = markdown.split(/\r?\n/)
  for (const line of lines) {
    if (!line.includes('wao://')) continue
    MARKDOWN_WAO_LINK_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = MARKDOWN_WAO_LINK_RE.exec(line)) !== null) {
      const parsed = parseWaoInternalUrl(match[2]!)
      if (!parsed) continue
      result.push({
        type: parsed.type,
        id: parsed.id,
        label: match[1]!.trim(),
        snippet: compactSnippet(line),
      })
    }
  }
  return result
}

function collectPlainText(node: RichDocNode | null | undefined): string {
  if (!node) return ''
  if (node.type === 'text') return node.text ?? ''
  if (!node.content?.length) return ''
  return node.content.map(collectPlainText).join('')
}

/** 从 Tiptap JSON 文档树中提取所有 wao://(doc|note|task)/<id> 引用及所在段落摘录。 */
export function extractWaoLinksFromRichDoc(root: RichDocNode | null | undefined): ParsedWaoLink[] {
  if (!root) return []
  const result: ParsedWaoLink[] = []

  const walk = (node: RichDocNode, blockSnippet: string) => {
    const isTextBlock = node.type === 'paragraph' || node.type === 'heading' || node.type === 'blockquote' || node.type === 'tableCell' || node.type === 'tableHeader'
    const currentSnippet = isTextBlock ? compactSnippet(collectPlainText(node)) : blockSnippet
    if (node.type === 'text' && node.marks?.length) {
      for (const mark of node.marks) {
        if (mark.type !== 'link') continue
        const href = typeof mark.attrs?.href === 'string' ? mark.attrs.href : ''
        const parsed = parseWaoInternalUrl(href)
        if (!parsed) continue
        result.push({
          type: parsed.type,
          id: parsed.id,
          label: (node.text ?? '').trim(),
          snippet: currentSnippet || compactSnippet(node.text ?? ''),
        })
      }
      return
    }
    if (!node.content?.length) return
    for (const child of node.content) {
      walk(child, currentSnippet)
    }
  }

  walk(root, '')
  return result
}

/** 提取单篇文档或小记中的所有站内 wao:// 引用（兼容富文本 JSON、Markdown 与旧 blocks）。 */
export function extractWaoLinksFromDoc(doc: Doc): ParsedWaoLink[] {
  const collected: ParsedWaoLink[] = []
  if (doc.content?.document) {
    collected.push(...extractWaoLinksFromRichDoc(doc.content.document))
  }
  if (doc.content?.markdown) {
    collected.push(...extractWaoLinksFromText(doc.content.markdown))
  }
  if (!collected.length && doc.blocks?.length) {
    collected.push(...extractWaoLinksFromText(blocksToText(doc.blocks)))
  }
  const byKey = new Map<string, ParsedWaoLink>()
  for (const item of collected) {
    const key = `${item.type}:${item.id}`
    const existing = byKey.get(key)
    if (!existing || (!existing.snippet && item.snippet)) {
      byKey.set(key, item)
    }
  }
  return [...byKey.values()]
}

function isNoteDoc(doc: Doc, noteKbIds?: ReadonlySet<string>): boolean {
  return doc.kbId === 'kb-notes' || Boolean(doc.kbId && noteKbIds?.has(doc.kbId))
}

function fallbackDocTitle(doc: Doc, isNote: boolean): string {
  const title = doc.title?.trim()
  if (title) return title
  const raw = doc.content?.markdown || (doc.content?.document ? collectPlainText(doc.content.document) : '')
  const firstLine = compactSnippet(raw.split(/\r?\n/).find(line => line.trim()) ?? '', 36)
  return firstLine || (isNote ? '无标题小记' : '未命名文档')
}

/**
 * 扫描所有已加载文档与小记正文中的 wao:// 引用，与后端既有 doc.backlinks 合并去重。
 */
export function collectWikiBacklinks(
  targetType: WaoInternalLinkType,
  targetId: string,
  docs: Iterable<Doc>,
  serverBacklinks: ReadonlyArray<Backlink> = [],
  options: { noteKbIds?: ReadonlySet<string>; archivedIds?: ReadonlySet<string>; resolveTitle?: (link: Backlink) => string } = {},
): WikiBacklinkItem[] {
  if (!targetId) return []
  const bySource = new Map<string, WikiBacklinkItem>()

  for (const doc of docs) {
    if (!doc || doc.id === targetId || options.archivedIds?.has(doc.id)) continue
    const links = extractWaoLinksFromDoc(doc)
    const hit = links.find(link => link.id === targetId && (link.type === targetType || (targetType !== 'task' && (link.type === 'doc' || link.type === 'note'))))
    if (!hit) continue
    const note = isNoteDoc(doc, options.noteKbIds)
    bySource.set(doc.id, {
      sourceId: doc.id,
      sourceType: note ? 'note' : 'doc',
      sourceKbId: doc.kbId,
      title: fallbackDocTitle(doc, note),
      snippet: hit.snippet || hit.label,
      fromServer: false,
    })
  }

  for (const bl of serverBacklinks) {
    if (!bl?.id || bl.id === targetId) continue
    if (bl.type !== 'doc') continue
    const existing = bySource.get(bl.id)
    if (existing) {
      if (!existing.snippet && bl.snippet) existing.snippet = compactSnippet(bl.snippet)
      continue
    }
    bySource.set(bl.id, {
      sourceId: bl.id,
      sourceType: 'doc',
      title: options.resolveTitle?.(bl) || '关联文档',
      snippet: compactSnippet(bl.snippet ?? ''),
      fromServer: true,
    })
  }

  return [...bySource.values()]
}

function fuzzyScore(text: string, query: string): number {
  if (!query) return 1
  const lower = text.toLocaleLowerCase()
  const q = query.toLocaleLowerCase()
  if (lower === q) return 100
  if (lower.startsWith(q)) return 80
  const idx = lower.indexOf(q)
  if (idx >= 0) return 60 - Math.min(idx, 30)
  let qi = 0
  for (let i = 0; i < lower.length && qi < q.length; i++) {
    if (lower[i] === q[qi]) qi++
  }
  return qi === q.length ? 25 : 0
}

/** 模糊搜索已加载文档、小记与待办，供编辑器 [[ 引用补全使用。 */
export function searchWikiLinkCandidates(
  query: string,
  sources: {
    docs: Iterable<Doc>
    tasks: Iterable<Task>
    noteKbIds?: ReadonlySet<string>
    kbNames?: ReadonlyMap<string, string>
    projectNames?: ReadonlyMap<string, string>
    excludeId?: string
    archivedIds?: ReadonlySet<string>
    limit?: number
  },
): WikiLinkCandidate[] {
  const normalized = query.trim()
  const limit = sources.limit ?? 24
  const scored: Array<{ score: number; order: number; candidate: WikiLinkCandidate }> = []
  let order = 0

  for (const doc of sources.docs) {
    if (!doc?.id || doc.id === sources.excludeId || sources.archivedIds?.has(doc.id)) continue
    if (doc.pageType === 'spreadsheet' || doc.pageType === 'drawing') continue
    const note = isNoteDoc(doc, sources.noteKbIds)
    const title = fallbackDocTitle(doc, note)
    const subtitle = note ? '小记' : (doc.kbId ? sources.kbNames?.get(doc.kbId) : '') || '知识库文档'
    const score = Math.max(fuzzyScore(title, normalized), normalized ? fuzzyScore(subtitle, normalized) * 0.5 : 0)
    if (score <= 0) continue
    scored.push({
      score: score + (note ? 0.2 : 0.3),
      order: order++,
      candidate: { type: note ? 'note' : 'doc', id: doc.id, title, subtitle, kbId: doc.kbId },
    })
  }

  for (const task of sources.tasks) {
    if (!task?.id || task.id === sources.excludeId || task.status === '已放弃') continue
    const title = task.title?.trim() || '未命名待办'
    const subtitle = (task.project ? sources.projectNames?.get(task.project) : '') || '收集箱'
    const score = Math.max(fuzzyScore(title, normalized), normalized ? fuzzyScore(subtitle, normalized) * 0.4 : 0)
    if (score <= 0) continue
    scored.push({
      score,
      order: order++,
      candidate: { type: 'task', id: task.id, title, subtitle },
    })
  }

  scored.sort((a, b) => b.score - a.score || a.order - b.order)
  return scored.slice(0, limit).map(entry => entry.candidate)
}
