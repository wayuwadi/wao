import Foundation

enum PresenceConstants {
    static let heartbeatTTLMs: Int64 = 50_000
    static let sseDisconnectGraceMs: Int64 = 12_000
    static let staleSweepIntervalMs: Int64 = 5_000
    static let backgroundOfflineMs: Int64 = 45_000
    static let wakeJumpThresholdMs: Int64 = 15_000
    static let clientPlatform = "ios"
}

enum PresencePlatform: Codable, Equatable, Hashable, Sendable {
    case ios
    case android
    case mac
    case windows
    case unknown(String)

    init(rawPlatform: String) {
        let normalized = rawPlatform.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        switch normalized {
        case "ios", "iphone", "ipad", "ipod":
            self = .ios
        case "android":
            self = .android
        case "mac", "macos", "darwin", "osx":
            self = .mac
        case "windows", "win", "win32", "win64":
            self = .windows
        default:
            self = .unknown(normalized)
        }
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = (try? container.decode(String.self)) ?? ""
        self.init(rawPlatform: raw)
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }

    var isSupported: Bool {
        switch self {
        case .ios, .android, .mac, .windows:
            return true
        case .unknown:
            return false
        }
    }

    var rawValue: String {
        switch self {
        case .ios: return "ios"
        case .android: return "android"
        case .mac: return "mac"
        case .windows: return "windows"
        case .unknown(let value): return value
        }
    }

    var label: String {
        switch self {
        case .ios: return "iOS 手机"
        case .android: return "Android 手机"
        case .mac: return "Mac 电脑"
        case .windows: return "Windows 电脑"
        case .unknown: return "未知设备"
        }
    }

    var shortLabel: String {
        switch self {
        case .ios, .android: return "手机"
        case .mac, .windows: return "电脑"
        case .unknown: return ""
        }
    }

    var displayOrder: Int {
        switch self {
        case .ios: return 0
        case .android: return 1
        case .mac: return 2
        case .windows: return 3
        case .unknown: return 99
        }
    }

    var symbolName: String {
        switch self {
        case .ios, .android: return "iphone"
        case .mac: return "laptopcomputer"
        case .windows: return "desktopcomputer"
        case .unknown: return "display"
        }
    }
}

struct PresenceDevice: Codable, Equatable, Identifiable, Sendable {
    let deviceId: String
    let platform: PresencePlatform
    let label: String?
    let activity: String?
    let onlineSince: String?
    let lastSeenAt: String?

    var id: String { deviceId }

    var displayLabel: String {
        if let label = label?.trimmed, !label.isEmpty {
            return label
        }
        return platform.label
    }

    private enum CodingKeys: String, CodingKey {
        case deviceId, platform, label, activity, onlineSince, lastSeenAt
    }

    init(
        deviceId: String,
        platform: PresencePlatform,
        label: String? = nil,
        activity: String? = nil,
        onlineSince: String? = nil,
        lastSeenAt: String? = nil
    ) {
        self.deviceId = deviceId
        self.platform = platform
        self.label = label
        self.activity = activity
        self.onlineSince = onlineSince
        self.lastSeenAt = lastSeenAt
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        deviceId = try container.decodeIfPresent(String.self, forKey: .deviceId) ?? ""
        platform = try container.decodeIfPresent(PresencePlatform.self, forKey: .platform) ?? .unknown("")
        label = try container.decodeIfPresent(String.self, forKey: .label)
        activity = try container.decodeIfPresent(String.self, forKey: .activity)
        onlineSince = try container.decodeIfPresent(String.self, forKey: .onlineSince)
        lastSeenAt = try container.decodeIfPresent(String.self, forKey: .lastSeenAt)
    }
}

struct MemberPresence: Codable, Equatable, Sendable {
    let memberId: String
    let online: Bool
    let activity: String?
    let devices: [PresenceDevice]
    let onlineSince: String?
    let previousOnlineAt: String?
    let lastOnlineAt: String?
    let lastPlatform: PresencePlatform?

    private enum CodingKeys: String, CodingKey {
        case memberId, online, activity, devices, onlineSince, previousOnlineAt, lastOnlineAt, lastPlatform
    }

