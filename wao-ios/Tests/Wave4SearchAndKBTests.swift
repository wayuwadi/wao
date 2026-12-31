import Foundation
import XCTest
@testable import WAO

final class Wave4SearchAndKBTests: XCTestCase {

    // MARK: - 1. 7-Category Unified Search & Counts

    func testSevenCategoriesOrderAndLabels() {
        let labels = UnifiedSearchCategory.allCases.map(\.label)
        XCTAssertEqual(labels, ["全部", "消息", "待办", "小记", "知识库", "录音纪要", "书摘"])
        XCTAssertEqual(UnifiedSearchCategory.allCases.count, 7)
    }

    func testUnifiedSearchFilteringAndCountsAcrossAllSixContentModules() {
        let corpus = UnifiedSearchCorpus(
            rooms: [
                .init(id: "chat", title: "阿林", direct: true, preview: "今晚读书会准备好了吗", updatedAt: "2026-12-30T18:00:00"),
                .init(id: "group", title: "架构评审群", direct: false, preview: "确认发版清单", updatedAt: "2026-12-30T17:00:00")
            ],
            todos: [
                .init(id: "t1", title: "准备读书会提纲", desc: "每人准备一本书", projectName: "收集箱", status: "进行中", updatedAt: "2026-12-30")
            ],
            notes: [
                .init(id: "n1", title: "读书笔记", body: "精要主义的减法思维", tags: ["读书"], updatedAt: "2026-12-30T12:00:00")
            ],
            kbDocs: [
                .init(docId: "d1", kbId: "kb-reading", kbName: "读书与复盘", folderName: "读书会", title: "冬季读书会复盘", body: "深度工作与读书框架", tags: ["读书"], updatedAt: "2026-12-30T11:00:00")
            ],
            voiceRecordings: [
                .init(id: "v1", title: "读书会语音纪要", excerpt: "讨论了三本书的核心观点", recordedLabel: "今天 10:00", updatedAt: "2026-12-30T10:00:00")
            ],
            wereadBooks: [
                .init(bookId: "b1", title: "如何阅读一本书", author: "莫提默·艾德勒", noteSummary: "读书笔记与主题阅读法", noteCount: 18, updatedAt: "2026-12-30T09:00:00")
            ]
        )

        let hits = UnifiedSearchEngine.search(query: "读书", corpus: corpus)
        let counts = UnifiedSearchEngine.counts(for: hits)

        XCTAssertEqual(counts[.all], 6)
        XCTAssertEqual(counts[.messages], 1)
        XCTAssertEqual(counts[.todos], 1)
        XCTAssertEqual(counts[.notes], 1)
        XCTAssertEqual(counts[.kb], 1)
        XCTAssertEqual(counts[.voice], 1)
        XCTAssertEqual(counts[.weread], 1)

        let kbOnly = UnifiedSearchEngine.filter(hits, by: .kb)
        XCTAssertEqual(kbOnly.count, 1)
        XCTAssertEqual(kbOnly.first?.destination, .kbDoc(kbId: "kb-reading", kbName: "读书与复盘", docId: "d1", docTitle: "冬季读书会复盘"))

        let allItems = UnifiedSearchEngine.filter(hits, by: .all)
        XCTAssertEqual(allItems.count, 6)
    }

    // MARK: - 2. Keyword Highlighting Ranges & Excerpt

    func testKeywordHighlightRangesCaseInsensitiveAndMultipleHits() {
        let text = "WAO 跨端统一秒搜：wao 支持消息、知识库与 Wao 书摘"
        let ranges = UnifiedSearchHighlighter.matchRanges(in: text, keyword: "wao")
        XCTAssertEqual(ranges.count, 3)
        XCTAssertEqual(String(text[ranges[0]]), "WAO")
        XCTAssertEqual(String(text[ranges[1]]), "wao")
        XCTAssertEqual(String(text[ranges[2]]), "Wao")

        XCTAssertTrue(UnifiedSearchHighlighter.matchRanges(in: text, keyword: "   ").isEmpty)

        let attributed = UnifiedSearchHighlighter.attributed(text, keyword: "wao")
        XCTAssertEqual(String(attributed.characters), text)
    }

