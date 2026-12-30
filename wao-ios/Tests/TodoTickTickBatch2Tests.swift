#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

struct TodoTickTickBatch2Tests {
    private let fixedNow = WorkDate.date("2026-12-30T10:00")! // Wednesday 2026-12-30

    private func makeTask(
        id: String,
        title: String,
        status: String = "待办",
        project: String = "",
        due: String? = "2026-12-30",
        pr: String? = "P2",
        completedAt: String? = nil,
        parentTaskId: String? = nil,
        editVersion: String? = "v1"
    ) -> PhoneTodo {
        PhoneTodo(
            id: id,
            title: title,
            status: status,
            owner: "demo",
            project: project,
            due: due,
            start: nil,
            startAt: nil,
            endAt: nil,
            desc: nil,
            completedAt: completedAt ?? (status == "已完成" ? "2026-12-30T09:00:00" : nil),
            workItemType: "task",
            editVersion: editVersion,
            pr: pr,
            subs: nil,
            comments: nil,
            schedulePeriod: nil,
            parentTaskId: parentTaskId
        )
    }

    // MARK: - 1. Quadrant Cross-Cell Drag-to-Change-Priority

    @Test func quadrantPriorityDragProducesIdempotentDraftAndRebuckets() {
        let p2Task = makeTask(id: "q1", title: "四象限拖拽测试", pr: "P2", editVersion: "v7")
        let draft1 = TodoPresentation.priorityChangeDraft(for: p2Task, to: .p0)
        let draft2 = TodoPresentation.priorityChangeDraft(for: p2Task, to: .p0)

        #expect(draft1.id == "q1")
        #expect(draft1.pr == "P0")
        #expect(draft1.version == "v7")
        #expect(draft1.operation != draft2.operation)

        // Verify quadrant re-bucketing reflects optimistic priority change
        let movedTask = makeTask(id: "q1", title: "四象限拖拽测试", pr: "P0", editVersion: "v7")
        let p3Task = makeTask(id: "q2", title: "日常任务", pr: "P3", editVersion: "v1")
        let buckets = TodoPresentation.quadrantBuckets(
            tasks: [movedTask, p3Task],
            destination: .smart(.quadrant),
            now: fixedNow
        )
        #expect(buckets.first(where: { $0.priority == .p0 })?.tasks.map(\.id) == ["q1"])
        #expect(buckets.first(where: { $0.priority == .p2 })?.tasks.isEmpty == true)
        #expect(buckets.first(where: { $0.priority == .p3 })?.tasks.map(\.id) == ["q2"])
    }

    // MARK: - 2. Multi-Select Batch Complete & 4s Undo Restore

    @Test func batchCompletePlanAndMultiSnapshotUndoRestoreAllTasks() {
        let t1 = makeTask(id: "b1", title: "批量任务一", status: "待办", due: "2026-12-30")
        let t2 = makeTask(id: "b2", title: "批量任务二", status: "进行中", due: "2026-12-31")
        let alreadyDone = makeTask(id: "b3", title: "已完成项", status: "已完成", due: "2026-12-30")

        let plan = TodoPresentation.batchCompletePlan([t1, t2, alreadyDone])
        #expect(plan.drafts.count == 2)
        #expect(plan.snapshots.count == 2)
        #expect(plan.drafts.allSatisfy { $0.status == "已完成" })
        #expect(plan.snapshots[0] == TodoUndoSnapshot(taskId: "b1", previousStatus: "待办"))
        #expect(plan.snapshots[1] == TodoUndoSnapshot(taskId: "b2", previousStatus: "进行中"))

        let banner = TodoUndoBanner(message: "已完成 2 项待办", snapshots: plan.snapshots)
        #expect(banner.duration == 4.0)
        #expect(banner.snapshots.count == 2)

        // Simulate restoring both completed tasks via undo banner
        let done1 = makeTask(id: "b1", title: "批量任务一", status: "已完成", due: "2026-12-30")
        let done2 = makeTask(id: "b2", title: "批量任务二", status: "已完成", due: "2026-12-31")
        let restored1 = TodoPresentation.restoreDraft(for: done1, snapshot: banner.snapshots[0])
        let restored2 = TodoPresentation.restoreDraft(for: done2, snapshot: banner.snapshots[1])

        #expect(restored1.status == "待办")
        #expect(restored1.due == "2026-12-30")
        #expect(restored2.status == "进行中")
        #expect(restored2.due == "2026-12-31")
    }

