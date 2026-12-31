import Foundation

// MARK: - Spaced-Repetition Flashcard Review Engine (100% aligned with Web PR #453 vocabReview.ts)

enum VocabReviewRating: String, Codable, Equatable, Sendable {
    case again
    case hard
    case mastered
}

enum VocabReviewMode: String, Codable, Equatable, Sendable {
    case due
    case learning
    case mastered

    var badgeLabel: String {
        switch self {
        case .due: return "间隔复习"
        case .learning: return "提前巩固"
        case .mastered: return "随机重温"
        }
    }
}

struct VocabReviewRecord: Codable, Equatable, Sendable {
    let wordId: String
    let dueAt: Int64
    let intervalMs: Int64
    let streak: Int
    let lastReviewedAt: Int64
    let lastRating: VocabReviewRating
}

struct VocabReviewQueueSummary: Equatable, Sendable {
    let mode: VocabReviewMode
    let queue: [WordbookEntry]
    let dueCount: Int
    let learningCount: Int
    let masteredCount: Int
}

enum VocabReviewConstants {
    static let againIntervalMs: Int64 = 10 * 60 * 1_000
    static let dayMs: Int64 = 24 * 60 * 60 * 1_000
    static let hardIntervalStepsMs: [Int64] = [1 * dayMs, 3 * dayMs, 7 * dayMs]
    static let defaultBatchSize = 20
    static let storagePrefix = "wao-vocab-review:v1:"
}

enum VocabReviewEngine {
    static func currentTimeMs() -> Int64 {
        Int64((Date().timeIntervalSince1970 * 1000.0).rounded())
    }

    static func storageKey(owner: String) -> String {
        VocabReviewConstants.storagePrefix + owner.trimmed
    }

    static func readStore(
        owner: String,
        defaults: UserDefaults = .standard
    ) -> [String: VocabReviewRecord] {
        let key = owner.trimmed
        guard !key.isEmpty,
              let data = defaults.data(forKey: storageKey(owner: key)) else {
            return [:]
        }
        guard let decoded = try? JSONDecoder().decode([String: VocabReviewRecord].self, from: data) else {
            return [:]
        }
        return decoded
    }

    static func writeStore(
        _ store: [String: VocabReviewRecord],
        owner: String,
        defaults: UserDefaults = .standard
    ) {
        let key = owner.trimmed
        guard !key.isEmpty,
              let data = try? JSONEncoder().encode(store) else {
            return
        }
        defaults.set(data, forKey: storageKey(owner: key))
    }

    static func isWordDueForReview(
        _ word: WordbookEntry,
        store: [String: VocabReviewRecord],
        nowMs: Int64 = currentTimeMs()
    ) -> Bool {
        if word.mastered { return false }
        guard let record = store[word.id] else { return true }
        return record.dueAt <= nowMs
    }

    static func selectDueReviewWords(
        _ words: [WordbookEntry],
        store: [String: VocabReviewRecord],
        nowMs: Int64 = currentTimeMs()
    ) -> [WordbookEntry] {
        let indexed = words.enumerated().filter { isWordDueForReview($0.element, store: store, nowMs: nowMs) }
        return indexed.sorted { lhs, rhs in
            let recA = store[lhs.element.id]
            let recB = store[rhs.element.id]
            switch (recA, recB) {
            case let (a?, b?):
                if a.dueAt != b.dueAt { return a.dueAt < b.dueAt }
                return lhs.offset < rhs.offset
            case (_?, nil):
                return true
            case (nil, _?):
                return false
            case (nil, nil):
                return lhs.offset < rhs.offset
            }
        }.map(\.element)
    }

    static func selectMasteredRevisitWords(
        _ words: [WordbookEntry],
        limit: Int = VocabReviewConstants.defaultBatchSize,
        randomIndex: ((Int) -> Int)? = nil
    ) -> [WordbookEntry] {
        var copy = words.filter(\.mastered)
        guard copy.count > 1 else {
            return Array(copy.prefix(max(0, limit)))
        }
        for i in stride(from: copy.count - 1, through: 1, by: -1) {
            let j: Int
            if let randomIndex {
                j = min(max(0, randomIndex(i + 1)), i)
            } else {
                j = Int.random(in: 0...i)
            }
            if i != j {
                copy.swapAt(i, j)
            }
        }
        return Array(copy.prefix(max(0, limit)))
    }

    static func buildReviewQueue(
        words: [WordbookEntry],
        store: [String: VocabReviewRecord],
        mode: VocabReviewMode = .due,
        nowMs: Int64 = currentTimeMs(),
        limit: Int = VocabReviewConstants.defaultBatchSize,
        randomIndex: ((Int) -> Int)? = nil
    ) -> VocabReviewQueueSummary {
        let dueAll = selectDueReviewWords(words, store: store, nowMs: nowMs)
        let learningAll = words.filter { !$0.mastered }
        let masteredCount = words.count - learningAll.count
        let clampedLimit = max(0, limit)

        let queue: [WordbookEntry]
        switch mode {
        case .due:
            queue = Array(dueAll.prefix(clampedLimit))
        case .learning:
            queue = Array(learningAll.prefix(clampedLimit))
        case .mastered:
            queue = selectMasteredRevisitWords(words, limit: clampedLimit, randomIndex: randomIndex)
        }

        return VocabReviewQueueSummary(
            mode: mode,
            queue: queue,
            dueCount: dueAll.count,
            learningCount: learningAll.count,
            masteredCount: masteredCount
        )
    }

