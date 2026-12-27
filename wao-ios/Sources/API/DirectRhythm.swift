import Foundation

enum DirectRhythmConstants {
    static let checkInCooldownMs: Int64 = 5 * 60_000
    static let waterOverdueThresholdMs: Int64 = 60 * 60_000
    static let reminderCooldownSeconds: TimeInterval = 10

    static let readyCheckInBody = "[就位] 我就位了，进入 AI Building 状态！"
    static let offlineCheckInBody = "[下线] 我下线了，收工休息啦～"
    static let waterCheckInBody = "[喝水]我喝水了！"
    static let waterCheckInRichBody = #"<p><span data-chat-emoji="WAO_WATER" aria-label="喝水">[喝水]</span>我喝水了！</p>"#
    static let meditateCheckInBody = "[冥想]我完成了 5 分钟冥想，放空充电完毕～"
    static let meditateCheckInRichBody = #"<p><span data-chat-emoji="WAO_MEDITATE" aria-label="冥想">[冥想]</span>我完成了 5 分钟冥想，放空充电完毕～</p>"#

    static let waterEmojiToken = "[喝水]"
    static let waterEmojiHtml = #"<span data-chat-emoji="WAO_WATER" aria-label="喝水">[喝水]</span>"#
    static let waterReminderPrefix = "记得喝水呀～"

    static let meditateEmojiToken = "[冥想]"
    static let meditateEmojiHtml = #"<span data-chat-emoji="WAO_MEDITATE" aria-label="冥想">[冥想]</span>"#
    static let meditateReminderPrefix = "歇 5 分钟闭眼冥想一下呀～"

    static let offlineActionError = "当前离线，联网后可操作"
}

struct MeditateCheckInResult: Codable, Equatable, Sendable {
    let lastMeditateAt: Int64
    let todayCount: Int
}

enum DirectPresenceMutexState: Equatable, Sendable {
    case idle
    case ready
    case offline
}

struct DirectPresenceMutex: Equatable, Sendable {
    let state: DirectPresenceMutexState
    let activeReadyAt: Int64?
    let lastReadyAt: Int64?
    let lastOfflineAt: Int64?
    let canReady: Bool
    let canOffline: Bool
    let rolledOverFromPreviousDay: Bool
}

struct DirectReminderPayload: Equatable, Sendable {
    let body: String
    let richBody: String
}

enum DirectRhythmEngine {
    static let shanghaiTimeZone = TimeZone(identifier: "Asia/Shanghai") ?? .current
    private static let shanghaiOffsetMs: Int64 = 8 * 60 * 60_000
    private static let dayMs: Int64 = 24 * 60 * 60_000

    static func epochMillis(_ date: Date) -> Int64 {
        Int64((date.timeIntervalSince1970 * 1000).rounded(.down))
    }

    static func validTimestamp(_ value: Int64?) -> Int64? {
        guard let value, value > 0 else { return nil }
        return value
    }

    /// Asia/Shanghai (UTC+8) 当日 00:00:00 的毫秒时间戳，与 wao-web `shanghaiDayStartMs` 一致。
    static func shanghaiDayStartMs(now: Date = .now) -> Int64 {
        shanghaiDayStartMs(nowMs: epochMillis(now))
    }

    static func shanghaiDayStartMs(nowMs: Int64) -> Int64 {
        let shifted = nowMs + shanghaiOffsetMs
        let days = shifted >= 0 ? (shifted / dayMs) : ((shifted - dayMs + 1) / dayMs)
        return days * dayMs - shanghaiOffsetMs
    }

    /// 与 wao-web `resolveDirectPresenceMutex` 及服务端 `resolveDirectPresenceState` 100% 一致的跨日互斥状态机。
    static func resolvePresenceMutex(
        lastReadyAt: Int64?,
        lastOfflineAt: Int64?,
        now: Date = .now
    ) -> DirectPresenceMutex {
        let readyAt = validTimestamp(lastReadyAt)
        let offlineAt = validTimestamp(lastOfflineAt)
        if let offlineAt, readyAt == nil || offlineAt >= readyAt! {
            return DirectPresenceMutex(
                state: .offline,
                activeReadyAt: nil,
                lastReadyAt: readyAt,
                lastOfflineAt: offlineAt,
                canReady: true,
                canOffline: false,
                rolledOverFromPreviousDay: false
            )
        }
        let todayStart = shanghaiDayStartMs(now: now)
        if let readyAt, readyAt >= todayStart {
            return DirectPresenceMutex(
                state: .ready,
                activeReadyAt: readyAt,
                lastReadyAt: readyAt,
                lastOfflineAt: offlineAt,
                canReady: false,
                canOffline: true,
                rolledOverFromPreviousDay: false
            )
        }
        return DirectPresenceMutex(
            state: .idle,
            activeReadyAt: nil,
            lastReadyAt: readyAt,
            lastOfflineAt: offlineAt,
            canReady: true,
            canOffline: false,
            rolledOverFromPreviousDay: readyAt != nil
        )
    }

