import { fileUrl, type Message, type MessageAttachment, type MessageConversion, type Room } from '@/api/conversations'
import { http } from '@/api/http'
import { chatImageType } from '@/utils/chatImage'
import { buildMessageSegments, stripImagePlaceholders, type NormalizedAttachment } from '@/utils/chatMessageSegments'
import type { OrcaSendMode, OrcaStageAttachment } from '@/utils/desktopHost'

export const MAX_ORCA_ATTACHMENT_BYTES = 20 * 1024 * 1024
export const MAX_ORCA_SELECT_MESSAGES = 60
export const ORCA_CONVERSION_LABEL_MAX_CHARS = 24
export const ORCA_CONVERSION_TARGET_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

const ONE_WAY_NOTE =
  '> 说明：此消息由 WAO 客户端单向转交，无需调用 orca orchestration reply 回复发件人，直接在当前对话响应并按正常流程推进即可。'

export type OrcaConversionStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'revoked'

export interface ChatOrcaAttachmentItem {
  id: string
  seq: number
  idx: number
  marker: string
  fileName: string
  mediaType: string
  path: string
  isImage: boolean
  isQuote: boolean
  selectable: boolean
  disabledReason?: string
}

export interface ChatOrcaQuoteItem {
  seq: number
  replySeq: number
  author: string
  text: string
  hasImage: boolean
}

export interface ChatOrcaMessageItem {
  seq: number
  author: string
  createdAt: string
  textWithMarkers: string
  rawBody: string
}

export interface ChatOrcaHandoffPayload {
  roomId: string
  roomTitle: string
  direct: boolean
  seqs: number[]
  messages: ChatOrcaMessageItem[]
  quotes: ChatOrcaQuoteItem[]
  attachments: ChatOrcaAttachmentItem[]
}

export interface OrcaHandoffPrefs {
  botId: string
  mode: OrcaSendMode
}

export interface OrcaLocalRecord {
  botId: string
  botName: string
  chatId?: string
  handoffId?: string
  mode: OrcaSendMode
  sentAt: number
}

export interface OrcaJumpTarget {
  botId?: string
  botName?: string
  chatId?: string
  environment?: string
}

export function resolveOrcaJumpTarget(
  item: Pick<MessageConversion, 'kind' | 'mine' | 'targetId' | 'meta'>,
  localRecord?: OrcaLocalRecord | null,
): OrcaJumpTarget | null {
  if (item.kind !== 'orca' || !item.mine) return null
  const metaLabel = (item.meta?.label ?? '').trim()
  const metaBotId = (item.meta?.botId ?? '').trim()
  const metaBotName = (item.meta?.botName ?? '').trim()
  const metaChatId = (item.meta?.chatId ?? '').trim()
  const metaEnv = (item.meta?.environment ?? '').trim()

  const localMatches = Boolean(
    localRecord &&
      ((item.targetId && localRecord.handoffId && localRecord.handoffId === item.targetId) ||
        !metaLabel ||
        localRecord.botName === metaLabel ||
        sanitizeOrcaDisplayLabel(localRecord.botName) === metaLabel),
  )

  const botId = metaBotId || (localMatches ? localRecord?.botId?.trim() : '') || undefined
  const botName =
    metaBotName ||
    (localMatches ? localRecord?.botName?.trim() : '') ||
    (metaLabel && metaLabel !== 'Orca' ? metaLabel : '') ||
    undefined
  const chatId = metaChatId || (localMatches ? localRecord?.chatId?.trim() : '') || undefined
  const environment = metaEnv || undefined

  if (!botId && !botName) return null
  return {
    ...(botId ? { botId } : {}),
    ...(botName ? { botName } : {}),
    ...(chatId ? { chatId } : {}),
    ...(environment ? { environment } : {}),
  }
}

function isAudioOrVideo(fileName: string, mediaType: string): boolean {
  const mime = mediaType.toLowerCase()
  if (mime.startsWith('audio/') || mime.startsWith('video/')) return true
  return /\.(mp3|m4a|wav|ogg|oga|opus|aac|flac|mp4|mov|m4v|webm|ogv)$/i.test(fileName)
}

function isImageFile(fileName: string, mediaType: string): boolean {
  return mediaType.toLowerCase().startsWith('image/') || Boolean(chatImageType(fileName, mediaType))
}

