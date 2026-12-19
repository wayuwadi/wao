const MAX_MEMORY_THUMBS = 800
const MAX_HIGH_CONCURRENCY = 6
const MAX_LOW_CONCURRENCY = 3

interface QueueEntry {
  url: string
  priority: 'high' | 'low'
  resolve: (value: string | null) => void
}

let activeOwner = ''
const memoryCache = new Map<string, string>()
const inFlight = new Map<string, Promise<string | null>>()
const highQueue: QueueEntry[] = []
const lowQueue: QueueEntry[] = []
const queuedByUrl = new Map<string, { entry: QueueEntry; resolvers: Array<(v: string | null) => void> }>()
let highRunning = 0
let lowRunning = 0
let activeController: AbortController | null = null
let lowBatchToken = 0
let visibilityHooked = false

function isCacheableThumbUrl(url: string): boolean {
  return url.startsWith('/api/')
}

function canUseBlobCache(): boolean {
  return (
    typeof fetch === 'function' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  )
}

function hookVisibility() {
  if (visibilityHooked || typeof document === 'undefined') return
  visibilityHooked = true
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) pumpQueues()
  })
}

function revokeAllMemory() {
  for (const blobUrl of memoryCache.values()) {
    try {
      URL.revokeObjectURL(blobUrl)
    } catch {
      /* 忽略环境差异 */
    }
  }
  memoryCache.clear()
}

function drainQueueWithNull(queue: QueueEntry[]) {
  while (queue.length) {
    const item = queue.shift()!
    const group = queuedByUrl.get(item.url)
    queuedByUrl.delete(item.url)
    if (group) {
      for (const fn of group.resolvers) fn(null)
    } else {
      item.resolve(null)
    }
  }
}

export function clearThumbCache() {
  activeController?.abort()
  activeController = null
  lowBatchToken += 1
  drainQueueWithNull(highQueue)
  drainQueueWithNull(lowQueue)
  inFlight.clear()
  revokeAllMemory()
  highRunning = 0
  lowRunning = 0
}

export function ensureThumbOwner(ownerKey: string) {
  if (ownerKey === activeOwner) return
  clearThumbCache()
  activeOwner = ownerKey
}

export function peekCachedThumb(ownerKey: string, url: string): string | null {
  if (!url) return null
  if (!isCacheableThumbUrl(url)) return url
  if (!ownerKey || ownerKey !== activeOwner) return null
  const hit = memoryCache.get(url)
  if (!hit) return null
  // LRU: 命中后刷新到队尾
  memoryCache.delete(url)
  memoryCache.set(url, hit)
  return hit
}

export function evictCachedThumb(ownerKey: string, url: string) {
  if (!ownerKey || ownerKey !== activeOwner) return
  const existing = memoryCache.get(url)
  if (!existing) return
  memoryCache.delete(url)
  try {
    URL.revokeObjectURL(existing)
  } catch {
    /* 忽略环境差异 */
  }
}

function putMemoryThumb(url: string, blobUrl: string) {
  const previous = memoryCache.get(url)
  if (previous && previous !== blobUrl) {
    try {
      URL.revokeObjectURL(previous)
    } catch {
      /* 忽略环境差异 */
    }
    memoryCache.delete(url)
  }
  memoryCache.set(url, blobUrl)
  while (memoryCache.size > MAX_MEMORY_THUMBS) {
    const oldest = memoryCache.entries().next().value as [string, string] | undefined
    if (!oldest) break
    memoryCache.delete(oldest[0])
    try {
      URL.revokeObjectURL(oldest[1])
    } catch {
      /* 忽略环境差异 */
    }
  }
}

async function fetchThumbBlob(url: string, ownerSnapshot: string, signal: AbortSignal): Promise<string | null> {
  try {
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      signal,
    })
    if (signal.aborted || ownerSnapshot !== activeOwner) return null
    if (!response.ok) return null
    const contentType = (response.headers.get('content-type') || '').toLowerCase()
    if (contentType && !contentType.startsWith('image/') && contentType !== 'application/octet-stream') {
      return null
    }
    const blob = await response.blob()
    if (signal.aborted || ownerSnapshot !== activeOwner || blob.size === 0) return null
    const objectUrl = URL.createObjectURL(blob)
    if (signal.aborted || ownerSnapshot !== activeOwner) {
      try {
        URL.revokeObjectURL(objectUrl)
      } catch {
        /* 忽略 */
      }
      return null
    }
    putMemoryThumb(url, objectUrl)
    return objectUrl
  } catch {
    return null
  }
}

