#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

@Suite("Wave 9C · WikiLinks, Overdue Postpone & Wave 8C Polish")
struct Wave9CWikiLinksAndPolishTests {
    private let fixedNow = WorkDate.date("2026-12-30T10:00")! // 2026-12-30

    // MARK: - 1. WikiLinkEngine Parsing, Fast Path & Inverted Backlinks

    @Test func fastPathSkipsPlainTextWithoutSchemeOrBrackets() {
        let plain = "这是一段普通 Markdown 文本，包含 [普通链接](https://example.com) 和单个 [方括号]。"
        #expect(WikiLinkEngine.containsPotentialWikiLinks(plain) == false)
        #expect(WikiLinkEngine.extractLinks(from: plain).isEmpty)
        #expect(WikiLinkEngine.splitSegments(in: plain) == [.text(plain)])
    }

    @Test func parsesWaoSchemeAndBracketSyntaxWithExactTitleCatalog() throws {
        let doc1 = KnowledgeDoc(
            id: "doc-arch",
            title: "跨端架构设计",
            kbId: "kb-product",
            content: Note.Content(markdown: "架构正文", document: nil)
        )
        let note1 = try JSONDecoder().decode(
            Note.self,
            from: Data(#"{"id":"note-walk","title":"周末散步路线","kbId":"kb-notes","blocks":[{"p":"沿河散步"}]}"#.utf8)
        )
        let catalog = WikiLinkTitleCatalog(docs: [doc1], notes: [note1])

        let markdown = """
        参考 [同步协议](wao://doc/doc-sync)、[散步小记](wao://note/note-walk) 与 [发版待办](wao://task/t-99)。
        同时支持手写 [[跨端架构设计]]、[[周末散步路线]] 以及 [[不存在的目标]]。
        """

        let links = WikiLinkEngine.extractLinks(from: markdown, catalog: catalog)
        #expect(links.count == 6)

        #expect(links[0].type == .doc)
        #expect(links[0].targetId == "doc-sync")
        #expect(links[0].label == "同步协议")
        #expect(links[0].isBracketSyntax == false)

        #expect(links[1].type == .note)
        #expect(links[1].targetId == "note-walk")
        #expect(links[1].label == "散步小记")

        #expect(links[2].type == .task)
        #expect(links[2].targetId == "t-99")
        #expect(links[2].label == "发版待办")

        #expect(links[3].type == .doc)
        #expect(links[3].targetId == "doc-arch")
        #expect(links[3].label == "跨端架构设计")
        #expect(links[3].isBracketSyntax == true)

        #expect(links[4].type == .note)
        #expect(links[4].targetId == "note-walk")
        #expect(links[4].label == "周末散步路线")

        // Missing target stays safe with targetId == nil (no crash)
        #expect(links[5].targetId == nil)
        #expect(links[5].label == "不存在的目标")

        let plain = WikiLinkEngine.plainDisplayText("查看 [同步协议](wao://doc/doc-sync) 和 [[跨端架构设计]]")
        #expect(plain == "查看 同步协议 和 跨端架构设计")
    }

    @Test func buildsDeduplicatedBacklinkIndexAndIgnoresSelfLinks() {
        let sources = [
            WikiLinkSourceDocument(
                id: "doc-target",
                type: .doc,
                title: "目标文档",
                body: "自引用 [目标文档](wao://doc/doc-target) 不应计入反向引用。"
            ),
            WikiLinkSourceDocument(
                id: "doc-a",
                type: .doc,
                title: "上游架构说明",
                body: "第一处引用 [目标文档](wao://doc/doc-target)，第二处再引用 [[目标文档]]，以及 [核心任务](wao://task/task-1)。"
            ),
            WikiLinkSourceDocument(
                id: "note-b",
                type: .note,
                title: "评审小记",
                body: "会议纪要提到 [[目标文档]] 和 [[不存在文档]]。"
            ),
            WikiLinkSourceDocument(
                id: "doc-plain",
                type: .doc,
                title: "无链接文档",
                body: "纯文本正文，走快路径跳过。"
            )
        ]

        let index = WikiLinkEngine.buildBacklinkIndex(sources: sources)
        let docBacklinks = index.backlinks(for: .doc, targetId: "doc-target")
        #expect(docBacklinks.count == 2)
        #expect(docBacklinks.map(\.sourceId) == ["doc-a", "note-b"])
        #expect(docBacklinks[0].sourceType == .doc)
        #expect(docBacklinks[1].sourceType == .note)

        let taskBacklinks = index.backlinks(for: .task, targetId: "task-1")
        #expect(taskBacklinks.count == 1)
        #expect(taskBacklinks[0].sourceId == "doc-a")

        // Unreferenced doc has 0 backlinks
        #expect(index.backlinks(for: .doc, targetId: "doc-plain").isEmpty)
    }

    // MARK: - 2. Overdue Postpone (.today / .tomorrow) & 4s Undo Restore

    private func makeTask(
        id: String,
        title: String,
        due: String?,
        parentTaskId: String? = nil
    ) -> PhoneTodo {
        PhoneTodo(
            id: id,
            title: title,
            status: "待办",
            owner: "demo",
            project: "",
            due: due,
            start: nil,
            startAt: nil,
            endAt: nil,
            desc: nil,
            completedAt: nil,
            workItemType: "task",
            editVersion: "v1",
            pr: "P1",
            subs: nil,
            comments: nil,
            schedulePeriod: nil,
            parentTaskId: parentTaskId
        )
    }

    @Test func overduePostponeSupportsTodayAndTomorrowAndUndoRestoresExactDueDates() {
        let ov1 = makeTask(id: "ov-1", title: "逾期任务 A", due: "2026-12-27")
        let ovChild = makeTask(id: "ov-1-child", title: "逾期子任务", due: "2026-12-27", parentTaskId: "ov-1")
        let ov2 = makeTask(id: "ov-2", title: "逾期任务 B", due: "2026-12-29")
        let today = makeTask(id: "td-1", title: "今日任务", due: "2026-12-30")

        // Target: .today (2026-12-30)
        let todayPlan = TodoPresentation.postponeMainOverduePlan(
            [ov1, ovChild, ov2, today],
            target: .today,
            now: fixedNow
        )
        #expect(todayPlan.drafts.map(\.id) == ["ov-1", "ov-2"])
        #expect(todayPlan.drafts.allSatisfy { $0.due == "2026-12-30" })

        // Target: .tomorrow (2026-12-31)
        let tomorrowPlan = TodoPresentation.postponeMainOverduePlan(
            [ov1, ovChild, ov2, today],
            target: .tomorrow,
            now: fixedNow
        )
        #expect(tomorrowPlan.drafts.map(\.id) == ["ov-1", "ov-2"])
        #expect(tomorrowPlan.drafts.allSatisfy { $0.due == "2026-12-31" })
        #expect(tomorrowPlan.snapshots == [
            TodoUndoSnapshot(taskId: "ov-1", previousDue: "2026-12-27"),
            TodoUndoSnapshot(taskId: "ov-2", previousDue: "2026-12-29")
        ])

