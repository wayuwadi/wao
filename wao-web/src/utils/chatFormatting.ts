import DOMPurify from 'dompurify'
import { Marked } from 'marked'
import { nativeEmoji } from '@/utils/chatEmoji'
import { looksLikeMarkdown as baseLooksLikeMarkdown, singleHttpUrl } from '@/utils/markdownPaste'
import { plainPreview } from '@/utils/plainPreview'

export const CHAT_ALLOWED_TAGS = [
  'p',
  'br',
  'span',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'h1',
  'h2',
  'h3',
  'ol',
  'ul',
  'li',
  'blockquote',
  'code',
  'pre',
  'hr',
  'a',
] as const

export const CHAT_ALLOWED_ATTR = [
  'href',
  'data-chat-emoji',
  'data-chat-attachment',
  'data-chat-attachment-key',
  'aria-label',
  'data-chat-size',
  'data-chat-color',
] as const

export const CHAT_SIZE_VALUES = ['sm', 'md', 'lg'] as const
export type ChatTextSize = (typeof CHAT_SIZE_VALUES)[number]

export const CHAT_COLOR_VALUES = ['gray', 'red', 'orange', 'green', 'blue', 'purple'] as const
export type ChatTextColor = (typeof CHAT_COLOR_VALUES)[number]

const ALLOWED_SIZE_SET = new Set<string>(CHAT_SIZE_VALUES)
const ALLOWED_COLOR_SET = new Set<string>(CHAT_COLOR_VALUES)
const HTTP_URI_RE = /^https?:\/\//i
const ZERO_WIDTH_SPACE_RE = /\u200B/g

/** 清除编辑器/浏览器可能引入的零宽空格，避免污染序列化文本、草稿、复制与 Orca 转交载荷。 */
export function stripZeroWidthSpaces(value: string): string {
  return value ? value.replace(ZERO_WIDTH_SPACE_RE, '') : value
}

