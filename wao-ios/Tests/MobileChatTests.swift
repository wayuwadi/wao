#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

extension WorkspaceTests {
    @Test func standaloneCardRecognition() throws {
        let origin = "https://wao.wayuwa.cn"
        let task = origin + "/todo?task=t1"
        func parse(_ value: String, _ rich: String? = nil) -> ChatCard? {
            ChatCard(body: value, rich: rich, files: [])
        }
        #expect(parse(task)?.kind == .task)
        #expect(parse("示例", "<p><a href=\"\(task)&amp;sub=a\">示例</a></p>")?.kind == .sub)
        #expect(parse("[计划](<\(origin)/s/t/demo>)")?.title == "计划")
        #expect(parse(origin + "/s/n/demo")?.kind == .document)
        #expect(parse(origin + "/api/share/notes/abc.md")?.kind == .document)
        #expect(parse(origin + "/kb/a?doc=b")?.kind == .document)
        #expect(parse(origin + "/notes?note=demo")?.kind == .note)
        #expect(parse(origin + "/s/drawing#abc")?.kind == .drawing)
        #expect(parse(origin + "/calendar?date=2026-12-19&importantDateId=e")?.kind == .event)
        for text in [task + " 附言", task + "，", task + "\n" + task, origin + "/todo?task=..%2Fa",
                     origin + ".example/todo?task=t1", origin + "@example.test/todo?task=t1",
                     "https://evil@wao.wayuwa.cn/todo?task=t1", origin + ":9000/todo?task=t1"] {
            #expect(parse(text) == nil)
        }
        #expect(parse(task, "<code>\(task)</code>") == nil)
        #expect(parse(task, "<p>继续<a href=\"\(task)\">查看</a></p>") == nil)
        for (name, label) in [("note","小记"), ("task","任务"), ("document","文档")] {
            let file = Attachment(seq: 1, idx: 0, fileName: "wao-\(name)-v1-demo.txt", mediaType: "text/plain")
            let text = "[\(label)] 周末\n一起去散步"
            let card = try #require(ChatCard(body: text, rich: nil, files: [file]))
            #expect(card.title == "周末" && card.excerpt == "一起去散步" && card.url == nil)
            #expect(ChatCard(body: text, rich: nil, files: [file, file]) == nil)
            #expect(ChatCard(body: task, rich: nil, files: [file]) == nil)
        }
    }

