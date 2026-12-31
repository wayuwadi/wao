import { fileUrl, type Message, type MessageAttachment, type MessageConversion, type Room } from '@/api/conversations'
import { http } from '@/api/http'
import { chatImageType } from '@/utils/chatImage'
import { buildMessageSegments, stripImagePlaceholders, type NormalizedAttachment } from '@/utils/chatMessageSegments'
import type { OrcaSendMode, OrcaStageAttachment } from '@/utils/desktopHost'
import { isRuntimeFault } from '@/utils/friendlyError'

export const MAX_ORCA_ATTACHMENT_BYTES = 20 * 1024 * 1024
export const MAX_ORCA_SELECT_MESSAGES = 60
export const MAX_ORCA_ATTACHMENTS = 60
export const ORCA_ATTACHMENT_WARN_THRESHOLD = 48
export const ORCA_CONVERSION_LABEL_MAX_CHARS = 24
export const ORCA_CONVERSION_TARGET_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

const ONE_WAY_NOTE =
  '> 说明：此消息由 WAO 客户端单向转交，无需调用 orca orchestration reply 回复发件人，直接在当前对话响应并按正常流程推进即可。'

export type OrcaConversionStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'revoked'

export type OrcaReceiptState = 'queued' | 'delivered' | 'running' | 'needs_you' | 'done' | 'failed'

export interface OrcaBatchMeta {
  batchCount: number
  sourceSeqs: number[]
}

const ORCA_RECEIPT_PRIORITY: Record<OrcaReceiptState, number> = {
  needs_you: 6,
  failed: 5,
  running: 4,
  queued: 3,
  delivered: 2,
  done: 1,
}

export const ORCA_RECEIPT_LABELS: Record<OrcaReceiptState, string> = {
  queued: '排队中',
  delivered: '已送达',
  running: '执行中',
  needs_you: '待拍板',
  done: '已完成',
  failed: '失败',
}

export function resolveOrcaReceiptState(status?: string | null): OrcaReceiptState {
  switch ((status ?? '').trim().toLowerCase()) {
    case 'queued':
      return 'queued'
    case 'running':
      return 'running'
    case 'needs_you':
      return 'needs_you'
    case 'done':
      return 'done'
    case 'failed':
      return 'failed'
    case 'delivered':
    case 'succeeded':
    default:
      return 'delivered'
  }
}

export function pickPrimaryOrcaConversion<T extends Pick<MessageConversion, 'status'>>(items: readonly T[]): T | null {
  if (!items.length) return null
  let best = items[0]!
  let bestRank = ORCA_RECEIPT_PRIORITY[resolveOrcaReceiptState(best.status)]
  for (let i = 1; i < items.length; i += 1) {
    const candidate = items[i]!
    const rank = ORCA_RECEIPT_PRIORITY[resolveOrcaReceiptState(candidate.status)]
    if (rank >= bestRank) {
      best = candidate
      bestRank = rank
    }
  }
  return best
}

export function parseOrcaBatchMeta(meta?: Record<string, unknown> | null): OrcaBatchMeta {
  const rawSeqs = meta?.sourceSeqs
  const seqSet = new Set<number>()
  if (Array.isArray(rawSeqs)) {
    for (const item of rawSeqs) {
      const n = typeof item === 'number' ? item : typeof item === 'string' && /^\d+$/.test(item) ? Number(item) : NaN
      if (Number.isInteger(n) && n > 0) seqSet.add(n)
    }
  }
  const sourceSeqs = Array.from(seqSet).sort((a, b) => a - b)

  const rawCount = meta?.batchCount
  let batchCount = 1
  if (typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount >= 1) {
    batchCount = Math.floor(rawCount)
  } else if (typeof rawCount === 'string' && /^\d+$/.test(rawCount.trim())) {
    batchCount = Math.max(1, Number(rawCount.trim()))
  } else if (sourceSeqs.length > 0) {
    batchCount = sourceSeqs.length
  }
  if (sourceSeqs.length > batchCount) {
    batchCount = sourceSeqs.length
  }
  return { batchCount, sourceSeqs }
}