const SINGLE_CHAR_BOLD_RE = /(?:^|[^*\w])\*\*[^\s*]\*\*(?!\*)/
const INLINE_ITALIC_RE = /(?:^|[^\w*])\*(?=\S)(?:[^*\n]|[^*\n]{0,198}\S)\*(?![\w*])/
const INLINE_CODE_RE = /(?:^|[^`])`(?!`)[^`\n]*\S[^`\n]*(?<!`)`(?!`)/
const INLINE_STRIKE_RE = /~~(?=\S)(?:[^~\n]|[^~\n]{0,198}\S)~~/

export function normalizeChatSize(value: string | null | undefined): ChatTextSize | null {
  const normalized = (value ?? '').trim().toLowerCase()
  return ALLOWED_SIZE_SET.has(normalized) ? (normalized as ChatTextSize) : null
}

export function normalizeChatColor(value: string | null | undefined): ChatTextColor | null {
  const normalized = (value ?? '').trim().toLowerCase()
  return ALLOWED_COLOR_SET.has(normalized) ? (normalized as ChatTextColor) : null
}

/**
 * 按跨端锁定协议 `chat-richtext-md-v1` 清洗聊天富文本 HTML。
 * 严格放行白名单标签与属性，过滤非法 `data-chat-size` / `data-chat-color` 枚举，
 * 剥离任意内联 `style`、`script`、`iframe`、`on*` 与非 `http(s)` 链接协议。
 */
export function safeChatHtml(html: string): string {
  if (!html) return ''
  const cleanedInput = stripZeroWidthSpaces(html)
  const purified = DOMPurify.sanitize(cleanedInput, {
    ALLOWED_TAGS: [...CHAT_ALLOWED_TAGS],
    ALLOWED_ATTR: [...CHAT_ALLOWED_ATTR],
    ALLOW_DATA_ATTR: false,
    ADD_URI_SAFE_ATTR: [
      'data-chat-emoji',
      'data-chat-attachment',
      'data-chat-attachment-key',
      'data-chat-size',
      'data-chat-color',
    ],
    ALLOWED_URI_REGEXP: HTTP_URI_RE,
  })
  if (typeof document === 'undefined' || !purified) return purified

  const root = document.createElement('div')
  root.innerHTML = purified
  for (const el of Array.from(root.querySelectorAll('*'))) {
    el.removeAttribute('style')
    const tag = el.tagName.toLowerCase()
    if (el.hasAttribute('data-chat-size')) {
      const valid = normalizeChatSize(el.getAttribute('data-chat-size'))
      if (valid) el.setAttribute('data-chat-size', valid)
      else el.removeAttribute('data-chat-size')
    }
    if (el.hasAttribute('data-chat-color')) {
      const valid = normalizeChatColor(el.getAttribute('data-chat-color'))
      if (valid) el.setAttribute('data-chat-color', valid)
      else el.removeAttribute('data-chat-color')
    }
    if (el.hasAttribute('href')) {
      const href = (el.getAttribute('href') ?? '').trim()
      if (tag !== 'a' || !HTTP_URI_RE.test(href)) {
        el.removeAttribute('href')
      }
    }
    if (el.hasAttribute('data-chat-attachment')) {
      const idx = (el.getAttribute('data-chat-attachment') ?? '').trim()
      if (tag !== 'span' || !/^\d{1,6}$/.test(idx)) {
        el.removeAttribute('data-chat-attachment')
      }
    }
  }
  return root.innerHTML
}

/**
 * 聊天消息 Markdown 识别（复用 `markdownPaste.ts` 严格防误判规则）：
 * - 生效：`### 标题`、`**加粗**`、`*斜体*`、`~~删除线~~`、2+ 行列表、`>` 引用、行内/块级代码、段间 `---`、`[文](url)`
 * - 绝不误判：普通单行 `- 好的`、`1. 先这样`、单个 `---`、`foo_bar_baz`、`5 * 3 = 15`、单个网址
 */
export function looksLikeMarkdown(text: string | null | undefined): boolean {
  if (!text) return false
  const source = text.replace(/\r\n?/g, '\n').trim()
  if (!source || singleHttpUrl(source)) return false
  if (baseLooksLikeMarkdown(source)) return true
  if (SINGLE_CHAR_BOLD_RE.test(source)) return true
  if (INLINE_ITALIC_RE.test(source)) return true
  if (INLINE_CODE_RE.test(source)) return true
  if (INLINE_STRIKE_RE.test(source)) return true
  return false
}

const chatMarked = new Marked({
  breaks: true,
  gfm: true,
})

chatMarked.use({
  renderer: {
    heading({ tokens, depth }) {
      const level = Math.min(Math.max(depth, 1), 3)
      const inner = this.parser.parseInline(tokens)
      return `<h${level}>${inner}</h${level}>\n`
    },
    del({ tokens }) {
      return `<s>${this.parser.parseInline(tokens)}</s>`
    },
    image({ text }) {
      const alt = (text ?? '').trim()
      return alt ? alt : '[图片]'
    },
  },
})

/** 将聊天 Markdown 文本安全渲染为符合 `chat-richtext-md-v1` 白名单的 HTML。 */
export function renderChatMarkdown(text: string): string {
  if (!text?.trim()) return ''
  const rawHtml = chatMarked.parse(text.replace(/\r\n?/g, '\n'), { async: false })
  return safeChatHtml(rawHtml)
}

/** 判断一段 `richBody` HTML 是否包含真实富文本样式（排除仅含普通段落、表情或图片芯片的消息）。 */
export function hasRichHtmlFormatting(html: string | null | undefined): boolean {
  if (!html?.trim()) return false
  const safe = safeChatHtml(html)
  if (!safe) return false
  if (typeof document === 'undefined') {
    return /<(?:strong|b|em|i|u|s|h[1-3]|ol|ul|li|blockquote|code|pre|hr|a)\b|data-chat-size=["'](?:sm|lg)["']|data-chat-color=["'](?:gray|red|orange|green|blue|purple)["']/i.test(
      safe,
    )
  }
  const root = document.createElement('div')
  root.innerHTML = safe
  if (root.querySelector('strong, b, em, i, u, s, h1, h2, h3, ol, ul, li, blockquote, code, pre, hr, a')) {
    return true
  }
  if (root.querySelector('[data-chat-color], [data-chat-size="sm"], [data-chat-size="lg"]')) {
    return true
  }
  return false
}

export interface ChatFormatMessageLike {
  body?: string | null
  richBody?: string | null
}

/** 判断消息是否包含 Markdown 语法或富文本格式（用于双模式复制菜单条件显隐）。 */
export function hasRichOrMarkdownFormat(msg: ChatFormatMessageLike): boolean {
  if (hasRichHtmlFormatting(msg.richBody)) return true
  if (msg.body && looksLikeMarkdown(msg.body)) return true
  return false
}

const ESCAPE_SENTINEL = '\uE001'
const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&nbsp;': ' ',
}

