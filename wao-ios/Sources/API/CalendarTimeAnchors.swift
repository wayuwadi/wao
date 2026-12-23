import Combine
import Foundation

// MARK: - Clock Helper (Asia/Shanghai)

enum CalendarClock {
    private static let debugOverrideDate: Date? = {
        #if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
        let args = ProcessInfo.processInfo.arguments
        if let idx = args.firstIndex(of: "-anchorNow"), idx + 1 < args.count {
            return WorkDate.date(args[idx + 1])
        }
        #endif
        return nil
    }()

    static var hasDebugOverride: Bool { debugOverrideDate != nil }

    static var now: Date {
        debugOverrideDate ?? .now
    }

    static func effectiveNow(_ fallback: Date) -> Date {
        debugOverrideDate ?? fallback
    }
}

// MARK: - Data Contract (`calendar-time-anchors-v1`)

enum CalendarTimeAnchorKind: String, Codable, CaseIterable, Equatable, Sendable {
    case node
    case deadline

    var shortLabel: String {
        switch self {
        case .node: return "节点"
        case .deadline: return "底线"
        }
    }

    var description: String {
        switch self {
        case .node: return "节点（过了自动淡出）"
        case .deadline: return "底线（之后呈现轻暮色区）"
        }
    }

    var defaultTone: CalendarTimeAnchorTone {
        switch self {
        case .node: return .indigo
        case .deadline: return .amber
        }
    }
}

struct CalendarAnchorToneHexPalette: Equatable, Sendable {
    let line: String
    let lineOpacityBoost: Double
    let active: String
    let text: String
    let pillBg: String
    let pillBorder: String
    let twilight: String
    let twilightEdge: String
}

enum CalendarTimeAnchorTone: String, Codable, CaseIterable, Equatable, Sendable {
    case amber
    case indigo
    case mint
    case violet

    var label: String {
        switch self {
        case .amber: return "暖琥珀"
        case .indigo: return "静谧靛蓝"
        case .mint: return "柔青绿"
        case .violet: return "浅暮紫"
        }
    }

    /// Adaptive light/dark semantic hex palettes verified for WCAG AA contrast (>= 4.5:1)
    /// between `text` and both `pillBg` and the canvas background.
    func hexPalette(dark: Bool) -> CalendarAnchorToneHexPalette {
        switch (self, dark) {
        case (.amber, false):
            return CalendarAnchorToneHexPalette(
                line: "#B9821F", lineOpacityBoost: 1.0, active: "#B9821F",
                text: "#7D4E09", pillBg: "#FBF3E4", pillBorder: "#D9A13B",
                twilight: "#B9821F", twilightEdge: "#D9A13B"
            )
        case (.amber, true):
            return CalendarAnchorToneHexPalette(
                line: "#E0AC52", lineOpacityBoost: 1.0, active: "#ECC476",
                text: "#ECC476", pillBg: "#33270E", pillBorder: "#E0AC52",
                twilight: "#E0AC52", twilightEdge: "#E0AC52"
            )
        case (.indigo, false):
            return CalendarAnchorToneHexPalette(
                line: "#4358D6", lineOpacityBoost: 0.9, active: "#4358D6",
                text: "#3444B5", pillBg: "#E7EBFA", pillBorder: "#4358D6",
                twilight: "#4358D6", twilightEdge: "#4358D6"
            )
        case (.indigo, true):
            return CalendarAnchorToneHexPalette(
                line: "#8C9BFF", lineOpacityBoost: 0.9, active: "#A4B0FF",
                text: "#B3BEFF", pillBg: "#1E2442", pillBorder: "#8298FF",
                twilight: "#8C9BFF", twilightEdge: "#8C9BFF"
            )
        case (.mint, false):
            return CalendarAnchorToneHexPalette(
                line: "#2C8A5B", lineOpacityBoost: 0.95, active: "#2C8A5B",
                text: "#1C633F", pillBg: "#E8F5EE", pillBorder: "#2C8A5B",
                twilight: "#2C8A5B", twilightEdge: "#2C8A5B"
            )
        case (.mint, true):
            return CalendarAnchorToneHexPalette(
                line: "#4CAF7C", lineOpacityBoost: 0.95, active: "#6AC295",
                text: "#6AC295", pillBg: "#143425", pillBorder: "#4CAF7C",
                twilight: "#4CAF7C", twilightEdge: "#4CAF7C"
            )
        case (.violet, false):
            return CalendarAnchorToneHexPalette(
                line: "#7A5CC6", lineOpacityBoost: 0.95, active: "#7A5CC6",
                text: "#563A9E", pillBg: "#F3EFFC", pillBorder: "#7A5CC6",
                twilight: "#7A5CC6", twilightEdge: "#7A5CC6"
            )
        case (.violet, true):
            return CalendarAnchorToneHexPalette(
                line: "#9678E0", lineOpacityBoost: 0.95, active: "#C4B5FD",
                text: "#C4B5FD", pillBg: "#28213D", pillBorder: "#9678E0",
                twilight: "#9678E0", twilightEdge: "#9678E0"
            )
        }
    }

