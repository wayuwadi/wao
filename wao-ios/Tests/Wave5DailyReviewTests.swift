import Foundation
import XCTest
@testable import WAO

final class Wave5DailyReviewTests: XCTestCase {

    private func fixedDate(_ isoDay: String) -> Date {
        WorkDate.date("\(isoDay)T18:00") ?? Date(timeIntervalSince1970: 1798624800)
    }

    // MARK: - 1. Today vs Week Aggregation

    func testTodayAndWeekAggregationCountsAndFiltering() {
        let now = fixedDate("2026-12-30")
        let today = WorkDate.day(now)
        let twoDaysAgo = WorkDate.day(now, offset: -2)
        let tenDaysAgo = WorkDate.day(now, offset: -10)

        let todos: [PhoneTodo] = [
            PhoneTodo(id: "t1", title: "清零 P2 精修", status: "已完成", owner: "demo", project: "WAO iOS", due: today, start: nil, startAt: nil, endAt: nil, desc: nil, completedAt: "\(today)T11:00:00", workItemType: nil, editVersion: "v1", pr: "P0"),
            PhoneTodo(id: "t2", title: "整理读书会书摘", status: "已完成", owner: "demo", project: "阅读", due: twoDaysAgo, start: nil, startAt: nil, endAt: nil, desc: nil, completedAt: "\(twoDaysAgo)T20:00:00", workItemType: nil, editVersion: "v2", pr: "P1"),
            PhoneTodo(id: "t3", title: "未完成待办", status: "进行中", owner: "demo", project: nil, due: today, start: nil, startAt: nil, endAt: nil, desc: nil, completedAt: nil, workItemType: nil, editVersion: "v3", pr: "P2"),
            PhoneTodo(id: "t4", title: "两周前已完成", status: "已完成", owner: "demo", project: nil, due: tenDaysAgo, start: nil, startAt: nil, endAt: nil, desc: nil, completedAt: "\(tenDaysAgo)T09:00:00", workItemType: nil, editVersion: "v4", pr: "P2")
        ]

        let notes: [Note] = [
            Note(id: "n1", title: "今日手记", author: "demo", updated: "\(today)T10:05:00", created: "\(today)T10:00:00", kbId: "kb-notes", rev: 1, tags: ["复盘"], content: nil, blocks: [Note.Block(p: "今日完成复盘轻卡")], bodyLoaded: true),
            Note(id: "n2", title: "周中笔记", author: "demo", updated: "\(twoDaysAgo)T19:10:00", created: "\(twoDaysAgo)T19:00:00", kbId: "kb-notes", rev: 1, tags: ["阅读"], content: nil, blocks: [Note.Block(p: "深度工作摘录")], bodyLoaded: true),
            Note(id: "n3", title: "他人小记", author: "other", updated: "\(today)T12:00:00", created: "\(today)T12:00:00", kbId: "kb-notes", rev: 1, tags: nil, content: nil, blocks: [Note.Block(p: "不应计入")], bodyLoaded: true),
            Note(id: "n4", title: "知识库文档", author: "demo", updated: "\(today)T12:00:00", created: "\(today)T12:00:00", kbId: "kb-product", rev: 1, tags: nil, content: nil, blocks: [Note.Block(p: "非小记")], bodyLoaded: true)
        ]

        let weRead = WeReadOverview(
            weeklyDurationSec: 14400,
            weeklyActiveDays: 6,
            streakDays: 12,
            dailyBars: [
                WeReadDailyBar(date: twoDaysAgo, label: "一", durationSec: 2400),
                WeReadDailyBar(date: today, label: "三", durationSec: 3600)
            ],
            books: [
                WeReadBook(bookId: "b1", title: "深度工作", author: "卡尔·纽波特", progress: 68, secret: false, totalNoteCount: 15),
                WeReadBook(bookId: "b2", title: "私密日记", author: "未知", progress: 40, secret: true, totalNoteCount: 99)
            ]
        )

        let todayVoiceMs = Int64(now.timeIntervalSince1970 * 1000)
        let weekVoiceMs = Int64(now.addingTimeInterval(-2 * 86400).timeIntervalSince1970 * 1000)
        let voices: [VoiceRecordingSummary] = [
            VoiceRecordingSummary(id: "v1", title: "今日评审纪要", recordedAt: todayVoiceMs, durationMs: 600_000, excerpt: "对齐复盘指标", hasAnalysis: true),
            VoiceRecordingSummary(id: "v2", title: "周中头脑风暴", recordedAt: weekVoiceMs, durationMs: 300_000, excerpt: "读书会主题", hasAnalysis: true)
        ]

        let run = AutoEvolveRun(
            id: "ae-1",
            ownerMemberId: "demo",
            status: .completed,
            scope: .ios,
            stopAt: "\(today)T23:00:00+08:00",
            maxRounds: 5,
            currentRound: 5,
            minQuotaPct: 15,
            deliveredPrs: [AutoEvolveDeliveredPr(number: 435, title: "统一秒搜与知识库轻查阅", sha: "caaef814")],
            summaryMarkdown: "- **状态**：已完成 (5/5 轮)",
            startedAt: "\(today)T09:00:00+08:00",
            endedAt: "\(today)T17:00:00+08:00",
            updatedAt: "\(today)T17:00:00+08:00"
        )
        let evolveResp = AutoEvolveCurrentResponse(active: nil, recent: [run], orcaOnline: true)

        // Today snapshot
        let todaySnap = DailyReviewEngine.buildSnapshot(
            scope: .today,
            todos: todos,
            notes: notes,
            weReadOverview: weRead,
            voiceRecordings: voices,
            autoEvolve: evolveResp,
            currentMemberId: "demo",
            now: now
        )
        XCTAssertEqual(todaySnap.completedTodos.count, 1)
        XCTAssertEqual(todaySnap.completedTodos.items.first?.id, "t1")
        XCTAssertEqual(todaySnap.newNotes.count, 1)
        XCTAssertEqual(todaySnap.newNotes.items.first?.id, "n1")
        XCTAssertEqual(todaySnap.weRead?.durationSec, 3600)
        XCTAssertEqual(todaySnap.weRead?.durationText, "1 小时")
        XCTAssertEqual(todaySnap.weRead?.topBooks.map(\.id), ["b1"]) // secret book excluded
        XCTAssertEqual(todaySnap.weRead?.totalNoteCount, 15)
        XCTAssertEqual(todaySnap.voiceRecordings.count, 1)
        XCTAssertEqual(todaySnap.voiceRecordings.totalDurationText, "10 分钟")
        XCTAssertEqual(todaySnap.autoEvolve?.deliveredPrs.first?.number, 435)
        XCTAssertEqual(todaySnap.autoEvolve?.summaryLines, ["状态：已完成（5/5 轮）"])
        XCTAssertEqual(todaySnap.visibleModuleCount, 5)

        // Week snapshot
        let weekSnap = DailyReviewEngine.buildSnapshot(
            scope: .week,
            todos: todos,
            notes: notes,
            weReadOverview: weRead,
            voiceRecordings: voices,
            autoEvolve: evolveResp,
            currentMemberId: "demo",
            now: now
        )
        XCTAssertEqual(weekSnap.completedTodos.count, 2)
        XCTAssertEqual(weekSnap.newNotes.count, 2)
        XCTAssertEqual(weekSnap.weRead?.durationSec, 14400)
        XCTAssertEqual(weekSnap.weRead?.durationText, "4 小时")
        XCTAssertEqual(weekSnap.weRead?.activeDays, 6)
        XCTAssertEqual(weekSnap.voiceRecordings.count, 2)
        XCTAssertEqual(weekSnap.voiceRecordings.totalDurationText, "15 分钟")
        XCTAssertEqual(weekSnap.visibleModuleCount, 5)
    }

