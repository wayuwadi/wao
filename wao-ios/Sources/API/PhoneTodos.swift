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
        let trimmed = value.trimmed
        guard !trimmed.isEmpty else { return nil }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = zone
        formatter.dateFormat = trimmed.count > 10 ? "yyyy-MM-dd'T'HH:mm" : "yyyy-MM-dd"
        return formatter.date(from: String(trimmed.prefix(16)))
    }

    static func time(_ date: Date) -> String {
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        return day(date) + String(format: "T%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }

    static func timeOnly(_ iso: String?) -> String? {
        guard let raw = iso?.trimmed, raw.count >= 16 else { return nil }
        let idx = raw.index(raw.startIndex, offsetBy: 11)
        let end = raw.index(raw.startIndex, offsetBy: 16)
        let value = String(raw[idx..<end])
        return value.contains(":") ? value : nil
    }

    static func monthDay(_ dayString: String) -> String {
        let parts = dayString.prefix(10).split(separator: "-")
        guard parts.count == 3, let m = Int(parts[1]), let d = Int(parts[2]) else { return dayString }
        return "\(m)月\(d)日"
    }

    static func weekdayShort(_ dayString: String) -> String {
        guard let d = date(String(dayString.prefix(10))) else { return "" }
        switch calendar.component(.weekday, from: d) {
        case 1: return "周日"
        case 2: return "周一"
        case 3: return "周二"
        case 4: return "周三"
        case 5: return "周四"
        case 6: return "周五"
        case 7: return "周六"
        default: return ""
        }
    }

    static func commentTimeLabel(_ raw: String?, now: Date = .now) -> String {
        guard let raw = raw?.trimmed, !raw.isEmpty else { return "" }
        let dayPart = String(raw.prefix(10))
        let clock = timeOnly(raw) ?? ""
        if dayPart == day(now) {
            return clock.isEmpty ? "今天" : "今天 \(clock)"
        }
        if dayPart == day(now, offset: -1) {
            return clock.isEmpty ? "昨天" : "昨天 \(clock)"
        }
        if dayPart.count == 10 {
            let md = monthDay(dayPart)
            return clock.isEmpty ? md : "\(md) \(clock)"
        }
        return raw
    }
}

struct TodoSubtask: Codable, Equatable, Identifiable {
    let localId: String
    var serverId: String?
    var text: String
    var done: Bool
    var status: String?
    var pr: String?
    var due: String?
    var parentId: String?

    var id: String { serverId ?? localId }

    private enum CodingKeys: String, CodingKey {
        case serverId = "id"
        case text, done, status, pr, due, parentId
    }

    init(id: String? = "s" + String(String.requestID.prefix(14)),
         text: String,
         done: Bool = false,
         status: String? = nil,
         pr: String? = "P2",
         due: String? = nil,
         parentId: String? = nil) {
        self.serverId = id
        self.localId = id ?? ("local-" + String(String.requestID.prefix(12)))
        self.text = text
        self.done = done
        self.status = status
        self.pr = pr
        self.due = due
        self.parentId = parentId
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let decodedId = try container.decodeIfPresent(String.self, forKey: .serverId)
        let decodedText = try container.decodeIfPresent(String.self, forKey: .text) ?? ""
        self.serverId = decodedId
        self.localId = decodedId ?? ("legacy-" + String(String.requestID.prefix(10)))
        self.text = decodedText
        self.done = try container.decodeIfPresent(Bool.self, forKey: .done) ?? false
        self.status = try container.decodeIfPresent(String.self, forKey: .status)
        self.pr = try container.decodeIfPresent(String.self, forKey: .pr)
        self.due = try container.decodeIfPresent(String.self, forKey: .due)
        self.parentId = try container.decodeIfPresent(String.self, forKey: .parentId)
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(serverId, forKey: .serverId)
        try container.encode(text, forKey: .text)
        try container.encode(done, forKey: .done)
        try container.encodeIfPresent(status, forKey: .status)
        try container.encodeIfPresent(pr, forKey: .pr)
        try container.encodeIfPresent(due, forKey: .due)
        try container.encodeIfPresent(parentId, forKey: .parentId)
    }

    static func == (lhs: TodoSubtask, rhs: TodoSubtask) -> Bool {
        lhs.serverId == rhs.serverId && lhs.text == rhs.text && lhs.done == rhs.done &&
        lhs.status == rhs.status && lhs.pr == rhs.pr && lhs.due == rhs.due &&
        lhs.parentId == rhs.parentId
    }
}

struct TodoComment: Codable, Equatable, Identifiable {
    let localId: String
    let serverId: String?
    let who: String?
    let time: String?
    let text: String

    var id: String { serverId ?? localId }

    private enum CodingKeys: String, CodingKey {
        case serverId = "id"
        case who, time, text
    }

    init(id: String? = nil, who: String? = nil, time: String? = nil, text: String) {
        self.serverId = id
        self.localId = id ?? ("comment-" + String(String.requestID.prefix(10)))
        self.who = who
        self.time = time
        self.text = text
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let decodedId = try container.decodeIfPresent(String.self, forKey: .serverId)
        let decodedWho = try container.decodeIfPresent(String.self, forKey: .who)
        let decodedTime = try container.decodeIfPresent(String.self, forKey: .time)
        let decodedText = try container.decodeIfPresent(String.self, forKey: .text) ?? ""
        self.serverId = decodedId
        self.localId = decodedId ?? ("comment-" + (decodedWho ?? "") + "-" + (decodedTime ?? "") + "-" + String(decodedText.prefix(16)))
        self.who = decodedWho
        self.time = decodedTime
        self.text = decodedText
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(serverId, forKey: .serverId)
        try container.encodeIfPresent(who, forKey: .who)
        try container.encodeIfPresent(time, forKey: .time)
        try container.encode(text, forKey: .text)
    }

    static func == (lhs: TodoComment, rhs: TodoComment) -> Bool {
        lhs.serverId == rhs.serverId && lhs.who == rhs.who && lhs.time == rhs.time && lhs.text == rhs.text
    }
}

struct TodoProject: Codable, Equatable, Identifiable, Hashable {
    let id: String
    let name: String
    let area: String?
    let status: String?
    let icon: String?
    let progress: Int?

    init(id: String, name: String, area: String? = nil, status: String? = nil, icon: String? = nil, progress: Int? = nil) {
        self.id = id
        self.name = name
        self.area = area
        self.status = status
        self.icon = icon
        self.progress = progress
    }
}

struct PhoneTodo: Codable, Equatable, Identifiable {
    let id, title, status: String
    let owner, project, due, start, startAt, endAt, desc, completedAt, workItemType, editVersion: String?
    let pr: String?
    let subs: [TodoSubtask]?
    let comments: [TodoComment]?
    let schedulePeriod: String?
    let createdAt: String?
    let updatedAt: String?
    let parentTaskId: String?
    let sharedMembers: [String]?

    init(
        id: String,
        title: String,
        status: String,
        owner: String?,
        project: String?,
        due: String?,
        start: String?,
        startAt: String?,
        endAt: String?,
        desc: String?,
        completedAt: String?,
        workItemType: String?,
        editVersion: String?,
        pr: String? = nil,
        subs: [TodoSubtask]? = nil,
        comments: [TodoComment]? = nil,
        schedulePeriod: String? = nil,
        createdAt: String? = nil,
        updatedAt: String? = nil,
        parentTaskId: String? = nil,
        sharedMembers: [String]? = nil
    ) {
        self.id = id
        self.title = title
        self.status = status
        self.owner = owner
        self.project = project
        self.due = due
        self.start = start
        self.startAt = startAt
        self.endAt = endAt
        self.desc = desc
        self.completedAt = completedAt
        self.workItemType = workItemType
        self.editVersion = editVersion
        self.pr = pr
        self.subs = subs
        self.comments = comments
        self.schedulePeriod = schedulePeriod
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.parentTaskId = parentTaskId
        self.sharedMembers = sharedMembers
    }

    var done: Bool { status == "已完成" }
    var schedule: String { String((startAt.flatMap { $0.isEmpty ? nil : $0 } ?? start ?? "").prefix(10)) }
    var deadline: String { due ?? "" }
    var inbox: Bool { (project ?? "").isEmpty }
    var projectId: String { project ?? "" }
    var priority: TodoPriority { TodoPriority.from(pr) }
    var activeSubs: [TodoSubtask] { (subs ?? []).filter { $0.status != "已放弃" } }
    var commentCount: Int { comments?.count ?? 0 }

    func isSharedWith(_ member: String) -> Bool {
        inbox && (sharedMembers?.contains(member) ?? false)
    }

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
    var sourceSeqs: [Int]? = nil
    var pr: String?
    var project: String?
    var start: String?
    var startAt: String?
    var endAt: String?
    var subs: [TodoSubtask]?
    var subsModified = false
    var scheduleModified = false

    private enum CodingKeys: String, CodingKey {
        case id, operation, version, title, desc, due, status, sourceRoom, sourceSeq, sourceSeqs
        case pr, project, start, startAt, endAt, subs, subsModified, scheduleModified
    }

    init(due: String, pr: String? = nil, project: String? = nil) {
        self.due = due
        self.pr = pr
        self.project = project
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decodeIfPresent(String.self, forKey: .id) ?? ("t" + String(String.requestID.prefix(30)))
        operation = try container.decodeIfPresent(String.self, forKey: .operation) ?? UUID().uuidString.lowercased()
        version = try container.decodeIfPresent(String.self, forKey: .version)
        title = try container.decodeIfPresent(String.self, forKey: .title) ?? ""
        desc = try container.decodeIfPresent(String.self, forKey: .desc) ?? ""
        due = try container.decodeIfPresent(String.self, forKey: .due) ?? ""
        status = try container.decodeIfPresent(String.self, forKey: .status) ?? "待办"
        sourceRoom = try container.decodeIfPresent(String.self, forKey: .sourceRoom)
        sourceSeq = try container.decodeIfPresent(Int.self, forKey: .sourceSeq)
        sourceSeqs = try container.decodeIfPresent([Int].self, forKey: .sourceSeqs)
        pr = try container.decodeIfPresent(String.self, forKey: .pr)
        project = try container.decodeIfPresent(String.self, forKey: .project)
        start = try container.decodeIfPresent(String.self, forKey: .start)
        startAt = try container.decodeIfPresent(String.self, forKey: .startAt)
        endAt = try container.decodeIfPresent(String.self, forKey: .endAt)
        subs = try container.decodeIfPresent([TodoSubtask].self, forKey: .subs)
        subsModified = try container.decodeIfPresent(Bool.self, forKey: .subsModified) ?? false
        scheduleModified = try container.decodeIfPresent(Bool.self, forKey: .scheduleModified) ?? false
    }

    var resolvedSourceSeqs: [Int] {
        if let list = sourceSeqs {
            let valid = Array(Set(list.filter { $0 > 0 })).sorted()
            if !valid.isEmpty { return valid }
        }
        if let single = sourceSeq, single > 0 { return [single] }
        return []
    }

    static func fromMessage(
        _ message: Message,
        room: String? = nil,
        roomTitle: String? = nil,
        attachments: [Attachment] = [],
        imageUrls: [String: String] = [:]
    ) -> TodoDraft {
        var draft = TodoDraft(due: "")
        if let room, !room.isEmpty {
            let built = ChatConversionPayload.buildTodo(
                messages: [message],
                room: room,
                roomTitle: roomTitle,
                filesBySeq: [message.seq: attachments],
                imageUrls: imageUrls
            )
            draft.title = built.title
            draft.desc = built.desc
        } else {
            let bodyLine = ChatRichMedia.cleanTitleLine(for: message)
            if !bodyLine.isEmpty {
                draft.title = String(bodyLine.prefix(80))
            } else if let name = message.fileName?.trimmed, !name.isEmpty,
                      !ChatConversionPayload.isGenericImageFileName(name) {
                draft.title = String(name.prefix(80))
            } else {
                draft.title = "图片待办"
            }
            let cleanBody = message.hasInlineAttachments
                ? ChatRichMedia.stripImagePlaceholders(message.body)
                : message.body
            draft.desc = [message.author + " · " + message.createdAt, cleanBody]
                .filter { !$0.trimmed.isEmpty }.joined(separator: "\n\n")
        }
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
        pr = row.pr
        project = row.project
        start = row.start
        startAt = row.startAt
        endAt = row.endAt
        subs = row.subs
        subsModified = false
        scheduleModified = false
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
            let isOwner = original?["owner"] as? String == me
            let isSharedInbox = ((original?["project"] as? String) ?? "").isEmpty
                && ((original?["sharedMembers"] as? [String])?.contains(me) ?? false)
            guard let original, original["id"] as? String == id, isOwner || isSharedInbox,
                  original["editVersion"] as? String == version, !version.isEmpty else {
                throw APIError.server("待办已在其他设备更新，请保留草稿并核对最新内容")
            }
            task = original
        } else {
            task = [
                "id": id,
                "project": project ?? "",
                "owner": me,
                "pr": pr ?? "P3",
                "workItemType": "task"
            ]
            for key in ["parts","steps","subs","files","docs","linkTasks","comments","custom","activity","images","pdcaCycles","hostedPages"] {
                task[key] = [Any]()
            }
            if let room = sourceRoom?.trimmed, !room.isEmpty {
                task["sourceConversation"] = [
                    "roomId": room,
                    "seqs": resolvedSourceSeqs
                ]
            }
        }
        task["title"] = title.trimmed
        task["desc"] = desc
        task["due"] = due
        task["status"] = status
        if let pr, !pr.isEmpty {
            task["pr"] = pr
        }
        if let project {
            task["project"] = project
        }
        if scheduleModified || version == nil {
            if let start, !start.isEmpty {
                task["start"] = start
            } else if scheduleModified {
                task["start"] = ""
            }
            if let startAt, !startAt.isEmpty {
                task["startAt"] = startAt
                task["schedulePeriod"] = NSNull()
            } else if scheduleModified {
                task["startAt"] = NSNull()
                task["schedulePeriod"] = NSNull()
            }
            if let endAt, !endAt.isEmpty {
                task["endAt"] = endAt
            } else if scheduleModified {
                task["endAt"] = NSNull()
            }
        }
        if subsModified, let editedSubs = subs {
            let existingRaw = (original?["subs"] as? [[String: Any]]) ?? []
            var rawById: [String: [String: Any]] = [:]
            for item in existingRaw {
                if let sid = item["id"] as? String, !sid.isEmpty {
                    rawById[sid] = item
                }
            }
            var merged: [[String: Any]] = []
            for sub in editedSubs {
                let text = sub.text.trimmed
                guard !text.isEmpty else { continue }
                if let sid = sub.serverId, var base = rawById[sid] {
                    base["text"] = text
                    base["done"] = sub.done
                    merged.append(base)
                } else {
                    var item: [String: Any] = [
                        "id": sub.serverId ?? ("s" + String(String.requestID.prefix(14))),
                        "text": text,
                        "done": sub.done,
                        "pr": sub.pr ?? "P2"
                    ]
                    if let parentId = sub.parentId, !parentId.isEmpty {
                        item["parentId"] = parentId
                    }
                    if let due = sub.due, !due.isEmpty {
                        item["due"] = due
                    }
                    merged.append(item)
                }
            }
            task["subs"] = merged
        }
        return try JSONSerialization.data(withJSONObject: ["accountId": account, "task": task], options: .sortedKeys)
    }
}

