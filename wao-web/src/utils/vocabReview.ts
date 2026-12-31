import { searchWords, updateWord, type Word } from '@/api/lookup'

export type VocabReviewRating = 'again' | 'hard' | 'mastered'
export type VocabReviewMode = 'due' | 'mastered' | 'learning'

export interface VocabReviewRecord {
  wordId: string
  dueAt: number
  intervalMs: number
  streak: number
  lastReviewedAt: number
  lastRating: VocabReviewRating
}

export type VocabReviewStore = Record<string, VocabReviewRecord>

export const AGAIN_INTERVAL_MS = 10 * 60 * 1000
export const DAY_MS = 24 * 60 * 60 * 1000
export const HARD_INTERVAL_STEPS_MS = [1 * DAY_MS, 3 * DAY_MS, 7 * DAY_MS] as const
export const DEFAULT_REVIEW_BATCH_SIZE = 20

const STORAGE_PREFIX = 'wao-vocab-review:v1:'

export function vocabReviewStorageKey(owner: string): string {
  return `${STORAGE_PREFIX}${owner.trim()}`
}

export function readVocabReviewStore(owner: string): VocabReviewStore {
  const key = owner.trim()
  if (!key) return {}
  try {
    const raw = window.localStorage.getItem(vocabReviewStorageKey(key))
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: VocabReviewStore = {}
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue
      const item = value as Partial<VocabReviewRecord>
      if (
        typeof item.dueAt === 'number' &&
        Number.isFinite(item.dueAt) &&
        typeof item.intervalMs === 'number' &&
        Number.isFinite(item.intervalMs) &&
        typeof item.streak === 'number' &&
        Number.isFinite(item.streak) &&
        typeof item.lastReviewedAt === 'number' &&
        Number.isFinite(item.lastReviewedAt) &&
        (item.lastRating === 'again' ||
          item.lastRating === 'hard' ||
          item.lastRating === 'mastered')
      ) {
        result[id] = {
          wordId: typeof item.wordId === 'string' && item.wordId ? item.wordId : id,
          dueAt: item.dueAt,
          intervalMs: item.intervalMs,
          streak: item.streak,
          lastReviewedAt: item.lastReviewedAt,
          lastRating: item.lastRating,
        }
      }
    }
    return result
  } catch {
    return {}
  }
}

export function writeVocabReviewStore(owner: string, store: VocabReviewStore): void {
  const key = owner.trim()
  if (!key) return
  try {
    window.localStorage.setItem(vocabReviewStorageKey(key), JSON.stringify(store))
  } catch {
    /* 浏览器隐私模式或配额不足时静默降级，不阻塞复习流程 */
  }
}

export function isWordDueForReview(
  word: Word,
  store: VocabReviewStore,
  now = Date.now(),
): boolean {
  if (word.mastered) return false
  const record = store[word.id]
  if (!record) return true
  return record.dueAt <= now
}

export function selectDueReviewWords(
  words: Word[],
  store: VocabReviewStore,
  now = Date.now(),
): Word[] {
  const due = words.filter((word) => isWordDueForReview(word, store, now))
  return due.sort((a, b) => {
    const recA = store[a.id]
    const recB = store[b.id]
    if (recA && recB) return recA.dueAt - recB.dueAt
    if (recA && !recB) return -1
    if (!recA && recB) return 1
    return 0
  })
}

export function selectMasteredRevisitWords(
  words: Word[],
  limit = DEFAULT_REVIEW_BATCH_SIZE,
  randomFn: () => number = Math.random,
): Word[] {
  const pool = words.filter((word) => word.mastered)
  const copy = [...pool]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(randomFn() * (i + 1))
    const tmp = copy[i]!
    copy[i] = copy[j]!
    copy[j] = tmp
  }
  return copy.slice(0, Math.max(0, limit))
}

export interface ReviewQueueSummary {
  mode: VocabReviewMode
  queue: Word[]
  dueCount: number
  learningCount: number
  masteredCount: number
}

export function buildReviewQueue(
  words: Word[],
  store: VocabReviewStore,
  options?: {
    mode?: VocabReviewMode
    now?: number
    limit?: number
    randomFn?: () => number
  },
): ReviewQueueSummary {
  const now = options?.now ?? Date.now()
  const limit = options?.limit ?? DEFAULT_REVIEW_BATCH_SIZE
  const mode = options?.mode ?? 'due'
  const dueAll = selectDueReviewWords(words, store, now)
  const learningAll = words.filter((word) => !word.mastered)
  const masteredCount = words.length - learningAll.length

  let queue: Word[]
  if (mode === 'mastered') {
    queue = selectMasteredRevisitWords(words, limit, options?.randomFn)
  } else if (mode === 'learning') {
    queue = learningAll.slice(0, Math.max(0, limit))
  } else {
    queue = dueAll.slice(0, Math.max(0, limit))
  }

  return {
    mode,
    queue,
    dueCount: dueAll.length,
    learningCount: learningAll.length,
    masteredCount,
  }
}