    /// 与 wao-web `resolveMeditateTodayCount` 一致：跨日零点自动归零。
    static func resolveMeditateTodayCount(
        lastMeditateAt: Int64?,
        reportedTodayCount: Int?,
        now: Date = .now
    ) -> Int {
        guard let at = validTimestamp(lastMeditateAt) else { return 0 }
        if at < shanghaiDayStartMs(now: now) { return 0 }
        if let count = reportedTodayCount, count > 0 { return count }
        return 1
    }

    /// 喝水/冥想 5 分钟冷却剩余秒数（0 表示已可打卡）。
    static func cooldownRemainingSeconds(
        lastAtMs: Int64?,
        cooldownMs: Int64 = DirectRhythmConstants.checkInCooldownMs,
        now: Date = .now
    ) -> Int {
        guard let lastAt = validTimestamp(lastAtMs) else { return 0 }
        let remainingMs = lastAt + cooldownMs - epochMillis(now)
        guard remainingMs > 0 else { return 0 }
        return Int(ceil(Double(remainingMs) / 1000.0))
    }

    /// 格式化冷却倒计时为 `冷却 m:ss`。
    static func formatCooldownLabel(remainingSeconds: Int) -> String? {
        guard remainingSeconds > 0 else { return nil }
        let minutes = remainingSeconds / 60
        let seconds = remainingSeconds % 60
        return String(format: "冷却 %d:%02d", minutes, seconds)
    }

    /// 已就位且距上次喝水（无记录则取就位时间）≥ 60 分钟返回 true。
    static func isWaterOverdue(
        lastReadyAt: Int64?,
        lastOfflineAt: Int64?,
        lastWaterAt: Int64?,
        now: Date = .now
    ) -> Bool {
        let mutex = resolvePresenceMutex(lastReadyAt: lastReadyAt, lastOfflineAt: lastOfflineAt, now: now)
        guard mutex.state == .ready, let activeReadyAt = mutex.activeReadyAt else { return false }
        let waterAt = validTimestamp(lastWaterAt) ?? 0
        let baseline = max(waterAt, activeReadyAt)
        return epochMillis(now) - baseline >= DirectRhythmConstants.waterOverdueThresholdMs
    }

    /// 提醒对方 10 秒防连点剩余秒数。
    static func reminderCooldownRemainingSeconds(until: Date?, now: Date = .now) -> Int {
        guard let until else { return 0 }
        let remaining = until.timeIntervalSince(now)
        guard remaining > 0 else { return 0 }
        return Int(ceil(remaining))
    }

    /// 格式化提醒防连点为 `已提醒 (Ns)`。
    static func formatRemindedLabel(remainingSeconds: Int) -> String? {
        guard remainingSeconds > 0 else { return nil }
        return "已提醒 (\(remainingSeconds)s)"
    }

    /// 严格仅非自我对话的私聊展示「我的今日节奏」。
    static func shouldShowRhythmSection(isDirect: Bool, isSelfChat: Bool) -> Bool {
        isDirect && !isSelfChat
    }

    private static func calendar(in timeZone: TimeZone) -> Calendar {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        return cal
    }

    static func formatClockHHMM(
        _ epochMs: Int64?,
        timeZone: TimeZone = shanghaiTimeZone
    ) -> String? {
        guard let ms = validTimestamp(epochMs) else { return nil }
        let date = Date(timeIntervalSince1970: Double(ms) / 1000.0)
        let comps = calendar(in: timeZone).dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", comps.hour ?? 0, comps.minute ?? 0)
    }

    static func formatPresenceLine(
        prefix: String,
        mutex: DirectPresenceMutex,
        timeZone: TimeZone = shanghaiTimeZone
    ) -> String {
        switch mutex.state {
        case .ready:
            if let hhmm = formatClockHHMM(mutex.activeReadyAt, timeZone: timeZone) {
                return "\(prefix)：今日已就位 \(hhmm)"
            }
            return "\(prefix)：今日已就位"
        case .offline:
            if let hhmm = formatClockHHMM(mutex.lastOfflineAt, timeZone: timeZone) {
                return "\(prefix)：已下线 \(hhmm)"
            }
            return "\(prefix)：已下线"
        case .idle:
            return "\(prefix)：今日未就位"
        }
    }

