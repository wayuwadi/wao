#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

private final class OrcaReceiptStubProtocol: URLProtocol {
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

@Suite(.serialized) struct OrcaReceiptTests {
    private func makeClient(handler: @escaping (URLRequest) throws -> (Int, Data)) -> APIClient {
        OrcaReceiptStubProtocol.handler = handler
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [OrcaReceiptStubProtocol.self]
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
        URL.temporaryDirectory.appending(path: "wao-orca-receipt-\(UUID().uuidString)")
    }

    private var demoProfile: AuthSession {
        AuthSession(
            accountId: "acc-receipt",
            member: Member(id: "demo", name: "阿林", initial: "林", color: "#4358d6", role: "成员")
        )
    }

    private func makeOrcaItem(
        id: String = "c1",
        seq: Int = 10,
        kind: ConversionKind = .orca,
        status: String = "delivered",
        mine: Bool = true,
        meta: [String: String]? = nil,
        createdAt: String? = "2026-12-29T09:00:00",
        updatedAt: String? = "2026-12-29T09:30:00"
    ) -> MessageConversionItem {
        MessageConversionItem(
            id: id,
            seq: seq,
            kind: kind,
            status: status,
            creatorId: mine ? "demo" : "peer",
            creatorName: mine ? "阿林" : "小雨",
            mine: mine,
            accessible: kind != .orca,
            meta: meta,
            createdAt: createdAt,
            updatedAt: updatedAt
        )
    }

    // MARK: - 1. All 6 Visual States, 7 Status Mappings & Legacy succeeded Guard

    @Test func mapsAllSixStatesAndNeverMarksLegacySucceededAsDone() {
        let cases: [(status: String, visual: OrcaReceiptVisualState, icon: String, badge: String, detail: String)] = [
            ("queued", .queued, "clock", "排队中", "排队中"),
            ("delivered", .delivered, "bolt", "已送达", "已送达"),
            ("succeeded", .delivered, "bolt", "已送达", "已送达"),
            ("running", .running, "bolt.fill", "执行中", "执行中"),
            ("needs_you", .needsYou, "circle.fill", "待拍板", "待拍板"),
            ("done", .done, "checkmark", "已完成", "已完成"),
            ("failed", .failed, "exclamationmark.triangle", "失败", "失败")
        ]

        for entry in cases {
            #expect(OrcaReceiptPresentation.visualState(for: entry.status) == entry.visual)
            #expect(OrcaReceiptPresentation.badgeSystemImage(for: entry.status) == entry.icon)
            #expect(OrcaReceiptPresentation.badgeLabel(for: entry.status) == entry.badge)
            #expect(OrcaReceiptPresentation.badgeLabel(for: entry.status, batchCount: 1) == entry.badge)
            #expect(OrcaReceiptPresentation.badgeLabel(for: entry.status, batchCount: 3) == "\(entry.badge) ·3条")
            #expect(OrcaReceiptPresentation.badgeLabel(for: entry.status, count: 2) == "\(entry.badge) ×2")
            #expect(OrcaReceiptPresentation.badgeLabel(for: entry.status, batchCount: 3, count: 2) == "\(entry.badge) ·3条 ×2")
            #expect(OrcaReceiptPresentation.statusLabel(for: entry.status) == entry.detail)
        }

        // Legacy succeeded MUST NEVER display as "已完成"
        #expect(OrcaReceiptPresentation.statusLabel(for: "succeeded") != "已完成")
        #expect(!OrcaReceiptPresentation.statusLabel(for: "succeeded").contains("已完成"))
        #expect(OrcaReceiptPresentation.visualState(for: "succeeded") != .done)

        // Unknown status degrades safely to delivered
        #expect(OrcaReceiptPresentation.visualState(for: "future_state") == .delivered)
        #expect(OrcaReceiptPresentation.badgeLabel(for: "future_state") == "已送达")
        #expect(OrcaReceiptPresentation.statusLabel(for: "   ") == "已转交")
    }

    // MARK: - 1b. Batch Count, Source Seqs Parsing, Tolerant JSON Decoding & Multi-Receipt Priority

