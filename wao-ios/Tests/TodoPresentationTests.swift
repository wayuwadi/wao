#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

struct TodoPresentationTests {
    private func makeTask(
        id: String,
        title: String,
        status: String = "待办",
        project: String = "",
        due: String? = nil,
        start: String? = nil,
        startAt: String? = nil,
        endAt: String? = nil,
        desc: String? = nil,
        completedAt: String? = nil,
        pr: String? = "P3",
        subs: [TodoSubtask]? = nil,
        comments: [TodoComment]? = nil,
        schedulePeriod: String? = nil,
        editVersion: String? = "v1"
    ) -> PhoneTodo {
        PhoneTodo(
            id: id,
            title: title,
            status: status,
            owner: "demo",
            project: project,
            due: due,
            start: start,
            startAt: startAt,
            endAt: endAt,
            desc: desc,
            completedAt: completedAt,
            workItemType: "task",
            editVersion: editVersion,
            pr: pr,
            subs: subs,
            comments: comments,
            schedulePeriod: schedulePeriod
        )
    }

    private func fixedNow() throws -> Date {
        try #require(WorkDate.date("2026-12-19T10:00"))
    }

    @Test func smartListsAndProjectFilteringAndCounts() throws {
        let now = try fixedNow() // 2026-12-19
        let tasks = [
            makeTask(id: "overdue", title: "逾期账单", project: "p-life", due: "2026-12-17", pr: "P0"),
            makeTask(id: "today", title: "提交周报", project: "p-work", due: "2026-12-19", pr: "P1"),
            makeTask(id: "tomorrow", title: "买牛奶", project: "", due: "2026-12-20", pr: "P2"),
            makeTask(id: "day5", title: "准备演讲", project: "p-work", due: "2026-12-24", pr: "P1"),
            makeTask(id: "later", title: "年底复盘", project: "p-life", due: "2027-01-05", pr: "P3"),
            makeTask(id: "nodate", title: "收集箱灵感", project: "", due: nil, pr: "P3"),
            makeTask(id: "done-today", title: "晨跑", status: "已完成", project: "", due: "2026-12-19", completedAt: "2026-12-19T07:30:00"),
            makeTask(id: "done-old", title: "旧任务", status: "已完成", project: "p-work", due: "2026-12-10", completedAt: "2026-12-10T12:00:00")
        ]

        let counts = TodoPresentation.smartListCounts(tasks: tasks, now: now)
        #expect(counts[.today] == 2)      // overdue + today
        #expect(counts[.tomorrow] == 1)   // tomorrow
        #expect(counts[.next7Days] == 4)  // overdue + today + tomorrow + day5
        #expect(counts[.inbox] == 2)      // tomorrow + nodate
        #expect(counts[.all] == 6)        // all open
        #expect(counts[.quadrant] == 6)   // all open
        #expect(counts[.completed] == 2)  // done-today + done-old

        let pCounts = TodoPresentation.projectCounts(tasks: tasks)
        #expect(pCounts["p-work"] == 2)
        #expect(pCounts["p-life"] == 2)
        #expect(pCounts[""] == nil)

        // Project list filters strictly by project id and search matches title or desc.
        let workMatches = tasks.filter {
            TodoPresentation.matches($0, destination: .project(id: "p-work", name: "工作"), query: "周报", now: now)
        }
        #expect(workMatches.map(\.id) == ["today"])

        // Orphan project ids from tasks are preserved when server project list lacks them.
        let resolved = TodoPresentation.resolvedProjects(
            serverProjects: [TodoProject(id: "p-work", name: "工作")],
            tasks: tasks
        )
        #expect(resolved.map(\.id) == ["p-work", "p-life"])
    }

