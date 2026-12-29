import Foundation

enum OrcaReceiptVisualState: Equatable {
    case inProgress
    case needsYou
    case done
    case failed
}

enum OrcaReceiptPresentation {
    private static let timezoneSuffixRegex = try! NSRegularExpression(
        pattern: #"(?:Z|[+-]\d{2}:?\d{2})$"#,
        options: [.caseInsensitive]
    )

    static func visualState(for status: String) -> OrcaReceiptVisualState {
        switch status.trimmed {
        case "needs_you":
            return .needsYou
        case "done":
            return .done
        case "failed":
            return .failed
        case "queued", "running", "delivered", "succeeded":
            return .inProgress
        default:
            return .inProgress
        }
    }

    static func badgeSystemImage(for status: String) -> String {
        switch visualState(for: status) {
        case .inProgress: return "sparkles"
        case .needsYou: return "clock.badge.questionmark"
        case .done: return "checkmark.circle.fill"
        case .failed: return "exclamationmark.triangle.fill"
        }
    }

    static func badgeLabel(for status: String, count: Int = 1) -> String {
        let base: String
        switch visualState(for: status) {
        case .inProgress: base = "Orca"
        case .needsYou: base = "Orca 待确认"
        case .done: base = "Orca Done"
        case .failed: base = "Orca 失败"
        }
        return count > 1 ? "\(base) ×\(count)" : base
    }

    static func statusLabel(for status: String) -> String {
        switch status.trimmed {
        case "queued": return "已排队"
        case "running": return "执行中"
        case "delivered": return "已送达 · 执行中"
        case "succeeded": return "已送达"
        case "needs_you": return "待你拍板"
        case "done": return "已完成"
        case "failed": return "执行失败"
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

    static func formattedTimestamp(for item: MessageConversionItem, timeZone: TimeZone = .current) -> String? {
        guard let raw = rawTimestamp(for: item) else { return nil }
        let range = NSRange(raw.startIndex..., in: raw)
        if timezoneSuffixRegex.firstMatch(in: raw, range: range) != nil {
            let isoWithFraction = ISO8601DateFormatter()
            isoWithFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            let isoPlain = ISO8601DateFormatter()
            isoPlain.formatOptions = [.withInternetDateTime]
            if let date = isoWithFraction.date(from: raw) ?? isoPlain.date(from: raw) {
                let formatter = DateFormatter()
                formatter.locale = Locale(identifier: "en_US_POSIX")
                formatter.timeZone = timeZone
                formatter.dateFormat = "yyyy-MM-dd HH:mm"
                return formatter.string(from: date)
            }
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
