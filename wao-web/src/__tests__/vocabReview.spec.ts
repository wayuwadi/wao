import { beforeEach, describe, expect, it, vi } from 'vitest'
import { searchWords, updateWord, type Word } from '@/api/lookup'
import {
  AGAIN_INTERVAL_MS,
  DAY_MS,
  applySessionRating,
  buildReviewQueue,
  computeNextReviewRecord,
  fetchReviewWordPool,
  formatIntervalLabel,
  isWordDueForReview,
  nextHardIntervalMs,
  readVocabReviewStore,
  recordVocabReview,
  selectDueReviewWords,
  selectMasteredRevisitWords,
  submitVocabReviewRating,
  vocabReviewStorageKey,
} from '@/utils/vocabReview'

vi.mock('@/api/lookup', () => ({
  searchWords: vi.fn(),
  updateWord: vi.fn(),
}))

function makeWord(overrides: Partial<Word> = {}): Word {
  return {
    id: overrides.id ?? 'w-1',
    term: overrides.term ?? 'resilient',
    meaning: overrides.meaning ?? 'adj. 有韧性的；能迅速恢复的',
    hits: overrides.hits ?? 3,
    revision: overrides.revision ?? 1,
    mastered: overrides.mastered ?? false,
    firstSeen: overrides.firstSeen ?? '2026-12-01',
    lastSeen: overrides.lastSeen ?? '2026-12-30T10:00:00',
  }
}