    @Test func overdueDetectionAndBatchPostponeToToday() throws {
        let now = try fixedNow() // 2026-12-19
        let tasks = [
            makeTask(id: "o1", title: "补交发票", project: "p-work", due: "2026-12-15", pr: "P0", editVersion: "v10"),
            makeTask(id: "o2", title: "回复邮件", project: "", due: "2026-12-18", pr: "P1", editVersion: "v11"),
            makeTask(id: "today", title: "今日任务", due: "2026-12-19", pr: "P2"),
            makeTask(id: "done-overdue", title: "已完成旧任务", status: "已完成", due: "2026-12-10", completedAt: "2026-12-11T08:00:00")
        ]

        let overdue = TodoPresentation.overdueTasks(in: tasks, now: now)
        #expect(overdue.map(\.id) == ["o1", "o2"])

        let drafts = TodoPresentation.postponeDraftsToToday(tasks, now: now)
        #expect(drafts.count == 2)
        #expect(drafts[0].id == "o1")
        #expect(drafts[0].due == "2026-12-19")
        #expect(drafts[0].pr == "P0")
        #expect(drafts[0].project == "p-work")
        #expect(drafts[0].version == "v10")
        #expect(drafts[1].id == "o2")
        #expect(drafts[1].due == "2026-12-19")
        #expect(drafts[0].operation != drafts[1].operation)
    }

    @Test func sectionsGroupProperlyAndCollapseCompletedByDefault() throws {
        let now = try fixedNow() // 2026-12-19
        let tasks = [
            makeTask(id: "o1", title: "逾期项", due: "2026-12-17", pr: "P1"),
            makeTask(id: "t1", title: "今天项", due: "2026-12-19", pr: "P2"),
            makeTask(id: "d1", title: "今日完成项", status: "已完成", due: "2026-12-19", completedAt: "2026-12-19T09:00:00"),
            makeTask(id: "d2", title: "昨天完成项", status: "已完成", due: "2026-12-18", completedAt: "2026-12-18T18:00:00")
        ]

        // Today view: overdue (postpone enabled), today, completed (collapsed by default).
        let todaySections = TodoPresentation.sections(
            tasks: tasks,
            destination: .smart(.today),
            sortOrder: .defaultOrder,
            showCompleted: true,
            now: now
        )
        #expect(todaySections.map(\.id) == ["overdue", "today", "completed"])
        #expect(todaySections[0].allowsPostponeToToday == true)
        #expect(todaySections[0].defaultCollapsed == false)
        #expect(todaySections[1].defaultCollapsed == false)
        #expect(todaySections[2].title == "今日完成")
        #expect(todaySections[2].defaultCollapsed == true)
        #expect(todaySections[2].tasks.map(\.id) == ["d1"])

        // Hiding completed removes the completed section completely.
        let openOnly = TodoPresentation.sections(
            tasks: tasks,
            destination: .smart(.today),
            sortOrder: .defaultOrder,
            showCompleted: false,
            now: now
        )
        #expect(openOnly.map(\.id) == ["overdue", "today"])

        // Dedicated Completed view expands history sections by default.
        let completedSections = TodoPresentation.sections(
            tasks: tasks,
            destination: .smart(.completed),
            sortOrder: .defaultOrder,
            showCompleted: true,
            now: now
        )
        #expect(completedSections.map(\.id) == ["done-today", "done-yesterday"])
        #expect(completedSections.allSatisfy { !$0.defaultCollapsed })
    }

