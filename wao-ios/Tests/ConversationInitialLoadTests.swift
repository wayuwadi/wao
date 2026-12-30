import Foundation
import Testing
@testable import WAO
#if os(iOS)
import SwiftUI
import UIKit
#endif

@Suite("ConversationInitialLoadTests")
struct ConversationInitialLoadTests {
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
            createdAt: "2026-12-30T17:\(String(format: "%02d", seq % 60)):00",
            recalled: recalled,
            revision: 0
        )
    }

    @Test func partitionKeepsFullInitialServerPageEagerAndVirtualizesEarlierPages() {
        let singlePage = (5992...6051).map { Self.makeMessage(seq: $0, mine: $0 % 2 == 0, body: "m\($0)") }
        #expect(singlePage.count == 60)

        let singlePartition = ConversationTimelineLayout.partition(singlePage)
        #expect(singlePartition.older.isEmpty)
        #expect(singlePartition.recent.count == 60)
        #expect(singlePartition.recent.first?.seq == 5992)
        #expect(singlePartition.recent.last?.seq == 6051)

        // When earlier pages are loaded (120 messages), only messages older than the latest 60 move into LazyVStack.
        let twoPages = (5932...6051).map { Self.makeMessage(seq: $0, mine: $0 % 2 == 0, body: "m\($0)") }
        let twoPagePartition = ConversationTimelineLayout.partition(twoPages)
        #expect(twoPagePartition.older.count == 60)
        #expect(twoPagePartition.older.first?.seq == 5932)
        #expect(twoPagePartition.older.last?.seq == 5991)
        #expect(twoPagePartition.recent.count == 60)
        #expect(twoPagePartition.recent.first?.seq == 5992)
        #expect(twoPagePartition.recent.last?.seq == 6051)

        // Empty and short rooms stay completely eager with no older section.
        let emptyPartition = ConversationTimelineLayout.partition([])
        #expect(emptyPartition.older.isEmpty)
        #expect(emptyPartition.recent.isEmpty)
    }

    @Test func nearBottomToleranceAndJumpButtonGatePreventBogusDownArrow() {
        // Scrolling to "end" above 12pt bottom padding leaves a 12pt gap that must still count as near-bottom.
        #expect(ConversationTimelineLayout.isNearBottom(viewportMaxY: 6391, contentHeight: 6403))
        #expect(ConversationTimelineLayout.isNearBottom(viewportMaxY: 6379, contentHeight: 6403))
        #expect(!ConversationTimelineLayout.isNearBottom(viewportMaxY: 6378, contentHeight: 6403))

        // Never show jump-to-bottom arrow when empty, not ready, or already at bottom.
        #expect(!ConversationTimelineLayout.shouldShowJumpToBottom(atEnd: true, ready: true, hasMessages: true))
        #expect(!ConversationTimelineLayout.shouldShowJumpToBottom(atEnd: false, ready: false, hasMessages: true))
        #expect(!ConversationTimelineLayout.shouldShowJumpToBottom(atEnd: false, ready: true, hasMessages: false))
        #expect(ConversationTimelineLayout.shouldShowJumpToBottom(atEnd: false, ready: true, hasMessages: true))
    }

    @Test func largeRoomWithSoftDeleteHolesAndGapResetProducesCleanEagerPage() {
        // Simulate a 6,051-message room with soft-deleted seq holes in the latest 60-message page.
        var timeline = Timeline()
        let cachedOlder = (5800...5859).map { Self.makeMessage(seq: $0, body: "old-\($0)") }
        timeline.merge(MessagePage(reactions: nil, messages: cachedOlder, attachments: nil))
        #expect(timeline.messages.count == 60)

        // Latest page after a long gap with soft-deleted holes (missing 6010, 6011, 6045)
        let latestWithHoles = (5989...6051)
            .filter { !Set([6010, 6011, 6045]).contains($0) }
            .map { Self.makeMessage(seq: $0, body: "latest-\($0)") }
        #expect(latestWithHoles.count == 60)

        timeline.merge(MessagePage(reactions: nil, messages: latestWithHoles, attachments: nil))
        #expect(timeline.messages.count == 60)
        #expect(timeline.hasEarlier)
        #expect(timeline.messages.first?.seq == 5989)
        #expect(timeline.messages.last?.seq == 6051)

        let partition = ConversationTimelineLayout.partition(timeline.messages)
        #expect(partition.older.isEmpty)
        #expect(partition.recent.count == 60)
    }

    #if os(iOS)
    final class LargeRoomInitialLoadProtocol: URLProtocol {
        nonisolated(unsafe) static var messagesPayload: Data = Data()
        nonisolated(unsafe) static var delayMs: Int = 0

        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func stopLoading() {}

        override func startLoading() {
            let path = request.url?.path ?? ""
            let data: Data
            if path.hasSuffix("/messages") {
                data = Self.messagesPayload
            } else if path.hasSuffix("/bots") {
                data = Data(#"{"code":0,"message":"ok","data":[]}"#.utf8)
            } else if path.hasSuffix("/typing") {
                data = Data(#"{"code":0,"message":"ok","data":{"roomId":"room-6051","typers":[]}}"#.utf8)
            } else if path.contains("/read/") {
                data = Data(#"{"code":0,"message":"ok","data":null}"#.utf8)
            } else {
                data = Data(#"{"code":0,"message":"ok","data":{"rooms":[],"people":[]}}"#.utf8)
            }
            let delay = Self.delayMs
            let deliver = {
                let resp = HTTPURLResponse(
                    url: self.request.url!,
                    statusCode: 200,
                    httpVersion: nil,
                    headerFields: ["Content-Type": "application/json", "ETag": "\"v1\""]
                )!
                self.client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
                self.client?.urlProtocol(self, didLoad: data)
                self.client?.urlProtocolDidFinishLoading(self)
            }
            if delay > 0 {
                DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(delay), execute: deliver)
            } else {
                deliver()
            }
        }
    }

    private struct PushRoomHarness: View {
        let workspace: Workspace
        let chat: Conversation
        @State var path: [Conversation] = []

        var body: some View {
            TabView {
                InboxView(path: $path)
                    .tabItem { Label("消息", systemImage: "bubble.left.and.bubble.right.fill") }
            }
            .environmentObject(workspace)
            .onAppear {
                DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(60)) {
                    path.append(chat)
                }
            }
        }
    }

    private static func findConversationScrollView(in view: UIView) -> UIScrollView? {
        var found: [UIScrollView] = []
        func walk(_ node: UIView) {
            if let sv = node as? UIScrollView, !(sv is UITextView), sv.bounds.width > 300 {
                found.append(sv)
            }
            for child in node.subviews { walk(child) }
        }
        walk(view)
        return found.last
    }

    private static func canvasNonBackgroundFraction(in view: UIView) -> Double {
        let renderer = UIGraphicsImageRenderer(size: view.bounds.size)
        let img = renderer.image { _ in
            view.drawHierarchy(in: view.bounds, afterScreenUpdates: true)
        }
        guard let cg = img.cgImage else { return 0 }
        let scale = img.scale
        let w = cg.width, h = cg.height
        var raw = [UInt8](repeating: 0, count: w * h * 4)
        let cs = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: &raw, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
            space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return 0 }
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))

        let rect = CGRect(x: 16, y: 140, width: 300, height: 500)
        let x0 = max(0, Int(rect.minX * scale))
        let y0 = max(0, Int(rect.minY * scale))
        let x1 = min(w, Int(rect.maxX * scale))
        let y1 = min(h, Int(rect.maxY * scale))
        guard x1 > x0, y1 > y0 else { return 0 }
        let bgIdx = (y0 * w + x0) * 4
        let bgR = Int(raw[bgIdx]), bgG = Int(raw[bgIdx + 1]), bgB = Int(raw[bgIdx + 2])
        var diff = 0
        var total = 0
        for y in stride(from: y0, to: y1, by: 2) {
            for x in stride(from: x0, to: x1, by: 2) {
                let idx = (y * w + x) * 4
                if abs(Int(raw[idx]) - bgR) + abs(Int(raw[idx + 1]) - bgG) + abs(Int(raw[idx + 2]) - bgB) > 18 {
                    diff += 1
                }
                total += 1
            }
        }
        return total > 0 ? Double(diff) / Double(total) : 0
    }

    private static func makeSkewedTallTailMessages(startSeq: Int, count: Int) -> [Message] {
        (0..<count).map { offset in
            let seq = startSeq + offset
            let mine = offset % 2 == 0
            let isTall = offset >= count - 25
            let body: String
            if isTall {
                body = (1...18)
                    .map { "- 第 \($0) 条明细（seq \(seq)）：长 Markdown 回归验证，确保大房间打开立即可见最新消息且无白屏。" }
                    .joined(separator: "\n")
            } else {
                body = "好的 #\(seq)"
            }
            return Self.makeMessage(seq: seq, mine: mine, body: body)
        }
    }

    @MainActor
    private func verifyRoomOpenRendersImmediately(
        cachedMessages: [Message]?,
        serverMessages: [Message],
        delayMs: Int = 40
    ) async throws {
        let pageObj: [String: Any] = [
            "code": 0, "message": "ok",
            "data": [
                "messages": serverMessages.map { m -> [String: Any] in
                    [
                        "seq": m.seq, "senderId": m.senderId, "author": m.author,
                        "body": m.body, "createdAt": m.createdAt,
                        "recalled": m.recalled, "revision": m.revision
                    ]
                },
                "reactions": [], "attachments": [], "conversions": []
            ]
        ]
        LargeRoomInitialLoadProtocol.messagesPayload = try JSONSerialization.data(withJSONObject: pageObj)
        LargeRoomInitialLoadProtocol.delayMs = delayMs
        defer { LargeRoomInitialLoadProtocol.delayMs = 0 }

        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [LargeRoomInitialLoadProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://example.test")!, session: URLSession(configuration: config))
        let root = URL.temporaryDirectory.appending(path: "initload-" + String.requestID)
        defer { try? FileManager.default.removeItem(at: root) }
        let profile = AuthSession(
            accountId: "acc-initload",
            member: Member(id: "demo", name: "阿林", initial: "林", color: "#4358d6", role: "成员")
        )
        let workspace = Workspace(profile: profile, api: api, root: root, network: NetworkMonitor(initialOnline: true))
        workspace.loadedInbox = true
        let latestSeq = serverMessages.last?.seq ?? 6051
        workspace.inbox = Inbox(
            rooms: [
                Room(
                    id: "room-6051", title: "娃弟", updatedAt: "2026-12-30T17:59:00",
                    direct: true, pinned: false, muted: false, unread: 0, lastSeq: latestSeq, readSeq: latestSeq,
                    joinedSeq: 0, latestUnreadSeq: nil, preview: "最新消息", manualUnread: false, avatarVersion: nil
                )
            ],
            people: [
                Inbox.Person(roomId: "room-6051", memberId: "demo", name: "阿林", avatarVersion: nil, joinedSeq: 0, readSeq: latestSeq),
                Inbox.Person(roomId: "room-6051", memberId: "peer", name: "娃弟", avatarVersion: nil, joinedSeq: 0, readSeq: latestSeq)
            ]
        )
        if let cachedMessages {
            var cached = Timeline()
            cached.merge(MessagePage(reactions: [], messages: cachedMessages, attachments: [], conversions: []))
            workspace.storeTimeline(cached, in: "room-6051")
        }

        let chat = Conversation(id: "room-6051", name: "娃弟", direct: true)
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        let window = scene.map { UIWindow(windowScene: $0) } ?? UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
        window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = UIHostingController(
            rootView: PushRoomHarness(workspace: workspace, chat: chat)
                .environment(\.scenePhase, .active)
                .preferredColorScheme(.light)
        )
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }

        try await Task.sleep(for: .milliseconds(700))
        window.layoutIfNeeded()

        let nonBg = Self.canvasNonBackgroundFraction(in: window)
        #expect(nonBg > 0.10, "Message canvas must render immediately without blank white screen (got nonBg=\(nonBg))")

        let sv = try #require(Self.findConversationScrollView(in: window))
        let visibleBottom = sv.contentOffset.y + sv.bounds.height - sv.adjustedContentInset.bottom
        let gapToBottom = sv.contentSize.height - visibleBottom
        #expect(gapToBottom <= ConversationTimelineLayout.nearBottomTolerance,
                "ScrollView must be anchored near bottom on initial open (gapToBottom=\(gapToBottom))")
    }

    @MainActor @Test func uncached60MessageSkewedTallTailRendersImmediatelyWithoutBlankCanvas() async throws {
        // Exact reproducer: previously yielded nonBg == 0.0000 (blank white canvas) because
        // ConversationView swapped VStack(<=30) -> LazyVStack(>30) with defaultScrollAnchor(.bottom).
        let serverMsgs = Self.makeSkewedTallTailMessages(startSeq: 5992, count: 60)
        try await verifyRoomOpenRendersImmediately(cachedMessages: nil, serverMessages: serverMsgs)
    }

    @MainActor @Test func cached60MessageSkewedTallTailAndGapResetRenderImmediately() async throws {
        let serverMsgs = Self.makeSkewedTallTailMessages(startSeq: 5992, count: 60)
        try await verifyRoomOpenRendersImmediately(cachedMessages: serverMsgs, serverMessages: serverMsgs)

        // Cached older window (5800...5859) followed by large gap reset to (5992...6051)
        let staleCached = Self.makeSkewedTallTailMessages(startSeq: 5800, count: 60)
        try await verifyRoomOpenRendersImmediately(cachedMessages: staleCached, serverMessages: serverMsgs, delayMs: 120)
    }
    #endif
}
