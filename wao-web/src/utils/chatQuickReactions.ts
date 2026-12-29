import { computed, shallowRef, type ShallowRef } from 'vue'
import { chatEmojiPack } from './chatEmoji'
import { reactionLabel } from './chatReactions'

export interface QuickReactionChoice {
  value: string
  label: string
  defaultGlyph?: string
}

export interface QuickReactionUsageEntry {
  count: number
  score: number
  lastUsedAt: number
  order: number
}

export interface QuickReactionOptions {
  now?: number
}

export const DEFAULT_QUICK_REACTIONS: readonly QuickReactionChoice[] = [
  { value: 'fs|OK|OK', label: 'OK' },
  { value: '👍', label: '点赞', defaultGlyph: '👍' },
  { value: '👀', label: '在看', defaultGlyph: '👀' },
]

export const QUICK_REACTION_HALF_LIFE_MS = 7 * 24 * 60 * 60 * 1000

const MAX_QUICK_REACTIONS = 3
const MAX_STORED_ENTRIES = 32
const STORAGE_PREFIX_V2 = 'wao.im.quick-reactions.v2.'
const STORAGE_PREFIX_V1 = 'wao.im.quick-reactions.v1.'
const REACTION_HISTORY_PREFIX_V2 = 'wao.im.reactions.v2.'

interface StoredQuickState {
  seq: number
  entries: Record<string, QuickReactionUsageEntry>
}

const packByKey = new Map(chatEmojiPack.items.map((item) => [item.key, item]))
const scopeRefs = new Map<string, ShallowRef<StoredQuickState>>()

function normalizeValue(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : ''
}

function spriteReactionValue(key: string): string | null {
  const item = packByKey.get(key)
  if (!item) return null
  return 'fs|' + item.key + '|' + item.label.replace(/\|/g, '').slice(0, 48)
}

function decayFactor(elapsedMs: number): number {
  if (elapsedMs <= 0) return 1
  return Math.pow(0.5, elapsedMs / QUICK_REACTION_HALF_LIFE_MS)
}

function effectiveScore(entry: QuickReactionUsageEntry, now: number): number {
  return entry.score * decayFactor(now - entry.lastUsedAt)
}

function fallbackAliasKey(value: string): string | null {
  if (value === '👍' || value.startsWith('fs|THUMBSUP|')) return 'thumbsup'
  if (value === 'fs|OK|OK' || value.startsWith('fs|OK|')) return 'ok'
  return null
}

function safeReadJson(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as unknown
  } catch {
    return null
  }
}

function trimEntries(
  entries: Record<string, QuickReactionUsageEntry>,
): Record<string, QuickReactionUsageEntry> {
  const sorted = Object.entries(entries).sort((a, b) => compareUsageEntries(a[1], b[1]))
  return Object.fromEntries(sorted.slice(0, MAX_STORED_ENTRIES))
}

function compareUsageEntries(
  a: QuickReactionUsageEntry,
  b: QuickReactionUsageEntry,
): number {
  const refNow = Math.max(a.lastUsedAt, b.lastUsedAt)
  const scoreA = effectiveScore(a, refNow)
  const scoreB = effectiveScore(b, refNow)
  const eps = Math.max(scoreA, scoreB, 1) * 1e-6
  if (Math.abs(scoreB - scoreA) > eps) return scoreB - scoreA
  if (b.lastUsedAt !== a.lastUsedAt) return b.lastUsedAt - a.lastUsedAt
  if (b.order !== a.order) return b.order - a.order
  return b.count - a.count
}

