import Foundation

struct AgendaEntry: Codable, Equatable {
    var title, start, end: String
    var allDay: Bool
    var location, notes: String?
    var frequency: String
    var until: String?
    var remind: Int?
    enum CodingKeys: String, CodingKey {
        case title, start, end, allDay, location, notes, frequency = "repeat", until, remind
    }

    var timeLabel: String {
        if allDay { return "全天" }
        let same = start.prefix(10) == end.prefix(10)
        return [start, end].map { String($0.prefix(16).dropFirst(same ? 11 : 5)).replacingOccurrences(of: "T", with: " ") }
            .joined(separator: " – ")
    }
}

struct AgendaItem: Codable, Equatable {
    let id: String
    let revision, part: Int
    let occurrence: String
    let entry: AgendaEntry
    var key: String { "\(id)/\(part)/\(occurrence)" }
}

struct AgendaDraft: Codable, Identifiable, Equatable {
    var series = String.requestID
    var revision = 0, part = 0
    var occurrence: String
    var operation = UUID().uuidString.lowercased()
    var title = "", location = "", notes = ""
    var start, end: Date
    var allDay = false
    var frequency = "NONE"
    var until: String?
    var remind: Int?
    var id: String { "\(series)/\(part)/\(occurrence)" }

    init(day: Date, hour: Int? = nil) {
        occurrence = WorkDate.day(day)
        let clampedHour = max(0, min(23, hour ?? 9))
        let dayStart = WorkDate.calendar.startOfDay(for: day)
        start = dayStart.addingTimeInterval(TimeInterval(clampedHour * 3600))
        end = start.addingTimeInterval(3600)
    }

    init(_ item: AgendaItem) throws {
        guard let from = WorkDate.date(item.entry.start), let to = WorkDate.date(item.entry.end) else {
            throw APIError.invalidResponse
        }
        series = item.id
        revision = item.revision
        part = item.part
        occurrence = item.occurrence
        title = item.entry.title
        location = item.entry.location ?? ""
        notes = item.entry.notes ?? ""
        start = from
        end = to
        allDay = item.entry.allDay
        frequency = item.entry.frequency
        until = item.entry.until
        remind = item.entry.remind
    }

    struct Change: Encodable {
        let changeId: String
        let revision: Int
        let action: String
        let part: Int
        let occurrence: String
        let future = false
        let entry: AgendaEntry?
    }

    func change(delete: Bool = false) throws -> Change {
        let from = allDay ? WorkDate.calendar.startOfDay(for: start) : start
        let to = allDay ? WorkDate.calendar.startOfDay(for: end) : end
        guard delete || (WorkDate.time(to) > WorkDate.time(from) && !title.trimmed.isEmpty) else {
            throw APIError.server("请填写标题，并将结束时间设在开始时间之后")
        }
        let entry = AgendaEntry(title: title.trimmed, start: WorkDate.time(from), end: WorkDate.time(to),
                                allDay: allDay, location: location, notes: notes, frequency: frequency,
                                until: until, remind: remind)
        return Change(changeId: operation, revision: revision, action: delete ? "DELETE" : "SAVE",
                      part: part, occurrence: occurrence, entry: delete ? nil : entry)
    }
}

extension APIClient {
    func agenda(_ day: String) async throws -> [AgendaItem] {
        try await agenda(from: day, to: day)
    }

    func agenda(from: String, to: String) async throws -> [AgendaItem] {
        try await get("/api/calendar/agenda?from=\(from)&to=\(to)")
    }

    func saveAgenda(_ draft: AgendaDraft, delete: Bool = false) async throws {
        struct Receipt: Decodable { let id: String; let revision: Int }
        let result: Receipt = try await send("/api/calendar/agenda/" + draft.series, method: .put,
                                              body: draft.change(delete: delete))
        guard result.id == draft.series, result.revision == draft.revision + 1 else { throw APIError.invalidResponse }
    }
}