export function nextHardIntervalMs(previous?: VocabReviewRecord): number {
  const nextStreak = (previous?.lastRating === 'hard' ? previous.streak : 0) + 1
  const idx = Math.min(nextStreak - 1, HARD_INTERVAL_STEPS_MS.length - 1)
  return HARD_INTERVAL_STEPS_MS[idx]!
}

export function formatIntervalLabel(intervalMs: number): string {
  if (intervalMs < 60 * 60 * 1000) {
    const mins = Math.max(1, Math.round(intervalMs / (60 * 1000)))
    return `${mins} 分钟后`
  }
  const days = Math.max(1, Math.round(intervalMs / DAY_MS))
  return `${days} 天后`
}

export function computeNextReviewRecord(
  wordId: string,
  rating: VocabReviewRating,
  previous?: VocabReviewRecord,
  now = Date.now(),
): VocabReviewRecord {
  if (rating === 'again') {
    return {
      wordId,
      dueAt: now + AGAIN_INTERVAL_MS,
      intervalMs: AGAIN_INTERVAL_MS,
      streak: 0,
      lastReviewedAt: now,
      lastRating: 'again',
    }
  }
  if (rating === 'hard') {
    const nextStreak = (previous?.lastRating === 'hard' ? previous.streak : 0) + 1
    const idx = Math.min(nextStreak - 1, HARD_INTERVAL_STEPS_MS.length - 1)
    const intervalMs = HARD_INTERVAL_STEPS_MS[idx]!
    return {
      wordId,
      dueAt: now + intervalMs,
      intervalMs,
      streak: nextStreak,
      lastReviewedAt: now,
      lastRating: 'hard',
    }
  }
  const masteredInterval = HARD_INTERVAL_STEPS_MS[HARD_INTERVAL_STEPS_MS.length - 1]!
  return {
    wordId,
    dueAt: now + masteredInterval,
    intervalMs: masteredInterval,
    streak: HARD_INTERVAL_STEPS_MS.length,
    lastReviewedAt: now,
    lastRating: 'mastered',
  }
}

export function recordVocabReview(
  owner: string,
  wordId: string,
  rating: VocabReviewRating,
  now = Date.now(),
): VocabReviewRecord {
  const store = readVocabReviewStore(owner)
  const record = computeNextReviewRecord(wordId, rating, store[wordId], now)
  store[wordId] = record
  writeVocabReviewStore(owner, store)
  return record
}

export function applySessionRating<T extends { id: string }>(
  queue: T[],
  currentIndex: number,
  rating: VocabReviewRating,
): { nextQueue: T[]; nextIndex: number; requeued: boolean } {
  const current = queue[currentIndex]
  if (!current) {
    return { nextQueue: [...queue], nextIndex: currentIndex, requeued: false }
  }
  if (rating === 'again') {
    return {
      nextQueue: [...queue, current],
      nextIndex: currentIndex + 1,
      requeued: true,
    }
  }
  return {
    nextQueue: [...queue],
    nextIndex: currentIndex + 1,
    requeued: false,
  }
}

export async function fetchReviewWordPool(maxPages = 2): Promise<Word[]> {
  const collected: Word[] = []
  const seen = new Set<string>()
  for (let page = 0; page < maxPages; page++) {
    const batch = await searchWords({
      search: '',
      frequent: false,
      page,
    })
    for (const item of batch) {
      if (!seen.has(item.id)) {
        seen.add(item.id)
        collected.push(item)
      }
    }
    if (batch.length < 50) break
  }
  return collected
}

export async function submitVocabReviewRating(
  owner: string,
  word: Word,
  rating: VocabReviewRating,
  now = Date.now(),
): Promise<{ record: VocabReviewRecord; syncedWord: Word }> {
  let syncedWord = word
  if (rating === 'mastered' && !word.mastered) {
    await updateWord(word, true)
    syncedWord = { ...word, mastered: true, revision: word.revision + 1 }
  }
  const record = recordVocabReview(owner, word.id, rating, now)
  return { record, syncedWord }
}