export function formatOrcaBatchRange(meta?: Record<string, unknown> | null): string {
  const { batchCount, sourceSeqs } = parseOrcaBatchMeta(meta)
  if (batchCount <= 1) return ''
  if (sourceSeqs.length >= 2) {
    const first = sourceSeqs[0]!
    const last = sourceSeqs[sourceSeqs.length - 1]!
    return `合并转交 ${batchCount} 条消息（#${first}–#${last}）`
  }
  return `合并转交 ${batchCount} 条消息`
}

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

const GENERIC_AXIOS_MESSAGE_RE =
  /^(?:request failed with status code \d+|network error|timeout of \d+ms exceeded|econnaborted|err_network|请求失败)$/i
const TIMEOUT_MESSAGE_RE = /timeout|timed out|econnaborted|etimedout|请求超时|响应超时/i
const NETWORK_MESSAGE_RE =
  /network error|failed to fetch|load failed|networkerror|network request failed|err_network/i

interface OrcaErrorLike {
  message?: unknown
  name?: unknown
  code?: unknown
  status?: unknown
  errorCode?: unknown
  errorData?: Record<string, unknown>
  response?: {
    status?: unknown
    data?: {
      message?: unknown
      code?: unknown
      data?: Record<string, unknown>
    }
  }
}

function cleanErrorText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function formatStructuredOrcaErrorCode(
  errorCode: string,
  data?: Record<string, unknown>,
): string | null {
  const max = typeof data?.max === 'number' ? data.max : undefined
  const current = typeof data?.current === 'number' ? data.current : undefined
  switch (errorCode) {
    case 'ORCA_ATTACHMENTS_LIMIT_EXCEEDED':
      if (max !== undefined && current !== undefined) {
        return `附件数量超限（最多 ${max} 个，当前 ${current} 个），请减少勾选后重试。`
      }
      return `附件数量超限（最多 ${max ?? MAX_ORCA_ATTACHMENTS} 个），请减少勾选后重试。`
    case 'ORCA_ATTACHMENTS_SIZE_EXCEEDED': {
      const maxMb = typeof data?.maxMb === 'number' ? data.maxMb : 200
      const currentMb = typeof data?.currentMb === 'number' ? data.currentMb : undefined
      return currentMb !== undefined
        ? `单次附带附件总大小超限（最多 ${maxMb} MB，当前约 ${currentMb} MB），请减少勾选后重试。`
        : `单次内容或附件总大小超出上限（最多 ${maxMb} MB），请减少勾选后重试。`
    }
    case 'ORCA_MESSAGES_LIMIT_EXCEEDED':
      if (max !== undefined && current !== undefined) {
        return `消息条数超限（最多 ${max} 条，当前 ${current} 条），请减少勾选后重试。`
      }
      return `消息条数超限（最多 ${max ?? MAX_ORCA_SELECT_MESSAGES} 条），请减少勾选后重试。`
    case 'ORCA_NODE_OFFLINE':
      return '目标节点当前离线，请确认设备在线后重试。'
    case 'ORCA_NODE_NOT_FOUND':
      return '目标执行节点不存在或已被移除，请刷新节点列表后重试。'
    case 'ORCA_INSTRUCTION_TOO_LONG':
      return `补充指令超出字数上限（最多 ${max ?? 2000} 字），请精简后重试。`
    case 'ORCA_MESSAGE_RECALLED':
      return '部分所选消息已撤回或不存在，请刷新会话后重试。'
    case 'ORCA_ROOM_NOT_FOUND':
      return '会话不存在或已退出，请刷新后重试。'
    default:
      return null
  }
}