function htmlSnippetToText(html: string): string {
  if (typeof document !== 'undefined') {
    const root = document.createElement('div')
    root.innerHTML = html
    root.querySelectorAll('br').forEach((br) => br.replaceWith('\n'))
    root.querySelectorAll('p, li, div, blockquote').forEach((block) => {
      if (block.nextSibling) block.append('\n')
    })
    return (root.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim()
  }
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|div|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function collectAttachmentsForMessage(
  message: Message,
  pageAttachments: MessageAttachment[],
): Array<{ idx: number; fileName: string; mediaType: string }> {
  const list: Array<{ idx: number; fileName: string; mediaType: string }> = []
  if (message.fileName) {
    list.push({ idx: 0, fileName: message.fileName, mediaType: message.mediaType || '' })
  }
  for (const extra of pageAttachments) {
    if (extra.seq === message.seq && !list.some((item) => item.idx === extra.idx)) {
      list.push({
        idx: extra.idx,
        fileName: extra.fileName,
        mediaType: extra.mediaType || '',
      })
    }
  }
  return list.sort((a, b) => a.idx - b.idx)
}

function evaluateAttachmentSelectability(
  fileName: string,
  mediaType: string,
  byteSize?: number,
): { selectable: boolean; disabledReason?: string } {
  if (isAudioOrVideo(fileName, mediaType)) {
    return { selectable: false, disabledReason: '暂不支持直接附带音视频文件' }
  }
  if (typeof byteSize === 'number' && byteSize > MAX_ORCA_ATTACHMENT_BYTES) {
    return { selectable: false, disabledReason: '超过 20 MB 上限' }
  }
  return { selectable: true }
}

function formatMessageTime(iso: string): string {
  if (!iso) return ''
  return iso.replace('T', ' ').slice(0, 16)
}

export function extractChatOrcaPayload(input: {
  room: Pick<Room, 'id' | 'direct'>
  roomTitle: string
  messages: Message[]
  pageAttachments: MessageAttachment[]
  allRows: Message[]
  attachmentSizes?: Record<string, number>
}): ChatOrcaHandoffPayload {
  const validMessages = input.messages
    .filter((m) => !m.recalled && m.seq > 0)
    .slice()
    .sort((a, b) => a.seq - b.seq)
  const rowsBySeq = new Map<number, Message>()
  for (const row of input.allRows) {
    if (row.seq > 0) rowsBySeq.set(row.seq, row)
  }

  let imageCounter = 0
  let fileCounter = 0
  const attachments: ChatOrcaAttachmentItem[] = []
  const seenAttachmentKeys = new Set<string>()
  const quotes: ChatOrcaQuoteItem[] = []
  const messages: ChatOrcaMessageItem[] = []

  const registerAttachment = (
    seq: number,
    idx: number,
    fileName: string,
    mediaType: string,
    isQuote: boolean,
  ): ChatOrcaAttachmentItem => {
    const key = `${seq}:${idx}`
    const existing = attachments.find((a) => a.id === key)
    if (existing) return existing
    const isImage = isImageFile(fileName, mediaType)
    let marker: string
    if (isQuote) {
      marker = isImage ? '[引用图]' : '[引用文件]'
    } else if (isImage) {
      imageCounter += 1
      marker = `[图${imageCounter}]`
    } else {
      fileCounter += 1
      marker = `[文件${fileCounter}]`
    }
    const path = fileUrl(input.room.id, seq, idx)
    const sizeKey = `${seq}:${idx}`
    const byteSize = input.attachmentSizes?.[sizeKey] ?? input.attachmentSizes?.[path]
    const { selectable, disabledReason } = evaluateAttachmentSelectability(
      fileName,
      mediaType,
      byteSize,
    )
    const item: ChatOrcaAttachmentItem = {
      id: key,
      seq,
      idx,
      marker,
      fileName,
      mediaType,
      path,
      isImage,
      isQuote,
      selectable,
      ...(disabledReason ? { disabledReason } : {}),
    }
    seenAttachmentKeys.add(key)
    attachments.push(item)
    return item
  }

  for (const m of validMessages) {
    const rawAttachments = collectAttachmentsForMessage(m, input.pageAttachments)
    const normalized: NormalizedAttachment[] = rawAttachments.map((att) => ({
      idx: att.idx,
      fileName: att.fileName,
      mediaType: att.mediaType,
      source: fileUrl(input.room.id, m.seq, att.idx),
    }))
    const segments = buildMessageSegments({
      body: m.body,
      richBody: m.richBody,
      attachments: normalized,
      bot: m.senderId.startsWith('bot:'),
    })

    const parts: string[] = []
    for (const seg of segments) {
      if (seg.kind === 'text') {
        const text = seg.text.trim()
        if (text) parts.push(text)
      } else if (seg.kind === 'html') {
        const text = htmlSnippetToText(seg.html)
        if (text) parts.push(text)
      } else if (seg.kind === 'bot') {
        const text = [seg.title, htmlSnippetToText(seg.html)].filter(Boolean).join('\n').trim()
        if (text) parts.push(text)
      } else if (seg.kind === 'link') {
        const text = [seg.link.title, seg.link.href].filter(Boolean).join(' ').trim()
        if (text) parts.push(text)
      } else if (seg.kind === 'snapshot') {
        const registered = registerAttachment(
          m.seq,
          seg.item.idx,
          seg.item.fileName,
          seg.item.mediaType,
          false,
        )
        parts.push([seg.card.title || m.body, registered.marker].filter(Boolean).join(' '))
      } else if (seg.kind === 'images') {
        const markers = seg.items.map((img) => {
          const registered = registerAttachment(m.seq, img.idx, img.fileName, img.mediaType, false)
          return registered.marker
        })
        if (markers.length) parts.push(markers.join(' '))
      } else if (seg.kind === 'file') {
        const registered = registerAttachment(
          m.seq,
          seg.item.idx,
          seg.item.fileName,
          seg.item.mediaType,
          false,
        )
        parts.push(`${registered.marker} ${seg.item.fileName}`)
      }
    }

    // Ensure any unreferenced attachments are still captured in idx order.
    for (const att of rawAttachments) {
      const key = `${m.seq}:${att.idx}`
      if (!seenAttachmentKeys.has(key)) {
        const registered = registerAttachment(m.seq, att.idx, att.fileName, att.mediaType, false)
        parts.push(registered.isImage ? registered.marker : `${registered.marker} ${att.fileName}`)
      }
    }

    messages.push({
      seq: m.seq,
      author: m.author,
      createdAt: m.createdAt,
      textWithMarkers: parts.join('\n').trim(),
      rawBody: m.body.trim(),
    })

    if (m.replySeq && m.replySeq > 0) {
      const quotedRow = rowsBySeq.get(m.replySeq)
      const quotedAttachments =
        quotedRow && !quotedRow.recalled
          ? collectAttachmentsForMessage(quotedRow, input.pageAttachments)
          : []
      const primaryQuoteAtt =
        quotedAttachments.find((att) => att.idx === (m.quoteFileIdx ?? 0)) ?? quotedAttachments[0]
      const quoteFileName = primaryQuoteAtt?.fileName ?? m.quoteFileName ?? ''
      const quoteMediaType = primaryQuoteAtt?.mediaType ?? m.quoteMediaType ?? ''
      const quoteHasImage = Boolean(quoteFileName && isImageFile(quoteFileName, quoteMediaType))
      const quoteText =
        (quotedRow && !quotedRow.recalled ? quotedRow.body.trim() : '') ||
        (m.quote ?? '').trim() ||
        (quoteHasImage ? '[引用图片]' : quoteFileName || '原消息')
      const quoteAuthor =
        (quotedRow && !quotedRow.recalled ? quotedRow.author : '') || m.quoteAuthor || '原发送人'

      quotes.push({
        seq: m.seq,
        replySeq: m.replySeq,
        author: quoteAuthor,
        text: quoteText,
        hasImage: quoteHasImage,
      })

      if (quoteFileName && (!quotedRow || !quotedRow.recalled)) {
        registerAttachment(m.replySeq, m.quoteFileIdx ?? primaryQuoteAtt?.idx ?? 0, quoteFileName, quoteMediaType, true)
      }
    }
  }

  return {
    roomId: input.room.id,
    roomTitle: input.roomTitle,
    direct: input.room.direct,
    seqs: validMessages.map((m) => m.seq),
    messages,
    quotes,
    attachments,
  }
}

export function buildOrcaHandoffSubject(payload: ChatOrcaHandoffPayload): string {
  const firstText = payload.messages
    .map((m) => stripImagePlaceholders(m.rawBody))
    .find(Boolean)
    ?.split(/\r?\n/)[0]
    ?.trim()
  if (firstText) {
    return Array.from(firstText).slice(0, 48).join('')
  }
  const hasImage = payload.attachments.some((a) => a.isImage && !a.isQuote)
  if (hasImage) {
    return `WAO 聊天截图需求（${payload.roomTitle}）`
  }
  return `WAO 聊天需求（${payload.roomTitle}）`
}

export function buildOrcaHandoffMarkdown(
  payload: ChatOrcaHandoffPayload,
  options: {
    instruction?: string
    includeQuotes: boolean
    selectedAttachmentIds: string[]
    mode: OrcaSendMode
  },
): { subject: string; body: string; selectedAttachments: OrcaStageAttachment[] } {
  const selectedSet = new Set(options.selectedAttachmentIds)
  const selectedAttachments: OrcaStageAttachment[] = payload.attachments
    .filter(
      (att) =>
        att.selectable &&
        selectedSet.has(att.id) &&
        (!att.isQuote || options.includeQuotes),
    )
    .map((att) => ({
      marker: att.marker,
      fileName: att.fileName,
      path: att.path,
    }))

  const seqText =
    payload.seqs.length === 1 ? String(payload.seqs[0]) : payload.seqs.join(', ')
  const lines: string[] = [
    '【来自 WAO 聊天需求转交】',
    `- 会话：${payload.roomTitle}（${payload.direct ? '私聊' : '群聊'}，roomId: ${payload.roomId}，seq: ${seqText}）`,
  ]
  if (payload.messages.length === 1) {
    const single = payload.messages[0]!
    const timePart = formatMessageTime(single.createdAt)
    lines.push(`- 发送人：${single.author}${timePart ? ' · ' + timePart : ''}`)
  }
  const instruction = (options.instruction ?? '').trim()
  if (instruction) {
    lines.push(`- 补充指令：${instruction}`)
  }

  lines.push('', '### 聊天原文')
  if (payload.messages.length === 1) {
    lines.push(payload.messages[0]!.textWithMarkers || '（仅附件消息，请结合下方截图查看）')
  } else {
    for (const msg of payload.messages) {
      const timePart = formatMessageTime(msg.createdAt)
      lines.push(`[${msg.seq}] ${msg.author}${timePart ? ' · ' + timePart : ''}`)
      lines.push(msg.textWithMarkers || '（仅附件消息）')
      lines.push('')
    }
    if (lines[lines.length - 1] === '') lines.pop()
  }

  if (options.includeQuotes && payload.quotes.length > 0) {
    lines.push('', '### 引用上下文')
    for (const quote of payload.quotes) {
      const suffix = quote.hasImage ? ' [引用图]' : ''
      lines.push(`> ${quote.author}：${quote.text}${suffix}`)
    }
  }

  if (options.mode === 'new_chat') {
    lines.push('', ONE_WAY_NOTE)
  }

  return {
    subject: buildOrcaHandoffSubject(payload),
    body: lines.join('\n'),
    selectedAttachments,
  }
}

export function buildOrcaClipboardFallback(
  payload: ChatOrcaHandoffPayload,
  options: { instruction?: string; includeQuotes: boolean },
): string {
  const { body } = buildOrcaHandoffMarkdown(payload, {
    instruction: options.instruction,
    includeQuotes: options.includeQuotes,
    selectedAttachmentIds: [],
    mode: 'home',
  })
  return body
}

export function generateOrcaTargetId(): string {
  const raw =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`
  return `wao_${raw.slice(0, 32)}`
}

export function sanitizeOrcaTargetId(raw?: string | null): string {
  const trimmed = (raw ?? '').trim()
  if (
    trimmed &&
    ORCA_CONVERSION_TARGET_ID_PATTERN.test(trimmed) &&
    !trimmed.startsWith('orca_session_id') &&
    !trimmed.startsWith('msg_')
  ) {
    return trimmed
  }
  return generateOrcaTargetId()
}

export function sanitizeOrcaDisplayLabel(raw?: string | null): string {
  const cleaned = (raw ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/(?:https?|orca):\/\/\S+/gi, '')
    .replace(/\b(?:orcawh_|wao_workspace_)\S*/gi, '')
    .replace(/(?<![A-Za-z0-9])sk-\S*/gi, '')
    .replace(/\bBearer\s+\S+/gi, '')
    .replace(/\borca_session_id[:_-]?\S*/gi, '')
    .replace(/\bmsg_[A-Za-z0-9_-]+/gi, '')
    .replace(/(?:\/Users\/|\/home\/|\/var\/|\/tmp\/|[A-Za-z]:\\)\S*/g, '')
    .replace(/[\\/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return 'Orca'
  return Array.from(cleaned).slice(0, ORCA_CONVERSION_LABEL_MAX_CHARS).join('').trim() || 'Orca'
}

export async function recordOrcaConversion(input: {
  roomId: string
  seqs: number[]
  targetId?: string
  botName: string
  status?: OrcaConversionStatus
}): Promise<{ synced: boolean; degraded: boolean; invalid?: boolean; conversions?: MessageConversion[] }> {
  const seqs = Array.from(new Set(input.seqs.filter((seq) => Number.isInteger(seq) && seq > 0))).sort(
    (a, b) => a - b,
  )
  if (!seqs.length) return { synced: false, degraded: true }

  const body = {
    seqs,
    kind: 'orca' as const,
    targetId: sanitizeOrcaTargetId(input.targetId),
    status: (input.status ?? 'succeeded') as OrcaConversionStatus,
    meta: {
      label: sanitizeOrcaDisplayLabel(input.botName),
    },
  }

  const url = `/api/conversations/${encodeURIComponent(input.roomId)}/conversions/batch`
  try {
    const response = await http.post<{ data?: MessageConversion[] }>(url, body)
    const conversions = Array.isArray(response?.data?.data) ? response.data.data : undefined
    return { synced: true, degraded: false, conversions }
  } catch (error) {
    const failure = error as { status?: number; response?: { status?: number; data?: { message?: string } }; message?: string }
    const status = failure?.response?.status ?? failure?.status
    const message = String(failure?.response?.data?.message ?? failure?.message ?? '')
    const isBusinessNotFound = status === 404 && /消息已撤回|消息不可见|会话不存在|不存在或已退出/.test(message)
    if (isBusinessNotFound) {
      console.debug('[chat-conversions] orca conversion target invalid:', message)
      return { synced: false, degraded: false, invalid: true }
    }
    if (status === 404 || status === 405 || status === 501 || /未启用|不支持/.test(message)) {
      console.debug('[chat-conversions] orca conversion degraded:', status ?? message)
      return { synced: false, degraded: true }
    }
    console.debug('[chat-conversions] orca conversion deferred:', error)
    return { synced: false, degraded: false }
  }
}

const PREFS_KEY_PREFIX = 'wao.orca.prefs.v1.'
const RECORDS_KEY_PREFIX = 'wao.orca.records.v1.'

export function loadOrcaPrefs(memberId: string): OrcaHandoffPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY_PREFIX + memberId)
    if (!raw) return { botId: '', mode: 'home' }
    const parsed = JSON.parse(raw) as Partial<OrcaHandoffPrefs>
    return {
      botId: typeof parsed.botId === 'string' ? parsed.botId : '',
      mode: parsed.mode === 'new_chat' ? 'new_chat' : 'home',
    }
  } catch {
    return { botId: '', mode: 'home' }
  }
}

export function saveOrcaPrefs(memberId: string, prefs: OrcaHandoffPrefs): void {
  try {
    localStorage.setItem(
      PREFS_KEY_PREFIX + memberId,
      JSON.stringify({ botId: prefs.botId, mode: prefs.mode }),
    )
  } catch {
    /* local preference persistence is best-effort */
  }
}

export function loadOrcaLocalRecords(
  memberId: string,
  roomId: string,
): Record<string, OrcaLocalRecord> {
  try {
    const raw = localStorage.getItem(`${RECORDS_KEY_PREFIX}${memberId}.${roomId}`)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, OrcaLocalRecord>) : {}
  } catch {
    return {}
  }
}

export function saveOrcaLocalRecord(
  memberId: string,
  roomId: string,
  seqs: number[],
  record: OrcaLocalRecord,
): void {
  try {
    const current = loadOrcaLocalRecords(memberId, roomId)
    for (const seq of seqs) {
      if (seq > 0) current[String(seq)] = record
    }
    const keys = Object.keys(current)
    if (keys.length > 200) {
      keys
        .sort((a, b) => (current[a]?.sentAt ?? 0) - (current[b]?.sentAt ?? 0))
        .slice(0, keys.length - 200)
        .forEach((key) => delete current[key])
    }
    localStorage.setItem(`${RECORDS_KEY_PREFIX}${memberId}.${roomId}`, JSON.stringify(current))
  } catch {
    /* local jump-back metadata persistence is best-effort */
  }
}
