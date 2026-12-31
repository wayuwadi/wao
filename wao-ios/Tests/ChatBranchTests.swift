import Foundation
import Testing
@testable import WAO

@Suite("ChatBranchTests")
struct ChatBranchTests {
    private static let host = URL(string: "https://chat-branch.test")!

    private final class StubURLProtocol: URLProtocol {
        nonisolated(unsafe) static var handler: ((URLRequest) throws -> (Int, Data))?
        private static let lock = NSLock()

        static func withHandler<T>(
            _ block: @escaping (URLRequest) throws -> (Int, Data),
            perform: () async throws -> T
        ) async rethrows -> T {
            lock.lock()
            handler = block
            lock.unlock()
            defer {
                lock.lock()
                handler = nil
                lock.unlock()
            }
            return try await perform()
        }

        override class func canInit(with request: URLRequest) -> Bool {
            request.url?.host == host.host
        }

        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

        override func startLoading() {
            Self.lock.lock()
            let current = Self.handler
            Self.lock.unlock()
            do {
                guard let current else { throw URLError(.badServerResponse) }
                let (status, body) = try current(request)
                let response = HTTPURLResponse(
                    url: request.url!,
                    statusCode: status,
                    httpVersion: "HTTP/1.1",
                    headerFields: ["Content-Type": "application/json"]
                )!
                client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: body)
                client?.urlProtocolDidFinishLoading(self)
            } catch {
                client?.urlProtocol(self, didFailWithError: error)
            }
        }