    @Test func quadrantClassificationAndSortingRules() throws {
        let now = try fixedNow() // 2026-12-19
        let tasks = [
            makeTask(id: "a", title: "高优晚日期", due: "2026-12-25", pr: "P0"),
            makeTask(id: "b", title: "中优早日期", due: "2026-12-19", pr: "P2"),
            makeTask(id: "c", title: "重要不紧急", due: "2026-12-20", pr: "P1"),
            makeTask(id: "d", title: "无优先级兜底", due: nil, pr: nil),
            makeTask(id: "e", title: "已完成高优", status: "已完成", due: "2026-12-19", completedAt: "2026-12-19T08:00:00", pr: "P0")
        ]

        // Sorting by priority: P0 -> P1 -> P2 -> P3
        let openTasks = tasks.filter { !$0.done }
        #expect(TodoPresentation.sort(openTasks, by: .priority, now: now).map(\.id) == ["a", "c", "b", "d"])

        // Sorting by dueDate: earliest date first, no-date last
        #expect(TodoPresentation.sort(openTasks, by: .dueDate, now: now).map(\.id) == ["b", "c", "a", "d"])

        // Quadrant buckets group by priority, nil maps to P3, completed excluded unless requested.
        let openBuckets = TodoPresentation.quadrantBuckets(
            tasks: tasks,
            destination: .smart(.quadrant),
            sortOrder: .priority,
            showCompleted: false,
            now: now
        )
        #expect(openBuckets.count == 4)
        #expect(openBuckets[0].priority == .p0 && openBuckets[0].tasks.map(\.id) == ["a"])
        #expect(openBuckets[1].priority == .p1 && openBuckets[1].tasks.map(\.id) == ["c"])
        #expect(openBuckets[2].priority == .p2 && openBuckets[2].tasks.map(\.id) == ["b"])
        #expect(openBuckets[3].priority == .p3 && openBuckets[3].tasks.map(\.id) == ["d"])

        let withDoneBuckets = TodoPresentation.quadrantBuckets(
            tasks: tasks,
            destination: .smart(.quadrant),
            sortOrder: .priority,
            showCompleted: true,
            now: now
        )
        #expect(withDoneBuckets[0].tasks.map(\.id) == ["a", "e"])
    }

    @Test func quickAddDraftDefaultsParsingAndPayloadPreservation() throws {
        let now = try fixedNow() // 2026-12-19
        let projects = [TodoProject(id: "p-ios", name: "iOS客户端")]

        // Defaults inherit list context and quadrant priority.
        let tomorrowQuick = TodoQuickAddDraft.make(for: .smart(.tomorrow), now: now)
        #expect(tomorrowQuick.datePreset == .tomorrow)
        #expect(tomorrowQuick.datePreset.resolvedDay(now: now) == "2026-12-20")
        #expect(tomorrowQuick.projectId.isEmpty)
        #expect(tomorrowQuick.priority == .p3)

        let projectQuick = TodoQuickAddDraft.make(for: .project(id: "p-ios", name: "iOS客户端"), priority: .p0, now: now)
        #expect(projectQuick.projectId == "p-ios")
        #expect(projectQuick.priority == .p0)
        #expect(projectQuick.datePreset == .none)

        // Next week resolves to +7 days.
        #expect(TodoQuickDatePreset.nextWeek.resolvedDay(now: now) == "2026-12-26")

        // Inline token parsing extracts priority, date, and project while preserving clean title.
        let parsed = TodoQuickAddDraft.parse(
            "修复待办卡片排版 !P0 @明天 #iOS客户端",
            base: TodoQuickAddDraft.make(for: .smart(.inbox), now: now),
            projects: projects,
            now: now
        )
        #expect(parsed.title == "修复待办卡片排版")
        #expect(parsed.priority == .p0)
        #expect(parsed.datePreset == .tomorrow)
        #expect(parsed.projectId == "p-ios")

        // Normal Chinese sentence without explicit tokens stays completely intact.
        let plain = TodoQuickAddDraft.parse(
            "今天买牛奶和面包",
            base: TodoQuickAddDraft.make(for: .smart(.inbox), now: now),
            projects: projects,
            now: now
        )
        #expect(plain.title == "今天买牛奶和面包")
        #expect(plain.datePreset == .none)

        // Converting to TodoDraft and serializing preserves subtask metadata and schedule updates.
        let original: [String: Any] = [
            "id": "t100",
            "title": "旧任务",
            "status": "待办",
            "owner": "demo",
            "project": "p-ios",
            "pr": "P2",
            "editVersion": "v5",
            "subs": [
                ["id": "s1", "text": "子项一", "done": false, "docs": ["doc-keep"], "number": 1] as [String: Any]
            ],
            "comments": [["id": "c1", "who": "demo", "time": "2026-12-19T09:00:00", "text": "已有评论"]]
        ]
        let row = try JSONDecoder().decode(PhoneTodo.self, from: JSONSerialization.data(withJSONObject: original))
        var edit = TodoDraft(row)
        edit.pr = "P0"
        edit.subs = [
            TodoSubtask(id: "s1", text: "子项一", done: true),
            TodoSubtask(id: "s2", text: "新增子项", done: false)
        ]
        edit.subsModified = true
        edit.start = "2026-12-19"
        edit.startAt = "2026-12-19T14:00"
        edit.endAt = "2026-12-19T15:30"
        edit.scheduleModified = true

        let payloadData = try edit.payload(original: original, account: "acc", me: "demo")
        let body = try #require(JSONSerialization.jsonObject(with: payloadData) as? [String: Any])
        let taskObj = try #require(body["task"] as? [String: Any])
        #expect(taskObj["pr"] as? String == "P0")
        #expect(taskObj["startAt"] as? String == "2026-12-19T14:00")
        #expect(taskObj["endAt"] as? String == "2026-12-19T15:30")
        let savedSubs = try #require(taskObj["subs"] as? [[String: Any]])
        #expect(savedSubs.count == 2)
        #expect(savedSubs[0]["done"] as? Bool == true)
        #expect((savedSubs[0]["docs"] as? [String]) == ["doc-keep"])
        #expect(savedSubs[1]["text"] as? String == "新增子项")
        // Comments stay preserved on full task save.
        let savedComments = try #require(taskObj["comments"] as? [[String: Any]])
        #expect(savedComments.count == 1)
    }