    // MARK: - 2. Empty Module Graceful Folding

    func testEmptyModulesFoldGracefullyWithoutShells() {
        let now = fixedDate("2026-12-30")
        let today = WorkDate.day(now)

        // Completely empty
        let emptySnap = DailyReviewEngine.buildSnapshot(
            scope: .today,
            todos: [],
            notes: [],
            weReadOverview: nil,
            voiceRecordings: [],
            autoEvolve: nil,
            currentMemberId: "demo",
            now: now
        )
        XCTAssertTrue(emptySnap.isCompletelyEmpty)
        XCTAssertEqual(emptySnap.visibleModuleCount, 0)
        XCTAssertTrue(emptySnap.completedTodos.isEmpty)
        XCTAssertTrue(emptySnap.newNotes.isEmpty)
        XCTAssertNil(emptySnap.weRead)
        XCTAssertTrue(emptySnap.voiceRecordings.isEmpty)
        XCTAssertNil(emptySnap.autoEvolve)

        // Partial: only 1 completed todo -> other 4 modules stay folded
        let partialSnap = DailyReviewEngine.buildSnapshot(
            scope: .today,
            todos: [
                PhoneTodo(id: "t1", title: "完成单测", status: "已完成", owner: "demo", project: nil, due: today, start: nil, startAt: nil, endAt: nil, desc: nil, completedAt: "\(today)T10:00:00", workItemType: nil, editVersion: "v1")
            ],
            notes: [],
            weReadOverview: WeReadOverview(weeklyDurationSec: 0, dailyBars: [], books: []),
            voiceRecordings: [],
            autoEvolve: AutoEvolveCurrentResponse(active: nil, recent: [], orcaOnline: false),
            currentMemberId: "demo",
            now: now
        )
        XCTAssertFalse(partialSnap.isCompletelyEmpty)
        XCTAssertEqual(partialSnap.visibleModuleCount, 1)
        XCTAssertFalse(partialSnap.completedTodos.isEmpty)
        XCTAssertTrue(partialSnap.newNotes.isEmpty)
        XCTAssertNil(partialSnap.weRead)
        XCTAssertTrue(partialSnap.voiceRecordings.isEmpty)
        XCTAssertNil(partialSnap.autoEvolve)
    }

