import type { MemberPresence, PresenceChangedEvent } from './presence'
import type {
  AiAsk,
  Message,
  MessageAttachment,
  ThreadMessageEvent,
  ThreadOrganizedEvent,
  ThreadReadEvent,
  ThreadSummary,
  ThreadSummaryEvent,
  TypingEvent,
} from './conversations'
import { parseDirectMediaEvent, type DirectMediaEvent } from './directMedia'
import { detectClientPlatform, getPresenceDeviceId, isDesktopClientEnvironment } from '@/utils/presenceClient'

export interface ConversationConversionBatchEvent {
  roomId: string
  seqs: number[]
}

export interface ConversationMessageUpdatedEvent extends ConversationConversionBatchEvent {
  action?: string
}

export interface ConversationEventHandlers {
  onMessageUpdated?: (event: ConversationMessageUpdatedEvent) => void
  onMessagesDeleted?: (event: ConversationConversionBatchEvent) => void
  onThreadMessage?: (event: ThreadMessageEvent) => void
  onThreadSummary?: (event: ThreadSummaryEvent) => void
  onThreadRead?: (event: ThreadReadEvent) => void
  onThreadOrganized?: (event: ThreadOrganizedEvent) => void
  onOrcaDispatchQueued?: (payload: Record<string, unknown>) => void
  onAutoEvolveUpdated?: (payload: Record<string, unknown>) => void
  onPresenceChanged?: (event: PresenceChangedEvent) => void
  onDirectMedia?: (event: DirectMediaEvent) => void
  onTyping?: (event: TypingEvent) => void
}

export function isNativeChatProtocol(): boolean {
  if (typeof window === 'undefined') return false
  const protocol = window.location.protocol
  return protocol === 'tauri:' || protocol === 'wao:' || protocol === 'waochat:'
}

function parseMessageUpdatedEvent(event?: Event): ConversationMessageUpdatedEvent | null {
  const raw = (event as MessageEvent<unknown> | undefined)?.data
  if (typeof raw !== 'string') return null
  try {
    const parsed = JSON.parse(raw) as { roomId?: unknown; seq?: unknown; seqs?: unknown; action?: unknown }
    if (typeof parsed.roomId !== 'string' || !parsed.roomId.trim()) return null
    const seqs: number[] = []
    if (Array.isArray(parsed.seqs)) {
      for (const value of parsed.seqs) {
        if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) seqs.push(value)
      }
    } else if (typeof parsed.seq === 'number' && Number.isSafeInteger(parsed.seq) && parsed.seq > 0) {
      seqs.push(parsed.seq)
    }
    if (!seqs.length) return null
    const action = typeof parsed.action === 'string' && parsed.action.trim() ? parsed.action.trim() : undefined
    return action ? { roomId: parsed.roomId.trim(), seqs, action } : { roomId: parsed.roomId.trim(), seqs }
  } catch {
    return null
  }
}

function parseConversionEvent(event?: Event): ConversationConversionBatchEvent | null {
  const parsed = parseMessageUpdatedEvent(event)
  return parsed ? { roomId: parsed.roomId, seqs: parsed.seqs } : null
}

function parseGenericJsonEvent(event?: Event): Record<string, unknown> | null {
  const raw = (event as MessageEvent<unknown> | undefined)?.data
  if (typeof raw !== 'string') return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return null
  } catch {
    return null
  }
}

function parsePresenceEvent(event?: Event): PresenceChangedEvent | null {
  const payload = parseGenericJsonEvent(event)
  if (!payload || typeof payload.memberId !== 'string' || !payload.memberId.trim()) return null
  const hidden = Boolean(payload.hidden)
  const rawPresence = payload.presence
  const presence =
    !hidden && rawPresence && typeof rawPresence === 'object' && !Array.isArray(rawPresence)
      ? (rawPresence as MemberPresence)
      : null
  const version = typeof payload.version === 'number' && Number.isFinite(payload.version) ? payload.version : Date.now()
  return {
    memberId: payload.memberId.trim(),
    hidden,
    presence,
    version,
  }
}

function parseTypingEvent(event?: Event): TypingEvent | null {
  const payload = parseGenericJsonEvent(event)
  if (
    !payload ||
    typeof payload.roomId !== 'string' ||
    !payload.roomId.trim() ||
    typeof payload.memberId !== 'string' ||
    !payload.memberId.trim() ||
    typeof payload.typing !== 'boolean'
  ) {
    return null
  }
  const memberName =
    typeof payload.memberName === 'string' && payload.memberName.trim()
      ? payload.memberName.trim()
      : payload.memberId.trim()
  const expiresAt =
    typeof payload.expiresAt === 'number' && Number.isFinite(payload.expiresAt) ? payload.expiresAt : 0
  return {
    roomId: payload.roomId.trim(),
    memberId: payload.memberId.trim(),
    memberName,
    typing: payload.typing,
    expiresAt,
  }
}

