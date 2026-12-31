#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

private final class WeReadStubProtocol: URLProtocol {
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

@Suite(.serialized) struct WeReadTests {
    private func makeClient(handler: @escaping (URLRequest) throws -> (Int, Data)) -> APIClient {
        WeReadStubProtocol.handler = handler
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [WeReadStubProtocol.self]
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

    private func tempRoot() -> URL {
        URL.temporaryDirectory.appending(path: "wao-weread-\(UUID().uuidString)")
    }

    private var demoProfile: AuthSession {
        AuthSession(
            accountId: "acc-weread-\(UUID().uuidString)",
            member: Member(id: "demo", name: "阿林", initial: "林", color: "#4358d6", role: "成员")
        )
    }

    // MARK: - 1. All 8 weread-v1 Endpoints & Request Semantics

    @Test func bindingEndpointsCoverDefaultShareToggleOmitsApiKeyAndDelete() async throws {
        var calls: [(method: String, path: String, json: [String: Any])] = []
        let api = makeClient { req in
            let body = self.requestBody(req)
            let obj = (try? JSONSerialization.jsonObject(with: body) as? [String: Any]) ?? [:]
            calls.append((req.httpMethod ?? "", req.url?.path ?? "", obj))
            switch (req.httpMethod, req.url?.path) {
            case ("GET", "/api/weread/binding"):
                return (200, Data(#"{"code":0,"message":"ok","data":{"bound":true,"keyHint":"wrk-••••3f9a","shareReadingEnabled":true,"lastSyncedAt":"2026-12-29T10:15:00+08:00"}}"#.utf8))
            case ("PUT", "/api/weread/binding"):
                let share = (obj["shareReadingEnabled"] as? Bool) ?? true
                return (200, Data(#"{"code":0,"message":"ok","data":{"bound":true,"keyHint":"wrk-••••9a2b","shareReadingEnabled":\#(share),"lastSyncedAt":"2026-12-29T10:16:00+08:00"}}"#.utf8))
            case ("DELETE", "/api/weread/binding"):
                return (200, Data(#"{"code":0,"message":"ok","data":null}"#.utf8))
            default:
                return (404, Data(#"{"code":40400,"message":"not found"}"#.utf8))
            }
        }

        // GET binding
        let initial = try await api.weReadBinding()
        #expect(initial.bound == true)
        #expect(initial.keyHint == "wrk-••••3f9a")
        #expect(initial.shareReadingEnabled == true)

        // First bind defaults shareReadingEnabled = true
        let bindReq = WeReadBindingUpdateRequest.bind(apiKey: "  wrk-test-secret-key-9a2b  ")
        let bound = try await api.updateWeReadBinding(bindReq)
        #expect(bound.bound == true)
        #expect(bound.shareReadingEnabled == true)
        #expect(calls.last?.method == "PUT")
        #expect(calls.last?.path == "/api/weread/binding")
        #expect(calls.last?.json["apiKey"] as? String == "wrk-test-secret-key-9a2b")
        #expect(calls.last?.json["shareReadingEnabled"] as? Bool == true)

        // Toggle-only update MUST NOT contain "apiKey" key in JSON
        let toggleReq = WeReadBindingUpdateRequest.toggleShare(enabled: false)
        let toggled = try await api.updateWeReadBinding(toggleReq)
        #expect(toggled.shareReadingEnabled == false)
        #expect(calls.last?.json.keys.contains("apiKey") == false)
        #expect(calls.last?.json["shareReadingEnabled"] as? Bool == false)

        // DELETE unbind
        try await api.unbindWeRead()
        #expect(calls.last?.method == "DELETE")
        #expect(calls.last?.path == "/api/weread/binding")

        // Empty apiKey rejected before network call
        var emptyRejected = false
        do {
            _ = try await api.updateWeReadBinding(.bind(apiKey: "   "))
        } catch APIError.server {
            emptyRejected = true
        }
        #expect(emptyRejected)
    }

    @Test func overviewNotesImportPeerAndShareQuoteEndpointsWorkAndValidateInputs() async throws {
        var captured: [(method: String, path: String, query: String, json: [String: Any])] = []
        var forceShareForbidden = false

        let api = makeClient { req in
            let body = self.requestBody(req)
            let obj = (try? JSONSerialization.jsonObject(with: body) as? [String: Any]) ?? [:]
            let path = req.url?.path ?? ""
            let query = req.url?.query ?? ""
            captured.append((req.httpMethod ?? "", path, query, obj))

            switch (req.httpMethod, path) {
            case ("GET", "/api/weread/overview"):
                let json = #"""
                {"code":0,"message":"ok","data":{
                  "stale":false,"error":null,"weeklyDurationSec":18720,"weeklyCompareSec":4320,
                  "weeklyActiveDays":5,"streakDays":12,
                  "dailyBars":[{"date":"2026-12-23","label":"一","durationSec":1800}],
                  "shelfTotalCount":42,"ebookCount":36,"albumCount":5,"mpCount":1,
                  "topBooks":[{"bookId":"b1","title":"设计心理学","author":"诺曼","progress":68,"readingTimeSec":12600,"secret":0}],
                  "books":[
                    {"bookId":"b1","title":"设计心理学","author":"诺曼","progress":68,"readingTimeSec":12600,"secret":false},
                    {"bookId":"b2","title":"私密日记","author":"阿林","progress":120,"readingTimeSec":3600,"secret":1}
                  ]
                }}
                """#
                return (200, Data(json.utf8))
            case ("GET", "/api/weread/books/b2/notes"):
                let json = #"""
                {"code":0,"message":"ok","data":{
                  "book":{"bookId":"b2","title":"私密日记","author":"阿林","progress":40,"readingTimeSec":3600,"secret":1,"readerLink":"https://weread.qq.com/web/reader/b2"},
                  "chapters":[{"chapterUid":101,"chapterTitle":"第一章","items":[
                    {"id":"n1","type":"highlight","markText":"安静地阅读是最好的思考方式。","thoughtText":"深有同感","createdAt":"1766970000"},
                    {"id":"n2","type":"thought","markText":"记录此刻","createdAt":"2026-12-29T09:00:00+08:00"}
                  ]}]
                }}
                """#
                return (200, Data(json.utf8))
            case ("POST", "/api/weread/import-file"):
                return (200, Data(#"{"code":0,"message":"ok","data":{"ok":true,"title":"周末散步路线"}}"#.utf8))
            case ("GET", "/api/weread/peer/peer1/reading"):
                return (200, Data(#"{"code":0,"message":"ok","data":{"visible":true,"book":{"title":"设计心理学","author":"诺曼","progress":68.4,"updatedAt":"2026-12-29T08:00:00Z"}}}"#.utf8))
            case ("POST", "/api/weread/share-quote"):
                if forceShareForbidden {
                    return (403, Data(#"{"code":40300,"message":"私密阅读书籍禁止分享到聊天","data":null}"#.utf8))
                }
                return (200, Data(#"{"code":0,"message":"ok","data":{"ok":true,"seq":88,"roomId":"chat"}}"#.utf8))
            default:
                return (404, Data(#"{"code":40400,"message":"not found"}"#.utf8))
            }
        }

        // Overview refresh=false & refresh=true
        let overview = try await api.weReadOverview(refresh: false)
        #expect(captured.last?.query == "refresh=false")
        #expect(overview.shelfTotalCount == 42)
        #expect(overview.ebookCount == 36)
        #expect(overview.albumCount == 5)
        #expect(overview.mpCount == 1)
        #expect(overview.books.count == 2)
        // Strict server shelfTotalCount MUST NOT be replaced by books.count
        #expect(WeReadPresentation.shelfTotalLabel(overview: overview) == "共 42 项")
        #expect(WeReadPresentation.shelfCompositionItems(overview: overview).map(\.count) == [36, 5, 1])
        // Flexible secret Int/Bool decoding & progress clamping
        #expect(overview.books[0].secret == false)
        #expect(overview.books[1].secret == true)
        #expect(overview.books[1].progress == 100)
        #expect(WeReadPresentation.canShareQuote(for: overview.books[0]) == true)
        #expect(WeReadPresentation.canShareQuote(for: overview.books[1]) == false)

        _ = try await api.weReadOverview(refresh: true)
        #expect(captured.last?.query == "refresh=true")

        // Book notes + numeric chapterUid + Unix timestamp
        let notes = try await api.weReadBookNotes(bookId: "b2", refresh: true)
        #expect(captured.last?.path == "/api/weread/books/b2/notes")
        #expect(captured.last?.query == "refresh=true")
        #expect(notes.book.secret == true)
        #expect(notes.chapters.first?.chapterUid == "101")
        #expect(notes.chapters.first?.items.first?.type == .highlight)
        #expect(notes.chapters.first?.items.last?.type == .thought)

        // Path traversal guard on bookId and memberId
        var badBookRejected = false
        do { _ = try await api.weReadBookNotes(bookId: "../secret") }
        catch APIError.invalidConfiguration { badBookRejected = true }
        #expect(badBookRejected)

        var badPeerRejected = false
        do { _ = try await api.weReadPeerReading(memberId: "peer/evil") }
        catch APIError.invalidConfiguration { badPeerRejected = true }
        #expect(badPeerRejected)

        // Import file
        let imported = try await api.importToWeRead(sourceType: .note, sourceId: "note-123")
        #expect(imported.ok == true)
        #expect(imported.title == "周末散步路线")
        #expect(captured.last?.json["sourceType"] as? String == "note")
        #expect(captured.last?.json["sourceId"] as? String == "note-123")

        // Peer reading
        let peer = try await api.weReadPeerReading(memberId: "peer1")
        #expect(peer.visible == true)
        #expect(peer.book?.progress == 68)
        #expect(WeReadPresentation.peerReadingText(peer) == "最近在读《设计心理学》· 68%")
        #expect(WeReadPresentation.peerReadingText(WeReadPeerReading(visible: false, book: peer.book)) == nil)
        #expect(WeReadPresentation.peerReadingText(WeReadPeerReading(visible: true, book: nil)) == nil)

        // Share quote success (blank chapter/thought omitted)
        let shareResp = try await api.shareWeReadQuote(WeReadShareQuoteRequest(
            roomId: "chat",
            bookId: "b1",
            bookTitle: "设计心理学",
            chapterTitle: "  ",
            quote: "好的设计无需解释。",
            thought: nil
        ))
        #expect(shareResp.ok == true)
        #expect(shareResp.seq == 88)
        #expect(captured.last?.json.keys.contains("chapterTitle") == false)
        #expect(captured.last?.json.keys.contains("thought") == false)

        // Share quote 403 error surfaced cleanly
        forceShareForbidden = true
        var forbiddenMessage: String?
        do {
            _ = try await api.shareWeReadQuote(WeReadShareQuoteRequest(
                roomId: "chat",
                bookId: "b2",
                bookTitle: "私密日记",
                quote: "秘密内容"
            ))
        } catch APIError.server(let msg) {
            forbiddenMessage = msg
        }
        #expect(forbiddenMessage == "私密阅读书籍禁止分享到聊天")
    }

    // MARK: - 2. Zero Plaintext API Key Storage Guarantee

    @Test @MainActor func workspaceNeverPersistsPlaintextApiKeyInDefaultsOrDrafts() async throws {
        let sentinelKey = "wrk-ULTRA-SECRET-DO-NOT-PERSIST-998877"
        let api = makeClient { req in
            switch (req.httpMethod, req.url?.path) {
            case ("PUT", "/api/weread/binding"):
                return (200, Data(#"{"code":0,"message":"ok","data":{"bound":true,"keyHint":"wrk-••••8877","shareReadingEnabled":true,"lastSyncedAt":"2026-12-29T10:20:00+08:00"}}"#.utf8))
            case ("GET", "/api/weread/overview"):
                return (200, Data(#"{"code":0,"message":"ok","data":{"stale":false,"weeklyDurationSec":3600,"weeklyActiveDays":1,"streakDays":1,"dailyBars":[],"shelfTotalCount":1,"ebookCount":1,"albumCount":0,"mpCount":0,"topBooks":[],"books":[]}}"#.utf8))
            default:
                return (404, Data(#"{"code":40400,"message":"not found"}"#.utf8))
            }
        }

        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let space = Workspace(profile: demoProfile, api: api, root: root, network: NetworkMonitor(initialOnline: true))
        let status = try await space.bindWeRead(apiKey: sentinelKey)
        #expect(status.bound == true)
        #expect(status.keyHint == "wrk-••••8877")
        #expect(space.isWeReadBound == true)

        // Inspect all UserDefaults values
        let defaultsDump = String(describing: UserDefaults.standard.dictionaryRepresentation())
        #expect(!defaultsDump.contains(sentinelKey))

        // Inspect every file created under DraftStore root
        let enumerator = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)
        while let fileURL = enumerator?.nextObject() as? URL {
            if let content = try? String(contentsOf: fileURL, encoding: .utf8) {
                #expect(!content.contains(sentinelKey))
            }
        }
    }

    // MARK: - 3. weread_quote Decoding & Backward Compatibility

    @Test func weReadQuoteMetaDecodesAndPreservesOrcaAndLegacyMessages() throws {
        let quoteJSON = #"""
        {
          "seq": 10,
          "senderId": "peer",
          "author": "小雨",
          "body": "正文兜底",
          "createdAt": "2026-12-29T11:00:00",
          "recalled": false,
          "revision": 0,
          "meta": {
            "kind": "weread_quote",
            "bookId": "book_1",
            "bookTitle": "设计心理学",
            "chapterTitle": "第一章",
            "quote": "好的设计无需解释。",
            "thought": "写界面时值得反复看。"
          }
        }
        """#
        let quoteMsg = try JSONDecoder().decode(Message.self, from: Data(quoteJSON.utf8))
        let payload = try #require(quoteMsg.weReadQuotePayload)
        #expect(quoteMsg.isWeReadQuoteMessage == true)
        #expect(quoteMsg.isOrcaTwinMessage == false)
        #expect(payload.bookTitle == "设计心理学")
        #expect(payload.chapterTitle == "第一章")
        #expect(payload.quote == "好的设计无需解释。")
        #expect(payload.thought == "写界面时值得反复看。")

        // Minimal quote falls back to body & omits chapter/thought
        let minimalJSON = #"""
        {
          "seq": 11, "senderId": "peer", "author": "小雨", "body": "来自正文的金句",
          "createdAt": "2026-12-29T11:01:00", "recalled": false, "revision": 0,
          "meta": { "kind": "weread_quote", "bookTitle": " " }
        }
        """#
        let minimal = try JSONDecoder().decode(Message.self, from: Data(minimalJSON.utf8))
        let minPayload = try #require(minimal.weReadQuotePayload)
        #expect(minPayload.bookTitle == "微信读书摘录")
        #expect(minPayload.chapterTitle == nil)
        #expect(minPayload.quote == "来自正文的金句")
        #expect(minPayload.thought == nil)

        // Existing orca_twin & legacy nil meta remain completely intact
        let twinJSON = #"""
        {
          "seq": 12, "senderId": "bot:g1", "author": "分身", "body": "运行中",
          "createdAt": "2026-12-29T11:02:00", "recalled": false, "revision": 0,
          "meta": { "kind": "orca_twin", "state": "running", "dispatchId": "d1" }
        }
        """#
        let twin = try JSONDecoder().decode(Message.self, from: Data(twinJSON.utf8))
        #expect(twin.isOrcaTwinMessage == true)
        #expect(twin.isWeReadQuoteMessage == false)
        #expect(twin.meta?.resolvedState == .running)

        let legacyJSON = #"""
        {
          "seq": 13, "senderId": "peer", "author": "小雨", "body": "普通消息",
          "createdAt": "2026-12-29T11:03:00", "recalled": false, "revision": 0
        }
        """#
        let legacy = try JSONDecoder().decode(Message.self, from: Data(legacyJSON.utf8))
        #expect(legacy.meta == nil)
        #expect(legacy.isWeReadQuoteMessage == false)
        #expect(legacy.summary == "普通消息")
    }

    // MARK: - 4. Formatting Boundaries & Draft Builders

    @Test func formattingHelpersHandleZeroRoundingCompareProgressAndTimestamps() {
        #expect(WeReadPresentation.formatCompactDuration(seconds: 0) == "0m")
        #expect(WeReadPresentation.formatCompactDuration(seconds: 30) == "1m")
        #expect(WeReadPresentation.formatCompactDuration(seconds: 1800) == "30m")
        #expect(WeReadPresentation.formatCompactDuration(seconds: 3600) == "1h")
        #expect(WeReadPresentation.formatCompactDuration(seconds: 18720) == "5.2h")

        #expect(WeReadPresentation.formatDetailedDuration(seconds: 0) == "0 分钟")
        #expect(WeReadPresentation.formatDetailedDuration(seconds: 25) == "不到 1 分钟")
        #expect(WeReadPresentation.formatDetailedDuration(seconds: 1500) == "25 分钟")
        #expect(WeReadPresentation.formatDetailedDuration(seconds: 7200) == "2 小时")
        #expect(WeReadPresentation.formatDetailedDuration(seconds: 18720) == "5 小时 12 分钟")

        #expect(WeReadPresentation.formatCompareDelta(seconds: nil) == nil)
        #expect(WeReadPresentation.formatCompareDelta(seconds: 0)?.text == "与上周持平")
        #expect(WeReadPresentation.formatCompareDelta(seconds: 45)?.text == "较上周 +1 分钟")
        #expect(WeReadPresentation.formatCompareDelta(seconds: -1800)?.text == "较上周 -30 分钟")
        #expect(WeReadPresentation.formatCompareDelta(seconds: 4320)?.text == "较上周 +1.2 小时")
        #expect(WeReadPresentation.formatCompareDelta(seconds: -7200)?.direction == .down)

        #expect(WeReadPresentation.clampedProgress(-5) == 0)
        #expect(WeReadPresentation.clampedProgress(68) == 68)
        #expect(WeReadPresentation.clampedProgress(150) == 100)
        #expect(WeReadPresentation.formatProgress(nil) == nil)

        let shanghai = TimeZone(identifier: "Asia/Shanghai")!
        #expect(WeReadPresentation.formatTimestamp("1766970000", timeZone: shanghai)?.count == 16)
        #expect(WeReadPresentation.formatTimestamp("2026-12-29T02:30:00Z", timeZone: shanghai) == "2026-12-29 10:30")
        #expect(WeReadPresentation.safeExternalURL("javascript:alert(1)") == nil)
        #expect(WeReadPresentation.safeExternalURL("http://weread.qq.com/a") == nil)
        #expect(WeReadPresentation.safeExternalURL("https://weread.qq.com/web/reader/abc") != nil)

        let book = WeReadBook(bookId: "b1", title: "设计心理学", author: "诺曼", progress: 68)
        let item = WeReadBookNoteItem(id: "i1", type: .highlight, markText: "好的设计无需解释。", thoughtText: "对齐 iOS")
        let noteDraft = WeReadPresentation.buildNoteDraft(book: book, chapterTitle: "第 1 章", item: item)
        #expect(noteDraft.text.contains("好的设计无需解释。"))
        #expect(noteDraft.text.contains("《设计心理学》"))
        #expect(noteDraft.disableAutoAi == true)

        let todoDraft = WeReadPresentation.buildTodoDraft(book: book, chapterTitle: "第 1 章", item: item)
        #expect(todoDraft.title.contains("对齐 iOS"))
        #expect(todoDraft.desc.contains("好的设计无需解释。"))

        let quoteDraft = WeReadPresentation.buildNoteDraft(
            fromQuote: WeReadQuoteCardPayload(bookTitle: "设计心理学", chapterTitle: "第 1 章", quote: "金句原文", thought: "共鸣"),
            roomId: "chat",
            seq: 2
        )
        #expect(quoteDraft.sourceRoom == "chat")
        #expect(quoteDraft.sourceSeq == 2)
        #expect(quoteDraft.text.contains("短评：共鸣"))
    }

    // MARK: - 5. Peer Reading Co-Reading Card Contract, URL Whitelist & Quick Chat Draft

    @Test func peerReadingBookDecodesNewOptionalFieldsAndBackwardCompatLegacyPayload() throws {
        // Full new contract with bookId, cover, readerLink
        let richJSON = #"""
        {
          "visible": true,
          "book": {
            "bookId": 33000123,
            "title": "设计心理学",
            "author": "唐纳德·诺曼",
            "cover": "https://cdn.weread.qq.com/cover/33000123.jpg",
            "progress": 68,
            "readerLink": "https://weread.qq.com/web/reader/33000123",
            "updatedAt": "2026-12-31T10:00:00+08:00"
          }
        }
        """#
        let rich = try JSONDecoder().decode(WeReadPeerReading.self, from: Data(richJSON.utf8))
        let richBook = try #require(WeReadPresentation.visiblePeerBook(rich))
        #expect(richBook.bookId == "33000123")
        #expect(richBook.title == "设计心理学")
        #expect(richBook.author == "唐纳德·诺曼")
        #expect(richBook.cover == "https://cdn.weread.qq.com/cover/33000123.jpg")
        #expect(richBook.progress == 68)
        #expect(richBook.readerLink == "https://weread.qq.com/web/reader/33000123")
        #expect(WeReadPresentation.peerBookCoverURL(for: richBook)?.absoluteString == "https://cdn.weread.qq.com/cover/33000123.jpg")

        // Legacy payload missing bookId/cover/readerLink
        let legacyJSON = #"""
        {
          "visible": true,
          "book": {
            "title": "人类简史",
            "author": "尤瓦尔·赫拉利",
            "progress": 42
          }
        }
        """#
        let legacy = try JSONDecoder().decode(WeReadPeerReading.self, from: Data(legacyJSON.utf8))
        let legacyBook = try #require(WeReadPresentation.visiblePeerBook(legacy))
        #expect(legacyBook.bookId == nil)
        #expect(legacyBook.cover == nil)
        #expect(legacyBook.readerLink == nil)
        #expect(WeReadPresentation.peerBookCoverURL(for: legacyBook) == nil)

        // Explicit nulls & blank strings normalize cleanly to nil
        let nullJSON = #"""
        {
          "visible": true,
          "book": {
            "bookId": null,
            "title": "  三体  ",
            "author": "   ",
            "cover": null,
            "progress": null,
            "readerLink": "   "
          }
        }
        """#
        let nulled = try JSONDecoder().decode(WeReadPeerReading.self, from: Data(nullJSON.utf8))
        let nulledBook = try #require(WeReadPresentation.visiblePeerBook(nulled))
        #expect(nulledBook.bookId == nil)
        #expect(nulledBook.author == nil)
        #expect(nulledBook.cover == nil)
        #expect(nulledBook.readerLink == nil)
        #expect(WeReadPresentation.peerBookCoverURL(for: nulledBook) == nil)

        // Hidden or empty title returns nil from visiblePeerBook
        #expect(WeReadPresentation.visiblePeerBook(WeReadPeerReading(visible: false, book: richBook)) == nil)
        #expect(WeReadPresentation.visiblePeerBook(WeReadPeerReading(visible: true, book: WeReadPeerBook(title: "  "))) == nil)
        #expect(WeReadPresentation.visiblePeerBook(WeReadPeerReading(visible: true, book: WeReadPeerBook(title: "《》"))) == nil)
    }

    @Test func peerBookReaderURLWhitelistAndSearchFallback() throws {
        // Valid https://weread.qq.com/...
        let webBook = WeReadPeerReading.Book(
            bookId: "b1",
            title: "设计心理学",
            readerLink: "https://weread.qq.com/web/reader/b1"
        )
        #expect(WeReadPresentation.peerBookReaderURL(for: webBook)?.absoluteString == "https://weread.qq.com/web/reader/b1")

        // Valid subdomain https://i.weread.qq.com/...
        let subBook = WeReadPeerBook(
            title: "设计心理学",
            readerLink: "https://i.weread.qq.com/book/b1"
        )
        #expect(WeReadPresentation.peerBookReaderURL(for: subBook)?.absoluteString == "https://i.weread.qq.com/book/b1")

        // Valid weread:// deep link
        let deepBook = WeReadPeerBook(
            title: "设计心理学",
            readerLink: "weread://book/b1"
        )
        #expect(WeReadPresentation.peerBookReaderURL(for: deepBook)?.absoluteString == "weread://book/b1")

        // Missing readerLink falls back to encoded search URL
        let fallbackBook = WeReadPeerBook(title: "设计心理学")
        let fallbackURL = try #require(WeReadPresentation.peerBookReaderURL(for: fallbackBook))
        #expect(fallbackURL.scheme == "https")
        #expect(fallbackURL.host == "weread.qq.com")
        #expect(fallbackURL.path == "/web/search/books")
        let comps = try #require(URLComponents(url: fallbackURL, resolvingAgainstBaseURL: false))
        #expect(comps.queryItems?.first(where: { $0.name == "keyword" })?.value == "设计心理学")
        #expect(fallbackURL.absoluteString.hasPrefix("https://weread.qq.com/web/search/books?keyword="))

        // Invalid schemes & untrusted hosts MUST be rejected and fall back to search URL
        let rejectedLinks = [
            "javascript:alert(1)",
            "http://weread.qq.com/web/reader/b1",
            "https://evil.example/weread.qq.com",
            "https://weread.qq.com.evil.example/web/reader/b1",
            "https://user:pass@weread.qq.com/web/reader/b1",
            "file:///etc/passwd",
            "tel:10086",
            "weread://"
        ]
        for bad in rejectedLinks {
            #expect(WeReadPresentation.safeWeReadReaderURL(bad) == nil)
            let book = WeReadPeerBook(title: "设计心理学", readerLink: bad)
            let resolved = try #require(WeReadPresentation.peerBookReaderURL(for: book))
            #expect(resolved.absoluteString.hasPrefix("https://weread.qq.com/web/search/books?keyword="))
        }

        // Empty title with no valid link yields nil
        #expect(WeReadPresentation.peerBookReaderURL(for: WeReadPeerBook(title: "   ")) == nil)
    }

    @Test func peerReadingOpeningDraftAndQuickChatMergeNeverAutoSends() {
        #expect(
            WeReadPresentation.peerReadingOpeningDraft(title: "设计心理学")
            == "看你在读《设计心理学》，这本怎么样？"
        )
        #expect(
            WeReadPresentation.peerReadingOpeningDraft(title: "  《设计心理学》 ")
            == "看你在读《设计心理学》，这本怎么样？"
        )
        #expect(
            WeReadPresentation.peerReadingOpeningDraft(title: "《《三体》》")
            == "看你在读《三体》，这本怎么样？"
        )
        #expect(
            WeReadPresentation.peerReadingOpeningDraft(title: "")
            == "看你最近在读书，这本怎么样？"
        )
        #expect(
            WeReadPresentation.peerReadingOpeningDraft(title: "  《》 ")
            == "看你最近在读书，这本怎么样？"
        )

        // Draft merge preserves existing text, avoids duplicate prefill, and only mutates local draft text
        let opening = WeReadPresentation.peerReadingOpeningDraft(for: WeReadPeerBook(title: "设计心理学"))
        #expect(WeReadPresentation.mergeQuickChatDraft(existing: "", opening: opening) == opening)
        #expect(WeReadPresentation.mergeQuickChatDraft(existing: "   ", opening: opening) == opening)
        #expect(WeReadPresentation.mergeQuickChatDraft(existing: opening, opening: opening) == opening)
        #expect(
            WeReadPresentation.mergeQuickChatDraft(existing: "晚上好", opening: opening)
            == "晚上好\n\(opening)"
        )
    }
}
#endif
