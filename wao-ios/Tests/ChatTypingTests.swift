import Foundation
import Testing
@testable import WAO

@Suite("ChatTypingTests")
struct ChatTypingTests {
    // MARK: - HTTP Contract: setTyping & roomTyping

    @Test func apiClientEncodesSetTypingAndDecodesRoomTyping() async throws {
        final class RecorderProtocol: URLProtocol {
            nonisolated(unsafe) static var requests: [(path: String, method: String, headers: [String: String], body: Data)] = []

            override class func canInit(with request: URLRequest) -> Bool { true }
            override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
            override func stopLoading() {}

            override func startLoading() {
                var body = request.httpBody ?? Data()
                if let stream = request.httpBodyStream {
                    stream.open()
                    defer { stream.close() }
                    var buf = [UInt8](repeating: 0, count: 1024)
                    while true {
                        let read = stream.read(&buf, maxLength: buf.count)
                        if read <= 0 { break }
                        body.append(buf, count: read)
                    }
                }
                let path = request.url?.path ?? ""
                let method = request.httpMethod ?? ""
                let headers = request.allHTTPHeaderFields ?? [:]
                Self.requests.append((path, method, headers, body))

                let responseJSON: String
                if method == "POST" && path == "/api/conversations/room-1/typing" {
                    let obj = (try? JSONSerialization.jsonObject(with: body) as? [String: Any]) ?? [:]
                    let typing = obj["typing"] as? Bool ?? false
                    responseJSON = #"{"code":0,"message":"ok","data":{"roomId":"room-1","typing":\#(typing),"expiresAt":\#(typing ? 1767052806500 : 0)}}"#
                } else if method == "GET" && path == "/api/conversations/room-1/typing" {
                    responseJSON = #"{"code":0,"message":"ok","data":{"roomId":"room-1","typers":[{"memberId":"peer","memberName":"小雨","expiresAt":1767052806500},{"memberId":"m3","memberName":"陈默","expiresAt":1767052806200}]}}"#
                } else {
                    responseJSON = #"{"code":40400,"message":"not found","data":null}"#
                }

                let resp = HTTPURLResponse(
                    url: request.url!,
                    statusCode: 200,
                    httpVersion: "HTTP/1.1",
                    headerFields: ["Content-Type": "application/json"]
                )!
                client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: Data(responseJSON.utf8))
                client?.urlProtocolDidFinishLoading(self)
            }
        }

        RecorderProtocol.requests = []
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [RecorderProtocol.self]
        let deviceId = "ios-12345678-1111-2222-3333-444455556666"
        let client = APIClient(
            baseURL: URL(string: "https://wao.example")!,
            session: URLSession(configuration: config),
            deviceId: deviceId
        )

        let started = try await client.setTyping(roomId: "room-1", typing: true)
        #expect(started == TypingUpdateResponse(roomId: "room-1", typing: true, expiresAt: 1767052806500))

        let stopped = try await client.setTyping(roomId: "room-1", typing: false)
        #expect(stopped == TypingUpdateResponse(roomId: "room-1", typing: false, expiresAt: 0))