function normalizeV2State(raw: unknown): StoredQuickState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as { seq?: unknown; entries?: unknown }
  if (!record.entries || typeof record.entries !== 'object' || Array.isArray(record.entries)) {
    return null
  }
  const entries: Record<string, QuickReactionUsageEntry> = {}
  let maxOrder = 0
  for (const [rawValue, rawStat] of Object.entries(record.entries as Record<string, unknown>)) {
    const value = normalizeValue(rawValue)
    if (!value || !rawStat || typeof rawStat !== 'object') continue
    const stat = rawStat as Partial<QuickReactionUsageEntry>
    const count =
      typeof stat.count === 'number' && Number.isFinite(stat.count) && stat.count > 0
        ? Math.min(Math.floor(stat.count), 1_000_000)
        : 1
    const score =
      typeof stat.score === 'number' && Number.isFinite(stat.score) && stat.score > 0
        ? Math.min(stat.score, 1_000_000)
        : count
    const lastUsedAt =
      typeof stat.lastUsedAt === 'number' && Number.isFinite(stat.lastUsedAt) && stat.lastUsedAt > 0
        ? stat.lastUsedAt
        : 0
    const order =
      typeof stat.order === 'number' && Number.isSafeInteger(stat.order) && stat.order > 0
        ? stat.order
        : 0
    if (order > maxOrder) maxOrder = order
    entries[value] = { count, score, lastUsedAt, order }
  }
  const seq =
    typeof record.seq === 'number' && Number.isSafeInteger(record.seq) && record.seq >= maxOrder
      ? record.seq
      : maxOrder
  return { seq, entries }
}

function migrateLegacyV1State(scope: string, now: number): StoredQuickState | null {
  const parsed = safeReadJson(STORAGE_PREFIX_V1 + scope)
  if (!parsed) return null
  let ordered: string[] = []
  if (Array.isArray(parsed)) {
    ordered = parsed.map(normalizeValue).filter(Boolean)
  } else if (typeof parsed === 'object') {
    const record = parsed as { slots?: unknown; mru?: unknown }
    const mru = Array.isArray(record.mru) ? record.mru.map(normalizeValue).filter(Boolean) : []
    const slots = Array.isArray(record.slots) ? record.slots.map(normalizeValue).filter(Boolean) : []
    ordered = [...mru, ...slots]
  }
  const entries: Record<string, QuickReactionUsageEntry> = {}
  const seen = new Set<string>()
  const unique: string[] = []
  for (const value of ordered) {
    if (!value || seen.has(value)) continue
    seen.add(value)
    unique.push(value)
  }
  if (!unique.length) return null
  let seq = 0
  for (let i = unique.length - 1; i >= 0; i--) {
    const value = unique[i]!
    seq += 1
    entries[value] = {
      count: 1,
      score: 1 + (unique.length - 1 - i) * 0.05,
      lastUsedAt: now - i * 1000,
      order: seq,
    }
  }
  return { seq, entries }
}

function seedFromReactionHistory(scope: string, now: number): StoredQuickState | null {
  const parsed = safeReadJson(REACTION_HISTORY_PREFIX_V2 + scope)
  if (!Array.isArray(parsed) || !parsed.length) return null
  const entries: Record<string, QuickReactionUsageEntry> = {}
  let seq = 0
  for (let i = parsed.length - 1; i >= 0; i--) {
    const item = parsed[i]
    const [key, rawCount] = Array.isArray(item) ? item : [item, 1]
    if (typeof key !== 'string') continue
    const value = spriteReactionValue(key)
    if (!value || entries[value]) continue
    const count =
      typeof rawCount === 'number' && Number.isSafeInteger(rawCount) && rawCount > 0
        ? Math.min(rawCount, 1_000_000)
        : 1
    seq += 1
    entries[value] = {
      count,
      score: count,
      lastUsedAt: now - i * 1000,
      order: seq,
    }
  }
  return seq > 0 ? { seq, entries } : null
}

function readStoredState(scope: string, now = Date.now()): StoredQuickState {
  if (!scope) return { seq: 0, entries: {} }
  const v2 = normalizeV2State(safeReadJson(STORAGE_PREFIX_V2 + scope))
  if (v2) return v2
  const v1 = migrateLegacyV1State(scope, now)
  if (v1) return v1
  const seeded = seedFromReactionHistory(scope, now)
  if (seeded) return seeded
  return { seq: 0, entries: {} }
}

function writeStoredState(scope: string, state: StoredQuickState) {
  if (!scope) return
  try {
    localStorage.setItem(STORAGE_PREFIX_V2 + scope, JSON.stringify(state))
  } catch {
    /* 隐私模式或存储满时保留内存态 */
  }
}

function getScopeRef(scope: string, syncFromStorage = false): ShallowRef<StoredQuickState> {
  let entry = scopeRefs.get(scope)
  if (!entry) {
    entry = shallowRef<StoredQuickState>(readStoredState(scope))
    scopeRefs.set(scope, entry)
  } else if (syncFromStorage) {
    entry.value = readStoredState(scope)
  }
  return entry
}

