import { normalizedLinkUrl } from '@/utils/contentLinks'
import { parseColumnWidths, serializeColumnWidths } from '@/utils/columnWidths'
import { marked } from 'marked'
import ColumnsNodeView from './ColumnsNodeView.vue'
import CalloutNodeView from './CalloutNodeView.vue'
import { Node, mergeAttributes, type JSONContent } from '@tiptap/core'
import { VueNodeViewRenderer } from '@tiptap/vue-3'
import RichCardNodeView from './RichCardNodeView.vue'
import MermaidNodeView from './MermaidNodeView.vue'
import { Table, TableCell, TableHeader, renderTableToMarkdown } from '@tiptap/extension-table'
import {
  normalizeTableCellAlign,
  normalizeTableCellBg,
  parseDrawingCardHeight,
} from './tableCellStyle'

function extendTableCellAttributes<T extends typeof TableCell | typeof TableHeader>(base: T) {
  return base.extend({
    addAttributes() {
      return {
        ...this.parent?.(),
        align: {
          default: null,
          parseHTML: (element: HTMLElement) =>
            normalizeTableCellAlign(
              element.getAttribute('data-cell-align')
                || element.style.textAlign
                || element.getAttribute('align'),
            ),
          renderHTML: (attributes: Record<string, unknown>) => {
            const align = normalizeTableCellAlign(attributes.align)
            return align ? { 'data-cell-align': align, style: `text-align: ${align}` } : {}
          },
        },
        cellBg: {
          default: null,
          parseHTML: (element: HTMLElement) =>
            normalizeTableCellBg(
              element.getAttribute('data-cell-bg') || element.style.backgroundColor,
            ),
          renderHTML: (attributes: Record<string, unknown>) => {
            const bg = normalizeTableCellBg(attributes.cellBg)
            return bg ? { 'data-cell-bg': bg } : {}
          },
        },
      }
    },
  })
}

export const DocumentTableCell = extendTableCellAttributes(TableCell)
export const DocumentTableHeader = extendTableCellAttributes(TableHeader)

/** GFM 表格无法表示合并、列宽、单元格底纹与对齐；含任一富样式时回退到可往返的 HTML。 */
export function createDocumentTable(preserveLayout: boolean) { return Table.extend({
  renderMarkdown(node, helpers) {
    const rows = node.content ?? []
    const rich = rows.some(row => row.content?.some(cell =>
      Number(cell.attrs?.colspan ?? 1) > 1
      || Number(cell.attrs?.rowspan ?? 1) > 1
      || cell.attrs?.colwidth
      || normalizeTableCellBg(cell.attrs?.cellBg)
      || normalizeTableCellAlign(cell.attrs?.align),
    ))
    if (!preserveLayout || !rich) return renderTableToMarkdown(node, helpers)
    return `<table>${rows.map(row => `<tr>${(row.content ?? []).map(cell => {
      const tag = cell.type === 'tableHeader' ? 'th' : 'td'
      const colspan = Math.max(1, Number(cell.attrs?.colspan) || 1)
      const rowspan = Math.max(1, Number(cell.attrs?.rowspan) || 1)
      const widths = Array.isArray(cell.attrs?.colwidth) ? cell.attrs.colwidth.map(Number).filter(Number.isFinite).join(',') : ''
      const cellBg = normalizeTableCellBg(cell.attrs?.cellBg)
      const align = normalizeTableCellAlign(cell.attrs?.align)
      const extra = [
        widths ? ` colwidth="${widths}"` : '',
        cellBg ? ` data-cell-bg="${cellBg}"` : '',
        align ? ` data-cell-align="${align}" style="text-align:${align}"` : '',
      ].join('')
      return `<${tag} colspan="${colspan}" rowspan="${rowspan}"${extra}>${marked.parse(renderChildren(cell, helpers), {async:false}).trim()}</${tag}>`
    }).join('')}</tr>`).join('')}</table>`
  },
}) }

function renderChildren(
  node: JSONContent,
  helpers: { renderChildren: (nodes: JSONContent | JSONContent[], separator?: string) => string },
) {
  return helpers.renderChildren(node.content ?? [])
}