    init(
        memberId: String,
        online: Bool,
        activity: String? = nil,
        devices: [PresenceDevice] = [],
        onlineSince: String? = nil,
        previousOnlineAt: String? = nil,
        lastOnlineAt: String? = nil,
        lastPlatform: PresencePlatform? = nil
    ) {
        self.memberId = memberId
        self.online = online
        self.activity = activity
        self.devices = devices
        self.onlineSince = onlineSince
        self.previousOnlineAt = previousOnlineAt
        self.lastOnlineAt = lastOnlineAt
        self.lastPlatform = lastPlatform
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        memberId = try container.decodeIfPresent(String.self, forKey: .memberId) ?? ""
        online = try container.decodeIfPresent(Bool.self, forKey: .online) ?? false
        activity = try container.decodeIfPresent(String.self, forKey: .activity)
        devices = try container.decodeIfPresent([PresenceDevice].self, forKey: .devices) ?? []
        onlineSince = try container.decodeIfPresent(String.self, forKey: .onlineSince)
        previousOnlineAt = try container.decodeIfPresent(String.self, forKey: .previousOnlineAt)
        lastOnlineAt = try container.decodeIfPresent(String.self, forKey: .lastOnlineAt)
        lastPlatform = try container.decodeIfPresent(PresencePlatform.self, forKey: .lastPlatform)
    }

    /// 防御性过滤非电脑/手机设备（如旧版服务端返回的 web），仅基于电脑与手机设备重算在线态、活动态与上线时间。
    func normalizedForDisplay() -> MemberPresence {
        let supportedDevices = devices.filter { $0.platform.isSupported }
        let filteredUnsupported = supportedDevices.count != devices.count
        let sanitizedLastPlatform = lastPlatform.flatMap { $0.isSupported ? $0 : nil }

        if online && filteredUnsupported {
            if supportedDevices.isEmpty {
                return MemberPresence(
                    memberId: memberId,
                    online: false,
                    activity: "OFFLINE",
                    devices: [],
                    onlineSince: nil,
                    previousOnlineAt: previousOnlineAt,
                    lastOnlineAt: lastOnlineAt ?? previousOnlineAt,
                    lastPlatform: sanitizedLastPlatform
                )
            }
            return MemberPresence(
                memberId: memberId,
                online: true,
                activity: PresencePresentation.pickBestActivity(supportedDevices, fallback: activity),
                devices: supportedDevices,
                onlineSince: PresencePresentation.earliestOnlineSince(supportedDevices, fallback: onlineSince),
                previousOnlineAt: previousOnlineAt,
                lastOnlineAt: lastOnlineAt,
                lastPlatform: sanitizedLastPlatform
            )
        }

        return MemberPresence(
            memberId: memberId,
            online: online,
            activity: activity,
            devices: supportedDevices,
            onlineSince: onlineSince,
            previousOnlineAt: previousOnlineAt,
            lastOnlineAt: lastOnlineAt,
            lastPlatform: sanitizedLastPlatform
        )
    }
}

struct PresenceChangedEvent: Codable, Equatable, Sendable {
    let memberId: String
    let hidden: Bool
    let presence: MemberPresence?
    let version: Int64

    private enum CodingKeys: String, CodingKey {
        case memberId, hidden, presence, version
    }

    init(memberId: String, hidden: Bool, presence: MemberPresence?, version: Int64) {
        self.memberId = memberId
        self.hidden = hidden
        self.presence = presence
        self.version = version
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        memberId = try container.decodeIfPresent(String.self, forKey: .memberId) ?? ""
        hidden = try container.decodeIfPresent(Bool.self, forKey: .hidden) ?? false
        presence = try container.decodeIfPresent(MemberPresence.self, forKey: .presence)
        version = try container.decodeIfPresent(Int64.self, forKey: .version) ?? 0
    }
}

struct PresencePolicy: Codable, Equatable, Sendable {
    let mode: String
    let revision: String
}

enum PresenceDeviceIdentity {
    static let storageKey = "wao.presence.device-id.v1"
    private static let lock = NSLock()
    private static let validPattern = #/^[A-Za-z0-9._:-]{6,64}$/#

    static func isValid(_ value: String) -> Bool {
        value.count <= 64 && value.wholeMatch(of: validPattern) != nil
    }

    static func current(defaults: UserDefaults = .standard) -> String {
        lock.lock()
        defer { lock.unlock() }
        if let existing = defaults.string(forKey: storageKey)?.trimmed,
           existing.hasPrefix("ios-"),
           isValid(existing) {
            return existing
        }
        let generated = "ios-\(UUID().uuidString.lowercased())"
        defaults.set(generated, forKey: storageKey)
        return generated
    }
}