describe('vocabReview 间隔记忆引擎', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    localStorage.clear()
  })

  it('按用户隔离读写 localStorage，损坏数据安全回退为空对象', () => {
    const now = 1_700_000_000_000
    recordVocabReview('alice', 'w-1', 'hard', now)
    recordVocabReview('bob', 'w-1', 'again', now)

    const aliceStore = readVocabReviewStore('alice')
    const bobStore = readVocabReviewStore('bob')
    expect(aliceStore['w-1']?.lastRating).toBe('hard')
    expect(aliceStore['w-1']?.intervalMs).toBe(1 * DAY_MS)
    expect(bobStore['w-1']?.lastRating).toBe('again')
    expect(bobStore['w-1']?.intervalMs).toBe(AGAIN_INTERVAL_MS)

    localStorage.setItem(vocabReviewStorageKey('broken'), '{bad-json')
    expect(readVocabReviewStore('broken')).toEqual({})
  })

  it('评分间隔策略：生疏 10 分钟并重置连击，模糊按 1d → 3d → 7d 递增', () => {
    const t0 = 1_700_000_000_000
    const r1 = computeNextReviewRecord('w-1', 'hard', undefined, t0)
    expect(r1.intervalMs).toBe(1 * DAY_MS)
    expect(r1.dueAt).toBe(t0 + 1 * DAY_MS)
    expect(r1.streak).toBe(1)
    expect(nextHardIntervalMs(r1)).toBe(3 * DAY_MS)
    expect(formatIntervalLabel(nextHardIntervalMs(r1))).toBe('3 天后')

    const r2 = computeNextReviewRecord('w-1', 'hard', r1, t0 + DAY_MS)
    expect(r2.intervalMs).toBe(3 * DAY_MS)
    expect(r2.streak).toBe(2)
    expect(nextHardIntervalMs(r2)).toBe(7 * DAY_MS)

    const r3 = computeNextReviewRecord('w-1', 'hard', r2, t0 + 4 * DAY_MS)
    expect(r3.intervalMs).toBe(7 * DAY_MS)
    expect(r3.streak).toBe(3)

    const r4 = computeNextReviewRecord('w-1', 'hard', r3, t0 + 11 * DAY_MS)
    expect(r4.intervalMs).toBe(7 * DAY_MS)

    const reset = computeNextReviewRecord('w-1', 'again', r3, t0 + 12 * DAY_MS)
    expect(reset.intervalMs).toBe(AGAIN_INTERVAL_MS)
    expect(reset.dueAt).toBe(t0 + 12 * DAY_MS + AGAIN_INTERVAL_MS)
    expect(reset.streak).toBe(0)
    expect(formatIntervalLabel(reset.intervalMs)).toBe('10 分钟后')
    expect(nextHardIntervalMs(reset)).toBe(1 * DAY_MS)
  })

  it('默认筛选 mastered=false 且到达计划时刻的生词，支持已掌握随机重温', () => {
    const now = 1_700_000_000_000
    const wDueNew = makeWord({ id: 'w-new', term: 'ephemeral', mastered: false })
    const wDueOld = makeWord({ id: 'w-overdue', term: 'pragmatic', mastered: false })
    const wFuture = makeWord({ id: 'w-future', term: 'candid', mastered: false })
    const wMasteredA = makeWord({ id: 'w-m1', term: 'lucid', mastered: true })
    const wMasteredB = makeWord({ id: 'w-m2', term: 'serene', mastered: true })

    const store = {
      'w-overdue': computeNextReviewRecord('w-overdue', 'again', undefined, now - 20 * 60 * 1000),
      'w-future': computeNextReviewRecord('w-future', 'hard', undefined, now - 1000),
    }

    expect(isWordDueForReview(wDueNew, store, now)).toBe(true)
    expect(isWordDueForReview(wDueOld, store, now)).toBe(true)
    expect(isWordDueForReview(wFuture, store, now)).toBe(false)
    expect(isWordDueForReview(wMasteredA, store, now)).toBe(false)

    const due = selectDueReviewWords([wDueNew, wDueOld, wFuture, wMasteredA], store, now)
    expect(due.map((w) => w.id)).toEqual(['w-overdue', 'w-new'])

    const summary = buildReviewQueue(
      [wDueNew, wDueOld, wFuture, wMasteredA, wMasteredB],
      store,
      { mode: 'due', now },
    )
    expect(summary.dueCount).toBe(2)
    expect(summary.learningCount).toBe(3)
    expect(summary.masteredCount).toBe(2)
    expect(summary.queue.map((w) => w.id)).toEqual(['w-overdue', 'w-new'])

    const revisit = selectMasteredRevisitWords(
      [wDueNew, wMasteredA, wMasteredB],
      10,
      () => 0,
    )
    expect(revisit.map((w) => w.id)).toEqual(['w-m2', 'w-m1'])
  })

  it('会话队列推进：生疏将当前词追加到队尾重现，模糊和已掌握正常推进', () => {
    const queue = [
      makeWord({ id: 'a' }),
      makeWord({ id: 'b' }),
      makeWord({ id: 'c' }),
    ]

    const afterAgain = applySessionRating(queue, 0, 'again')
    expect(afterAgain.requeued).toBe(true)
    expect(afterAgain.nextIndex).toBe(1)
    expect(afterAgain.nextQueue.map((w) => w.id)).toEqual(['a', 'b', 'c', 'a'])

    const afterHard = applySessionRating(afterAgain.nextQueue, 1, 'hard')
    expect(afterHard.requeued).toBe(false)
    expect(afterHard.nextIndex).toBe(2)
    expect(afterHard.nextQueue.map((w) => w.id)).toEqual(['a', 'b', 'c', 'a'])
  })

  it('已掌握评分调用 updateWord(word, true) 同步服务端并落盘本地记录；服务端失败时不写入已掌握', async () => {
    const target = makeWord({ id: 'w-sync', mastered: false, revision: 2 })
    vi.mocked(updateWord).mockResolvedValueOnce(undefined)

    const { record, syncedWord } = await submitVocabReviewRating('alice', target, 'mastered', 1000)
    expect(updateWord).toHaveBeenCalledWith(target, true)
    expect(syncedWord.mastered).toBe(true)
    expect(syncedWord.revision).toBe(3)
    expect(record.lastRating).toBe('mastered')

    const failedWord = makeWord({ id: 'w-fail', mastered: false, revision: 1 })
    vi.mocked(updateWord).mockRejectedValueOnce(new Error('网络错误'))
    await expect(submitVocabReviewRating('alice', failedWord, 'mastered', 2000)).rejects.toThrow(
      '网络错误',
    )
    expect(readVocabReviewStore('alice')['w-fail']).toBeUndefined()
  })

  it('fetchReviewWordPool 复用 searchWords 拉取词池并去重', async () => {
    vi.mocked(searchWords).mockResolvedValueOnce([
      makeWord({ id: 'w-1' }),
      makeWord({ id: 'w-1' }),
      makeWord({ id: 'w-2' }),
    ])
    const pool = await fetchReviewWordPool()
    expect(searchWords).toHaveBeenCalledWith({ search: '', frequent: false, page: 0 })
    expect(pool.map((w) => w.id)).toEqual(['w-1', 'w-2'])
  })
})
