import { fileUrl, type Message } from '@/api/conversations'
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

function escapeMarkdownLabel(name: string): string {
  return name.replace(/\[/g, '\\[').replace(/\]/g, '\\]').replace(/[\r\n]+/g, ' ').trim() || '附件'
}

function isImageAttachment(att: ChatNoteAttachment): boolean {
  return att.mediaType.startsWith('image/') || !!chatImageType(att.fileName, att.mediaType)
}

function formatAttachmentMarkdown(roomId: string, seq: number, att: ChatNoteAttachment): string {
  const label = escapeMarkdownLabel(att.fileName)
  const url = fileUrl(roomId, seq, att.idx)
  return isImageAttachment(att) ? `![${label}](${url})` : `[附件 · ${label}](${url})`
}

function truncateTitle(raw: string, maxLength = 30): string {
  const normalized = raw.trim()
  if (!normalized) return ''
  const chars = Array.from(normalized)
  return chars.length > maxLength ? `${chars.slice(0, maxLength).join('')}…` : normalized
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

function buildMessageContent(
  roomId: string,
  message: Message,
  attachments: ChatNoteAttachment[],
  segments?: MessageSegment[],
): string {
  const attachmentByIdx = new Map(attachments.map((att) => [att.idx, att]))
  const allAttachmentMarkdown = attachments.map((att) => formatAttachmentMarkdown(roomId, message.seq, att))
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
          parts.push(formatAttachmentMarkdown(roomId, message.seq, att))
        }
      } else if (seg.kind === 'file') {
        const att = attachmentByIdx.get(seg.item.idx) ?? {
          idx: seg.item.idx,
          fileName: seg.item.fileName,
          mediaType: seg.item.mediaType,
        }
        usedIdx.add(att.idx)
        parts.push(formatAttachmentMarkdown(roomId, message.seq, att))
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
        parts.push(formatAttachmentMarkdown(roomId, message.seq, att))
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
}): ChatNotePayload {
  const valid = input.messages.filter((m) => !m.recalled && m.seq > 0)
  if (!valid.length) return { title: '', markdown: '' }

  const roomTitle = input.roomTitle.trim()
  if (valid.length === 1) {
    const only = valid[0]!
    const attachments = input.attachmentsFor(only)
    const markdown = buildMessageContent(input.roomId, only, attachments, input.segmentsFor?.(only))
    const fallbackTitle = roomTitle ? `${roomTitle} · 讨论记录` : '未命名小记'
    const title =
      truncateTitle(firstNonEmptyLine(only.body)) ||
      truncateTitle(attachments[0]?.fileName ?? '') ||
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
      )
      if (!content) return ''
      return `[${m.seq}] ${m.author} · ${content}`
    })
    .filter(Boolean)

  return {
    title: roomTitle ? `${roomTitle} · 讨论记录` : '讨论记录',
    markdown: sections.join('\n\n'),
  }
}