    @MainActor @Test func queuedMediaSurvivesReopeningAndLateReceipt() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FixtureProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://example.test")!, session: URLSession(configuration: config))
        let root = URL.temporaryDirectory.appending(path: String.requestID)
        defer { try? FileManager.default.removeItem(at: root) }
        let profile: AuthSession = try await api.get("/api/auth/session")
        let store = DraftStore(profile: profile, root: root)
        let photo = ChatDraft(text: "照片", reply: 2, media: [DraftMedia(Data([1,2,3]))])
        let audio = ChatDraft(voice: Data([1,2]), voiceSeconds: 5)
        for draft in [photo, audio] {
            try store.store(draft, in: "chat")
            try store.enqueue(draft, in: "chat")
            #expect(try store.chat("chat").isEmpty)
        }
        let next = ChatDraft(text: "下一条")
        try store.store(next, in: "chat")
        let workspace = Workspace(profile: profile, api: api, root: root)
        #expect(try workspace.restoreChat("chat") == next)
        let entries = try #require(workspace.outgoing["chat"])
        #expect(entries.count == 2 && entries.allSatisfy { $0.failure != nil })
        #expect(entries.contains { $0.draft == photo } && entries.contains { $0.draft == audio })
        #expect(try store.outbox("another").pending().isEmpty)
        let other = AuthSession(accountId: "other", member: profile.member)
        #expect(try DraftStore(profile: other, root: root).outbox("chat").pending().isEmpty)
        let receipt = try JSONDecoder().decode(Message.self, from: Data("""
        {"seq":7,"senderId":"demo","author":"测试","body":"","nonce":"\(photo.nonce)","createdAt":"","recalled":false,"revision":1}
        """.utf8))
        workspace.reconcile([receipt], in: "chat")
        #expect(try store.outbox("chat").pending() == [audio])
        try workspace.discardFailed(audio.nonce, in: "chat")
        #expect(try store.outbox("chat").pending().isEmpty)
        #expect(try store.chat("chat") == next)
    }

    @Test func timelineMergePrunesDeletedTailAndWindowWithoutDroppingPendingOrEarlierPages() throws {
        func msg(_ seq: Int, body: String = "m", replySeq: Int? = nil, quote: String? = nil,
                 quoteAuthor: String? = nil, quoteFileName: String? = nil, nonce: String? = nil) -> Message {
            Message(
                seq: seq,
                senderId: "peer",
                author: "小雨",
                body: body,
                createdAt: "2026-12-30T10:00:00",
                richBody: nil,
                quote: quote,
                quoteAuthor: quoteAuthor,
                quoteFileName: quoteFileName,
                fileName: nil,
                mediaType: nil,
                nonce: nonce,
                recalled: false,
                revision: 1,
                replySeq: replySeq
            )
        }

        // 1) Tail deletion & middle deletion on latest page (< 60) prune vanished seqs and protect local pending seq <= 0
        var timeline = Timeline()
        let pendingLocal = msg(0, body: "发送中", nonce: "pending-local-nonce")
        timeline.merge(MessagePage(
            reactions: [Reaction(seq: 5, memberId: "demo", emoji: "OK")],
            messages: [pendingLocal, msg(1), msg(2), msg(3), msg(4), msg(5)],
            attachments: [Attachment(seq: 5, idx: 0, fileName: "tail.png", mediaType: "image/png")]
        ))
        #expect(timeline.messages.map(\.seq) == [0, 1, 2, 3, 4, 5])

        // Server deleted seq 3 (middle) and seq 4, 5 (tail); latest page returns only [1, 2]
        timeline.merge(MessagePage(reactions: [], messages: [msg(1), msg(2)], attachments: []))
        #expect(timeline.messages.map(\.seq) == [0, 1, 2])
        #expect(timeline.files[5] == nil)
        #expect(timeline.reactions[5] == nil)

        // When pending nonce lands as seq 6, the local seq <= 0 placeholder is replaced cleanly
        timeline.merge(MessagePage(reactions: [], messages: [msg(1), msg(2), msg(6, body: "发送中", nonce: "pending-local-nonce")], attachments: []))
        #expect(timeline.messages.map(\.seq) == [1, 2, 6])

        // All messages deleted -> empty latest page clears all persisted rows
        timeline.merge(MessagePage(reactions: [], messages: [], attachments: []))
        #expect(timeline.messages.isEmpty)
        #expect(!timeline.hasEarlier)

        // 2) Full 60-message latest page preserves loaded earlier pages (< pageMinSeq) while pruning deleted tail
        var paged = Timeline()
        let initialLatest = (61...120).map { msg($0) }
        let earlierPage = (1...60).map { msg($0) }
        paged.merge(MessagePage(reactions: nil, messages: initialLatest, attachments: nil))
        paged.merge(MessagePage(reactions: nil, messages: earlierPage, attachments: nil), earlier: true, before: 61)
        #expect(paged.messages.count == 120)

        // Server deleted seq 119 and 120; latest 60-message page shifts back to [59...118]
        let refreshedLatest = (59...118).map { msg($0) }
        paged.merge(MessagePage(reactions: nil, messages: refreshedLatest, attachments: nil))
        #expect(paged.messages.first?.seq == 1)
        #expect(paged.messages.last?.seq == 118)
        #expect(paged.messages.count == 118)
        #expect(!paged.messages.contains { $0.seq == 119 || $0.seq == 120 })
    }

    @Test func timelineRemoveDeletedUpdatesQuotesAndMetadata() throws {
        var timeline = Timeline()
        let origin = Message(
            seq: 10, senderId: "peer", author: "小雨", body: "原图说明",
            createdAt: "2026-12-30T10:00:00", fileName: "orig.png", mediaType: "image/png",
            recalled: false, revision: 1
        )
        let reply = Message(
            seq: 11, senderId: "demo", author: "阿林", body: "收到",
            createdAt: "2026-12-30T10:01:00",
            quote: "原图说明", quoteAuthor: "小雨", quoteFileName: "orig.png",
            recalled: false, revision: 1, replySeq: 10
        )
        let unaffected = Message(
            seq: 12, senderId: "demo", author: "阿林", body: "另一条",
            createdAt: "2026-12-30T10:02:00", recalled: false, revision: 1
        )
        timeline.merge(MessagePage(
            reactions: [Reaction(seq: 10, memberId: "demo", emoji: "OK")],
            messages: [origin, reply, unaffected],
            attachments: [Attachment(seq: 10, idx: 0, fileName: "orig.png", mediaType: "image/png")],
            conversions: [MessageConversionItem(
                id: "c1", seq: 10, kind: .note, status: "active",
                creatorId: "demo", creatorName: "阿林", mine: true, accessible: true
            )]
        ))

        let changed = timeline.removeDeleted(seqs: [10])
        #expect(changed)
        #expect(timeline.messages.map(\.seq) == [11, 12])
        #expect(timeline.files[10] == nil)
        #expect(timeline.reactions[10] == nil)
        #expect(timeline.conversions[10] == nil)

        let updatedReply = try #require(timeline.messages.first { $0.seq == 11 })
        #expect(updatedReply.quoteDeleted == true)
        #expect(updatedReply.isQuoteDeleted)
        #expect(updatedReply.quote == "原消息已删除")
        #expect(updatedReply.quoteFileName == nil)
        #expect(updatedReply.quotePreview == "原消息已删除")

        // Backwards-compatible decoding without quoteDeleted field defaults to nil/false
        let legacyJSON = #"{"seq":20,"senderId":"demo","author":"阿林","body":"hi","createdAt":"2026-12-30T10:00:00","recalled":false,"revision":0}"#
        let decodedLegacy = try JSONDecoder().decode(Message.self, from: Data(legacyJSON.utf8))
        #expect(decodedLegacy.quoteDeleted == nil)
        #expect(!decodedLegacy.isQuoteDeleted)
    }

    @MainActor @Test func deleteMessagesAPISuccessIdempotencyRollbackAndSSECacheCleanup() async throws {
        final class DeleteMockProtocol: URLProtocol {
            nonisolated(unsafe) static var handler: ((URLRequest) throws -> (Int, Data))?
            override class func canInit(with request: URLRequest) -> Bool { true }
            override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
            override func stopLoading() {}
            override func startLoading() {
                guard let handler = Self.handler else {
                    client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
                    return
                }
                do {
                    let (status, data) = try handler(request)
                    let resp = HTTPURLResponse(
                        url: request.url!,
                        statusCode: status,
                        httpVersion: nil,
                        headerFields: ["Content-Type": "application/json"]
                    )!
                    client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
                    client?.urlProtocol(self, didLoad: data)
                    client?.urlProtocolDidFinishLoading(self)
                } catch {
                    client?.urlProtocol(self, didFailWithError: error)
                }
            }
        }
        defer { DeleteMockProtocol.handler = nil }

        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeleteMockProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://example.test")!, session: URLSession(configuration: config))
        let root = URL.temporaryDirectory.appending(path: String.requestID)
        defer { try? FileManager.default.removeItem(at: root) }
        let profile = AuthSession(
            accountId: "acc-del",
            member: Member(id: "demo", name: "阿林", initial: "林", color: "#4358d6", role: "成员")
        )
        let network = NetworkMonitor(initialOnline: true)
        let workspace = Workspace(profile: profile, api: api, root: root, network: network)

        var seed = Timeline()
        seed.merge(MessagePage(reactions: [], messages: [
            Message(seq: 1, senderId: "peer", author: "小雨", body: "第一条", createdAt: "2026-12-30T09:00:00", recalled: false, revision: 1),
            Message(seq: 2, senderId: "demo", author: "阿林", body: "回复第一条", createdAt: "2026-12-30T09:01:00",
                    quote: "第一条", quoteAuthor: "小雨", quoteFileName: "a.png", recalled: false, revision: 1, replySeq: 1),
            Message(seq: 3, senderId: "peer", author: "小雨", body: "第三条", createdAt: "2026-12-30T09:02:00", recalled: false, revision: 1)
        ], attachments: []))
        workspace.storeTimeline(seed, in: "room-a")

        var inboxRefreshCount = 0
        var lastDeletedBodySeqs: [Int] = []
        var deleteMode = "404"

        DeleteMockProtocol.handler = { request in
            let path = request.url?.path ?? ""
            if request.httpMethod == "GET" && path == "/api/conversations" {
                inboxRefreshCount += 1
                let json = #"{"code":0,"message":"success","data":{"rooms":[{"id":"room-a","title":"小雨","updatedAt":"2026-12-30T09:02:00","direct":true,"pinned":false,"muted":false,"unread":0,"lastSeq":2,"readSeq":2,"preview":"回复第一条"}],"people":[{"roomId":"room-a","memberId":"peer","name":"小雨","joinedSeq":0,"readSeq":2}]}}"#
                return (200, Data(json.utf8))
            }
            if request.httpMethod == "POST" && path == "/api/conversations/room-a/messages/delete" {
                var raw = request.httpBody ?? Data()
                if raw.isEmpty, let stream = request.httpBodyStream {
                    stream.open()
                    defer { stream.close() }
                    var buf = [UInt8](repeating: 0, count: 1024)
                    while true {
                        let n = stream.read(&buf, maxLength: buf.count)
                        if n <= 0 { break }
                        raw.append(buf, count: n)
                    }
                }
                if let obj = try? JSONSerialization.jsonObject(with: raw) as? [String: Any],
                   let seqs = obj["seqs"] as? [Int] {
                    lastDeletedBodySeqs = seqs
                }
                if deleteMode == "404" {
                    return (404, Data(#"{"code":40400,"message":"Not Found","data":null}"#.utf8))
                }
                if deleteMode == "idempotent" {
                    let json = #"{"code":0,"message":"success","data":{"roomId":"room-a","deletedSeqs":[3],"alreadyDeletedSeqs":[2],"latestVisibleSeq":1}}"#
                    return (200, Data(json.utf8))
                }
                let json = #"{"code":0,"message":"success","data":{"roomId":"room-a","deletedSeqs":[3],"alreadyDeletedSeqs":[],"latestVisibleSeq":2}}"#
                return (200, Data(json.utf8))
            }
            return (404, Data(#"{"code":40400,"message":"Not Found","data":null}"#.utf8))
        }

        // 1) 404 from older server must NOT fake-delete locally and must produce clear message
        do {
            _ = try await workspace.deleteMessages(in: "room-a", seqs: [3])
            Issue.record("Expected 404 error")
        } catch {
            #expect(error.isNotFoundError)
            #expect(Workspace.deleteErrorMessage(for: error) == "删除失败，请确认服务端已更新或稍后重试")
        }
        #expect(workspace.cachedTimeline("room-a")?.messages.map(\.seq) == [1, 2, 3])
        #expect(workspace.drafts.cachedTimeline("room-a")?.messages.map(\.seq) == [1, 2, 3])

        // 2) Success with deduplicated/sorted seqs removes from memory & DraftStore disk cache and refreshes inbox
        deleteMode = "ok"
        let okResult = try await workspace.deleteMessages(in: "room-a", seqs: [3, 3])
        #expect(lastDeletedBodySeqs == [3])
        #expect(okResult == DeleteMessagesResult(roomId: "room-a", deletedSeqs: [3], alreadyDeletedSeqs: [], latestVisibleSeq: 2))
        #expect(workspace.cachedTimeline("room-a")?.messages.map(\.seq) == [1, 2])
        #expect(workspace.drafts.cachedTimeline("room-a")?.messages.map(\.seq) == [1, 2])
        #expect(inboxRefreshCount == 1)

        // 3) Idempotent response (deletedSeqs + alreadyDeletedSeqs) decodes & succeeds cleanly
        deleteMode = "idempotent"
        let idem = try await api.deleteMessages(roomId: "room-a", seqs: [3, 2])
        #expect(lastDeletedBodySeqs == [2, 3])
        #expect(idem.allRemovedSeqs == Set([2, 3]))

        // 4) SSE message_updated with action == "deleted" prunes memory + DraftStore disk cache + updates quoteDeleted + refreshes inbox
        let sseEvent = try #require(APIClient.parseSSEEvent(
            event: "message_updated",
            data: #"{"roomId":"room-a","seqs":[1],"seq":1,"action":"deleted","version":999}"#
        ))
        #expect(sseEvent.kind == .messageUpdated)
        #expect(sseEvent.action == "deleted")
        await workspace.handleConversationEvent(sseEvent)

        let memoryAfterSSE = try #require(workspace.cachedTimeline("room-a"))
        #expect(memoryAfterSSE.messages.map(\.seq) == [2])
        #expect(memoryAfterSSE.messages[0].quoteDeleted == true)
        #expect(memoryAfterSSE.messages[0].quote == "原消息已删除")
        #expect(memoryAfterSSE.messages[0].quoteFileName == nil)

        let diskAfterSSE = try #require(workspace.drafts.cachedTimeline("room-a"))
        #expect(diskAfterSSE.messages.map(\.seq) == [2])
        #expect(diskAfterSSE.messages[0].quoteDeleted == true)
        #expect(inboxRefreshCount == 2)
    }

}
#endif
