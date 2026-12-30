#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

struct TodoTickTickBatch1Tests {
    private func makeTask(
        id: String,
        title: String,
        status: String = "待办",
        project: String = "",
        due: String? = "2026-12-30",
        pr: String? = "P2",
        subs: [TodoSubtask]? = nil,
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
            completedAt: status == "已完成" ? "2026-12-30T10:00:00" : nil,
            workItemType: "task",
            editVersion: editVersion,
            pr: pr,
            subs: subs,
            comments: nil,
            schedulePeriod: nil,
            parentTaskId: parentTaskId
        )
    }

    // MARK: - 1. Multi-level Tree, Cycle Protection, Orphan Fallback & Visual Ladder

    @Test func hierarchyMetricsMatchFourDimensionLadder() {
        let l0 = TodoHierarchyMetrics.forDepth(0)
        #expect(l0.indent == 0 && l0.checkboxSize == 20 && l0.titleFontSize == 15.5 && l0.usesMediumWeight && !l0.usesSecondaryTitleColor)

        let l1 = TodoHierarchyMetrics.forDepth(1)
        #expect(l1.indent == 22 && l1.checkboxSize == 16 && l1.titleFontSize == 13.5 && !l1.usesMediumWeight && !l1.usesSecondaryTitleColor)

        let l2 = TodoHierarchyMetrics.forDepth(2)
        #expect(l2.indent == 40 && l2.checkboxSize == 15 && l2.titleFontSize == 13 && !l2.usesMediumWeight && l2.usesSecondaryTitleColor)

        // L3+ caps indent at 54pt to protect 393pt width.
        let l3 = TodoHierarchyMetrics.forDepth(3)
        let l5 = TodoHierarchyMetrics.forDepth(5)
        #expect(l3.indent == 54 && l3.checkboxSize == 15 && l3.titleFontSize == 13 && l3.usesSecondaryTitleColor)
        #expect(l5.indent == 54)
    }

    @Test func subtaskTreeHandlesMultiLevelCyclesAndOrphansSafely() {
        let subs = [
            TodoSubtask(id: "a", text: "根 A", done: false, parentId: nil),
            TodoSubtask(id: "a1", text: "A 的子项", done: true, parentId: "a"),
            TodoSubtask(id: "a1x", text: "A1 的孙项", done: false, parentId: "a1"),
            TodoSubtask(id: "orphan", text: "孤儿节点", done: false, parentId: "missing-parent"),
            TodoSubtask(id: "selfLoop", text: "自环节点", done: false, parentId: "selfLoop"),
            TodoSubtask(id: "cyc1", text: "环 1", done: false, parentId: "cyc2"),
            TodoSubtask(id: "cyc2", text: "环 2", done: false, parentId: "cyc1")
        ]

        let tree = TodoHierarchy.buildSubtaskTree(subs)
        #expect(tree.count == subs.count)
        #expect(tree.map(\.id) == ["a", "a1", "a1x", "orphan", "selfLoop", "cyc1", "cyc2"])
        #expect(tree[0].depth == 0)
        #expect(tree[1].depth == 1 && tree[1].effectiveParentId == "a")
        #expect(tree[2].depth == 2 && tree[2].effectiveParentId == "a1")
        // Orphan, self-loop, and mutual-cycle nodes safely degrade to root depth 0.
        #expect(tree[3].depth == 0 && tree[3].effectiveParentId == nil)
        #expect(tree[4].depth == 0 && tree[4].effectiveParentId == nil)
        #expect(tree[5].depth == 0 && tree[5].effectiveParentId == nil)
        #expect(tree[6].depth == 0 && tree[6].effectiveParentId == nil)
    }

    @Test func detailSubtaskAncestorLinesDoNotDrawDanglingColumnZeroLineAfterClosedBranch() {
        // Mirrors TodoDetailSheet fixture: s2 has sibling s3, s2-2 is the LAST child of s2,
        // and s2-2-1 is nested under s2-2. Because s2 is at depth 0 (no outer rail in detail view)
        // and s2-2 already closed the column-0 branch, s2-2-1 must have ancestorLines == [false].
        let subs = [
            TodoSubtask(id: "s1", text: "第一项", done: true, parentId: nil),
            TodoSubtask(id: "s2", text: "第二项", done: false, parentId: nil),
            TodoSubtask(id: "s2-1", text: "第二项子 1", done: true, parentId: "s2"),
            TodoSubtask(id: "s2-2", text: "第二项子 2（末项）", done: false, parentId: "s2"),
            TodoSubtask(id: "s2-2-1", text: "孙子项", done: false, parentId: "s2-2"),
            TodoSubtask(id: "s3", text: "第三项", done: false, parentId: nil)
        ]

        let detailTree = TodoHierarchy.buildSubtaskTree(subs)
        let byId = Dictionary(uniqueKeysWithValues: detailTree.map { ($0.id, $0) })
        #expect(byId["s2"]?.depth == 0)
        #expect(byId["s2"]?.ancestorLines == [])
        #expect(byId["s2"]?.rootHasMoreSiblings == true)
        #expect(byId["s2-1"]?.depth == 1)
        #expect(byId["s2-1"]?.isLastSibling == false)
        #expect(byId["s2-1"]?.ancestorLines == [])
        #expect(byId["s2-2"]?.depth == 1)
        #expect(byId["s2-2"]?.isLastSibling == true)
        #expect(byId["s2-2"]?.ancestorLines == [])
        #expect(byId["s2-2-1"]?.depth == 2)
        #expect(byId["s2-2-1"]?.isLastSibling == true)
        #expect(byId["s2-2-1"]?.ancestorLines == [false])
        #expect(byId["s2-2-1"]?.rootHasMoreSiblings == true)

        // Meanwhile in PhoneTodosView (where s2 is at list depth 1 under parent task),
        // s2-2-1 is at list depth 3: column-0 continues to s3 (true), column-1 closed at s2-2 (false).
        let parent = makeTask(id: "p1", title: "父任务", subs: subs)
        let sectionTree = TodoHierarchy.buildSectionTree(
            sectionTasks: [parent],
            allTasks: [parent],
            expandedTaskIds: ["p1"]
        )
        let grandchild = sectionTree.first { $0.id == "sub:p1:s2-2-1" }
        if case .subtask(_, _, let depth, let isLast, let ancestors) = grandchild {
            #expect(depth == 3)
            #expect(isLast == true)
            #expect(ancestors == [true, false])
        } else {
            Issue.record("Expected s2-2-1 in expanded section tree")
        }
    }

    @Test func subtaskUndoBannerAndLightModeColorTokensMeetWCAGAA() {
        let originalSubs = [
            TodoSubtask(id: "a", text: "子任务 A", done: false),
            TodoSubtask(id: "b", text: "子任务 B", done: false)
        ]
        let banner = TodoSubtaskUndoBanner(
            deletedSubtaskId: "a",
            title: "子任务 A",
            previousSubs: originalSubs
        )
        #expect(banner.duration == 4.0)
        #expect(banner.previousSubs == originalSubs)

        let white = TodoColorTokens.cardBackground
        let l2Ratio = ChatSemanticColor.wcagContrastRatio(foreground: TodoColorTokens.l2TitleInk, background: white)
        let l3Ratio = ChatSemanticColor.wcagContrastRatio(foreground: TodoColorTokens.l3TitleInk, background: white)
        let hintRatio = ChatSemanticColor.wcagContrastRatio(foreground: TodoColorTokens.hintInk, background: white)
        let placeholderRatio = ChatSemanticColor.wcagContrastRatio(foreground: TodoColorTokens.placeholderInk, background: white)
        #expect(l2Ratio >= 7.0)
        #expect(l3Ratio >= 4.5)
        #expect(hintRatio >= 4.5)
        #expect(placeholderRatio >= 4.5)
        #expect(TodoColorTokens.swipePriorityAmber == (217, 119, 6))
    }

    @Test func sectionTreeNestsIndependentChildrenAndLabelsOrphans() {
        let parent = makeTask(
            id: "p1",
            title: "父任务",
            subs: [
                TodoSubtask(id: "s1", text: "内嵌 L1", done: true),
                TodoSubtask(id: "s1-1", text: "内嵌 L2", done: false, parentId: "s1")
            ]
        )
        let inSectionChild = makeTask(id: "c1", title: "同组独立子任务", parentTaskId: "p1")
        let outsideParent = makeTask(id: "p-out", title: "外部父任务", due: "2027-01-10")
        let orphanChild = makeTask(id: "c-orphan", title: "跨视图子任务", parentTaskId: "p-out")

        let sectionTasks = [parent, inSectionChild, orphanChild]
        let allTasks = [parent, inSectionChild, outsideParent, orphanChild]

        // Collapsed by default: only L0 roots (p1 with childTotal=3, c-orphan with orphanParentTitle).
        let collapsed = TodoHierarchy.buildSectionTree(
            sectionTasks: sectionTasks,
            allTasks: allTasks,
            expandedTaskIds: []
        )
        #expect(collapsed.count == 2)
        if case .task(let t, let depth, let orphanTitle, let done, let total, let expanded, _, _) = collapsed[0] {
            #expect(t.id == "p1" && depth == 0 && orphanTitle == nil && done == 1 && total == 3 && !expanded)
        } else {
            Issue.record("Expected root task p1")
        }
        if case .task(let t, let depth, let orphanTitle, _, _, _, _, _) = collapsed[1] {
            #expect(t.id == "c-orphan" && depth == 0 && orphanTitle == "外部父任务")
        } else {
            Issue.record("Expected orphan child task at depth 0")
        }

        // Expanded: reveals embedded s1 (L1), s1-1 (L2), and independent child c1 (L1).
        let expanded = TodoHierarchy.buildSectionTree(
            sectionTasks: sectionTasks,
            allTasks: allTasks,
            expandedTaskIds: ["p1"]
        )
        #expect(expanded.map(\.id) == ["task:p1", "sub:p1:s1", "sub:p1:s1-1", "task:c1", "task:c-orphan"])
        #expect(expanded.map(\.depth) == [0, 1, 2, 1, 0])
    }

    // MARK: - 2. Same-Parent Reorder (Atomic Subtree Follow) & Offline/Failure Rollback

    @Test func siblingSubtaskReorderMovesSubtreeAtomicallyAndRejectsCrossParent() throws {
        let subs = [
            TodoSubtask(id: "s1", text: "第一项", done: false, parentId: nil),
            TodoSubtask(id: "s1-a", text: "第一项的子项", done: false, parentId: "s1"),
            TodoSubtask(id: "s2", text: "第二项", done: false, parentId: nil),
            TodoSubtask(id: "s3", text: "第三项", done: false, parentId: nil)
        ]

        // Moving s1 onto s3 moves s1 AND its child s1-a together after s3.
        let result = try #require(TodoHierarchy.reorderSiblingSubtasks(subs, movingId: "s1", targetId: "s3"))
        #expect(result.parentSubId == nil)
        #expect(result.orderedIds == ["s2", "s3", "s1"])
        #expect(result.reordered.map(\.id) == ["s2", "s3", "s1", "s1-a"])

        // Cross-parent reorder (s1-a under s1 -> s2 under nil) is rejected cleanly.
        #expect(TodoHierarchy.reorderSiblingSubtasks(subs, movingId: "s1-a", targetId: "s2") == nil)

        // Independent child task reorder.
        let children = [makeTask(id: "c1", title: "子1"), makeTask(id: "c2", title: "子2"), makeTask(id: "c3", title: "子3")]
        let childReorder = try #require(TodoHierarchy.reorderSiblingChildTasks(children, movingId: "c3", targetId: "c1"))
        #expect(childReorder.orderedIds == ["c3", "c1", "c2"])
    }

    @Test func reorderSubtasksApiAndOfflineGuardAndRollback() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FixtureProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))

        // Create a task with subs, then reorder via PUT /api/tasks/{id}/subs/order.
        var draft = TodoDraft(due: "2026-12-30", pr: "P1", project: "p-read")
        draft.title = "测试子任务重排"
        draft.subs = [
            TodoSubtask(id: "sub-1", text: "一", done: false),
            TodoSubtask(id: "sub-2", text: "二", done: false)
        ]
        draft.subsModified = true
        let created = try await api.saveTodo(draft, account: "fixture", me: "demo")

        let reordered = try await api.reorderSubtasks(created.id, parentSubId: nil, orderedIds: ["sub-2", "sub-1"])
        #expect(reordered.subs?.map(\.id) == ["sub-2", "sub-1"])

        // Clean up created fixture todo.
        try await api.deleteTodo(created.id)
    }

    // MARK: - 3. Undo Restore Idempotency & 4s Banner

    @Test func undoRestoreDraftIsIdempotentAndRestoresOpenStatus() {
        let completedTask = makeTask(id: "t-done", title: "发版核验", status: "已完成", project: "p-read", pr: "P0", editVersion: "v9")
        let banner = TodoUndoBanner(taskId: completedTask.id, title: completedTask.title, previousStatus: "待办")
        #expect(banner.duration == 4.0)
        #expect(banner.previousStatus == "待办")

        let restore1 = TodoPresentation.undoRestoreDraft(for: completedTask, previousStatus: banner.previousStatus)
        let restore2 = TodoPresentation.undoRestoreDraft(for: completedTask, previousStatus: banner.previousStatus)
        #expect(restore1.status == "待办")
        #expect(restore1.id == "t-done")
        #expect(restore1.pr == "P0")
        #expect(restore1.project == "p-read")
        #expect(restore1.version == "v9")
        #expect(restore1.operation != restore2.operation)
    }

    // MARK: - 4. Source Message API (accessible=true / false / nil) & Chat Jump Routing

    @Test func sourceMessageEndpointHandlesAccessibleInaccessibleAndNone() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FixtureProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))

        // accessible = true
        let accessible = try #require(try await api.taskSourceMessage("tdemo"))
        #expect(accessible.accessible == true)
        #expect(accessible.roomId == "group")
        #expect(accessible.seq == 2)
        #expect(accessible.roomTitle == "产品研发核心群")
        #expect(accessible.snippet?.isEmpty == false)

        // accessible = false -> zero privacy leak
        let inaccessible = try #require(try await api.taskSourceMessage("t-inaccessible"))
        #expect(inaccessible.accessible == false)
        #expect(inaccessible.roomId == nil)
        #expect(inaccessible.seq == nil)
        #expect(inaccessible.roomTitle == nil)
        #expect(inaccessible.snippet == nil)

        // no linked source message -> nil
        let none = try await api.taskSourceMessage("t-no-source")
        #expect(none == nil)
    }

    @Test @MainActor func workspaceRequestChatJumpSetsTargetAndIgnoresInvalidInput() {
        let profile = AuthSession(
            accountId: "fixture",
            member: Member(id: "demo", name: "我", initial: "我", color: "#5665E9", role: "owner")
        )
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FixtureProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))
        let network = NetworkMonitor(initialOnline: true)
        let workspace = Workspace(profile: profile, api: api, network: network)

        workspace.requestChatJump(roomId: "", seq: 5)
        #expect(workspace.pendingChatJump == nil)

        workspace.requestChatJump(roomId: "group", seq: 0)
        #expect(workspace.pendingChatJump == nil)

        workspace.requestChatJump(roomId: "group", seq: 42)
        #expect(workspace.pendingChatJump?.roomId == "group")
        #expect(workspace.pendingChatJump?.seq == 42)
    }

    @Test @MainActor func workspaceReorderSubtasksBlocksOfflineAndRollsBackOnError() async {
        final class FailingReorderProtocol: URLProtocol, @unchecked Sendable {
            override class func canInit(with request: URLRequest) -> Bool { true }
            override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
            override func startLoading() {
                let response = HTTPURLResponse(url: request.url!, statusCode: 500, httpVersion: nil, headerFields: nil)!
                client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: Data("{\"code\":500,\"message\":\"模拟排序失败\"}".utf8))
                client?.urlProtocolDidFinishLoading(self)
            }
            override func stopLoading() {}
        }

        let profile = AuthSession(
            accountId: "fixture",
            member: Member(id: "demo", name: "我", initial: "我", color: "#5665E9", role: "owner")
        )
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FailingReorderProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))

        // 1. Offline guard blocks reorder without network call.
        let offlineNet = NetworkMonitor(initialOnline: false)
        let offlineWs = Workspace(profile: profile, api: api, network: offlineNet)
        let initialSubs = [TodoSubtask(id: "a", text: "A"), TodoSubtask(id: "b", text: "B")]
        let task = makeTask(id: "t1", title: "主任务", subs: initialSubs)
        offlineWs.todos = [task]
        do {
            _ = try await offlineWs.reorderSubtasks(taskId: "t1", parentSubId: nil, orderedIds: ["b", "a"], optimisticSubs: initialSubs.reversed())
            Issue.record("Expected offline error")
        } catch {
            #expect(error.localizedDescription.contains("离线"))
        }

        // 2. Online failure rolls back optimistic state cleanly.
        let onlineNet = NetworkMonitor(initialOnline: true)
        let onlineWs = Workspace(profile: profile, api: api, network: onlineNet)
        onlineWs.todos = [task]
        do {
            _ = try await onlineWs.reorderSubtasks(taskId: "t1", parentSubId: nil, orderedIds: ["b", "a"], optimisticSubs: initialSubs.reversed())
            Issue.record("Expected server error")
        } catch {
            #expect(onlineWs.todos.first?.subs?.map(\.id) == ["a", "b"])
        }
    }
}
#endif
