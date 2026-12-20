export interface ConversationConversionBatchEvent {
  roomId: string
  seqs: number[]
}

export interface ConversationTopicChangedEvent {
  roomId: string
  parentRoomId?: string | null
  action?: string
  version?: number
}

export interface ConversationEventHandlers {
  onMessageUpdated?: (event: ConversationConversionBatchEvent) => void
  onTopicChanged?: (event: ConversationTopicChangedEvent) => void
  onOrcaDispatchQueued?: (payload: Record<string, unknown>) => void
}

export function isNativeChatProtocol(): boolean {
  if (typeof window === 'undefined') return false
  const protocol = window.location.protocol
  return protocol === 'tauri:' || protocol === 'wao:' || protocol === 'waochat:'
}

function parseConversionEvent(event?: Event): ConversationConversionBatchEvent | null {
  const raw = (event as MessageEvent<unknown> | undefined)?.data
  if (typeof raw !== 'string') return null
  try {
    const parsed = JSON.parse(raw) as { roomId?: unknown; seq?: unknown; seqs?: unknown }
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
    return { roomId: parsed.roomId.trim(), seqs }
  } catch {
    return null
  }
}

function parseTopicChangedEvent(event?: Event): ConversationTopicChangedEvent | null {
  const raw = (event as MessageEvent<unknown> | undefined)?.data
  if (typeof raw !== 'string') return null
  try {
    const parsed = JSON.parse(raw) as {
      roomId?: unknown
      parentRoomId?: unknown
      action?: unknown
      version?: unknown
    }
    if (typeof parsed.roomId !== 'string' || !parsed.roomId.trim()) return null
    return {
      roomId: parsed.roomId.trim(),
      parentRoomId:
        typeof parsed.parentRoomId === 'string' && parsed.parentRoomId.trim()
          ? parsed.parentRoomId.trim()
          : null,
      action: typeof parsed.action === 'string' ? parsed.action : undefined,
      version: typeof parsed.version === 'number' ? parsed.version : undefined,
    }
  } catch {
    return null
  }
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

/**
 * 订阅会话级轻量 SSE 失效事件（150ms 按房间防抖合并 seqs；监听 topic_changed，兼容透传 orca_dispatch_queued）。
 * Mac 原生自定义协议（tauri:/wao:/waochat:）会缓冲响应体，跳过 SSE 避免阻塞，交由 ETag 轮询兜底。
 */
export function connectConversationEvents(
  onBatch: (event: ConversationConversionBatchEvent) => void,
  onReconnect?: () => void,
  onMessageUpdated?: (event: ConversationConversionBatchEvent) => void,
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
    | ((event: ConversationConversionBatchEvent) => void)
    | ConversationEventHandlers,
  extraHandlers?: ConversationEventHandlers,
): () => void {
  if (typeof EventSource === 'undefined' || isNativeChatProtocol()) return () => undefined
  const handlers: ConversationEventHandlers =
    typeof onMessageUpdatedOrHandlers === 'function'
      ? { ...extraHandlers, onMessageUpdated: onMessageUpdatedOrHandlers }
      : { ...onMessageUpdatedOrHandlers, ...extraHandlers }
  const onMessageUpdated = handlers.onMessageUpdated
  const stream = new EventSource('/api/conversations/events', { withCredentials: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  let messageTimer: ReturnType<typeof setTimeout> | undefined
  let readyCount = 0
  const pending = new Map<string, Set<number>>()
  const pendingMessages = new Map<string, Set<number>>()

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
    if (!onMessageUpdated) {
      pendingMessages.clear()
      return
    }
    const batches = [...pendingMessages.entries()]
    pendingMessages.clear()
    for (const [roomId, seqSet] of batches) {
      const seqs = [...seqSet].sort((a, b) => a - b)
      if (seqs.length) onMessageUpdated({ roomId, seqs })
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
    if (!onMessageUpdated) return
    const item = parseConversionEvent(event)
    if (!item) return
    const set = pendingMessages.get(item.roomId) ?? new Set<number>()
    for (const seq of item.seqs) set.add(seq)
    pendingMessages.set(item.roomId, set)
    if (!messageTimer) messageTimer = setTimeout(flushMessages, 150)
  }

  const onTopicChanged = (event?: Event) => {
    const item = parseTopicChangedEvent(event)
    if (item) handlers.onTopicChanged?.(item)
  }

  const onOrcaDispatchQueued = (event?: Event) => {
    if (!handlers.onOrcaDispatchQueued) return
    const payload = parseGenericJsonEvent(event)
    if (payload) handlers.onOrcaDispatchQueued(payload)
  }

  stream.addEventListener('ready', onReady)
  stream.addEventListener('conversion_changed', onChanged)
  stream.addEventListener('message_updated', onMsgUpdated)
  stream.addEventListener('topic_changed', onTopicChanged)
  stream.addEventListener('orca_dispatch_queued', onOrcaDispatchQueued)
  return () => {
    stream.removeEventListener?.('ready', onReady)
    stream.removeEventListener?.('conversion_changed', onChanged)
    stream.removeEventListener?.('message_updated', onMsgUpdated)
    stream.removeEventListener?.('topic_changed', onTopicChanged)
    stream.removeEventListener?.('orca_dispatch_queued', onOrcaDispatchQueued)
    stream.close()
    clearTimeout(timer)
    clearTimeout(messageTimer)
    timer = undefined
    messageTimer = undefined
    pending.clear()
    pendingMessages.clear()
  }
}