        override func stopLoading() {}
    }

    private func makeClient() -> APIClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StubURLProtocol.self]
        return APIClient(baseURL: Self.host, session: URLSession(configuration: config), deviceId: "ios-branch-test")
    }

    private func requestJSON(_ request: URLRequest) -> [String: Any] {
        var data = request.httpBody
        if data == nil, let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var buffer = Data()
            var chunk = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let count = stream.read(&chunk, maxLength: chunk.count)
                if count <= 0 { break }
                buffer.append(chunk, count: count)
            }
            data = buffer
        }
        guard let data, let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return [:]
        }
        return obj
    }

    // MARK: - 1. DTO Decoding & Backward Compatibility

    @Test func messageDecodesThreadSummaryAndBackwardCompatWhenOmittedOrNull() throws {
        // 1a. Full frozen chat-branch-v1 payload
        let fullJSON = Data("""
        {
          "seq": 6023,
          "senderId": "bot:gbot-1",
          "author": "娃哥（分身）",
          "body": "### 核心结论\\n已完成复核。",
          "createdAt": "2026-12-30T17:12:00Z",
          "recalled": false,
          "revision": 2,
          "meta": {
            "kind": "orca_twin",
            "state": "succeeded",
            "groupBotId": "gbot-1",
            "botName": "娃哥（分身）"
          },
          "threadSummary": {
            "rootSeq": 6023,
            "replyCount": 4,
            "participantNames": ["娃哥（分身）", "娃哥"],
            "latestReplyAt": "2026-12-30T17:18:00Z",
            "boundTwinBotId": "gbot-1",
            "boundTwinName": "娃哥（分身）",
            "boundAi": false,
            "generating": false
          }
        }
        """.utf8)
        let decoded = try JSONDecoder().decode(Message.self, from: fullJSON)
        let summary = try #require(decoded.threadSummary)
        #expect(summary.rootSeq == 6023)
        #expect(summary.replyCount == 4)
        #expect(summary.participantNames == ["娃哥（分身）", "娃哥"])
        #expect(summary.latestReplyAt == "2026-12-30T17:18:00Z")
        #expect(summary.boundTwinBotId == "gbot-1")
        #expect(summary.boundTwinName == "娃哥（分身）")
        #expect(summary.boundAi == false)
        #expect(summary.generating == false)
        #expect(summary.shouldShowPill == true)
        #expect(summary.defaultAutoContinueTarget == .twin)
        #expect(decoded.isOrcaTwinMessage == true)
        #expect(decoded.isAssistantCardMessage == true)
        #expect(decoded.canEdit == false)

        // 1b. Legacy payload without threadSummary key -> nil
        let omittedJSON = Data("""
        {
          "seq": 101,
          "senderId": "u1",
          "author": "阿林",
          "body": "旧服务端普通消息",
          "createdAt": "2026-12-30T17:00:00Z",
          "recalled": false,
          "revision": 0
        }
        """.utf8)
        let legacyOmitted = try JSONDecoder().decode(Message.self, from: omittedJSON)
        #expect(legacyOmitted.threadSummary == nil)
        #expect(legacyOmitted.threadRootSeq == nil)

        // 1c. Explicit null threadSummary -> nil
        let nullJSON = Data("""
        {
          "seq": 102,
          "senderId": "bot:wao-ai",
          "author": "WAO AI",
          "body": "AI 回答内容",
          "createdAt": "2026-12-30T17:01:00Z",
          "recalled": false,
          "revision": 3,
          "threadSummary": null
        }
        """.utf8)
        let aiMsg = try JSONDecoder().decode(Message.self, from: nullJSON)
        #expect(aiMsg.threadSummary == nil)
        #expect(aiMsg.isAiAnswerMessage == true)
        #expect(aiMsg.isAssistantCardMessage == true)
        #expect(aiMsg.canEdit == false)
    }

    // MARK: - 2. GET Thread Messages & POST Thread Message Payloads

    @Test func apiFetchThreadMessagesAndSendPayloads() async throws {
        let client = makeClient()
        nonisolated(unsafe) var capturedRequests: [(method: String, path: String, query: String, body: [String: Any])] = []

        let pageJSON = Data("""
        {
          "code": 0,
          "data": {
            "rootMessage": {
              "seq": 6023,
              "senderId": "bot:gbot-1",
              "author": "娃哥（分身）",
              "body": "根消息正文",
              "createdAt": "2026-12-30T17:10:00Z",
              "recalled": false,
              "revision": 1,
              "meta": { "kind": "orca_twin", "state": "succeeded", "groupBotId": "gbot-1" }
            },
            "originQuestion": {
              "seq": 6022,
              "senderId": "demo",
              "author": "娃哥",
              "body": "@娃哥（分身） 帮我查下日志",
              "createdAt": "2026-12-30T17:09:00Z",
              "recalled": false,
              "revision": 0
            },
            "messages": [
              {
                "seq": 6024,
                "senderId": "demo",
                "author": "娃哥",
                "body": "再帮我细化第二步",
                "createdAt": "2026-12-30T17:15:00Z",
                "recalled": false,
                "revision": 0,
                "threadRootSeq": 6023
              }
            ],
            "hasMore": true,
            "threadSummary": {
              "rootSeq": 6023,
              "replyCount": 4,
              "participantNames": ["娃哥（分身）", "娃哥"],
              "latestReplyAt": "2026-12-30T17:18:00Z",
              "boundTwinBotId": "gbot-1",
              "boundTwinName": "娃哥（分身）",
              "boundAi": false,
              "generating": false
            }
          }
        }
        """.utf8)

        let postRespJSON = Data(#"{"code":0,"data":6025}"#.utf8)

        try await StubURLProtocol.withHandler({ request in
            let method = request.httpMethod ?? "GET"
            let path = request.url?.path ?? ""
            let query = request.url?.query ?? ""
            let body = self.requestJSON(request)
            capturedRequests.append((method, path, query, body))
            if method == "GET" && path == "/api/conversations/room-1/threads/6023/messages" {
                return (200, pageJSON)
            }
            if method == "POST" && path == "/api/conversations/room-1/messages" {
                return (200, postRespJSON)
            }
            return (404, Data(#"{"code":40400,"message":"not found"}"#.utf8))
        }) {
            let page = try await client.threadMessages(roomId: "room-1", rootSeq: 6023, before: 6024, limit: 50)
            #expect(page.rootMessage.seq == 6023)
            #expect(page.originQuestion?.seq == 6022)
            #expect(page.messages.count == 1)
            #expect(page.messages[0].threadRootSeq == 6023)
            #expect(page.hasMore == true)
            #expect(page.threadSummary?.replyCount == 4)

            // POST 1: autoContinueTarget = "twin" with botId
            let seq1 = try await client.sendThreadMessage(
                roomId: "room-1",
                rootSeq: 6023,
                body: "继续展开细节",
                autoContinueTarget: .twin,
                autoContinueTwinBotId: "gbot-1",
                nonce: "nonce-twin-1"
            )
            #expect(seq1 == 6025)

            // POST 2: autoContinueTarget = "none" (toggled to 仅人工讨论) must omit twinBotId
            let seq2 = try await client.sendThreadMessage(
                roomId: "room-1",
                rootSeq: 6023,
                body: "我们先内部讨论下",
                autoContinueTarget: .none,
                autoContinueTwinBotId: "gbot-1",
                nonce: "nonce-human-2"
            )
            #expect(seq2 == 6025)

            // POST 3: autoContinueTarget = "ai"
            let seq3 = try await client.sendThreadMessage(
                roomId: "room-1",
                rootSeq: 6023,
                body: "请用 AI 给出英文版",
                autoContinueTarget: .ai,
                autoContinueTwinBotId: nil,
                nonce: "nonce-ai-3"
            )
            #expect(seq3 == 6025)
        }

        #expect(capturedRequests.count == 4)
        #expect(capturedRequests[0].method == "GET")
        #expect(capturedRequests[0].path == "/api/conversations/room-1/threads/6023/messages")
        #expect(capturedRequests[0].query == "before=6024&limit=50")

        #expect(capturedRequests[1].method == "POST")
        #expect(capturedRequests[1].body["threadRootSeq"] as? Int == 6023)
        #expect(capturedRequests[1].body["autoContinueTarget"] as? String == "twin")
        #expect(capturedRequests[1].body["autoContinueTwinBotId"] as? String == "gbot-1")

        #expect(capturedRequests[2].body["threadRootSeq"] as? Int == 6023)
        #expect(capturedRequests[2].body["autoContinueTarget"] as? String == "none")
        #expect(capturedRequests[2].body["autoContinueTwinBotId"] == nil)

        #expect(capturedRequests[3].body["threadRootSeq"] as? Int == 6023)
        #expect(capturedRequests[3].body["autoContinueTarget"] as? String == "ai")
        #expect(capturedRequests[3].body["autoContinueTwinBotId"] == nil)
    }

    // MARK: - 3. SSE Parsing, In-Place Refresh & Deduplication

    @Test func sseParsingAndWorkspaceInPlaceRefreshAndDeduplication() async throws {
        let summaryData = """
        {
          "roomId": "chat-1",
          "rootSeq": 6023,
          "threadSummary": {
            "rootSeq": 6023,
            "replyCount": 5,
            "participantNames": ["娃哥（分身）", "娃哥", "小雨"],
            "latestReplyAt": "2026-12-30T17:20:00Z",
            "boundTwinBotId": "gbot-1",
            "boundTwinName": "娃哥（分身）",
            "boundAi": false,
            "generating": true
          }
        }
        """
        let summaryEvent = try #require(APIClient.parseSSEEvent(event: "thread_summary", data: summaryData))
        #expect(summaryEvent.kind == .threadSummary)
        #expect(summaryEvent.roomId == "chat-1")
        #expect(summaryEvent.seqs == [6023])
        #expect(summaryEvent.threadSummaryEvent?.threadSummary.replyCount == 5)
        #expect(summaryEvent.threadSummaryEvent?.threadSummary.generating == true)

        let msgData = """
        {
          "roomId": "chat-1",
          "rootSeq": 6023,
          "message": {
            "seq": 6028,
            "senderId": "bot:gbot-1",
            "author": "娃哥（分身）",
            "body": "这是分支中的增量回复",
            "createdAt": "2026-12-30T17:20:05Z",
            "recalled": false,
            "revision": 1,
            "nonce": "nonce-6028",
            "meta": { "kind": "orca_twin", "state": "succeeded", "groupBotId": "gbot-1" }
          }
        }
        """
        let msgEvent = try #require(APIClient.parseSSEEvent(event: "thread_message", data: msgData))
        #expect(msgEvent.kind == .threadMessage)
        #expect(msgEvent.roomId == "chat-1")
        #expect(msgEvent.threadMessageEvent?.rootSeq == 6023)
        #expect(msgEvent.threadMessageEvent?.message.seq == 6028)

        // Malformed SSE payloads safely return nil
        #expect(APIClient.parseSSEEvent(event: "thread_message", data: #"{"roomId":"","rootSeq":0}"#) == nil)
        #expect(APIClient.parseSSEEvent(event: "thread_summary", data: #"{"roomId":"chat-1","rootSeq":0}"#) == nil)

        // Timeline in-place summary update
        var timeline = Timeline()
        let rootMsg = Message(
            seq: 6023, senderId: "bot:gbot-1", author: "娃哥（分身）",
            body: "初始卡片", createdAt: "2026-12-30T17:10:00Z", recalled: false, revision: 1
        )
        timeline.upsert(MessagePage(reactions: nil, messages: [rootMsg], attachments: nil))
        let changed = timeline.applyThreadSummary(try #require(summaryEvent.threadSummaryEvent))
        #expect(changed == true)
        #expect(timeline.messages.first?.threadSummary?.replyCount == 5)
        #expect(timeline.messages.first?.threadSummary?.generating == true)
        // Idempotent reapply returns false
        #expect(timeline.applyThreadSummary(try #require(summaryEvent.threadSummaryEvent)) == false)

        // Thread message merge deduplicates by seq and nonce and updates revision in-place
        let pending = Message(
            seq: 0, senderId: "bot:gbot-1", author: "娃哥（分身）",
            body: "生成中…", createdAt: "2026-12-30T17:20:01Z", nonce: "nonce-6028", recalled: false, revision: 0
        )
        let incoming = try #require(msgEvent.threadMessageEvent?.message)
        var threadList = ChatBranchPresentation.mergeThreadMessage(incoming, into: [pending])
        #expect(threadList.count == 1)
        #expect(threadList[0].seq == 6028)
        #expect(threadList[0].body == "这是分支中的增量回复")

        // Duplicate SSE delivery does not duplicate row
        threadList = ChatBranchPresentation.mergeThreadMessage(incoming, into: threadList)
        #expect(threadList.count == 1)

        // Higher revision updates in-place
        var evolved = incoming
        evolved.revision = 2
        evolved.body = "更新后的完整分支回复"
        threadList = ChatBranchPresentation.mergeThreadMessage(evolved, into: threadList)
        #expect(threadList.count == 1)
        #expect(threadList[0].body == "更新后的完整分支回复")
        #expect(threadList[0].revision == 2)
    }

    // MARK: - 4. Summary Pill Display & Auto-Continue Toggle Rules

    @Test func summaryPillDisplayAndGeneratingStates() throws {
        // 0 replies & not generating -> hidden
        let empty = MessageThreadSummary(rootSeq: 1, replyCount: 0, participantNames: [], generating: false)
        #expect(empty.shouldShowPill == false)
        #expect(ChatBranchPresentation.pillDisplay(for: empty) == nil)

        // Normal completed 4 replies with 2 participants
        let completed = MessageThreadSummary(
            rootSeq: 2,
            replyCount: 4,
            participantNames: ["娃哥（分身）", "娃哥"],
            boundTwinBotId: "gbot-1",
            boundTwinName: "娃哥（分身）",
            generating: false
        )
        let completedDisplay = try #require(ChatBranchPresentation.pillDisplay(for: completed))
        #expect(completedDisplay.participantsText == "娃哥（分身）、娃哥")
        #expect(completedDisplay.countText == "4 条分支回复")
        #expect(completedDisplay.statusBadge == nil)
        #expect(completedDisplay.isGenerating == false)
        #expect(completedDisplay.combinedSummaryText == "娃哥（分身）、娃哥 · 4 条分支回复")

        // >2 participants cleanly truncates with 等 and deduplicates
        let multi = MessageThreadSummary(
            rootSeq: 3,
            replyCount: 7,
            participantNames: ["娃哥（分身）", "小雨", "娃哥（分身）", "陈默"],
            generating: true
        )
        let multiDisplay = try #require(ChatBranchPresentation.pillDisplay(for: multi))
        #expect(multiDisplay.participantsText == "娃哥（分身）、小雨等")
        #expect(multiDisplay.countText == "7 条分支")
        #expect(multiDisplay.statusBadge == "回复中")
        #expect(multiDisplay.isGenerating == true)

        // 0 replies & generating -> shows calm responder generating text
        let starting = MessageThreadSummary(
            rootSeq: 4,
            replyCount: 0,
            participantNames: [],
            boundTwinBotId: "gbot-1",
            boundTwinName: "娃哥（分身）",
            generating: true
        )
        let startingDisplay = try #require(ChatBranchPresentation.pillDisplay(for: starting))
        #expect(startingDisplay.isGenerating == true)
        #expect(startingDisplay.countText == "娃哥（分身） 正在分支回复…")

        // Navigation title rules
        #expect(ChatBranchPresentation.navigationTitle(replyCount: 0) == "分支回复")
        #expect(ChatBranchPresentation.navigationTitle(replyCount: 4) == "分支回复 · 4 条")
    }

    @Test func autoContinueToggleBindingRules() {
        let twinRoot = Message(
            seq: 2, senderId: "bot:gbot-1", author: "娃哥（分身）",
            body: "回复内容", createdAt: "2026-12-30T17:10:00Z", recalled: false, revision: 1,
            meta: MessageMeta(kind: "orca_twin", state: .succeeded, groupBotId: "gbot-1", botName: "娃哥（分身）")
        )
        let twinBinding = ChatBranchPresentation.responderBinding(rootMessage: twinRoot, summary: nil)
        #expect(twinBinding.isBound == true)
        #expect(twinBinding.target == .twin)
        #expect(twinBinding.twinBotId == "gbot-1")
        #expect(twinBinding.displayName == "娃哥（分身）")

        let onPayload = ChatBranchPresentation.effectiveSendPayload(binding: twinBinding, autoContinueEnabled: true)
        #expect(onPayload.target == .twin)
        #expect(onPayload.twinBotId == "gbot-1")

        let offPayload = ChatBranchPresentation.effectiveSendPayload(binding: twinBinding, autoContinueEnabled: false)
        #expect(offPayload.target == .none)
        #expect(offPayload.twinBotId == nil)

        // Bound AI thread defaults to .ai and toggles cleanly to .none
        let aiRoot = Message(
            seq: 3, senderId: "bot:wao-ai", author: "WAO AI",
            body: "AI 回答", createdAt: "2026-12-30T17:11:00Z", recalled: false, revision: 1
        )
        let aiBinding = ChatBranchPresentation.responderBinding(rootMessage: aiRoot, summary: nil)
        #expect(aiBinding.isBound == true)
        #expect(aiBinding.target == .ai)
        #expect(aiBinding.twinBotId == nil)
        let aiOn = ChatBranchPresentation.effectiveSendPayload(binding: aiBinding, autoContinueEnabled: true)
        #expect(aiOn.target == .ai)
        #expect(aiOn.twinBotId == nil)
        let aiOff = ChatBranchPresentation.effectiveSendPayload(binding: aiBinding, autoContinueEnabled: false)
        #expect(aiOff.target == .none)

        // Plain human thread never pretends a bot is bound
        let humanRoot = Message(
            seq: 4, senderId: "peer", author: "小雨",
            body: "普通消息", createdAt: "2026-12-30T17:12:00Z", recalled: false, revision: 0
        )
        let humanBinding = ChatBranchPresentation.responderBinding(rootMessage: humanRoot, summary: nil)
        #expect(humanBinding.isBound == false)
        #expect(humanBinding.target == .none)
        let humanPayload = ChatBranchPresentation.effectiveSendPayload(binding: humanBinding, autoContinueEnabled: true)
        #expect(humanPayload.target == .none)
        #expect(humanPayload.twinBotId == nil)
    }

    // MARK: - 5. Long-Press Menu Integration

    @Test func longPressMenuIncludesBranchReplyForRegularTwinAndAiMessages() {
        let regular = Message(seq: 10, senderId: "peer", author: "小雨", body: "普通消息", createdAt: "", recalled: false, revision: 0)
        let twin = Message(
            seq: 11, senderId: "bot:g1", author: "娃哥（分身）",
            body: "### 分身报告\n- 要点 1\n- 要点 2", createdAt: "", recalled: false, revision: 2,
            meta: MessageMeta(kind: "orca_twin", state: .succeeded, groupBotId: "g1")
        )
        let ai = Message(
            seq: 12, senderId: "bot:wao-ai", author: "WAO AI",
            body: "**AI 总结**\n- 条目 A", createdAt: "", recalled: false, revision: 2
        )

        for msg in [regular, twin, ai] {
            let mainLayout = ChatMessageMenuModel.layout(
                for: msg, mine: false, files: [], hasOwnTodo: false, hasOwnNote: false, selecting: false
            )
            #expect(mainLayout.sections.first?.items.first?.kind == .branchReply)
            #expect(mainLayout.sections.first?.items.first?.title == "分支回复")
            // Existing actions stay intact
            #expect(mainLayout.quickCards.map(\.kind) == [.reply, .orca, .collect, .note])
            #expect(mainLayout.allItems.contains { $0.kind == .copy })
            #expect(mainLayout.allItems.contains { $0.kind == .copyLink })
            #expect(mainLayout.allItems.contains { $0.kind == .delete })

            // Inside thread context (allowBranchReply: false), recursive branchReply is omitted
            let innerLayout = ChatMessageMenuModel.layout(
                for: msg, mine: false, files: [], hasOwnTodo: false, hasOwnNote: false, selecting: false,
                allowBranchReply: false
            )
            #expect(!innerLayout.allItems.contains { $0.kind == .branchReply })
        }

        // Twin & AI Markdown messages preserve dual-mode copy
        let twinLayout = ChatMessageMenuModel.layout(
            for: twin, mine: false, files: [], hasOwnTodo: false, hasOwnNote: false, selecting: false
        )
        #expect(twinLayout.allItems.contains { $0.kind == .copy && $0.copyKind == .plainTextStripped })
        #expect(twinLayout.allItems.contains { $0.kind == .copyMarkdown && $0.copyKind == .markdownSource })
    }

    // MARK: - 6. Timezone Alignment Regression (Naive CST / UTC Z / Offset)

    @Test func timestampFormattingAlignsNaiveCSTUtcZAndOffsetWithout8HourDrift() throws {
        let shanghai = TimeZone(identifier: "Asia/Shanghai")!
        let utc = TimeZone(secondsFromGMT: 0)!
        let losAngeles = TimeZone(identifier: "America/Los_Angeles")!
        let nowCST = try #require(ChatTimestampFormatter.parse("2026-12-31T16:30:00", naiveTimeZone: shanghai))

        // Root naive CST 15:58 vs UTC Z reply 07:59 -> 15:58 and 15:59 (zero -8h drift)
        #expect(ChatTimestampFormatter.shortTime(for: "2026-12-31T15:58:00", now: nowCST, displayTimeZone: shanghai) == "15:58")
        #expect(ChatTimestampFormatter.shortTime(for: "2026-12-31T07:59:00Z", now: nowCST, displayTimeZone: shanghai) == "15:59")
        #expect(ChatTimestampFormatter.shortTime(for: "2026-12-31T07:59:12.345678Z", now: nowCST, displayTimeZone: shanghai) == "15:59")
        #expect(ChatTimestampFormatter.shortTime(for: "2026-12-31T15:59:00+08:00", now: nowCST, displayTimeZone: shanghai) == "15:59")
        #expect(ChatTimestampFormatter.shortTime(for: "2026-12-31T15:59:00+0800", now: nowCST, displayTimeZone: shanghai) == "15:59")
        #expect(ChatTimestampFormatter.shortTime(for: "2026-12-30T23:59:00-08:00", now: nowCST, displayTimeZone: shanghai) == "15:59")
        #expect(ChatTimestampFormatter.shortTime(for: "2026-12-31 15:59:00", now: nowCST, displayTimeZone: shanghai) == "15:59")

        // Cross-day UTC midnight rollover: 2026-12-30T17:30:00Z is 2026-12-31 01:30 CST (same day)
        #expect(ChatTimestampFormatter.shortTime(for: "2026-12-30T17:30:00Z", now: nowCST, displayTimeZone: shanghai) == "01:30")
        // Previous day in CST renders MM/dd
        #expect(ChatTimestampFormatter.shortTime(for: "2026-12-30T15:59:00Z", now: nowCST, displayTimeZone: shanghai) == "12/30")
        #expect(ChatTimestampFormatter.shortTime(for: "2026-12-30T15:58:00", now: nowCST, displayTimeZone: shanghai) == "12/30")

        // Display timezone consistency across UTC and America/Los_Angeles
        #expect(ChatTimestampFormatter.shortTime(for: "2026-12-31T15:58:00", now: nowCST, displayTimeZone: utc) == "07:58")
        #expect(ChatTimestampFormatter.shortTime(for: "2026-12-31T07:59:00Z", now: nowCST, displayTimeZone: utc) == "07:59")
        #expect(ChatTimestampFormatter.shortTime(for: "2026-12-31T15:58:00", now: nowCST, displayTimeZone: losAngeles) == "12/30")
        #expect(ChatTimestampFormatter.shortTime(for: "2026-12-31T07:59:00Z", now: nowCST, displayTimeZone: losAngeles) == "12/30")

        // Exact epoch equality across naive CST, +08:00, and UTC Z
        let naiveDate = try #require(ChatTimestampFormatter.parse("2026-12-31T15:59:00"))
        let utcDate = try #require(ChatTimestampFormatter.parse("2026-12-31T07:59:00Z"))
        let offsetDate = try #require(ChatTimestampFormatter.parse("2026-12-31T15:59:00+08:00"))
        #expect(naiveDate == utcDate)
        #expect(naiveDate == offsetDate)

        // Format helper emits naive server LocalDateTime in Asia/Shanghai
        #expect(ChatTimestampFormatter.formatServerLocalISO(utcDate, timeZone: shanghai) == "2026-12-31T15:59:00")

        // Unparseable or date-only inputs safely fall back unchanged
        #expect(ChatTimestampFormatter.shortTime(for: "2026-11-19", now: nowCST, displayTimeZone: shanghai) == "2026-11-19")
        #expect(ChatTimestampFormatter.shortTime(for: "", now: nowCST, displayTimeZone: shanghai) == "")
        #expect(ChatTimestampFormatter.shortTime(for: "not-a-timestamp", now: nowCST, displayTimeZone: shanghai) == "not-a-timestamp")
        #expect(ChatTimestampFormatter.parse("2026-02-31T10:00:00") == nil)
    }

    // MARK: - 7. Out-of-Window Anchor Jump Merge & Inner Context Menu Integrity

    @Test func timelineAnchorPageHandlesContiguousAndDisjointJumpWindows() {
        #expect(ChatBranchPresentation.anchorFetchBeforeSeq(for: 6330) == 6351)

        // Contiguous window merges cleanly without replacing existing messages
        var contiguousTimeline = Timeline()
        let recent = (100...105).map { seq in
            Message(seq: seq, senderId: "peer", author: "小雨", body: "m\(seq)", createdAt: "2026-12-31T15:58:00", recalled: false, revision: 0)
        }
        contiguousTimeline.merge(MessagePage(reactions: nil, messages: recent, attachments: nil))
        let overlap = (95...101).map { seq in
            Message(seq: seq, senderId: "peer", author: "小雨", body: "m\(seq)", createdAt: "2026-12-31T15:55:00", recalled: false, revision: 0)
        }
        let didReplaceContiguous = contiguousTimeline.applyAnchorPage(
            MessagePage(reactions: nil, messages: overlap, attachments: nil),
            before: 102
        )
        #expect(didReplaceContiguous == false)
        #expect(contiguousTimeline.messages.map(\.seq) == Array(95...105))

        // Disjoint older anchor window replaces persisted window while preserving local pending rows (seq <= 0)
        var disjointTimeline = Timeline()
        let pending = Message(seq: 0, senderId: "demo", author: "阿林", body: "本地待发", createdAt: "2026-12-31T16:10:00", nonce: "n-pending", recalled: false, revision: 0)
        let latest = (500...520).map { seq in
            Message(seq: seq, senderId: "peer", author: "小雨", body: "m\(seq)", createdAt: "2026-12-31T16:00:00", recalled: false, revision: 0)
        }
        disjointTimeline.upsert(MessagePage(reactions: nil, messages: [pending] + latest, attachments: nil))
        let anchorBatch = (100...159).map { seq in
            Message(seq: seq, senderId: "peer", author: "小雨", body: "old-\(seq)", createdAt: "2026-12-31T14:00:00", recalled: false, revision: 0)
        }
        let didReplaceDisjoint = disjointTimeline.applyAnchorPage(
            MessagePage(reactions: nil, messages: anchorBatch, attachments: nil),
            before: 160
        )
        #expect(didReplaceDisjoint == true)
        #expect(disjointTimeline.hasEarlier == true)
        #expect(disjointTimeline.messages.contains(where: { $0.seq == 0 && $0.nonce == "n-pending" }))
        #expect(disjointTimeline.messages.contains(where: { $0.seq == 120 }))
        #expect(!disjointTimeline.messages.contains(where: { $0.seq == 510 }))
    }

    @Test func branchInnerContextMenuRetainsTodoNoteAndCopyWithoutRecursiveBranch() {
        let ownTwin = Message(
            seq: 102, senderId: "bot:g1", author: "娃哥（分身）",
            body: "### 回复内容\n- 要点", createdAt: "2026-12-31T07:59:30Z", recalled: false, revision: 2,
            meta: MessageMeta(kind: "orca_twin", state: .succeeded, groupBotId: "g1")
        )
        let layout = ChatMessageMenuModel.layout(
            for: ownTwin, mine: true, files: [], hasOwnTodo: false, hasOwnNote: false, selecting: false,
            allowBranchReply: false
        )
        let kinds = layout.allItems.map(\.kind)
        #expect(!kinds.contains(.branchReply))
        #expect(kinds.contains(.collect))
        #expect(kinds.contains(.note))
        #expect(kinds.contains(.copy))
        #expect(kinds.contains(.copyMarkdown))
        #expect(kinds.contains(.aiExplain))
        #expect(kinds.contains(.copyLink))
        #expect(kinds.contains(.recall))
        #expect(kinds.contains(.delete))

        let ownHuman = Message(
            seq: 103, senderId: "demo", author: "阿林",
            body: "分支里的普通消息", createdAt: "2026-12-31T08:00:00Z", recalled: false, revision: 0
        )
        let humanLayout = ChatMessageMenuModel.layout(
            for: ownHuman, mine: true, files: [], hasOwnTodo: true, hasOwnNote: true, selecting: false,
            allowBranchReply: false
        )
        #expect(humanLayout.quickCards.first(where: { $0.kind == .collect })?.title == "取消转待办")
        #expect(humanLayout.quickCards.first(where: { $0.kind == .note })?.title == "取消转小记")
        #expect(humanLayout.allItems.contains { $0.kind == .edit })
        #expect(!humanLayout.allItems.contains { $0.kind == .branchReply })
    }
}