    static func relativeLuminance(hex: String) -> Double {
        let cleaned = hex.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
        guard cleaned.count == 6, let value = UInt64(cleaned, radix: 16) else { return 0 }
        func channel(_ shift: UInt64) -> Double {
            let srgb = Double((value >> shift) & 0xFF) / 255.0
            return srgb <= 0.03928 ? srgb / 12.92 : pow((srgb + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0)
    }

    static func wcagContrastRatio(foregroundHex: String, backgroundHex: String) -> Double {
        let l1 = relativeLuminance(hex: foregroundHex)
        let l2 = relativeLuminance(hex: backgroundHex)
        let lighter = max(l1, l2)
        let darker = min(l1, l2)
        return (lighter + 0.05) / (darker + 0.05)
    }
}

enum CalendarTimeAnchorSchedule: String, Codable, CaseIterable, Equatable, Sendable {
    case workday
    case daily
    case custom

    var label: String {
        switch self {
        case .workday: return "工作日"
        case .daily: return "每天"
        case .custom: return "自定义"
        }
    }
}

struct CalendarTimeAnchor: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var title: String
    var time: String
    var kind: CalendarTimeAnchorKind
    var tone: CalendarTimeAnchorTone
    var schedule: CalendarTimeAnchorSchedule
    /// ISO weekday integers: 1 = Monday ... 7 = Sunday.
    var customDays: [Int]
    var enabled: Bool

    static let defaultWorkdays = [1, 2, 3, 4, 5]
    static let allDays = [1, 2, 3, 4, 5, 6, 7]

    static let leaveHomeTemplate = CalendarTimeAnchor(
        id: "leave-home",
        title: "最晚出门",
        time: "09:30",
        kind: .node,
        tone: .indigo,
        schedule: .workday,
        customDays: defaultWorkdays,
        enabled: true
    )

    static let offWorkDDLTemplate = CalendarTimeAnchor(
        id: "off-work-ddl",
        title: "下班 DDL",
        time: "22:00",
        kind: .deadline,
        tone: .amber,
        schedule: .workday,
        customDays: defaultWorkdays,
        enabled: true
    )

    static let recommendedTemplates: [CalendarTimeAnchor] = [
        leaveHomeTemplate,
        offWorkDDLTemplate
    ]

    init(
        id: String = "anchor-" + String(String.requestID.prefix(12)),
        title: String,
        time: String,
        kind: CalendarTimeAnchorKind,
        tone: CalendarTimeAnchorTone? = nil,
        schedule: CalendarTimeAnchorSchedule = .workday,
        customDays: [Int] = defaultWorkdays,
        enabled: Bool = true
    ) {
        self.id = id
        self.title = title
        self.time = time
        self.kind = kind
        self.tone = tone ?? kind.defaultTone
        self.schedule = schedule
        self.customDays = Self.normalizeCustomDays(customDays)
        self.enabled = enabled
    }

    private enum CodingKeys: String, CodingKey {
        case id, title, time, kind, tone, schedule, customDays, enabled
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? ("anchor-" + String(String.requestID.prefix(12)))
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        time = try c.decodeIfPresent(String.self, forKey: .time) ?? "09:00"
        let rawKind = try c.decodeIfPresent(String.self, forKey: .kind) ?? "node"
        let decodedKind = CalendarTimeAnchorKind(rawValue: rawKind) ?? .node
        kind = decodedKind
        let rawTone = try c.decodeIfPresent(String.self, forKey: .tone)
        tone = rawTone.flatMap(CalendarTimeAnchorTone.init(rawValue:)) ?? decodedKind.defaultTone
        let rawSchedule = try c.decodeIfPresent(String.self, forKey: .schedule) ?? "workday"
        schedule = CalendarTimeAnchorSchedule(rawValue: rawSchedule) ?? .workday
        let decodedDays = try c.decodeIfPresent([Int].self, forKey: .customDays) ?? Self.defaultWorkdays
        customDays = Self.normalizeCustomDays(decodedDays)
        enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
    }

    static func normalizeCustomDays(_ days: [Int]) -> [Int] {
        Array(Set(days.filter { (1...7).contains($0) })).sorted()
    }

    var minuteOfDay: Int {
        CalendarTimeAnchorEngine.parseMinute(hhmm: time) ?? 0
    }

    var effectiveWeekdaySet: Set<Int> {
        switch schedule {
        case .workday: return Set(Self.defaultWorkdays)
        case .daily: return Set(Self.allDays)
        case .custom: return Set(Self.normalizeCustomDays(customDays))
        }
    }

    var scheduleSummary: String {
        switch schedule {
        case .workday:
            return "工作日"
        case .daily:
            return "每天"
        case .custom:
            let normalized = Self.normalizeCustomDays(customDays)
            if normalized == Self.allDays { return "每天" }
            if normalized == Self.defaultWorkdays { return "周一至周五" }
            if normalized == [6, 7] { return "周末" }
            let labels = ["一", "二", "三", "四", "五", "六", "日"]
            return "周" + normalized.map { labels[$0 - 1] }.joined(separator: "、")
        }
    }
}

struct CalendarTimeAnchorConfig: Codable, Equatable, Sendable {
    static let preferenceKey = "calendar-time-anchors-v1"
    static let currentVersion = 1
    static let maxAnchors = 5
    static let dismissedRetentionDays = 7
    static let maxEncodedLength = 60_000

    static let defaultDisabled = CalendarTimeAnchorConfig()

    var version: Int
    var enabled: Bool
    var respectHolidayAndWorkWeek: Bool
    var silenceOnLeave: Bool
    var anchors: [CalendarTimeAnchor]
    var dismissed: [String: String]

    init(
        version: Int = currentVersion,
        enabled: Bool = false,
        respectHolidayAndWorkWeek: Bool = true,
        silenceOnLeave: Bool = true,
        anchors: [CalendarTimeAnchor] = [],
        dismissed: [String: String] = [:]
    ) {
        self.version = version
        self.enabled = enabled
        self.respectHolidayAndWorkWeek = respectHolidayAndWorkWeek
        self.silenceOnLeave = silenceOnLeave
        self.anchors = anchors
        self.dismissed = dismissed
    }

    private enum CodingKeys: String, CodingKey {
        case version, enabled, respectHolidayAndWorkWeek, silenceOnLeave, anchors, dismissed
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        version = try c.decodeIfPresent(Int.self, forKey: .version) ?? Self.currentVersion
        enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? false
        respectHolidayAndWorkWeek = try c.decodeIfPresent(Bool.self, forKey: .respectHolidayAndWorkWeek) ?? true
        silenceOnLeave = try c.decodeIfPresent(Bool.self, forKey: .silenceOnLeave) ?? true
        anchors = try c.decodeIfPresent([CalendarTimeAnchor].self, forKey: .anchors) ?? []
        dismissed = try c.decodeIfPresent([String: String].self, forKey: .dismissed) ?? [:]
    }

    static func decode(from raw: String) -> CalendarTimeAnchorConfig {
        let trimmed = raw.trimmed
        guard !trimmed.isEmpty, let data = trimmed.data(using: .utf8),
              let decoded = try? JSONDecoder().decode(CalendarTimeAnchorConfig.self, from: data) else {
            return .defaultDisabled
        }
        return decoded
    }

    func encodedJSONString() throws -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let data = try encoder.encode(self)
        guard let string = String(data: data, encoding: .utf8) else {
            throw APIError.invalidResponse
        }
        return string
    }
}

// MARK: - Holiday / Alternate Work Week / Leave Exemption Context

enum CalendarHolidayDayType: String, Codable, Equatable, Sendable {
    case festival = "FESTIVAL"
    case dayOff = "DAY_OFF"
    case adjustedWorkday = "ADJUSTED_WORKDAY"
}

enum WorkWeekType: String, Codable, Equatable, Sendable {
    case big
    case small

    var label: String {
        switch self {
        case .big: return "大周"
        case .small: return "小周"
        }
    }

    var restLabel: String {
        switch self {
        case .big: return "周日上班"
        case .small: return "双休"
        }
    }
}

struct AlternateWorkWeekSchedule: Codable, Equatable, Sendable {
    var enabled: Bool
    var anchorWeek: String
    var anchorType: WorkWeekType

    init(enabled: Bool = false, anchorWeek: String, anchorType: WorkWeekType = .small) {
        self.enabled = enabled
        self.anchorWeek = anchorWeek
        self.anchorType = anchorType
    }

    static func parse(raw: String) -> AlternateWorkWeekSchedule? {
        let trimmed = raw.trimmed
        guard !trimmed.isEmpty, let data = trimmed.data(using: .utf8),
              let decoded = try? JSONDecoder().decode(AlternateWorkWeekSchedule.self, from: data),
              let normalizedAnchor = AlternateWorkWeekEngine.businessWeekStart(decoded.anchorWeek) else {
            return nil
        }
        return AlternateWorkWeekSchedule(
            enabled: decoded.enabled,
            anchorWeek: normalizedAnchor,
            anchorType: decoded.anchorType
        )
    }
}

