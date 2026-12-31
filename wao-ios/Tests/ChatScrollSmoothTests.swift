import Foundation
import Testing
@testable import WAO
#if os(iOS)
import SwiftUI
import UIKit
#endif

@Suite("ChatScrollSmoothTests")
struct ChatScrollSmoothTests {
    private static func makeMessage(
        seq: Int,
        mine: Bool = false,
        body: String = "消息",
        recalled: Bool = false
    ) -> Message {
        Message(
            seq: seq,
            senderId: mine ? "demo" : "peer",
            author: mine ? "阿林" : "娃弟",
            body: body,
            createdAt: "2026-12-31T15:\(String(format: "%02d", seq % 60)):00",
            recalled: recalled,
            revision: 0
        )
    }

    // MARK: - 1. Drag & Deceleration State Lock (Never Steal User Inertia)

    @Test func draggingOrDeceleratingNeverAllowsBackgroundAutoScrollOrContentGrowthPull() {
        var state = ChatScrollAnchorStateMachine()
        #expect(state.isAtBottom)
        #expect(!state.isUserInteracting)

        // Settled at bottom: new message or async image growth may follow bottom.
        #expect(state.shouldAutoScrollOnTimelineUpdate(latestSeqChanged: true, isInitialReady: false, isGapReset: false))
        #expect(state.shouldAutoFollowOnContentGrowth(previousContentHeight: 1200, currentContentHeight: 1320))

        // User starts dragging upward -> strict lock!
        state.beginDragging()
        #expect(state.isUserDragging)
        #expect(state.isUserInteracting)
        #expect(!state.shouldAutoScrollOnTimelineUpdate(latestSeqChanged: true, isInitialReady: false, isGapReset: false))
        #expect(!state.shouldAutoScrollOnTimelineUpdate(latestSeqChanged: true, isInitialReady: true, isGapReset: true))
        #expect(!state.shouldAutoFollowOnContentGrowth(previousContentHeight: 1200, currentContentHeight: 1440))

        // User lifts finger with momentum (decelerating) -> lock stays active!
        state.endDragging(willDecelerate: true)
        #expect(!state.isUserDragging)
        #expect(state.isUserDecelerating)
        #expect(state.isUserInteracting)
        #expect(!state.shouldAutoScrollOnTimelineUpdate(latestSeqChanged: true, isInitialReady: false, isGapReset: false))
        #expect(!state.shouldAutoFollowOnContentGrowth(previousContentHeight: 1200, currentContentHeight: 1440))

        // Deceleration finishes while scrolled up reading history -> still MUST NOT pull back to bottom!
        _ = state.updateBottomState(
            contentOffsetY: 320,
            viewportHeight: 680,
            topInset: 4,
            bottomInset: 4,
            contentHeight: 2400
        )
        state.endDecelerating()
        #expect(!state.isUserInteracting)
        #expect(!state.isAtBottom)
        #expect(!state.shouldAutoScrollOnTimelineUpdate(latestSeqChanged: true, isInitialReady: false, isGapReset: false))
        #expect(!state.shouldAutoFollowOnContentGrowth(previousContentHeight: 2400, currentContentHeight: 2560))

        // Background receipt / presence / typing updates (latestSeqChanged == false) also never trigger scroll even at bottom.
        _ = state.updateBottomState(
            contentOffsetY: 1724,
            viewportHeight: 680,
            topInset: 4,
            bottomInset: 4,
            contentHeight: 2400
        )
        #expect(state.isAtBottom)
        #expect(!state.shouldAutoScrollOnTimelineUpdate(latestSeqChanged: false, isInitialReady: false, isGapReset: false))
    }

    @Test func loadingEarlierOrJumpingToHistoryBlocksAutoBottomPull() {
        var state = ChatScrollAnchorStateMachine()
        state.isLoadingEarlier = true
        #expect(!state.shouldAutoScrollOnTimelineUpdate(latestSeqChanged: true, isInitialReady: false, isGapReset: false))
        #expect(!state.shouldAutoFollowOnContentGrowth(previousContentHeight: 1000, currentContentHeight: 1500))

        state.isLoadingEarlier = false
        state.isJumpingToHistory = true
        #expect(!state.shouldAutoScrollOnTimelineUpdate(latestSeqChanged: true, isInitialReady: false, isGapReset: false))
        #expect(!state.shouldAutoFollowOnContentGrowth(previousContentHeight: 1000, currentContentHeight: 1500))
    }