function normalizeCalloutKind(raw?: string): 'info' | 'success' | 'warning' | 'danger' {
  const upper = String(raw || 'INFO').trim().toUpperCase()
  if (upper === 'SUCCESS' || upper === 'TIP') return 'success'
  if (upper === 'WARNING') return 'warning'
  if (upper === 'DANGER' || upper === 'CAUTION') return 'danger'
  return 'info'
}

export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  draggable: true,
  addAttributes() {
    return {
      kind: { default: 'info' },
      uid: { default: null },
    }
  },
  parseHTML() { return [{ tag: 'aside[data-callout]' }] },
  renderHTML({ HTMLAttributes }) {
    return ['aside', mergeAttributes(HTMLAttributes, { 'data-callout': HTMLAttributes.kind }), 0]
  },
  addNodeView() { return VueNodeViewRenderer(CalloutNodeView) },
  markdownTokenName: 'callout',
  markdownTokenizer: {
    name: 'callout',
    level: 'block',
    start(source: string) {
      const match = /(?:^|\n)(?:!>[ \t]|>[ \t]*\[!(?:INFO|SUCCESS|WARNING|DANGER|NOTE|TIP|CAUTION)\])/i.exec(source)
      if (!match) return -1
      return match[0].startsWith('\n') ? match.index + 1 : match.index
    },
    tokenize(source: string, _tokens, lexer) {
      const legacy = /^(?:!>[ \t]?[^\n]*(?:\n|$))+/.exec(source)
      if (legacy) {
        const raw = legacy[0]
        const lines = raw.replace(/\n$/, '').split('\n').map(line => line.replace(/^!>[ \t]?/, ''))
        let kind: 'info' | 'success' | 'warning' | 'danger' = 'info'
        const firstKind = /^\[!(INFO|SUCCESS|WARNING|DANGER|NOTE|TIP|CAUTION)\][ \t]*$/i.exec(lines[0] ?? '')
        if (firstKind) {
          kind = normalizeCalloutKind(firstKind[1])
          lines.shift()
        }
        const body = lines.join('\n').trim()
        return {
          type: 'callout',
          raw,
          kind,
          tokens: body ? lexer.blockTokens(body) : [],
        }
      }
      const alert = /^>[ \t]*\[!(INFO|SUCCESS|WARNING|DANGER|NOTE|TIP|CAUTION)\][ \t]*(?:\n|$)((?:>[ \t]?[^\n]*(?:\n|$))*)/i.exec(source)
      if (!alert) return undefined
      const raw = alert[0]
      const kind = normalizeCalloutKind(alert[1])
      const body = (alert[2] ?? '')
        .replace(/\n$/, '')
        .split('\n')
        .map(line => line.replace(/^>[ \t]?/, ''))
        .join('\n')
        .trim()
      return {
        type: 'callout',
        raw,
        kind,
        tokens: body ? lexer.blockTokens(body) : [],
      }
    },
  },
  parseMarkdown(token, helpers) {
    const children = helpers.parseChildren(token.tokens ?? [])
    return helpers.createNode(
      'callout',
      { kind: normalizeCalloutKind(typeof token.kind === 'string' ? token.kind : 'info') },
      children.length ? children : [{ type: 'paragraph' }],
    )
  },
  renderMarkdown(node, helpers) {
    const label = String(node.attrs?.kind ?? 'info').toUpperCase()
    return `> [!${label}]\n${renderChildren(node, helpers).split('\n').map((line) => `> ${line}`).join('\n')}`
  },
})

export const Column = Node.create({
  name: 'column',
  content: 'block+',
  isolating: true,
  parseHTML() { return [{ tag: 'section[data-column]' }] },
  renderHTML({ HTMLAttributes }) { return ['section', mergeAttributes(HTMLAttributes, { 'data-column': '' }), 0] },
  renderMarkdown(node, helpers) { return renderChildren(node, helpers) },
})

