import { fileUrl, type MaterializeChatImageRef, type Message } from '@/api/conversations'
import { nativeEmoji } from '@/utils/chatEmoji'
import { safeChatHtml } from '@/utils/chatFormatting'
import { chatImageType } from '@/utils/chatImage'
import { savedImageIndices, type MessageSegment } from '@/utils/chatMessageSegments'

export interface ChatNoteAttachment {
  idx: number
  fileName: string
  mediaType: string
}

export interface ChatNotePayload {
  title: string
  markdown: string
}

export interface ChatTodoPayload {
  title: string
  desc: string
}

export type MaterializedImageUrlMap = ReadonlyMap<string, string>

const GENERIC_IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|bmp)$/i
const GENERIC_IMAGE_STEM_RE =
  /^(?:image|img|photo|picture|pic|clipboard|paste|pasted(?:[-_ ]?image)?|screenshot|screen[-_ ]?shot|capture|blob|untitled|wao截图|微信图片|图片|截图|截屏|照片|未命名)(?:[-_ .]*(?:\d+|\(\d+\)|copy|副本|at[-_ .\d]+|@\dx))*$/i
const CAMERA_IMAGE_STEM_RE = /^(?:wx|img|pxl|dsc|dcim)[-_]?\d[\d_-]*(?:@\dx)?$/i

export function chatAttachmentKey(seq: number, idx: number): string {
  return `${seq}:${idx}`
}

export function isChatImageAttachment(att: ChatNoteAttachment): boolean {
  return att.mediaType.startsWith('image/') || !!chatImageType(att.fileName, att.mediaType)
}

export function isGenericImageFileName(fileName: string): boolean {
  const trimmed = fileName.trim()
  if (!trimmed || !GENERIC_IMAGE_EXT_RE.test(trimmed)) return false
  const stem = trimmed.replace(GENERIC_IMAGE_EXT_RE, '').trim()
  if (!stem) return true
  return GENERIC_IMAGE_STEM_RE.test(stem) || CAMERA_IMAGE_STEM_RE.test(stem)
}

export function collectChatImageRefs(
  messages: Message[],
  attachmentsFor: (m: Message) => ChatNoteAttachment[],
): MaterializeChatImageRef[] {
  const seen = new Set<string>()
  const refs: MaterializeChatImageRef[] = []
  for (const m of messages) {
    if (m.recalled || m.seq <= 0) continue
    for (const att of attachmentsFor(m)) {
      if (!isChatImageAttachment(att)) continue
      const key = chatAttachmentKey(m.seq, att.idx)
      if (seen.has(key)) continue
      seen.add(key)
      refs.push({ seq: m.seq, idx: att.idx })
    }
  }
  return refs
}

function escapeMarkdownLabel(name: string): string {
  return name.replace(/\[/g, '\\[').replace(/\]/g, '\\]').replace(/[\r\n]+/g, ' ').trim() || '附件'
}

function formatAttachmentMarkdown(
  roomId: string,
  seq: number,
  att: ChatNoteAttachment,
  imageUrls?: MaterializedImageUrlMap,
): string {
  const label = escapeMarkdownLabel(att.fileName)
  if (isChatImageAttachment(att)) {
    const url = imageUrls?.get(chatAttachmentKey(seq, att.idx)) || fileUrl(roomId, seq, att.idx)
    return `![${label}](${url})`
  }
  const url = fileUrl(roomId, seq, att.idx)
  return `[附件 · ${label}](${url})`
}

function truncateTitle(raw: string, maxLength = 30): string {
  const normalized = raw.trim()
  if (!normalized) return ''
  const chars = Array.from(normalized)
  return chars.length > maxLength ? `${chars.slice(0, maxLength).join('')}…` : normalized
}

function truncatePlain(raw: string, maxLength = 80): string {
  const normalized = raw.trim()
  if (!normalized) return ''
  return Array.from(normalized).slice(0, maxLength).join('')
}

function firstNonEmptyLine(text: string): string {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed) return trimmed
  }
  return ''
}