    static func nextHardIntervalMs(previous: VocabReviewRecord?) -> Int64 {
        let nextStreak = (previous?.lastRating == .hard ? (previous?.streak ?? 0) : 0) + 1
        let idx = min(nextStreak - 1, VocabReviewConstants.hardIntervalStepsMs.count - 1)
        return VocabReviewConstants.hardIntervalStepsMs[idx]
    }

    static func formatIntervalLabel(_ intervalMs: Int64) -> String {
        let hourMs: Int64 = 60 * 60 * 1_000
        if intervalMs < hourMs {
            let mins = max(1, Int((Double(intervalMs) / 60_000.0).rounded()))
            return "\(mins) 分钟后"
        }
        let days = max(1, Int((Double(intervalMs) / Double(VocabReviewConstants.dayMs)).rounded()))
        return "\(days) 天后"
    }

    static func computeNextReviewRecord(
        wordId: String,
        rating: VocabReviewRating,
        previous: VocabReviewRecord? = nil,
        nowMs: Int64 = currentTimeMs()
    ) -> VocabReviewRecord {
        switch rating {
        case .again:
            return VocabReviewRecord(
                wordId: wordId,
                dueAt: nowMs + VocabReviewConstants.againIntervalMs,
                intervalMs: VocabReviewConstants.againIntervalMs,
                streak: 0,
                lastReviewedAt: nowMs,
                lastRating: .again
            )
        case .hard:
            let nextStreak = (previous?.lastRating == .hard ? (previous?.streak ?? 0) : 0) + 1
            let idx = min(nextStreak - 1, VocabReviewConstants.hardIntervalStepsMs.count - 1)
            let interval = VocabReviewConstants.hardIntervalStepsMs[idx]
            return VocabReviewRecord(
                wordId: wordId,
                dueAt: nowMs + interval,
                intervalMs: interval,
                streak: nextStreak,
                lastReviewedAt: nowMs,
                lastRating: .hard
            )
        case .mastered:
            let masteredInterval = VocabReviewConstants.hardIntervalStepsMs.last ?? (7 * VocabReviewConstants.dayMs)
            return VocabReviewRecord(
                wordId: wordId,
                dueAt: nowMs + masteredInterval,
                intervalMs: masteredInterval,
                streak: VocabReviewConstants.hardIntervalStepsMs.count,
                lastReviewedAt: nowMs,
                lastRating: .mastered
            )
        }
    }

    @discardableResult
    static func recordReview(
        owner: String,
        wordId: String,
        rating: VocabReviewRating,
        nowMs: Int64 = currentTimeMs(),
        defaults: UserDefaults = .standard
    ) -> VocabReviewRecord {
        var store = readStore(owner: owner, defaults: defaults)
        let record = computeNextReviewRecord(
            wordId: wordId,
            rating: rating,
            previous: store[wordId],
            nowMs: nowMs
        )
        store[wordId] = record
        writeStore(store, owner: owner, defaults: defaults)
        return record
    }

    static func applySessionRating(
        queue: [WordbookEntry],
        currentIndex: Int,
        rating: VocabReviewRating
    ) -> (nextQueue: [WordbookEntry], nextIndex: Int, requeued: Bool) {
        guard currentIndex >= 0, currentIndex < queue.count else {
            return (queue, currentIndex, false)
        }
        let current = queue[currentIndex]
        if rating == .again {
            var nextQueue = queue
            nextQueue.append(current)
            return (nextQueue, currentIndex + 1, true)
        }
        return (queue, currentIndex + 1, false)
    }

    static func submitRating(
        owner: String,
        word: WordbookEntry,
        rating: VocabReviewRating,
        nowMs: Int64 = currentTimeMs(),
        defaults: UserDefaults = .standard,
        syncMastered: (WordbookEntry) async throws -> Void
    ) async throws -> (record: VocabReviewRecord, syncedWord: WordbookEntry) {
        var syncedWord = word
        if rating == .mastered && !word.mastered {
            try await syncMastered(word)
            syncedWord = WordbookEntry(
                id: word.id,
                term: word.term,
                meaning: word.meaning,
                hits: word.hits,
                revision: word.revision + 1,
                mastered: true,
                firstSeen: word.firstSeen,
                lastSeen: word.lastSeen
            )
        }
        let record = recordReview(
            owner: owner,
            wordId: word.id,
            rating: rating,
            nowMs: nowMs,
            defaults: defaults
        )
        return (record, syncedWord)
    }
}