        // 4s Undo banner restores exact original due dates
        let banner = TodoUndoBanner(message: "已顺延 2 项到明天", snapshots: tomorrowPlan.snapshots)
        #expect(banner.duration == 4.0)

        let moved1 = makeTask(id: "ov-1", title: "逾期任务 A", due: "2026-12-31")
        let moved2 = makeTask(id: "ov-2", title: "逾期任务 B", due: "2026-12-31")
        let restored1 = TodoPresentation.restoreDraft(for: moved1, snapshot: banner.snapshots[0])
        let restored2 = TodoPresentation.restoreDraft(for: moved2, snapshot: banner.snapshots[1])
        #expect(restored1.due == "2026-12-27")
        #expect(restored2.due == "2026-12-29")
    }

    // MARK: - 3. Wave 8C Annotation Author Badge Deduplication & 2.5s Auto-Fade

    @Test func annotationAuthorBadgesDeduplicatePerAuthorAndAutoFadeAfter2500ms() {
        var state = DirectMediaOverlayState()
        let t0: Int64 = 100_000

        // Same author "小雨" draws two annotations (rect at t0, stroke at t0+200)
        state.apply(.annotation(DirectMediaAnnotationPayload(
            v: 1,
            id: "rect-1",
            kind: .rect,
            color: .coral,
            points: [DirectMediaNormalizedPoint(x: 0.1, y: 0.2), DirectMediaNormalizedPoint(x: 0.4, y: 0.5)],
            senderName: "小雨",
            ts: t0
        )), nowMs: t0)
        state.apply(.annotation(DirectMediaAnnotationPayload(
            v: 1,
            id: "stroke-2",
            kind: .stroke,
            color: .amber,
            points: [DirectMediaNormalizedPoint(x: 0.5, y: 0.4), DirectMediaNormalizedPoint(x: 0.8, y: 0.45)],
            senderName: "小雨",
            ts: t0 + 200
        )), nowMs: t0 + 200)
        // Another author "阿林" draws one annotation at t0+300
        state.apply(.annotation(DirectMediaAnnotationPayload(
            v: 1,
            id: "stroke-3",
            kind: .stroke,
            color: .indigo,
            points: [DirectMediaNormalizedPoint(x: 0.5, y: 0.7), DirectMediaNormalizedPoint(x: 0.85, y: 0.75)],
            senderName: "阿林",
            ts: t0 + 300
        )), nowMs: t0 + 300)

        // Immediately: 3 annotations rendered, but only 2 deduplicated badges (latest per author)
        let badgesAtHold = state.deduplicatedAnnotationBadges(at: t0 + 1_000)
        #expect(state.annotations.count == 3)
        #expect(badgesAtHold.count == 2)
        #expect(badgesAtHold.map(\.annotation.id) == ["stroke-2", "stroke-3"])
        #expect(badgesAtHold.allSatisfy { $0.opacity == 1.0 })

        // At 2.5s after stroke-2 (t0 + 2700): stroke-2 badge is at fade boundary (1.0), fades by t0 + 2900 (0.5), gone at t0 + 3100 (0.0)
        let stroke2 = state.annotations.first(where: { $0.id == "stroke-2" })!
        #expect(stroke2.badgeOpacity(at: t0 + 2_700) == 1.0)
        #expect(abs(stroke2.badgeOpacity(at: t0 + 2_900) - 0.5) < 0.01)
        #expect(stroke2.badgeOpacity(at: t0 + 3_100) == 0.0)
        // Meanwhile the stroke itself is still visible until +4200ms hold!
        #expect(stroke2.opacity(at: t0 + 3_100) == 1.0)

        // After both authors' badges fade out (t0 + 3_300), zero annotation badges remain while strokes remain visible
        let badgesAfterFade = state.deduplicatedAnnotationBadges(at: t0 + 3_300)
        #expect(badgesAfterFade.isEmpty)
        #expect(state.annotations.count == 3)
    }
}
#endif
