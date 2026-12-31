import { toRaw } from 'vue'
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

export interface WikiBacklinkIndexOptions {
  noteKbIds?: ReadonlySet<string>
  archivedIds?: ReadonlySet<string>
}

export interface WikiBacklinkIndex {
  getBacklinks(
    targetType: WaoInternalLinkType,
    targetId: string,
    serverBacklinks?: ReadonlyArray<Backlink>,
    resolveTitle?: (link: Backlink) => string,
  ): WikiBacklinkItem[]
}

const MARKDOWN_WAO_LINK_RE = /\[([^\]]+)\]\((wao:\/\/(?:doc|note|task)\/[A-Za-z0-9._-]+)\)/gi
const TEXT_BLOCK_TYPES = new Set(['paragraph', 'heading', 'blockquote', 'tableCell', 'tableHeader'])
const EMPTY_PARSED_LINKS: readonly ParsedWaoLink[] = Object.freeze([])
const EMPTY_BACKLINKS: readonly WikiBacklinkItem[] = Object.freeze([])

function unwrap<T>(value: T): T {
  return value && typeof value === 'object' ? toRaw(value) : value
}

function valueContainsWaoScheme(value: unknown): boolean {
  if (typeof value === 'string') return value.includes('wao://')
  if (!value || typeof value !== 'object') return false
  const raw = toRaw(value)
  if (Array.isArray(raw)) {
    for (let i = 0; i < raw.length; i++) {
      if (valueContainsWaoScheme(raw[i])) return true
    }
    return false
  }
  const record = raw as Record<string, unknown>
  for (const key in record) {
    if (valueContainsWaoScheme(record[key])) return true
  }
  return false
}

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
  const raw = unwrap(node)
  if (!raw) return ''
  if (raw.type === 'text') return raw.text ?? ''
  const children = unwrap(raw.content)
  if (!children?.length) return ''
  let out = ''
  for (let i = 0; i < children.length; i++) {
    out += collectPlainText(children[i])
  }
  return out
}

/** 从 Tiptap JSON 文档树中提取所有 wao://(doc|note|task)/<id> 引用及所在段落摘录。 */
export function extractWaoLinksFromRichDoc(root: RichDocNode | null | undefined): ParsedWaoLink[] {
  const rawRoot = unwrap(root)
  if (!rawRoot) return []
  let result: ParsedWaoLink[] | null = null
  let cachedBlock: RichDocNode | null = null
  let cachedSnippet = ''

  const walk = (node: RichDocNode, blockNode: RichDocNode | null) => {
    const raw = unwrap(node)
    if (!raw) return
    const nextBlock = TEXT_BLOCK_TYPES.has(raw.type) ? raw : blockNode
    if (raw.type === 'text') {
      const marks = unwrap(raw.marks)
      if (!marks?.length) return
      for (let i = 0; i < marks.length; i++) {
        const mark = unwrap(marks[i])
        if (!mark || mark.type !== 'link') continue
        const attrs = unwrap(mark.attrs)
        const href = typeof attrs?.href === 'string' ? attrs.href : ''
        if (!href || !href.includes('wao://')) continue
        const parsed = parseWaoInternalUrl(href)
        if (!parsed) continue
        let snippet = ''
        if (nextBlock) {
          if (cachedBlock !== nextBlock) {
            cachedBlock = nextBlock
            cachedSnippet = compactSnippet(collectPlainText(nextBlock))
          }
          snippet = cachedSnippet
        }
        if (!result) result = []
        result.push({
          type: parsed.type,
          id: parsed.id,
          label: (raw.text ?? '').trim(),
          snippet: snippet || compactSnippet(raw.text ?? ''),
        })
      }
      return
    }
    const children = unwrap(raw.content)
    if (!children?.length) return
    for (let i = 0; i < children.length; i++) {
      walk(children[i]!, nextBlock)
    }
  }

  walk(rawRoot, null)
  return result ?? []
}

