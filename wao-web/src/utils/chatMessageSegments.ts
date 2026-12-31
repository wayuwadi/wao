import { safeChatHtml } from './chatFormatting'
import { chatImageType } from './chatImage'
import { chatBotCard, chatCardLink, type ChatCardLink } from './chatCard'
import { chatSnapshotCard, type SnapshotCard } from './chatSnapshot'
import { nativeEmoji } from './chatEmoji'

export interface NormalizedAttachment {
  idx: number
  fileName: string
  mediaType: string
  source: File | string
}

export type MessageSegment =
  | { kind: 'link'; link: ChatCardLink }
  | { kind: 'bot'; title: string; html: string }
  | { kind: 'snapshot'; card: SnapshotCard; item: NormalizedAttachment }
  | { kind: 'html'; html: string }
  | { kind: 'text'; text: string }
  | { kind: 'images'; items: NormalizedAttachment[]; compact?: boolean; numbers?: Map<number, number> }
  | { kind: 'file'; item: NormalizedAttachment }

export interface ForwardPayload {
  body: string
  richBody?: string
  omittedImageCount: number
}

function isImageAttachment(item: NormalizedAttachment) {
  return item.mediaType.startsWith('image/') || !!chatImageType(item.fileName, item.mediaType)
}

function hasMeaningfulHtml(el: Element): boolean {
  if (el.querySelector('[data-chat-emoji], a, code, pre, li, blockquote')) return true
  return (el.textContent ?? '').trim().length > 0
}

function hasMeaningfulNonImageContent(root: Element): boolean {
  const clone = root.cloneNode(true) as Element
  clone.querySelectorAll('[data-chat-attachment], [data-chat-attachment-key]').forEach((el) => el.remove())
  if (clone.querySelector('[data-chat-emoji], a, code, pre, blockquote')) return true
  return (clone.textContent ?? '').trim().length > 0
}

function pushAttachment(
  segments: MessageSegment[],
  item: NormalizedAttachment,
  options?: { compact?: boolean; numbers?: Map<number, number> },
) {
  if (isImageAttachment(item)) {
    const compact = Boolean(options?.compact)
    const prev = segments[segments.length - 1]
    if (prev?.kind === 'images' && Boolean(prev.compact) === compact) {
      prev.items.push(item)
      if (options?.numbers && !prev.numbers) prev.numbers = options.numbers
    } else {
      segments.push({
        kind: 'images',
        items: [item],
        ...(compact ? { compact: true } : {}),
        ...(options?.numbers ? { numbers: options.numbers } : {}),
      })
    }
  } else {
    segments.push({ kind: 'file', item })
  }
}

function pushHtml(segments: MessageSegment[], html: string) {
  const cleaned = html.trim()
  if (!cleaned) return
  const prev = segments[segments.length - 1]
  if (prev?.kind === 'html') {
    prev.html += cleaned
  } else {
    segments.push({ kind: 'html', html: cleaned })
  }
}

export function savedImageIndices(html?: string | null): number[] {
  if (!html?.includes('data-chat-attachment=')) return []
  const root = document.createElement('div')
  root.innerHTML = safeChatHtml(html)
  return Array.from(root.querySelectorAll('span[data-chat-attachment]'), el => Number(el.getAttribute('data-chat-attachment')))
}

export function draftAttachmentKeys(html: string): Set<string> {
  const keys = new Set<string>()
  if (!html || !html.includes('data-chat-attachment-key')) return keys
  const root = document.createElement('div')
  root.innerHTML = safeChatHtml(html)
  root.querySelectorAll('[data-chat-attachment-key]').forEach((el) => {
    const key = el.getAttribute('data-chat-attachment-key')
    if (key) keys.add(key)
  })
  return keys
}