    // MARK: - 3. Export Formats, NoteDraft & Self-Chat Mapping

    func testPlainTextMarkdownNoteDraftAndSelfChatMapping() {
        let now = fixedDate("2026-12-30")
        let today = WorkDate.day(now)

        let snap = DailyReviewEngine.buildSnapshot(
            scope: .today,
            todos: [
                PhoneTodo(id: "t1", title: "清零 PR #435 P2", status: "已完成", owner: "demo", project: "WAO", due: today, start: nil, startAt: nil, endAt: nil, desc: nil, completedAt: "\(today)T14:00:00", workItemType: nil, editVersion: "v1", pr: "P0")
            ],
            notes: [
                Note(id: "n1", title: "收官记录", author: "demo", updated: "\(today)T15:00:00", created: "\(today)T15:00:00", kbId: "kb-notes", rev: 1, tags: ["复盘"], content: nil, blocks: [Note.Block(p: "浅色基线与 5 Tab 完好")], bodyLoaded: true)
            ],
            weReadOverview: nil,
            voiceRecordings: [],
            autoEvolve: nil,
            currentMemberId: "demo",
            now: now
        )

        let plain = DailyReviewFormatter.plainText(for: snap)
        XCTAssertTrue(plain.contains("【WAO 今日复盘】"))
        XCTAssertTrue(plain.contains("一、已完成待办（1 项）"))
        XCTAssertTrue(plain.contains("✓ [P0] 清零 PR #435 P2"))
        XCTAssertTrue(plain.contains("二、新增小记（1 条）"))
        XCTAssertFalse(plain.contains("三、微信读书"))
        XCTAssertFalse(plain.contains("四、录音纪要"))
        XCTAssertFalse(plain.contains("五、自进化战报"))

        let md = DailyReviewFormatter.markdown(for: snap)
        XCTAssertTrue(md.hasPrefix("# 2026-12-30 今日复盘"))
        XCTAssertTrue(md.contains("- [x] `P0` 清零 PR #435 P2"))
        XCTAssertTrue(md.contains("- **收官记录**：浅色基线与 5 Tab 完好"))

        let draft = DailyReviewFormatter.noteDraft(for: snap)
        XCTAssertEqual(draft.title, "2026-12-30 今日复盘")
        XCTAssertEqual(draft.labels, "复盘,今日复盘")
        XCTAssertEqual(draft.reviewDay, "2026-12-30")
        XCTAssertTrue(draft.disableAutoAi)
        XCTAssertEqual(draft.text, md)

        let selfMsg = DailyReviewFormatter.selfChatMessage(for: snap)
        XCTAssertEqual(selfMsg, plain)

        let weekSnap = DailyReviewEngine.buildSnapshot(
            scope: .week,
            todos: [],
            notes: [],
            weReadOverview: nil,
            voiceRecordings: [],
            autoEvolve: nil,
            currentMemberId: "demo",
            now: now
        )
        let weekDraft = DailyReviewFormatter.noteDraft(for: weekSnap)
        XCTAssertEqual(weekDraft.labels, "复盘,本周复盘")
        XCTAssertNil(weekDraft.reviewDay)
        XCTAssertTrue(weekDraft.title.hasSuffix("本周复盘"))
    }

