import { isDesktopWorkspace } from '@/utils/desktopWorkspace'
const PREFIX = 'wao-desktop-cache-v1:'
const REVISION = 'wao-desktop-cache-revision'
function revision() {
  try {
    return localStorage.getItem(REVISION)
  } catch {
    return null
  }
}
const TTL: Record<string, number> = {
  '/api/projects': 30_000,
  '/api/tasks': 10_000,
  '/api/areas': 60_000,
  '/api/members': 60_000,
  '/api/org': 60_000,
  '/api/kbs': 30_000,
  '/api/kb-groups': 30_000,
}
let memberId = ''
let generation = 0
interface PendingEntry {
  promise: Promise<unknown>
  callers: number
}
const pending = new Map<string, PendingEntry>()
function cloneValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value)
    } catch {
      /* 回退 JSON 深拷贝以兼容特殊代理或对象 */
    }
  }
  return JSON.parse(JSON.stringify(value)) as T
}
export function setDesktopCacheMember(id: string) {
  if (id !== memberId) {
    if (memberId || !id) invalidateDesktopCache()
    else {
      generation++
      pending.clear()
    }
    memberId = id
  }
}
export function invalidateDesktopCache() {
  generation++
  pending.clear()
  try {
    localStorage.setItem(REVISION, `${Date.now()}:${Math.random()}`)
    for (const key of Object.keys(localStorage))
      if (key.startsWith(PREFIX)) localStorage.removeItem(key)
  } catch {
    /* Caching is optional. */
  }
}
/** Short-lived, member-scoped reads only; writes invalidate every cached domain. */
export async function desktopCachedRead<T>(url: string, read: () => Promise<T>): Promise<T> {
  const ttl = TTL[url]
  if (!isDesktopWorkspace() || !memberId || !ttl) return read()
  const key = `${PREFIX}${memberId}:${url}`
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null')
    if (value && value.expiresAt > Date.now() && value.expiresAt <= Date.now() + ttl)
      return value.data as T
  } catch {
    /* Invalid cache falls back to the server. */
  }
  let entry = pending.get(key)
  let isAdditionalCaller = false
  if (!entry) {
    const started = generation
    const startedRevision = revision()
    const promise = read()
      .then((data) => {
        if (generation === started && revision() === startedRevision) {
          try {
            localStorage.setItem(key, JSON.stringify({ expiresAt: Date.now() + ttl, data }))
          } catch {
            /* Quota or private mode. */
          }
        }
        return data
      })
      .finally(() => {
        if (pending.get(key) === entry) pending.delete(key)
      })
    entry = { promise, callers: 1 }
    pending.set(key, entry)
  } else {
    entry.callers++
    isAdditionalCaller = true
  }
  const result = (await entry.promise) as T
  // 单调用方直接拿到 freshly parsed 响应对象，避免无意义的整库 JSON 序列化/反序列化脉冲；
  // 并发复用同一在途请求时仍为额外调用方返回独立副本，防止乐观更新相互污染。
  return isAdditionalCaller ? cloneValue(result) : result
}
