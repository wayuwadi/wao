import Foundation

enum TodoPriority: String, CaseIterable, Codable, Equatable, Hashable, Identifiable {
    case p0 = "P0"
    case p1 = "P1"
    case p2 = "P2"
    case p3 = "P3"

    var id: String { rawValue }

    static func from(_ raw: String?) -> TodoPriority {
        switch raw?.uppercased() {
        case "P0": return .p0
        case "P1": return .p1
        case "P2": return .p2
        default: return .p3
        }
    }

    var sortRank: Int {
        switch self {
        case .p0: return 0
        case .p1: return 1
        case .p2: return 2
        case .p3: return 3
        }
    }

    var quadrantRoman: String {
        switch self {
        case .p0: return "I"
        case .p1: return "II"
        case .p2: return "III"
        case .p3: return "IV"
        }
    }

    var quadrantTitle: String {
        switch self {
        case .p0: return "重要且紧急"
        case .p1: return "重要不紧急"
        case .p2: return "不重要紧急"
        case .p3: return "不重要不紧急"
        }
    }

    var shortLabel: String {
        switch self {
        case .p0: return "高 · 重要紧急"
        case .p1: return "中高 · 重要不紧急"
        case .p2: return "中 · 不重要紧急"
        case .p3: return "默认 · 不重要不紧急"
        }
    }

    var compactBadge: String {
        switch self {
        case .p0: return "P0"
        case .p1: return "P1"
        case .p2: return "P2"
        case .p3: return "无"
        }
    }

    var emptyHint: String {
        switch self {
        case .p0: return "优先处理"
        case .p1: return "安排计划"
        case .p2: return "协调处理"
        case .p3: return "有空再做"
        }
    }

    var cycledNext: TodoPriority {
        switch self {
        case .p3: return .p0
        case .p0: return .p1
        case .p1: return .p2
        case .p2: return .p3
        }
    }
}

enum TodoSmartList: String, CaseIterable, Hashable, Identifiable {
    case today = "今天"
    case tomorrow = "明天"
    case next7Days = "最近 7 天"
    case inbox = "收集箱"
    case quadrant = "四象限"
    case all = "全部"
    case completed = "已完成"

    var id: String { rawValue }

    var symbol: String {
        switch self {
        case .today: return "sun.max.fill"
        case .tomorrow: return "sunrise.fill"
        case .next7Days: return "calendar"
        case .inbox: return "tray.fill"
        case .quadrant: return "square.grid.2x2.fill"
        case .all: return "tray.full.fill"
        case .completed: return "checkmark.circle.fill"
        }
    }
}

enum TodoListDestination: Equatable, Hashable {
    case smart(TodoSmartList)
    case project(id: String, name: String)

    var title: String {
        switch self {
        case .smart(let list): return list.rawValue
        case .project(_, let name): return name
        }
    }

    var isCompletedList: Bool {
        self == .smart(.completed)
    }

    var isQuadrantSmartList: Bool {
        self == .smart(.quadrant)
    }

    var supportsDisplayModeToggle: Bool {
        !isCompletedList
    }

    var defaultProjectId: String {
        if case .project(let id, _) = self { return id }
        return ""
    }

    func defaultDatePreset() -> TodoQuickDatePreset {
        switch self {
        case .smart(.today), .smart(.next7Days): return .today
        case .smart(.tomorrow): return .tomorrow
        case .smart(.inbox), .smart(.quadrant), .smart(.all), .smart(.completed), .project:
            return .none
        }
    }
}

enum TodoSortOrder: String, CaseIterable, Identifiable {
    case defaultOrder = "默认排序"
    case dueDate = "按截止日期"
    case priority = "按优先级"

    var id: String { rawValue }
}

enum TodoDisplayMode: String, Equatable {
    case list
    case quadrant
}

enum TodoSectionKind: Equatable {
    case overdue
    case today
    case tomorrow
    case date(String)
    case upcoming7Days
    case later
    case noDate
    case open
    case completed
}

struct TodoSection: Identifiable, Equatable {
    let id: String
    let kind: TodoSectionKind
    let title: String
    let tasks: [PhoneTodo]
    let defaultCollapsed: Bool
    let allowsPostponeToToday: Bool
}

struct TodoQuadrantBucket: Identifiable, Equatable {
    let priority: TodoPriority
    let tasks: [PhoneTodo]
    var id: String { priority.rawValue }
}