export function createColumns(preserveLayout: boolean) { return Node.create({
  name: 'columns',
  group: 'block',
  content: 'column{2,5}',
  defining: true,
  draggable: true,
  addAttributes() {
    return {
      uid: { default: null },
      colwidth: {
        default: null,
        parseHTML: (element: HTMLElement) => parseColumnWidths(element.getAttribute('data-column-widths')),
        renderHTML: () => ({}),
      },
    }
  },
  parseHTML() { return [{ tag: 'div[data-columns]' }] },
  renderHTML({ node, HTMLAttributes }) {
    const serialized = serializeColumnWidths(node.attrs.colwidth, node.childCount)
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-columns': String(node.childCount),
        ...(serialized ? { 'data-column-widths': serialized } : {}),
      }),
      0,
    ]
  },
  addNodeView() { return VueNodeViewRenderer(ColumnsNodeView) },
  renderMarkdown(node, helpers) {
    const columns = node.content ?? []
    if (!preserveLayout) return columns.map(column => renderChildren(column, helpers)).join('\n\n---\n\n')
    const serialized = serializeColumnWidths(node.attrs?.colwidth, columns.length)
    const widthAttr = serialized ? ` data-column-widths="${serialized}"` : ''
    return `<div data-columns="${columns.length}"${widthAttr}>${columns.map(column => `<section data-column="">${marked.parse(renderChildren(column, helpers), { async: false }).trim()}</section>`).join('')}</div>`
  },
}) }

function cardNode(name: 'fileCard' | 'mediaCard' | 'linkCard' | 'drawingCard', preserveLayout: boolean) {
  return Node.create({
    name,
    group: 'block',
    atom: true,
    draggable: true,
    selectable: true,
    addAttributes() {
      return {
        uid: { default: null }, id: { default: '' }, name: { default: '' }, size: { default: '' },
        mime: { default: '' }, url: { default: '' }, title: { default: '' }, snapshot: { default: '' },
        height: {
          default: null,
          parseHTML: (element: HTMLElement) =>
            parseDrawingCardHeight(element.getAttribute('data-height') ?? element.getAttribute('height')),
          renderHTML: (attributes: Record<string, unknown>) => {
            const h = parseDrawingCardHeight(attributes.height)
            return h ? { 'data-height': String(h), height: String(h) } : {}
          },
        },
      }
    },
    parseHTML() { return [{ tag: `div[data-rich-card="${name}"]` }] },
    renderHTML({ HTMLAttributes }) {
      return ['div', mergeAttributes(HTMLAttributes, { 'data-rich-card': name })]
    },
    renderMarkdown(node) {
      const attrs = node.attrs ?? {}
      const title = String(attrs.title || attrs.name || (name === 'drawingCard' ? '画板' : '链接'))
      const url = String(attrs.url || (attrs.id ? `/files/${attrs.id}` : '#'))
      if (!preserveLayout) return `[${title}](${url})`
      {
        const escape = (value: unknown) => String(value ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        const attributes = ['id','name','size','mime','title','snapshot','url'].map(key => `${key}="${escape(attrs[key])}"`)
        const height = parseDrawingCardHeight(attrs.height)
        if (height) attributes.push(`data-height="${height}"`, `height="${height}"`)
        return `<div data-rich-card="${name}" ${attributes.join(' ')}><a href="${escape(normalizedLinkUrl(url) || '#')}">${escape(title)}</a></div>`
      }
    },
    addNodeView() { return VueNodeViewRenderer(RichCardNodeView) },
  })
}

export function createResourceCards(preserveLayout: boolean) {
  return (['fileCard', 'mediaCard', 'linkCard', 'drawingCard'] as const).map(name => cardNode(name, preserveLayout))
}

export const MermaidBlock = Node.create({
  name: 'mermaid',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return { uid: { default: null }, source: { default: 'flowchart TD\n  A[开始] --> B[结束]' } }
  },
  parseHTML() { return [{ tag: 'div[data-mermaid-source]' }] },
  renderHTML({ HTMLAttributes }) { return ['div', mergeAttributes(HTMLAttributes, { 'data-mermaid-source': '' })] },
  renderMarkdown(node) { return `\`\`\`mermaid\n${String(node.attrs?.source ?? '')}\n\`\`\`` },
  addNodeView() { return VueNodeViewRenderer(MermaidNodeView) },
})