        let fetched = try await client.roomTyping(roomId: "room-1")
        #expect(fetched.roomId == "room-1")
        #expect(fetched.typers == [
            TypingMember(memberId: "peer", memberName: "小雨", expiresAt: 1767052806500),
            TypingMember(memberId: "m3", memberName: "陈默", expiresAt: 1767052806200)
        ])

        #expect(RecorderProtocol.requests.count == 3)
        #expect(RecorderProtocol.requests[0].method == "POST")
        #expect(RecorderProtocol.requests[0].path == "/api/conversations/room-1/typing")
        #expect(RecorderProtocol.requests[0].headers["X-WAO-Device-Id"] == deviceId)
        #expect(RecorderProtocol.requests[0].headers["X-WAO-Client-Platform"] == "ios")
        let startBody = try JSONSerialization.jsonObject(with: RecorderProtocol.requests[0].body) as? [String: Any]
        #expect(startBody?["typing"] as? Bool == true)

        let stopBody = try JSONSerialization.jsonObject(with: RecorderProtocol.requests[1].body) as? [String: Any]
        #expect(stopBody?["typing"] as? Bool == false)

        #expect(RecorderProtocol.requests[2].method == "GET")
        #expect(RecorderProtocol.requests[2].path == "/api/conversations/room-1/typing")

        do {
            _ = try await client.setTyping(roomId: "../bad", typing: true)
            Issue.record("Invalid roomId should fail validation")
        } catch let error as APIError {
            #expect(error == .invalidConfiguration)
        }
    }

    // MARK: - Inbox Backward Compatibility & Disk Cache Stripping

    @Test func inboxDecodesTypingByRoomDefensivelyAndStripsOnEncode() throws {
        // 1. Legacy server omits typingByRoom entirely.
        let legacyJSON = #"{"rooms":[],"people":[{"roomId":"r1","memberId":"peer","name":"小雨"}]}"#
        let legacyInbox = try JSONDecoder().decode(Inbox.self, from: Data(legacyJSON.utf8))
        #expect(legacyInbox.typingByRoom == nil)

        // 2. Explicit null typingByRoom.
        let nullJSON = #"{"rooms":[],"people":[],"typingByRoom":null}"#
        let nullInbox = try JSONDecoder().decode(Inbox.self, from: Data(nullJSON.utf8))
        #expect(nullInbox.typingByRoom == nil)

        // 3. Malformed typingByRoom fails softly without breaking Inbox decode.
        let malformedJSON = #"{"rooms":[],"people":[],"typingByRoom":"unexpected"}"#
        let malformedInbox = try JSONDecoder().decode(Inbox.self, from: Data(malformedJSON.utf8))
        #expect(malformedInbox.typingByRoom == nil)

        // 4. Valid typingByRoom decodes and is stripped when encoding for disk cache.
        let validJSON = """
        {
          "rooms": [],
          "people": [{"roomId":"chat","memberId":"peer","name":"小雨"}],
          "typingByRoom": {
            "chat": [{"memberId":"peer","memberName":"小雨","expiresAt":1767052806500}]
          }
        }
        """
        let validInbox = try JSONDecoder().decode(Inbox.self, from: Data(validJSON.utf8))
        #expect(validInbox.typingByRoom?["chat"] == [
            TypingMember(memberId: "peer", memberName: "小雨", expiresAt: 1767052806500)
        ])
        let encoded = try JSONEncoder().encode(validInbox)
        let roundTripped = try JSONDecoder().decode(Inbox.self, from: encoded)
        #expect(roundTripped.typingByRoom == nil)
        #expect(roundTripped.people.count == 1)
    }

    // MARK: - SSE Event Parsing & Self Exclusion

    @Test func parseSSEEventHandlesTypingAndExcludesInvalidPayloads() {
        let startJSON = #"{"roomId":" chat ","memberId":" peer ","memberName":" 小雨 ","typing":true,"expiresAt":1767052806500}"#
        let startEvent = APIClient.parseSSEEvent(event: "typing", data: startJSON)
        #expect(startEvent?.kind == .typing)
        #expect(startEvent?.roomId == "chat")
        #expect(startEvent?.typingEvent == TypingEvent(
            roomId: "chat",
            memberId: "peer",
            memberName: "小雨",
            typing: true,
            expiresAt: 1767052806500
        ))

        let stopJSON = #"{"roomId":"chat","memberId":"peer","memberName":"小雨","typing":false,"expiresAt":0}"#
        let stopEvent = APIClient.parseSSEEvent(event: "typing", data: stopJSON)
        #expect(stopEvent?.kind == .typing)
        #expect(stopEvent?.typingEvent?.typing == false)

        #expect(APIClient.parseSSEEvent(event: "typing", data: #"{"roomId":" ","memberId":"peer","typing":true,"expiresAt":1}"#) == nil)
        #expect(APIClient.parseSSEEvent(event: "typing", data: #"{"roomId":"chat","memberId":"","typing":true,"expiresAt":1}"#) == nil)
        #expect(APIClient.parseSSEEvent(event: "typing", data: #"not-json"#) == nil)
    }

    @Test @MainActor func workspaceExcludesSelfAndRespectsStopAndMessageArrival() {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("wao-typing-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let profile = AuthSession(
            accountId: "acc1",
            member: Member(id: "me", name: "我", initial: "我", color: "#4358d6", role: "成员")
        )
        let space = Workspace(profile: profile, api: APIClient(), root: root)
        let baseNow = Date(timeIntervalSince1970: 1_767_052_800)
        space.typingNowProvider = { baseNow }
        let futureMs = Int64((baseNow.timeIntervalSince1970 + 6.5) * 1000)

        // Self typing via SSE, snapshot, or roomTyping must never appear.
        space.applyTypingEvent(TypingEvent(roomId: "chat", memberId: "me", memberName: "我", typing: true, expiresAt: futureMs), now: baseNow)
        #expect(space.activeTypers(in: "chat", now: baseNow).isEmpty)

        space.syncTypingSnapshot(["group": [
            TypingMember(memberId: "me", memberName: "我", expiresAt: futureMs),
            TypingMember(memberId: "peer", memberName: "小雨", expiresAt: futureMs),
            TypingMember(memberId: "m3", memberName: "陈默", expiresAt: futureMs)
        ]], now: baseNow)
        #expect(space.activeTypers(in: "group", now: baseNow).map(\.memberId) == ["m3", "peer"])

        // New roomTyping snapshot also excludes self.
        space.syncRoomTyping(RoomTypingResponse(roomId: "group", typers: [
            TypingMember(memberId: "me", memberName: "我", expiresAt: futureMs),
            TypingMember(memberId: "peer", memberName: "小雨", expiresAt: futureMs)
        ]), now: baseNow)
        #expect(space.activeTypers(in: "group", now: baseNow).map(\.memberId) == ["peer"])

        // Add a second typer in group and one in another room.
        space.applyTypingEvent(TypingEvent(roomId: "group", memberId: "m3", memberName: "陈默", typing: true, expiresAt: futureMs), now: baseNow.addingTimeInterval(0.2))
        space.applyTypingEvent(TypingEvent(roomId: "other", memberId: "peer", memberName: "小雨", typing: true, expiresAt: futureMs), now: baseNow)
        #expect(space.activeTypers(in: "group", now: baseNow.addingTimeInterval(0.2)).map(\.memberId) == ["peer", "m3"])

        // New message from peer in group immediately clears only peer in group.
        let arrived = Message(
            seq: 10,
            senderId: "peer",
            author: "小雨",
            body: "来了",
            createdAt: "2026-12-30T09:20:00",
            recalled: false,
            revision: 0
        )
        space.clearTypingForArrivedMessages([arrived], in: "group")
        #expect(space.activeTypers(in: "group", now: baseNow.addingTimeInterval(0.3)).map(\.memberId) == ["m3"])
        #expect(space.activeTypers(in: "other", now: baseNow.addingTimeInterval(0.3)).map(\.memberId) == ["peer"])

        // typing: false removes immediately.
        space.applyTypingEvent(TypingEvent(roomId: "group", memberId: "m3", memberName: "陈默", typing: false, expiresAt: 0), now: baseNow)
        #expect(space.activeTypers(in: "group", now: baseNow).isEmpty)

        // Nil snapshot must NOT wipe existing SSE state (legacy server compatibility).
        space.syncTypingSnapshot(nil, now: baseNow)
        #expect(space.activeTypers(in: "other", now: baseNow).map(\.memberId) == ["peer"])
    }

    // MARK: - Expiry Boundaries (6.5s Local Safety TTL & Server expiresAt)

    @Test @MainActor func expirationRespects6Point5SecondSafetyTTLAndServerExpiry() async throws {
        #expect(TypingConstants.localSafetyTTL == 6.5)

        let base = Date(timeIntervalSince1970: 1_767_052_800)
        // Server expiry far in the future is capped by 6.5s local safety TTL.
        let farMs = Int64((base.timeIntervalSince1970 + 30.0) * 1000)
        let capped = TypingPresentation.effectiveExpirationDate(expiresAtMs: farMs, receivedAt: base)
        #expect(capped == base.addingTimeInterval(6.5))

        // Shorter server expiry wins over 6.5s local safety TTL.
        let shortMs = Int64((base.timeIntervalSince1970 + 4.0) * 1000)
        let shorter = TypingPresentation.effectiveExpirationDate(expiresAtMs: shortMs, receivedAt: base)
        #expect(shorter == base.addingTimeInterval(4.0))

        // Already-expired server timestamp returns nil.
        let pastMs = Int64((base.timeIntervalSince1970 - 1.0) * 1000)
        #expect(TypingPresentation.effectiveExpirationDate(expiresAtMs: pastMs, receivedAt: base) == nil)

        // Missing server expiry falls back to 6.5s local safety TTL.
        #expect(TypingPresentation.effectiveExpirationDate(expiresAtMs: 0, receivedAt: base) == base.addingTimeInterval(6.5))

        // Boundary check at 6.4s alive vs 6.5s expired, plus real async auto-expiry cleanup.
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("wao-typing-exp-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let profile = AuthSession(
            accountId: "acc1",
            member: Member(id: "me", name: "我", initial: "我", color: "#4358d6", role: "成员")
        )
        let space = Workspace(profile: profile, api: APIClient(), root: root)
        space.applyTypingEvent(TypingEvent(roomId: "chat", memberId: "peer", memberName: "小雨", typing: true, expiresAt: 0), now: base)
        #expect(space.activeTypers(in: "chat", now: base.addingTimeInterval(6.4)).count == 1)
        #expect(space.activeTypers(in: "chat", now: base.addingTimeInterval(6.5)).isEmpty)

        // Real timer auto-expiry using short injected TTL.
        space.typingNowProvider = { .now }
        space.typingLocalSafetyTTL = 0.12
        space.applyTypingEvent(TypingEvent(roomId: "auto", memberId: "peer", memberName: "小雨", typing: true, expiresAt: 0))
        #expect(space.activeTypers(in: "auto").count == 1)
        try await Task.sleep(for: .milliseconds(250))
        #expect(space.typingByRoom["auto"] == nil)
    }

    // MARK: - Outgoing Debounce, Throttle, Stop Triggers & Error Resilience

    @Test @MainActor func reporterFirstCharThrottleIdleStopAndErrorTolerance() async throws {
        #expect(TypingConstants.renewInterval == 3.0)
        #expect(TypingConstants.idleStopDelay == 3.5)

        final class Recorder: @unchecked Sendable {
            var events: [(roomId: String, typing: Bool)] = []
            var shouldFail = false
        }
        let recorder = Recorder()
        var clock = Date(timeIntervalSince1970: 1_767_052_800)

        let reporter = ChatTypingReporter(
            renewInterval: 3.0,
            idleStopDelay: 3.5,
            nowProvider: { clock },
            sendTyping: { roomId, typing in
                recorder.events.append((roomId, typing))
                if recorder.shouldFail {
                    throw APIError.server("simulated network failure")
                }
            }
        )

        // Self-chat must never report.
        reporter.handleDraftChanged(roomId: "self", text: "你好", isSelfChat: true)
        await reporter.flushPending()
        #expect(recorder.events.isEmpty)

        // First non-empty character triggers typing: true immediately.
        reporter.handleDraftChanged(roomId: "chat", text: "你", isSelfChat: false)
        await reporter.flushPending()
        #expect(recorder.events.count == 1)
        #expect(recorder.events[0].roomId == "chat" && recorder.events[0].typing == true)

        // Edits before 3.0s are throttled.
        clock = clock.addingTimeInterval(2.9)
        reporter.handleDraftChanged(roomId: "chat", text: "你好", isSelfChat: false)
        await reporter.flushPending()
        #expect(recorder.events.count == 1)

        // Edit at 3.0s renews typing: true.
        clock = clock.addingTimeInterval(0.1)
        reporter.handleDraftChanged(roomId: "chat", text: "你好呀", isSelfChat: false)
        await reporter.flushPending()
        #expect(recorder.events.count == 2)
        #expect(recorder.events[1].roomId == "chat" && recorder.events[1].typing == true)

        // Error on network call is swallowed and state continues cleanly.
        recorder.shouldFail = true
        reporter.handleDraftChanged(roomId: "chat", text: "", isSelfChat: false)
        await reporter.flushPending()
        #expect(recorder.events.count == 3)
        #expect(recorder.events[2].roomId == "chat" && recorder.events[2].typing == false)
        #expect(!reporter.isCurrentlyTyping)

        // Clearing or stopping again does not spam duplicate false.
        reporter.stopTyping(roomId: "chat")
        await reporter.flushPending()
        #expect(recorder.events.count == 3)

        // stopAll (inactive/background) sends typing: false immediately.
        recorder.shouldFail = false
        reporter.handleDraftChanged(roomId: "chat", text: "再发一条", isSelfChat: false)
        reporter.stopAll()
        await reporter.flushPending()
        #expect(recorder.events.count == 5)
        #expect(recorder.events[3].typing == true)
        #expect(recorder.events[4].typing == false)

        // Short idle-stop timer automatically fires typing: false.
        var idleEvents: [Bool] = []
        let idleReporter = ChatTypingReporter(
            renewInterval: 3.0,
            idleStopDelay: 0.12,
            sendTyping: { _, typing in
                idleEvents.append(typing)
            }
        )
        idleReporter.handleDraftChanged(roomId: "chat", text: "a", isSelfChat: false)
        await idleReporter.flushPending()
        #expect(idleEvents == [true])
        try await Task.sleep(for: .milliseconds(250))
        await idleReporter.flushPending()
        #expect(idleEvents == [true, false])
    }

    // MARK: - Presentation Copy

    @Test func presentationFormatsDirectSingleAndMultiGroupTypingCopy() {
        let now = Date(timeIntervalSince1970: 1_767_052_800)
        let expiry = now.addingTimeInterval(6.5)
        let t1 = ActiveTyper(memberId: "peer", memberName: "小雨", expiresAt: 0, localExpiresAt: expiry, startedAt: now)
        let t2 = ActiveTyper(memberId: "m3", memberName: "陈默", expiresAt: 0, localExpiresAt: expiry, startedAt: now.addingTimeInterval(0.1))
        let t3 = ActiveTyper(memberId: "m4", memberName: "阿泽", expiresAt: 0, localExpiresAt: expiry, startedAt: now.addingTimeInterval(0.2))
        let unnamed = ActiveTyper(memberId: "m5", memberName: "  ", expiresAt: 0, localExpiresAt: expiry, startedAt: now)

        #expect(TypingPresentation.headerText(typers: [], isDirect: true) == nil)
        #expect(TypingPresentation.headerText(typers: [], isDirect: false) == nil)
        #expect(TypingPresentation.headerText(typers: [t1], isDirect: true) == "正在输入...")
        #expect(TypingPresentation.headerText(typers: [t1, t2], isDirect: true) == "正在输入...")
        #expect(TypingPresentation.headerText(typers: [t1], isDirect: false) == "小雨正在输入...")
        #expect(TypingPresentation.headerText(typers: [t1, t2], isDirect: false) == "小雨等 2 人正在输入...")
        #expect(TypingPresentation.headerText(typers: [t1, t2, t3], isDirect: false) == "小雨等 3 人正在输入...")
        #expect(TypingPresentation.headerText(typers: [unnamed], isDirect: false) == "对方正在输入...")

        #expect(TypingPresentation.inboxPreviewText(typers: [t1], isDirect: true) == "正在输入...")
        #expect(TypingPresentation.inboxPreviewText(typers: [t1], isDirect: false) == "小雨正在输入...")
        #expect(TypingPresentation.inboxPreviewText(typers: [t1, t2], isDirect: false) == "小雨等 2 人正在输入...")

        #expect(TypingPresentation.bubbleCaption(typers: [t1]) == "小雨正在输入")
        #expect(TypingPresentation.bubbleCaption(typers: [t1, t2]) == "小雨、陈默正在输入")
        #expect(TypingPresentation.bubbleCaption(typers: [t1, t2, t3]) == "小雨等 3 人正在输入")
    }
}
