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

    init(day: Date) {
        occurrence = WorkDate.day(day)
        start = WorkDate.calendar.startOfDay(for: day).addingTimeInterval(9 * 3600)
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
        try await get("/api/calendar/agenda?from=\(day)&to=\(day)")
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