function stripInlineMarkdownSyntax(line: string): string {
  let result = line
    .replace(/\\([\\`*_{}[\]()#+\-.!>~|])/g, (_m, ch: string) =>
      `${ESCAPE_SENTINEL}${ch.charCodeAt(0).toString(16).padStart(2, '0')}`,
    )
    .replace(/<\/?[a-zA-Z][^<>]*>/g, '')
    .replace(/!\[([^\]\n]*)\]\([^)\n]*\)/g, (_m, alt: string) => alt.trim() || '[图片]')
    .replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, '$1')
    .replace(/\[([^\]\n]+)\]\[[^\]\n]*\]/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/(^|[^\w])__([^_\n]+?)__(?=[^\w]|$)/g, '$1$2')
    .replace(/~~([^~\n]+?)~~/g, '$1')
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?![\w*])/g, '$1$2')
    .replace(/(^|[^\w*])\*([^\s*])\*(?![\w*])/g, '$1$2')
  result = result.replace(/\uE001([0-9a-f]{2})/g, (_m, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)),
  )
  result = result.replace(/&(?:amp|lt|gt|quot|nbsp|#39);/g, (entity) => HTML_ENTITIES[entity] ?? entity)
  return result
}

function stripMarkdownDocumentToPlainText(source: string): string {
  const normalized = source.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  const out: string[] = []
  let inFence = false

  for (const rawLine of lines) {
    if (/^ {0,3}(`{3,}|~{3,})/.test(rawLine)) {
      inFence = !inFence
      continue
    }
    if (inFence) {
      out.push(rawLine)
      continue
    }
    // 水平分隔线直接省略，避免留下 ---
    if (/^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(rawLine)) {
      continue
    }
    let line = rawLine
      .replace(/^ {0,3}#{1,6}[ \t]+/, '')
      .replace(/^ {0,3}(?:>[ \t]?)+/, '')
      .replace(/^ {0,6}[-*+][ \t]+\[[ xX]\][ \t]+/, '')
      .replace(/^ {0,6}[-*+][ \t]+/, '')
    line = stripInlineMarkdownSyntax(line)
    out.push(line.trimEnd())
  }

  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 将已净化的富文本 DOM 节点提取为干净的多行纯文本（保留自然换行与有序列表编号，不含任何 Markdown 符号）。 */
export function htmlElementToPlainText(root: Element): string {
  const clone = root.cloneNode(true) as Element
  clone
    .querySelectorAll('[data-chat-attachment], [data-chat-attachment-key], button.im-link-options, button.im-bubble-image-chip')
    .forEach((node) => node.remove())
  clone.querySelectorAll<HTMLElement>('span[data-chat-emoji]').forEach((node) => {
    const key = node.getAttribute('data-chat-emoji') || ''
    const label = node.getAttribute('aria-label') || node.textContent?.replace(/^\[|\]$/g, '') || ''
    node.replaceWith(nativeEmoji[key] || (label ? `[${label}]` : ''))
  })

  const inlineText = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
    if (node.nodeType !== Node.ELEMENT_NODE) return ''
    const el = node as Element
    const tag = el.tagName.toLowerCase()
    if (tag === 'br') return '\n'
    if (tag === 'hr') return ''
    let out = ''
    for (const child of Array.from(el.childNodes)) {
      out += inlineText(child)
    }
    return out
  }

  const lines: string[] = []
  const collect = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? '').trim()
      if (text) lines.push(text)
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return
    const el = node as Element
    const tag = el.tagName.toLowerCase()
    if (tag === 'hr') return
    if (tag === 'ol') {
      let idx = 1
      for (const child of Array.from(el.children)) {
        if (child.tagName.toLowerCase() !== 'li') continue
        const item = inlineText(child).trim()
        if (item) lines.push(`${idx}. ${item}`)
        idx++
      }
      return
    }
    if (tag === 'ul') {
      for (const child of Array.from(el.children)) {
        if (child.tagName.toLowerCase() !== 'li') continue
        const item = inlineText(child).trim()
        if (item) lines.push(item)
      }
      return
    }
    if (tag === 'blockquote') {
      const nested = Array.from(el.children)
      if (nested.length) {
        nested.forEach(collect)
      } else {
        const text = inlineText(el).trim()
        if (text) lines.push(text)
      }
      return
    }
    if (tag === 'pre') {
      const code = (el.textContent ?? '').replace(/\r\n?/g, '\n').trimEnd()
      if (code) lines.push(code)
      return
    }
    if (['p', 'div', 'h1', 'h2', 'h3', 'li'].includes(tag)) {
      const text = inlineText(el).trim()
      if (text) lines.push(text)
      return
    }
    const text = inlineText(el).trim()
    if (text) lines.push(text)
  }

  for (const child of Array.from(clone.childNodes)) {
    collect(child)
  }
  return stripZeroWidthSpaces(
    lines
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
  )
}

