#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

private final class LookupSpyProtocol: URLProtocol {
    static var capturedRequests: [URLRequest] = []
    static var handler: ((URLRequest) throws -> (Int, Data))?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        Self.capturedRequests.append(request)
        do {
            guard let handler = Self.handler else {
                client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
                return
            }
            let (status, data) = try handler(request)
            let response = HTTPURLResponse(
                url: request.url!, statusCode: status, httpVersion: nil,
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

@Suite(.serialized) struct LookupTests {
    private func makeFixtureClient() -> APIClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FixtureProtocol.self]
        return APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))
    }

    private func makeSpyClient(handler: @escaping (URLRequest) throws -> (Int, Data)) -> APIClient {
        LookupSpyProtocol.capturedRequests = []
        LookupSpyProtocol.handler = handler
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [LookupSpyProtocol.self]
        return APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))
    }

    @Test func definitionParserMatchesWebContract() {
        let raw = """
        adj. 幂等的；重复执行结果不变的
        解释：常用于描述接口、重试或分布式消息处理的安全特性。
        搭配：idempotent request 幂等请求
        音标：[/ˌaɪdɛmˈpoʊtənt/]
        """
        let parsed = LookupDefinitionParser.parse(raw)
        #expect(parsed.ipa == "/ˌaɪdɛmˈpoʊtənt/")
        #expect(parsed.partOfSpeech == "adj.")
        #expect(parsed.meaning == "幂等的；重复执行结果不变的")
        #expect(parsed.explain == "常用于描述接口、重试或分布式消息处理的安全特性。")
        #expect(parsed.example == "搭配：idempotent request 幂等请求")
        #expect(parsed.hasStructuredFields)

        // Inline 搭配 split
        let inline = LookupDefinitionParser.parse("v. 协调，对齐 常用搭配：align with team 与团队对齐")
        #expect(inline.partOfSpeech == "v.")
        #expect(inline.meaning == "协调，对齐")
        #expect(inline.example == "常用搭配：align with team 与团队对齐")

        // Plain Chinese explain has no structured fields
        let plain = LookupDefinitionParser.parse("「灰度发布」指先面向小比例用户放量验证，再逐步扩大范围。")
        #expect(!plain.hasStructuredFields)
        #expect(plain.meaning == "「灰度发布」指先面向小比例用户放量验证，再逐步扩大范围。")

        // IPA validation & short English detection
        #expect(LookupDefinitionParser.normalizeIpa("  /ˈwɜːrk/  ") == "/ˈwɜːrk/")
        #expect(LookupDefinitionParser.normalizeIpa("///") == nil)
        #expect(LookupDefinitionParser.normalizeIpa("12345") == nil)
        #expect(LookupDefinitionParser.isShortEnglish("idempotent"))
        #expect(LookupDefinitionParser.isShortEnglish("Pursuing goal"))
        #expect(!LookupDefinitionParser.isShortEnglish("灰度发布"))
        #expect(!LookupDefinitionParser.isShortEnglish("one two three four five six seven eight nine"))
    }

    @Test func queryFactoriesAndDefaultLanguageMatchWeb() {
        #expect(LookupLanguage.defaultTarget(for: "灰度发布") == .en)
        #expect(LookupLanguage.defaultTarget(for: "idempotent") == .zh)

        let longContext = String(repeating: "语", count: 1200)
        let explain = LookupQuery.explain(text: "  幂等  ", context: longContext)
        #expect(explain.text == "幂等")
        #expect(explain.target == .en)
        #expect(explain.translateOnly == true)
        #expect(explain.question == LookupMode.explainPrompt)
        #expect(explain.context?.count == 1000)

        let longQuestion = String(repeating: "问", count: 600)
        let follow = LookupQuery.followUp(text: "Relay", question: longQuestion, context: "原句")
        #expect(follow.question?.count == 500)
        #expect(follow.translateOnly == true)
        #expect(follow.context == "原句")
    }

    @Test func lookupAndRetryUse60SecondTimeoutAndWordbookCRUDWorks() async throws {
        let spy = makeSpyClient { req in
            let path = req.url?.path ?? ""
            if path == "/api/lookup" {
                let data = Data(#"{"code":0,"message":"ok","data":{"answer":"解释结果","word":null,"pending":false,"ipa":null}}"#.utf8)
                return (200, data)
            }
            if path.hasPrefix("/api/lookup/") && path.hasSuffix("/retry") {
                let data = Data(#"{"code":0,"message":"ok","data":{"answer":"重试结果","word":null,"pending":false,"ipa":"/ˈrɛtri/"}}"#.utf8)
                return (200, data)
            }
            return (404, Data(#"{"code":40400,"message":"not found","data":null}"#.utf8))
        }

        let reqId = UUID().uuidString.lowercased()
        let res = try await spy.lookup(.explain(text: "灰度发布", requestId: reqId))
        #expect(res.answer == "解释结果")
        let firstReq = try #require(LookupSpyProtocol.capturedRequests.first)
        #expect(firstReq.timeoutInterval == 60)

        let retried = try await spy.retryLookup(requestId: reqId)
        #expect(retried.ipa == "/ˈrɛtri/")
        let secondReq = try #require(LookupSpyProtocol.capturedRequests.last)
        #expect(secondReq.timeoutInterval == 60)

        // Exercise all 6 endpoints against FixtureProtocol.
        let api = makeFixtureClient()
        let explainResult = try await api.lookup(.explain(text: "幂等", context: "需要保证接口幂等"))
        #expect(explainResult.answer.contains("幂等"))
        #expect(explainResult.word == nil)

        let wordResult = try await api.lookup(.translate(text: "idempotent", target: .zh, translateOnly: false))
        #expect(wordResult.ipa == "/ˌaɪdɛmˈpoʊtənt/")
        #expect(wordResult.word?.term == "idempotent")

        let bookmarked = try await api.bookmarkWord(requestId: UUID().uuidString.lowercased(), text: "灰度发布", answer: "小流量验证策略")
        #expect(bookmarked.term == "灰度发布")

        let listed = try await api.searchWordbook(search: "灰度")
        #expect(listed.contains { $0.id == bookmarked.id })

        let updated = try await api.updateWordbook(id: bookmarked.id, revision: bookmarked.revision, mastered: true)
        #expect(updated)
        let masteredList = try await api.searchWordbook(search: "灰度", mastered: true)
        #expect(masteredList.contains { $0.id == bookmarked.id && $0.mastered })

        let deleted = try await api.deleteWordbook(id: bookmarked.id, revision: bookmarked.revision + 1)
        #expect(deleted)
        let afterDelete = try await api.searchWordbook(search: "灰度")
        #expect(afterDelete.allSatisfy { $0.id != bookmarked.id })
    }

    @Test func draftStoreLookupHistoryCapsAt50AndIsolatesAccounts() throws {
        let root = URL.temporaryDirectory.appending(path: "wao-lookup-history-" + String.requestID)
        defer { try? FileManager.default.removeItem(at: root) }

        let profileA = AuthSession(
            accountId: "acc-a",
            member: Member(id: "m1", name: "阿林", initial: "林", color: "#4358d6", role: "成员")
        )
        let profileB = AuthSession(
            accountId: "acc-a",
            member: Member(id: "m2", name: "小雨", initial: "雨", color: "#4358d6", role: "成员")
        )
        let storeA = DraftStore(profile: profileA, root: root)
        let storeB = DraftStore(profile: profileB, root: root)

        var list: [LocalLookupHistoryItem] = []
        for i in 1...60 {
            let item = LocalLookupHistoryItem(
                text: "term-\(i)",
                mode: .explain,
                target: .zh,
                answer: "answer-\(i)"
            )
            list = LocalLookupHistoryItem.upsert(item, into: list)
        }
        #expect(list.count == 50)
        #expect(list.first?.text == "term-60")

        // Deduplicate same term+mode and move to top.
        let dup = LocalLookupHistoryItem(text: "TERM-55", mode: .explain, target: .zh, answer: "updated-55")
        list = LocalLookupHistoryItem.upsert(dup, into: list)
        #expect(list.count == 50)
        #expect(list.first?.answer == "updated-55")

        try storeA.storeCachedLookupHistory(list)
        #expect(storeA.cachedLookupHistory().count == 50)
        #expect(storeA.cachedLookupHistory().first?.text == "TERM-55")
        #expect(storeB.cachedLookupHistory().isEmpty)
        #expect(try storeA.notes().isEmpty)
        #expect(try storeA.pending().isEmpty)

        try storeA.storeCachedLookupHistory([])
        #expect(storeA.cachedLookupHistory().isEmpty)
    }

    @Test func candidateExtractorAndChatInitialInputHandleShortAndLongMessages() {
        let shortInput = AiLookupInitialInput.fromChatMessage("  什么是幂等性？ ")
        #expect(shortInput.autoRun == true)
        #expect(shortInput.text == "什么是幂等性？")
        #expect(shortInput.context == nil)
        #expect(shortInput.candidates.isEmpty)

        let longMsg = "明天评审一下 MCP 与 Relay 的「灰度发布」方案，注意核对 https://wao.wayuwa.cn/docs/123 里的 SwiftUI 缓存一致性与 idempotent 重试策略。"
        let longInput = AiLookupInitialInput.fromChatMessage(longMsg)
        #expect(longInput.autoRun == false)
        #expect(longInput.text.isEmpty)
        #expect(longInput.context == longMsg)
        #expect(longInput.candidates.contains("灰度发布"))
        #expect(longInput.candidates.contains("MCP"))
        #expect(longInput.candidates.contains("Relay"))
        #expect(longInput.candidates.contains("SwiftUI"))
        #expect(longInput.candidates.contains("idempotent"))
        #expect(!longInput.candidates.contains(where: { $0.contains("https") || $0.contains("wayuwa") }))
    }

    @Test func chatMenuPlacesAiExplainInPrimarySectionWithoutTouchingTopFourCards() {
        let textMsg = Message(
            seq: 1, senderId: "peer", author: "小雨", body: "帮我看看这段 Relay 架构设计",
            createdAt: "2026-12-28T09:00:00", recalled: false, revision: 0
        )
        let layout = ChatMessageMenuModel.layout(
            for: textMsg, mine: false, files: [], hasOwnTodo: false, hasOwnNote: false, selecting: false
        )
        // Top 4 quick cards untouched.
        #expect(layout.quickCards.map(\.kind) == [.reply, .orca, .collect, .note])
        #expect(layout.quickCards.map(\.shortTitle) == ["回复", "转到 Orca", "转待办", "转小记"])
        // Section 1 primary includes branchReply, select and aiExplain.
        #expect(layout.sections.first?.id == "primary")
        #expect(layout.sections.first?.items.map(\.kind) == [.branchReply, .select, .aiExplain])
        #expect(layout.sections.first?.items.last?.title == "AI 解释")
        #expect(layout.sections.first?.items.last?.systemImage == "lightbulb")

        // Image-only message omits aiExplain.
        let imageAtt = [Attachment(seq: 2, idx: 0, fileName: "shot.png", mediaType: "image/png")]
        let imageMsg = Message(
            seq: 2, senderId: "peer", author: "小雨", body: "",
            createdAt: "2026-12-28T09:01:00", fileName: "shot.png", mediaType: "image/png",
            recalled: false, revision: 0
        )
        let imageLayout = ChatMessageMenuModel.layout(
            for: imageMsg, mine: false, files: imageAtt, hasOwnTodo: false, hasOwnNote: false, selecting: false
        )
        #expect(!imageLayout.allItems.contains { $0.kind == .aiExplain })
    }
}
#endif