function startTask(entry: QueueEntry, lane: 'high' | 'low') {
  const group = queuedByUrl.get(entry.url)
  queuedByUrl.delete(entry.url)
  const resolvers = group ? group.resolvers : [entry.resolve]
  const ownerSnapshot = activeOwner
  if (!activeController) activeController = new AbortController()
  const signal = activeController.signal

  if (lane === 'high') highRunning += 1
  else lowRunning += 1

  const promise = fetchThumbBlob(entry.url, ownerSnapshot, signal).finally(() => {
    inFlight.delete(entry.url)
    if (lane === 'high') highRunning = Math.max(0, highRunning - 1)
    else lowRunning = Math.max(0, lowRunning - 1)
    pumpQueues()
  })
  inFlight.set(entry.url, promise)
  void promise.then((result) => {
    for (const fn of resolvers) fn(result)
  })
}

function pumpQueues() {
  while (highRunning < MAX_HIGH_CONCURRENCY && highQueue.length > 0) {
    const next = highQueue.shift()!
    startTask(next, 'high')
  }
  const hidden = typeof document !== 'undefined' && document.hidden
  if (hidden || highQueue.length > 0 || highRunning >= MAX_HIGH_CONCURRENCY) return
  while (lowRunning < MAX_LOW_CONCURRENCY && lowQueue.length > 0) {
    const next = lowQueue.shift()!
    startTask(next, 'low')
  }
}

export function resolveThumbUrl(
  ownerKey: string,
  url: string,
  priority: 'high' | 'low' = 'high',
): Promise<string | null> {
  if (!url) return Promise.resolve(null)
  if (!isCacheableThumbUrl(url)) return Promise.resolve(url)
  if (!canUseBlobCache()) return Promise.resolve(url)
  if (!ownerKey) return Promise.resolve(url)

  hookVisibility()
  ensureThumbOwner(ownerKey)

  const cached = peekCachedThumb(ownerKey, url)
  if (cached) return Promise.resolve(cached)

  const running = inFlight.get(url)
  if (running) return running

  const existing = queuedByUrl.get(url)
  if (existing) {
    if (priority === 'high' && existing.entry.priority === 'low') {
      const idx = lowQueue.indexOf(existing.entry)
      if (idx >= 0) lowQueue.splice(idx, 1)
      existing.entry.priority = 'high'
      highQueue.push(existing.entry)
      pumpQueues()
    }
    return new Promise((resolve) => {
      existing.resolvers.push(resolve)
    })
  }

  return new Promise((resolve) => {
    const entry: QueueEntry = { url, priority, resolve }
    queuedByUrl.set(url, { entry, resolvers: [resolve] })
    if (priority === 'high') highQueue.push(entry)
    else lowQueue.push(entry)
    pumpQueues()
  })
}

export function cancelLowPriorityPreloads() {
  lowBatchToken += 1
  drainQueueWithNull(lowQueue)
}

export function preloadThumbUrls(ownerKey: string, urls: string[], options?: { replaceLowQueue?: boolean }) {
  if (!ownerKey || !urls.length || !canUseBlobCache()) return
  hookVisibility()
  ensureThumbOwner(ownerKey)
  if (options?.replaceLowQueue) {
    cancelLowPriorityPreloads()
  }
  const token = lowBatchToken
  const seen = new Set<string>()
  for (const url of urls) {
    if (token !== lowBatchToken || ownerKey !== activeOwner) return
    if (!url || seen.has(url) || !isCacheableThumbUrl(url)) continue
    seen.add(url)
    if (memoryCache.has(url) || inFlight.has(url) || queuedByUrl.has(url)) continue
    void resolveThumbUrl(ownerKey, url, 'low')
  }
}

export function thumbCacheStats() {
  return {
    owner: activeOwner,
    cached: memoryCache.size,
    inFlight: inFlight.size,
    highQueued: highQueue.length,
    lowQueued: lowQueue.length,
  }
}