struct PresenceHeaderSummary: Equatable, Sendable {
    enum Status: Equatable, Sendable {
        case online
        case offline
        case unknown
    }

    let status: Status
    let primaryText: String
    let secondaryText: String
    let headerSubtitle: String
}

enum PresencePresentation {
    static let shanghaiTimeZone = TimeZone(identifier: "Asia/Shanghai") ?? .current

    static func parseTimestamp(_ raw: String?) -> Date? {
        guard let value = raw?.trimmed, !value.isEmpty else { return nil }
        guard value.wholeMatch(of: #/^\d{4}-\d{2}-\d{2}T.+/#) != nil else { return nil }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: value) {
            return date
        }
        let standard = ISO8601DateFormatter()
        standard.formatOptions = [.withInternetDateTime]
        return standard.date(from: value)
    }

    private static func activityRank(_ activity: String?) -> Int {
        switch activity {
        case "WAO": return 0
        case "COMPUTER": return 1
        case "MOBILE": return 2
        case "IDLE": return 3
        case "AWAY": return 4
        case "ONLINE": return 5
        default: return 6
        }
    }

    static func pickBestActivity(_ devices: [PresenceDevice], fallback: String?) -> String? {
        var best: String?
        var bestRank = Int.max
        for device in devices {
            guard let act = device.activity, !act.isEmpty, act != "OFFLINE" else { continue }
            let rank = activityRank(act)
            if rank < bestRank {
                bestRank = rank
                best = act
            }
        }
        return best ?? fallback
    }

    static func earliestOnlineSince(_ devices: [PresenceDevice], fallback: String?) -> String? {
        var earliestIso: String?
        var earliestDate: Date?
        for device in devices {
            guard let iso = device.onlineSince, let date = parseTimestamp(iso) else { continue }
            if earliestDate == nil || date < earliestDate! {
                earliestDate = date
                earliestIso = iso
            }
        }
        return earliestIso ?? fallback
    }

    static func sortedDevices(_ devices: [PresenceDevice]) -> [PresenceDevice] {
        devices.filter { $0.platform.isSupported }.enumerated().sorted { lhs, rhs in
            if lhs.element.platform.displayOrder != rhs.element.platform.displayOrder {
                return lhs.element.platform.displayOrder < rhs.element.platform.displayOrder
            }
            return lhs.offset < rhs.offset
        }.map(\.element)
    }

    static func summarizeOnlineDevices(
        _ devices: [PresenceDevice]?,
        fallbackActivity: String? = nil
    ) -> String {
        var categories: [String] = []
        if let devices, !devices.isEmpty {
            for device in sortedDevices(devices) {
                let short = device.platform.shortLabel
                if !short.isEmpty && !categories.contains(short) {
                    categories.append(short)
                }
            }
        }
        if !categories.isEmpty {
            return categories.joined(separator: "、") + "在线"
        }
        switch fallbackActivity {
        case "MOBILE":
            return "手机在线"
        case "COMPUTER", "IDLE", "AWAY":
            return "电脑在线"
        default:
            return "在线"
        }
    }

    static func activityShortLabel(_ activity: String?) -> String {
        switch activity {
        case "WAO": return "正在使用 WAO"
        case "COMPUTER": return "电脑活跃"
        case "MOBILE": return "手机前台"
        case "IDLE": return "暂时空闲"
        case "AWAY": return "已离开"
        case "ONLINE": return "在线"
        case "OFFLINE": return "离线"
        default: return "在线"
        }
    }

    private static func calendar(in timeZone: TimeZone) -> Calendar {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        return cal
    }

    private static func hhmm(_ date: Date, calendar: Calendar) -> String {
        let comps = calendar.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", comps.hour ?? 0, comps.minute ?? 0)
    }

    static func formatRelative(
        _ iso: String?,
        now: Date = .now,
        timeZone: TimeZone = shanghaiTimeZone
    ) -> String {
        guard let date = parseTimestamp(iso) else { return "" }
        let cal = calendar(in: timeZone)
        let diff = now.timeIntervalSince(date)
        let comps = cal.dateComponents([.year, .month, .day], from: date)
        let nowComps = cal.dateComponents([.year, .month, .day], from: now)
        let clock = hhmm(date, calendar: cal)
        if diff < 0 {
            return "\(comps.month ?? 1)月\(comps.day ?? 1)日 \(clock)"
        }
        let minutes = Int(floor(diff / 60))
        if minutes < 1 { return "刚刚" }
        if minutes < 60 { return "\(minutes) 分钟前" }
        if cal.isDate(date, inSameDayAs: now) {
            return "今天 \(clock)"
        }
        if let yesterday = cal.date(byAdding: .day, value: -1, to: now),
           cal.isDate(date, inSameDayAs: yesterday) {
            return "昨天 \(clock)"
        }
        if comps.year == nowComps.year {
            return "\(comps.month ?? 1)月\(comps.day ?? 1)日 \(clock)"
        }
        return "\(comps.year ?? 0)年\(comps.month ?? 1)月\(comps.day ?? 1)日"
    }