    static func formatWaterSummary(
        prefix: String,
        lastWaterAt: Int64?,
        timeZone: TimeZone = shanghaiTimeZone
    ) -> String {
        if let hhmm = formatClockHHMM(lastWaterAt, timeZone: timeZone) {
            return "\(prefix)：上次 \(hhmm)"
        }
        return "\(prefix)：未记录"
    }

    static func formatElapsedMinutes(_ totalMinutes: Int) -> String {
        if totalMinutes < 60 { return "\(totalMinutes) 分钟" }
        let hours = totalMinutes / 60
        let minutes = totalMinutes % 60
        if hours >= 24 || minutes == 0 { return "\(hours) 小时" }
        return "\(hours) 小时 \(minutes) 分钟"
    }

    private static func formatRelativeTimestamp(
        _ epochMs: Int64?,
        now: Date,
        timeZone: TimeZone
    ) -> (when: String, totalMinutes: Int)? {
        guard let ms = validTimestamp(epochMs) else { return nil }
        let last = Date(timeIntervalSince1970: Double(ms) / 1000.0)
        let cal = calendar(in: timeZone)
        let clock = formatClockHHMM(ms, timeZone: timeZone) ?? ""
        let diffMs = epochMillis(now) - ms
        let totalMinutes = Int(floor(Double(diffMs) / 60_000.0))
        let comps = cal.dateComponents([.year, .month, .day], from: last)
        let nowComps = cal.dateComponents([.year, .month, .day], from: now)
        let when: String
        if cal.isDate(last, inSameDayAs: now) {
            when = " \(clock)"
        } else if let yesterday = cal.date(byAdding: .day, value: -1, to: now),
                  cal.isDate(last, inSameDayAs: yesterday) {
            when = "昨天 \(clock)"
        } else if comps.year == nowComps.year {
            when = String(format: " %02d-%02d %@", comps.month ?? 1, comps.day ?? 1, clock)
        } else {
            when = String(format: " %04d-%02d-%02d %@", comps.year ?? 0, comps.month ?? 1, comps.day ?? 1, clock)
        }
        return (when, totalMinutes)
    }

    static func formatWaterReminderText(
        peerLastWaterAt: Int64?,
        now: Date = .now,
        timeZone: TimeZone = shanghaiTimeZone
    ) -> String {
        guard let rel = formatRelativeTimestamp(peerLastWaterAt, now: now, timeZone: timeZone) else {
            return "\(DirectRhythmConstants.waterReminderPrefix)还没记录过喝水呢"
        }
        if rel.totalMinutes < 1 {
            return "\(DirectRhythmConstants.waterReminderPrefix)上次喝水是\(rel.when)"
        }
        return "\(DirectRhythmConstants.waterReminderPrefix)上次喝水还是\(rel.when)（已经 \(formatElapsedMinutes(rel.totalMinutes))没喝啦）"
    }

    static func buildWaterReminderMessage(
        peerLastWaterAt: Int64?,
        now: Date = .now,
        timeZone: TimeZone = shanghaiTimeZone
    ) -> DirectReminderPayload {
        let text = formatWaterReminderText(peerLastWaterAt: peerLastWaterAt, now: now, timeZone: timeZone)
        return DirectReminderPayload(
            body: "\(DirectRhythmConstants.waterEmojiToken)\(text)",
            richBody: "<p>\(DirectRhythmConstants.waterEmojiHtml)\(text)</p>"
        )
    }

    static func formatMeditateReminderText(
        peerLastMeditateAt: Int64?,
        now: Date = .now,
        timeZone: TimeZone = shanghaiTimeZone
    ) -> String {
        guard let rel = formatRelativeTimestamp(peerLastMeditateAt, now: now, timeZone: timeZone) else {
            return "\(DirectRhythmConstants.meditateReminderPrefix)还没记录过冥想呢"
        }
        if rel.totalMinutes < 1 {
            return "\(DirectRhythmConstants.meditateReminderPrefix)上次冥想是\(rel.when)"
        }
        return "\(DirectRhythmConstants.meditateReminderPrefix)上次冥想还是\(rel.when)（已经 \(formatElapsedMinutes(rel.totalMinutes))没放松啦）"
    }

    static func buildMeditateReminderMessage(
        peerLastMeditateAt: Int64?,
        now: Date = .now,
        timeZone: TimeZone = shanghaiTimeZone
    ) -> DirectReminderPayload {
        let text = formatMeditateReminderText(peerLastMeditateAt: peerLastMeditateAt, now: now, timeZone: timeZone)
        return DirectReminderPayload(
            body: "\(DirectRhythmConstants.meditateEmojiToken)\(text)",
            richBody: "<p>\(DirectRhythmConstants.meditateEmojiHtml)\(text)</p>"
        )
    }
}