/**
 * 确定性纯函数：剥离全部 Markdown 符号与 HTML 标签，保留自然段落换行与列表编号。
 */
export function toPlainTextWithoutMarkdown(msg: ChatFormatMessageLike): string {
  const rawRich = msg.richBody?.trim()
  if (rawRich && typeof document !== 'undefined') {
    const root = document.createElement('div')
    root.innerHTML = safeChatHtml(rawRich)
    const extracted = htmlElementToPlainText(root)
    if (extracted) {
      return looksLikeMarkdown(extracted) ? stripMarkdownDocumentToPlainText(extracted) : extracted
    }
  }
  const body = stripZeroWidthSpaces((msg.body ?? '').replace(/\r\n?/g, '\n'))
  if (!body.trim()) return ''
  return looksLikeMarkdown(body) ? stripMarkdownDocumentToPlainText(body) : body.trim()
}

function serializeInlineToMarkdown(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent ?? ''
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return ''
  const el = node as Element
  const tag = el.tagName.toLowerCase()
  if (tag === 'br') return '\n'
  if (el.hasAttribute('data-chat-attachment') || el.hasAttribute('data-chat-attachment-key')) {
    return ''
  }
  if (el.hasAttribute('data-chat-emoji')) {
    const key = el.getAttribute('data-chat-emoji') || ''
    const label = el.getAttribute('aria-label') || el.textContent?.replace(/^\[|\]$/g, '') || ''
    return nativeEmoji[key] || (label ? `[${label}]` : '')
  }
  if (tag === 'code') {
    const raw = el.textContent ?? ''
    if (!raw) return ''
    const fence = raw.includes('`') ? '``' : '`'
    return `${fence}${raw}${fence}`
  }

  let inner = ''
  for (const child of Array.from(el.childNodes)) {
    inner += serializeInlineToMarkdown(child)
  }
  if (!inner) return ''

  switch (tag) {
    case 'strong':
    case 'b':
      return `**${inner}**`
    case 'em':
    case 'i':
      return `*${inner}*`
    case 's':
      return `~~${inner}~~`
    case 'a': {
      const href = (el.getAttribute('href') ?? '').trim()
      return href && HTTP_URI_RE.test(href) ? `[${inner}](${href})` : inner
    }
    default:
      return inner
  }
}