    func testKeywordExcerptCentersAroundDeepHit() {
        let longText = String(repeating: "前面是一段铺垫说明内容，", count: 8) + "核心关键词架构设计在这里出现，后面还有更多补充细节。"
        let excerpt = UnifiedSearchHighlighter.excerpt(from: longText, keyword: "架构设计", radiusBefore: 12, maxLength: 60)
        XCTAssertTrue(excerpt.hasPrefix("…"))
        XCTAssertTrue(excerpt.contains("架构设计"))
    }

    // MARK: - 3. Search History Persistence & Clear

    func testSearchHistoryPersistenceDedupAndClear() {
        let suiteName = "wao.tests.unifiedSearch.\(UUID().uuidString)"
        guard let defaults = UserDefaults(suiteName: suiteName) else {
            XCTFail("Failed to create isolated UserDefaults suite")
            return
        }
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let store = UnifiedSearchHistoryStore(defaults: defaults, key: "history.test")
        XCTAssertEqual(store.load(), [])

        store.add("  架构设计  ")
        store.add("读书会")
        store.add("架构设计") // dedup and move to top
        XCTAssertEqual(store.load(), ["架构设计", "读书会"])

        // Enforce max capacity
        for i in 1...12 {
            store.add("词条\(i)")
        }
        XCTAssertEqual(store.load().count, UnifiedSearchHistoryStore.maxEntries)
        XCTAssertEqual(store.load().first, "词条12")

        store.remove("词条12")
        XCTAssertEqual(store.load().first, "词条11")

        store.clear()
        XCTAssertEqual(store.load(), [])
    }

    // MARK: - 4. Knowledge Base Tree Builder

    func testKnowledgeTreeBuilderExcludesNotesKbAndOrdersFoldersAndDocs() {
        let notesKb = KnowledgeBase(id: "kb-notes", name: "小记", notes: true)
        let productKb = KnowledgeBase(
            id: "kb-product",
            name: "产品与架构",
            folders: [
                KnowledgeFolder(id: "f-release", name: "发版规范", docs: ["d3"]),
                KnowledgeFolder(id: "f-arch", name: "架构设计", docs: ["d2", "d1"])
            ],
            notes: false,
            directoryOrder: ["folder:f-arch", "folder:f-release"]
        )

        let browsable = KnowledgeTreeBuilder.browsableBases(from: [notesKb, productKb])
        XCTAssertEqual(browsable.map(\.id), ["kb-product"])

        let docs = [
            KnowledgeDoc(id: "d1", title: "同步协议", kbId: "kb-product", folderId: "f-arch"),
            KnowledgeDoc(id: "d2", title: "统一秒搜架构", kbId: "kb-product", folderId: "f-arch"),
            KnowledgeDoc(id: "d3", title: "iOS 发版门禁", kbId: "kb-product", folderId: "f-release"),
            KnowledgeDoc(id: "d4", title: "根目录草稿", kbId: "kb-product", folderId: nil)
        ]

        let sections = KnowledgeTreeBuilder.buildSections(kb: productKb, allDocs: docs)
        XCTAssertEqual(sections.map(\.title), ["架构设计", "发版规范", "根目录文档"])
        XCTAssertEqual(sections[0].docs.map(\.id), ["d2", "d1"])
        XCTAssertEqual(sections[1].docs.map(\.id), ["d3"])
        XCTAssertEqual(sections[2].docs.map(\.id), ["d4"])

        let filtered = KnowledgeTreeBuilder.buildSections(kb: productKb, allDocs: docs, query: "秒搜")
        XCTAssertEqual(filtered.count, 1)
        XCTAssertEqual(filtered[0].docs.map(\.id), ["d2"])
    }

    // MARK: - 5. Lightweight Native Markdown Parser