enum AlternateWorkWeekEngine {
    static func epochDay(_ day: String) -> Int? {
        guard day.count == 10 else { return nil }
        let parts = day.split(separator: "-")
        guard parts.count == 3,
              let y = Int(parts[0]),
              let m = Int(parts[1]),
              let d = Int(parts[2]),
              (1...12).contains(m),
              (1...31).contains(d) else { return nil }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 0)!
        var comps = DateComponents()
        comps.year = y
        comps.month = m
        comps.day = d
        guard let date = cal.date(from: comps) else { return nil }
        let check = cal.dateComponents([.year, .month, .day], from: date)
        guard check.year == y, check.month == m, check.day == d else { return nil }
        return Int(floor(date.timeIntervalSince1970 / 86_400.0))
    }

    private static func dayString(fromEpochDay epochDay: Int) -> String {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 0)!
        let date = Date(timeIntervalSince1970: Double(epochDay) * 86_400.0)
        let comps = cal.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", comps.year ?? 0, comps.month ?? 0, comps.day ?? 0)
    }

    static func businessWeekStart(_ day: String) -> String? {
        guard let ed = epochDay(day), let iso = CalendarTimeAnchorEngine.isoWeekday(for: day) else { return nil }
        return dayString(fromEpochDay: ed - (iso - 1))
    }

    /// Mirrors `wao-web/src/utils/workSchedule.ts#workWeekForDate`.
    static func workWeek(for day: String, schedule: AlternateWorkWeekSchedule) -> WorkWeekType? {
        guard schedule.enabled,
              let targetStart = businessWeekStart(day),
              let anchorStart = businessWeekStart(schedule.anchorWeek),
              let targetEd = epochDay(targetStart),
              let anchorEd = epochDay(anchorStart) else { return nil }
        let distanceWeeks = (targetEd - anchorEd) / 7
        let alternates = ((distanceWeeks % 2) + 2) % 2 == 1
        if alternates {
            return schedule.anchorType == .big ? .small : .big
        }
        return schedule.anchorType
    }
}

struct CalendarExemptionContext: Codable, Equatable, Sendable {
    var holidayTypesByDay: [String: CalendarHolidayDayType]
    var alternateWorkWeek: AlternateWorkWeekSchedule?
    var leaveDays: Set<String>

    static let empty = CalendarExemptionContext()

    init(
        holidayTypesByDay: [String: CalendarHolidayDayType] = [:],
        alternateWorkWeek: AlternateWorkWeekSchedule? = nil,
        leaveDays: Set<String> = []
    ) {
        self.holidayTypesByDay = holidayTypesByDay
        self.alternateWorkWeek = alternateWorkWeek
        self.leaveDays = leaveDays
    }
}

// MARK: - Pure Engine (Validation, 7-Level Exemption, 4-Phase State Machine)

enum CalendarTimeAnchorValidationError: LocalizedError, Equatable, Sendable {
    case emptyTitle
    case titleTooLong
    case invalidTime
    case emptyCustomDays
    case maxAnchorsExceeded
    case timeOverlap(String)

    var errorDescription: String? {
        switch self {
        case .emptyTitle: return "请输入锚点名称"
        case .titleTooLong: return "名称请控制在 12 个字以内"
        case .invalidTime: return "请输入有效时刻（00:00–23:59）"
        case .emptyCustomDays: return "请至少选择一天"
        case .maxAnchorsExceeded: return "最多设置 5 个时间锚点，保持时间轴清爽"
        case .timeOverlap(let time): return "已有锚点设在 \(time)，请调整时间避免重叠"
        }
    }
}

enum CalendarTimeAnchorPhase: Equatable, Sendable {
    case staticReference
    case calm
    case approaching(minutesLeft: Int)
    case arrived
    case passedNode
    case overtime(minutesOver: Int)

    var lineOpacity: Double {
        switch self {
        case .staticReference: return 0.40
        case .calm: return 0.44
        case .approaching: return 0.82
        case .arrived: return 0.92
        case .passedNode: return 0.28
        case .overtime: return 0.68
        }
    }

    var pillOpacity: Double {
        switch self {
        case .staticReference: return 0.60
        case .calm: return 0.78
        case .approaching: return 1.0
        case .arrived: return 1.0
        case .passedNode: return 0.52
        case .overtime: return 0.94
        }
    }

    var lineWidth: Double {
        switch self {
        case .arrived: return 1.5
        default: return 1.0
        }
    }

    var isSolid: Bool {
        if case .arrived = self { return true }
        return false
    }

    var hasPillSurface: Bool {
        switch self {
        case .approaching, .arrived, .overtime: return true
        case .staticReference, .calm, .passedNode: return false
        }
    }

    var showsTwilightEdgeGlow: Bool {
        switch self {
        case .arrived, .overtime: return true
        default: return false
        }
    }

    func suffix(for anchor: CalendarTimeAnchor) -> String? {
        switch self {
        case .staticReference, .calm, .passedNode:
            return nil
        case .approaching(let minutesLeft):
            return "· \(minutesLeft)m"
        case .arrived:
            if anchor.kind == .deadline {
                return "· 已到达"
            }
            return anchor.title.contains("出门") ? "· 该出发了" : "· 已到点"
        case .overtime(let minutesOver):
            if minutesOver >= 120 {
                return "· +\(minutesOver / 60)h"
            }
            return "· +\(minutesOver)m"
        }
    }

    var compactLabel: String {
        switch self {
        case .staticReference: return "参考"
        case .calm: return "平时"
        case .approaching(let m): return "\(m)m 后"
        case .arrived: return "到达"
        case .passedNode: return "已过"
        case .overtime(let m): return m >= 120 ? "+\(m / 60)h" : "+\(m)m"
        }
    }
}

struct RenderedCalendarTimeAnchor: Equatable, Identifiable, Sendable {
    let anchor: CalendarTimeAnchor
    let minuteOfDay: Int
    let phase: CalendarTimeAnchorPhase
    let isEarliestDeadline: Bool

    var id: String { anchor.id }

    var suffix: String? { phase.suffix(for: anchor) }

    var pillAccessibilityText: String {
        if let suffix {
            return "\(anchor.time) \(anchor.title) \(suffix)"
        }
        return "\(anchor.time) \(anchor.title)"
    }
}

struct CalendarDayAnchorsEvaluation: Equatable, Sendable {
    let day: String
    let isToday: Bool
    let nowMinute: Int
    let activeItems: [RenderedCalendarTimeAnchor]
    let earliestDeadlineMinute: Int?
    let earliestDeadlinePhase: CalendarTimeAnchorPhase?
    let earliestDeadlineTone: CalendarTimeAnchorTone?
    let dismissedTodayIDs: Set<String>

    static func empty(day: String, isToday: Bool = false, nowMinute: Int = 0) -> CalendarDayAnchorsEvaluation {
        CalendarDayAnchorsEvaluation(
            day: day,
            isToday: isToday,
            nowMinute: nowMinute,
            activeItems: [],
            earliestDeadlineMinute: nil,
            earliestDeadlinePhase: nil,
            earliestDeadlineTone: nil,
            dismissedTodayIDs: []
        )
    }
}

