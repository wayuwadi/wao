import Foundation

struct QuickReactionUsageEntry: Codable, Equatable {
    var count: Int
    var score: Double
    var lastUsedAt: TimeInterval
    var order: Int
}

struct QuickReactionState: Codable, Equatable {
    var seq: Int
    var entries: [String: QuickReactionUsageEntry]

    static let empty = QuickReactionState(seq: 0, entries: [:])
}

/// Aligns with wao-web/src/utils/chatQuickReactions.ts:
/// tracks per-account reaction usage with 7-day exponential half-life decay
/// and resolves the dynamic top-3 quick reactions with safe defaults.
enum QuickReactionEngine {
    static let maxQuickReactions = 3
    static let maxStoredEntries = 32
    static let halfLifeSeconds: TimeInterval = 7 * 24 * 60 * 60

    /// Default fallback order aligned with Web (`OK`, `👍` / `THUMBSUP`, `👀` / `GLANCE`),
    /// followed by popular chat reactions as extra fallback if any key is unavailable.
    static let defaultKeys: [String] = ["OK", "THUMBSUP", "GLANCE", "BLUSH", "LOVE"]

    static func decayFactor(elapsedSeconds: TimeInterval) -> Double {
        guard elapsedSeconds > 0 else { return 1 }
        return pow(0.5, elapsedSeconds / halfLifeSeconds)
    }

    static func effectiveScore(_ entry: QuickReactionUsageEntry, now: TimeInterval) -> Double {
        entry.score * decayFactor(elapsedSeconds: now - entry.lastUsedAt)
    }

    private static func compare(_ lhs: QuickReactionUsageEntry, _ rhs: QuickReactionUsageEntry) -> Bool {
        let refNow = max(lhs.lastUsedAt, rhs.lastUsedAt)
        let scoreL = effectiveScore(lhs, now: refNow)
        let scoreR = effectiveScore(rhs, now: refNow)
        let eps = max(scoreL, scoreR, 1) * 1e-6
        if abs(scoreL - scoreR) > eps {
            return scoreL > scoreR
        }
        if lhs.lastUsedAt != rhs.lastUsedAt {
            return lhs.lastUsedAt > rhs.lastUsedAt
        }
        if lhs.order != rhs.order {
            return lhs.order > rhs.order
        }
        return lhs.count > rhs.count
    }

    private static func trim(_ entries: [String: QuickReactionUsageEntry]) -> [String: QuickReactionUsageEntry] {
        guard entries.count > maxStoredEntries else { return entries }
        let sorted = entries.sorted { lhs, rhs in
            if compare(lhs.value, rhs.value) { return true }
            if compare(rhs.value, lhs.value) { return false }
            return lhs.key < rhs.key
        }
        return Dictionary(uniqueKeysWithValues: sorted.prefix(maxStoredEntries).map { ($0.key, $0.value) })
    }

    static func record(
        state: QuickReactionState,
        emojiKey: String,
        now: TimeInterval
    ) -> QuickReactionState {
        let key = emojiKey.trimmed
        guard !key.isEmpty else { return state }
        var nextEntries = state.entries
        let prev = nextEntries[key]
        let nextSeq = state.seq + 1
        let rawScore = prev.map { effectiveScore($0, now: now) + 1 } ?? 1
        let roundedScore = (rawScore * 1_000_000).rounded() / 1_000_000
        nextEntries[key] = QuickReactionUsageEntry(
            count: min((prev?.count ?? 0) + 1, 1_000_000),
            score: min(roundedScore, 1_000_000),
            lastUsedAt: now,
            order: nextSeq
        )
        return QuickReactionState(seq: nextSeq, entries: trim(nextEntries))
    }

    static func seed(
        fromLegacyKeys keys: [String],
        now: TimeInterval,
        availableKeys: Set<String>? = nil
    ) -> QuickReactionState {
        var unique: [String] = []
        var seen = Set<String>()
        for raw in keys {
            let key = raw.trimmed
            guard !key.isEmpty, seen.insert(key).inserted else { continue }
            if let availableKeys, !availableKeys.contains(key) { continue }
            unique.append(key)
        }
        guard !unique.isEmpty else { return .empty }
        var entries: [String: QuickReactionUsageEntry] = [:]
        var seq = 0
        for index in stride(from: unique.count - 1, through: 0, by: -1) {
            let key = unique[index]
            seq += 1
            entries[key] = QuickReactionUsageEntry(
                count: 1,
                score: 1 + Double(unique.count - 1 - index) * 0.05,
                lastUsedAt: now - Double(index),
                order: seq
            )
        }
        return QuickReactionState(seq: seq, entries: trim(entries))
    }

    static func rankKeys(
        from state: QuickReactionState,
        limit: Int = maxQuickReactions
    ) -> [String] {
        guard limit > 0 else { return [] }
        let sorted = state.entries
            .filter { !$0.key.trimmed.isEmpty && $0.value.count > 0 && $0.value.score > 0 }
            .sorted { lhs, rhs in
                if compare(lhs.value, rhs.value) { return true }
                if compare(rhs.value, lhs.value) { return false }
                return lhs.key < rhs.key
            }
        return Array(sorted.prefix(limit).map(\.key))
    }

    static func resolveKeys(
        state: QuickReactionState,
        availableKeys: Set<String>? = nil,
        limit: Int = maxQuickReactions
    ) -> [String] {
        guard limit > 0 else { return [] }
        var result: [String] = []
        var seen = Set<String>()

        func appendIfValid(_ raw: String) {
            let key = raw.trimmed
            guard !key.isEmpty, !seen.contains(key) else { return }
            if let availableKeys, !availableKeys.contains(key) { return }
            seen.insert(key)
            result.append(key)
        }

        for key in rankKeys(from: state, limit: maxStoredEntries) {
            appendIfValid(key)
            if result.count >= limit { return result }
        }
        for fallback in defaultKeys {
            appendIfValid(fallback)
            if result.count >= limit { return result }
        }
        return result
    }

    static func resolve(
        state: QuickReactionState,
        limit: Int = maxQuickReactions
    ) -> [ChatEmoji] {
        let nonDailyByKey = Dictionary(
            uniqueKeysWithValues: ChatEmoji.items
                .filter { $0.daily != true }
                .map { ($0.key, $0) }
        )
        let keys = resolveKeys(
            state: state,
            availableKeys: Set(nonDailyByKey.keys),
            limit: limit
        )
        var resolved = keys.compactMap { nonDailyByKey[$0] }
        if resolved.count < limit {
            let seen = Set(resolved.map(\.key))
            for item in ChatEmoji.defaultItems where !seen.contains(item.key) {
                resolved.append(item)
                if resolved.count >= limit { break }
            }
        }
        return Array(resolved.prefix(limit))
    }
}