    @Test func parsesBatchCountSourceSeqsAndDecodesMixedMetaTypes() throws {
        // Tolerant JSON decoding: integer batchCount + int-array sourceSeqs
        let intMetaJSON = Data(#"""
        {
          "id": "conv-batch-int",
          "seq": 104,
          "kind": "orca",
          "status": "needs_you",
          "creatorId": "demo",
          "creatorName": "阿林",
          "mine": true,
          "accessible": false,
          "meta": {
            "label": "研发负责人",
            "batchCount": 3,
            "sourceSeqs": [104, 102, 103, 102]
          }
        }
        """#.utf8)
        let decodedInt = try JSONDecoder().decode(MessageConversionItem.self, from: intMetaJSON)
        #expect(OrcaReceiptPresentation.batchCount(for: decodedInt) == 3)
        #expect(OrcaReceiptPresentation.sourceSeqs(for: decodedInt) == [102, 103, 104])
        #expect(OrcaReceiptPresentation.badgeLabel(for: [decodedInt]) == "待拍板 ·3条")
        #expect(OrcaReceiptPresentation.batchSummaryText(for: decodedInt) == "合并转交 3 条消息（#102 – #104）")

        // String batchCount + JSON-array string sourceSeqs
        let stringMetaItem = makeOrcaItem(
            id: "conv-batch-str",
            seq: 205,
            status: "running",
            meta: ["batchCount": "4", "sourceSeqs": "[202, 205, 203, 204]"]
        )
        #expect(OrcaReceiptPresentation.batchCount(for: stringMetaItem) == 4)
        #expect(OrcaReceiptPresentation.sourceSeqs(for: stringMetaItem) == [202, 203, 204, 205])
        #expect(OrcaReceiptPresentation.badgeLabel(for: [stringMetaItem]) == "执行中 ·4条")
        #expect(OrcaReceiptPresentation.batchSummaryText(for: stringMetaItem) == "合并转交 4 条消息（#202 – #205）")

        // Legacy payload without batchCount/sourceSeqs defaults cleanly to single message
        let legacySingle = makeOrcaItem(id: "conv-legacy", seq: 10, status: "delivered", meta: ["label": "研发负责人"])
        #expect(OrcaReceiptPresentation.batchCount(for: legacySingle) == 1)
        #expect(OrcaReceiptPresentation.sourceSeqs(for: legacySingle).isEmpty)
        #expect(OrcaReceiptPresentation.badgeLabel(for: [legacySingle]) == "已送达")
        #expect(OrcaReceiptPresentation.batchSummaryText(for: legacySingle) == nil)

        // Invalid/non-positive batchCount defaults to 1 when sourceSeqs is absent
        let invalidBatch = makeOrcaItem(id: "conv-invalid", seq: 11, status: "queued", meta: ["batchCount": "0"])
        #expect(OrcaReceiptPresentation.batchCount(for: invalidBatch) == 1)
        #expect(OrcaReceiptPresentation.badgeLabel(for: [invalidBatch]) == "排队中")

        // Missing batchCount falls back to sourceSeqs.count if > 1
        let seqsOnly = makeOrcaItem(id: "conv-seqs-only", seq: 15, status: "done", meta: ["sourceSeqs": "14, 15"])
        #expect(OrcaReceiptPresentation.batchCount(for: seqsOnly) == 2)
        #expect(OrcaReceiptPresentation.badgeLabel(for: [seqsOnly]) == "已完成 ·2条")
        #expect(OrcaReceiptPresentation.batchSummaryText(for: seqsOnly) == "合并转交 2 条消息（#14 – #15）")

        // Multi-conversion on the same message selects highest-priority state and appends ×M
        let multiItems = [
            makeOrcaItem(id: "c-done", seq: 30, status: "done"),
            makeOrcaItem(id: "c-needs", seq: 30, status: "needs_you", meta: ["batchCount": "3", "sourceSeqs": "28,29,30"]),
            makeOrcaItem(id: "c-running", seq: 30, status: "running")
        ]
        #expect(OrcaReceiptPresentation.primaryItem(in: multiItems)?.id == "c-needs")
        #expect(OrcaReceiptPresentation.badgeLabel(for: multiItems) == "待拍板 ·3条 ×3")

        let failedOverQueued = [
            makeOrcaItem(id: "c-q", seq: 31, status: "queued"),
            makeOrcaItem(id: "c-f", seq: 31, status: "failed")
        ]
        #expect(OrcaReceiptPresentation.primaryItem(in: failedOverQueued)?.id == "c-f")
        #expect(OrcaReceiptPresentation.badgeLabel(for: failedOverQueued) == "失败 ×2")
    }

    // MARK: - 2. doneAt Fallback to updatedAt / createdAt & Timezone Formatting

    @Test func doneAtFallsBackToUpdatedAtAndFormatsTimezonesCleanly() {
        let withDoneAt = makeOrcaItem(
            status: "done",
            meta: ["doneAt": "2026-12-29T09:42:15"],
            createdAt: "2026-12-29T09:00:00",
            updatedAt: "2026-12-29T09:59:00"
        )
        #expect(OrcaReceiptPresentation.timestampTitle(for: withDoneAt) == "完成时间")
        #expect(OrcaReceiptPresentation.formattedTimestamp(for: withDoneAt) == "2026-12-29 09:42")

        let blankDoneAt = makeOrcaItem(
            status: "done",
            meta: ["doneAt": "   "],
            createdAt: "2026-12-29T09:00:00",
            updatedAt: "2026-12-29T09:51:00"
        )
        #expect(OrcaReceiptPresentation.formattedTimestamp(for: blankDoneAt) == "2026-12-29 09:51")

        let createdFallback = makeOrcaItem(
            status: "done",
            meta: nil,
            createdAt: "2026-12-29T09:15:00",
            updatedAt: nil
        )
        #expect(OrcaReceiptPresentation.formattedTimestamp(for: createdFallback) == "2026-12-29 09:15")

        let utcDoneAt = makeOrcaItem(
            status: "done",
            meta: ["doneAt": "2026-12-29T01:42:00.123Z"],
            createdAt: nil,
            updatedAt: nil
        )
        let shanghai = TimeZone(identifier: "Asia/Shanghai")!
        #expect(OrcaReceiptPresentation.formattedTimestamp(for: utcDoneAt, timeZone: shanghai) == "2026-12-29 09:42")

        let active = makeOrcaItem(
            status: "delivered",
            meta: ["doneAt": "2026-12-29T08:00:00"],
            updatedAt: "2026-12-29T09:20:00"
        )
        #expect(OrcaReceiptPresentation.timestampTitle(for: active) == "更新时间")
        #expect(OrcaReceiptPresentation.formattedTimestamp(for: active) == "2026-12-29 09:20")
    }

    // MARK: - 3. Summary Privacy & Blank Filtering

    @Test func summaryIsStrictlyOwnerOnlyAndFiltersWhitespace() {
        let ownerSummary = makeOrcaItem(status: "done", mine: true, meta: ["summary": "  已完成单测与自查  "])
        #expect(OrcaReceiptPresentation.visibleSummary(for: ownerSummary) == "已完成单测与自查")

        let ownerBlank = makeOrcaItem(status: "done", mine: true, meta: ["summary": " \n\t "])
        #expect(OrcaReceiptPresentation.visibleSummary(for: ownerBlank) == nil)

        let ownerMissing = makeOrcaItem(status: "done", mine: true, meta: [:])
        #expect(OrcaReceiptPresentation.visibleSummary(for: ownerMissing) == nil)

        // Defense-in-depth: even if summary leaks into payload, non-owner MUST NOT see it.
        let peerLeaked = makeOrcaItem(status: "done", mine: false, meta: ["summary": "私密摘要内容"])
        #expect(OrcaReceiptPresentation.visibleSummary(for: peerLeaked) == nil)
    }

    // MARK: - 4. Manual "标记已完成" Visibility Rules

    @Test func canMarkDoneEnforcesOwnershipStatusAndRoomConstraints() {
        for status in ["queued", "running", "delivered", "succeeded", "needs_you", "failed"] {
            #expect(OrcaReceiptPresentation.canMarkDone(makeOrcaItem(status: status, mine: true), roomId: "chat"))
        }
        #expect(!OrcaReceiptPresentation.canMarkDone(makeOrcaItem(status: "done", mine: true), roomId: "chat"))
        #expect(!OrcaReceiptPresentation.canMarkDone(makeOrcaItem(status: "revoked", mine: true), roomId: "chat"))
        #expect(!OrcaReceiptPresentation.canMarkDone(makeOrcaItem(status: "needs_you", mine: false), roomId: "chat"))
        #expect(!OrcaReceiptPresentation.canMarkDone(makeOrcaItem(kind: .todo, status: "active", mine: true), roomId: "chat"))
        #expect(!OrcaReceiptPresentation.canMarkDone(makeOrcaItem(status: "delivered", mine: true), roomId: nil))
        #expect(!OrcaReceiptPresentation.canMarkDone(makeOrcaItem(status: "delivered", mine: true), roomId: "   "))
        #expect(!OrcaReceiptPresentation.canMarkDone(makeOrcaItem(id: "  ", status: "delivered", mine: true), roomId: "chat"))
        #expect(!OrcaReceiptPresentation.canMarkDone(makeOrcaItem(seq: 0, status: "delivered", mine: true), roomId: "chat"))
    }

    // MARK: - 5. APIClient Receipt Endpoint, Response Variants & Workspace Update

    @Test @MainActor func apiClientSendsExactReceiptRequestAndWorkspaceUpdatesSafely() async throws {
        var capturedMethod = ""
        var capturedPath = ""
        var capturedContentType = ""
        var capturedBodyJSON: [String: Any]?
        var mode = "array"

        let api = makeClient { req in
            let path = req.url?.path ?? ""
            if req.httpMethod == "POST", path.hasSuffix("/receipt") {
                capturedMethod = req.httpMethod ?? ""
                capturedPath = path
                capturedContentType = req.value(forHTTPHeaderField: "Content-Type") ?? ""
                let body = self.requestBody(req)
                capturedBodyJSON = try JSONSerialization.jsonObject(with: body) as? [String: Any]
                switch mode {
                case "array":
                    return (200, Data(#"{"code":0,"message":"ok","data":[{"id":"conv-o","seq":10,"kind":"orca","status":"done","creatorId":"demo","creatorName":"阿林","mine":true,"accessible":false,"meta":{"label":"研发负责人","doneAt":"2026-12-29T10:05:00","summary":"已完成"},"updatedAt":"2026-12-29T10:05:00"}]}"#.utf8))
                case "single":
                    return (200, Data(#"{"code":0,"message":"ok","data":{"id":"conv-o","seq":10,"kind":"orca","status":"done","creatorId":"demo","creatorName":"阿林","mine":true,"accessible":false,"meta":{"doneAt":"2026-12-29T10:06:00"}}}"#.utf8))
                case "null":
                    return (200, Data(#"{"code":0,"message":"ok","data":null}"#.utf8))
                case "error":
                    return (500, Data(#"{"code":50000,"message":"服务暂不可用","data":null}"#.utf8))
                default:
                    return (404, Data(#"{"code":40400,"message":"not found","data":null}"#.utf8))
                }
            }
            if req.httpMethod == "GET", path == "/api/conversations/chat/conversions" {
                if mode == "error" {
                    return (500, Data(#"{"code":50000,"message":"fail"}"#.utf8))
                }
                return (200, Data(#"{"code":0,"message":"ok","data":[{"id":"conv-todo","seq":10,"kind":"todo","status":"active","creatorId":"demo","creatorName":"阿林","mine":true,"accessible":true,"targetId":"t1"},{"id":"conv-o","seq":10,"kind":"orca","status":"done","creatorId":"demo","creatorName":"阿林","mine":true,"accessible":false,"meta":{"label":"研发负责人","doneAt":"2026-12-29T10:05:00","summary":"已完成"},"updatedAt":"2026-12-29T10:05:00"}]}"#.utf8))
            }
            return (404, Data(#"{"code":40400,"message":"not found"}"#.utf8))
        }

        // Array response
        mode = "array"
        let arrayResp = try await api.updateOrcaConversionReceipt(roomId: "chat", seq: 10, conversionId: "conv-o", status: "done")
        #expect(capturedMethod == "POST")
        #expect(capturedPath == "/api/conversations/chat/messages/10/conversions/conv-o/receipt")
        #expect(capturedContentType == "application/json")
        #expect(capturedBodyJSON?["status"] as? String == "done")
        #expect(capturedBodyJSON?.count == 1)
        #expect(arrayResp.items.first?.status == "done")
        #expect(arrayResp.affectedSeqs == [10])

        // Single-object response
        mode = "single"
        let singleResp = try await api.updateOrcaConversionReceipt(roomId: "chat", seq: 10, conversionId: "conv-o")
        #expect(singleResp.items.first?.meta?["doneAt"] == "2026-12-29T10:06:00")

        // Null-data 200 response
        mode = "null"
        let nullResp = try await api.updateOrcaConversionReceipt(roomId: "chat", seq: 10, conversionId: "conv-o")
        #expect(nullResp.items.isEmpty)
        #expect(nullResp.affectedSeqs == [10])

        // Path validation rejects unsafe IDs
        var badIdRejected = false
        do {
            _ = try await api.updateOrcaConversionReceipt(roomId: "chat", seq: 10, conversionId: "../bad")
        } catch APIError.invalidConfiguration {
            badIdRejected = true
        }
        #expect(badIdRejected)

        var badSeqRejected = false
        do {
            _ = try await api.updateOrcaConversionReceipt(roomId: "chat", seq: 0, conversionId: "conv-o")
        } catch APIError.invalidConfiguration {
            badSeqRejected = true
        }
        #expect(badSeqRejected)

        // Workspace markOrcaConversionDone: offline blocked, failure preserves state, success refreshes & preserves siblings
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let net = NetworkMonitor(initialOnline: false)
        let space = Workspace(profile: demoProfile, api: api, root: root, network: net)

        var tl = Timeline()
        tl.merge(MessagePage(
            reactions: [],
            messages: [Message(seq: 10, senderId: "demo", author: "阿林", body: "需求", createdAt: "2026-12-29T09:00:00", recalled: false, revision: 0)],
            attachments: [],
            conversions: [
                makeOrcaItem(id: "conv-todo", seq: 10, kind: .todo, status: "active"),
                makeOrcaItem(id: "conv-o", seq: 10, kind: .orca, status: "needs_you", meta: ["label": "研发负责人"])
            ]
        ))
        space.storeTimeline(tl, in: "chat")

        var offlineFailed = false
        do {
            _ = try await space.markOrcaConversionDone(roomId: "chat", seq: 10, conversionId: "conv-o")
        } catch {
            offlineFailed = true
        }
        #expect(offlineFailed)
        #expect(space.cachedTimeline("chat")?.conversions[10]?.first(where: { $0.id == "conv-o" })?.status == "needs_you")

        net.setOnline(true)
        mode = "error"
        var serverFailed = false
        do {
            _ = try await space.markOrcaConversionDone(roomId: "chat", seq: 10, conversionId: "conv-o")
        } catch {
            serverFailed = true
        }
        #expect(serverFailed)
        #expect(space.cachedTimeline("chat")?.conversions[10]?.first(where: { $0.id == "conv-o" })?.status == "needs_you")

        mode = "array"
        let refreshed = try await space.markOrcaConversionDone(roomId: "chat", seq: 10, conversionId: "conv-o")
        #expect(refreshed.count == 2)
        let updatedList = space.cachedTimeline("chat")?.conversions[10] ?? []
        #expect(updatedList.contains(where: { $0.id == "conv-todo" && $0.kind == .todo }))
        #expect(updatedList.first(where: { $0.id == "conv-o" })?.status == "done")
        #expect(updatedList.first(where: { $0.id == "conv-o" })?.meta?["doneAt"] == "2026-12-29T10:05:00")
    }

    // MARK: - 6. Multi-Message Bundled Dispatch SSE Incremental Sync

    @Test @MainActor func sseConversionChangedRefreshesAllBundledMessagesWithoutClobberingSiblings() async throws {
        // Combine seqs + seq cleanly even when seqs is empty
        let emptySeqsEvent = APIClient.parseSSEEvent(
            event: "conversion_changed",
            data: #"{"roomId":"chat","seq":10,"seqs":[]}"#
        )
        #expect(emptySeqsEvent?.seqs == [10])

        let bundledEvent = try #require(APIClient.parseSSEEvent(
            event: "conversion_changed",
            data: #"{"roomId":"chat","seqs":[12,10,11,10]}"#
        ))
        #expect(bundledEvent.seqs == [10, 11, 12])

        var requestedSeqQuery: String?
        let api = makeClient { req in
            if req.httpMethod == "GET", let url = req.url, url.path == "/api/conversations/chat/conversions" {
                requestedSeqQuery = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                    .queryItems?.first(where: { $0.name == "seqs" })?.value
                let payload = #"""
                [
                  {"id":"todo-10","seq":10,"kind":"todo","status":"active","creatorId":"demo","creatorName":"阿林","mine":true,"accessible":true,"targetId":"t10"},
                  {"id":"orca-10","seq":10,"kind":"orca","status":"done","creatorId":"demo","creatorName":"阿林","mine":true,"accessible":false,"meta":{"label":"研发负责人","doneAt":"2026-12-29T11:00:00","summary":"已完成 3 条打包任务"}},
                  {"id":"orca-11","seq":11,"kind":"orca","status":"done","creatorId":"demo","creatorName":"阿林","mine":true,"accessible":false,"meta":{"label":"研发负责人","doneAt":"2026-12-29T11:00:00","summary":"已完成 3 条打包任务"}},
                  {"id":"orca-12","seq":12,"kind":"orca","status":"done","creatorId":"demo","creatorName":"阿林","mine":true,"accessible":false,"meta":{"label":"研发负责人","doneAt":"2026-12-29T11:00:00","summary":"已完成 3 条打包任务"}}
                ]
                """#
                return (200, Data(#"{"code":0,"message":"ok","data":\#(payload)}"#.utf8))
            }
            return (404, Data(#"{"code":40400,"message":"not found"}"#.utf8))
        }

        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let space = Workspace(profile: demoProfile, api: api, root: root, network: NetworkMonitor(initialOnline: true))

        var tl = Timeline()
        tl.merge(MessagePage(
            reactions: [],
            messages: [
                Message(seq: 10, senderId: "peer", author: "小雨", body: "消息10", createdAt: "2026-12-29T09:00:00", recalled: false, revision: 0),
                Message(seq: 11, senderId: "demo", author: "阿林", body: "消息11", createdAt: "2026-12-29T09:01:00", recalled: false, revision: 0),
                Message(seq: 12, senderId: "peer", author: "小雨", body: "消息12", createdAt: "2026-12-29T09:02:00", recalled: false, revision: 0)
            ],
            attachments: [],
            conversions: [
                makeOrcaItem(id: "todo-10", seq: 10, kind: .todo, status: "active"),
                makeOrcaItem(id: "orca-10", seq: 10, kind: .orca, status: "delivered", meta: ["label": "研发负责人"]),
                makeOrcaItem(id: "orca-11", seq: 11, kind: .orca, status: "delivered", meta: ["label": "研发负责人"]),
                makeOrcaItem(id: "orca-12", seq: 12, kind: .orca, status: "delivered", meta: ["label": "研发负责人"])
            ]
        ))
        space.storeTimeline(tl, in: "chat")

        let prevTick = space.conversionEventTick
        await space.handleConversationEvent(bundledEvent)

        #expect(requestedSeqQuery == "10,11,12")
        let updates = space.conversionUpdates(for: "chat", after: prevTick)
        #expect(updates.count == 1)
        #expect(updates[0].update.seqs == [10, 11, 12])

        let saved = try #require(space.cachedTimeline("chat"))
        #expect(saved.messages.map(\.body) == ["消息10", "消息11", "消息12"])
        #expect(saved.conversions[10]?.contains(where: { $0.id == "todo-10" }) == true)
        for seq in [10, 11, 12] {
            let orca = try #require(saved.conversions[seq]?.first(where: { $0.kind == .orca }))
            #expect(orca.status == "done")
            #expect(orca.meta?["doneAt"] == "2026-12-29T11:00:00")
            #expect(orca.meta?["summary"] == "已完成 3 条打包任务")
        }
    }
}
#endif