export function quickReactionLabel(value: string): string {
  const builtin = DEFAULT_QUICK_REACTIONS.find((item) => item.value === value)
  if (builtin) return builtin.label
  return reactionLabel(value) || value
}

export function rankQuickReactions(
  entries: Readonly<Record<string, QuickReactionUsageEntry>>,
  limit = MAX_QUICK_REACTIONS,
): string[] {
  return Object.entries(entries)
    .filter(([value, stat]) => Boolean(normalizeValue(value)) && stat.count > 0 && stat.score > 0)
    .sort((a, b) => compareUsageEntries(a[1], b[1]))
    .slice(0, limit)
    .map(([value]) => value)
}

export function resolveQuickReactions(
  recentValues: readonly string[],
  limit = MAX_QUICK_REACTIONS,
): QuickReactionChoice[] {
  const result: QuickReactionChoice[] = []
  const seen = new Set<string>()
  const usedAliases = new Set<string>()

  for (const raw of recentValues) {
    const value = normalizeValue(raw)
    if (!value || seen.has(value)) continue
    seen.add(value)
    const alias = fallbackAliasKey(value)
    if (alias) usedAliases.add(alias)
    const builtin = DEFAULT_QUICK_REACTIONS.find((item) => item.value === value)
    result.push(
      builtin ?? {
        value,
        label: quickReactionLabel(value),
        defaultGlyph: value.startsWith('fs|') ? undefined : value,
      },
    )
    if (result.length >= limit) return result
  }

  for (const fallback of DEFAULT_QUICK_REACTIONS) {
    if (seen.has(fallback.value)) continue
    const alias = fallbackAliasKey(fallback.value)
    if (alias && usedAliases.has(alias)) continue
    seen.add(fallback.value)
    if (alias) usedAliases.add(alias)
    result.push(fallback)
    if (result.length >= limit) break
  }

  if (result.length < limit) {
    for (const fallback of DEFAULT_QUICK_REACTIONS) {
      if (seen.has(fallback.value)) continue
      seen.add(fallback.value)
      result.push(fallback)
      if (result.length >= limit) break
    }
  }

  return result
}

/**
 * 动态记录用户从快捷栏或完整表情面板点选的回应表情：
 * - 按账号/成员维度持久化使用次数、时间衰减得分与最近使用时间戳；
 * - 每次点击都重新计算动态前 3 排序，兼顾高频使用与近期偏好变化，避免长期固化。
 */
export function rememberQuickReaction(
  scope: string,
  value: string,
  options?: QuickReactionOptions,
) {
  const normalized = normalizeValue(value)
  if (!scope || !normalized) return
  const now = options?.now ?? Date.now()
  const refEntry = getScopeRef(scope)
  const prevState = refEntry.value
  const prev = prevState.entries[normalized]
  const nextSeq = prevState.seq + 1
  const nextScore = prev ? effectiveScore(prev, now) + 1 : 1
  const nextEntries: Record<string, QuickReactionUsageEntry> = {
    ...prevState.entries,
    [normalized]: {
      count: (prev?.count ?? 0) + 1,
      score: Number(nextScore.toFixed(6)),
      lastUsedAt: now,
      order: nextSeq,
    },
  }
  const nextState: StoredQuickState = {
    seq: nextSeq,
    entries: trimEntries(nextEntries),
  }
  refEntry.value = nextState
  writeStoredState(scope, nextState)
}

export function getQuickReactions(scope: string): QuickReactionChoice[] {
  const stateRef = getScopeRef(scope)
  return resolveQuickReactions(rankQuickReactions(stateRef.value.entries, MAX_QUICK_REACTIONS))
}

export function useQuickReactions(scope: string) {
  const stateRef = getScopeRef(scope, true)
  const quickReactions = computed(() =>
    resolveQuickReactions(rankQuickReactions(stateRef.value.entries, MAX_QUICK_REACTIONS)),
  )
  function remember(value: string, options?: QuickReactionOptions) {
    rememberQuickReaction(scope, value, options)
  }
  return { quickReactions, remember }
}

export function clearQuickReactionCache() {
  scopeRefs.clear()
}
