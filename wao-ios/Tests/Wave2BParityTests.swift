#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

@Suite("Wave2BParityTests")
struct Wave2BParityTests {
    // MARK: - 1. WeRead 4-Tier Shelf Filters & Album Decoding

    @Test func weReadOverviewDecodesAlbumsAndNoteCountsAndFiltersCleanly() throws {
        let json = #"""
        {
          "stale": false,
          "weeklyDurationSec": 7200,
          "weeklyActiveDays": 4,
          "streakDays": 6,
          "shelfTotalCount": 12,
          "ebookCount": 9,
          "albumCount": 2,
          "mpCount": 1,
          "books": [
            { "bookId": "b1", "title": "设计心理学", "author": "诺曼", "noteCount": 5, "reviewCount": 2, "totalNoteCount": 7 },
            { "bookId": "b2", "title": "系统之美", "author": "梅多斯", "noteCount": 0, "totalNoteCount": 0 },
            { "bookId": "b3", "title": "风格的要素", "author": "斯特伦克", "noteCount": 3 }
          ],
          "albums": [
            { "albumId": "a1", "title": "精讲有声书", "author": "讲书人", "secret": false, "readUpdateTime": 1798548000 }
          ]
        }
        """#
        let overview = try JSONDecoder().decode(WeReadOverview.self, from: Data(json.utf8))
        #expect(overview.books.count == 3)
        #expect(overview.albums.count == 1)
        #expect(overview.books[0].effectiveNoteCount == 7)
        #expect(overview.books[0].hasNotes == true)
        #expect(overview.books[1].hasNotes == false)
        #expect(overview.books[2].effectiveNoteCount == 3)
        #expect(overview.books[2].hasNotes == true)

        #expect(WeReadPresentation.shelfFilterCount(.all, overview: overview) == 4)
        #expect(WeReadPresentation.shelfFilterCount(.ebook, overview: overview) == 3)
        #expect(WeReadPresentation.shelfFilterCount(.album, overview: overview) == 1)
        #expect(WeReadPresentation.shelfFilterCount(.withNotes, overview: overview) == 2)

        #expect(WeReadPresentation.filteredBooks(for: .all, overview: overview).map(\.bookId) == ["b1", "b2", "b3"])
        #expect(WeReadPresentation.filteredAlbums(for: .all, overview: overview).map(\.albumId) == ["a1"])
        #expect(WeReadPresentation.filteredBooks(for: .ebook, overview: overview).map(\.bookId) == ["b1", "b2", "b3"])
        #expect(WeReadPresentation.filteredAlbums(for: .ebook, overview: overview).isEmpty)
        #expect(WeReadPresentation.filteredBooks(for: .album, overview: overview).isEmpty)
        #expect(WeReadPresentation.filteredAlbums(for: .album, overview: overview).map(\.albumId) == ["a1"])
        #expect(WeReadPresentation.filteredBooks(for: .withNotes, overview: overview).map(\.bookId) == ["b1", "b3"])
        #expect(WeReadPresentation.filteredAlbums(for: .withNotes, overview: overview).isEmpty)
    }

    // MARK: - 2. WeRead Book Notes Keyword Search

    @Test func weReadBookNotesSearchFiltersByMarkThoughtAndChapter() {
        let chapters = [
            WeReadBookChapter(
                chapterUid: "c1",
                chapterTitle: "第一章 · 专注与边界",
                items: [
                    WeReadBookNoteItem(id: "n1", type: .highlight, markText: "减少界面噪音才能保持专注。", thoughtText: "保留核心 5 Tab。"),
                    WeReadBookNoteItem(id: "n2", type: .thought, markText: "行动项要尽快落地。", thoughtText: nil)
                ]
            ),
            WeReadBookChapter(
                chapterUid: "c2",
                chapterTitle: "第二章 · 慢读回流",
                items: [
                    WeReadBookNoteItem(id: "n3", type: .highlight, markText: "零散想法会在写作中汇合。", thoughtText: nil)
                ]
            )
        ]

        #expect(WeReadPresentation.totalNoteCount(in: WeReadPresentation.filterChapters(chapters, query: "   ")) == 3)

        let byMark = WeReadPresentation.filterChapters(chapters, query: "噪音")
        #expect(byMark.count == 1)
        #expect(byMark[0].items.map(\.id) == ["n1"])

        let byThought = WeReadPresentation.filterChapters(chapters, query: "5 tab")
        #expect(byThought.count == 1)
        #expect(byThought[0].items.map(\.id) == ["n1"])

        let byChapter = WeReadPresentation.filterChapters(chapters, query: "慢读")
        #expect(byChapter.count == 1)
        #expect(byChapter[0].items.map(\.id) == ["n3"])

        let noHit = WeReadPresentation.filterChapters(chapters, query: "完全不存在的词")
        #expect(noHit.isEmpty)
    }

    // MARK: - 3. WeRead TTS Speech Player State Machine

    @Test @MainActor func weReadSpeechPlayerPlayPauseNextRateAndFilterSync() async {
        let mock = DeterministicMockWeReadSpeechEngine()
        let player = WeReadSpeechPlayer(engine: mock)
        let tracks = [
            WeReadSpeechTrack(id: "t1", chapterTitle: "Ch1", spokenText: "第一条笔记", previewText: "第一条笔记"),
            WeReadSpeechTrack(id: "t2", chapterTitle: "Ch1", spokenText: "第二条笔记", previewText: "第二条笔记")
        ]

        #expect(player.state == .idle)
        #expect(player.rate == .x1_0)

        player.play(tracks: tracks)
        #expect(player.state == .playing)
        #expect(player.currentTrackID == "t1")
        #expect(player.currentIndex == 0)
        #expect(player.hasNext == true)
        #expect(mock.spokenTexts == ["第一条笔记"])
        #expect(mock.spokenRates == [.x1_0])

        // Cycle rate: 1.0x -> 1.25x -> 1.5x -> 0.8x -> 1.0x
        player.cycleRate()
        #expect(player.rate == .x1_25)
        #expect(mock.spokenRates.last == .x1_25)

        // Pause & resume
        player.togglePlayPause(tracks: tracks)
        #expect(player.state == .paused)
        #expect(mock.isPaused == true)

        player.togglePlayPause(tracks: tracks)
        #expect(player.state == .playing)
        #expect(mock.isPaused == false)

        // Next track
        player.next()
        #expect(player.currentTrackID == "t2")
        #expect(player.currentIndex == 1)
        #expect(player.hasNext == false)

        // Filter sync removes active track -> stops cleanly
        player.syncTracks([tracks[0]])
        #expect(player.state == .idle)
        #expect(player.currentTrackID == nil)

        // Auto-advance on finish reaches end and returns to idle
        player.play(tracks: tracks)
        mock.simulateFinish()
        try? await Task.sleep(for: .milliseconds(20))
        #expect(player.currentTrackID == "t2")
        mock.simulateFinish()
        try? await Task.sleep(for: .milliseconds(20))
        #expect(player.state == .idle)
    }

    // MARK: - 4. AiLookup Inline Card State Resolution

    @Test func aiLookupInlineCardStateTransitionsCleanly() {
        #expect(
            AiLookupInlineCardDisplay.resolve(
                queryText: "   ",
                activeTerm: "",
                busy: false,
                error: nil,
                result: nil,
                isCollapsed: false
            ) == .hidden
        )

        #expect(
            AiLookupInlineCardDisplay.resolve(
                queryText: "idempotent",
                activeTerm: "idempotent",
                busy: true,
                error: nil,
                result: nil,
                isCollapsed: false
            ) == .loading(term: "idempotent")
        )

        #expect(
            AiLookupInlineCardDisplay.resolve(
                queryText: "idempotent",
                activeTerm: "idempotent",
                busy: false,
                error: "网络超时",
                result: nil,
                isCollapsed: false
            ) == .error(message: "网络超时")
        )

        let lookupResult = LookupResult(
            answer: "adj. 幂等的\n解释：重复执行多次结果保持一致。",
            word: nil,
            pending: false,
            ipa: "/ˌaɪdɛmˈpoʊtənt/"
        )

        let expanded = AiLookupInlineCardDisplay.resolve(
            queryText: "idempotent",
            activeTerm: "idempotent",
            busy: false,
            error: nil,
            result: lookupResult,
            isCollapsed: false
        )
        #expect(expanded == .expanded(term: "idempotent", result: lookupResult))

        let collapsed = AiLookupInlineCardDisplay.resolve(
            queryText: "idempotent",
            activeTerm: "idempotent",
            busy: false,
            error: nil,
            result: lookupResult,
            isCollapsed: true
        )
        if case .collapsed(let term, let preview) = collapsed {
            #expect(term == "idempotent")
            #expect(preview.contains("幂等的"))
        } else {
            Issue.record("Expected collapsed state, got \(collapsed)")
        }
    }

    // MARK: - 5. Voice Recording DTO Decoding & Action-to-Todo Mapping

    @Test func voiceRecordingDecodingAnalysisParsingAndTodoDraftMapping() throws {
        let json = #"""
        {
          "id": "vr-1",
          "source": "mac_sync",
          "externalVersion": 2,
          "title": "Wave 2B 评审纪要",
          "recordedAt": 1798611600000,
          "durationMs": 1104000,
          "transcriptText": "今天对齐了 iOS 体验拉齐与浅色基线。",
          "userEdited": false,
          "waoAnalysisJson": "{\"category\":\"需求评审\",\"summary\":\"明确四项 iOS 交付范围。\",\"sections\":[{\"id\":\"sec-1\",\"type\":\"keypoints\",\"title\":\"核心要点\",\"items\":[{\"id\":\"kp-1\",\"text\":\"保持 5 Tab 不变\"}]},{\"id\":\"sec-2\",\"type\":\"actions\",\"title\":\"行动项\",\"actions\":[{\"id\":\"act-1\",\"text\":\"补齐单测并自检截图\",\"done\":false,\"todoTaskId\":null},{\"id\":\"act-2\",\"text\":\"已转化的行动项\",\"done\":false,\"todoTaskId\":\"task-99\"}]}]}"
        }
        """#
        let detail = try JSONDecoder().decode(VoiceRecordingDetail.self, from: Data(json.utf8))
        #expect(detail.id == "vr-1")
        #expect(detail.title == "Wave 2B 评审纪要")
        #expect(VoiceRecordingPresentation.formatDuration(ms: detail.durationMs) == "18 分 24 秒")
        #expect(VoiceRecordingPresentation.sourceLabel(detail.source) == "Mac 同步")

        let analysis = try #require(detail.parsedAnalysis)
        #expect(analysis.category == "需求评审")
        #expect(analysis.summary == "明确四项 iOS 交付范围。")
        #expect(analysis.keypoints.count == 1)
        #expect(analysis.actions.count == 2)
        #expect(analysis.actions[0].isAlreadyConverted == false)
        #expect(analysis.actions[1].isAlreadyConverted == true)

        let draft = VoiceRecordingPresentation.buildTodoDraft(recording: detail, action: analysis.actions[0])
        #expect(draft.title == "补齐单测并自检截图")
        #expect(draft.desc.contains("Wave 2B 评审纪要"))
        #expect(draft.desc.contains("18 分 24 秒"))
        #expect(draft.desc.contains("明确四项 iOS 交付范围。"))
    }

    // MARK: - 6. AppIcon Copy & project.yml Hard Baselines Guard

    @Test func appIconObsidianCopyAndProjectYmlBaselinesPreserved() throws {
        #expect(AppIconPreset.obsidian.badge == "沉稳")

        let testsDir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        let projectYmlURL = testsDir.deletingLastPathComponent().appendingPathComponent("project.yml")
        let content = try String(contentsOf: projectYmlURL, encoding: .utf8)

        #expect(content.contains("MARKETING_VERSION: 0.9.2"))
        #expect(content.contains("CURRENT_PROJECT_VERSION: 23"))
        #expect(content.contains("PRODUCT_BUNDLE_IDENTIFIER: cn.wayuwa.wao.iphone"))
        #expect(content.contains("INFOPLIST_KEY_UIUserInterfaceStyle: Light"))
    }
}
#endif