enum CalendarSource: String, CaseIterable {
    case feishu = "FEISHU", wecom = "WECOM", microsoft = "MICROSOFT"
    var label: String {
        switch self {
        case .feishu: return "飞书"
        case .wecom: return "企业微信"
        case .microsoft: return "微软工作日历"
        }
    }
    var defaultColorHex: String {
        switch self {
        case .feishu: return "#3370FF"
        case .wecom: return "#2C8A5B"
        case .microsoft: return "#6957E6"
        }
    }
}

struct CalendarFeed: Codable, Equatable {
    struct Event: Codable, Equatable {
        let key, title, start, end: String
        let location: String?
        let allDay: Bool
        var timeLabel: String {
            AgendaEntry(title: title, start: start, end: end, allDay: allDay, frequency: "NONE").timeLabel
        }
    }
    let events: [Event]
    let error: String?
}

struct ExternalCalendarEvent: Codable, Equatable, Identifiable {
    let key: String
    let title: String
    let start: String
    let end: String
    let allDay: Bool
    let location: String?
    let url: String?
    let busy: String?

    var id: String { "\(key)|\(start)|\(end)" }

    var timeLabel: String {
        AgendaEntry(title: title, start: start, end: end, allDay: allDay, frequency: "NONE").timeLabel
    }

    func matches(day: String) -> Bool {
        let startDay = String(start.prefix(10))
        let endDay = String(end.prefix(10))
        guard startDay.count == 10 else { return false }
        if startDay == day { return true }
        guard endDay.count == 10 else { return false }
        if allDay {
            return startDay <= day && day < endDay
        }
        return startDay <= day && day <= endDay
    }
}

struct ExternalCalendarFeed: Codable, Equatable, Identifiable {
    let id: String
    let provider: String
    let sourceType: String?
    let name: String
    let color: String?
    let externalKey: String?
    let accountName: String?
    let enabled: Bool
    let sortOrder: Int?
    let hideTitle: Bool
    let revision: String?
    let file: Bool?
    let syncedAt: String?
    let events: [ExternalCalendarEvent]
    let error: String?

    enum CodingKeys: String, CodingKey {
        case id, provider, sourceType, name, color, externalKey, accountName
        case enabled, sortOrder, hideTitle, revision, file, syncedAt, events, error
    }

    init(id: String, provider: String, sourceType: String? = nil, name: String, color: String? = nil,
         externalKey: String? = nil, accountName: String? = nil, enabled: Bool = true, sortOrder: Int? = 0,
         hideTitle: Bool = false, revision: String? = nil, file: Bool? = nil, syncedAt: String? = nil,
         events: [ExternalCalendarEvent] = [], error: String? = nil) {
        self.id = id
        self.provider = provider
        self.sourceType = sourceType
        self.name = name
        self.color = color
        self.externalKey = externalKey
        self.accountName = accountName
        self.enabled = enabled
        self.sortOrder = sortOrder
        self.hideTitle = hideTitle
        self.revision = revision
        self.file = file
        self.syncedAt = syncedAt
        self.events = events
        self.error = error
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        provider = try c.decodeIfPresent(String.self, forKey: .provider) ?? "EXTERNAL"
        sourceType = try c.decodeIfPresent(String.self, forKey: .sourceType)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? "外部日历"
        color = try c.decodeIfPresent(String.self, forKey: .color)
        externalKey = try c.decodeIfPresent(String.self, forKey: .externalKey)
        accountName = try c.decodeIfPresent(String.self, forKey: .accountName)
        enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
        sortOrder = try c.decodeIfPresent(Int.self, forKey: .sortOrder)
        hideTitle = try c.decodeIfPresent(Bool.self, forKey: .hideTitle) ?? false
        revision = try c.decodeIfPresent(String.self, forKey: .revision)
        file = try c.decodeIfPresent(Bool.self, forKey: .file)
        syncedAt = try c.decodeIfPresent(String.self, forKey: .syncedAt)
        events = try c.decodeIfPresent([ExternalCalendarEvent].self, forKey: .events) ?? []
        error = try c.decodeIfPresent(String.self, forKey: .error)
    }

    var effectiveColorHex: String {
        if let color = color?.trimmed, color.hasPrefix("#"), color.count == 7 { return color }
        if let legacy = CalendarSource(rawValue: provider) { return legacy.defaultColorHex }
        if provider == "MAC_EVENTKIT" { return "#0E8A78" }
        return "#3370FF"
    }