enum CalendarTimeAnchorEngine {
    /// Returns ISO weekday (1 = Monday ... 7 = Sunday) in `Asia/Shanghai`.
    static func isoWeekday(for day: String) -> Int? {
        guard day.count == 10, let date = WorkDate.date(day) else { return nil }
        let gregorianWeekday = WorkDate.calendar.component(.weekday, from: date) // 1=Sun, 2=Mon, ..., 7=Sat
        return gregorianWeekday == 1 ? 7 : gregorianWeekday - 1
    }

    /// Strict `HH:mm` (`00:00`–`23:59`) parser.
    static func parseMinute(hhmm: String) -> Int? {
        guard hhmm.count == 5 else { return nil }
        let bytes = Array(hhmm.utf8)
        guard bytes[2] == 58,
              (48...57).contains(bytes[0]),
              (48...57).contains(bytes[1]),
              (48...57).contains(bytes[3]),
              (48...57).contains(bytes[4]) else { return nil }
        let hour = Int(bytes[0] - 48) * 10 + Int(bytes[1] - 48)
        let minute = Int(bytes[3] - 48) * 10 + Int(bytes[4] - 48)
        guard (0...23).contains(hour), (0...59).contains(minute) else { return nil }
        return hour * 60 + minute
    }

    static func formatMinute(_ minute: Int) -> String {
        let clamped = max(0, min(1439, minute))
        return String(format: "%02d:%02d", clamped / 60, clamped % 60)
    }

    static func isValidISODay(_ day: String) -> Bool {
        AlternateWorkWeekEngine.epochDay(day) != nil
    }

    /// Cleans expired dismissed entries older than `retentionDays` (default 7 days) relative to `today` (Asia/Shanghai).
    static func pruneDismissed(
        _ dismissed: [String: String],
        today: String,
        validAnchorIDs: Set<String>? = nil,
        retentionDays: Int = CalendarTimeAnchorConfig.dismissedRetentionDays
    ) -> [String: String] {
        guard let todayEpoch = AlternateWorkWeekEngine.epochDay(today) else {
            return dismissed.filter { key, value in
                isValidISODay(value) && (validAnchorIDs?.contains(key) ?? true)
            }
        }
        let minAllowedEpoch = todayEpoch - max(0, retentionDays)
        var cleaned: [String: String] = [:]
        for (anchorID, day) in dismissed {
            if let validAnchorIDs, !validAnchorIDs.contains(anchorID) { continue }
            guard let dayEpoch = AlternateWorkWeekEngine.epochDay(day), dayEpoch >= minAllowedEpoch else { continue }
            cleaned[anchorID] = day
        }
        return cleaned
    }

    static func normalized(_ config: CalendarTimeAnchorConfig, today: String) -> CalendarTimeAnchorConfig {
        let normalizedAnchors = config.anchors.map { item -> CalendarTimeAnchor in
            var copy = item
            copy.title = item.title.trimmed
            copy.time = item.time.trimmed
            copy.customDays = CalendarTimeAnchor.normalizeCustomDays(item.customDays)
            return copy
        }.sorted { lhs, rhs in
            if lhs.minuteOfDay != rhs.minuteOfDay { return lhs.minuteOfDay < rhs.minuteOfDay }
            return lhs.id < rhs.id
        }
        let validIDs = Set(normalizedAnchors.map(\.id))
        let prunedDismissed = pruneDismissed(config.dismissed, today: today, validAnchorIDs: validIDs)
        return CalendarTimeAnchorConfig(
            version: CalendarTimeAnchorConfig.currentVersion,
            enabled: config.enabled,
            respectHolidayAndWorkWeek: config.respectHolidayAndWorkWeek,
            silenceOnLeave: config.silenceOnLeave,
            anchors: normalizedAnchors,
            dismissed: prunedDismissed
        )
    }

    static func validateAnchor(
        _ anchor: CalendarTimeAnchor,
        against others: [CalendarTimeAnchor],
        maxCount: Int = CalendarTimeAnchorConfig.maxAnchors
    ) -> CalendarTimeAnchorValidationError? {
        let trimmedTitle = anchor.title.trimmed
        if trimmedTitle.isEmpty { return .emptyTitle }
        if trimmedTitle.count > 12 { return .titleTooLong }
        guard let minute = parseMinute(hhmm: anchor.time.trimmed) else { return .invalidTime }
        if anchor.schedule == .custom && CalendarTimeAnchor.normalizeCustomDays(anchor.customDays).isEmpty {
            return .emptyCustomDays
        }
        let otherList = others.filter { $0.id != anchor.id }
        if otherList.count >= maxCount {
            return .maxAnchorsExceeded
        }
        let candidateDays = anchor.effectiveWeekdaySet
        for other in otherList {
            guard let otherMinute = parseMinute(hhmm: other.time.trimmed), otherMinute == minute else { continue }
            if !candidateDays.isDisjoint(with: other.effectiveWeekdaySet) {
                return .timeOverlap(formatMinute(minute))
            }
        }
        return nil
    }

    static func validateConfig(_ config: CalendarTimeAnchorConfig) -> CalendarTimeAnchorValidationError? {
        if config.anchors.count > CalendarTimeAnchorConfig.maxAnchors {
            return .maxAnchorsExceeded
        }
        for (idx, anchor) in config.anchors.enumerated() {
            let trimmedTitle = anchor.title.trimmed
            if trimmedTitle.isEmpty { return .emptyTitle }
            if trimmedTitle.count > 12 { return .titleTooLong }
            guard let minute = parseMinute(hhmm: anchor.time.trimmed) else { return .invalidTime }
            if anchor.schedule == .custom && CalendarTimeAnchor.normalizeCustomDays(anchor.customDays).isEmpty {
                return .emptyCustomDays
            }
            let days = anchor.effectiveWeekdaySet
            for nextIdx in (idx + 1)..<config.anchors.count {
                let other = config.anchors[nextIdx]
                guard let otherMinute = parseMinute(hhmm: other.time.trimmed), otherMinute == minute else { continue }
                if !days.isDisjoint(with: other.effectiveWeekdaySet) {
                    return .timeOverlap(formatMinute(minute))
                }
            }
        }
        return nil
    }

    /// 4-phase state machine (only dynamic on today in Asia/Shanghai; historical/future days stay static).
    static func evaluatePhase(
        anchor: CalendarTimeAnchor,
        nowMinute: Int,
        isToday: Bool
    ) -> CalendarTimeAnchorPhase {
        guard isToday else { return .staticReference }
        let diff = nowMinute - anchor.minuteOfDay
        if diff < -30 {
            return .calm
        }
        if diff < 0 {
            return .approaching(minutesLeft: -diff)
        }
        if diff <= 15 {
            return .arrived
        }
        if anchor.kind == .node {
            return .passedNode
        }
        return .overtime(minutesOver: diff)
    }