struct TaskSourceMessage: Codable, Equatable {
    let accessible: Bool
    let roomId: String?
    let seq: Int?
    let roomTitle: String?
    let snippet: String?
    let reason: String?
}

struct ReorderSubtasksRequest: Encodable, Equatable {
    let parentSubId: String?
    let orderedIds: [String]
}

struct ReorderChildTasksRequest: Encodable, Equatable {
    let orderedIds: [String]
}

extension APIClient {
    func myTodos(_ me: String) async throws -> [PhoneTodo] {
        async let rows: [PhoneTodo] = get("/api/tasks")
        async let visibility: [String: String] = get("/api/preferences/smart-list/items")
        let (tasks, prefs) = try await (rows, visibility)
        return tasks.filter {
            ($0.owner == me || $0.isSharedWith(me)) && $0.status != "已放弃" && $0.workItemType != "note" && prefs[$0.project ?? ""] != "0"
        }
    }

    func todoProjects() async throws -> [TodoProject] {
        async let projects: [TodoProject] = get("/api/projects")
        async let visibility: [String: String] = get("/api/preferences/smart-list/items")
        let (list, prefs) = try await (projects, visibility)
        return list.filter { prefs[$0.id] != "0" && $0.status != "已搁置" }
    }

    func todoDetail(_ id: String) async throws -> PhoneTodo {
        try await get("/api/tasks/" + id)
    }