    var accountLabel: String {
        let raw = accountName?.trimmed ?? ""
        if raw.isEmpty { return name }
        let lower = raw.lowercased()
        if lower.contains("feishu") || lower.contains("lark") { return "飞书" }
        return raw
    }

    func displayTitle(for event: ExternalCalendarEvent) -> String {
        if hideTitle {
            return event.busy?.uppercased() == "FREE" ? "空闲" : "忙碌"
        }
        let cleaned = event.title.trimmed
        return cleaned.isEmpty ? "外部日程" : cleaned
    }

    func displayLocation(for event: ExternalCalendarEvent) -> String? {
        if hideTitle { return nil }
        let loc = event.location?.trimmed ?? ""
        return loc.isEmpty ? nil : loc
    }

    func displayURL(for event: ExternalCalendarEvent) -> String? {
        if hideTitle { return nil }
        let link = event.url?.trimmed ?? ""
        return link.isEmpty ? nil : link
    }

    static func fromLegacy(source: CalendarSource, feed: CalendarFeed, order: Int) -> ExternalCalendarFeed {
        ExternalCalendarFeed(
            id: "legacy-\(source.rawValue)",
            provider: source.rawValue,
            sourceType: "ICS_URL",
            name: source.label,
            color: source.defaultColorHex,
            accountName: source.label,
            enabled: true,
            sortOrder: order,
            hideTitle: false,
            events: feed.events.map {
                ExternalCalendarEvent(key: $0.key, title: $0.title, start: $0.start, end: $0.end,
                                      allDay: $0.allDay, location: $0.location, url: nil, busy: nil)
            },
            error: feed.error
        )
    }
}

struct ExternalFeedAccountGroup: Identifiable, Equatable {
    let id: String
    let label: String
    let colorHex: String
    let feedIDs: [String]
    let subNames: [String]
    let hasError: Bool

    var subtitle: String {
        subNames.joined(separator: "、")
    }

    static func group(_ feeds: [ExternalCalendarFeed]) -> [ExternalFeedAccountGroup] {
        let sorted = feeds.filter(\.enabled).sorted {
            ($0.sortOrder ?? 0, $0.name) < ($1.sortOrder ?? 0, $1.name)
        }
        struct Bucket {
            let id: String
            let label: String
            var colorHex: String
            var hasPrimaryColor: Bool
            var feedIDs: [String]
            var subNames: [String]
            var hasError: Bool
        }
        var order: [String] = []
        var map: [String: Bucket] = [:]

        func isSecondary(_ name: String) -> Bool {
            let lower = name.lowercased()
            return lower.contains("holiday") || lower.contains("birthday")
                || name.contains("节假") || name.contains("生日")
        }

        for feed in sorted {
            let label = feed.accountLabel
            let key = label.lowercased()
            let primary = !isSecondary(feed.name)
            let hasErr = !(feed.error?.trimmed.isEmpty ?? true)
            if var existing = map[key] {
                existing.feedIDs.append(feed.id)
                if !existing.subNames.contains(feed.name) {
                    existing.subNames.append(feed.name)
                }
                if !existing.hasPrimaryColor && primary {
                    existing.colorHex = feed.effectiveColorHex
                    existing.hasPrimaryColor = true
                }
                if hasErr { existing.hasError = true }
                map[key] = existing
            } else {
                order.append(key)
                map[key] = Bucket(
                    id: key,
                    label: label,
                    colorHex: feed.effectiveColorHex,
                    hasPrimaryColor: primary,
                    feedIDs: [feed.id],
                    subNames: [feed.name],
                    hasError: hasErr
                )
            }
        }
        return order.compactMap { key in
            guard let b = map[key] else { return nil }
            return ExternalFeedAccountGroup(
                id: b.id,
                label: b.label,
                colorHex: b.colorHex,
                feedIDs: b.feedIDs,
                subNames: b.subNames,
                hasError: b.hasError
            )
        }
    }
}