    // MARK: - 3. Manual Sort UserDefaults Persistence & Stable Fallbacks

    @Test func manualSortPersistsPerViewSectionAndHandlesNewAndCompletedTasks() throws {
        let suiteName = "wao.test.manualSort.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let store = TodoManualOrderStore(defaults: defaults)
        #expect(store.savedSortOrder() == .defaultOrder)
        store.setSortOrder(.manual)
        #expect(store.savedSortOrder() == .manual)

        let viewKey = TodoListDestination.smart(.today).manualOrderKey
        let reordered = try #require(
            store.reorder(
                movingId: "t3",
                targetId: "t1",
                currentIds: ["t1", "t2", "t3"],
                viewKey: viewKey,
                sectionId: "today"
            )
        )
        #expect(reordered == ["t3", "t1", "t2"])

        // Reload via a brand-new store instance sharing the same UserDefaults suite
        let reloadedStore = TodoManualOrderStore(defaults: defaults)
        #expect(reloadedStore.orderedIds(viewKey: viewKey, sectionId: "today") == ["t3", "t1", "t2"])
        // Isolated from other views/sections
        #expect(reloadedStore.orderedIds(viewKey: TodoListDestination.smart(.inbox).manualOrderKey, sectionId: "open").isEmpty)

        // Apply manual order with a brand-new unsaved task + completed tasks
        let tasks = [
            makeTask(id: "t1", title: "第一项", pr: "P0"),
            makeTask(id: "t2", title: "第二项", pr: "P1"),
            makeTask(id: "t3", title: "第三项", pr: "P3"),
            makeTask(id: "t-new", title: "刚新增未排过", pr: "P0"),
            makeTask(id: "t-done-early", title: "早完成", status: "已完成", completedAt: "2026-12-30T08:00:00"),
            makeTask(id: "t-done-late", title: "晚完成", status: "已完成", completedAt: "2026-12-30T11:00:00")
        ]
        let sorted = reloadedStore.applyManualOrder(to: tasks, viewKey: viewKey, sectionId: "today", now: fixedNow)
        #expect(sorted.map(\.id) == ["t3", "t1", "t2", "t-new", "t-done-late", "t-done-early"])