struct TodoDueBadge: Equatable {
    let text: String
    let isOverdue: Bool
    let isToday: Bool
}

struct TodoCommentBadge: Equatable {
    let count: Int
    let hasTodayComment: Bool

    var label: String {
        hasTodayComment ? "今日有评" : "\(count)"
    }
}

enum TodoQuickDatePreset: Equatable {
    case today
    case tomorrow
    case nextWeek
    case custom(String)
    case none

    func resolvedDay(now: Date = .now) -> String {
        switch self {
        case .today: return WorkDate.day(now)
        case .tomorrow: return WorkDate.day(now, offset: 1)
        case .nextWeek: return WorkDate.day(now, offset: 7)
        case .custom(let day): return String(day.prefix(10))
        case .none: return ""
        }
    }

    func label(now: Date = .now) -> String {
        let day = resolvedDay(now: now)
        switch self {
        case .none: return "日期"
        case .today: return "今天"
        case .tomorrow: return "明天"
        case .nextWeek: return "下周"
        case .custom:
            if day == WorkDate.day(now) { return "今天" }
            if day == WorkDate.day(now, offset: 1) { return "明天" }
            return day.isEmpty ? "日期" : WorkDate.monthDay(day)
        }
    }

    var hasDate: Bool {
        switch self {
        case .none: return false
        case .custom(let value): return !value.trimmed.isEmpty
        default: return true
        }
    }
}

struct TodoQuickAddDraft: Equatable {
    var title: String = ""
    var desc: String = ""
    var datePreset: TodoQuickDatePreset = .none
    var priority: TodoPriority = .p3
    var projectId: String = ""

    static func make(
        for destination: TodoListDestination,
        priority: TodoPriority? = nil,
        now: Date = .now
    ) -> TodoQuickAddDraft {
        _ = now
        return TodoQuickAddDraft(
            title: "",
            desc: "",
            datePreset: destination.defaultDatePreset(),
            priority: priority ?? .p3,
            projectId: destination.defaultProjectId
        )
    }

    /// Parses optional inline quick tokens (`!P0`..`!P3`, `@今天`/`@明天`/`@下周`/`@YYYY-MM-DD`, `#项目名`)
    /// while leaving normal natural-language titles untouched.
    static func parse(
        _ rawInput: String,
        base: TodoQuickAddDraft,
        projects: [TodoProject] = [],
        now: Date = .now
    ) -> TodoQuickAddDraft {
        var result = base
        let parts = rawInput.split(whereSeparator: { $0 == " " || $0 == "\t" }).map(String.init)
        var kept: [String] = []

        for token in parts {
            let upper = token.uppercased()
            if upper == "!P0" || upper == "！P0" || token == "!紧急" {
                result.priority = .p0
                continue
            }
            if upper == "!P1" || upper == "！P1" || token == "!重要" {
                result.priority = .p1
                continue
            }
            if upper == "!P2" || upper == "！P2" {
                result.priority = .p2
                continue
            }
            if upper == "!P3" || upper == "！P3" {
                result.priority = .p3
                continue
            }
            if token == "@今天" {
                result.datePreset = .today
                continue
            }
            if token == "@明天" {
                result.datePreset = .tomorrow
                continue
            }
            if token == "@下周" {
                result.datePreset = .nextWeek
                continue
            }
            if token.hasPrefix("@") {
                let candidate = String(token.dropFirst())
                if candidate.count == 10, WorkDate.date(candidate) != nil {
                    result.datePreset = .custom(candidate)
                    continue
                }
            }
            if token.hasPrefix("#"), token.count > 1 {
                let name = String(token.dropFirst())
                if name == "收集箱" {
                    result.projectId = ""
                    continue
                }
                if let match = projects.first(where: { $0.name.caseInsensitiveCompare(name) == .orderedSame }) {
                    result.projectId = match.id
                    continue
                }
            }
            kept.append(token)
        }

        let parsedTitle = kept.joined(separator: " ").trimmed
        result.title = parsedTitle.isEmpty ? rawInput.trimmed : parsedTitle
        return result
    }

    func toTodoDraft(now: Date = .now) -> TodoDraft {
        var draft = TodoDraft(
            due: datePreset.resolvedDay(now: now),
            pr: priority.rawValue,
            project: projectId
        )
        draft.title = title.trimmed
        draft.desc = desc.trimmed
        return draft
    }
}