struct AgendaFilterPreferences: Codable, Equatable {
    var showPersonal = true
    var showTaskExecution = true
    var showTaskDeadline = true
    var showCompletedTasks = false
    var showAllDaySection = false
    var hiddenFeedIDs: Set<String> = []
    var deviceCalendarEnabled = false
    var hiddenDeviceCalendarIDs: Set<String> = []

    init(
        showPersonal: Bool = true,
        showTaskExecution: Bool = true,
        showTaskDeadline: Bool = true,
        showCompletedTasks: Bool = false,
        showAllDaySection: Bool = false,
        hiddenFeedIDs: Set<String> = [],
        deviceCalendarEnabled: Bool = false,
        hiddenDeviceCalendarIDs: Set<String> = []
    ) {
        self.showPersonal = showPersonal
        self.showTaskExecution = showTaskExecution
        self.showTaskDeadline = showTaskDeadline
        self.showCompletedTasks = showCompletedTasks
        self.showAllDaySection = showAllDaySection
        self.hiddenFeedIDs = hiddenFeedIDs
        self.deviceCalendarEnabled = deviceCalendarEnabled
        self.hiddenDeviceCalendarIDs = hiddenDeviceCalendarIDs
    }

    private enum CodingKeys: String, CodingKey {
        case showPersonal, showTaskExecution, showTaskDeadline, showCompletedTasks
        case showAllDaySection
        case hiddenFeedIDs, deviceCalendarEnabled, hiddenDeviceCalendarIDs
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        showPersonal = try container.decodeIfPresent(Bool.self, forKey: .showPersonal) ?? true
        showTaskExecution = try container.decodeIfPresent(Bool.self, forKey: .showTaskExecution) ?? true
        showTaskDeadline = try container.decodeIfPresent(Bool.self, forKey: .showTaskDeadline) ?? true
        showCompletedTasks = try container.decodeIfPresent(Bool.self, forKey: .showCompletedTasks) ?? false
        showAllDaySection = try container.decodeIfPresent(Bool.self, forKey: .showAllDaySection) ?? false
        hiddenFeedIDs = try container.decodeIfPresent(Set<String>.self, forKey: .hiddenFeedIDs) ?? []
        deviceCalendarEnabled = try container.decodeIfPresent(Bool.self, forKey: .deviceCalendarEnabled) ?? false
        hiddenDeviceCalendarIDs = try container.decodeIfPresent(Set<String>.self, forKey: .hiddenDeviceCalendarIDs) ?? []
    }

    func isFeedVisible(_ feedID: String) -> Bool {
        !hiddenFeedIDs.contains(feedID)
    }

    func isGroupVisible(_ group: ExternalFeedAccountGroup) -> Bool {
        group.feedIDs.contains { !hiddenFeedIDs.contains($0) }
    }

    mutating func setGroupVisible(_ group: ExternalFeedAccountGroup, visible: Bool) {
        if visible {
            for id in group.feedIDs { hiddenFeedIDs.remove(id) }
        } else {
            for id in group.feedIDs { hiddenFeedIDs.insert(id) }
        }
    }

    func isDeviceCalendarVisible(_ calendarID: String) -> Bool {
        deviceCalendarEnabled && !hiddenDeviceCalendarIDs.contains(calendarID)
    }

    mutating func setDeviceCalendarVisible(_ calendarID: String, visible: Bool) {
        if visible {
            hiddenDeviceCalendarIDs.remove(calendarID)
        } else {
            hiddenDeviceCalendarIDs.insert(calendarID)
        }
    }

    var hasActiveFilters: Bool {
        !showPersonal || !showTaskExecution || !showTaskDeadline || !hiddenFeedIDs.isEmpty || !hiddenDeviceCalendarIDs.isEmpty
    }

    private static let storageKey = "wao.agenda.filter.preferences.v1"

    static func load(from defaults: UserDefaults = .standard) -> AgendaFilterPreferences {
        guard let data = defaults.data(forKey: storageKey),
              let decoded = try? JSONDecoder().decode(AgendaFilterPreferences.self, from: data) else {
            return AgendaFilterPreferences()
        }
        return decoded
    }

    func save(to defaults: UserDefaults = .standard) {
        if let data = try? JSONEncoder().encode(self) {
            defaults.set(data, forKey: Self.storageKey)
        }
    }
}
