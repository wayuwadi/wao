import Foundation

// MARK: - Direct Call Protocol (direct-call-v1)

enum DirectCallMode: String, Codable, Equatable, CaseIterable, Sendable {
    case video
    case audio
    case screen

    init?(rawNormalized value: String?) {
        guard let normalized = value?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              let matched = Self(rawValue: normalized) else {
            return nil
        }
        self = matched
    }

    var symbolName: String {
        switch self {
        case .video: return "video"
        case .audio: return "phone"
        case .screen: return "display"
        }
    }

    var activeLabel: String {
        switch self {
        case .video: return "视频通话中"
        case .audio: return "语音通话中"
        case .screen: return "共享屏幕中"
        }
    }

    var endedPeerJoinedPrefix: String {
        switch self {
        case .video, .audio: return "通话时长"
        case .screen: return "共享屏幕"
        }
    }

    var endedSoloPrefix: String {
        switch self {
        case .video: return "伴随视频"
        case .audio: return "伴随语音"
        case .screen: return "共享屏幕"
        }
    }

    var previewActiveText: String {
        "[\(activeLabel)]"
    }

    var previewEndedPeerJoinedPrefix: String {
        switch self {
        case .video: return "视频通话"
        case .audio: return "语音通话"
        case .screen: return "共享屏幕"
        }
    }

    var previewEndedSoloPrefix: String {
        switch self {
        case .video: return "伴随视频"
        case .audio: return "伴随语音"
        case .screen: return "共享屏幕"
        }
    }

    var previewCanceledText: String {
        switch self {
        case .video, .audio: return "[通话已取消]"
        case .screen: return "[共享屏幕已取消]"
        }
    }
}

enum DirectCallStatus: String, Codable, Equatable, CaseIterable, Sendable {
    case active
    case ended
    case canceled

    init?(rawNormalized value: String?) {
        guard let normalized = value?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              let matched = Self(rawValue: normalized) else {
            return nil
        }
        self = matched
    }
}

// MARK: - Injectable Reference Clock (Unit Tests & Deterministic Snapshots)

enum DirectCallClock {
    private static let lock = NSLock()
    private static var fixedDate: Date? = {
        #if DEBUG
        let args = ProcessInfo.processInfo.arguments
        if let idx = args.firstIndex(of: "-directCallNowMs"), idx + 1 < args.count,
           let ms = Double(args[idx + 1]), ms.isFinite, ms > 0 {
            return Date(timeIntervalSince1970: ms / 1000.0)
        }
        #endif
        return nil
    }()

    static var isFrozen: Bool {
        lock.lock()
        defer { lock.unlock() }
        return fixedDate != nil
    }

    static func now() -> Date {
        lock.lock()
        let override = fixedDate
        lock.unlock()
        return override ?? Date()
    }

    static func setFixedDate(_ date: Date?) {
        lock.lock()
        fixedDate = date
        lock.unlock()
    }
}

// MARK: - DirectCallRecord

struct DirectCallRecord: Equatable, Sendable {
    static let kindValue = "direct_call"
    static let supportedVersion = 1

    let version: Int
    let callId: String?
    let mode: DirectCallMode
    let status: DirectCallStatus
    let startedAt: Int64?
    let endedAt: Int64?
    let durationSec: Int?
    let peerJoined: Bool
    let initiatorId: String?

    init(
        version: Int = DirectCallRecord.supportedVersion,
        callId: String? = nil,
        mode: DirectCallMode,
        status: DirectCallStatus,
        startedAt: Int64? = nil,
        endedAt: Int64? = nil,
        durationSec: Int? = nil,
        peerJoined: Bool = false,
        initiatorId: String? = nil
    ) {
        self.version = version
        let cleanCallId = callId?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.callId = (cleanCallId?.isEmpty == false) ? cleanCallId : nil
        self.mode = mode
        self.status = status
        self.startedAt = startedAt.flatMap { $0 > 0 ? $0 : nil }
        self.endedAt = endedAt.flatMap { $0 > 0 ? $0 : nil }
        self.durationSec = durationSec
        self.peerJoined = peerJoined
        let cleanInitiator = initiatorId?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.initiatorId = (cleanInitiator?.isEmpty == false) ? cleanInitiator : nil
    }

    init?(meta: MessageMeta) {
        guard let kind = meta.kind?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              kind == Self.kindValue,
              meta.version == Self.supportedVersion,
              let parsedMode = DirectCallMode(rawNormalized: meta.mode),
              let parsedStatus = DirectCallStatus(rawNormalized: meta.status) else {
            return nil
        }
        self.init(
            version: Self.supportedVersion,
            callId: meta.callId,
            mode: parsedMode,
            status: parsedStatus,
            startedAt: meta.startedAt,
            endedAt: meta.endedAt,
            durationSec: meta.durationSec,
            peerJoined: meta.peerJoined ?? false,
            initiatorId: meta.initiatorId
        )
    }

    static func decode(from data: Data) -> DirectCallRecord? {
        guard let meta = try? JSONDecoder().decode(MessageMeta.self, from: data) else {
            return nil
        }
        return DirectCallRecord(meta: meta)
    }

