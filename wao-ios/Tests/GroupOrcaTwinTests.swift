#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

private final class GroupOrcaTwinStubProtocol: URLProtocol {
    static var handler: ((URLRequest) throws -> (Int, Data))?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        do {
            guard let handler = Self.handler else {
                client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
                return
            }
            let (status, data) = try handler(request)
            let response = HTTPURLResponse(
                url: request.url!,
                statusCode: status,
                httpVersion: nil,
                headerFields: ["Content-Type": "application/json"]
            )!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }
}

@Suite(.serialized) struct GroupOrcaTwinTests {
    private func makeClient(handler: @escaping (URLRequest) throws -> (Int, Data)) -> APIClient {
        GroupOrcaTwinStubProtocol.handler = handler
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [GroupOrcaTwinStubProtocol.self]
        return APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))
    }

    private func requestBody(_ request: URLRequest) -> Data {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buf = [UInt8](repeating: 0, count: 4096)
        while true {
            let n = stream.read(&buf, maxLength: buf.count)
            if n <= 0 { break }
            data.append(buf, count: n)
        }
        return data
    }

    // MARK: - 1. Bot Decoding & Null Isolation

    @Test func decodesGroupBotVariantsAndNonOwnerNullFields() throws {
        // Owner view with full fields
        let ownerJSON = Data(#"""
        {
          "id": "g1", "name": "娃哥·分身", "description": "desc",
          "avatarColor": "#4358d6", "avatarVersion": 2,
          "botKind": "orca_twin", "ownerMemberId": "m1", "ownerName": "阿林",
          "orcaBotId": "b1", "preferredNodeId": "node-1", "preferredNodeLabel": "Home-Mac",
          "invokePolicy": "whitelist", "allowedMemberIds": ["m2", "m3"],
          "paused": false, "online": true, "onlineState": "online", "canInvoke": true
        }
        """#.utf8)
        let ownerBot = try JSONDecoder().decode(ChatBotProfile.self, from: ownerJSON)
        #expect(ownerBot.isOrcaTwin)
        #expect(ownerBot.invokePolicy == .whitelist)
        #expect(ownerBot.allowedMemberIds == ["m2", "m3"])
        #expect(ownerBot.preferredNodeId == "node-1")
        #expect(ownerBot.preferredNodeLabel == "Home-Mac")
        #expect(ownerBot.statusLabel == "在线")
        #expect(ownerBot.isOwned(by: "m1"))
        #expect(!ownerBot.isOwned(by: "m2"))

        // Non-owner view with null private fields
        let nonOwnerJSON = Data(#"""
        {
          "id": "g2", "name": "设计·分身", "description": "desc",
          "avatarColor": "#6b7280", "avatarVersion": 0,
          "botKind": "orca_twin", "ownerMemberId": "m2", "ownerName": "小雨",
          "orcaBotId": "b2", "preferredNodeId": null, "preferredNodeLabel": null,
          "invokePolicy": "owner_only", "allowedMemberIds": null,
          "paused": true, "online": false, "onlineState": "sleeping_or_stale", "canInvoke": false
        }
        """#.utf8)
        let nonOwnerBot = try JSONDecoder().decode(ChatBotProfile.self, from: nonOwnerJSON)
        #expect(nonOwnerBot.preferredNodeId == nil)
        #expect(nonOwnerBot.preferredNodeLabel == nil)
        #expect(nonOwnerBot.allowedMemberIds == nil)
        #expect(nonOwnerBot.statusLabel == "已暂停")

        // Legacy cached bot with only id + avatarVersion
        let legacyJSON = Data(#"{"id":"wb1","avatarVersion":3}"#.utf8)
        let legacyBot = try JSONDecoder().decode(ChatBotProfile.self, from: legacyJSON)
        #expect(!legacyBot.isOrcaTwin)
        #expect(legacyBot.botKind == .webhook)
        #expect(legacyBot.invokePolicy == .ownerOnly)
        #expect(legacyBot.avatarVersion == 3)
        #expect(!legacyBot.paused)
        #expect(!legacyBot.online)

        // Unknown enum values fall back safely
        let unknownJSON = Data(#"{"id":"u1","botKind":"future_bot","invokePolicy":"future_policy"}"#.utf8)
        let unknownBot = try JSONDecoder().decode(ChatBotProfile.self, from: unknownJSON)
        #expect(unknownBot.botKind == .webhook)
        #expect(unknownBot.invokePolicy == .ownerOnly)
    }

    // MARK: - 2. MessageMeta State Machine & Collapsible Logic

    @Test func messageMetaStateMachineAndPermissions() throws {
        let running = try JSONDecoder().decode(MessageMeta.self, from: Data(#"""
        {
          "kind": "orca_twin", "state": "running", "dispatchId": "d1",
          "ownerMemberId": "owner", "requesterId": "req",
          "botName": "娃哥·分身", "cancellable": true, "retryable": false
        }
        """#.utf8))
        #expect(running.resolvedState == .running)
        #expect(running.isActiveStatus)
        #expect(running.canOperate(viewerId: "owner"))
        #expect(running.canOperate(viewerId: "req"))
        #expect(!running.canOperate(viewerId: "other"))
        #expect(running.canCancel(viewerId: "owner"))
        #expect(running.canCancel(viewerId: "req"))
        #expect(!running.canCancel(viewerId: "other"))
        #expect(!running.canRetry(viewerId: "owner"))
        #expect(OrcaTwinPresentation.statusText(body: "", meta: running).contains("正在调研整理中"))

        let offline = MessageMeta(kind: "orca_twin", state: .offlineQueued, dispatchId: "d2", ownerMemberId: "owner", requesterId: "req")
        #expect(offline.isActiveStatus)
        #expect(OrcaTwinPresentation.statusText(body: "", meta: offline).contains("30 分钟"))

        let failed = MessageMeta(
            kind: "orca_twin", state: .failed, dispatchId: "d3",
            ownerMemberId: "owner", requesterId: "req",
            cancellable: false, retryable: true, errorMessage: "节点暂不可用"
        )
        #expect(!failed.isActiveStatus)
        #expect(!failed.canCancel(viewerId: "owner"))
        #expect(failed.canRetry(viewerId: "req"))
        #expect(!failed.canRetry(viewerId: "stranger"))
        #expect(OrcaTwinPresentation.statusText(body: "fallback", meta: failed) == "节点暂不可用")

        let shortBody = String(repeating: "短", count: 120)
        let longBody = String(repeating: "长", count: 320)
        let succeeded = MessageMeta(kind: "orca_twin", state: .succeeded)
        #expect(!OrcaTwinPresentation.isCollapsible(body: shortBody, meta: succeeded))
        #expect(OrcaTwinPresentation.isCollapsible(body: longBody, meta: succeeded))

        let forcedFalse = MessageMeta(kind: "orca_twin", state: .succeeded, charCount: 420, collapsible: false)
        #expect(!OrcaTwinPresentation.isCollapsible(body: longBody, meta: forcedFalse))

        let unknownState = try JSONDecoder().decode(MessageMeta.self, from: Data(#"{"kind":"orca_twin","state":"brand_new"}"#.utf8))
        #expect(unknownState.resolvedState == .unknown)
    }

    @Test func collapsibleDeduplicatesHeadingAndCapsPreviewLines() {
        let body = """
        ### 验收清单

        第一段说明。
        - 条目一
        - 条目二
        - 条目三
        - 条目四
        - 条目五
        - 条目六
        - 条目七
        - 条目八
        """
        let meta = MessageMeta(kind: "orca_twin", state: .succeeded, charCount: 380, collapsible: true, cardTitle: "验收清单")
        let display = OrcaTwinPresentation.displayBody(body: body, meta: meta)
        #expect(!display.hasPrefix("### 验收清单"))
        let preview = OrcaTwinPresentation.previewBody(displayBody: display)
        let nonEmptyCount = preview.components(separatedBy: "\n").filter { !$0.trimmed.isEmpty }.count
        #expect(nonEmptyCount >= 6 && nonEmptyCount <= 7)
    }

    // MARK: - 3. Markdown Sanitizer, Quote Preview & Auto-Followup

    @Test func stripsMarkdownFromQuotePreviewsAndDetectsFollowupTwin() {
        let raw = """
        ### 标题 **加粗**
        - **第一条** 说明 `code` 和 [链接](https://example.com)
        > 引用内容
        1. 有序条目
        """
        let cleaned = OrcaTwinPresentation.stripMarkdown(raw)
        #expect(!cleaned.contains("###"))
        #expect(!cleaned.contains("**"))
        #expect(!cleaned.contains("- "))
        #expect(!cleaned.contains("`"))
        #expect(!cleaned.contains("https://example.com"))
        #expect(cleaned.contains("标题 加粗"))
        #expect(cleaned.contains("第一条 说明 code 和 链接"))
        #expect(cleaned.contains("引用内容"))
        #expect(cleaned.contains("有序条目"))

        let twinMsg = Message(
            seq: 10, senderId: "bot:g1", author: "娃哥·分身",
            body: "### 原文标题\n- **重点** 内容",
            createdAt: "2026-12-24T09:00:00",
            quote: "### 服务端引用\n- **重点** 内容",
            quoteAuthor: "娃哥·分身",
            recalled: false, revision: 1,
            meta: MessageMeta(
                kind: "orca_twin", state: .succeeded, groupBotId: "g1", botName: "娃哥·分身",
                cardTitle: "跨端验收清单", cardSummary: "覆盖 4 项核心契约"
            )
        )
        let quoteForComposer = OrcaTwinPresentation.cleanQuotePreview(for: twinMsg)
        #expect(quoteForComposer == "跨端验收清单 · 覆盖 4 项核心契约")
        #expect(!quoteForComposer.contains("#"))
        #expect(!quoteForComposer.contains("**"))
        #expect(!quoteForComposer.contains("- "))

        let embedded = twinMsg.quotePreview ?? ""
        #expect(!embedded.contains("###"))
        #expect(!embedded.contains("**"))
        #expect(!embedded.contains("- "))

        let activeBot = ChatBotProfile(id: "g1", name: "娃哥·分身", botKind: .orcaTwin, paused: false, online: true)
        let pausedBot = ChatBotProfile(id: "g1", name: "娃哥·分身", botKind: .orcaTwin, paused: true, online: false)
        #expect(OrcaTwinPresentation.followupTwin(for: twinMsg, groupBots: [activeBot], isGroup: true)?.name == "娃哥·分身")
        #expect(OrcaTwinPresentation.followupTwin(for: twinMsg, groupBots: [pausedBot], isGroup: true) == nil)
        #expect(OrcaTwinPresentation.followupTwin(for: twinMsg, groupBots: [activeBot], isGroup: false) == nil)
    }

    // MARK: - 4. @ Mention Detection, Ordering & UTF-16 Replacement

    @Test func mentionEngineDetectsFiltersAndAppliesUTF16Safely() {
        #expect(ChatMentionEngine.detect(in: "@", caretUTF16: 1) == ChatMentionQuery(from: 0, to: 1, query: ""))
        #expect(ChatMentionEngine.detect(in: "你好 ＠娃", caretUTF16: 5) == ChatMentionQuery(from: 3, to: 5, query: "娃"))
        #expect(ChatMentionEngine.detect(in: "test@example.com", caretUTF16: 16) == nil)
        #expect(ChatMentionEngine.detect(in: "@@娃", caretUTF16: 3) == nil)

        let bots = [
            ChatBotProfile(id: "p1", name: "设计·分身", botKind: .orcaTwin, paused: true, online: false),
            ChatBotProfile(id: "o1", name: "娃哥·分身", botKind: .orcaTwin, paused: false, online: true),
            ChatBotProfile(id: "wb", name: "通知机器人", botKind: .webhook)
        ]
        let people = [
            Inbox.Person(roomId: "group", memberId: "me", name: "我", avatarVersion: nil, joinedSeq: 0, readSeq: 0),
            Inbox.Person(roomId: "group", memberId: "u2", name: "陈默", avatarVersion: nil, joinedSeq: 0, readSeq: 0),
            Inbox.Person(roomId: "group", memberId: "u1", name: "小雨", avatarVersion: nil, joinedSeq: 0, readSeq: 0)
        ]
        let groupList = ChatMentionEngine.candidates(query: "", isGroup: true, bots: bots, participants: people, me: "me")
        #expect(groupList.map(\.id) == ["twin:o1", "twin:p1", "member:u2", "member:u1"])
        #expect(groupList[0].isOnline && !groupList[0].isPaused)
        #expect(groupList[1].isPaused && groupList[1].statusText == "已暂停")

        let directList = ChatMentionEngine.candidates(query: "", isGroup: false, bots: bots, participants: people, me: "me")
        #expect(directList.allSatisfy { !$0.isTwin })

        let prefix = "请 @娃 看看"
        let q = ChatMentionEngine.detect(in: prefix, caretUTF16: 4)!
        let applied = ChatMentionEngine.apply(candidateName: "娃哥·分身", to: prefix, range: q)
        #expect(applied.text == "请 @娃哥·分身  看看")
        #expect(applied.nextCaretUTF16 == ("请 @娃哥·分身 " as NSString).length)
    }

    // MARK: - 5. SSE Parsing & Group Bot / Dispatch API

    @Test func parsesSSEMessageUpdatedAndConversionChanged() {
        let updated = APIClient.parseSSEEvent(
            event: "message_updated",
            data: #"{"roomId":"group","seqs":[6],"seq":6,"action":"running","version":42}"#
        )
        #expect(updated == APIClient.ConversationEvent(
            kind: .messageUpdated, roomId: "group", seqs: [6], action: "running", version: 42
        ))

        let conv = APIClient.parseSSEEvent(
            event: "conversion_changed",
            data: #"{"roomId":"chat","seq":3}"#
        )
        #expect(conv?.kind == .conversionChanged)
        #expect(conv?.seqs == [3])

        #expect(APIClient.parseSSEEvent(event: "heartbeat", data: "ok") == nil)
        #expect(APIClient.parseSSEEvent(event: "message_updated", data: #"{"roomId":"","seqs":[1]}"#) == nil)
    }

    @Test func groupBotAndTwinDispatchAPIs() async throws {
        var seen: [(String, String)] = []
        let api = makeClient { req in
            let method = req.httpMethod ?? ""
            let path = req.url?.path ?? ""
            seen.append((method, path))
            switch (method, path) {
            case ("GET", "/api/conversations/group/bots"):
                return (200, Data(#"{"code":0,"data":[{"id":"g1","name":"娃哥·分身","botKind":"orca_twin","ownerMemberId":"m1","preferredNodeId":null,"allowedMemberIds":null,"paused":false,"online":true,"onlineState":"online","canInvoke":true}]}"#.utf8))
            case ("POST", "/api/conversations/group/bots"):
                let obj = try JSONSerialization.jsonObject(with: self.requestBody(req)) as? [String: Any]
                #expect(obj?["botKind"] as? String == "orca_twin")
                #expect(obj?["invokePolicy"] as? String == "owner_only")
                return (200, Data(#"{"code":0,"data":{"id":"g2","token":null,"profile":{"id":"g2","name":"新分身","botKind":"orca_twin","ownerMemberId":"m1","paused":false,"online":true,"canInvoke":true}}}"#.utf8))
            case ("PUT", "/api/conversations/group/bots/g2"):
                return (200, Data(#"{"code":0,"data":{"id":"g2","name":"新分身","botKind":"orca_twin","paused":true,"online":false,"canInvoke":false}}"#.utf8))
            case ("DELETE", "/api/conversations/group/bots/g2"):
                return (200, Data(#"{"code":0,"data":null}"#.utf8))
            case ("POST", "/api/conversations/group/orca-twins/dispatches/disp_1/cancel"):
                return (200, Data(#"{"code":0,"data":{"id":"disp_1","botId":"b1","botName":"娃哥·分身","mode":"new_chat","roomId":"group","seqs":[5],"includeQuotes":true,"status":"cancelled","createdAt":"","updatedAt":"","expiresAt":""}}"#.utf8))
            case ("POST", "/api/conversations/group/orca-twins/dispatches/disp_1/retry"):
                return (200, Data(#"{"code":0,"data":{"id":"disp_1","botId":"b1","botName":"娃哥·分身","mode":"new_chat","roomId":"group","seqs":[5],"includeQuotes":true,"status":"queued","createdAt":"","updatedAt":"","expiresAt":""}}"#.utf8))
            default:
                return (404, Data(#"{"code":40400,"message":"not found"}"#.utf8))
            }
        }

        let bots = try await api.groupBots("group")
        #expect(bots.count == 1 && bots[0].isOrcaTwin && bots[0].preferredNodeId == nil)

        let created = try await api.addGroupBot(
            "group",
            input: GroupBotUpsertRequest(
                name: "新分身", description: "desc", avatarColor: "#4358d6",
                botKind: .orcaTwin, orcaBotId: "b2", preferredNodeId: nil,
                invokePolicy: .ownerOnly, allowedMemberIds: [], paused: false
            )
        )
        #expect(created.id == "g2" && created.token == nil && created.profile?.isOrcaTwin == true)

        let updated = try await api.updateGroupBot(
            "group", botId: "g2",
            input: GroupBotUpsertRequest(
                name: "新分身", description: "desc", avatarColor: "#4358d6",
                botKind: .orcaTwin, orcaBotId: "b2", preferredNodeId: nil,
                invokePolicy: .ownerOnly, allowedMemberIds: [], paused: true
            )
        )
        #expect(updated?.paused == true)

        try await api.removeGroupBot("group", botId: "g2")

        let cancelled = try await api.cancelGroupOrcaTwinDispatch(roomId: "group", dispatchId: "disp_1")
        #expect(cancelled.status == "cancelled")

        let retried = try await api.retryGroupOrcaTwinDispatch(roomId: "group", dispatchId: "disp_1")
        #expect(retried.status == "queued")

        // Invalid dispatchId blocked before hitting network
        var rejected = false
        do {
            _ = try await api.cancelGroupOrcaTwinDispatch(roomId: "group", dispatchId: "../bad")
        } catch APIError.invalidConfiguration {
            rejected = true
        }
        #expect(rejected)
        #expect(seen.count == 6)
    }
}
#endif