enum TodoPresentation {
    static func isOverdue(_ task: PhoneTodo, now: Date) -> Bool {
        !task.done && !task.deadline.isEmpty && task.deadline < WorkDate.day(now)
    }

    static func effectiveDay(_ task: PhoneTodo) -> String {
        if !task.deadline.isEmpty { return String(task.deadline.prefix(10)) }
        if !task.schedule.isEmpty { return String(task.schedule.prefix(10)) }
        return ""
    }

    static func overdueTasks(in tasks: [PhoneTodo], now: Date) -> [PhoneTodo] {
        tasks.filter { isOverdue($0, now: now) }
    }

    static func postponeDraftsToToday(
        _ tasks: [PhoneTodo],
        pendingLookup: (String) -> TodoDraft? = { _ in nil },
        now: Date = .now
    ) -> [TodoDraft] {
        let today = WorkDate.day(now)
        return tasks.filter { isOverdue($0, now: now) }.map { row in
            var draft = pendingLookup(row.id) ?? TodoDraft(row)
            draft.due = today
            draft.operation = UUID().uuidString.lowercased()
            return draft
        }
    }

    static func matches(
        _ task: PhoneTodo,
        destination: TodoListDestination,
        query: String = "",
        now: Date
    ) -> Bool {
        let q = query.trimmed
        if !q.isEmpty {
            let hitTitle = task.title.localizedCaseInsensitiveContains(q)
            let hitDesc = task.desc?.localizedCaseInsensitiveContains(q) == true
            if !hitTitle && !hitDesc { return false }
        }

        let today = WorkDate.day(now)
        let tomorrow = WorkDate.day(now, offset: 1)
        let seventhDay = WorkDate.day(now, offset: 6)

        switch destination {
        case .smart(.today):
            if task.done { return task.completedAt?.hasPrefix(today) == true }
            return task.schedule == today || (!task.deadline.isEmpty && task.deadline <= today)
        case .smart(.tomorrow):
            if task.done { return task.completedAt?.hasPrefix(tomorrow) == true }
            return task.schedule == tomorrow || task.deadline == tomorrow
        case .smart(.next7Days):
            if task.done {
                guard let completed = task.completedAt, completed.count >= 10 else { return false }
                let day = String(completed.prefix(10))
                return day >= today && day <= seventhDay
            }
            if isOverdue(task, now: now) { return true }
            let day = effectiveDay(task)
            return !day.isEmpty && day >= today && day <= seventhDay
        case .smart(.inbox):
            return task.inbox
        case .smart(.quadrant):
            return true
        case .smart(.all):
            return true
        case .smart(.completed):
            return task.done
        case .project(let id, _):
            return task.projectId == id
        }
    }

    static func sort(_ tasks: [PhoneTodo], by order: TodoSortOrder, now: Date) -> [PhoneTodo] {
        switch order {
        case .defaultOrder:
            return tasks.sorted { lhs, rhs in
                let lOver = isOverdue(lhs, now: now)
                let rOver = isOverdue(rhs, now: now)
                if lOver != rOver { return lOver }

                let lDay = effectiveDay(lhs)
                let rDay = effectiveDay(rhs)
                if lDay.isEmpty != rDay.isEmpty { return !lDay.isEmpty }
                if lDay != rDay { return lDay < rDay }

                if lhs.priority.sortRank != rhs.priority.sortRank {
                    return lhs.priority.sortRank < rhs.priority.sortRank
                }
                return lhs.title.localizedStandardCompare(rhs.title) == .orderedAscending
            }
        case .dueDate:
            return tasks.sorted { lhs, rhs in
                let lDay = effectiveDay(lhs)
                let rDay = effectiveDay(rhs)
                if lDay.isEmpty != rDay.isEmpty { return !lDay.isEmpty }
                if lDay != rDay { return lDay < rDay }
                if lhs.priority.sortRank != rhs.priority.sortRank {
                    return lhs.priority.sortRank < rhs.priority.sortRank
                }
                return lhs.title.localizedStandardCompare(rhs.title) == .orderedAscending
            }
        case .priority:
            return tasks.sorted { lhs, rhs in
                if lhs.priority.sortRank != rhs.priority.sortRank {
                    return lhs.priority.sortRank < rhs.priority.sortRank
                }
                let lDay = effectiveDay(lhs)
                let rDay = effectiveDay(rhs)
                if lDay.isEmpty != rDay.isEmpty { return !lDay.isEmpty }
                if lDay != rDay { return lDay < rDay }
                return lhs.title.localizedStandardCompare(rhs.title) == .orderedAscending
            }
        }
    }