/** 提取单篇文档或小记中的所有站内 wao:// 引用（兼容富文本 JSON、Markdown 与旧 blocks）。 */
export function extractWaoLinksFromDoc(doc: Doc): ParsedWaoLink[] {
  const rawDoc = unwrap(doc)
  if (!rawDoc) return []
  const rawContent = unwrap(rawDoc.content)
  const rawMarkdown = typeof rawContent?.markdown === 'string' ? rawContent.markdown : ''
  const markdownHasScheme = rawMarkdown.includes('wao://')
  if (rawMarkdown.length > 0 && !markdownHasScheme) return []

  const rawDocument = unwrap(rawContent?.document)
  const rawBlocks = unwrap(rawDoc.blocks)

  if (!rawDocument && !markdownHasScheme) {
    if (!rawBlocks?.length || !valueContainsWaoScheme(rawBlocks)) return []
  }

  let collected: ParsedWaoLink[] | null = null
  if (rawDocument) {
    const richLinks = extractWaoLinksFromRichDoc(rawDocument)
    if (richLinks.length) collected = richLinks
  }
  if (markdownHasScheme) {
    const mdLinks = extractWaoLinksFromText(rawMarkdown)
    if (mdLinks.length) {
      if (collected) collected.push(...mdLinks)
      else collected = mdLinks
    }
  }
  if (!collected?.length && rawBlocks?.length && valueContainsWaoScheme(rawBlocks)) {
    const blockLinks = extractWaoLinksFromText(blocksToText(rawBlocks))
    if (blockLinks.length) collected = blockLinks
  }
  if (!collected?.length) return []
  if (collected.length === 1) return collected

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
  const raw = unwrap(doc)
  return raw.kbId === 'kb-notes' || Boolean(raw.kbId && noteKbIds?.has(raw.kbId))
}

function fallbackDocTitle(doc: Doc, isNote: boolean): string {
  const rawDoc = unwrap(doc)
  const title = rawDoc.title?.trim()
  if (title) return title
  const rawContent = unwrap(rawDoc.content)
  const raw = rawContent?.markdown || (rawContent?.document ? collectPlainText(rawContent.document) : '')
  const firstLine = compactSnippet(raw.split(/\r?\n/).find(line => line.trim()) ?? '', 36)
  return firstLine || (isNote ? '无标题小记' : '未命名文档')
}

interface CachedDocExtraction {
  rev: number | undefined
  updated: string | undefined
  markdownLen: number
  markdown: string | undefined
  documentChildCount: number
  blocksLen: number
  documentRef: RichDocNode | null | undefined
  blocksRef: Doc['blocks'] | undefined
  links: readonly ParsedWaoLink[]
}

const MAX_DOC_EXTRACTION_CACHE = 4000
const docExtractionCache = new Map<string, CachedDocExtraction>()

function getCachedDocLinks(rawDoc: Doc): readonly ParsedWaoLink[] {
  const rawContent = unwrap(rawDoc.content)
  const markdown = typeof rawContent?.markdown === 'string' ? rawContent.markdown : undefined
  if (markdown !== undefined && markdown.length > 0 && !markdown.includes('wao://')) {
    if (rawDoc.id && docExtractionCache.has(rawDoc.id)) docExtractionCache.delete(rawDoc.id)
    return EMPTY_PARSED_LINKS
  }

  const markdownLen = markdown?.length ?? 0
  const hasVersion = rawDoc.rev !== undefined || rawDoc.updated !== undefined
  if (rawDoc.id && hasVersion) {
    const cached = docExtractionCache.get(rawDoc.id)
    if (
      cached &&
      cached.rev === rawDoc.rev &&
      cached.updated === rawDoc.updated &&
      cached.markdownLen === markdownLen &&
      cached.markdown === markdown
    ) {
      docExtractionCache.delete(rawDoc.id)
      docExtractionCache.set(rawDoc.id, cached)
      return cached.links
    }
  }

  const rawDocument = unwrap(rawContent?.document)
  const rawBlocks = unwrap(rawDoc.blocks)
  const documentChildCount = Array.isArray(unwrap(rawDocument?.content))
    ? unwrap(rawDocument!.content)!.length
    : 0
  const blocksLen = Array.isArray(rawBlocks) ? rawBlocks.length : 0

  if (rawDoc.id && !hasVersion) {
    const cached = docExtractionCache.get(rawDoc.id)
    if (
      cached &&
      cached.rev === rawDoc.rev &&
      cached.updated === rawDoc.updated &&
      cached.markdownLen === markdownLen &&
      cached.markdown === markdown &&
      cached.documentRef === rawDocument &&
      cached.documentChildCount === documentChildCount &&
      cached.blocksRef === rawBlocks &&
      cached.blocksLen === blocksLen
    ) {
      docExtractionCache.delete(rawDoc.id)
      docExtractionCache.set(rawDoc.id, cached)
      return cached.links
    }
  }

  const extracted = extractWaoLinksFromDoc(rawDoc)
  const links = extracted.length ? extracted : EMPTY_PARSED_LINKS
  if (rawDoc.id) {
    if (docExtractionCache.has(rawDoc.id)) docExtractionCache.delete(rawDoc.id)
    else if (docExtractionCache.size >= MAX_DOC_EXTRACTION_CACHE) {
      const oldestKey = docExtractionCache.keys().next().value
      if (oldestKey !== undefined) docExtractionCache.delete(oldestKey)
    }
    docExtractionCache.set(rawDoc.id, {
      rev: rawDoc.rev,
      updated: rawDoc.updated,
      markdownLen,
      markdown,
      documentChildCount,
      blocksLen,
      documentRef: rawDocument,
      blocksRef: rawBlocks,
      links,
    })
  }
  return links
}

