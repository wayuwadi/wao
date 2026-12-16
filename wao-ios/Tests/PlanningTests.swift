#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

struct PlanningTests {
    @Test func todayTomorrowAndYearBoundary() throws {
        let now = try #require(WorkDate.date("2026-12-31T23:59:59"))
        #expect(PhoneTodo.Scope.tomorrow.due(now) == "2027-01-01")
        #expect(WorkDate.time(now.addingTimeInterval(60)) == "2027-01-01T00:00")
        let data = Data("""
        [
          {"id":"1","title":"逾期","status":"进行中","due":"2026-12-28"},
          {"id":"2","title":"已办","status":"已完成","completedAt":"2026-12-31T09:30:00"},
          {"id":"3","title":"旧事","status":"已完成","due":"2026-12-31","completedAt":"2026-12-30T09:30:00"},
          {"id":"4","title":"安排","status":"待办","startAt":"2027-01-01T10:00"},
          {"id":"5","title":"无日期","status":"待办","due":null}
        ]
        """.utf8)
        let tasks = try JSONDecoder().decode([PhoneTodo].self, from: data)
        #expect(tasks.filter { $0.matches(.today, now: now) }.map(\.id) == ["1","2"])
        #expect(tasks.filter { $0.matches(.tomorrow, now: now) }.map(\.id) == ["4"])
        let note = PhoneTodo.review(tasks, now: now)
        #expect(note.reviewDay == "2026-12-31")
        #expect(note.text.contains("今日完成（1）\n• 已办"))
        #expect(note.text.contains("明日计划（1）\n• 安排"))
        #expect(!note.text.contains("旧事"))
    }

    @Test func preserveUneditedFieldsAndRejectStaleSnapshot() throws {
        let original: [String: Any] = ["id":"example", "title":"原任务","status":"进行中","owner":"a",
                                       "comments":[["text":"讨论"]], "editVersion":"v1", "startAt":"2026-12-01T15:30"]
        let row = try JSONDecoder().decode(PhoneTodo.self, from: JSONSerialization.data(withJSONObject: original))
        var draft = TodoDraft(row)
        draft.due = "2026-12-17"
        let raw = try draft.payload(original: original, account: "one", me: "a")
        let body = try #require(JSONSerialization.jsonObject(with: raw) as? [String: Any])
        let task = try #require(body["task"] as? [String: Any])
        #expect(task["startAt"] as? String == "2026-12-01T15:30")
        #expect((task["comments"] as? [[String:String]])?.first?["text"] == "讨论")
        #expect(task["due"] as? String == draft.due)
        #expect(throws: APIError.self) { _ = try draft.payload(original: original, account: "two", me: "b") }
        draft.version = "stale"
        #expect(throws: APIError.self) { _ = try draft.payload(original: original, account: "one", me: "a") }
    }

    @Test func movedRepeatKeepsOccurrence() throws {
        let entry = AgendaEntry(title: "例会", start: "2026-12-18T09:00:00", end: "2026-12-18T10:00:00",
                                allDay: false, frequency: "WEEKLY")
        let item = AgendaItem(id: "series01", revision: 4, part: 2, occurrence: "2026-12-17", entry: entry)
        var draft = try AgendaDraft(item)
        let change = try draft.change()
        #expect(change.occurrence == "2026-12-17" && change.part == 2 && change.revision == 4)
        #expect(!change.future && change.entry?.start == "2026-12-18T09:00")
        #expect(try draft.change(delete: true).entry == nil)
        draft.allDay = true
        #expect(throws: APIError.self) { _ = try draft.change() }
        draft.end = draft.start.addingTimeInterval(86400)
        #expect(try draft.change().entry?.end == "2026-12-19T00:00")
    }

    @Test func draftTypesAndAccountsStaySeparate() throws {
        let root = URL.temporaryDirectory.appending(path: String.requestID)
        defer { try? FileManager.default.removeItem(at: root) }
        let me = Member(id: "someone", name: "测试", initial: "测", color: "", role: "")
        let store = DraftStore(profile: .init(accountId: "fixture", member: me), root: root)
        let other = DraftStore(profile: .init(accountId: "elsewhere", member: me), root: root)
        var draft = TodoDraft(due: "2026-12-17")
        try store.keep(draft)
        draft.title = "读书"
        try store.keep(draft)
        try store.keep(AgendaDraft(day: .now))
        #expect(try store.planning(TodoDraft.self) == [draft])
        #expect(try other.planning(TodoDraft.self).isEmpty)
        try store.keep(draft, discard: true)
        #expect(try store.planning(TodoDraft.self).isEmpty)
        #expect(try store.planning(AgendaDraft.self).count == 1)
        #expect(try store.notes().isEmpty)
        var review = PhoneTodo.review([], now: .now)
        review.title = "改过的标题"
        review.text += "保留心得"
        try store.store(review)
        #expect(try store.notes().first { $0.reviewDay == WorkDate.day() } == review)
        #expect(try other.notes().isEmpty)
    }
}
#endif
