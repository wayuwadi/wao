import Foundation

// MARK: - Batch 2: Manual Sort Persistence (UserDefaults, 0 Backend)

final class TodoManualOrderStore {
    static let defaultOrderStorageKey = "wao.todo.manualOrder.v1"
    static let defaultSortOrderKey = "wao.todo.sortOrder.v1"

    private let defaults: UserDefaults
    private let orderStorageKey: String
    private let sortOrderKey: String

    init(
        defaults: UserDefaults = .standard,
        orderStorageKey: String = TodoManualOrderStore.defaultOrderStorageKey,
        sortOrderKey: String = TodoManualOrderStore.defaultSortOrderKey
    ) {
        self.defaults = defaults
        self.orderStorageKey = orderStorageKey
        self.sortOrderKey = sortOrderKey
    }

    func savedSortOrder() -> TodoSortOrder {
        guard let raw = defaults.string(forKey: sortOrderKey),
              let parsed = TodoSortOrder(rawValue: raw) else {
            return .defaultOrder
        }
        return parsed
    }

    func setSortOrder(_ order: TodoSortOrder) {
        defaults.set(order.rawValue, forKey: sortOrderKey)
    }

    private func compositeKey(viewKey: String, sectionId: String) -> String {
        "\(viewKey)::\(sectionId)"
    }

    func orderedIds(viewKey: String, sectionId: String) -> [String] {
        let map = (defaults.dictionary(forKey: orderStorageKey) as? [String: [String]]) ?? [:]
        return map[compositeKey(viewKey: viewKey, sectionId: sectionId)] ?? []
    }

    func saveOrderedIds(_ ids: [String], viewKey: String, sectionId: String) {
        var map = (defaults.dictionary(forKey: orderStorageKey) as? [String: [String]]) ?? [:]
        // Deduplicate while preserving order
        var seen: Set<String> = []
        let deduped = ids.filter { seen.insert($0).inserted }
        map[compositeKey(viewKey: viewKey, sectionId: sectionId)] = deduped
        defaults.set(map, forKey: orderStorageKey)
    }

    /// Reorders `movingId` onto `targetId` within `currentIds` (same section top-level tasks)
    /// and persists the resulting order to UserDefaults.
    @discardableResult
    func reorder(
        movingId: String,
        targetId: String,
        currentIds: [String],
        viewKey: String,
        sectionId: String
    ) -> [String]? {
        guard movingId != targetId,
              let fromIdx = currentIds.firstIndex(of: movingId),
              let toIdx = currentIds.firstIndex(of: targetId) else {
            return nil
        }
        var updated = currentIds
        let item = updated.remove(at: fromIdx)
        updated.insert(item, at: toIdx)
        saveOrderedIds(updated, viewKey: viewKey, sectionId: sectionId)
        return updated
    }

    /// Applies manual order to a section's tasks:
    /// - Open tasks present in `savedIds` appear first in their exact saved order.
    /// - Newly added / unsaved open tasks fall back cleanly to `.defaultOrder` after saved open tasks.
    /// - Completed tasks always stay at the end ordered by `completedAt` descending.
    func applyManualOrder(
        to tasks: [PhoneTodo],
        viewKey: String,
        sectionId: String,
        now: Date = .now
    ) -> [PhoneTodo] {
        let savedIds = orderedIds(viewKey: viewKey, sectionId: sectionId)
        return Self.sortManually(tasks, savedIds: savedIds, now: now)
    }

    static func sortManually(
        _ tasks: [PhoneTodo],
        savedIds: [String],
        now: Date = .now
    ) -> [PhoneTodo] {
        let open = tasks.filter { !$0.done }
        let completed = tasks.filter(\.done).sorted { ($0.completedAt ?? "") > ($1.completedAt ?? "") }
        guard !savedIds.isEmpty else {
            return TodoPresentation.sort(open, by: .defaultOrder, now: now) + completed
        }
        var rank: [String: Int] = [:]
        for (idx, id) in savedIds.enumerated() where rank[id] == nil {
            rank[id] = idx
        }
        let knownOpen = open
            .filter { rank[$0.id] != nil }
            .sorted { (rank[$0.id] ?? Int.max) < (rank[$1.id] ?? Int.max) }
        let unknownOpen = TodoPresentation.sort(
            open.filter { rank[$0.id] == nil },
            by: .defaultOrder,
            now: now
        )
        return knownOpen + unknownOpen + completed
    }
}