export function orderedDraftImageIds(html?: string | null): string[] {
  if (!html || (!html.includes('data-chat-attachment-key') && !html.includes('data-chat-attachment='))) {
    return []
  }
  const root = document.createElement('div')
  root.innerHTML = safeChatHtml(html)
  const ids: string[] = []
  const seen = new Set<string>()
  root.querySelectorAll('span[data-chat-attachment], span[data-chat-attachment-key]').forEach((el) => {
    const saved = el.getAttribute('data-chat-attachment')
    const key = el.getAttribute('data-chat-attachment-key')
    const id = saved != null && /^\d+$/.test(saved) ? `saved:${saved}` : key ? key : ''
    if (id && !seen.has(id)) {
      seen.add(id)
      ids.push(id)
    }
  })
  return ids
}

export function serializeRichAttachments(
  html: string,
  imageMap: Map<string, File>,
  extraFiles: File[] = [],
  firstIndex = 0,
  orderedKeys?: string[],
): { html: string; files: File[]; keyToIndex: Map<string, number> } {
  const files: File[] = []
  const keyToIndex = new Map<string, number>()
  if (!html) {
    files.push(...extraFiles)
    return { html: '', files, keyToIndex }
  }
  const root = document.createElement('div')
  root.innerHTML = safeChatHtml(html)

  // 若指定了顶部缩略图顺序，则先按该顺序为活跃节点分配稳定 idx，确保发送后 #1..#K 与顶部顺序一致。
  if (orderedKeys?.length) {
    const present = new Set<string>()
    root.querySelectorAll('[data-chat-attachment-key]').forEach((el) => {
      const key = el.getAttribute('data-chat-attachment-key') || ''
      if (key && imageMap.has(key)) present.add(key)
    })
    for (const key of orderedKeys) {
      if (!present.has(key) || keyToIndex.has(key)) continue
      const file = imageMap.get(key)
      if (!file) continue
      keyToIndex.set(key, firstIndex + files.length)
      files.push(file)
    }
  }

  root.querySelectorAll('[data-chat-attachment-key]').forEach((el) => {
    const key = el.getAttribute('data-chat-attachment-key') || ''
    const file = imageMap.get(key)
    if (!file) {
      el.remove()
      return
    }
    let idx = keyToIndex.get(key)
    if (idx === undefined) {
      idx = firstIndex + files.length
      keyToIndex.set(key, idx)
      files.push(file)
    }
    el.removeAttribute('data-chat-attachment-key')
    el.setAttribute('data-chat-attachment', String(idx))
    el.setAttribute('aria-label', file.name)
    el.textContent = ''
  })
  files.push(...extraFiles)
  return { html: root.innerHTML, files, keyToIndex }
}