/** 获取带 doc.id 缓存的 wao:// 引用列表，供知识图谱与反向链接索引复用。 */
export function getCachedWaoLinksFromDoc(doc: Doc): readonly ParsedWaoLink[] {
  const rawDoc = unwrap(doc)
  if (!rawDoc) return EMPTY_PARSED_LINKS
  return getCachedDocLinks(rawDoc)
}

/**
 * 仅读取每篇文档的浅层版本/标题/正文引用字段以建立最小响应式依赖，
 * 绝不触碰深层 RichDocNode 树，杜绝 Vue 3 深层 Proxy 创建与 targetMap 追踪。
 */
export function touchWikiDocsShallow(docs: Record<string, Doc>): number {
  let count = 0
  for (const key in docs) {
    const doc = docs[key]
    if (!doc) continue
    void doc.id
    void doc.rev
    void doc.updated
    void doc.title
    void doc.kbId
    const content = doc.content
    if (content) {
      void content.markdown
    }
    void doc.blocks
    count++
  }
  return count
}

function iterateRawDocs(docs: Iterable<Doc> | Record<string, Doc>): Iterable<Doc> {
  const raw = unwrap(docs)
  if (raw && typeof (raw as Iterable<Doc>)[Symbol.iterator] === 'function') {
    return raw as Iterable<Doc>
  }
  return raw ? Object.values(raw as Record<string, Doc>) : []
}

function mergeServerBacklinks(
  targetId: string,
  indexed: readonly WikiBacklinkItem[],
  serverBacklinks: ReadonlyArray<Backlink> | undefined,
  resolveTitle?: (link: Backlink) => string,
): WikiBacklinkItem[] {
  const rawServer = unwrap(serverBacklinks)
  if (!rawServer?.length) {
    return indexed.length ? indexed.slice() : []
  }
  const bySource = new Map<string, WikiBacklinkItem>()
  for (let i = 0; i < indexed.length; i++) {
    const item = indexed[i]!
    bySource.set(item.sourceId, item)
  }
  for (let i = 0; i < rawServer.length; i++) {
    const bl = unwrap(rawServer[i])
    if (!bl?.id || bl.id === targetId) continue
    if (bl.type !== 'doc') continue
    const existing = bySource.get(bl.id)
    if (existing) {
      if (!existing.snippet && bl.snippet) {
        bySource.set(bl.id, { ...existing, snippet: compactSnippet(bl.snippet) })
      }
      continue
    }
    bySource.set(bl.id, {
      sourceId: bl.id,
      sourceType: 'doc',
      title: resolveTitle?.(bl) || '关联文档',
      snippet: compactSnippet(bl.snippet ?? ''),
      fromServer: true,
    })
  }
  return [...bySource.values()]
}

/**
 * 基于 toRaw 解包与单篇提取缓存一次性构建倒排双链索引，
 * 支持按目标 id 执行 O(1) 反向链接查表。
 */
