import Foundation

enum WorkDate {
    static let zone = TimeZone(identifier: "Asia/Shanghai")!
    static var calendar: Calendar {
        var value = Calendar(identifier: .gregorian)
        value.timeZone = zone
        return value
    }
    static func day(_ date: Date = .now, offset: Int = 0) -> String {
        let value = calendar.date(byAdding: .day, value: offset, to: date) ?? date
        return value.ISO8601Format(Date.ISO8601FormatStyle(timeZone: zone).year().month().day())
    }
    static func date(_ value: String) -> Date? {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = zone
        formatter.dateFormat = value.count > 10 ? "yyyy-MM-dd'T'HH:mm" : "yyyy-MM-dd"
        return formatter.date(from: String(value.prefix(16)))
    }
    static func time(_ date: Date) -> String {
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        return day(date) + String(format: "T%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }
}

struct PhoneTodo: Codable, Equatable, Identifiable {
    let id, title, status: String
    let owner, project, due, start, startAt, endAt, desc, completedAt, workItemType, editVersion: String?
    var done: Bool { status == "已完成" }
    var schedule: String { String((startAt.flatMap { $0.isEmpty ? nil : $0 } ?? start ?? "").prefix(10)) }
    var deadline: String { due ?? "" }
    var inbox: Bool { (project ?? "").isEmpty }

    enum Scope: String, CaseIterable {
        case today = "今天", tomorrow = "明天", inbox = "收集箱", all = "全部"
        func due(_ now: Date) -> String {
            switch self {
            case .today: return WorkDate.day(now)
            case .tomorrow: return WorkDate.day(now, offset: 1)
            default: return ""
            }
        }
    }

    func matches(_ scope: Scope, now: Date) -> Bool {
        let day = scope.due(now)
        switch scope {
        case .today:
            if done { return completedAt?.hasPrefix(day) == true }
            return schedule == day || (!deadline.isEmpty && deadline <= day)
        case .tomorrow: return !done && (schedule == day || deadline == day)
        case .inbox: return inbox
        case .all: return true
        }
    }

    static func review(_ tasks: [PhoneTodo], now: Date) -> NoteDraft {
        func lines(_ rows: [PhoneTodo]) -> String {
            rows.map { "• " + $0.title }.joined(separator: "\n")
        }
        let today = tasks.filter { $0.matches(.today, now: now) }
        let done = today.filter(\.done), open = today.filter { !$0.done }
        let next = tasks.filter { $0.matches(.tomorrow, now: now) }
        let body = ["今日完成（\(done.count)）", lines(done), "\n待跟进（\(open.count)）", lines(open),
                    "\n明日计划（\(next.count)）", lines(next), "\n今日心得\n"].joined(separator: "\n")
        return NoteDraft(title: WorkDate.day(now) + " 今日总结", text: body, labels: "每日总结", reviewDay: WorkDate.day(now))
    }
}

struct TodoDraft: Codable, Identifiable, Equatable {
    var id = "t" + String(String.requestID.prefix(30))
    var operation = UUID().uuidString.lowercased()
    var version: String?
    var title = ""
    var desc = ""
    var due = ""
    var status = "待办"
    var sourceRoom: String? = nil
    var sourceSeq: Int? = nil

    init(due: String) { self.due = due }
    static func fromMessage(_ message: Message, room: String? = nil) -> TodoDraft {
        var draft = TodoDraft(due: "")
        draft.title = String((message.summary.trimmed.split(whereSeparator: \.isNewline).first ?? "附件").prefix(80))
        draft.desc = [message.author + " · " + message.createdAt, message.body, message.fileName ?? ""]
            .filter { !$0.isEmpty }.joined(separator: "\n")
        draft.sourceRoom = room
        draft.sourceSeq = room == nil ? nil : message.seq
        return draft
    }
    init(_ row: PhoneTodo) {
        id = row.id
        version = row.editVersion
        title = row.title
        desc = row.desc ?? ""
        due = row.deadline
        status = row.status
    }

    // Only after comparing both versions. Keep the latest completion state.
    func rebased(on latest: PhoneTodo) -> TodoDraft? {
        guard id == latest.id, let next = latest.editVersion, !next.isEmpty,
              next != version, latest.status != "已放弃" else { return nil }
        var result = self
        result.version = next
        result.status = latest.status
        result.operation = UUID().uuidString.lowercased()
        return result
    }

    // Keep fields the phone does not edit (including nested tasks, attachments and comments).
    func payload(original: [String: Any]?, account: String, me: String) throws -> Data {
        var task: [String: Any]
        if let version {
            guard let original, original["id"] as? String == id, original["owner"] as? String == me,
                  original["editVersion"] as? String == version, !version.isEmpty else {
                throw APIError.server("待办已在其他设备更新，请保留草稿并核对最新内容")
            }
            task = original
        } else {
            task = ["id": id, "project": "", "owner": me, "pr": "P2", "workItemType": "task"]
            for key in ["parts","steps","subs","files","docs","linkTasks","comments","custom","activity","images","pdcaCycles","hostedPages"] {
                task[key] = [Any]()
            }
        }
        task["title"] = title.trimmed
        task["desc"] = desc
        task["due"] = due
        task["status"] = status
        return try JSONSerialization.data(withJSONObject: ["accountId": account, "task": task], options: .sortedKeys)
    }
}

extension APIClient {
    func myTodos(_ me: String) async throws -> [PhoneTodo] {
        async let rows: [PhoneTodo] = get("/api/tasks")
        async let visibility: [String:String] = get("/api/preferences/smart-list/items")
        let (tasks, prefs) = try await (rows, visibility)
        return tasks.filter {
            $0.owner == me && $0.status != "已放弃" && $0.workItemType != "note" && prefs[$0.project ?? ""] != "0"
        }
    }
}
