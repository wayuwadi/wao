import Foundation

enum OrcaReceiptVisualState: Equatable {
    case queued
    case delivered
    case running
    case needsYou
    case done
    case failed

    /// Higher value wins when a single message has multiple Orca handoff records.
    var priority: Int {
        switch self {
        case .needsYou: return 6
        case .failed: return 5
        case .running: return 4
        case .queued: return 3
        case .delivered: return 2
        case .done: return 1
        }
    }
}

enum OrcaReceiptPresentation {
    private static let timezoneSuffixRegex = try! NSRegularExpression(
        pattern: #"(?:Z|[+-]\d{2}:?\d{2})$"#,
        options: [.caseInsensitive]
    )

    static func visualState(for status: String) -> OrcaReceiptVisualState {
        switch status.trimmed {
        case "queued":
            return .queued
        case "delivered", "succeeded":
            return .delivered
        case "running":
            return .running
        case "needs_you":
            return .needsYou
        case "done":
            return .done
        case "failed":
            return .failed
        default:
            return .delivered
        }
    }

    static func badgeSystemImage(for status: String) -> String {
        switch visualState(for: status) {
        case .queued: return "clock"
        case .delivered: return "bolt"
        case .running: return "bolt.fill"
        case .needsYou: return "circle.fill"
        case .done: return "checkmark"
        case .failed: return "exclamationmark.triangle"
        }
    }

    static func stateShortLabel(for state: OrcaReceiptVisualState) -> String {
        switch state {
        case .queued: return "排队中"
        case .delivered: return "已送达"
        case .running: return "执行中"
        case .needsYou: return "待拍板"
        case .done: return "已完成"
        case .failed: return "失败"
        }
    }

    static func badgeLabel(for status: String, batchCount: Int = 1, count: Int = 1) -> String {
        var result = stateShortLabel(for: visualState(for: status))
        if batchCount > 1 {
            result += " ·\(batchCount)条"
        }
        if count > 1 {
            result += " ×\(count)"
        }
        return result
    }

    static func primaryItem(in items: [MessageConversionItem]) -> MessageConversionItem? {
        guard !items.isEmpty else { return nil }
        var best = items[0]
        var bestPriority = visualState(for: best.status).priority
        for item in items.dropFirst() {
            let p = visualState(for: item.status).priority
            if p >= bestPriority {
                best = item
                bestPriority = p
            }
        }
        return best
    }

    static func badgeLabel(for items: [MessageConversionItem]) -> String {
        guard let primary = primaryItem(in: items) else {
            return stateShortLabel(for: .delivered)
        }
        return badgeLabel(
            for: primary.status,
            batchCount: batchCount(for: primary),
            count: items.count
        )
    }

    static func batchCount(for item: MessageConversionItem) -> Int {
        if let raw = item.meta?["batchCount"]?.trimmed,
           let parsed = Int(raw),
           parsed > 0 {
            return parsed
        }
        let seqs = sourceSeqs(for: item)
        return max(1, seqs.count)
    }