    @Test func metadataBadgesFormatDueScheduleSubtasksAndComments() throws {
        let now = try fixedNow() // 2026-12-19
        let task = makeTask(
            id: "meta",
            title: "带元数据的任务",
            due: "2026-12-18",
            startAt: "2026-12-19T14:00",
            endAt: "2026-12-19T15:30",
            subs: [
                TodoSubtask(id: "s1", text: "一", done: true),
                TodoSubtask(id: "s2", text: "二", done: false),
                TodoSubtask(id: "s3", text: "放弃项", done: false, status: "已放弃")
            ],
            comments: [
                TodoComment(id: "c1", who: "peer", time: "2026-12-19T09:15:00", text: "刚更新了方案")
            ]
        )

        let due = try #require(TodoPresentation.dueBadge(for: task, now: now))
        #expect(due.text == "昨天")
        #expect(due.isOverdue == true)
        #expect(due.isToday == false)

        #expect(TodoPresentation.scheduleLabel(for: task, now: now) == "14:00-15:30")

        let sub = try #require(TodoPresentation.subtaskProgress(for: task))
        #expect(sub.done == 1 && sub.total == 2)

        let comment = try #require(TodoPresentation.commentBadge(for: task, now: now))
        #expect(comment.count == 1)
        #expect(comment.hasTodayComment == true)
        #expect(comment.label == "今日有评")
    }

    @Test func fixtureProjectsCommentAndDeleteRoundTrip() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FixtureProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))

        // Visible projects exclude hidden ones.
        let projects = try await api.todoProjects()
        #expect(projects.contains { $0.id == "p-read" && $0.name == "阅读计划" })
        #expect(!projects.contains { $0.id == "hidden" })

        // Create task -> add comment -> fetch detail -> delete task.
        var draft = TodoDraft(due: WorkDate.day(), pr: "P1", project: "p-read")
        draft.title = "测试评论与删除"
        let created = try await api.saveTodo(draft, account: "fixture", me: "demo")
        #expect(created.pr == "P1")
        #expect(created.projectId == "p-read")

        let comment = try await api.addTodoComment(created.id, text: "第一条测试评论")
        #expect(comment.text == "第一条测试评论")

        let detail = try await api.todoDetail(created.id)
        #expect(detail.comments?.contains { $0.text == "第一条测试评论" } == true)

        try await api.deleteTodo(created.id)
        let afterDelete = try await api.myTodos("demo")
        #expect(!afterDelete.contains { $0.id == created.id })
    }
}
#endif
