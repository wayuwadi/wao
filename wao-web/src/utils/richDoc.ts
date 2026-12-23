import type { DocBlock, RichDocContent, RichDocNode } from '@/types'
import { blocksToText, formatArchiveAttachmentText, parseArchiveAttachmentLine, textToBlocks } from '@/utils/doc'

export const EMPTY_RICH_DOCUMENT: RichDocNode = {
  type: 'doc',
  content: [{ type: 'paragraph' }],
}

/** 将旧文档中残留的 `!> ` 段落安全升级为规范 `callout` 节点，保留正文内联格式。 */
function upgradeLegacyCalloutNode(node: RichDocNode): RichDocNode {
  if (node.type === 'paragraph' && node.content?.length) {
    const first = node.content[0]
    if (first?.type === 'text' && typeof first.text === 'string' && /^!>[ \t]+/.test(first.text)) {
      const stripped = first.text.replace(/^!>[ \t]+/, '')
      const nextInline: RichDocNode[] = stripped
        ? [{ ...first, text: stripped }, ...node.content.slice(1)]
        : node.content.slice(1)
      const paragraphAttrs = node.attrs ? { ...node.attrs } : undefined
      if (paragraphAttrs) delete paragraphAttrs.uid
      return {
        type: 'callout',
        attrs: { kind: 'info', ...(node.attrs?.uid ? { uid: node.attrs.uid } : {}) },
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
  if (!node.content?.length) return node
  let changed = false
  const nextContent = node.content.map((child) => {
    if (node.type === 'callout') return child
    const updated = upgradeLegacyCalloutNode(child)
    if (updated !== child) changed = true
    return updated
  })
  return changed ? { ...node, content: nextContent } : node
}

/** 兼容旧 JSON / Markdown 的段落内块节点，保留原文顺序与格式，不修改输入。 */
export function editorBlockImages(document: RichDocNode): RichDocNode {
  const blockTypes = new Set(['image', 'paragraph', 'heading', 'blockquote', 'bulletList',
    'orderedList', 'taskList', 'codeBlock', 'horizontalRule', 'table', 'details', 'callout',
    'columns', 'fileCard', 'mediaCard', 'linkCard', 'drawingCard', 'mermaid', 'blockMath'])
  function normalize(node: RichDocNode): RichDocNode[] {
    const content = node.content
    if (!['paragraph', 'heading'].includes(node.type) || !content?.some(child => blockTypes.has(child.type))) return [node]
    const result: RichDocNode[] = []
    let inline: RichDocNode[] = []
    function flush() {
      if (!inline.length) return
      const attrs = { ...node.attrs }
      // 一个旧段落拆成多段时只保留首段的稳定 id，其余由 UniqueID 生成。
      if (result.length) delete attrs.uid
      result.push({ ...node, attrs, content: inline })
      inline = []
    }
    for (const child of content) {
      if (blockTypes.has(child.type)) { flush(); result.push(child) }
      else inline.push(child)
    }
    flush()
    return result
  }
  function normalizeContainer(node: RichDocNode): RichDocNode {
    if (!node.content) return node
    const content = node.content.flatMap(child => normalize(normalizeContainer(child)))
    // 列表项的 schema 要求首节点为段落；图片位于开头时补一个空段落。
    if (['listItem', 'taskItem'].includes(node.type) && content[0]?.type !== 'paragraph') content.unshift({ type: 'paragraph' })
    return { ...node, content }
  }
  return upgradeLegacyCalloutNode(normalizeContainer(document))
}

export function richContentFromLegacy(blocks: DocBlock[]): RichDocContent {
  return { version: 1, document: null, markdown: blocksToText(blocks) }
}

function upgradeArchiveAttachmentNode(node: RichDocNode): RichDocNode {
  if (node.type === 'paragraph' && node.content?.length) {
    const plain = node.content.every((child) => child.type === 'text' && !child.marks?.length)
    if (plain) {
      const fullText = node.content.map((child) => child.text ?? '').join('')
      const parsed = parseArchiveAttachmentLine(fullText)
      if (parsed) {
        if (parsed.isImage) {
          return { type: 'image', attrs: { src: parsed.path, alt: parsed.name } }
        }
        return {
          ...node,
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
  if (!node.content?.length) return node
  let changed = false
  const nextContent = node.content.map((child) => {
    const updated = upgradeArchiveAttachmentNode(child)
    if (updated !== child) changed = true
    return updated
  })
  return changed ? { ...node, content: nextContent } : node
}

export function resolvedRichContent(value: { blocks: DocBlock[]; content?: RichDocContent | null }): RichDocContent {
  if (value.content?.version === 1) {
    const markdown = formatArchiveAttachmentText(value.content.markdown)
    let document = value.content.document
    if (document && value.content.markdown.includes('附件 · ') && value.content.markdown.includes('/api/conversations/')) {
      document = upgradeArchiveAttachmentNode(document)
    }
    if (document) {
      document = upgradeLegacyCalloutNode(document)
    }
    if (markdown !== value.content.markdown || document !== value.content.document) {
      return { ...value.content, markdown, document }
    }
    return value.content
  }
  return richContentFromLegacy(value.blocks)
}

/** 旧客户端只理解窄块；保存时同时带一份可读降级投影，完整结构仍以 content 为准。 */
export function legacyProjection(content: RichDocContent): DocBlock[] {
  return textToBlocks(content.markdown)
}

export function cloneRichContent(content: RichDocContent): RichDocContent {
  return JSON.parse(JSON.stringify(content)) as RichDocContent
}

export interface RichHeading {
  id: string
  text: string
  level: number
}

function nodeText(node: RichDocNode): string {
  return node.text ?? (node.content ?? []).map(nodeText).join('')
}

/** Include headings inside columns and callouts in document order; ignore fenced code. */
export function richHeadings(content: RichDocContent): RichHeading[] {
  const document = content.document
  if (document?.type === 'doc') {
    const headings: RichHeading[] = []
    const stack = [...(document.content ?? [])].reverse()
    while (stack.length) {
      const node = stack.pop()!
      if (node.type === 'heading' && Number(node.attrs?.level ?? 2) <= 3) headings.push({
        id: String(node.attrs?.uid ?? `heading-${headings.length}`), text: nodeText(node),
        level: Math.max(1, Math.min(3, Number(node.attrs?.level) || 2)),
      })
      if (node.type !== 'codeBlock') for (let i = (node.content?.length ?? 0) - 1; i >= 0; i--) stack.push(node.content![i]!)
    }
    return headings
  }
  let fence: { character: string; length: number } | null = null
  return content.markdown.split('\n').flatMap((line, index) => {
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