const IMAGE_PLACEHOLDER_STRIP_RE = /[ \t]*\[图片\s*#\d+\][ \t]*/g

export function stripImagePlaceholders(text: string): string {
  return text
    .replace(IMAGE_PLACEHOLDER_STRIP_RE, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

export function buildPlainBodyWithImagePlaceholders(
  html: string,
  numberByIndex?: ReadonlyMap<number, number>,
  numberByKey?: ReadonlyMap<string, number>,
): string {
  if (!html) return ''
  const root = document.createElement('div')
  root.innerHTML = safeChatHtml(html)
  if (!hasMeaningfulNonImageContent(root)) return ''

  let fallbackCounter = 0
  const serializeNode = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      return node.textContent ?? ''
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return ''
    const el = node as Element
    const tag = el.tagName.toLowerCase()
    if (tag === 'br') return '\n'
    if (el.hasAttribute('data-chat-emoji')) {
      const label = el.getAttribute('aria-label') || el.textContent?.replace(/^\[|\]$/g, '') || ''
      const key = el.getAttribute('data-chat-emoji') || ''
      return label ? `[${label}]` : nativeEmoji[key] || ''
    }
    if (el.hasAttribute('data-chat-attachment') || el.hasAttribute('data-chat-attachment-key')) {
      const rawIdx = el.getAttribute('data-chat-attachment')
      const key = el.getAttribute('data-chat-attachment-key') || ''
      let num: number | undefined
      if (rawIdx != null && /^\d+$/.test(rawIdx)) {
        num = numberByIndex?.get(Number(rawIdx))
      } else if (key) {
        num = numberByKey?.get(key)
      }
      if (!num) num = ++fallbackCounter
      return `\u0000[图片 #${num}]\u0000`
    }
    let inner = ''
    for (const child of Array.from(el.childNodes)) {
      inner += serializeNode(child)
    }
    return inner
  }

  const normalizeLine = (raw: string): string => {
    let result = raw.replace(/\u0000(\[图片 #\d+\])\u0000/g, (match, token: string, offset: number, full: string) => {
      const before = offset > 0 ? full[offset - 1] : ''
      const after = offset + match.length < full.length ? full[offset + match.length] : ''
      const needSpaceBefore = Boolean(before && !/[\s\u0000]/.test(before))
      const needSpaceAfter = Boolean(after && !/\s/.test(after))
      return `${needSpaceBefore ? ' ' : ''}${token}${needSpaceAfter ? ' ' : ''}`
    })
    result = result.replace(/\u0000/g, '').replace(/[ \t]{2,}/g, ' ')
    return result.trimEnd()
  }

  const blocks: string[] = []
  const collectBlock = (el: Element) => {
    const tag = el.tagName.toLowerCase()
    if (tag === 'ul' || tag === 'ol') {
      for (const li of Array.from(el.children)) {
        blocks.push(normalizeLine(serializeNode(li)))
      }
      return
    }
    blocks.push(normalizeLine(serializeNode(el)))
  }

  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      const line = normalizeLine(child.textContent ?? '')
      if (line.trim()) blocks.push(line)
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      collectBlock(child as Element)
    }
  }

  // 去掉首尾完全空白的行
  while (blocks.length && !blocks[0]!.trim()) blocks.shift()
  while (blocks.length && !blocks[blocks.length - 1]!.trim()) blocks.pop()
  return blocks.join('\n').trim()
}

export function hasOnlyInlineImages(html?: string | null): boolean {
  if (!html || (!html.includes('data-chat-attachment') && !html.includes('data-chat-attachment-key'))) {
    return false
  }
  const root = document.createElement('div')
  root.innerHTML = safeChatHtml(html)
  const hasImages = root.querySelectorAll('[data-chat-attachment], [data-chat-attachment-key]').length > 0
  return hasImages && !hasMeaningfulNonImageContent(root)
}

export function prepareForwardPayload(
  message: { body: string; richBody?: string | null },
  imageIndices?: number[],
): ForwardPayload {
  const rawBody = (message.body ?? '').trim()
  const rawRich = message.richBody ? safeChatHtml(message.richBody) : ''
  if (!rawRich || !rawRich.includes('data-chat-attachment')) {
    return {
      body: rawBody,
      ...(rawRich ? { richBody: rawRich } : {}),
      omittedImageCount: 0,
    }
  }
  const root = document.createElement('div')
  root.innerHTML = rawRich
  const nodes = Array.from(root.querySelectorAll('span[data-chat-attachment]'))
  const sortedIndices = imageIndices?.length
    ? [...new Set(imageIndices)].sort((a, b) => a - b)
    : [...new Set(nodes.map((el) => Number(el.getAttribute('data-chat-attachment'))).filter(Number.isInteger))].sort(
        (a, b) => a - b,
      )
  const numberByIdx = new Map(sortedIndices.map((idx, i) => [idx, i + 1]))
  let omitted = 0
  for (const el of nodes) {
    const idx = Number(el.getAttribute('data-chat-attachment'))
    const num = numberByIdx.get(idx) ?? ++omitted
    if (numberByIdx.has(idx)) omitted++
    const prevText = el.previousSibling?.textContent ?? ''
    const nextText = el.nextSibling?.textContent ?? ''
    const prefix = prevText && !/\s$/.test(prevText) ? ' ' : ''
    const suffix = nextText && !/^\s/.test(nextText) ? ' ' : ''
    el.replaceWith(document.createTextNode(`${prefix}[图片 #${num} · 转发已省略]${suffix}`))
  }
  const fallbackBody = buildPlainBodyWithImagePlaceholders(rawRich, numberByIdx)
  const cleanedBody = rawBody || fallbackBody || `[已省略 ${omitted} 张图片]`
  const cleanedRich = root.innerHTML.trim()
  return {
    body: cleanedBody,
    ...(cleanedRich ? { richBody: cleanedRich } : {}),
    omittedImageCount: omitted,
  }
}

export function buildImageNumberMap(attachments: NormalizedAttachment[]): Map<number, number> {
  const imageItems = attachments
    .filter((item) => isImageAttachment(item))
    .slice()
    .sort((a, b) => a.idx - b.idx)
  return new Map(imageItems.map((item, i) => [item.idx, i + 1]))
}

export function buildMessageSegments(input: {
  body: string
  richBody?: string | null
  bot?: boolean
  attachments: NormalizedAttachment[]
}): MessageSegment[] {
  const segments: MessageSegment[] = []
  const attachments = input.attachments
  if (!input.richBody && attachments.length >= 1) {
    const primary = attachments.find((a) => a.idx === 0)
    if (primary) {
      const card = chatSnapshotCard(input.body, primary.fileName)
      if (card) {
        if (card.version === 2) {
          const extras = attachments
            .filter((a) => a.idx >= 1)
            .sort((a, b) => a.idx - b.idx)
          if (extras.every((a) => isImageAttachment(a))) {
            return [
              {
                kind: 'snapshot',
                card: { ...card, imageCount: extras.length, images: extras },
                item: primary,
              },
            ]
          }
        } else if (attachments.length === 1) {
          return [{ kind: 'snapshot', card, item: primary }]
        }
      }
    }
  }
  const byIdx = new Map(attachments.map((item) => [item.idx, item]))
  const used = new Set<number>()
  const rich = input.richBody ? safeChatHtml(input.richBody) : ''

  if (!attachments.length) {
    if (input.bot && rich) {
      const card = chatBotCard(rich)
      if (card) return [{ kind: 'bot', ...card }]
    } else if (!input.bot) {
      const link = chatCardLink(input.body, rich)
      if (link) return [{ kind: 'link', link }]
    }
  }

  if (rich && rich.includes('data-chat-attachment')) {
    const root = document.createElement('div')
    root.innerHTML = rich

    const emitElement = (el: Element) => {
      if (el.hasAttribute('data-chat-attachment')) {
        const idx = Number(el.getAttribute('data-chat-attachment'))
        const item = Number.isInteger(idx) ? byIdx.get(idx) : undefined
        if (item && !used.has(idx)) {
          used.add(idx)
          pushAttachment(segments, item)
        }
        return
      }
      if (!el.querySelector('[data-chat-attachment]')) {
        if (hasMeaningfulHtml(el)) pushHtml(segments, el.outerHTML)
        return
      }
      const tag = el.tagName.toLowerCase()
      let buffer: HTMLElement | null = null
      const flushBuffer = () => {
        if (!buffer) return
        if (hasMeaningfulHtml(buffer)) pushHtml(segments, buffer.outerHTML)
        buffer = null
      }
      const ensureBuffer = () => {
        if (!buffer) {
          buffer = document.createElement(
            tag === 'p' || tag === 'blockquote' || tag === 'li' ? tag : 'p',
          )
        }
        return buffer
      }
      for (const child of Array.from(el.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) {
          if ((child.textContent ?? '').length > 0) {
            ensureBuffer().appendChild(child.cloneNode(true))
          }
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          const childEl = child as Element
          if (
            childEl.hasAttribute('data-chat-attachment') ||
            childEl.querySelector('[data-chat-attachment]')
          ) {
            flushBuffer()
            emitElement(childEl)
          } else {
            ensureBuffer().appendChild(childEl.cloneNode(true))
          }
        }
      }
      flushBuffer()
    }

    for (const child of Array.from(root.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = child.textContent?.trim()
        if (text) {
          const paragraph = document.createElement('p')
          paragraph.textContent = text
          pushHtml(segments, paragraph.outerHTML)
        }
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        emitElement(child as Element)
      }
    }

    for (const item of attachments) {
      if (!used.has(item.idx)) pushAttachment(segments, item)
    }
    return segments
  }

  for (const item of attachments) {
    pushAttachment(segments, item)
  }
  if (rich) {
    pushHtml(segments, rich)
  } else if (input.body) {
    segments.push({ kind: 'text', text: input.body })
  }
  return segments
}

/**
 * 方案 A（段落聚合紧凑混排）聊天气泡展示段构建：
 * - 纯图片消息保持经典展示（compact: false）；
 * - 图文混排消息按段落聚合：段内保留可点 `[🖼 #N]` 内联徽章不断句，该段关联图片紧跟在段下方紧凑横排并带 `#N` 角标。
 */
export function buildBubbleSegments(input: {
  body: string
  richBody?: string | null
  bot?: boolean
  attachments: NormalizedAttachment[]
}): MessageSegment[] {
  const attachments = input.attachments
  const rich = input.richBody ? safeChatHtml(input.richBody) : ''

  // 无内联图片占位时，直接沿用标准段（纯图、纯文、卡片、普通多附件等保持原有行为）
  if (!rich || !rich.includes('data-chat-attachment')) {
    return buildMessageSegments(input)
  }

  const root = document.createElement('div')
  root.innerHTML = rich
  const hasText = hasMeaningfulNonImageContent(root)

  // 纯图片（富文本里只有图片占位无文字）：保持经典纯图 / 多图网格
  if (!hasText) {
    return buildMessageSegments(input)
  }

  const byIdx = new Map(attachments.map((item) => [item.idx, item]))
  const numbers = buildImageNumberMap(attachments)
  const used = new Set<number>()
  const segments: MessageSegment[] = []

  const processBlock = (el: Element) => {
    const placeholders = Array.from(el.querySelectorAll('span[data-chat-attachment]'))
    if (el.matches('span[data-chat-attachment]')) {
      placeholders.unshift(el)
    }
    if (!placeholders.length) {
      if (hasMeaningfulHtml(el)) pushHtml(segments, el.outerHTML)
      return
    }

    const blockImages: NormalizedAttachment[] = []
    const blockFiles: NormalizedAttachment[] = []

    const clone = el.cloneNode(true) as Element
    const clonePlaceholders = clone.matches('span[data-chat-attachment]')
      ? [clone]
      : Array.from(clone.querySelectorAll('span[data-chat-attachment]'))

    for (const node of clonePlaceholders) {
      const idx = Number(node.getAttribute('data-chat-attachment'))
      const item = Number.isInteger(idx) ? byIdx.get(idx) : undefined
      if (!item) {
        node.remove()
        continue
      }
      if (isImageAttachment(item)) {
        const num = numbers.get(idx)
        if (!used.has(idx)) {
          used.add(idx)
          blockImages.push(item)
        }
        if (num != null) {
          // 留给 ChatMessageText 渲染为轻量可点内联 `#N` 徽章
          node.setAttribute('aria-label', `${num}:${item.fileName}`)
        }
      } else {
        if (!used.has(idx)) {
          used.add(idx)
          blockFiles.push(item)
        }
        node.remove()
      }
    }

    if (hasMeaningfulNonImageContent(clone)) {
      segments.push({ kind: 'html', html: clone.outerHTML })
    }
    if (blockImages.length) {
      segments.push({ kind: 'images', items: blockImages, compact: true, numbers })
    }
    for (const file of blockFiles) {
      segments.push({ kind: 'file', item: file })
    }
  }

  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      const text = child.textContent?.trim()
      if (text) {
        const p = document.createElement('p')
        p.textContent = text
        pushHtml(segments, p.outerHTML)
      }
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      processBlock(child as Element)
    }
  }

  // 兜底：未被 richBody 引用的额外附件按原序追加
  for (const item of attachments) {
    if (!used.has(item.idx)) {
      pushAttachment(segments, item, { compact: isImageAttachment(item), numbers })
    }
  }

  return segments
}