        // Verify TodoPresentation.sections respects manualOrderLookup
        let sections = TodoPresentation.sections(
            tasks: tasks,
            destination: .smart(.today),
            sortOrder: .manual,
            showCompleted: true,
            now: fixedNow,
            manualOrderLookup: { sectionId in
                reloadedStore.orderedIds(viewKey: viewKey, sectionId: sectionId)
            }
        )
        let todaySection = try #require(sections.first(where: { $0.id == "today" }))
        #expect(todaySection.tasks.map(\.id) == ["t3", "t1", "t2", "t-new"])
    }

    // MARK: - 4. Quick-Add Lightweight NLP Date & Priority Parsing

    @Test func quickAddNLPParsesDatesPrioritiesWithoutSwallowingWords() throws {
        // Relative dates + Chinese priority
        let res1 = TodoQuickAddNLP.parse("明天 下午找设计评审待办交互稿 高优", now: fixedNow)
        #expect(res1.dateMatch?.token == "明天")
        #expect(res1.dateMatch?.value == .tomorrow)
        #expect(res1.priorityMatch?.token == "高优")
        #expect(res1.priorityMatch?.value == .p0)
        #expect(res1.highlightRanges.count == 2)

        // 今晚 -> today, 中优 -> P2
        let res2 = TodoQuickAddNLP.parse("今晚核对发版清单 中优", now: fixedNow)
        #expect(res2.dateMatch?.token == "今晚")
        #expect(res2.dateMatch?.value == .today)
        #expect(res2.priorityMatch?.token == "中优")
        #expect(res2.priorityMatch?.value == .p2)

        // 后天 -> +2 days (2027-01-01), 低优 -> P3
        let res3 = TodoQuickAddNLP.parse("后天整理月度总结 低优", now: fixedNow)
        #expect(res3.dateMatch?.token == "后天")
        #expect(res3.dateMatch?.value.resolvedDay(now: fixedNow) == "2027-01-01")
        #expect(res3.priorityMatch?.value == .p3)

        // Weekday parsing: fixedNow is Wed 2026-12-30 -> 周五 is 2027-01-01, 周一 is 2027-01-04
        let resFri = TodoQuickAddNLP.parse("周五提交周报 P1", now: fixedNow)
        #expect(resFri.dateMatch?.token == "周五")
        #expect(resFri.dateMatch?.value.resolvedDay(now: fixedNow) == "2027-01-01")
        #expect(resFri.priorityMatch?.token == "P1")
        #expect(resFri.priorityMatch?.value == .p1)

        let resMon = TodoQuickAddNLP.parse("周一晨会对齐 p0", now: fixedNow)
        #expect(resMon.dateMatch?.token == "周一")
        #expect(resMon.dateMatch?.value.resolvedDay(now: fixedNow) == "2027-01-04")
        #expect(resMon.priorityMatch?.value == .p0)

        // Boundary safety: HTTP0 / P12 should NOT falsely trigger P0/P1
        let resBoundary = TodoQuickAddNLP.parse("排查 HTTP0 与 P12 证书问题", now: fixedNow)
        #expect(resBoundary.priorityMatch == nil)
        #expect(resBoundary.dateMatch == nil)
    }

    // MARK: - 5. Overdue Postpone to Today & Undo Restore

    @Test func overduePostponeMainTasksAndUndoRestoresOriginalDueDates() {
        let ovMain1 = makeTask(id: "ov1", title: "逾期主任务 1", due: "2026-12-28", pr: "P0")
        let ovChild1 = makeTask(id: "ov1-c", title: "逾期子任务", due: "2026-12-28", parentTaskId: "ov1")
        let ovMain2 = makeTask(id: "ov2", title: "逾期主任务 2", due: "2026-12-29", pr: "P1")
        let todayTask = makeTask(id: "td1", title: "今日正常任务", due: "2026-12-30", pr: "P2")

        let plan = TodoPresentation.postponeMainOverduePlan([ovMain1, ovChild1, ovMain2, todayTask], now: fixedNow)
        #expect(plan.drafts.map(\.id) == ["ov1", "ov2"])
        #expect(plan.drafts.allSatisfy { $0.due == "2026-12-30" })
        #expect(plan.snapshots == [
            TodoUndoSnapshot(taskId: "ov1", previousDue: "2026-12-28"),
            TodoUndoSnapshot(taskId: "ov2", previousDue: "2026-12-29")
        ])

        // Undo restores exact original due dates
        let postponed1 = makeTask(id: "ov1", title: "逾期主任务 1", due: "2026-12-30", pr: "P0")
        let postponed2 = makeTask(id: "ov2", title: "逾期主任务 2", due: "2026-12-30", pr: "P1")
        let restored1 = TodoPresentation.restoreDraft(for: postponed1, snapshot: plan.snapshots[0])
        let restored2 = TodoPresentation.restoreDraft(for: postponed2, snapshot: plan.snapshots[1])

        #expect(restored1.due == "2026-12-28")
        #expect(restored2.due == "2026-12-29")
    }
}
#endif