    // MARK: - 4. PR #435 4-Item P2 Clean-Zero Guard

    func testPR435FourP2FixesGuard() throws {
        let testFileURL = URL(fileURLWithPath: #filePath)
        let waoIosDir = testFileURL.deletingLastPathComponent().deletingLastPathComponent()

        let kbViews = try String(contentsOf: waoIosDir.appendingPathComponent("Sources/Views/KnowledgeBaseViews.swift"), encoding: .utf8)
        let searchSheet = try String(contentsOf: waoIosDir.appendingPathComponent("Sources/Views/UnifiedSearchSheet.swift"), encoding: .utf8)

        // P2-1: Duplicate top-right copy button removed from KnowledgeDocReaderView
        XCTAssertFalse(kbViews.contains("kbDocTopCopyButton"), "Duplicate top-right copy button must be removed")

        // P2-2: Bottom "送到微信读书" button uses white SF Symbol book.fill instead of colorful 📖 emoji
        XCTAssertFalse(kbViews.contains("Text(\"📖\")"), "Emoji 📖 must be replaced with SF Symbol book.fill")
        XCTAssertTrue(kbViews.contains("Image(systemName: \"book.fill\")"), "Must use white SF Symbol book.fill")

        // P2-3: Unified brand-blue tag capsules in both KnowledgeBaseBrowserView & KnowledgeDocReaderView
        XCTAssertFalse(kbViews.contains(".foregroundStyle(KBPalette.secondaryInk)\n                                            .padding(.horizontal, 7)"), "Reader tag capsules must use brand blue palette")

        // P2-4: Darkened active capsule badge contrast (Color.black.opacity(0.20)) in both files
        XCTAssertFalse(kbViews.contains("Color.white.opacity(0.22)"), "KnowledgeBaseViews active badge must use Color.black.opacity(0.20)")
        XCTAssertTrue(kbViews.contains("Color.black.opacity(0.20)"), "KnowledgeBaseViews active badge must use Color.black.opacity(0.20)")
        XCTAssertFalse(searchSheet.contains("Color.white.opacity(0.22)"), "UnifiedSearchSheet active badge must use Color.black.opacity(0.20)")
        XCTAssertTrue(searchSheet.contains("Color.black.opacity(0.20)"), "UnifiedSearchSheet active badge must use Color.black.opacity(0.20)")
    }

    // MARK: - 5. Hard Baselines Guard (Light Mode, project.yml, 5 Tabs)

    func testProjectYmlAndFiveTabsHardBaselineGuard() throws {
        let testFileURL = URL(fileURLWithPath: #filePath)
        let waoIosDir = testFileURL.deletingLastPathComponent().deletingLastPathComponent()

        let projectYml = try String(contentsOf: waoIosDir.appendingPathComponent("project.yml"), encoding: .utf8)
        XCTAssertTrue(projectYml.contains("INFOPLIST_KEY_UIUserInterfaceStyle: Light"))
        XCTAssertTrue(projectYml.contains("MARKETING_VERSION: 0.9.2"))
        XCTAssertTrue(projectYml.contains("CURRENT_PROJECT_VERSION: 24"))
        XCTAssertTrue(projectYml.contains("PRODUCT_BUNDLE_IDENTIFIER: cn.wayuwa.wao.iphone"))

        let rootView = try String(contentsOf: waoIosDir.appendingPathComponent("Sources/Views/RootView.swift"), encoding: .utf8)
        let tabCount = rootView.components(separatedBy: ".tabItem {").count - 1
        XCTAssertEqual(tabCount, 5, "WAO iOS must strictly keep 5 bottom tabs")

        let dailyReviewView = try String(contentsOf: waoIosDir.appendingPathComponent("Sources/Views/DailyReviewSheet.swift"), encoding: .utf8)
        XCTAssertTrue(dailyReviewView.contains(".preferredColorScheme(.light)"), "DailyReviewSheet must lock light mode")
    }
}
