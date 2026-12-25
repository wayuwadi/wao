import { computed, shallowRef, type ShallowRef } from 'vue'
import { reactionLabel } from './chatReactions'

export interface QuickReactionChoice {
  value: string
  label: string
  defaultGlyph?: string
}

export const DEFAULT_QUICK_REACTIONS: readonly QuickReactionChoice[] = [
  { value: '✅', label: '已完成', defaultGlyph: '✅' },
  { value: '👀', label: '在看', defaultGlyph: '👀' },
  { value: '👍', label: '点赞', defaultGlyph: '👍' },
]

const MAX_QUICK_REACTIONS = 3
const MAX_STORED_MRU = 12
const STORAGE_PREFIX = 'wao.im.quick-reactions.v1.'

interface StoredQuickState {
  slots: string[]
  mru: string[]
}

const scopeRefs = new Map<string, ShallowRef<StoredQuickState>>()

function normalizeValue(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : ''
}

function dedupeValues(values: readonly unknown[], limit: number): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of values) {
    const value = normalizeValue(raw)
    if (!value || seen.has(value)) continue
    seen.add(value)
    result.push(value)
    if (result.length >= limit) break
  }
  return result
}

function readStoredState(scope: string): StoredQuickState {
  if (!scope) return { slots: [], mru: [] }
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_PREFIX + scope) ?? 'null') as unknown
    if (Array.isArray(parsed)) {
      const slots = dedupeValues(parsed, MAX_QUICK_REACTIONS)
      return { slots, mru: [...slots] }
    }
    if (parsed && typeof parsed === 'object') {
      const record = parsed as { slots?: unknown; mru?: unknown }
      const slots = Array.isArray(record.slots) ? dedupeValues(record.slots, MAX_QUICK_REACTIONS) : []
      const mru = Array.isArray(record.mru) ? dedupeValues(record.mru, MAX_STORED_MRU) : [...slots]
      return { slots, mru }
    }
    return { slots: [], mru: [] }
  } catch {
    return { slots: [], mru: [] }
  }
}

function writeStoredState(scope: string, state: StoredQuickState) {
  if (!scope) return
  try {
    localStorage.setItem(STORAGE_PREFIX + scope, JSON.stringify(state))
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

export function resolveQuickReactions(
  recentValues: readonly string[],
  limit = MAX_QUICK_REACTIONS,
): QuickReactionChoice[] {
  const result: QuickReactionChoice[] = []
  const seen = new Set<string>()

  for (const raw of recentValues) {
    const value = normalizeValue(raw)
    if (!value || seen.has(value)) continue
    seen.add(value)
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
    seen.add(fallback.value)
    result.push(fallback)
    if (result.length >= limit) break
  }

  return result
}

/**
 * 记住用户最近常用的快捷回应表情：
 * - 若表情已在当前 3 枚槽位中：记录最近使用频次但不打乱槽位顺序（防鼠标下按钮跳动），并在后续新表情进入时保护其不被优先淘汰；
 * - 若为表情面板选出的新表情：将其置入首位，并保留当前槽位中最近使用过的 2 枚。
 */
export function rememberQuickReaction(
  scope: string,
  value: string,
  options?: { promoteExisting?: boolean },
) {
  const normalized = normalizeValue(value)
  if (!scope || !normalized) return
  const refEntry = getScopeRef(scope)
  const currentSlots = resolveQuickReactions(refEntry.value.slots).map((item) => item.value)
  const nextMru = [normalized, ...refEntry.value.mru.filter((item) => item !== normalized)].slice(
    0,
    MAX_STORED_MRU,
  )

  let nextSlots: string[]
  if (!options?.promoteExisting && currentSlots.includes(normalized)) {
    nextSlots = currentSlots
  } else {
    const others = currentSlots
      .filter((item) => item !== normalized)
      .sort((a, b) => {
        const ra = refEntry.value.mru.indexOf(a)
        const rb = refEntry.value.mru.indexOf(b)
        const scoreA = ra >= 0 ? ra : 1000 + currentSlots.indexOf(a)
        const scoreB = rb >= 0 ? rb : 1000 + currentSlots.indexOf(b)
        return scoreA - scoreB
      })
    nextSlots = [normalized, ...others].slice(0, MAX_QUICK_REACTIONS)
  }

  const nextState: StoredQuickState = { slots: nextSlots, mru: nextMru }
  refEntry.value = nextState
  writeStoredState(scope, nextState)
}

export function useQuickReactions(scope: string) {
  const stateRef = getScopeRef(scope, true)
  const quickReactions = computed(() => resolveQuickReactions(stateRef.value.slots))
  function remember(value: string, options?: { promoteExisting?: boolean }) {
    rememberQuickReaction(scope, value, options)
  }
  return { quickReactions, remember }
}

export function clearQuickReactionCache() {
  scopeRefs.clear()
}