    /// Evaluates active anchors for a single calendar day under the 7-level exemption priority:
    /// 1) dismissed (highest) -> 2) Moka leave silence (workday only) -> 3) legal holiday / adjusted workday ->
    /// 4) alternate work week (big/small week) -> 5) ordinary weekend -> 6) per-day independent -> 7) Asia/Shanghai 00:00 rollover.
    static func evaluateDay(
        config: CalendarTimeAnchorConfig,
        localVisible: Bool,
        day: String,
        now: Date = CalendarClock.now,
        context: CalendarExemptionContext = .empty,
        isViewingOtherMember: Bool = false
    ) -> CalendarDayAnchorsEvaluation {
        let today = WorkDate.day(now)
        let isToday = (day == today)
        let nowMinute = ChineseLunar.minuteOfDay(for: now)

        if isViewingOtherMember {
            return .empty(day: day, isToday: isToday, nowMinute: nowMinute)
        }

        let dismissedForDay = Set(
            config.anchors
                .filter { $0.enabled && config.dismissed[$0.id] == day }
                .map(\.id)
        )

        guard config.enabled, localVisible else {
            return CalendarDayAnchorsEvaluation(
                day: day,
                isToday: isToday,
                nowMinute: nowMinute,
                activeItems: [],
                earliestDeadlineMinute: nil,
                earliestDeadlinePhase: nil,
                earliestDeadlineTone: nil,
                dismissedTodayIDs: dismissedForDay
            )
        }

        guard let weekday = isoWeekday(for: day) else {
            return .empty(day: day, isToday: isToday, nowMinute: nowMinute)
        }

        let sortedAnchors = config.anchors
            .filter { $0.enabled && parseMinute(hhmm: $0.time) != nil }
            .sorted { lhs, rhs in
                if lhs.minuteOfDay != rhs.minuteOfDay { return lhs.minuteOfDay < rhs.minuteOfDay }
                return lhs.id < rhs.id
            }

        var visibleAnchors: [CalendarTimeAnchor] = []
        for anchor in sortedAnchors {
            // Priority 1: Manual dismissal for this day overrides everything.
            if config.dismissed[anchor.id] == day { continue }

            let activeOnDay: Bool
            switch anchor.schedule {
            case .daily:
                activeOnDay = true
            case .custom:
                activeOnDay = anchor.effectiveWeekdaySet.contains(weekday)
            case .workday:
                activeOnDay = isWorkday(
                    day: day,
                    isoWeekday: weekday,
                    config: config,
                    context: context
                )
            }
            if activeOnDay {
                visibleAnchors.append(anchor)
            }
        }

        var seenEarliestDeadline = false
        var earliestDeadlineMinute: Int?
        var earliestDeadlinePhase: CalendarTimeAnchorPhase?
        var earliestDeadlineTone: CalendarTimeAnchorTone?

        let rendered: [RenderedCalendarTimeAnchor] = visibleAnchors.map { anchor in
            let phase = evaluatePhase(anchor: anchor, nowMinute: nowMinute, isToday: isToday)
            let isFirstDeadline = (anchor.kind == .deadline && !seenEarliestDeadline)
            if isFirstDeadline {
                seenEarliestDeadline = true
                earliestDeadlineMinute = anchor.minuteOfDay
                earliestDeadlinePhase = phase
                earliestDeadlineTone = anchor.tone
            }
            return RenderedCalendarTimeAnchor(
                anchor: anchor,
                minuteOfDay: anchor.minuteOfDay,
                phase: phase,
                isEarliestDeadline: isFirstDeadline
            )
        }

        return CalendarDayAnchorsEvaluation(
            day: day,
            isToday: isToday,
            nowMinute: nowMinute,
            activeItems: rendered,
            earliestDeadlineMinute: earliestDeadlineMinute,
            earliestDeadlinePhase: earliestDeadlinePhase,
            earliestDeadlineTone: earliestDeadlineTone,
            dismissedTodayIDs: dismissedForDay
        )
    }

    private static func isWorkday(
        day: String,
        isoWeekday: Int,
        config: CalendarTimeAnchorConfig,
        context: CalendarExemptionContext
    ) -> Bool {
        // Priority 2: Moka attendance leave silences workday anchors when enabled.
        if config.silenceOnLeave && context.leaveDays.contains(day) {
            return false
        }

        // Priority 3: Statutory holidays & adjusted workdays.
        if config.respectHolidayAndWorkWeek {
            if let holidayType = context.holidayTypesByDay[day] {
                switch holidayType {
                case .dayOff: return false
                case .adjustedWorkday: return true
                case .festival: break
                }
            }

            // Priority 4: Alternate work week (big week = Sunday works; small week = Sat/Sun rest).
            if let schedule = context.alternateWorkWeek, schedule.enabled,
               let weekType = AlternateWorkWeekEngine.workWeek(for: day, schedule: schedule) {
                if isoWeekday == 6 { return false }
                if isoWeekday == 7 { return weekType == .big }
                return true
            }
        }

        // Priority 5: Ordinary weekend fallback (Mon–Fri work, Sat–Sun rest).
        return (1...5).contains(isoWeekday)
    }
}

// MARK: - Anti-Overlap Pill Layout Engine (±12m now-line avoidance & <25m stagger)

enum CalendarTimeAnchorLayout {
    struct Placement: Equatable, Sendable {
        let id: String
        let lineY: Double
        let pillCenterY: Double
        let trailingOffset: Double
        let avoidedNowLine: Bool
        let staggeredFromNeighbor: Bool
    }