function isWholeBlockLarge(el: Element): boolean {
  const nonEmptyChildren = Array.from(el.childNodes).filter(
    (node) => node.nodeType === Node.ELEMENT_NODE || (node.textContent ?? '').trim().length > 0,
  )
  if (nonEmptyChildren.length !== 1) return false
  const only = nonEmptyChildren[0]!
  if (only.nodeType !== Node.ELEMENT_NODE) return false
  const childEl = only as Element
  if (childEl.getAttribute('data-chat-size') === 'lg') return true
  return Boolean(childEl.querySelector('[data-chat-size="lg"]') && childEl.textContent?.trim() === childEl.querySelector('[data-chat-size="lg"]')?.textContent?.trim())
}

function serializeBlocksToMarkdown(container: Element): string {
  const blocks: string[] = []
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? '').trim()
      if (text) blocks.push(text)
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return
    const el = node as Element
    const tag = el.tagName.toLowerCase()
    if (tag === 'hr') {
      blocks.push('---')
      return
    }
    if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
      const level = Number(tag[1])
      const text = Array.from(el.childNodes).map(serializeInlineToMarkdown).join('').trim()
      if (text) blocks.push(`${'#'.repeat(level)} ${text}`)
      return
    }
    if (tag === 'pre') {
      const code = (el.textContent ?? '').replace(/\r\n?/g, '\n').replace(/\n$/, '')
      blocks.push(`\`\`\`\n${code}\n\`\`\``)
      return
    }
    if (tag === 'blockquote') {
      const inner = serializeBlocksToMarkdown(el)
      if (inner) {
        blocks.push(
          inner
            .split('\n')
            .map((line) => `> ${line}`)
            .join('\n'),
        )
      }
      return
    }
    if (tag === 'ul') {
      const items: string[] = []
      for (const child of Array.from(el.children)) {
        if (child.tagName.toLowerCase() !== 'li') continue
        const text = Array.from(child.childNodes).map(serializeInlineToMarkdown).join('').trim()
        if (text) items.push(`- ${text}`)
      }
      if (items.length) blocks.push(items.join('\n'))
      return
    }
    if (tag === 'ol') {
      const items: string[] = []
      let idx = 1
      for (const child of Array.from(el.children)) {
        if (child.tagName.toLowerCase() !== 'li') continue
        const text = Array.from(child.childNodes).map(serializeInlineToMarkdown).join('').trim()
        if (text) items.push(`${idx}. ${text}`)
        idx++
      }
      if (items.length) blocks.push(items.join('\n'))
      return
    }
    if (tag === 'p' || tag === 'div') {
      const text = Array.from(el.childNodes).map(serializeInlineToMarkdown).join('').trim()
      if (!text) return
      blocks.push(isWholeBlockLarge(el) ? `### ${text}` : text)
      return
    }
    const text = serializeInlineToMarkdown(el).trim()
    if (text) blocks.push(text)
  }

  for (const child of Array.from(container.childNodes)) {
    walk(child)
  }
  return blocks.join('\n').trim()
}

/**
 * 确定性纯函数：
 * - 纯 Markdown 消息（无有效富文本样式 `richBody`）：原样返回原始 `body` 一字不差；
 * - 富文本 `richBody` 消息：无损序列化为标准 Markdown。
 */
export function toMarkdownSource(msg: ChatFormatMessageLike): string {
  const rawRich = msg.richBody?.trim()
  if (rawRich && hasRichHtmlFormatting(rawRich) && typeof document !== 'undefined') {
    const root = document.createElement('div')
    root.innerHTML = safeChatHtml(rawRich)
    const serialized = stripZeroWidthSpaces(serializeBlocksToMarkdown(root))
    if (serialized) return serialized
  }
  return stripZeroWidthSpaces(msg.body ?? '')
}

/** 剥离 Markdown 与 HTML 符号，用于引用预览、会话列表摘要和待办标题。 */
export function stripMarkdownForPreview(text: string | null | undefined, maxLength?: number): string {
  return plainPreview(text, maxLength)
}