    // MARK: - 2. History Prepend Physical ContentOffset Anchoring

    @Test func prependContentOffsetPreservesExactAnchorViewportY() {
        // Before prepend: anchor row #5992 sits at minY = 56pt, table contentOffset.y = 12pt.
        // Viewport-relative Y of row #5992 is 56 - 12 = 44pt from top of viewport.
        // After prepending 60 older messages (+4,820pt above), row #5992 moves to newAnchorMinY = 4876pt.
        let targetY = ChatScrollAnchorStateMachine.prependContentOffsetY(
            oldAnchorMinY: 56,
            oldContentOffsetY: 12,
            newAnchorMinY: 4876,
            minOffsetY: -4,
            maxOffsetY: 8200
        )
        // New viewport-relative Y = 4876 - targetY == 44pt (0.0pt jump!)
        #expect(targetY == 4832)
        #expect((4876 - targetY) == (56 - 12))

        // Clamping protects against out-of-bounds offsets.
        let clampedLow = ChatScrollAnchorStateMachine.prependContentOffsetY(
            oldAnchorMinY: 200,
            oldContentOffsetY: 0,
            newAnchorMinY: 50,
            minOffsetY: -4,
            maxOffsetY: 1000
        )
        #expect(clampedLow == -4)
    }

    // MARK: - 3. Deterministic Non-Zero Media Placeholder Sizing

    @Test func mediaPlaceholdersHaveStableNonZeroDimensionsAndMatchCachedAspectRatio() {
        // Uncached classic image & video always reserve stable non-zero boxes (never 0pt or 36pt).
        let uncachedImage = ChatMediaPlaceholderSizing.classicMediaSize(cachedNaturalSize: nil)
        #expect(uncachedImage.width >= 120)
        #expect(uncachedImage.height >= 120)
        #expect(ChatMediaPlaceholderSizing.videoFallback.width >= 120)
        #expect(ChatMediaPlaceholderSizing.videoFallback.height >= 120)

        let uncachedCompact = ChatMediaPlaceholderSizing.compactSingleSize(cachedNaturalSize: nil)
        #expect(uncachedCompact.width >= 120)
        #expect(uncachedCompact.height >= 90)

        // Cached natural size produces identical dimensions before and after decode (0pt expansion delta).
        let sizeCache = ChatImageSizeCache(capacity: 32)
        sizeCache.store(width: 1200, height: 1600, for: "received/room-1/10/0")
        let cached = sizeCache.size(for: "received/room-1/10/0")
        #expect(cached == ChatMediaSize(width: 1200, height: 1600))

        let placeholderBox = ChatMediaPlaceholderSizing.classicMediaSize(cachedNaturalSize: cached)
        let loadedBox = ChatMediaPlaceholderSizing.classicMediaSize(
            cachedNaturalSize: ChatMediaSize(width: 1200, height: 1600)
        )
        #expect(placeholderBox == loadedBox)
        #expect(placeholderBox.width == 180)
        #expect(placeholderBox.height == 240)
    }

    // MARK: - 4. Bounded LRU Cache & Hot-Path Parsing Cache

    @Test func boundedLRUCacheEnforcesCapacityAndEvictsLeastRecentlyUsed() {
        let cache = BoundedLRUCache<String, Int>(capacity: 3)
        cache.set(1, for: "a")
        cache.set(2, for: "b")
        cache.set(3, for: "c")
        #expect(cache.count == 3)

        // Touch "a" so "b" becomes least recently used.
        #expect(cache.get("a") == 1)
        cache.set(4, for: "d")

        #expect(cache.count == 3)
        #expect(cache.get("b") == nil)
        #expect(cache.get("a") == 1)
        #expect(cache.get("c") == 3)
        #expect(cache.get("d") == 4)
    }

    @Test func rowHeightCacheQuantizesWidthAndRejectsInvalidValues() {
        let heightCache = ChatRowHeightCache(capacity: 10)
        let key1 = ChatRowHeightKey(rowId: "r1:m:1", fingerprint: 42, width: 393.0, contentSizeCategory: "large")
        let key2 = ChatRowHeightKey(rowId: "r1:m:1", fingerprint: 42, width: 393.4, contentSizeCategory: "large")
        #expect(key1 == key2)

        heightCache.store(128.5, for: key1)
        #expect(heightCache.height(for: key2) == 128.5)

        // Invalid heights are ignored.
        let badKey = ChatRowHeightKey(rowId: "r1:m:2", fingerprint: 1, width: 393, contentSizeCategory: "large")
        heightCache.store(0, for: badKey)
        heightCache.store(.nan, for: badKey)
        heightCache.store(.infinity, for: badKey)
        #expect(heightCache.height(for: badKey) == nil)
    }

