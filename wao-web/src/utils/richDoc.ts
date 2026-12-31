import { markRaw, toRaw } from 'vue'
import type { DocBlock, RichDocContent, RichDocNode } from '@/types'
import { blocksToText, formatArchiveAttachmentText, parseArchiveAttachmentLine, textToBlocks } from '@/utils/doc'

function unwrap<T>(value: T): T {
  return value && typeof value === 'object' ? toRaw(value) : value
}

export const EMPTY_RICH_DOCUMENT: RichDocNode = {
  type: 'doc',
  content: [{ type: 'paragraph' }],
}

/** 将旧文档中残留的 `!> ` 段落安全升级为规范 `callout` 节点，保留正文内联格式。 */
function upgradeLegacyCalloutNode(node: RichDocNode): RichDocNode {
  const raw = unwrap(node)
  const rawContent = unwrap(raw.content)
  if (raw.type === 'paragraph' && rawContent?.length) {
    const first = unwrap(rawContent[0])
    if (first?.type === 'text' && typeof first.text === 'string' && /^!>[ \t]+/.test(first.text)) {
      const stripped = first.text.replace(/^!>[ \t]+/, '')
      const nextInline: RichDocNode[] = stripped
        ? [{ ...first, text: stripped }, ...rawContent.slice(1)]
        : rawContent.slice(1)
      const rawAttrs = unwrap(raw.attrs)
      const paragraphAttrs = rawAttrs ? { ...rawAttrs } : undefined
      if (paragraphAttrs) delete paragraphAttrs.uid
      return {
        type: 'callout',
        attrs: { kind: 'info', ...(rawAttrs?.uid ? { uid: rawAttrs.uid } : {}) },
        content: [
          {
            type: 'paragraph',
            ...(paragraphAttrs && Object.keys(paragraphAttrs).length ? { attrs: paragraphAttrs } : {}),
            ...(nextInline.length ? { content: nextInline } : {}),
          },
        ],
      }
    }
  }
  if (!rawContent?.length) return raw
  let changed = false
  const nextContent = rawContent.map((child) => {
    const rawChild = unwrap(child)
    if (raw.type === 'callout') return rawChild
    const updated = upgradeLegacyCalloutNode(rawChild)
    if (updated !== rawChild) changed = true
    return updated
  })
  return changed ? { ...raw, content: nextContent } : raw
}

/** 兼容旧 JSON / Markdown 的段落内块节点，保留原文顺序与格式，不修改输入。 */
export function editorBlockImages(document: RichDocNode): RichDocNode {
  const blockTypes = new Set(['image', 'paragraph', 'heading', 'blockquote', 'bulletList',
    'orderedList', 'taskList', 'codeBlock', 'horizontalRule', 'table', 'details', 'callout',
    'columns', 'fileCard', 'mediaCard', 'linkCard', 'drawingCard', 'mermaid', 'blockMath'])
  function normalize(node: RichDocNode): RichDocNode[] {
    const raw = unwrap(node)
    const content = unwrap(raw.content)
    if (!['paragraph', 'heading'].includes(raw.type) || !content?.some(child => blockTypes.has(unwrap(child).type))) return [raw]
    const result: RichDocNode[] = []
    let inline: RichDocNode[] = []
    function flush() {
      if (!inline.length) return
      const attrs = { ...unwrap(raw.attrs) }
      // 一个旧段落拆成多段时只保留首段的稳定 id，其余由 UniqueID 生成。
      if (result.length) delete attrs.uid
      result.push({ ...raw, attrs, content: inline })
      inline = []
    }
    for (const child of content) {
      const rawChild = unwrap(child)
      if (blockTypes.has(rawChild.type)) { flush(); result.push(rawChild) }
      else inline.push(rawChild)
    }
    flush()
    return result
  }
  function normalizeContainer(node: RichDocNode): RichDocNode {
    const raw = unwrap(node)
    const rawContent = unwrap(raw.content)
    if (!rawContent) return raw
    let changed = false
    const content: RichDocNode[] = []
    for (let i = 0; i < rawContent.length; i++) {
      const rawChild = unwrap(rawContent[i]!)
      const normalized = normalizeContainer(rawChild)
      const expanded = normalize(normalized)
      if (expanded.length !== 1 || expanded[0] !== rawChild) changed = true
      for (let j = 0; j < expanded.length; j++) content.push(expanded[j]!)
    }
    // 列表项的 schema 要求首节点为段落；图片位于开头时补一个空段落。
    if (['listItem', 'taskItem'].includes(raw.type) && content[0]?.type !== 'paragraph') {
      content.unshift({ type: 'paragraph' })
      changed = true
    }
    return changed ? { ...raw, content } : raw
  }
  return upgradeLegacyCalloutNode(normalizeContainer(document))
}

export function richContentFromLegacy(blocks: DocBlock[]): RichDocContent {
  return { version: 1, document: null, markdown: blocksToText(unwrap(blocks)) }
}