    static func sourceSeqs(for item: MessageConversionItem) -> [Int] {
        guard let raw = item.meta?["sourceSeqs"]?.trimmed, !raw.isEmpty else {
            return []
        }
        if raw.hasPrefix("["),
           let data = raw.data(using: .utf8),
           let decoded = try? JSONDecoder().decode([Int].self, from: data) {
            return Array(Set(decoded.filter { $0 > 0 })).sorted()
        }
        let cleaned = raw
            .trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        let tokens = cleaned.split { ch in
            ch == "," || ch == " " || ch == "\t" || ch == "\n"
        }
        let parsed = tokens.compactMap { Int($0.trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))) }
            .filter { $0 > 0 }
        return Array(Set(parsed)).sorted()
    }

    static func batchSummaryText(for item: MessageConversionItem) -> String? {
        let count = batchCount(for: item)
        guard count > 1 else { return nil }
        let seqs = sourceSeqs(for: item)
        if let first = seqs.first, let last = seqs.last, seqs.count >= 2 {
            return "合并转交 \(count) 条消息（#\(first) – #\(last)）"
        }
        if let only = seqs.first {
            return "合并转交 \(count) 条消息（#\(only)）"
        }
        return "合并转交 \(count) 条消息"
    }

    static func statusLabel(for status: String) -> String {
        switch status.trimmed {
        case "queued": return "排队中"
        case "delivered", "succeeded": return "已送达"
        case "running": return "执行中"
        case "needs_you": return "待拍板"
        case "done": return "已完成"
        case "failed": return "失败"
        default:
            let clean = status.trimmed
            return clean.isEmpty ? "已转交" : clean
        }
    }

    static func rawTimestamp(for item: MessageConversionItem) -> String? {
        let candidates: [String?]
        if item.status.trimmed == "done" {
            candidates = [item.meta?["doneAt"], item.updatedAt, item.createdAt]
        } else {
            candidates = [item.updatedAt, item.createdAt]
        }
        for candidate in candidates {
            if let value = candidate?.trimmed, !value.isEmpty {
                return value
            }
        }
        return nil
    }

    private static let formatterLock = NSLock()
    private static let isoWithFractionFormatter: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    private static let isoPlainFormatter: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()
    private static let displayDateFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd HH:mm"
        return f
    }()

    static func formattedTimestamp(for item: MessageConversionItem, timeZone: TimeZone = .current) -> String? {
        guard let raw = rawTimestamp(for: item) else { return nil }
        let range = NSRange(raw.startIndex..., in: raw)
        if timezoneSuffixRegex.firstMatch(in: raw, range: range) != nil {
            formatterLock.lock()
            let parsed = isoWithFractionFormatter.date(from: raw) ?? isoPlainFormatter.date(from: raw)
            if let date = parsed {
                displayDateFormatter.timeZone = timeZone
                let formatted = displayDateFormatter.string(from: date)
                formatterLock.unlock()
                return formatted
            }
            formatterLock.unlock()
        }
        let normalized = raw.replacingOccurrences(of: "T", with: " ")
        if normalized.count >= 16 {
            return String(normalized.prefix(16))
        }
        return normalized
    }

    static func timestampTitle(for item: MessageConversionItem) -> String {
        item.status.trimmed == "done" ? "完成时间" : "更新时间"
    }

    /// Client defense-in-depth: summary is strictly owner-only and omitted when blank.
    static func visibleSummary(for item: MessageConversionItem) -> String? {
        guard item.kind == .orca, item.mine else { return nil }
        guard let text = item.meta?["summary"]?.trimmed, !text.isEmpty else { return nil }
        return text
    }

    static func canMarkDone(_ item: MessageConversionItem, roomId: String?) -> Bool {
        guard item.kind == .orca,
              item.mine,
              item.status.trimmed != "done",
              item.status.trimmed != "revoked",
              !item.id.trimmed.isEmpty,
              item.seq > 0,
              let room = roomId?.trimmed,
              !room.isEmpty else {
            return false
        }
        return true
    }

    static func targetLabel(for item: MessageConversionItem) -> String? {
        guard let label = item.meta?["label"]?.trimmed, !label.isEmpty else { return nil }
        return label
    }

    static func errorCode(for item: MessageConversionItem) -> String? {
        guard item.status.trimmed == "failed",
              let code = item.meta?["errorCode"]?.trimmed,
              !code.isEmpty else { return nil }
        return code
    }

    static func dispatchMatches(dispatch: OrcaDispatch, item: MessageConversionItem) -> Bool {
        guard item.kind == .orca, item.mine else { return false }
        if let dispatchId = item.meta?["dispatchId"]?.trimmed, !dispatchId.isEmpty {
            return dispatch.id == dispatchId
        }
        guard dispatch.seqs.contains(item.seq) else { return false }
        let status = item.status.trimmed
        let statusMatches: Bool
        switch status {
        case "queued":
            statusMatches = dispatch.status == "queued"
        case "failed":
            statusMatches = dispatch.status == "failed" || dispatch.status == "expired"
        case "delivered", "needs_you", "done", "succeeded":
            statusMatches = dispatch.status == status
                || dispatch.status == "succeeded"
                || dispatch.status == "delivered"
                || dispatch.status == "running"
        default:
            statusMatches = dispatch.status == status
        }
        guard statusMatches else { return false }
        let label = item.meta?["label"]?.trimmed ?? ""
        return label.isEmpty || dispatch.botName.contains(label) || label.contains(String(dispatch.botName.prefix(8)))
    }
}