    @Test func parsedContentCacheAvoidsRepeatedParsingOnScrollHotPath() {
        let cache = ChatParsedContentCache(capacity: 16)
        var mdComputeCount = 0
        let sample = "## 标题\n- 第一条\n- 第二条"

        let doc1 = cache.markdownDocument(body: sample, richBody: nil) {
            mdComputeCount += 1
            return ChatRichTextMarkdown.parseDocument(body: sample, richBody: nil)
        }
        let doc2 = cache.markdownDocument(body: sample, richBody: nil) {
            mdComputeCount += 1
            return ChatRichTextMarkdown.parseDocument(body: sample, richBody: nil)
        }
        #expect(doc1 == doc2)
        #expect(mdComputeCount == 1)
        #expect(cache.markdownCount == 1)

        var linkComputeCount = 0
        let linkText = "请查看 https://example.com/docs"
        let seg1 = cache.linkSegments(text: linkText, richBody: nil, parseMarkdown: true, allowMailto: true) {
            linkComputeCount += 1
            return TextLinkParser.segments(from: linkText, richBody: nil, parseMarkdown: true, allowMailto: true)
        }
        let seg2 = cache.linkSegments(text: linkText, richBody: nil, parseMarkdown: true, allowMailto: true) {
            linkComputeCount += 1
            return TextLinkParser.segments(from: linkText, richBody: nil, parseMarkdown: true, allowMailto: true)
        }
        #expect(seg1 == seg2)
        #expect(linkComputeCount == 1)
    }

    @Test func rowHeightEstimatorProducesMonotonicEstimatesAcrossMessageTypes() {
        let recalled = Self.makeMessage(seq: 1, body: "", recalled: true)
        let shortText = Self.makeMessage(seq: 2, body: "好的")
        let longMarkdown = Self.makeMessage(
            seq: 3,
            body: (1...12).map { "- 第 \($0) 项详细说明内容用于估算行高" }.joined(separator: "\n")
        )

        let hRecalled = ChatRowHeightEstimator.estimateMessageHeight(
            message: recalled, files: [], reactionsCount: 0, conversionsCount: 0, containerWidth: 393
        )
        let hShort = ChatRowHeightEstimator.estimateMessageHeight(
            message: shortText, files: [], reactionsCount: 0, conversionsCount: 0, containerWidth: 393
        )
        let hLong = ChatRowHeightEstimator.estimateMessageHeight(
            message: longMarkdown, files: [], reactionsCount: 2, conversionsCount: 1, containerWidth: 393
        )

        #expect(hRecalled < hShort)
        #expect(hShort < hLong)
        #expect(hLong > 260)
    }

    @Test func nativeEligibilityAndDeferredTableMutationRules() {
        let plain = Self.makeMessage(seq: 10, body: "这是一条普通文本消息 https://example.com @娃哥")
        #expect(ChatNativeEligibility.canUseNativeTextCell(message: plain, files: [], reactionsCount: 0, conversionsCount: 0))

        // Recalled, reactions, conversions, and attachments route to isolated rich cell.
        let recalled = Self.makeMessage(seq: 11, body: "", recalled: true)
        #expect(!ChatNativeEligibility.canUseNativeTextCell(message: recalled, files: [], reactionsCount: 0, conversionsCount: 0))
        #expect(!ChatNativeEligibility.canUseNativeTextCell(message: plain, files: [], reactionsCount: 1, conversionsCount: 0))
        #expect(!ChatNativeEligibility.canUseNativeTextCell(message: plain, files: [], reactionsCount: 0, conversionsCount: 1))

        let attachment = Attachment(seq: 12, idx: 0, fileName: "photo.jpg", mediaType: "image/jpeg")
        #expect(!ChatNativeEligibility.canUseNativeTextCell(message: plain, files: [attachment], reactionsCount: 0, conversionsCount: 0))

        // Deferral state machine blocks all table mutations during drag/deceleration.
        var state = ChatScrollAnchorStateMachine()
        #expect(!state.shouldDeferTableMutation)
        state.beginDragging()
        #expect(state.shouldDeferTableMutation)
        state.endDragging(willDecelerate: true)
        #expect(state.shouldDeferTableMutation)
        state.endDecelerating()
        #expect(!state.shouldDeferTableMutation)
    }