// MARK: - Batch 2: Undo Snapshots (Single / Batch Complete / Overdue Defer)

struct TodoUndoSnapshot: Equatable {
    let taskId: String
    let previousStatus: String?
    let previousDue: String?

    init(taskId: String, previousStatus: String? = nil, previousDue: String? = nil) {
        self.taskId = taskId
        self.previousStatus = previousStatus
        self.previousDue = previousDue
    }
}

// MARK: - Batch 2: Quick-Add Lightweight NLP Parser

struct TodoNLPMatch<Value: Equatable>: Equatable {
    let token: String
    let range: Range<String.Index>
    let value: Value
    let displayLabel: String
}

struct TodoQuickAddNLPResult: Equatable {
    let dateMatch: TodoNLPMatch<TodoQuickDatePreset>?
    let priorityMatch: TodoNLPMatch<TodoPriority>?

    var hasAnyMatch: Bool {
        dateMatch != nil || priorityMatch != nil
    }

    var highlightRanges: [Range<String.Index>] {
        [dateMatch?.range, priorityMatch?.range]
            .compactMap { $0 }
            .sorted { $0.lowerBound < $1.lowerBound }
    }
}

enum TodoQuickAddNLP {
    private struct DateRule {
        let token: String
        let resolve: (Date) -> (preset: TodoQuickDatePreset, label: String)
    }

    /// Parses lightweight Chinese date & priority keywords in real time WITHOUT swallowing user words.
    /// Supports: 今天 / 明天 / 后天 / 今晚 / 周一..周日 / 星期一..星期日 / 高优 / 中优 / 低优 / P0..P3.
    static func parse(_ text: String, now: Date = .now) -> TodoQuickAddNLPResult {
        guard !text.isEmpty else {
            return TodoQuickAddNLPResult(dateMatch: nil, priorityMatch: nil)
        }
        let dateMatch = matchDate(in: text, now: now)
        let priorityMatch = matchPriority(in: text)
        return TodoQuickAddNLPResult(dateMatch: dateMatch, priorityMatch: priorityMatch)
    }

    private static func matchDate(in text: String, now: Date) -> TodoNLPMatch<TodoQuickDatePreset>? {
        let rules: [DateRule] = [
            DateRule(token: "今天") { _ in (.today, "今天") },
            DateRule(token: "今晚") { _ in (.today, "今天") },
            DateRule(token: "明天") { _ in (.tomorrow, "明天") },
            DateRule(token: "后天") { d in
                let day = WorkDate.day(d, offset: 2)
                return (.custom(day), "后天 · \(WorkDate.monthDay(day))")
            },
            DateRule(token: "周一") { d in weekdayPreset(targetWeekday: 2, token: "周一", now: d) },
            DateRule(token: "周二") { d in weekdayPreset(targetWeekday: 3, token: "周二", now: d) },
            DateRule(token: "周三") { d in weekdayPreset(targetWeekday: 4, token: "周三", now: d) },
            DateRule(token: "周四") { d in weekdayPreset(targetWeekday: 5, token: "周四", now: d) },
            DateRule(token: "周五") { d in weekdayPreset(targetWeekday: 6, token: "周五", now: d) },
            DateRule(token: "周六") { d in weekdayPreset(targetWeekday: 7, token: "周六", now: d) },
            DateRule(token: "周日") { d in weekdayPreset(targetWeekday: 1, token: "周日", now: d) },
            DateRule(token: "周天") { d in weekdayPreset(targetWeekday: 1, token: "周日", now: d) },
            DateRule(token: "星期一") { d in weekdayPreset(targetWeekday: 2, token: "周一", now: d) },
            DateRule(token: "星期二") { d in weekdayPreset(targetWeekday: 3, token: "周二", now: d) },
            DateRule(token: "星期三") { d in weekdayPreset(targetWeekday: 4, token: "周三", now: d) },
            DateRule(token: "星期四") { d in weekdayPreset(targetWeekday: 5, token: "周四", now: d) },
            DateRule(token: "星期五") { d in weekdayPreset(targetWeekday: 6, token: "周五", now: d) },
            DateRule(token: "星期六") { d in weekdayPreset(targetWeekday: 7, token: "周六", now: d) },
            DateRule(token: "星期日") { d in weekdayPreset(targetWeekday: 1, token: "周日", now: d) },
            DateRule(token: "星期天") { d in weekdayPreset(targetWeekday: 1, token: "周日", now: d) }
        ]

        var earliest: TodoNLPMatch<TodoQuickDatePreset>?
        for rule in rules {
            if let range = text.range(of: rule.token) {
                if earliest == nil || range.lowerBound < earliest!.range.lowerBound {
                    let resolved = rule.resolve(now)
                    earliest = TodoNLPMatch(
                        token: rule.token,
                        range: range,
                        value: resolved.preset,
                        displayLabel: resolved.label
                    )
                }
            }
        }
        return earliest
    }