    func taskSourceMessage(_ id: String) async throws -> TaskSourceMessage? {
        try await getOptional("/api/tasks/\(id)/source-message", as: TaskSourceMessage.self)
    }

    func reorderSubtasks(_ id: String, parentSubId: String?, orderedIds: [String]) async throws -> PhoneTodo {
        try await send(
            "/api/tasks/\(id)/subs/order",
            method: .put,
            body: ReorderSubtasksRequest(parentSubId: parentSubId, orderedIds: orderedIds),
            as: PhoneTodo.self
        )
    }

    func reorderChildTasks(_ id: String, orderedIds: [String]) async throws -> [PhoneTodo] {
        try await send(
            "/api/tasks/\(id)/children/order",
            method: .put,
            body: ReorderChildTasksRequest(orderedIds: orderedIds),
            as: [PhoneTodo].self
        )
    }

    func deleteTodo(_ id: String) async throws {
        _ = try await send("/api/tasks/" + id, method: .delete, as: EmptyResponse.self)
    }

    func addTodoComment(_ id: String, text: String) async throws -> TodoComment {
        struct Payload: Encodable { let text: String }
        let cleaned = text.trimmed
        guard !cleaned.isEmpty else { throw APIError.server("评论内容不能为空") }
        return try await send("/api/tasks/\(id)/comments", method: .post, body: Payload(text: cleaned), as: TodoComment.self)
    }
}