    @Test func twoHundredMixedMessagesParsingAndEstimationStaysWellUnder4msPerCell() {
        let count = 240
        let messages: [Message] = (1...count).map { idx in
            switch idx % 4 {
            case 0:
                return Self.makeMessage(seq: idx, mine: true, body: "收到 #\(idx)，马上处理 @娃弟")
            case 1:
                return Self.makeMessage(seq: idx, mine: false, body: "请看文档 https://wao.example/docs/\(idx) 和进度同步")
            case 2:
                return Self.makeMessage(
                    seq: idx,
                    mine: false,
                    body: "## 本周进展 #\(idx)\n- 完成核心模块压测\n- 优化 `ChatScrollEngine` 缓存命中\n> 保持 120Hz 零掉帧"
                )
            default:
                return Self.makeMessage(seq: idx, mine: true, body: "第 \(idx) 条常规沟通消息，测试长文本换行和缓存性能表现。")
            }
        }

        ChatParsedContentCache.shared.clear()
        let coldStart = Date().timeIntervalSinceReferenceDate
        for msg in messages {
            _ = ChatRichTextMarkdown.parseDocument(body: msg.body, richBody: msg.richBody)
            _ = TextLinkParser.segments(from: msg.body, richBody: msg.richBody)
            _ = ChatRowHeightEstimator.estimateMessageHeight(
                message: msg, files: [], reactionsCount: 0, conversionsCount: 0, containerWidth: 393
            )
        }
        let coldElapsedMs = (Date().timeIntervalSinceReferenceDate - coldStart) * 1000.0
        let coldPerCellMs = coldElapsedMs / Double(count)

        let warmStart = Date().timeIntervalSinceReferenceDate
        for msg in messages {
            _ = ChatRichTextMarkdown.parseDocument(body: msg.body, richBody: msg.richBody)
            _ = TextLinkParser.segments(from: msg.body, richBody: msg.richBody)
        }
        let warmElapsedMs = (Date().timeIntervalSinceReferenceDate - warmStart) * 1000.0
        let warmPerCellMs = warmElapsedMs / Double(count)

        #expect(coldPerCellMs < 4.0, "Cold parse+estimate must stay < 4ms/cell (got \(coldPerCellMs)ms/cell)")
        #expect(warmPerCellMs < 0.25, "Warm cached parse must stay < 0.25ms/cell (got \(warmPerCellMs)ms/cell)")
    }

    // MARK: - 5. Live UIKit UITableView Prepend, Native Cell 120Hz Budget & Non-Stealing Verification