    private static func weekdayPreset(
        targetWeekday: Int,
        token: String,
        now: Date
    ) -> (preset: TodoQuickDatePreset, label: String) {
        let currentWeekday = WorkDate.calendar.component(.weekday, from: now)
        let delta = (targetWeekday - currentWeekday + 7) % 7
        let day = WorkDate.day(now, offset: delta)
        if delta == 0 {
            return (.today, "\(token) · 今天")
        }
        if delta == 1 {
            return (.tomorrow, "\(token) · 明天")
        }
        return (.custom(day), "\(token) · \(WorkDate.monthDay(day))")
    }

    private static func matchPriority(in text: String) -> TodoNLPMatch<TodoPriority>? {
        let chineseRules: [(String, TodoPriority, String)] = [
            ("高优", .p0, "高优 · P0"),
            ("中优", .p2, "中优 · P2"),
            ("低优", .p3, "低优 · P3")
        ]
        var earliest: TodoNLPMatch<TodoPriority>?

        for (token, priority, label) in chineseRules {
            if let range = text.range(of: token) {
                if earliest == nil || range.lowerBound < earliest!.range.lowerBound {
                    earliest = TodoNLPMatch(token: token, range: range, value: priority, displayLabel: label)
                }
            }
        }

        // Match standalone P0..P3 (case-insensitive, not part of a longer ASCII alphanumeric word)
        let asciiRules: [(String, TodoPriority, String)] = [
            ("P0", .p0, "P0 · 高优"),
            ("P1", .p1, "P1 · 中高"),
            ("P2", .p2, "P2 · 中优"),
            ("P3", .p3, "P3 · 低优")
        ]
        for (token, priority, label) in asciiRules {
            var searchStart = text.startIndex
            while searchStart < text.endIndex,
                  let range = text.range(of: token, options: [.caseInsensitive], range: searchStart..<text.endIndex) {
                let leftOK: Bool = {
                    guard range.lowerBound > text.startIndex else { return true }
                    let prev = text[text.index(before: range.lowerBound)]
                    return !(prev.isASCII && (prev.isLetter || prev.isNumber))
                }()
                let rightOK: Bool = {
                    guard range.upperBound < text.endIndex else { return true }
                    let next = text[range.upperBound]
                    return !(next.isASCII && (next.isLetter || next.isNumber))
                }()
                if leftOK && rightOK {
                    let matchedText = String(text[range])
                    if earliest == nil || range.lowerBound < earliest!.range.lowerBound {
                        earliest = TodoNLPMatch(token: matchedText, range: range, value: priority, displayLabel: label)
                    }
                    break
                }
                searchStart = range.upperBound
            }
        }

        return earliest
    }
}

// MARK: - Batch 2: Helper Extensions on TodoPresentation & TodoListDestination