    static func sections(
        tasks: [PhoneTodo],
        destination: TodoListDestination,
        sortOrder: TodoSortOrder = .defaultOrder,
        showCompleted: Bool = true,
        query: String = "",
        now: Date = .now
    ) -> [TodoSection] {
        let matched = tasks.filter { matches($0, destination: destination, query: query, now: now) }
        let today = WorkDate.day(now)
        let tomorrow = WorkDate.day(now, offset: 1)
        let seventhDay = WorkDate.day(now, offset: 6)

        if destination.isCompletedList {
            let doneSorted = matched.filter(\.done).sorted {
                ($0.completedAt ?? "") > ($1.completedAt ?? "")
            }
            return completedHistorySections(doneSorted, now: now)
        }

        let open = matched.filter { !$0.done }
        let completed = matched.filter(\.done).sorted {
            ($0.completedAt ?? "") > ($1.completedAt ?? "")
        }

        var result: [TodoSection] = []

        switch destination {
        case .smart(.today):
            let overdue = sort(open.filter { isOverdue($0, now: now) }, by: sortOrder, now: now)
            let todayOpen = sort(open.filter { !isOverdue($0, now: now) }, by: sortOrder, now: now)
            if !overdue.isEmpty {
                result.append(TodoSection(
                    id: "overdue",
                    kind: .overdue,
                    title: "已过期",
                    tasks: overdue,
                    defaultCollapsed: false,
                    allowsPostponeToToday: true
                ))
            }
            if !todayOpen.isEmpty {
                result.append(TodoSection(
                    id: "today",
                    kind: .today,
                    title: "今天",
                    tasks: todayOpen,
                    defaultCollapsed: false,
                    allowsPostponeToToday: false
                ))
            }

        case .smart(.tomorrow):
            let sortedOpen = sort(open, by: sortOrder, now: now)
            if !sortedOpen.isEmpty {
                result.append(TodoSection(
                    id: "tomorrow",
                    kind: .tomorrow,
                    title: "明天 · \(WorkDate.monthDay(tomorrow))",
                    tasks: sortedOpen,
                    defaultCollapsed: false,
                    allowsPostponeToToday: false
                ))
            }

        case .smart(.next7Days):
            let overdue = sort(open.filter { isOverdue($0, now: now) }, by: sortOrder, now: now)
            if !overdue.isEmpty {
                result.append(TodoSection(
                    id: "overdue",
                    kind: .overdue,
                    title: "已过期",
                    tasks: overdue,
                    defaultCollapsed: false,
                    allowsPostponeToToday: true
                ))
            }
            let byDay = Dictionary(grouping: open.filter { !isOverdue($0, now: now) }) { effectiveDay($0) }
            for day in byDay.keys.sorted() where !day.isEmpty {
                let items = sort(byDay[day] ?? [], by: sortOrder, now: now)
                if !items.isEmpty {
                    result.append(TodoSection(
                        id: "day-\(day)",
                        kind: .date(day),
                        title: dateGroupTitle(day, now: now),
                        tasks: items,
                        defaultCollapsed: false,
                        allowsPostponeToToday: false
                    ))
                }
            }

        case .smart(.all), .smart(.quadrant):
            let overdue = sort(open.filter { isOverdue($0, now: now) }, by: sortOrder, now: now)
            let remaining = open.filter { !isOverdue($0, now: now) }
            let todayGroup = sort(remaining.filter { effectiveDay($0) == today }, by: sortOrder, now: now)
            let tomorrowGroup = sort(remaining.filter { effectiveDay($0) == tomorrow }, by: sortOrder, now: now)
            let next7Group = sort(remaining.filter {
                let d = effectiveDay($0)
                return !d.isEmpty && d > tomorrow && d <= seventhDay
            }, by: sortOrder, now: now)
            let laterGroup = sort(remaining.filter {
                let d = effectiveDay($0)
                return !d.isEmpty && d > seventhDay
            }, by: sortOrder, now: now)
            let noDateGroup = sort(remaining.filter { effectiveDay($0).isEmpty }, by: sortOrder, now: now)

            if !overdue.isEmpty {
                result.append(TodoSection(id: "overdue", kind: .overdue, title: "已过期", tasks: overdue, defaultCollapsed: false, allowsPostponeToToday: true))
            }
            if !todayGroup.isEmpty {
                result.append(TodoSection(id: "today", kind: .today, title: "今天", tasks: todayGroup, defaultCollapsed: false, allowsPostponeToToday: false))
            }
            if !tomorrowGroup.isEmpty {
                result.append(TodoSection(id: "tomorrow", kind: .tomorrow, title: "明天", tasks: tomorrowGroup, defaultCollapsed: false, allowsPostponeToToday: false))
            }
            if !next7Group.isEmpty {
                result.append(TodoSection(id: "next7", kind: .upcoming7Days, title: "最近 7 天", tasks: next7Group, defaultCollapsed: false, allowsPostponeToToday: false))
            }
            if !laterGroup.isEmpty {
                result.append(TodoSection(id: "later", kind: .later, title: "更晚", tasks: laterGroup, defaultCollapsed: false, allowsPostponeToToday: false))
            }
            if !noDateGroup.isEmpty {
                result.append(TodoSection(id: "nodate", kind: .noDate, title: "无日期", tasks: noDateGroup, defaultCollapsed: false, allowsPostponeToToday: false))
            }

        case .smart(.inbox), .project:
            let overdue = sort(open.filter { isOverdue($0, now: now) }, by: sortOrder, now: now)
            let regular = sort(open.filter { !isOverdue($0, now: now) }, by: sortOrder, now: now)
            if !overdue.isEmpty {
                result.append(TodoSection(id: "overdue", kind: .overdue, title: "已过期", tasks: overdue, defaultCollapsed: false, allowsPostponeToToday: true))
            }
            if !regular.isEmpty {
                result.append(TodoSection(id: "open", kind: .open, title: "待完成", tasks: regular, defaultCollapsed: false, allowsPostponeToToday: false))
            }

        case .smart(.completed):
            break
        }

        if showCompleted && !completed.isEmpty {
            result.append(TodoSection(
                id: "completed",
                kind: .completed,
                title: destination == .smart(.today) ? "今日完成" : "已完成",
                tasks: completed,
                defaultCollapsed: true,
                allowsPostponeToToday: false
            ))
        }

        return result
    }