function parseThreadMessageEvent(event?: Event): ThreadMessageEvent | null {
  const payload = parseGenericJsonEvent(event)
  if (
    !payload ||
    typeof payload.roomId !== 'string' ||
    !payload.roomId.trim() ||
    typeof payload.rootSeq !== 'number' ||
    !Number.isSafeInteger(payload.rootSeq) ||
    payload.rootSeq <= 0 ||
    !payload.message ||
    typeof payload.message !== 'object' ||
    Array.isArray(payload.message)
  ) {
    return null
  }
  const aiAsk =
    payload.aiAsk && typeof payload.aiAsk === 'object' && !Array.isArray(payload.aiAsk)
      ? (payload.aiAsk as AiAsk)
      : null
  const attachments = Array.isArray(payload.attachments)
    ? (payload.attachments.filter(
        (item): item is MessageAttachment =>
          Boolean(item && typeof item === 'object' && !Array.isArray(item)),
      ) as MessageAttachment[])
    : undefined
  return {
    roomId: payload.roomId.trim(),
    rootSeq: payload.rootSeq,
    message: payload.message as Message,
    ...(attachments?.length ? { attachments } : {}),
    aiAsk,
    action: typeof payload.action === 'string' ? payload.action : undefined,
    version: typeof payload.version === 'number' && Number.isFinite(payload.version) ? payload.version : undefined,
  }
}

function parseThreadSummaryEvent(event?: Event): ThreadSummaryEvent | null {
  const payload = parseGenericJsonEvent(event)
  if (
    !payload ||
    typeof payload.roomId !== 'string' ||
    !payload.roomId.trim() ||
    typeof payload.rootSeq !== 'number' ||
    !Number.isSafeInteger(payload.rootSeq) ||
    payload.rootSeq <= 0
  ) {
    return null
  }
  const summary =
    payload.threadSummary && typeof payload.threadSummary === 'object' && !Array.isArray(payload.threadSummary)
      ? (payload.threadSummary as ThreadSummary)
      : null
  const hasTitle = Object.prototype.hasOwnProperty.call(payload, 'title')
  const title =
    typeof payload.title === 'string'
      ? payload.title
      : payload.title === null
        ? null
        : undefined
  return {
    roomId: payload.roomId.trim(),
    rootSeq: payload.rootSeq,
    threadSummary: summary,
    ...(hasTitle ? { title } : {}),
    version: typeof payload.version === 'number' && Number.isFinite(payload.version) ? payload.version : undefined,
  }
}

function parseThreadReadEvent(event?: Event): ThreadReadEvent | null {
  const payload = parseGenericJsonEvent(event)
  if (
    !payload ||
    typeof payload.roomId !== 'string' ||
    !payload.roomId.trim() ||
    typeof payload.rootSeq !== 'number' ||
    !Number.isSafeInteger(payload.rootSeq) ||
    payload.rootSeq <= 0 ||
    typeof payload.memberId !== 'string' ||
    !payload.memberId.trim() ||
    typeof payload.readSeq !== 'number' ||
    !Number.isSafeInteger(payload.readSeq) ||
    payload.readSeq < 0
  ) {
    return null
  }
  return {
    roomId: payload.roomId.trim(),
    rootSeq: payload.rootSeq,
    memberId: payload.memberId.trim(),
    readSeq: payload.readSeq,
    version: typeof payload.version === 'number' && Number.isFinite(payload.version) ? payload.version : undefined,
  }
}

function parseThreadOrganizedEvent(event?: Event): ThreadOrganizedEvent | null {
  const payload = parseGenericJsonEvent(event)
  if (
    !payload ||
    typeof payload.roomId !== 'string' ||
    !payload.roomId.trim() ||
    typeof payload.rootSeq !== 'number' ||
    !Number.isSafeInteger(payload.rootSeq) ||
    payload.rootSeq <= 0 ||
    typeof payload.memberId !== 'string' ||
    !payload.memberId.trim()
  ) {
    return null
  }
  const readSeq =
    typeof payload.readSeq === 'number' && Number.isSafeInteger(payload.readSeq) && payload.readSeq >= 0
      ? payload.readSeq
      : 0
  return {
    roomId: payload.roomId.trim(),
    rootSeq: payload.rootSeq,
    memberId: payload.memberId.trim(),
    completed: Boolean(payload.completed),
    archived: Boolean(payload.archived),
    pinned: Boolean(payload.pinned),
    muted: Boolean(payload.muted),
    flagged: Boolean(payload.flagged),
    manualUnread: Boolean(payload.manualUnread),
    readSeq,
    version: typeof payload.version === 'number' && Number.isFinite(payload.version) ? payload.version : undefined,
  }
}