    func testKnowledgeMarkdownParserSupportsAllRequiredBlockTypes() {
        let md = """
        # 一级标题
        这是一段普通正文，支持 **加粗** 与 `行内代码`。

        ## 二级标题
        - 无序条目一
        - 无序条目二

        1. 有序步骤一
        2. 有序步骤二

        > [!TIP]
        > 这是提示块说明内容。

        > 普通引用段落

        ```swift
        let version = "0.9.2"
        ```

        ---
        """

        let blocks = KnowledgeMarkdownParser.parse(md)
        XCTAssertEqual(blocks, [
            .heading(level: 1, text: "一级标题"),
            .paragraph(text: "这是一段普通正文，支持 **加粗** 与 `行内代码`。"),
            .heading(level: 2, text: "二级标题"),
            .unorderedList(items: ["无序条目一", "无序条目二"]),
            .orderedList(items: [
                KnowledgeOrderedItem(number: 1, text: "有序步骤一"),
                KnowledgeOrderedItem(number: 2, text: "有序步骤二")
            ]),
            .blockquote(lines: ["这是提示块说明内容。"], callout: .tip),
            .blockquote(lines: ["普通引用段落"], callout: nil),
            .codeBlock(language: "swift", code: "let version = \"0.9.2\""),
            .divider
        ])
    }

    // MARK: - 6. Auto-Evolve P2③ Chinese Full-Width Parentheses Guard

    func testAutoEvolveSummaryNormalizesAsciiParenthesesToFullWidth() {
        let run = AutoEvolveRun(
            id: "run-1",
            ownerMemberId: "demo",
            status: .stopped,
            scope: .ios,
            stopAt: "2026-12-30T23:00:00+08:00",
            maxRounds: 5,
            currentRound: 2,
            minQuotaPct: 15,
            stopReason: "MANUAL_STOP",
            summaryMarkdown: """
            ### WAO 自进化收口战报
            - **状态**：已停止 (手动急停)
            - **进度**：完成 2/5 轮 (含视觉核验)
            """,
            startedAt: "2026-12-30T21:00:00+08:00",
            endedAt: "2026-12-30T22:00:00+08:00",
            updatedAt: "2026-12-30T22:00:00+08:00"
        )

        let lines = AutoEvolvePresentation.formattedSummaryLines(for: run)
        XCTAssertEqual(lines, [
            "状态：已停止（手动急停）",
            "进度：完成 2/5 轮（含视觉核验）"
        ])
        for line in lines {
            XCTAssertFalse(line.contains("("), "Should not contain half-width '('")
            XCTAssertFalse(line.contains(")"), "Should not contain half-width ')'")
        }
    }

    // MARK: - 7. Project Baseline Guard (Light Mode, Version, Bundle ID, 5 Tabs)

    func testProjectYmlBaselineGuard() throws {
        let testFileURL = URL(fileURLWithPath: #filePath)
        let waoIosDir = testFileURL.deletingLastPathComponent().deletingLastPathComponent()
        let projectYmlURL = waoIosDir.appendingPathComponent("project.yml")
        let content = try String(contentsOf: projectYmlURL, encoding: .utf8)

        XCTAssertTrue(content.contains("INFOPLIST_KEY_UIUserInterfaceStyle: Light"))
        XCTAssertTrue(content.contains("MARKETING_VERSION: 0.9.2"))
        XCTAssertTrue(content.contains("CURRENT_PROJECT_VERSION: 24"))
        XCTAssertTrue(content.contains("PRODUCT_BUNDLE_IDENTIFIER: cn.wayuwa.wao.iphone"))

        // Guard 5-tab invariant in RootView.swift
        let rootViewURL = waoIosDir.appendingPathComponent("Sources/Views/RootView.swift")
        let rootContent = try String(contentsOf: rootViewURL, encoding: .utf8)
        let tabItemCount = rootContent.components(separatedBy: ".tabItem {").count - 1
        XCTAssertEqual(tabItemCount, 5, "WAO iOS must strictly keep 5 bottom tabs")
    }
}