    static func formatDetailTime(
        _ iso: String?,
        now: Date = .now,
        timeZone: TimeZone = shanghaiTimeZone
    ) -> String {
        guard let date = parseTimestamp(iso) else { return "暂无记录" }
        let cal = calendar(in: timeZone)
        let comps = cal.dateComponents([.year, .month, .day], from: date)
        let nowComps = cal.dateComponents([.year, .month, .day], from: now)
        let clock = hhmm(date, calendar: cal)
        if cal.isDate(date, inSameDayAs: now) {
            return "今天 \(clock)"
        }
        if let yesterday = cal.date(byAdding: .day, value: -1, to: now),
           cal.isDate(date, inSameDayAs: yesterday) {
            return "昨天 \(clock)"
        }
        if comps.year == nowComps.year {
            return "\(comps.month ?? 1)月\(comps.day ?? 1)日 \(clock)"
        }
        return "\(comps.year ?? 0)年\(comps.month ?? 1)月\(comps.day ?? 1)日 \(clock)"
    }

    static func formatDeviceOnlineSince(
        _ iso: String?,
        now: Date = .now,
        timeZone: TimeZone = shanghaiTimeZone
    ) -> String {
        guard let date = parseTimestamp(iso) else { return "" }
        let cal = calendar(in: timeZone)
        let comps = cal.dateComponents([.year, .month, .day], from: date)
        let nowComps = cal.dateComponents([.year, .month, .day], from: now)
        let clock = hhmm(date, calendar: cal)
        if cal.isDate(date, inSameDayAs: now) {
            return "\(clock) 上线"
        }
        if let yesterday = cal.date(byAdding: .day, value: -1, to: now),
           cal.isDate(date, inSameDayAs: yesterday) {
            return "昨天 \(clock) 上线"
        }
        if comps.year == nowComps.year {
            return "\(comps.month ?? 1)/\(comps.day ?? 1) \(clock) 上线"
        }
        return "\(comps.year ?? 0)/\(comps.month ?? 1)/\(comps.day ?? 1) \(clock) 上线"
    }

    static func headerSummary(
        presence: MemberPresence?,
        fallbackOnline: Bool?,
        fallbackActivity: String? = nil,
        now: Date = .now,
        timeZone: TimeZone = shanghaiTimeZone
    ) -> PresenceHeaderSummary {
        let normalized = presence?.normalizedForDisplay()
        let isOnline: Bool
        let isOffline: Bool
        if let normalized {
            isOnline = normalized.online
            isOffline = !normalized.online
        } else if let fallbackOnline {
            isOnline = fallbackOnline
            isOffline = !fallbackOnline
        } else if let fallbackActivity {
            isOnline = fallbackActivity != "OFFLINE"
            isOffline = fallbackActivity == "OFFLINE"
        } else {
            isOnline = false
            isOffline = false
        }

        if isOnline {
            let primary = summarizeOnlineDevices(
                normalized?.devices,
                fallbackActivity: normalized?.activity ?? fallbackActivity
            )
            let since = formatDeviceOnlineSince(normalized?.onlineSince, now: now, timeZone: timeZone)
            return PresenceHeaderSummary(
                status: .online,
                primaryText: primary,
                secondaryText: since,
                headerSubtitle: primary
            )
        }

        if isOffline {
            let rel = formatRelative(normalized?.lastOnlineAt, now: now, timeZone: timeZone)
            let secondary = rel.isEmpty ? "" : "上次在线 \(rel)"
            let subtitle = secondary.isEmpty ? "离线" : "离线 · \(secondary)"
            return PresenceHeaderSummary(
                status: .offline,
                primaryText: "离线",
                secondaryText: secondary,
                headerSubtitle: subtitle
            )
        }

        return PresenceHeaderSummary(
            status: .unknown,
            primaryText: "状态未知",
            secondaryText: "",
            headerSubtitle: "状态未知"
        )
    }
}