    static func decode(fromJSONString raw: String) -> DirectCallRecord? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("{"), trimmed.hasSuffix("}"),
              let data = trimmed.data(using: .utf8) else {
            return nil
        }
        return decode(from: data)
    }

    func resolvedDurationSeconds(now: Date = DirectCallClock.now()) -> Int {
        switch status {
        case .active:
            if let startedAt, startedAt > 0 {
                let elapsedMs = now.timeIntervalSince1970 * 1000.0 - Double(startedAt)
                guard elapsedMs.isFinite else { return 0 }
                return max(0, Int(floor(elapsedMs / 1000.0)))
            }
            return max(0, durationSec ?? 0)
        case .ended:
            if let durationSec {
                return max(0, durationSec)
            }
            if let startedAt, startedAt > 0, let endedAt, endedAt > 0 {
                return max(0, Int((endedAt - startedAt) / 1000))
            }
            return 0
        case .canceled:
            return 0
        }
    }

    func bubblePrimaryText(now: Date = DirectCallClock.now()) -> String {
        switch status {
        case .active:
            let formatted = DirectCallPresentation.formatDuration(resolvedDurationSeconds(now: now))
            return "\(mode.activeLabel) \(formatted)"
        case .ended:
            let formatted = DirectCallPresentation.formatDuration(resolvedDurationSeconds(now: now))
            let prefix = peerJoined ? mode.endedPeerJoinedPrefix : mode.endedSoloPrefix
            return "\(prefix) \(formatted)"
        case .canceled:
            return "已取消"
        }
    }

    var bubbleSubtitleText: String? {
        guard status == .active else { return nil }
        switch mode {
        case .screen:
            return "点击进入看屏与语音"
        case .video, .audio:
            return "点击一键加入通话"
        }
    }

    var previewText: String {
        switch status {
        case .active:
            return mode.previewActiveText
        case .ended:
            let formatted = DirectCallPresentation.formatDuration(resolvedDurationSeconds())
            let prefix = peerJoined ? mode.previewEndedPeerJoinedPrefix : mode.previewEndedSoloPrefix
            return "[\(prefix) \(formatted)]"
        case .canceled:
            return mode.previewCanceledText
        }
    }

    var copyText: String {
        previewText
    }

    func accessibilityLabel(now: Date = DirectCallClock.now()) -> String {
        let primary = bubblePrimaryText(now: now)
        if let subtitle = bubbleSubtitleText {
            return "\(primary)，\(subtitle)"
        }
        return primary
    }
}

// MARK: - Formatting, Preview Sanitization & Light-Mode Contrast Tokens

enum DirectCallPresentation {
    /// Formats call duration as MM:SS, or H:MM:SS when >= 1 hour. Negative/nil safely returns 00:00.
    static func formatDuration(_ seconds: Int?) -> String {
        let clamped = max(0, seconds ?? 0)
        let hours = clamped / 3600
        let minutes = (clamped % 3600) / 60
        let secs = clamped % 60
        if hours > 0 {
            return String(format: "%d:%02d:%02d", hours, minutes, secs)
        }
        return String(format: "%02d:%02d", minutes, secs)
    }

    static func isActivePreview(_ text: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed == DirectCallMode.video.previewActiveText
            || trimmed == DirectCallMode.audio.previewActiveText
            || trimmed == DirectCallMode.screen.previewActiveText
    }

    /// Prevents raw direct_call JSON strings from ever leaking into room previews or quoted previews.
    /// Returns nil for normal non-JSON text so callers continue their regular preview pipeline.
    static func sanitizePreviewText(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("{"), trimmed.hasSuffix("}") else { return nil }
        if let record = DirectCallRecord.decode(fromJSONString: trimmed) {
            return record.previewText
        }
        if trimmed.contains("\"direct_call\"") {
            return "[通话记录]"
        }
        return nil
    }
}

/// Verified WCAG AA (>= 4.5:1) light-mode sRGB tokens on both white incoming bubbles (#FFFFFF)
/// and light-brand outgoing bubbles (#DEE1F3 = Color.wao @ 13% over #F5F6F7).
enum DirectCallColorTokens {
    static let incomingBubbleBackground: (r: Int, g: Int, b: Int) = (255, 255, 255)
    static let outgoingBubbleBackground: (r: Int, g: Int, b: Int) = (222, 225, 243)
    static let pinnedRowBackground: (r: Int, g: Int, b: Int) = (246, 247, 253)

    /// Primary call text & wireframe SF Symbol (#1F2329: 15.67:1 on white, 12.15:1 on outgoing)
    static let primaryInk: (r: Int, g: Int, b: Int) = (31, 35, 41)
    /// Calm canceled text & wireframe SF Symbol (#525866: 7.13:1 on white, 5.53:1 on outgoing)
    static let canceledInk: (r: Int, g: Int, b: Int) = (82, 88, 102)
    /// Restrained active subtitle ("点击一键加入通话" / "点击进入看屏与语音", #4E5666: 7.49:1 on white, 5.81:1 on outgoing)
    static let captionInk: (r: Int, g: Int, b: Int) = (78, 86, 102)
    /// Conversation list active call preview "[视频通话中]" (#15803D: 5.01:1 on white, 4.70:1 on pinned row)
    static let activePreviewInk: (r: Int, g: Int, b: Int) = (21, 128, 61)
    /// Deep emerald live status dot (#15803D: 5.01:1 on white, 3.89:1 on outgoing #DEE1F3)
    static let liveDotGreen: (r: Int, g: Int, b: Int) = (21, 128, 61)
}
