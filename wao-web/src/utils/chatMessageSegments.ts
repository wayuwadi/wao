import { safeChatHtml } from './chatFormatting'
import { chatImageType } from './chatImage'
import { chatBotCard, chatCardLink, type ChatCardLink } from './chatCard'
import { chatSnapshotCard, type SnapshotCard } from './chatSnapshot'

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
  | { kind: 'images'; items: NormalizedAttachment[] }
  | { kind: 'file'; item: NormalizedAttachment }

function isImageAttachment(item: NormalizedAttachment) {
  return item.mediaType.startsWith('image/') || !!chatImageType(item.fileName, item.mediaType)
}

function hasMeaningfulHtml(el: Element): boolean {
  if (el.querySelector('[data-chat-emoji], a, code, pre, li, blockquote')) return true
  return (el.textContent ?? '').trim().length > 0
}

function pushAttachment(segments: MessageSegment[], item: NormalizedAttachment) {
  if (isImageAttachment(item)) {
    const prev = segments[segments.length - 1]
    if (prev?.kind === 'images') {
      prev.items.push(item)
    } else {
      segments.push({ kind: 'images', items: [item] })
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

export function serializeRichAttachments(
  html: string,
  imageMap: Map<string, File>,
  extraFiles: File[] = [],
  firstIndex = 0,
): { html: string; files: File[] } {
  const files: File[] = []
  if (!html) {
    files.push(...extraFiles)
    return { html: '', files }
  }
  const root = document.createElement('div')
  root.innerHTML = safeChatHtml(html)
  root.querySelectorAll('[data-chat-attachment-key]').forEach((el) => {
    const key = el.getAttribute('data-chat-attachment-key') || ''
    const file = imageMap.get(key)
    if (!file) {
      el.remove()
      return
    }
    const idx = firstIndex + files.length
    files.push(file)
    el.removeAttribute('data-chat-attachment-key')
    el.setAttribute('data-chat-attachment', String(idx))
    el.setAttribute('aria-label', file.name)
    el.textContent = ''
  })
  files.push(...extraFiles)
  return { html: root.innerHTML, files }
}

export function buildMessageSegments(input: {
  body: string
  richBody?: string | null
  bot?: boolean
  attachments: NormalizedAttachment[]
}): MessageSegment[] {
  const segments: MessageSegment[] = []
  const attachments = input.attachments
  if (!input.richBody && attachments.length === 1 && attachments[0]?.idx === 0) {
    const item = attachments[0]
    const card = chatSnapshotCard(input.body, item.fileName)
    if (card) return [{ kind: 'snapshot', card, item }]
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
