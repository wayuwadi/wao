import { ref } from 'vue'

const STORAGE_KEY = 'wao.im.branchSeen.v1'
const MAX_STORED_ENTRIES = 200

const seenSeqByBranch = new Map<string, number>()
const unreadLatestSeqByBranch = new Map<string, number>()
let hydrated = false

/** 响应式版本号，用于驱动 Vue computed 在分支未读状态变化时自动重算 */
export const branchUnreadVersion = ref(0)

function branchKey(roomId: string, rootSeq: number): string {
  return `${roomId}:${rootSeq}`
}

function hydrateFromStorage() {
  if (hydrated) return
  hydrated = true
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object') return
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        seenSeqByBranch.set(k, v)
      }
    }
  } catch {
    /* localStorage 不可用或损坏时静默忽略 */
  }
}

function persistToStorage() {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    const entries = [...seenSeqByBranch.entries()]
    const trimmed = entries.length > MAX_STORED_ENTRIES
      ? entries.slice(entries.length - MAX_STORED_ENTRIES)
      : entries
    const obj: Record<string, number> = {}
    for (const [k, v] of trimmed) obj[k] = v
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(obj))
  } catch {
    /* 静默容错 */
  }
}

export function getLastSeenBranchSeq(roomId: string, rootSeq: number): number {
  hydrateFromStorage()
  return seenSeqByBranch.get(branchKey(roomId, rootSeq)) ?? 0
}

export function markBranchSeen(roomId: string, rootSeq: number, latestSeq: number) {
  hydrateFromStorage()
  const key = branchKey(roomId, rootSeq)
  const prev = seenSeqByBranch.get(key) ?? 0
  const next = Math.max(prev, Number.isFinite(latestSeq) ? latestSeq : 0)
  const hadUnread = unreadLatestSeqByBranch.delete(key)
  if (next > prev) {
    seenSeqByBranch.set(key, next)
    persistToStorage()
    branchUnreadVersion.value++
  } else if (hadUnread) {
    branchUnreadVersion.value++
  }
}

export function recordBranchIncoming(roomId: string, rootSeq: number, incomingSeq: number): boolean {
  hydrateFromStorage()
  if (!(incomingSeq > 0)) return false
  const key = branchKey(roomId, rootSeq)
  const seen = seenSeqByBranch.get(key) ?? 0
  if (incomingSeq <= seen) return false
  const prevUnread = unreadLatestSeqByBranch.get(key) ?? 0
  if (incomingSeq > prevUnread) {
    unreadLatestSeqByBranch.set(key, incomingSeq)
    branchUnreadVersion.value++
  }
  return true
}

export function hasBranchUnread(roomId: string, rootSeq: number): boolean {
  hydrateFromStorage()
  void branchUnreadVersion.value
  const key = branchKey(roomId, rootSeq)
  const unreadSeq = unreadLatestSeqByBranch.get(key) ?? 0
  const seen = seenSeqByBranch.get(key) ?? 0
  return unreadSeq > seen
}

export function __resetBranchUnreadForTest() {
  seenSeqByBranch.clear()
  unreadLatestSeqByBranch.clear()
  hydrated = false
  branchUnreadVersion.value++
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(STORAGE_KEY)
    } catch {
      /* ignore */
    }
  }
}
