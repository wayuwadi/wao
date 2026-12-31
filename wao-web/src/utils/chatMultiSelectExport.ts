import type { Message } from '@/api/conversations'
import { toPlainTextWithoutMarkdown } from '@/utils/chatFormatting'
import { stripImagePlaceholders } from '@/utils/chatMessageSegments'
import { isChatImageAttachment, type ChatNoteAttachment } from '@/utils/chatNotePayload'

export const MAX_SPLIT_TODO_MESSAGES = 10
export const DEFAULT_SPLIT_TODO_CONCURRENCY = 3

export interface MultiSelectExportMessage extends Message {
  deleted?: boolean
  deletedAt?: string | null
}

export interface FormatMultiSelectMinutesOptions {
  attachmentsFor?: (message: MultiSelectExportMessage) => ChatNoteAttachment[]
}

export interface MultiSelectMinutesResult {
  text: string
  count: number
  seqs: number[]
}

export interface SplitTodoBatchSuccess<T = string> {
  seq: number
  result: T
}

export interface SplitTodoBatchFailure {
  seq: number
  error: unknown
}

export interface SplitTodoBatchSummary<T = string> {
  succeeded: SplitTodoBatchSuccess<T>[]
  failed: SplitTodoBatchFailure[]
  limitExceeded: boolean
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/**
 * 按本机本地时区格式化消息时间为 `MM-DD HH:mm`，兼容：
 * - 无偏移服务端 LocalDateTime（`2026-12-31T09:15:00` / `2026-12-31 09:15:00`）
 * - 带偏移 ISO（`2026-12-31T09:15:00+08:00`）
 * - UTC `Z`（`2026-12-31T01:15:00Z`）
 * 全程使用本地 getMonth/getDate/getHours/getMinutes，零 UTC/+8h 偏移。
 */
export function formatMinutesTimestamp(value: string | null | undefined): string {
  if (!value) return '--/-- --:--'
  const trimmed = value.trim()
  if (!trimmed) return '--/-- --:--'

  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(trimmed)
    ? trimmed.replace(' ', 'T')
    : trimmed

  if (/^\d{4}-\d{2}-\d{2}T/.test(normalized)) {
    const ts = Date.parse(normalized)
    if (Number.isFinite(ts)) {
      const d = new Date(ts)
      return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
    }
  }

  const fallbackMatch = trimmed.match(/(\d{2}-\d{2})[ T](\d{2}:\d{2})/)
  if (fallbackMatch) return `${fallbackMatch[1]} ${fallbackMatch[2]}`
  return '--/-- --:--'
}

export function isExportableMultiSelectMessage(message: MultiSelectExportMessage): boolean {
  if (!message || !(message.seq > 0)) return false
  if (message.recalled || message.deleted || Boolean(message.deletedAt)) return false
  return true
}

function defaultAttachmentsFor(message: MultiSelectExportMessage): ChatNoteAttachment[] {
  if (!message.fileName) return []
  return [{ idx: 0, fileName: message.fileName, mediaType: message.mediaType ?? '' }]
}

function formatAttachmentTokens(attachments: ChatNoteAttachment[]): string[] {
  const tokens: string[] = []
  for (const att of attachments) {
    if (isChatImageAttachment(att)) {
      tokens.push('[图片]')
    } else {
      const name = att.fileName?.trim() || '未命名文件'
      tokens.push(`[文件: ${name}]`)
    }
  }
  return tokens
}

function normalizeMessagePlainBody(
  message: MultiSelectExportMessage,
  hasImageAttachment: boolean,
): string {
  const rawPlain = toPlainTextWithoutMarkdown({
    body: message.body,
    richBody: message.richBody,
  })
  const cleaned = hasImageAttachment ? stripImagePlaceholders(rawPlain) : rawPlain
  return cleaned
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trim()
}

/**
 * 将聊天多选消息按 seq 升序格式化为无冗余 Markdown 符号的纯文本纪要：
 * `[MM-DD HH:mm] 发言人：纯文本正文`
 * 自动跳过已撤回 / 软删 / 无效消息，图片标 `[图片]`，文件标 `[文件: 文件名]`。
 */
export function formatMultiSelectMinutes(
  messages: readonly MultiSelectExportMessage[],
  options: FormatMultiSelectMinutesOptions = {},
): MultiSelectMinutesResult {
  const attachmentsFor = options.attachmentsFor ?? defaultAttachmentsFor
  const seen = new Set<number>()
  const ordered: MultiSelectExportMessage[] = []

  for (const msg of messages) {
    if (!isExportableMultiSelectMessage(msg) || seen.has(msg.seq)) continue
    seen.add(msg.seq)
    ordered.push(msg)
  }
  ordered.sort((a, b) => a.seq - b.seq)

  const lines: string[] = []
  const seqs: number[] = []

  for (const msg of ordered) {
    const attachments = attachmentsFor(msg)
    const hasImage = attachments.some((att) => isChatImageAttachment(att))
    const attachmentTokens = formatAttachmentTokens(attachments)
    const plainBody = normalizeMessagePlainBody(msg, hasImage)

    if (!plainBody && !attachmentTokens.length) continue

    const stamp = formatMinutesTimestamp(msg.createdAt)
    const speaker = msg.author?.trim() || '成员'
    const attachmentSuffix = attachmentTokens.join(' ')
    const content =
      plainBody && attachmentSuffix
        ? `${plainBody} ${attachmentSuffix}`
        : plainBody || attachmentSuffix

    lines.push(`[${stamp}] ${speaker}：${content}`)
    seqs.push(msg.seq)
  }

  return {
    text: lines.join('\n'),
    count: seqs.length,
    seqs,
  }
}

/**
 * 并发节流执行「逐条拆转待办」，单次硬控上限 MAX_SPLIT_TODO_MESSAGES（10 条），
 * 单条失败不中断其他条目，完整汇总成功项与失败项。
 */
export async function runSplitTodoBatch<M extends { seq: number }, T>(
  messages: readonly M[],
  worker: (message: M) => Promise<T>,
  options: { maxCount?: number; concurrency?: number } = {},
): Promise<SplitTodoBatchSummary<T>> {
  const maxCount = options.maxCount ?? MAX_SPLIT_TODO_MESSAGES
  const concurrency = Math.max(1, options.concurrency ?? DEFAULT_SPLIT_TODO_CONCURRENCY)

  if (messages.length > maxCount) {
    return { succeeded: [], failed: [], limitExceeded: true }
  }
  if (!messages.length) {
    return { succeeded: [], failed: [], limitExceeded: false }
  }

  const ordered = [...messages].sort((a, b) => a.seq - b.seq)
  const succeeded: SplitTodoBatchSuccess<T>[] = []
  const failed: SplitTodoBatchFailure[] = []
  let cursor = 0

  async function next() {
    while (cursor < ordered.length) {
      const current = ordered[cursor++]!
      try {
        const result = await worker(current)
        succeeded.push({ seq: current.seq, result })
      } catch (error) {
        failed.push({ seq: current.seq, error })
      }
    }
  }

  const workerCount = Math.min(concurrency, ordered.length)
  await Promise.all(Array.from({ length: workerCount }, () => next()))

  succeeded.sort((a, b) => a.seq - b.seq)
  failed.sort((a, b) => a.seq - b.seq)
  return { succeeded, failed, limitExceeded: false }
}