function buildConversationEventsUrl(): string {
  if (!isDesktopClientEnvironment()) {
    return '/api/conversations/events'
  }
  const params = new URLSearchParams()
  const deviceId = getPresenceDeviceId()
  const platform = detectClientPlatform()
  if (deviceId) params.set('deviceId', deviceId)
  if (platform) params.set('platform', platform)
  const qs = params.toString()
  return qs ? `/api/conversations/events?${qs}` : '/api/conversations/events'
}

/**
 * 订阅会话级轻量 SSE 失效事件（150ms 按房间防抖合并 seqs；透传 orca_dispatch_queued 与 presence_changed）。
 * Mac 原生自定义协议（tauri:/wao:/waochat:）会缓冲响应体，跳过 SSE 避免阻塞，交由 ETag 轮询兜底。
 */
export function connectConversationEvents(
  onBatch: (event: ConversationConversionBatchEvent) => void,
  onReconnect?: () => void,
  onMessageUpdated?: (event: ConversationMessageUpdatedEvent) => void,
  extraHandlers?: ConversationEventHandlers,
): () => void
export function connectConversationEvents(
  onBatch: (event: ConversationConversionBatchEvent) => void,
  onReconnect?: () => void,
  handlers?: ConversationEventHandlers,
): () => void
export function connectConversationEvents(
  onBatch: (event: ConversationConversionBatchEvent) => void,
  onReconnect?: () => void,
  onMessageUpdatedOrHandlers?:
    | ((event: ConversationMessageUpdatedEvent) => void)
    | ConversationEventHandlers,
  extraHandlers?: ConversationEventHandlers,
): () => void {
  if (typeof EventSource === 'undefined' || isNativeChatProtocol()) return () => undefined
  const handlers: ConversationEventHandlers =
    typeof onMessageUpdatedOrHandlers === 'function'
      ? { ...extraHandlers, onMessageUpdated: onMessageUpdatedOrHandlers }
      : { ...onMessageUpdatedOrHandlers, ...extraHandlers }
  const onMessageUpdated = handlers.onMessageUpdated
  const onMessagesDeleted = handlers.onMessagesDeleted
  const stream = new EventSource(buildConversationEventsUrl(), { withCredentials: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  let messageTimer: ReturnType<typeof setTimeout> | undefined
  let readyCount = 0
  const pending = new Map<string, Set<number>>()
  // deleted 事件与普通 message_updated 分桶缓存，防止 150ms 防抖窗口内后续 edited/reaction 吞掉 deleted。
  const pendingDeletedMessages = new Map<string, Set<number>>()
  const pendingMessages = new Map<string, { seqs: Set<number>; action?: string }>()

  const flush = () => {
    timer = undefined
    const batches = [...pending.entries()]
    pending.clear()
    for (const [roomId, seqSet] of batches) {
      const seqs = [...seqSet].sort((a, b) => a - b)
      if (seqs.length) onBatch({ roomId, seqs })
    }
  }

  const flushMessages = () => {
    messageTimer = undefined
    const deletedBatches = [...pendingDeletedMessages.entries()]
    pendingDeletedMessages.clear()
    const updatedBatches = [...pendingMessages.entries()]
    pendingMessages.clear()
    for (const [roomId, seqSet] of deletedBatches) {
      const seqs = [...seqSet].sort((a, b) => a - b)
      if (!seqs.length) continue
      onMessagesDeleted?.({ roomId, seqs })
      onMessageUpdated?.({ roomId, seqs, action: 'deleted' })
    }
    if (!onMessageUpdated) return
    for (const [roomId, entry] of updatedBatches) {
      const seqs = [...entry.seqs].sort((a, b) => a - b)
      if (!seqs.length) continue
      onMessageUpdated(entry.action ? { roomId, seqs, action: entry.action } : { roomId, seqs })
    }
  }

  const onReady = () => {
    readyCount += 1
    if (readyCount > 1) onReconnect?.()
  }

  const onChanged = (event?: Event) => {
    const item = parseConversionEvent(event)
    if (!item) return
    const set = pending.get(item.roomId) ?? new Set<number>()
    for (const seq of item.seqs) set.add(seq)
    pending.set(item.roomId, set)
    if (!timer) timer = setTimeout(flush, 150)
  }

  const onMsgUpdated = (event?: Event) => {
    if (!onMessageUpdated && !onMessagesDeleted) return
    const item = parseMessageUpdatedEvent(event)
    if (!item) return
    if (item.action === 'deleted') {
      const set = pendingDeletedMessages.get(item.roomId) ?? new Set<number>()
      const pendingOther = pendingMessages.get(item.roomId)
      for (const seq of item.seqs) {
        set.add(seq)
        pendingOther?.seqs.delete(seq)
      }
      if (pendingOther && !pendingOther.seqs.size) {
        pendingMessages.delete(item.roomId)
      }
      pendingDeletedMessages.set(item.roomId, set)
    } else {
      const deletedSet = pendingDeletedMessages.get(item.roomId)
      const entry = pendingMessages.get(item.roomId) ?? { seqs: new Set<number>(), action: item.action }
      for (const seq of item.seqs) {
        if (!deletedSet?.has(seq)) entry.seqs.add(seq)
      }
      if (entry.seqs.size) {
        if (item.action && entry.action !== item.action) {
          entry.action = entry.action ? undefined : item.action
        }
        pendingMessages.set(item.roomId, entry)
      }
    }
    if (!messageTimer) messageTimer = setTimeout(flushMessages, 150)
  }

  const onOrcaDispatchQueued = (event?: Event) => {
    if (!handlers.onOrcaDispatchQueued) return
    const payload = parseGenericJsonEvent(event)
    if (payload) handlers.onOrcaDispatchQueued(payload)
  }

  const onAutoEvolveUpdated = (event?: Event) => {
    if (!handlers.onAutoEvolveUpdated) return
    const payload = parseGenericJsonEvent(event)
    if (payload) handlers.onAutoEvolveUpdated(payload)
  }

  const onPresenceChanged = (event?: Event) => {
    if (!handlers.onPresenceChanged) return
    const payload = parsePresenceEvent(event)
    if (payload) handlers.onPresenceChanged(payload)
  }

  const onDirectMedia = (event?: Event) => {
    if (!handlers.onDirectMedia) return
    const payload = parseDirectMediaEvent((event as MessageEvent<unknown> | undefined)?.data)
    if (payload) handlers.onDirectMedia(payload)
  }

  const onTyping = (event?: Event) => {
    if (!handlers.onTyping) return
    const payload = parseTypingEvent(event)
    if (payload) handlers.onTyping(payload)
  }

  const onThreadMessage = (event?: Event) => {
    if (!handlers.onThreadMessage) return
    const payload = parseThreadMessageEvent(event)
    if (payload) handlers.onThreadMessage(payload)
  }

  const onThreadSummary = (event?: Event) => {
    if (!handlers.onThreadSummary) return
    const payload = parseThreadSummaryEvent(event)
    if (payload) handlers.onThreadSummary(payload)
  }

  const onThreadRead = (event?: Event) => {
    if (!handlers.onThreadRead) return
    const payload = parseThreadReadEvent(event)
    if (payload) handlers.onThreadRead(payload)
  }

  const onThreadOrganized = (event?: Event) => {
    if (!handlers.onThreadOrganized) return
    const payload = parseThreadOrganizedEvent(event)
    if (payload) handlers.onThreadOrganized(payload)
  }

  stream.addEventListener('ready', onReady)
  stream.addEventListener('conversion_changed', onChanged)
  stream.addEventListener('message_updated', onMsgUpdated)
  stream.addEventListener('thread_message', onThreadMessage)
  stream.addEventListener('thread_summary', onThreadSummary)
  stream.addEventListener('thread_read', onThreadRead)
  stream.addEventListener('thread_organized', onThreadOrganized)
  stream.addEventListener('orca_dispatch_queued', onOrcaDispatchQueued)
  stream.addEventListener('auto_evolve_updated', onAutoEvolveUpdated)
  stream.addEventListener('presence_changed', onPresenceChanged)
  stream.addEventListener('direct-media', onDirectMedia)
  stream.addEventListener('typing', onTyping)
  return () => {
    stream.removeEventListener?.('ready', onReady)
    stream.removeEventListener?.('conversion_changed', onChanged)
    stream.removeEventListener?.('message_updated', onMsgUpdated)
    stream.removeEventListener?.('thread_message', onThreadMessage)
    stream.removeEventListener?.('thread_summary', onThreadSummary)
    stream.removeEventListener?.('thread_read', onThreadRead)
    stream.removeEventListener?.('thread_organized', onThreadOrganized)
    stream.removeEventListener?.('orca_dispatch_queued', onOrcaDispatchQueued)
    stream.removeEventListener?.('auto_evolve_updated', onAutoEvolveUpdated)
    stream.removeEventListener?.('presence_changed', onPresenceChanged)
    stream.removeEventListener?.('direct-media', onDirectMedia)
    stream.removeEventListener?.('typing', onTyping)
    stream.close()
    clearTimeout(timer)
    clearTimeout(messageTimer)
    timer = undefined
    messageTimer = undefined
    pending.clear()
    pendingDeletedMessages.clear()
    pendingMessages.clear()
  }
}