    static func compute(
        items: [RenderedCalendarTimeAnchor],
        hourHeight: Double = 64,
        isToday: Bool,
        nowMinute: Int,
        minPillSpacing: Double = 26,
        nowLineClearance: Double = 16,
        edgeInset: Double = 12
    ) -> [String: Placement] {
        guard !items.isEmpty else { return [:] }
        let sorted = items.sorted { lhs, rhs in
            if lhs.minuteOfDay != rhs.minuteOfDay { return lhs.minuteOfDay < rhs.minuteOfDay }
            return lhs.id < rhs.id
        }
        let totalHeight = 24.0 * hourHeight
        let minCenter = edgeInset
        let maxCenter = max(edgeInset, totalHeight - edgeInset)
        let nowY = (Double(max(0, min(1440, nowMinute))) / 60.0) * hourHeight

        struct Working {
            let item: RenderedCalendarTimeAnchor
            let lineY: Double
            var pillY: Double
            var trailingOffset: Double
            var avoidedNowLine: Bool
            var staggered: Bool
        }

        // Step A: ±12m now-line avoidance
        var working: [Working] = sorted.map { item in
            let lineY = (Double(item.minuteOfDay) / 60.0) * hourHeight
            var pillY = lineY
            var trailingOffset = 0.0
            var avoided = false
            if isToday && abs(nowMinute - item.minuteOfDay) <= 12 {
                avoided = true
                trailingOffset = 10.0
                if item.minuteOfDay < nowMinute {
                    pillY = nowY - nowLineClearance
                    if pillY < minCenter { pillY = nowY + nowLineClearance }
                } else {
                    pillY = nowY + nowLineClearance
                    if pillY > maxCenter { pillY = nowY - nowLineClearance }
                }
            }
            pillY = max(minCenter, min(maxCenter, pillY))
            return Working(item: item, lineY: lineY, pillY: pillY, trailingOffset: trailingOffset, avoidedNowLine: avoided, staggered: false)
        }

        // Step B: Adjacent <25m stagger & minimum vertical spacing
        if working.count > 1 {
            for i in 1..<working.count {
                let prev = working[i - 1]
                let minuteGap = working[i].item.minuteOfDay - prev.item.minuteOfDay
                let requiredY = prev.pillY + minPillSpacing
                if minuteGap < 25 || working[i].pillY < requiredY {
                    working[i].staggered = true
                    working[i].pillY = max(working[i].pillY, requiredY)
                    // Avoid pushing a pill right on top of the active now-line.
                    if isToday && abs(working[i].pillY - nowY) < nowLineClearance {
                        working[i].pillY = nowY + nowLineClearance
                        working[i].avoidedNowLine = true
                        working[i].trailingOffset = max(working[i].trailingOffset, 10.0)
                    }
                    working[i].pillY = min(maxCenter, working[i].pillY)
                }
            }
        }

        // Step C: Bottom push-back pass to guarantee separation even near 23:45–23:59
        if working.count > 1 {
            for i in stride(from: working.count - 2, through: 0, by: -1) {
                let maxAllowed = working[i + 1].pillY - minPillSpacing
                if working[i].pillY > maxAllowed {
                    working[i].staggered = true
                    working[i].pillY = max(minCenter, maxAllowed)
                }
            }
        }

        var result: [String: Placement] = [:]
        for w in working {
            result[w.item.id] = Placement(
                id: w.item.id,
                lineY: w.lineY,
                pillCenterY: w.pillY,
                trailingOffset: w.trailingOffset,
                avoidedNowLine: w.avoidedNowLine,
                staggeredFromNeighbor: w.staggered
            )
        }
        return result
    }
}

// MARK: - Day List Row Merge Engine

enum CalendarDayListRow: Identifiable, Equatable {
    case anchor(RenderedCalendarTimeAnchor)
    case timed(AgendaTimedEntry)

    var id: String {
        switch self {
        case .anchor(let rendered): return "anchor-row:\(rendered.id)"
        case .timed(let entry): return "timed-row:\(entry.id)"
        }
    }

    var sortMinute: Int {
        switch self {
        case .anchor(let rendered): return rendered.minuteOfDay
        case .timed(let entry): return entry.startMinute
        }
    }
}

enum CalendarDayListSegment: Identifiable, Equatable {
    case anchor(RenderedCalendarTimeAnchor)
    case events(id: String, items: [AgendaTimedEntry])

    var id: String {
        switch self {
        case .anchor(let rendered): return "anchor-seg:\(rendered.id)"
        case .events(let id, _): return "events-seg:\(id)"
        }
    }
}

enum CalendarDayListEngine {
    static func merge(
        timedItems: [AgendaTimedEntry],
        anchors: [RenderedCalendarTimeAnchor]
    ) -> [CalendarDayListRow] {
        var rows: [CalendarDayListRow] = []
        rows.reserveCapacity(timedItems.count + anchors.count)
        for anchor in anchors {
            rows.append(.anchor(anchor))
        }
        for item in timedItems {
            rows.append(.timed(item))
        }
        return rows.sorted { lhs, rhs in
            if lhs.sortMinute != rhs.sortMinute { return lhs.sortMinute < rhs.sortMinute }
            // At identical minute, anchor divider sits above the event card to mark the boundary.
            switch (lhs, rhs) {
            case (.anchor, .timed): return true
            case (.timed, .anchor): return false
            default: return lhs.id < rhs.id
            }
        }
    }

    static func segments(
        timedItems: [AgendaTimedEntry],
        anchors: [RenderedCalendarTimeAnchor]
    ) -> [CalendarDayListSegment] {
        let merged = merge(timedItems: timedItems, anchors: anchors)
        var result: [CalendarDayListSegment] = []
        var buffer: [AgendaTimedEntry] = []

        func flushBuffer() {
            guard let first = buffer.first else { return }
            result.append(.events(id: first.id, items: buffer))
            buffer.removeAll(keepingCapacity: true)
        }

        for row in merged {
            switch row {
            case .anchor(let rendered):
                flushBuffer()
                result.append(.anchor(rendered))
            case .timed(let entry):
                buffer.append(entry)
            }
        }
        flushBuffer()
        return result
    }
}

// MARK: - APIClient Preference / Holiday / WorkWeek / Attendance Extensions

extension APIClient {
    func fetchPreferenceRaw(_ key: String) async throws -> String {
        struct PreferenceValueResponse: Decodable {
            let value: String?
        }
        let response: PreferenceValueResponse = try await get("/api/preferences/\(key)")
        return response.value ?? ""
    }

    func saveVersionedPreference(_ key: String, value: String, expected: String) async throws {
        struct VersionedPreferenceBody: Encodable {
            let value: String
            let expected: String
        }
        _ = try await send(
            "/api/preferences/\(key)",
            method: .put,
            body: VersionedPreferenceBody(value: value, expected: expected),
            as: EmptyResponse.self
        )
    }

    func fetchCalendarHolidays(from: String, to: String) async throws -> [String: CalendarHolidayDayType] {
        struct HolidayEventDTO: Decodable {
            let date: String
            let dayType: String?
        }
        struct HolidayCalendarDTO: Decodable {
            let events: [HolidayEventDTO]?
        }
        let response: HolidayCalendarDTO = try await get("/api/calendar/holidays?from=\(from)&to=\(to)")
        var map: [String: CalendarHolidayDayType] = [:]
        for event in response.events ?? [] {
            guard event.date.count == 10,
                  let rawType = event.dayType,
                  let dayType = CalendarHolidayDayType(rawValue: rawType) else { continue }
            if let existing = map[event.date] {
                if existing == .dayOff { continue }
                if dayType == .dayOff || (existing == .festival && dayType == .adjustedWorkday) {
                    map[event.date] = dayType
                }
            } else {
                map[event.date] = dayType
            }
        }
        return map
    }

    func fetchAlternateWorkWeek() async throws -> AlternateWorkWeekSchedule? {
        let raw = try await fetchPreferenceRaw("alternate-work-week")
        return AlternateWorkWeekSchedule.parse(raw: raw)
    }

    func fetchAttendanceLeaveDays(from: String, to: String) async throws -> Set<String> {
        struct AttendanceDayDTO: Decodable {
            let date: String
            let dayType: String?
        }
        struct AttendanceViewDTO: Decodable {
            let days: [AttendanceDayDTO]?
        }
        let response: AttendanceViewDTO = try await get("/api/attendance?from=\(from)&to=\(to)")
        var leaveDays = Set<String>()
        for day in response.days ?? [] where day.dayType == "LEAVE" && day.date.count == 10 {
            leaveDays.insert(day.date)
        }
        return leaveDays
    }
}

// MARK: - Persistence Snapshot & CAS Store