export function buildWikiBacklinkIndex(
  docs: Iterable<Doc> | Record<string, Doc>,
  options: WikiBacklinkIndexOptions = {},
): WikiBacklinkIndex {
  const byDocOrNoteId = new Map<string, WikiBacklinkItem[]>()
  const byTaskId = new Map<string, WikiBacklinkItem[]>()
  const noteKbIds = options.noteKbIds ? unwrap(options.noteKbIds) : undefined
  const archivedIds = options.archivedIds ? unwrap(options.archivedIds) : undefined

  for (const doc of iterateRawDocs(docs)) {
    const rawDoc = unwrap(doc)
    if (!rawDoc?.id || archivedIds?.has(rawDoc.id)) continue
    const links = getCachedDocLinks(rawDoc)
    if (!links.length) continue

    const note = isNoteDoc(rawDoc, noteKbIds)
    const title = fallbackDocTitle(rawDoc, note)
    const sourceType: 'doc' | 'note' = note ? 'note' : 'doc'
    const seenDocTargets = links.length > 1 ? new Set<string>() : null
    const seenTaskTargets = links.length > 1 ? new Set<string>() : null

    for (let i = 0; i < links.length; i++) {
      const link = links[i]!
      if (!link.id || link.id === rawDoc.id) continue
      const isTask = link.type === 'task'
      const seen = isTask ? seenTaskTargets : seenDocTargets
      if (seen) {
        if (seen.has(link.id)) continue
        seen.add(link.id)
      }
      const bucketMap = isTask ? byTaskId : byDocOrNoteId
      let bucket = bucketMap.get(link.id)
      if (!bucket) {
        bucket = []
        bucketMap.set(link.id, bucket)
      }
      bucket.push({
        sourceId: rawDoc.id,
        sourceType,
        sourceKbId: rawDoc.kbId,
        title,
        snippet: link.snippet || link.label,
        fromServer: false,
      })
    }
  }

  return {
    getBacklinks(targetType, targetId, serverBacklinks, resolveTitle) {
      if (!targetId) return []
      const indexed = (targetType === 'task' ? byTaskId.get(targetId) : byDocOrNoteId.get(targetId)) ?? EMPTY_BACKLINKS
      return mergeServerBacklinks(targetId, indexed, serverBacklinks, resolveTitle)
    },
  }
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
  const noteKbIds = options.noteKbIds ? unwrap(options.noteKbIds) : undefined
  const archivedIds = options.archivedIds ? unwrap(options.archivedIds) : undefined

  for (const doc of iterateRawDocs(docs)) {
    const rawDoc = unwrap(doc)
    if (!rawDoc || rawDoc.id === targetId || archivedIds?.has(rawDoc.id)) continue
    const links = getCachedDocLinks(rawDoc)
    if (!links.length) continue
    const hit = links.find(link => link.id === targetId && (link.type === targetType || (targetType !== 'task' && (link.type === 'doc' || link.type === 'note'))))
    if (!hit) continue
    const note = isNoteDoc(rawDoc, noteKbIds)
    bySource.set(rawDoc.id, {
      sourceId: rawDoc.id,
      sourceType: note ? 'note' : 'doc',
      sourceKbId: rawDoc.kbId,
      title: fallbackDocTitle(rawDoc, note),
      snippet: hit.snippet || hit.label,
      fromServer: false,
    })
  }

  return mergeServerBacklinks(targetId, [...bySource.values()], serverBacklinks, options.resolveTitle)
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
  const noteKbIds = sources.noteKbIds ? unwrap(sources.noteKbIds) : undefined
  const archivedIds = sources.archivedIds ? unwrap(sources.archivedIds) : undefined

  for (const doc of iterateRawDocs(sources.docs)) {
    const rawDoc = unwrap(doc)
    if (!rawDoc?.id || rawDoc.id === sources.excludeId || archivedIds?.has(rawDoc.id)) continue
    if (rawDoc.pageType === 'spreadsheet' || rawDoc.pageType === 'drawing') continue
    const note = isNoteDoc(rawDoc, noteKbIds)
    const title = fallbackDocTitle(rawDoc, note)
    const subtitle = note ? '小记' : (rawDoc.kbId ? sources.kbNames?.get(rawDoc.kbId) : '') || '知识库文档'
    const score = Math.max(fuzzyScore(title, normalized), normalized ? fuzzyScore(subtitle, normalized) * 0.5 : 0)
    if (score <= 0) continue
    scored.push({
      score: score + (note ? 0.2 : 0.3),
      order: order++,
      candidate: { type: note ? 'note' : 'doc', id: rawDoc.id, title, subtitle, kbId: rawDoc.kbId },
    })
  }

  for (const task of unwrap(sources.tasks)) {
    const rawTask = unwrap(task)
    if (!rawTask?.id || rawTask.id === sources.excludeId || rawTask.status === '已放弃') continue
    const title = rawTask.title?.trim() || '未命名待办'
    const subtitle = (rawTask.project ? sources.projectNames?.get(rawTask.project) : '') || '收集箱'
    const score = Math.max(fuzzyScore(title, normalized), normalized ? fuzzyScore(subtitle, normalized) * 0.4 : 0)
    if (score <= 0) continue
    scored.push({
      score,
      order: order++,
      candidate: { type: 'task', id: rawTask.id, title, subtitle },
    })
  }

  scored.sort((a, b) => b.score - a.score || a.order - b.order)
  return scored.slice(0, limit).map(entry => entry.candidate)
}