    private static func completedHistorySections(_ doneTasks: [PhoneTodo], now: Date) -> [TodoSection] {
        guard !doneTasks.isEmpty else { return [] }
        let today = WorkDate.day(now)
        let yesterday = WorkDate.day(now, offset: -1)
        let todayItems = doneTasks.filter { $0.completedAt?.hasPrefix(today) == true }
        let yesterdayItems = doneTasks.filter { $0.completedAt?.hasPrefix(yesterday) == true }
        let earlierItems = doneTasks.filter {
            let day = String(($0.completedAt ?? "").prefix(10))
            return day != today && day != yesterday
        }
        var sections: [TodoSection] = []
        if !todayItems.isEmpty {
            sections.append(TodoSection(id: "done-today", kind: .completed, title: "今天完成", tasks: todayItems, defaultCollapsed: false, allowsPostponeToToday: false))
        }
        if !yesterdayItems.isEmpty {
            sections.append(TodoSection(id: "done-yesterday", kind: .completed, title: "昨天完成", tasks: yesterdayItems, defaultCollapsed: false, allowsPostponeToToday: false))
        }
        if !earlierItems.isEmpty {
            sections.append(TodoSection(id: "done-earlier", kind: .completed, title: "更早完成", tasks: earlierItems, defaultCollapsed: false, allowsPostponeToToday: false))
        }
        return sections
    }

    static func quadrantBuckets(
        tasks: [PhoneTodo],
        destination: TodoListDestination,
        sortOrder: TodoSortOrder = .defaultOrder,
        showCompleted: Bool = false,
        query: String = "",
        now: Date = .now
    ) -> [TodoQuadrantBucket] {
        let matched = tasks.filter { row in
            guard matches(row, destination: destination, query: query, now: now) else { return false }
            if !showCompleted && row.done { return false }
            return true
        }
        return TodoPriority.allCases.map { priority in
            let open = sort(matched.filter { !$0.done && $0.priority == priority }, by: sortOrder, now: now)
            let done = showCompleted
                ? matched.filter { $0.done && $0.priority == priority }.sorted { ($0.completedAt ?? "") > ($1.completedAt ?? "") }
                : []
            return TodoQuadrantBucket(priority: priority, tasks: open + done)
        }
    }

