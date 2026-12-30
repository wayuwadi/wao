import Foundation
import Testing
@testable import WAO

@Suite("ChatPolish3ItemsTests")
struct ChatPolish3ItemsTests {
    private func makeTempDir() -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("wao-chat-polish-\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func makeProfile(account: String = "acc1", id: String = "m1", name: String = "娃哥") -> AuthSession {
        AuthSession(
            accountId: account,
            member: Member(id: id, name: name, initial: String(name.prefix(1)), color: "#5665E9", role: "成员")
        )
    }

    // MARK: - 1. Self-Chat Entry & Idempotent Jump

    @MainActor
    @Test func selfChatOpenCallsEndpointWhenUncachedAndReusesCachedRoom() async throws {
        final class SelfChatMockProtocol: URLProtocol, @unchecked Sendable {
            static let lock = NSLock()
            static var selfPostCount = 0
            static var inboxPayload: Data = Data()

            override class func canInit(with request: URLRequest) -> Bool { true }
            override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

            override func startLoading() {
                let path = request.url?.path ?? ""
                let method = request.httpMethod ?? "GET"
                let response = HTTPURLResponse(
                    url: request.url!,
                    statusCode: 200,
                    httpVersion: nil,
                    headerFields: ["Content-Type": "application/json"]
                )!
                let data: Data
                if method == "POST", path == "/api/conversations/self" {
                    Self.lock.withLock { Self.selfPostCount += 1 }
                    data = Data(#"{"code":0,"data":"self-room-001"}"#.utf8)
                } else if method == "GET", path == "/api/conversations" {
                    data = Self.lock.withLock { Self.inboxPayload }
                } else {
                    data = Data(#"{"code":0,"data":null}"#.utf8)
                }
                client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: data)
                client?.urlProtocolDidFinishLoading(self)
            }

            override func stopLoading() {}
        }

        SelfChatMockProtocol.lock.withLock {
            SelfChatMockProtocol.selfPostCount = 0
            SelfChatMockProtocol.inboxPayload = Data(#"""
        {
          "code": 0,
          "data": {
            "rooms": [
              {
                "id": "self-room-001",
                "title": "我",
                "updatedAt": "2026-12-30T10:00:00",
                "direct": true,
                "pinned": false,
                "muted": false,
                "unread": 0,
                "lastSeq": 3,
                "readSeq": 3,
                "joinedSeq": 0,
                "preview": "记录一条想法",
                "isSelfChat": true
              }
            ],
            "people": [
              {
                "roomId": "self-room-001",
                "memberId": "m1",
                "name": "娃哥",
                "avatarVersion": 5,
                "joinedSeq": 0,
                "readSeq": 3
              }
            ]
          }
        }
        """#.utf8)
        }

        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [SelfChatMockProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://wao.example.test")!, session: URLSession(configuration: config))
        let network = NetworkMonitor(initialOnline: true)
        let root = makeTempDir()
        defer { try? FileManager.default.removeItem(at: root) }

        let space = Workspace(profile: makeProfile(), api: api, root: root, network: network)

        // First open: no cached selfChatRoom -> calls POST /api/conversations/self
        let first = try await space.openSelfChat()
        #expect(first.id == "self-room-001")
        #expect(first.name == "娃哥")
        #expect(first.direct == true)
        let countAfterFirst = SelfChatMockProtocol.lock.withLock { SelfChatMockProtocol.selfPostCount }
        #expect(countAfterFirst == 1)

        // Let background refresh settle, then refresh inbox so selfChatRoom is cached with isSelfChat = true
        try? await Task.sleep(for: .milliseconds(25))
        await space.refreshInbox()
        #expect(space.selfChatRoom?.id == "self-room-001")
        #expect(space.selfChatRoom?.isSelfChat == true)
        #expect(space.myAvatarVersion == 5)
        if let room = space.selfChatRoom {
            #expect(space.roomTitle(for: room) == "娃哥")
        }

        // Second open: reuses cached selfChatRoom without extra POST
        let second = try await space.openSelfChat()
        #expect(second.id == "self-room-001")
        let countAfterSecond = SelfChatMockProtocol.lock.withLock { SelfChatMockProtocol.selfPostCount }
        #expect(countAfterSecond == 1)

        // Offline reuse works when cached on disk
        let offlineSpace = Workspace(
            profile: makeProfile(),
            api: api,
            root: root,
            network: NetworkMonitor(initialOnline: false)
        )
        let offlineReused = try await offlineSpace.openSelfChat()
        #expect(offlineReused.id == "self-room-001")
    }

    @MainActor
    @Test func selfChatOpenOfflineWithoutCacheThrowsClearError() async {
        let api = APIClient(baseURL: URL(string: "https://wao.example.test")!)
        let network = NetworkMonitor(initialOnline: false)
        let root = makeTempDir()
        defer { try? FileManager.default.removeItem(at: root) }

        let space = Workspace(profile: makeProfile(), api: api, root: root, network: network)
        do {
            _ = try await space.openSelfChat()
            Issue.record("Expected offline error when self-chat is uncached")
        } catch {
            #expect(error.localizedDescription.contains("离线"))
        }
    }

    // MARK: - 2. Message Conversion Toggle Cancel & Rollback

    @Test func messageActionMenuShowsToggleCancelForConvertedTodoAndNote() {
        let msg = Message(
            seq: 5,
            senderId: "m1",
            author: "娃哥",
            body: "周五前完成 iOS 聊天手感优化",
            createdAt: "2026-12-30T11:00:00",
            quote: nil,
            quoteAuthor: nil,
            recalled: false,
            revision: 1
        )
        let unconverted = ChatMessageMenuModel.layout(
            for: msg, mine: true, files: [], hasOwnTodo: false, hasOwnNote: false, selecting: false
        )
        let todoIdle = unconverted.quickCards.first { $0.kind == .collect }
        let noteIdle = unconverted.quickCards.first { $0.kind == .note }
        #expect(todoIdle?.title == "转待办")
        #expect(todoIdle?.systemImage == "checkmark.square")
        #expect(todoIdle?.isActive == false)
        #expect(todoIdle?.isDisabled == false)
        #expect(noteIdle?.title == "转小记")
        #expect(noteIdle?.systemImage == "note.text")
        #expect(noteIdle?.isActive == false)

        let converted = ChatMessageMenuModel.layout(
            for: msg, mine: true, files: [], hasOwnTodo: true, hasOwnNote: true, selecting: false
        )
        let todoActive = converted.quickCards.first { $0.kind == .collect }
        let noteActive = converted.quickCards.first { $0.kind == .note }
        #expect(todoActive?.title == "取消转待办")
        #expect(todoActive?.shortTitle == "取消转待办")
        #expect(todoActive?.systemImage == "checkmark.square.fill")
        #expect(todoActive?.isActive == true)
        #expect(todoActive?.isDisabled == false)
        #expect(noteActive?.title == "取消转小记")
        #expect(noteActive?.shortTitle == "取消转小记")
        #expect(noteActive?.systemImage == "doc.text.fill")
        #expect(noteActive?.isActive == true)
        #expect(noteActive?.isDisabled == false)
    }

    @MainActor
    @Test func cancelConversionCallsDeleteWithDeleteTargetAndRollsBackOnError() async throws {
        final class CancelConversionProtocol: URLProtocol, @unchecked Sendable {
            static let lock = NSLock()
            static var shouldFail = false
            static var deleteRequests: [(path: String, query: String?)] = []

            override class func canInit(with request: URLRequest) -> Bool { true }
            override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

            override func startLoading() {
                let method = request.httpMethod ?? "GET"
                let path = request.url?.path ?? ""
                let query = request.url?.query
                let fail: Bool = Self.lock.withLock {
                    if method == "DELETE" {
                        Self.deleteRequests.append((path, query))
                    }
                    return Self.shouldFail
                }

                let statusCode = (method == "DELETE" && fail) ? 500 : 200
                let body = (method == "DELETE" && fail)
                    ? #"{"code":50000,"message":"服务暂不可用"}"#
                    : #"{"code":0,"data":null}"#
                let response = HTTPURLResponse(
                    url: request.url!,
                    statusCode: statusCode,
                    httpVersion: nil,
                    headerFields: ["Content-Type": "application/json"]
                )!
                client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: Data(body.utf8))
                client?.urlProtocolDidFinishLoading(self)
            }

            override func stopLoading() {}
        }

        CancelConversionProtocol.lock.withLock {
            CancelConversionProtocol.shouldFail = false
            CancelConversionProtocol.deleteRequests = []
        }

        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [CancelConversionProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://wao.example.test")!, session: URLSession(configuration: config))
        let network = NetworkMonitor(initialOnline: true)
        let root = makeTempDir()
        defer { try? FileManager.default.removeItem(at: root) }

        let space = Workspace(profile: makeProfile(), api: api, root: root, network: network)

        let todoConv = MessageConversionItem(
            id: "conv-todo-42",
            seq: 10,
            kind: .todo,
            status: "active",
            creatorId: "m1",
            creatorName: "娃哥",
            mine: true,
            accessible: true,
            targetId: "todo-42",
            targetTitle: "整理清单"
        )
        let noteConv = MessageConversionItem(
            id: "conv-note-42",
            seq: 10,
            kind: .note,
            status: "active",
            creatorId: "m1",
            creatorName: "娃哥",
            mine: true,
            accessible: true,
            targetId: "note-42",
            targetTitle: "会议小记"
        )

        var timeline = Timeline()
        timeline.applyConversions([todoConv, noteConv], for: [10])
        space.storeTimeline(timeline, in: "room-a")
        space.markConvertedToTodo(room: "room-a", seq: 10, todoId: "todo-42")
        space.markConvertedToNote(room: "room-a", seq: 10, noteId: "note-42")

        // 1. Failure case: rolls back todo conversion cleanly
        CancelConversionProtocol.lock.withLock { CancelConversionProtocol.shouldFail = true }

        do {
            _ = try await space.cancelMessageConversion(
                room: "room-a",
                seq: 10,
                kind: .todo,
                serverConversions: [todoConv, noteConv]
            )
            Issue.record("Expected server failure to throw")
        } catch {
            // Rolled back: todo conversion is still present
            #expect(space.hasOwnTodo(in: "room-a", seq: 10, server: space.cachedTimeline("room-a")?.conversions[10] ?? []))
            #expect(space.conversion(in: "room-a", seq: 10).todoId == "todo-42")
        }

        // 2. Success case for todo: calls DELETE ...?deleteTarget=true and removes only todo
        CancelConversionProtocol.lock.withLock { CancelConversionProtocol.shouldFail = false }

        let todoMsg = try await space.cancelMessageConversion(
            room: "room-a",
            seq: 10,
            kind: .todo,
            serverConversions: space.cachedTimeline("room-a")?.conversions[10] ?? []
        )
        #expect(todoMsg == "已取消转待办")
        #expect(!space.hasOwnTodo(in: "room-a", seq: 10, server: space.cachedTimeline("room-a")?.conversions[10] ?? []))
        #expect(space.hasOwnNote(in: "room-a", seq: 10, server: space.cachedTimeline("room-a")?.conversions[10] ?? []))

        // 3. Success case for note: calls DELETE ...?deleteTarget=true and removes note
        let noteMsg = try await space.cancelMessageConversion(
            room: "room-a",
            seq: 10,
            kind: .note,
            serverConversions: space.cachedTimeline("room-a")?.conversions[10] ?? []
        )
        #expect(noteMsg == "已取消转小记")
        #expect(!space.hasOwnNote(in: "room-a", seq: 10, server: space.cachedTimeline("room-a")?.conversions[10] ?? []))

        let requests = CancelConversionProtocol.lock.withLock { CancelConversionProtocol.deleteRequests }
        #expect(requests.count == 3)
        #expect(requests[1].path == "/api/conversations/room-a/messages/10/conversions/conv-todo-42")
        #expect(requests[1].query == "deleteTarget=true")
        #expect(requests[2].path == "/api/conversations/room-a/messages/10/conversions/conv-note-42")
        #expect(requests[2].query == "deleteTarget=true")
    }

    // MARK: - 3. Dynamic Top-3 Quick Reactions

    @Test func quickReactionEngineFallsBackAndRanksByFrequencyAndDecay() {
        let baseNow: TimeInterval = 1_767_000_000

        // Empty state falls back to default top 3
        let defaults = QuickReactionEngine.resolveKeys(state: .empty)
        #expect(defaults == ["OK", "THUMBSUP", "GLANCE"])

        // Recording frequencies dynamically promotes top 3
        var state = QuickReactionState.empty
        state = QuickReactionEngine.record(state: state, emojiKey: "LOL", now: baseNow)
        state = QuickReactionEngine.record(state: state, emojiKey: "LOVE", now: baseNow + 1)
        state = QuickReactionEngine.record(state: state, emojiKey: "LOVE", now: baseNow + 2)
        state = QuickReactionEngine.record(state: state, emojiKey: "FISTBUMP", now: baseNow + 3)
        state = QuickReactionEngine.record(state: state, emojiKey: "FISTBUMP", now: baseNow + 4)
        state = QuickReactionEngine.record(state: state, emojiKey: "FISTBUMP", now: baseNow + 5)
        state = QuickReactionEngine.record(state: state, emojiKey: "BLUSH", now: baseNow + 6)
        state = QuickReactionEngine.record(state: state, emojiKey: "BLUSH", now: baseNow + 7)

        let top3 = QuickReactionEngine.resolveKeys(state: state)
        #expect(top3 == ["FISTBUMP", "BLUSH", "LOVE"])

        // After 3 half-lives (21 days), stale FISTBUMP (3 * 0.125 = 0.375) is overtaken by fresh single-tap HUSKY (1.0)
        let threeWeeksLater = baseNow + 21 * 24 * 60 * 60
        state = QuickReactionEngine.record(state: state, emojiKey: "HUSKY", now: threeWeeksLater)
        let decayedTop3 = QuickReactionEngine.resolveKeys(state: state)
        #expect(decayedTop3.first == "HUSKY")
        #expect(decayedTop3.count == 3)
    }

    @MainActor
    @Test func workspaceQuickReactionsPersistAndIsolatePerAccount() {
        let root = makeTempDir()
        defer { try? FileManager.default.removeItem(at: root) }
        let api = APIClient(baseURL: URL(string: "https://wao.example.test")!)
        let p1 = makeProfile(account: "acc1", id: "m1", name: "娃哥")
        let p2 = makeProfile(account: "acc2", id: "m2", name: "小雨")

        let space1 = Workspace(profile: p1, api: api, root: root, network: NetworkMonitor(initialOnline: false))
        #expect(space1.quickReactions.count == 3)

        let candidates = ChatEmoji.defaultItems.filter { !QuickReactionEngine.defaultKeys.contains($0.key) }
        guard candidates.count >= 3 else {
            Issue.record("Expected at least 3 non-default emojis in bundle")
            return
        }
        let e1 = candidates[0], e2 = candidates[1], e3 = candidates[2]
        let t0 = Date(timeIntervalSince1970: 1_767_000_000)
        space1.rememberQuickReaction(e1, now: t0)
        space1.rememberQuickReaction(e1, now: t0.addingTimeInterval(1))
        space1.rememberQuickReaction(e1, now: t0.addingTimeInterval(2))
        space1.rememberQuickReaction(e2, now: t0.addingTimeInterval(3))
        space1.rememberQuickReaction(e2, now: t0.addingTimeInterval(4))
        space1.rememberQuickReaction(e3, now: t0.addingTimeInterval(5))

        #expect(space1.quickReactions.map(\.key) == [e1.key, e2.key, e3.key])

        // Survives workspace recreation
        let restored = Workspace(profile: p1, api: api, root: root, network: NetworkMonitor(initialOnline: false))
        #expect(restored.quickReactions.map(\.key) == [e1.key, e2.key, e3.key])

        // Isolated per account
        let other = Workspace(profile: p2, api: api, root: root, network: NetworkMonitor(initialOnline: false))
        #expect(other.quickReactions.map(\.key) != [e1.key, e2.key, e3.key])
        #expect(other.quickReactions.count == 3)
    }
}