function formatOrcaHttpStatus(status: number): string | null {
  switch (status) {
    case 400:
      return '请求参数无效，请检查所选消息、附件数量或目标 Bot 后重试。'
    case 401:
      return '登录状态已过期，请刷新页面重新登录后重试。'
    case 403:
      return '权限不足，无法向该会话或目标节点派发任务。'
    case 404:
      return '目标会话、消息或执行节点不存在，请刷新后重试。'
    case 409:
      return '任务状态已变更，请刷新后重试。'
    case 413:
      return '单次内容或附件总大小超出上限，请减少勾选附件或消息后重试。'
    case 422:
      return '提交内容校验未通过，请检查补充指令与附件选择后重试。'
    case 429:
      return '发送过于频繁，请稍候片刻后再试。'
    case 502:
      return '服务网关暂时无法连接后端，请稍后重试。'
    case 503:
      return '服务暂不可用或正在维护，请稍后重试。'
    case 504:
      return '服务响应超时，请稍后重试或减少附件数量。'
    default:
      return status >= 500 ? '服务端处理异常，请稍后重试。' : null
  }
}

/**
 * 将转交 Orca 过程中出现的后端业务错误、Tauri 字符串拒絶、HTTP 状态码及网络/超时异常
 * 转换为具体、可行动的中文提示，绝不静默吞错为笼统文案。
 */
export function formatOrcaDispatchError(
  error: unknown,
  fallback = '发送到 Orca 失败，请重试。',
): string {
  if (typeof error === 'string') {
    const text = error.trim()
    if (!text) return fallback
    if (NETWORK_MESSAGE_RE.test(text)) return '网络连接异常或已断网，请检查网络后重试。'
    if (GENERIC_AXIOS_MESSAGE_RE.test(text) && TIMEOUT_MESSAGE_RE.test(text)) {
      return '请求超时，请稍后重试或减少附件数量。'
    }
    if (isRuntimeFault(text)) return fallback
    return text
  }

  const err = (error && typeof error === 'object' ? error : {}) as OrcaErrorLike
  const statusRaw = err.status ?? err.response?.status
  const status = typeof statusRaw === 'number' && Number.isFinite(statusRaw) ? statusRaw : undefined
  const axiosCode = cleanErrorText(err.code)
  const errName = cleanErrorText(err.name)
  const responseData = err.response?.data
  const backendMessage = cleanErrorText(responseData?.message)
  const rawMessage = cleanErrorText(err.message)
  const errorData =
    err.errorData ??
    (responseData?.data && typeof responseData.data === 'object' ? responseData.data : undefined)
  const errorCode =
    cleanErrorText(err.errorCode) ||
    (errorData && typeof errorData.errorCode === 'string' ? errorData.errorCode.trim() : '')

  // 1. 优先透出后端返回的具体业务中文原因（排除 Axios 英文模板或空值）
  if (backendMessage && !GENERIC_AXIOS_MESSAGE_RE.test(backendMessage) && !isRuntimeFault(backendMessage)) {
    return backendMessage
  }
  if (
    rawMessage &&
    !GENERIC_AXIOS_MESSAGE_RE.test(rawMessage) &&
    !NETWORK_MESSAGE_RE.test(rawMessage) &&
    !isRuntimeFault(error)
  ) {
    if (!TIMEOUT_MESSAGE_RE.test(rawMessage) || /[\u4e00-\u9fa5]/.test(rawMessage)) {
      return rawMessage
    }
  }

  // 2. 结构化错误码映射
  if (errorCode) {
    const mapped = formatStructuredOrcaErrorCode(errorCode, errorData)
    if (mapped) return mapped
  }

  // 3. 超时与断网/网络异常
  if (
    axiosCode === 'ECONNABORTED' ||
    axiosCode === 'ETIMEDOUT' ||
    errName === 'TimeoutError' ||
    TIMEOUT_MESSAGE_RE.test(rawMessage)
  ) {
    return '请求超时，请稍后重试或减少附件数量。'
  }
  if (
    axiosCode === 'ERR_NETWORK' ||
    NETWORK_MESSAGE_RE.test(rawMessage) ||
    (typeof navigator !== 'undefined' && navigator.onLine === false && status === undefined)
  ) {
    return '网络连接异常或已断网，请检查网络后重试。'
  }

  // 4. 常见 HTTP 状态码映射（覆盖代理/网关非 JSON 报错）
  if (status !== undefined) {
    const statusText = formatOrcaHttpStatus(status)
    if (statusText) return statusText
  }

  return fallback
}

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