struct CalendarTimeAnchorCacheSnapshot: Codable, Equatable, Sendable {
    var config: CalendarTimeAnchorConfig
    var expectedRaw: String
    var localVisible: Bool
    var hasUnsyncedDraft: Bool

    init(
        config: CalendarTimeAnchorConfig = .defaultDisabled,
        expectedRaw: String = "",
        localVisible: Bool = true,
        hasUnsyncedDraft: Bool = false
    ) {
        self.config = config
        self.expectedRaw = expectedRaw
        self.localVisible = localVisible
        self.hasUnsyncedDraft = hasUnsyncedDraft
    }
}

struct CalendarTimeAnchorConflict: Equatable, Sendable {
    let localDraft: CalendarTimeAnchorConfig
    let remoteConfig: CalendarTimeAnchorConfig
    let remoteRaw: String
    let message: String
}

@MainActor
final class CalendarTimeAnchorStore: ObservableObject {
    @Published private(set) var config: CalendarTimeAnchorConfig
    @Published private(set) var localVisible: Bool
    @Published private(set) var context: CalendarExemptionContext
    @Published private(set) var conflict: CalendarTimeAnchorConflict?
    @Published private(set) var loadError: String?
    @Published private(set) var saveError: String?
    @Published private(set) var isReadOnlyDegraded = false
    @Published private(set) var serverUnsupported = false
    @Published private(set) var isLoading = false
    @Published private(set) var isSaving = false
    @Published private(set) var hasUnsyncedDraft = false

    private var api: APIClient
    private var drafts: DraftStore
    private var network: NetworkMonitor
    private var expectedRaw: String
    private var hasLoadedOnce = false
    private var epoch = 0

    init(api: APIClient, drafts: DraftStore, network: NetworkMonitor) {
        self.api = api
        self.drafts = drafts
        self.network = network

        let cached = drafts.cachedTimeAnchorsState() ?? CalendarTimeAnchorCacheSnapshot()
        self.config = cached.config
        self.expectedRaw = cached.expectedRaw
        self.localVisible = cached.localVisible
        self.hasUnsyncedDraft = cached.hasUnsyncedDraft
        self.context = drafts.cachedCalendarContext() ?? .empty
    }

    func resetForAccountSwitch(api: APIClient, drafts: DraftStore, network: NetworkMonitor) {
        epoch += 1
        self.api = api
        self.drafts = drafts
        self.network = network

        let cached = drafts.cachedTimeAnchorsState() ?? CalendarTimeAnchorCacheSnapshot()
        config = cached.config
        expectedRaw = cached.expectedRaw
        localVisible = cached.localVisible
        hasUnsyncedDraft = cached.hasUnsyncedDraft
        context = drafts.cachedCalendarContext() ?? .empty
        conflict = nil
        loadError = nil
        saveError = nil
        isReadOnlyDegraded = false
        serverUnsupported = false
        isLoading = false
        isSaving = false
        hasLoadedOnce = false
    }

    private func persistSnapshot() {
        let snap = CalendarTimeAnchorCacheSnapshot(
            config: config,
            expectedRaw: expectedRaw,
            localVisible: localVisible,
            hasUnsyncedDraft: hasUnsyncedDraft
        )
        try? drafts.storeCachedTimeAnchorsState(snap)
    }

    func setLocalVisible(_ visible: Bool) {
        guard localVisible != visible else { return }
        localVisible = visible
        persistSnapshot()
    }

    func load(force: Bool = false) async {
        if isSaving { return }
        if !force && hasLoadedOnce && !network.isOnline { return }
        guard network.isOnline else {
            isReadOnlyDegraded = true
            if !hasLoadedOnce {
                loadError = nil
            }
            return
        }

        let currentEpoch = epoch
        isLoading = true
        defer { if epoch == currentEpoch { isLoading = false } }

        do {
            let raw = try await api.fetchPreferenceRaw(CalendarTimeAnchorConfig.preferenceKey)
            guard epoch == currentEpoch else { return }
            hasLoadedOnce = true
            serverUnsupported = false
            isReadOnlyDegraded = false
            loadError = nil
            let decoded = CalendarTimeAnchorEngine.normalized(
                CalendarTimeAnchorConfig.decode(from: raw),
                today: WorkDate.day(CalendarClock.now)
            )
            if hasUnsyncedDraft {
                if raw != expectedRaw && decoded != config {
                    conflict = CalendarTimeAnchorConflict(
                        localDraft: config,
                        remoteConfig: decoded,
                        remoteRaw: raw,
                        message: "其他设备已修改时间锚点配置，本机草稿已保留。"
                    )
                } else if decoded == config {
                    expectedRaw = raw
                    hasUnsyncedDraft = false
                    conflict = nil
                    saveError = nil
                    persistSnapshot()
                }
            } else {
                config = decoded
                expectedRaw = raw
                conflict = nil
                saveError = nil
                persistSnapshot()
            }
        } catch {
            guard epoch == currentEpoch else { return }
            hasLoadedOnce = true
            if error.isNotFoundError {
                serverUnsupported = true
                isReadOnlyDegraded = false
                loadError = nil
                saveError = nil
            } else {
                isReadOnlyDegraded = true
                loadError = "读取时间锚点失败，已保留本机快照。"
            }
        }
    }

    func refreshCalendarContext(from: String, to: String) async {
        guard network.isOnline else { return }
        let currentEpoch = epoch

        async let holidaysResult: [String: CalendarHolidayDayType]? = try? api.fetchCalendarHolidays(from: from, to: to)
        async let workWeekResult: AlternateWorkWeekSchedule?? = try? api.fetchAlternateWorkWeek()
        async let leaveResult: Set<String>? = try? api.fetchAttendanceLeaveDays(from: from, to: to)

        let (holidays, workWeek, leaveDays) = await (holidaysResult, workWeekResult, leaveResult)
        guard epoch == currentEpoch else { return }

        var next = context
        var changed = false
        if let holidays {
            // Merge new date range into cached holiday map while keeping prior ranges intact.
            for (day, type) in holidays {
                if next.holidayTypesByDay[day] != type {
                    next.holidayTypesByDay[day] = type
                    changed = true
                }
            }
            if next.holidayTypesByDay.count > 180 {
                let keep = Set(next.holidayTypesByDay.keys.sorted().suffix(180))
                next.holidayTypesByDay = next.holidayTypesByDay.filter { keep.contains($0.key) }
            }
        }
        if let workWeek, next.alternateWorkWeek != workWeek {
            next.alternateWorkWeek = workWeek
            changed = true
        }
        if let leaveDays {
            // Replace leave status strictly within the fetched [from, to] window so revoked leave clears accurately.
            let cleared = next.leaveDays.filter { $0 < from || $0 > to }
            let merged = cleared.union(leaveDays)
            if merged != next.leaveDays {
                next.leaveDays = merged
                changed = true
            }
        }
        if changed {
            context = next
            try? drafts.storeCachedCalendarContext(next)
        }
    }