function upgradeArchiveAttachmentNode(node: RichDocNode): RichDocNode {
  const raw = unwrap(node)
  const rawContent = unwrap(raw.content)
  if (raw.type === 'paragraph' && rawContent?.length) {
    const plain = rawContent.every((child) => {
      const rawChild = unwrap(child)
      const marks = unwrap(rawChild.marks)
      return rawChild.type === 'text' && !marks?.length
    })
    if (plain) {
      const fullText = rawContent.map((child) => unwrap(child).text ?? '').join('')
      const parsed = parseArchiveAttachmentLine(fullText)
      if (parsed) {
        if (parsed.isImage) {
          return { type: 'image', attrs: { src: parsed.path, alt: parsed.name } }
        }
        return {
          ...raw,
          content: [
            {
              type: 'text',
              text: `附件 · ${parsed.name}`,
              marks: [{ type: 'link', attrs: { href: parsed.path, target: '_blank', rel: 'noopener noreferrer' } }],
            },
          ],
        }
      }
    }
  }
  if (!rawContent?.length) return raw
  let changed = false
  const nextContent = rawContent.map((child) => {
    const rawChild = unwrap(child)
    const updated = upgradeArchiveAttachmentNode(rawChild)
    if (updated !== rawChild) changed = true
    return updated
  })
  return changed ? { ...raw, content: nextContent } : raw
}

interface ResolvedRichCacheEntry {
  markdown: string
  document: RichDocNode | null
  result: RichDocContent
}

const resolvedRichContentCache = new WeakMap<RichDocContent, ResolvedRichCacheEntry>()

export function resolvedRichContent(value: { blocks: DocBlock[]; content?: RichDocContent | null }): RichDocContent {
  const rawValue = unwrap(value)
  const rawContent = rawValue.content ? unwrap(rawValue.content) : null
  if (rawContent?.version === 1) {
    const rawMarkdown = rawContent.markdown
    const rawDocument = rawContent.document ? unwrap(rawContent.document) : null
    const cached = resolvedRichContentCache.get(rawContent)
    if (cached && cached.markdown === rawMarkdown && cached.document === rawDocument) {
      return cached.result
    }
    const markdown = formatArchiveAttachmentText(rawMarkdown)
    let document = rawDocument
    if (document && rawMarkdown.includes('附件 · ') && rawMarkdown.includes('/api/conversations/')) {
      document = upgradeArchiveAttachmentNode(document)
    }
    if (document && (!rawMarkdown.length || rawMarkdown.includes('!>'))) {
      document = upgradeLegacyCalloutNode(document)
    }
    const result: RichDocContent = markdown !== rawMarkdown || document !== rawDocument
      ? markRaw({ ...rawContent, markdown, document: document ? markRaw(document) : document })
      : rawContent
    resolvedRichContentCache.set(rawContent, {
      markdown: rawMarkdown,
      document: rawDocument,
      result,
    })
    return result
  }
  return richContentFromLegacy(rawValue.blocks)
}

/** 旧客户端只理解窄块；保存时同时带一份可读降级投影，完整结构仍以 content 为准。 */
export function legacyProjection(content: RichDocContent): DocBlock[] {
  return textToBlocks(unwrap(content).markdown)
}

export function cloneRichContent(content: RichDocContent): RichDocContent {
  return JSON.parse(JSON.stringify(unwrap(content))) as RichDocContent
}

export interface RichHeading {
  id: string
  text: string
  level: number
}

function nodeText(node: RichDocNode): string {
  const raw = unwrap(node)
  return raw.text ?? (unwrap(raw.content) ?? []).map(nodeText).join('')
}

/** Include headings inside columns and callouts in document order; ignore fenced code. */
export function richHeadings(content: RichDocContent): RichHeading[] {
  const rawContent = unwrap(content)
  const document = rawContent.document ? unwrap(rawContent.document) : null
  if (document?.type === 'doc') {
    const headings: RichHeading[] = []
    const rootChildren = unwrap(document.content) ?? []
    const stack = [...rootChildren].reverse()
    while (stack.length) {
      const node = unwrap(stack.pop()!)
      const attrs = unwrap(node.attrs)
      if (node.type === 'heading' && Number(attrs?.level ?? 2) <= 3) headings.push({
        id: String(attrs?.uid ?? `heading-${headings.length}`), text: nodeText(node),
        level: Math.max(1, Math.min(3, Number(attrs?.level) || 2)),
      })
      const children = unwrap(node.content)
      if (node.type !== 'codeBlock' && children) for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!)
    }
    return headings
  }
  let fence: { character: string; length: number } | null = null
  return rawContent.markdown.split('\n').flatMap((line, index) => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (marker) {
      if (!fence) fence = { character: marker[1]![0]!, length: marker[1]!.length }
      else if (marker[1]![0] === fence.character && marker[1]!.length >= fence.length && !marker[2]!.trim()) fence = null
      return []
    }
    if (fence) return []
    const match = /^ {0,3}(#{1,3})\s+(.+?)(?:\s+#+\s*)?$/.exec(line)
    return match ? [{ id: `legacy-heading-${index}`, text: match[2]!, level: match[1]!.length }] : []
  })
}