    static func smartListCounts(tasks: [PhoneTodo], now: Date = .now) -> [TodoSmartList: Int] {
        var counts: [TodoSmartList: Int] = [:]
        for list in TodoSmartList.allCases {
            if list == .completed {
                counts[list] = tasks.filter(\.done).count
            } else {
                counts[list] = tasks.filter { !$0.done && matches($0, destination: .smart(list), now: now) }.count
            }
        }
        return counts
    }

    static func projectCounts(tasks: [PhoneTodo]) -> [String: Int] {
        var counts: [String: Int] = [:]
        for task in tasks where !task.done && !task.projectId.isEmpty {
            counts[task.projectId, default: 0] += 1
        }
        return counts
    }

    static func openCount(tasks: [PhoneTodo], destination: TodoListDestination, now: Date = .now) -> Int {
        if destination.isCompletedList {
            return tasks.filter(\.done).count
        }
        return tasks.filter { !$0.done && matches($0, destination: destination, now: now) }.count
    }

    static func resolvedProjects(serverProjects: [TodoProject], tasks: [PhoneTodo]) -> [TodoProject] {
        var result = serverProjects
        let known = Set(serverProjects.map(\.id))
        let orphanIds = Set(tasks.map(\.projectId).filter { !$0.isEmpty && !known.contains($0) }).sorted()
        for id in orphanIds {
            result.append(TodoProject(id: id, name: id))
        }
        return result
    }

    static func dateGroupTitle(_ day: String, now: Date) -> String {
        let today = WorkDate.day(now)
        let tomorrow = WorkDate.day(now, offset: 1)
        let md = WorkDate.monthDay(day)
        if day == today { return "今天 · \(md)" }
        if day == tomorrow { return "明天 · \(md)" }
        let week = WorkDate.weekdayShort(day)
        return week.isEmpty ? md : "\(md) · \(week)"
    }

    static func dueBadge(for task: PhoneTodo, now: Date = .now) -> TodoDueBadge? {
        let due = String(task.deadline.prefix(10))
        guard !due.isEmpty else { return nil }
        let today = WorkDate.day(now)
        let tomorrow = WorkDate.day(now, offset: 1)
        let yesterday = WorkDate.day(now, offset: -1)
        let overdue = !task.done && due < today

        let label: String
        if due == today {
            label = "今天"
        } else if due == tomorrow {
            label = "明天"
        } else if due == yesterday {
            label = "昨天"
        } else {
            label = WorkDate.monthDay(due)
        }
        return TodoDueBadge(text: label, isOverdue: overdue, isToday: due == today)
    }

    static func scheduleLabel(for task: PhoneTodo, now: Date = .now) -> String? {
        if let startTime = WorkDate.timeOnly(task.startAt) {
            if let endTime = WorkDate.timeOnly(task.endAt) {
                return "\(startTime)-\(endTime)"
            }
            return startTime
        }
        if let period = task.schedulePeriod, !period.isEmpty {
            switch period {
            case "MORNING": return "上午"
            case "AFTERNOON": return "下午"
            case "EVENING": return "晚上"
            default: break
            }
        }
        let sched = task.schedule
        if !sched.isEmpty && sched != String(task.deadline.prefix(10)) {
            if sched == WorkDate.day(now) { return "今日执行" }
            if sched == WorkDate.day(now, offset: 1) { return "明日执行" }
            return "执行 \(WorkDate.monthDay(sched))"
        }
        return nil
    }

    static func subtaskProgress(for task: PhoneTodo) -> (done: Int, total: Int)? {
        let active = task.activeSubs
        guard !active.isEmpty else { return nil }
        return (active.filter(\.done).count, active.count)
    }

    static func commentBadge(for task: PhoneTodo, now: Date = .now) -> TodoCommentBadge? {
        guard let comments = task.comments, !comments.isEmpty else { return nil }
        let today = WorkDate.day(now)
        let hasToday = comments.contains { ($0.time ?? "").hasPrefix(today) }
        return TodoCommentBadge(count: comments.count, hasTodayComment: hasToday)
    }
}