    @discardableResult
    func save(
        _ next: CalendarTimeAnchorConfig,
        today: String = WorkDate.day(CalendarClock.now)
    ) async -> CalendarTimeAnchorValidationError? {
        let normalized = CalendarTimeAnchorEngine.normalized(next, today: today)
        if let validationError = CalendarTimeAnchorEngine.validateConfig(normalized) {
            saveError = validationError.localizedDescription
            return validationError
        }
        if let conflict, conflict.localDraft != normalized {
            // Updating draft while resolving conflict keeps conflict visible until explicit choice.
            self.conflict = CalendarTimeAnchorConflict(
                localDraft: normalized,
                remoteConfig: conflict.remoteConfig,
                remoteRaw: conflict.remoteRaw,
                message: conflict.message
            )
            config = normalized
            hasUnsyncedDraft = true
            persistSnapshot()
            return nil
        }

        config = normalized
        saveError = nil

        guard let encoded = try? normalized.encodedJSONString(),
              encoded.count <= CalendarTimeAnchorConfig.maxEncodedLength else {
            hasUnsyncedDraft = true
            saveError = "时间锚点配置序列化失败，请重试。"
            persistSnapshot()
            return nil
        }

        // If the server doesn't expose this preference yet (404), keep smooth local persistence without error chrome.
        if serverUnsupported {
            hasUnsyncedDraft = false
            expectedRaw = encoded
            persistSnapshot()
            return nil
        }

        guard network.isOnline else {
            hasUnsyncedDraft = true
            isReadOnlyDegraded = true
            saveError = "当前离线，修改已保存在本机。"
            persistSnapshot()
            return nil
        }

        let currentEpoch = epoch
        let baseExpected = expectedRaw
        isSaving = true
        defer { if epoch == currentEpoch { isSaving = false } }

        do {
            try await api.saveVersionedPreference(
                CalendarTimeAnchorConfig.preferenceKey,
                value: encoded,
                expected: baseExpected
            )
            guard epoch == currentEpoch else { return nil }
            expectedRaw = encoded
            hasUnsyncedDraft = false
            conflict = nil
            isReadOnlyDegraded = false
            loadError = nil
            saveError = nil
            serverUnsupported = false
            persistSnapshot()
        } catch {
            guard epoch == currentEpoch else { return nil }
            if error.isNotFoundError {
                serverUnsupported = true
                hasUnsyncedDraft = false
                expectedRaw = encoded
                loadError = nil
                saveError = nil
                persistSnapshot()
            } else if error.isPreferenceConflictError {
                hasUnsyncedDraft = true
                persistSnapshot()
                let remoteRaw = (try? await api.fetchPreferenceRaw(CalendarTimeAnchorConfig.preferenceKey)) ?? baseExpected
                let remoteConfig = CalendarTimeAnchorEngine.normalized(
                    CalendarTimeAnchorConfig.decode(from: remoteRaw),
                    today: today
                )
                guard epoch == currentEpoch else { return nil }
                conflict = CalendarTimeAnchorConflict(
                    localDraft: normalized,
                    remoteConfig: remoteConfig,
                    remoteRaw: remoteRaw,
                    message: error.localizedDescription
                )
                saveError = error.localizedDescription
            } else {
                hasUnsyncedDraft = true
                isReadOnlyDegraded = true
                saveError = "尚未同步到云端，本机修改已保留。"
                persistSnapshot()
            }
        }
        return nil
    }

    @discardableResult
    func upsertAnchor(
        _ anchor: CalendarTimeAnchor,
        today: String = WorkDate.day(CalendarClock.now)
    ) async -> CalendarTimeAnchorValidationError? {
        if let err = CalendarTimeAnchorEngine.validateAnchor(anchor, against: config.anchors) {
            return err
        }
        var next = config
        if let idx = next.anchors.firstIndex(where: { $0.id == anchor.id }) {
            next.anchors[idx] = anchor
        } else {
            next.anchors.append(anchor)
        }
        return await save(next, today: today)
    }

    func deleteAnchor(id: String, today: String = WorkDate.day(CalendarClock.now)) async {
        var next = config
        next.anchors.removeAll { $0.id == id }
        next.dismissed.removeValue(forKey: id)
        _ = await save(next, today: today)
    }

    func toggleAnchor(id: String, enabled: Bool, today: String = WorkDate.day(CalendarClock.now)) async {
        var next = config
        guard let idx = next.anchors.firstIndex(where: { $0.id == id }) else { return }
        next.anchors[idx].enabled = enabled
        _ = await save(next, today: today)
    }

    func setMasterEnabled(_ enabled: Bool, today: String = WorkDate.day(CalendarClock.now)) async {
        var next = config
        next.enabled = enabled
        _ = await save(next, today: today)
    }

    func setRespectHolidayAndWorkWeek(_ enabled: Bool, today: String = WorkDate.day(CalendarClock.now)) async {
        var next = config
        next.respectHolidayAndWorkWeek = enabled
        _ = await save(next, today: today)
    }

    func setSilenceOnLeave(_ enabled: Bool, today: String = WorkDate.day(CalendarClock.now)) async {
        var next = config
        next.silenceOnLeave = enabled
        _ = await save(next, today: today)
    }

    func applyTemplate(_ template: CalendarTimeAnchor, today: String = WorkDate.day(CalendarClock.now)) async {
        var next = config
        if !next.anchors.contains(where: { $0.id == template.id }) {
            guard CalendarTimeAnchorEngine.validateAnchor(template, against: next.anchors) == nil else { return }
            next.anchors.append(template)
        }
        next.enabled = true
        _ = await save(next, today: today)
    }

    func applyRecommendedTemplates(today: String = WorkDate.day(CalendarClock.now)) async {
        var next = config
        for template in CalendarTimeAnchor.recommendedTemplates {
            if !next.anchors.contains(where: { $0.id == template.id }) &&
                CalendarTimeAnchorEngine.validateAnchor(template, against: next.anchors) == nil {
                next.anchors.append(template)
            }
        }
        next.enabled = true
        _ = await save(next, today: today)
    }

    func dismissToday(anchorID: String, today: String = WorkDate.day(CalendarClock.now)) async {
        var next = config
        next.dismissed[anchorID] = today
        _ = await save(next, today: today)
    }

    func restoreDismissed(today: String = WorkDate.day(CalendarClock.now)) async {
        var next = config
        next.dismissed = next.dismissed.filter { $0.value != today }
        _ = await save(next, today: today)
    }

    func resolveConflictKeepLocal(today: String = WorkDate.day(CalendarClock.now)) async {
        guard let currentConflict = conflict else { return }
        expectedRaw = currentConflict.remoteRaw
        let draft = currentConflict.localDraft
        conflict = nil
        saveError = nil
        _ = await save(draft, today: today)
    }

    func resolveConflictUseRemote() {
        guard let currentConflict = conflict else { return }
        config = currentConflict.remoteConfig
        expectedRaw = currentConflict.remoteRaw
        hasUnsyncedDraft = false
        conflict = nil
        saveError = nil
        loadError = nil
        isReadOnlyDegraded = false
        persistSnapshot()
    }
}
