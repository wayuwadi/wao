import { isNativeChatProtocol } from './conversationEvents'

export interface TaskChangeItem {
  taskId: string
  action: 'upsert' | 'delete'
}

export interface TaskChangeHint {
  full?: boolean
  changes?: TaskChangeItem[]
}

const MAX_INCREMENTAL_BATCH = 5

function parseChangeEvent(event?: Event): TaskChangeItem | null {
  const raw = (event as MessageEvent<unknown> | undefined)?.data
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    const parsed = JSON.parse(trimmed) as { taskId?: unknown; action?: unknown }
    if (typeof parsed.taskId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(parsed.taskId)) {
      return null
    }
    const action = parsed.action === 'delete' ? 'delete' : 'upsert'
    return { taskId: parsed.taskId, action }
  } catch {
    return null
  }
}

/** SSE only invalidates; the store's normal reads keep authorization and draft protection. */
export function connectTaskChanges(refresh: (hint?: TaskChangeHint) => void) {
  if (typeof EventSource === 'undefined' || isNativeChatProtocol()) return () => undefined
  const stream = new EventSource('/api/task-changes', { withCredentials: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  let needFull = false
  const pending = new Map<string, 'upsert' | 'delete'>()

  const flush = () => {
    timer = undefined
    const full = needFull || pending.size === 0 || pending.size > MAX_INCREMENTAL_BATCH
    const changes: TaskChangeItem[] = [...pending.entries()].map(([taskId, action]) => ({ taskId, action }))
    needFull = false
    pending.clear()
    refresh(full ? { full: true } : { changes })
  }

  const schedule = () => {
    if (timer) return
    timer = setTimeout(flush, 150)
  }

  const onChanged = (event?: Event) => {
    const item = parseChangeEvent(event)
    if (!item) {
      needFull = true
    } else if (!needFull) {
      pending.set(item.taskId, item.action)
      if (pending.size > MAX_INCREMENTAL_BATCH) needFull = true
    }
    schedule()
  }

  const onReady = () => {
    needFull = true
    schedule()
  }

  stream.addEventListener('changed', onChanged)
  // Recover writes missed while reconnecting; ordinary polling remains the fallback.
  stream.addEventListener('ready', onReady)
  return () => {
    stream.close()
    clearTimeout(timer)
    timer = undefined
    needFull = false
    pending.clear()
  }
}