function extractHtmlSegmentText(rawHtml: string): string {
  const safe = safeChatHtml(rawHtml)
  const root = document.createElement('div')
  root.innerHTML = safe
  root.querySelectorAll('[data-chat-attachment], [data-chat-attachment-key]').forEach((node) => node.remove())
  root.querySelectorAll<HTMLElement>('span[data-chat-emoji]').forEach((node) => {
    const key = node.getAttribute('data-chat-emoji') || ''
    const label = node.getAttribute('aria-label') || node.textContent?.replace(/^\[|\]$/g, '') || ''
    node.replaceWith(nativeEmoji[key] || (label ? `[${label}]` : ''))
  })
  root.querySelectorAll('br').forEach((br) => br.replaceWith('\n'))
  root.querySelectorAll('p, li, div, blockquote, pre').forEach((el) => {
    if (el.nextSibling) el.append('\n')
  })
  return (root.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim()
}

function pickAttachmentTitle(attachments: ChatNoteAttachment[]): string {
  for (const att of attachments) {
    if (!isChatImageAttachment(att) || !isGenericImageFileName(att.fileName)) {
      const name = att.fileName.trim()
      if (name) return name
    }
  }
  return ''
}

function buildMessageContent(
  roomId: string,
  message: Message,
  attachments: ChatNoteAttachment[],
  segments?: MessageSegment[],
  imageUrls?: MaterializedImageUrlMap,
): string {
  const attachmentByIdx = new Map(attachments.map((att) => [att.idx, att]))
  const allAttachmentMarkdown = attachments.map((att) =>
    formatAttachmentMarkdown(roomId, message.seq, att, imageUrls),
  )
  const hasInlineRichImages = Boolean(
    message.richBody && savedImageIndices(message.richBody).length > 0 && segments?.length,
  )

  if (hasInlineRichImages && segments) {
    const parts: string[] = []
    const usedIdx = new Set<number>()
    let hasText = false
    for (const seg of segments) {
      if (seg.kind === 'html') {
        const text = extractHtmlSegmentText(seg.html)
        if (text) {
          parts.push(text)
          hasText = true
        }
      } else if (seg.kind === 'text') {
        const text = seg.text.trim()
        if (text) {
          parts.push(text)
          hasText = true
        }
      } else if (seg.kind === 'images') {
        for (const item of seg.items) {
          const att = attachmentByIdx.get(item.idx) ?? {
            idx: item.idx,
            fileName: item.fileName,
            mediaType: item.mediaType,
          }
          usedIdx.add(att.idx)
          parts.push(formatAttachmentMarkdown(roomId, message.seq, att, imageUrls))
        }
      } else if (seg.kind === 'file') {
        const att = attachmentByIdx.get(seg.item.idx) ?? {
          idx: seg.item.idx,
          fileName: seg.item.fileName,
          mediaType: seg.item.mediaType,
        }
        usedIdx.add(att.idx)
        parts.push(formatAttachmentMarkdown(roomId, message.seq, att, imageUrls))
      } else if (seg.kind === 'link' || seg.kind === 'bot' || seg.kind === 'snapshot') {
        const text = message.body.trim()
        if (text && !hasText) {
          parts.push(text)
          hasText = true
        }
      }
    }
    if (message.body.trim() && !hasText) {
      return [message.body.trim(), ...allAttachmentMarkdown].join('\n\n')
    }
    for (const att of attachments) {
      if (!usedIdx.has(att.idx)) {
        parts.push(formatAttachmentMarkdown(roomId, message.seq, att, imageUrls))
      }
    }
    return parts.join('\n\n').trim()
  }

  const parts: string[] = []
  const bodyText = message.body.trim()
  if (bodyText) parts.push(bodyText)
  parts.push(...allAttachmentMarkdown)
  return parts.join('\n\n').trim()
}

export function buildChatNotePayload(input: {
  roomId: string
  roomTitle: string
  messages: Message[]
  attachmentsFor: (m: Message) => ChatNoteAttachment[]
  segmentsFor?: (m: Message) => MessageSegment[] | undefined
  imageUrls?: MaterializedImageUrlMap
}): ChatNotePayload {
  const valid = input.messages.filter((m) => !m.recalled && m.seq > 0)
  if (!valid.length) return { title: '', markdown: '' }

  const roomTitle = input.roomTitle.trim()
  if (valid.length === 1) {
    const only = valid[0]!
    const attachments = input.attachmentsFor(only)
    const markdown = buildMessageContent(
      input.roomId,
      only,
      attachments,
      input.segmentsFor?.(only),
      input.imageUrls,
    )
    const imageCount = attachments.filter(isChatImageAttachment).length
    const imageFallbackTitle = imageCount
      ? imageCount > 1
        ? roomTitle
          ? `${roomTitle} · 图片小记（${imageCount} 张）`
          : `图片小记（${imageCount} 张）`
        : roomTitle
          ? `${roomTitle} · 图片小记`
          : '图片小记'
      : ''
    const fallbackTitle = roomTitle ? `${roomTitle} · 讨论记录` : '未命名小记'
    const title =
      truncateTitle(firstNonEmptyLine(only.body)) ||
      truncateTitle(pickAttachmentTitle(attachments)) ||
      imageFallbackTitle ||
      fallbackTitle
    return { title, markdown }
  }

  const sections = valid
    .map((m) => {
      const content = buildMessageContent(
        input.roomId,
        m,
        input.attachmentsFor(m),
        input.segmentsFor?.(m),
        input.imageUrls,
      )
      if (!content) return ''
      if (content.startsWith('![')) {
        return `[${m.seq}] ${m.author}\n\n${content}`
      }
      return `[${m.seq}] ${m.author} · ${content}`
    })
    .filter(Boolean)

  return {
    title: roomTitle ? `${roomTitle} · 讨论记录` : '讨论记录',
    markdown: sections.join('\n\n'),
  }
}

export function buildChatTodoPayload(input: {
  roomId: string
  roomTitle?: string
  messages: Message[]
  attachmentsFor: (m: Message) => ChatNoteAttachment[]
  segmentsFor?: (m: Message) => MessageSegment[] | undefined
  imageUrls?: MaterializedImageUrlMap
}): ChatTodoPayload {
  const valid = input.messages.filter((m) => !m.recalled && m.seq > 0)
  if (!valid.length) return { title: '', desc: '' }

  let title = ''
  for (const m of valid) {
    const bodyLine = firstNonEmptyLine(m.body)
    if (bodyLine) {
      title = truncatePlain(bodyLine, 80)
      break
    }
    if (m.richBody) {
      const richLine = firstNonEmptyLine(extractHtmlSegmentText(m.richBody))
      if (richLine) {
        title = truncatePlain(richLine, 80)
        break
      }
    }
  }

  if (!title) {
    const allAttachments = valid.flatMap((m) => input.attachmentsFor(m))
    const meaningfulName = pickAttachmentTitle(allAttachments)
    if (meaningfulName) {
      title = truncatePlain(meaningfulName, 80)
    } else {
      const imageCount = allAttachments.filter(isChatImageAttachment).length
      if (imageCount > 0) {
        const room = (input.roomTitle ?? '').trim()
        title =
          imageCount > 1
            ? room
              ? `${room} · 图片待办（${imageCount} 张）`
              : `图片待办（${imageCount} 张）`
            : room
              ? `${room} · 图片待办`
              : '图片待办'
      } else {
        title = '附件'
      }
    }
  }

  const desc = valid
    .map((m) => {
      const header = `${m.author} · ${m.createdAt}`
      const content = buildMessageContent(
        input.roomId,
        m,
        input.attachmentsFor(m),
        input.segmentsFor?.(m),
        input.imageUrls,
      )
      return [header, content].filter(Boolean).join('\n\n')
    })
    .join('\n\n')

  return { title, desc }
}