extension TodoListDestination {
    var manualOrderKey: String {
        switch self {
        case .smart(let list): return "smart:\(list.rawValue)"
        case .project(let id, _): return "project:\(id)"
        }
    }
}

enum TodoOverduePostponeTarget: Equatable, Sendable {
    case today
    case tomorrow

    var label: String {
        switch self {
        case .today: return "今天"
        case .tomorrow: return "明天"
        }
    }

    func targetDay(now: Date = .now) -> String {
        switch self {
        case .today: return WorkDate.day(now)
        case .tomorrow: return WorkDate.day(now, offset: 1)
        }
    }
}

extension TodoPresentation {
    /// Builds an idempotent draft to change a task's priority (used by quadrant drag-and-drop).
    static func priorityChangeDraft(
        for task: PhoneTodo,
        to priority: TodoPriority,
        pendingLookup: (String) -> TodoDraft? = { _ in nil }
    ) -> TodoDraft {
        var draft = pendingLookup(task.id) ?? TodoDraft(task)
        draft.pr = priority.rawValue
        draft.operation = UUID().uuidString.lowercased()
        return draft
    }

    /// Builds drafts + undo snapshots for postponing top-level overdue main tasks to `.today` or `.tomorrow`.
    static func postponeMainOverduePlan(
        _ tasks: [PhoneTodo],
        target: TodoOverduePostponeTarget = .today,
        pendingLookup: (String) -> TodoDraft? = { _ in nil },
        now: Date = .now
    ) -> (drafts: [TodoDraft], snapshots: [TodoUndoSnapshot]) {
        let overdue = tasks.filter { isOverdue($0, now: now) }
        let overdueIds = Set(overdue.map(\.id))
        // Only postpone top-level main tasks within the overdue set (skip nested child tasks whose parent is also overdue)
        let mainOverdue = overdue.filter { task in
            guard let pid = task.parentTaskId?.trimmed, !pid.isEmpty else { return true }
            return !overdueIds.contains(pid)
        }
        let targetDay = target.targetDay(now: now)
        var drafts: [TodoDraft] = []
        var snapshots: [TodoUndoSnapshot] = []
        for row in mainOverdue {
            let base = pendingLookup(row.id) ?? TodoDraft(row)
            snapshots.append(TodoUndoSnapshot(taskId: row.id, previousDue: base.due))
            var next = base
            next.due = targetDay
            next.operation = UUID().uuidString.lowercased()
            drafts.append(next)
        }
        return (drafts, snapshots)
    }

    /// Builds drafts + undo snapshots for batch-completing selected tasks.
    static func batchCompletePlan(
        _ tasks: [PhoneTodo],
        pendingLookup: (String) -> TodoDraft? = { _ in nil }
    ) -> (drafts: [TodoDraft], snapshots: [TodoUndoSnapshot]) {
        let openTasks = tasks.filter { !$0.done }
        var drafts: [TodoDraft] = []
        var snapshots: [TodoUndoSnapshot] = []
        for row in openTasks {
            let base = pendingLookup(row.id) ?? TodoDraft(row)
            snapshots.append(TodoUndoSnapshot(taskId: row.id, previousStatus: row.status))
            var next = base
            next.status = "已完成"
            next.operation = UUID().uuidString.lowercased()
            drafts.append(next)
        }
        return (drafts, snapshots)
    }

    /// Builds a restore draft from a `TodoUndoSnapshot` (restoring status and/or due date idempotently).
    static func restoreDraft(
        for task: PhoneTodo,
        snapshot: TodoUndoSnapshot,
        pendingLookup: (String) -> TodoDraft? = { _ in nil }
    ) -> TodoDraft {
        var draft = pendingLookup(task.id) ?? TodoDraft(task)
        if let prevStatus = snapshot.previousStatus {
            draft.status = prevStatus
        }
        if let prevDue = snapshot.previousDue {
            draft.due = prevDue
        }
        draft.operation = UUID().uuidString.lowercased()
        return draft
    }
}