    #if os(iOS)
    @MainActor @Test func nativeTextLayoutEngine220MixedMessagesMeets120Hz4msCellBudget() {
        let engine = ChatNativeTextLayoutEngine(capacity: 400)
        let count = 220
        let propsList: [ChatNativeMessageProps] = (1...count).map { idx in
            let body: String
            switch idx % 4 {
            case 0:
                body = "好的，收到 #\(idx)"
            case 1:
                body = "详情见 https://wao.example/item/\(idx) 请 @娃弟 确认"
            case 2:
                body = "## 方案总结 #\(idx)\n- 原生 `UITableViewCell` 零 SwiftUI 重建\n- 预计算 `NSAttributedString` 与精确行高\n> 目标 120Hz 零卡顿"
            default:
                body = "第 \(idx) 条多行普通消息，用来模拟真实手机端上下快速滑动时的变高文本布局测量与缓存命中性能。"
            }
            return ChatNativeMessageProps(
                seq: idx,
                mine: idx % 2 == 0,
                author: idx % 2 == 0 ? "阿林" : "娃弟",
                senderId: idx % 2 == 0 ? "demo" : "peer",
                isBot: false,
                botVersion: nil,
                avatarSource: idx % 2 == 0 ? "demo" : "peer",
                avatarVersion: nil,
                avatarBotRoom: nil,
                avatarKey: "-false-0-demo",
                body: body,
                richBody: nil,
                shortTime: "16:30",
                revision: 0,
                quotePreview: idx % 5 == 0 ? "引用上一条讨论要点 #\(idx - 1)" : nil,
                isQuoteDeleted: false,
                receiptLabel: idx % 2 == 0 ? "已读" : nil,
                receiptUnread: 0,
                selecting: false,
                isSelected: false,
                isActionHighlighted: false,
                isJumpHighlighted: false,
                fingerprint: idx
            )
        }

        let coldStart = CFAbsoluteTimeGetCurrent()
        for props in propsList {
            let layout = engine.layout(for: props, containerWidth: 393, contentSizeCategory: "large")
            #expect(layout.totalHeight >= 56)
            #expect(layout.bubbleSize.height > 20)
        }
        let coldMsPerCell = ((CFAbsoluteTimeGetCurrent() - coldStart) * 1000.0) / Double(count)

        #expect(engine.cachedCount == count)

        let warmStart = CFAbsoluteTimeGetCurrent()
        for props in propsList {
            let layout = engine.layout(for: props, containerWidth: 393, contentSizeCategory: "large")
            #expect(layout.totalHeight >= 56)
        }
        let warmMsPerCell = ((CFAbsoluteTimeGetCurrent() - warmStart) * 1000.0) / Double(count)

        print("ChatNativeTextLayoutEngine 220-msg benchmark: cold=\(String(format: "%.3f", coldMsPerCell))ms/cell, warm=\(String(format: "%.4f", warmMsPerCell))ms/cell")
        #expect(coldMsPerCell < 4.0, "Cold native cell layout must be < 4.0ms/cell (got \(coldMsPerCell)ms)")
        #expect(warmMsPerCell < 0.1, "Warm cached native cell layout must be < 0.1ms/cell (got \(warmMsPerCell)ms)")
    }
    final class ScrollSmoothProtocol: URLProtocol {
        nonisolated(unsafe) static var latestPageData: Data = Data()
        nonisolated(unsafe) static var earlierPageData: Data = Data()
        nonisolated(unsafe) static var inboxData: Data = Data(#"{"code":0,"message":"ok","data":{"rooms":[],"people":[]}}"#.utf8)

        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func stopLoading() {}

        override func startLoading() {
            let path = request.url?.path ?? ""
            let query = request.url?.query ?? ""
            let data: Data
            if path.hasSuffix("/messages") {
                data = query.contains("before=") ? Self.earlierPageData : Self.latestPageData
            } else if path.hasSuffix("/bots") {
                data = Data(#"{"code":0,"message":"ok","data":[]}"#.utf8)
            } else if path.hasSuffix("/typing") {
                data = Data(#"{"code":0,"message":"ok","data":{"roomId":"room-smooth","typers":[]}}"#.utf8)
            } else if path.contains("/read/") {
                data = Data(#"{"code":0,"message":"ok","data":null}"#.utf8)
            } else {
                data = Self.inboxData
            }
            let resp = HTTPURLResponse(
                url: request.url!,
                statusCode: 200,
                httpVersion: nil,
                headerFields: ["Content-Type": "application/json", "ETag": "\"v-smooth\""]
            )!
            client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        }
    }

    private static func findChatTableView(in view: UIView) -> UITableView? {
        if let tv = view as? UITableView, tv.bounds.width > 300 {
            return tv
        }
        for child in view.subviews {
            if let found = findChatTableView(in: child) { return found }
        }
        return nil
    }

    @MainActor @Test func uiTableViewScrolledUpHistoryIsNotYankedByNewMessageArrival() async throws {
        let initialMessages = (101...160).map { seq in
            Self.makeMessage(
                seq: seq,
                mine: seq % 2 == 0,
                body: seq % 3 == 0
                    ? "第 \(seq) 条较长消息，包含多行正文用于验证滚动高度缓存和历史浏览稳定性。\n第二行内容继续填充高度。"
                    : "消息 #\(seq)"
            )
        }
        let encodePage: ([Message]) throws -> Data = { msgs in
            let obj: [String: Any] = [
                "code": 0, "message": "ok",
                "data": [
                    "messages": msgs.map { m -> [String: Any] in
                        [
                            "seq": m.seq, "senderId": m.senderId, "author": m.author,
                            "body": m.body, "createdAt": m.createdAt,
                            "recalled": m.recalled, "revision": m.revision
                        ]
                    },
                    "reactions": [], "attachments": [], "conversions": []
                ]
            ]
            return try JSONSerialization.data(withJSONObject: obj)
        }
        ScrollSmoothProtocol.latestPageData = try encodePage(initialMessages)
        ScrollSmoothProtocol.earlierPageData = try encodePage([])

        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ScrollSmoothProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://example.test")!, session: URLSession(configuration: config))
        let root = URL.temporaryDirectory.appending(path: "smooth-" + String.requestID)
        defer { try? FileManager.default.removeItem(at: root) }

        let profile = AuthSession(
            accountId: "acc-smooth",
            member: Member(id: "demo", name: "阿林", initial: "林", color: "#4358d6", role: "成员")
        )
        let workspace = Workspace(profile: profile, api: api, root: root, network: NetworkMonitor(initialOnline: true))
        workspace.loadedInbox = true
        workspace.inbox = Inbox(
            rooms: [
                Room(
                    id: "room-smooth", title: "娃弟", updatedAt: "2026-12-31T15:59:00",
                    direct: true, pinned: false, muted: false, unread: 0, lastSeq: 160, readSeq: 160,
                    joinedSeq: 0, latestUnreadSeq: nil, preview: "消息 #160", manualUnread: false, avatarVersion: nil
                )
            ],
            people: [
                Inbox.Person(roomId: "room-smooth", memberId: "demo", name: "阿林", avatarVersion: nil, joinedSeq: 0, readSeq: 160),
                Inbox.Person(roomId: "room-smooth", memberId: "peer", name: "娃弟", avatarVersion: nil, joinedSeq: 0, readSeq: 160)
            ]
        )

        var timeline = Timeline()
        timeline.merge(MessagePage(reactions: [], messages: initialMessages, attachments: [], conversions: []))
        let chat = Conversation(id: "room-smooth", name: "娃弟", direct: true)

        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        let window = scene.map { UIWindow(windowScene: $0) } ?? UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
        window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = UIHostingController(
            rootView: NavigationStack {
                ConversationView(chat: chat, initial: timeline, initialReadSeq: 160)
                    .environmentObject(workspace)
            }
            .environment(\.scenePhase, .active)
            .preferredColorScheme(.light)
        )
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }

        try await Task.sleep(for: .milliseconds(450))
        window.layoutIfNeeded()

        let tableView = try #require(Self.findChatTableView(in: window))
        #expect(tableView.numberOfRows(inSection: 0) >= 60)
        #expect(tableView.prefetchDataSource != nil, "UITableView must wire UITableViewDataSourcePrefetching")
        #expect(tableView.selfSizingInvalidation == .enabled, "Must not use .enabledIncludingConstraints cascading Auto Layout")
        let visibleNativeCount = tableView.visibleCells.filter { $0 is ChatNativeTextMessageCell }.count
        #expect(visibleNativeCount > 0, "Standard text messages must render via zero-SwiftUI ChatNativeTextMessageCell")

        // Scroll upward into history (away from bottom).
        let scrolledUpY = max(0, tableView.contentOffset.y - 900)
        tableView.setContentOffset(CGPoint(x: 0, y: scrolledUpY), animated: false)
        tableView.delegate?.scrollViewDidScroll?(tableView)
        try await Task.sleep(for: .milliseconds(120))
        let offsetBeforeArrival = tableView.contentOffset.y

        // Simulate a new message arriving in the background while user is reading history.
        let withNewMessage = initialMessages + [Self.makeMessage(seq: 161, mine: false, body: "后台新消息 #161")]
        ScrollSmoothProtocol.latestPageData = try encodePage(withNewMessage)
        ScrollSmoothProtocol.inboxData = Data("""
        {"code":0,"message":"ok","data":{"rooms":[{"id":"room-smooth","title":"娃弟","updatedAt":"2026-12-31T16:00:00","direct":true,"pinned":false,"muted":false,"unread":1,"lastSeq":161,"readSeq":160,"joinedSeq":0,"latestUnreadSeq":161,"preview":"后台新消息 #161","manualUnread":false}],"people":[{"roomId":"room-smooth","memberId":"demo","name":"阿林","joinedSeq":0,"readSeq":160},{"roomId":"room-smooth","memberId":"peer","name":"娃弟","joinedSeq":0,"readSeq":160}]}}
        """.utf8)
        await workspace.refreshInbox()

        try await Task.sleep(for: .milliseconds(350))
        window.layoutIfNeeded()

        // Reading position MUST stay anchored where the user was (NOT yanked to bottom!).
        let offsetAfterArrival = tableView.contentOffset.y
        #expect(abs(offsetAfterArrival - offsetBeforeArrival) < 24.0,
                "Background new message must not yank scrolled-up reader back to bottom (before=\(offsetBeforeArrival), after=\(offsetAfterArrival))")
    }
    #endif
}
