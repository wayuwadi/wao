import Foundation
import Testing
@testable import WAO

@Suite("DirectRhythmTests")
struct DirectRhythmTests {
    private static func shanghaiDate(_ iso: String) -> Date {
        PresencePresentation.parseTimestamp(iso)!
    }

    private static func shanghaiMs(_ iso: String) -> Int64 {
        DirectRhythmEngine.epochMillis(shanghaiDate(iso))
    }

    // MARK: - AC-1: Participant Decoding & Legacy Fallback

    @Test func personDecodesRhythmFieldsAndDegradesGracefullyWhenMissing() throws {
        let fullJSON = """
        {
          "rooms": [],
          "people": [
            {
              "roomId": "r1",
              "memberId": "me",
              "name": "阿林",
              "joinedSeq": 0,
              "readSeq": 5,
              "lastWaterAt": 1766810400000,
              "lastReadyAt": 1766806800000,
              "lastOfflineAt": 0,
              "lastMeditateAt": 1766812200000,
              "meditateTodayCount": 2
            },
            {
              "roomId": "r1",
              "memberId": "legacy",
              "name": "旧版服务端成员"
            },
            {
              "roomId": "r1",
              "memberId": "iso",
              "name": "ISO字段兼容",
              "lastWaterAt": "2026-12-27T09:20:00+08:00",
              "lastMeditateAt": "2026-12-27T10:05:00+08:00",
              "meditateTodayCount": 1
            }
          ]
        }
        """

        let inbox = try JSONDecoder().decode(Inbox.self, from: Data(fullJSON.utf8))
        #expect(inbox.people.count == 3)

        let me = inbox.people[0]
        #expect(me.lastWaterAt == 1_766_810_400_000)
        #expect(me.lastReadyAt == 1_766_806_800_000)
        #expect(me.lastOfflineAt == nil) // 0 normalizes to nil
        #expect(me.lastMeditateAt == 1_766_812_200_000)
        #expect(me.meditateTodayCount == 2)

        let legacy = inbox.people[1]
        #expect(legacy.lastWaterAt == nil)
        #expect(legacy.lastReadyAt == nil)
        #expect(legacy.lastOfflineAt == nil)
        #expect(legacy.lastMeditateAt == nil)
        #expect(legacy.meditateTodayCount == nil)

        let iso = inbox.people[2]
        #expect(iso.lastWaterAt == Self.shanghaiMs("2026-12-27T09:20:00+08:00"))
        #expect(iso.lastMeditateAt == Self.shanghaiMs("2026-12-27T10:05:00+08:00"))
        #expect(iso.meditateTodayCount == 1)
    }

    // MARK: - AC-3: Asia/Shanghai 00:00 Cross-Day Presence Mutex

    @Test func presenceMutexHandlesIdleReadyOfflineAndShanghaiMidnightRollover() {
        let now = Self.shanghaiDate("2026-12-27T10:00:00+08:00")
        let yesterdayReady = Self.shanghaiMs("2026-12-26T23:59:59+08:00")
        let todayStart = Self.shanghaiDate("2026-12-27T00:00:00+08:00")
        let todayReady = Self.shanghaiMs("2026-12-27T09:20:00+08:00")
        let todayOffline = Self.shanghaiMs("2026-12-27T12:33:00+08:00")

        // No records -> idle, canReady only
        let empty = DirectRhythmEngine.resolvePresenceMutex(lastReadyAt: nil, lastOfflineAt: nil, now: now)
        #expect(empty.state == .idle)
        #expect(empty.canReady == true)
        #expect(empty.canOffline == false)
        #expect(empty.rolledOverFromPreviousDay == false)

        // Yesterday ready rolls over to idle at 00:00 Asia/Shanghai
        let rollover = DirectRhythmEngine.resolvePresenceMutex(lastReadyAt: yesterdayReady, lastOfflineAt: nil, now: todayStart)
        #expect(rollover.state == .idle)
        #expect(rollover.canReady == true)
        #expect(rollover.canOffline == false)
        #expect(rollover.rolledOverFromPreviousDay == true)

        // Today ready (newer than yesterday offline) -> ready, canOffline only
        let ready = DirectRhythmEngine.resolvePresenceMutex(
            lastReadyAt: todayReady,
            lastOfflineAt: Self.shanghaiMs("2026-12-26T18:00:00+08:00"),
            now: now
        )
        #expect(ready.state == .ready)
        #expect(ready.activeReadyAt == todayReady)
        #expect(ready.canReady == false)
        #expect(ready.canOffline == true)

        // Offline >= ready -> offline, canReady only
        let offline = DirectRhythmEngine.resolvePresenceMutex(
            lastReadyAt: todayReady,
            lastOfflineAt: todayOffline,
            now: Self.shanghaiDate("2026-12-27T13:00:00+08:00")
        )
        #expect(offline.state == .offline)
        #expect(offline.canReady == true)
        #expect(offline.canOffline == false)

        let tied = DirectRhythmEngine.resolvePresenceMutex(
            lastReadyAt: todayOffline,
            lastOfflineAt: todayOffline,
            now: Self.shanghaiDate("2026-12-27T13:00:00+08:00")
        )
        #expect(tied.state == .offline)
        #expect(tied.canReady == true)
        #expect(tied.canOffline == false)
    }

    // MARK: - AC-3: 5-Minute Cooldown, 60-Minute Water Overdue, Meditate Count & 10s Reminder Cooldown

    @Test func cooldownFormattingAndBoundariesMatchSpec() {
        let now = Self.shanghaiDate("2026-12-27T10:05:00+08:00")
        let twentyEightSecsAgo = Self.shanghaiMs("2026-12-27T10:04:32+08:00")

        let remaining = DirectRhythmEngine.cooldownRemainingSeconds(lastAtMs: twentyEightSecsAgo, now: now)
        #expect(remaining == 272)
        #expect(DirectRhythmEngine.formatCooldownLabel(remainingSeconds: remaining) == "冷却 4:32")

        #expect(DirectRhythmEngine.formatCooldownLabel(remainingSeconds: 5) == "冷却 0:05")
        #expect(DirectRhythmEngine.formatCooldownLabel(remainingSeconds: 0) == nil)

        let expiredAt = Self.shanghaiMs("2026-12-27T10:00:00+08:00")
        #expect(DirectRhythmEngine.cooldownRemainingSeconds(lastAtMs: expiredAt, now: now) == 0)
    }

    @Test func waterOverdueRequiresReadyStateAnd60MinutesSinceLastWaterOrReady() {
        let readyAt = Self.shanghaiMs("2026-12-27T09:00:00+08:00")
        let at59m = Self.shanghaiDate("2026-12-27T09:59:59+08:00")
        let at60m = Self.shanghaiDate("2026-12-27T10:00:00+08:00")

        // No water yet: uses activeReadyAt as baseline
        #expect(DirectRhythmEngine.isWaterOverdue(lastReadyAt: readyAt, lastOfflineAt: nil, lastWaterAt: nil, now: at59m) == false)
        #expect(DirectRhythmEngine.isWaterOverdue(lastReadyAt: readyAt, lastOfflineAt: nil, lastWaterAt: nil, now: at60m) == true)

        // Drank at 09:30 -> at 10:00 only 30m elapsed -> not overdue; at 10:30 -> overdue
        let waterAt = Self.shanghaiMs("2026-12-27T09:30:00+08:00")
        #expect(DirectRhythmEngine.isWaterOverdue(lastReadyAt: readyAt, lastOfflineAt: nil, lastWaterAt: waterAt, now: at60m) == false)
        #expect(DirectRhythmEngine.isWaterOverdue(lastReadyAt: readyAt, lastOfflineAt: nil, lastWaterAt: waterAt, now: Self.shanghaiDate("2026-12-27T10:30:00+08:00")) == true)

        // Offline -> never overdue
        let offlineAt = Self.shanghaiMs("2026-12-27T09:45:00+08:00")
        #expect(DirectRhythmEngine.isWaterOverdue(lastReadyAt: readyAt, lastOfflineAt: offlineAt, lastWaterAt: nil, now: Self.shanghaiDate("2026-12-27T12:00:00+08:00")) == false)
    }

    @Test func meditateTodayCountResetsAtShanghaiMidnight() {
        let now = Self.shanghaiDate("2026-12-27T00:01:00+08:00")
        let yesterday = Self.shanghaiMs("2026-12-26T23:55:00+08:00")
        let today = Self.shanghaiMs("2026-12-27T00:00:10+08:00")

        #expect(DirectRhythmEngine.resolveMeditateTodayCount(lastMeditateAt: yesterday, reportedTodayCount: 3, now: now) == 0)
        #expect(DirectRhythmEngine.resolveMeditateTodayCount(lastMeditateAt: today, reportedTodayCount: 2, now: now) == 2)
        #expect(DirectRhythmEngine.resolveMeditateTodayCount(lastMeditateAt: today, reportedTodayCount: nil, now: now) == 1)
    }

    @Test func reminderCooldownAndPresetMessagesMatchWeb() {
        let now = Self.shanghaiDate("2026-12-27T11:30:00+08:00")
        let until = now.addingTimeInterval(7.4)
        let rem = DirectRhythmEngine.reminderCooldownRemainingSeconds(until: until, now: now)
        #expect(rem == 8)
        #expect(DirectRhythmEngine.formatRemindedLabel(remainingSeconds: rem) == "已提醒 (8s)")
        #expect(DirectRhythmEngine.reminderCooldownRemainingSeconds(until: now, now: now) == 0)

        let waterNoRecord = DirectRhythmEngine.buildWaterReminderMessage(peerLastWaterAt: nil, now: now)
        #expect(waterNoRecord.body == "[喝水]记得喝水呀～还没记录过喝水呢")
        #expect(waterNoRecord.richBody.contains("data-chat-emoji=\"WAO_WATER\""))

        let water90mAgo = Self.shanghaiMs("2026-12-27T10:00:00+08:00")
        let waterWithTime = DirectRhythmEngine.buildWaterReminderMessage(peerLastWaterAt: water90mAgo, now: now)
        #expect(waterWithTime.body == "[喝水]记得喝水呀～上次喝水还是 10:00（已经 1 小时 30 分钟没喝啦）")

        let meditate45mAgo = Self.shanghaiMs("2026-12-27T10:45:00+08:00")
        let meditateWithTime = DirectRhythmEngine.buildMeditateReminderMessage(peerLastMeditateAt: meditate45mAgo, now: now)
        #expect(meditateWithTime.body == "[冥想]歇 5 分钟闭眼冥想一下呀～上次冥想还是 10:45（已经 45 分钟没放松啦）")
        #expect(meditateWithTime.richBody.contains("data-chat-emoji=\"WAO_MEDITATE\""))
    }

    // MARK: - AC-3: Privacy Isolation (Only Direct && !SelfChat)

    @Test func rhythmSectionStrictlyIsolatedToNonSelfDirectChats() {
        #expect(DirectRhythmEngine.shouldShowRhythmSection(isDirect: true, isSelfChat: false) == true)
        #expect(DirectRhythmEngine.shouldShowRhythmSection(isDirect: true, isSelfChat: true) == false)
        #expect(DirectRhythmEngine.shouldShowRhythmSection(isDirect: false, isSelfChat: false) == false)

        let inbox = Inbox(
            rooms: [],
            people: [
                Inbox.Person(roomId: "direct", memberId: "me", name: "我", avatarVersion: nil, joinedSeq: 0, readSeq: 1),
                Inbox.Person(roomId: "direct", memberId: "peer", name: "小雨", avatarVersion: nil, joinedSeq: 0, readSeq: 1),
                Inbox.Person(roomId: "self", memberId: "me", name: "我", avatarVersion: nil, joinedSeq: 0, readSeq: 1),
                Inbox.Person(roomId: "group", memberId: "me", name: "我", avatarVersion: nil, joinedSeq: 0, readSeq: 1),
                Inbox.Person(roomId: "group", memberId: "peer", name: "小雨", avatarVersion: nil, joinedSeq: 0, readSeq: 1)
            ]
        )
        #expect(ChatStatus(Conversation(id: "direct", name: "小雨", direct: true), inbox: inbox, me: "me").canShowDirectRhythm == true)
        #expect(ChatStatus(Conversation(id: "self", name: "我", direct: true), inbox: inbox, me: "me").canShowDirectRhythm == false)
        #expect(ChatStatus(Conversation(id: "group", name: "研发群", direct: false), inbox: inbox, me: "me").canShowDirectRhythm == false)
    }

    // MARK: - AC-2: Workspace API Calls, Draft Preservation & Failure State Preservation

    @Test @MainActor func workspaceRhythmActionsSyncStatePreserveDraftAndKeepStateOnFailure() async throws {
        final class RhythmMockProtocol: URLProtocol {
            nonisolated(unsafe) static var requests: [(path: String, body: [String: Any])] = []
            nonisolated(unsafe) static var shouldFailNext = false
            nonisolated(unsafe) static var failStatus = 409
            nonisolated(unsafe) static var failMessage = "当前已处于就位状态，请先下线后再重新就位"
            nonisolated(unsafe) static var serverReadyAt: Int64? = nil
            nonisolated(unsafe) static var serverOfflineAt: Int64? = nil
            nonisolated(unsafe) static var serverWaterAt: Int64? = nil
            nonisolated(unsafe) static var serverMeditateAt: Int64? = nil
            nonisolated(unsafe) static var serverMeditateCount: Int? = nil

            override class func canInit(with request: URLRequest) -> Bool { true }
            override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
            override func stopLoading() {}

            override func startLoading() {
                var rawBody = request.httpBody ?? Data()
                if let stream = request.httpBodyStream {
                    stream.open()
                    defer { stream.close() }
                    var buf = [UInt8](repeating: 0, count: 1024)
                    while true {
                        let n = stream.read(&buf, maxLength: buf.count)
                        if n <= 0 { break }
                        rawBody.append(buf, count: n)
                    }
                }
                let path = request.url?.path ?? ""
                let jsonObj = (try? JSONSerialization.jsonObject(with: rawBody) as? [String: Any]) ?? [:]
                Self.requests.append((path, jsonObj))

                if Self.shouldFailNext {
                    Self.shouldFailNext = false
                    let resp = HTTPURLResponse(
                        url: request.url!,
                        statusCode: Self.failStatus,
                        httpVersion: "HTTP/1.1",
                        headerFields: ["Content-Type": "application/json"]
                    )!
                    let payload = #"{"code":40900,"message":"\#(Self.failMessage)","data":null}"#
                    client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
                    client?.urlProtocol(self, didLoad: Data(payload.utf8))
                    client?.urlProtocolDidFinishLoading(self)
                    return
                }

                let responseJSON: String
                switch path {
                case "/api/conversations/r1/ready":
                    Self.serverReadyAt = 1_766_806_800_000
                    responseJSON = #"{"code":0,"message":"ok","data":1766806800000}"#
                case "/api/conversations/r1/offline":
                    Self.serverOfflineAt = 1_766_810_400_000
                    responseJSON = #"{"code":0,"message":"ok","data":1766810400000}"#
                case "/api/conversations/r1/water":
                    Self.serverWaterAt = 1_766_808_600_000
                    responseJSON = #"{"code":0,"message":"ok","data":1766808600000}"#
                case "/api/conversations/r1/meditate":
                    Self.serverMeditateAt = 1_766_809_200_000
                    Self.serverMeditateCount = 2
                    responseJSON = #"{"code":0,"message":"ok","data":{"lastMeditateAt":1766809200000,"todayCount":2}}"#
                case "/api/conversations/r1/messages":
                    responseJSON = #"{"code":0,"message":"ok","data":101}"#
                default:
                    var meObj: [String: Any] = ["roomId": "r1", "memberId": "me", "name": "阿林", "joinedSeq": 0, "readSeq": 1]
                    if let v = Self.serverReadyAt { meObj["lastReadyAt"] = v }
                    if let v = Self.serverOfflineAt { meObj["lastOfflineAt"] = v }
                    if let v = Self.serverWaterAt { meObj["lastWaterAt"] = v }
                    if let v = Self.serverMeditateAt { meObj["lastMeditateAt"] = v }
                    if let v = Self.serverMeditateCount { meObj["meditateTodayCount"] = v }
                    let peerObj: [String: Any] = ["roomId": "r1", "memberId": "peer", "name": "小雨", "joinedSeq": 0, "readSeq": 1]
                    let envelope: [String: Any] = [
                        "code": 0,
                        "message": "ok",
                        "data": ["rooms": [], "people": [meObj, peerObj]]
                    ]
                    let data = (try? JSONSerialization.data(withJSONObject: envelope)) ?? Data()
                    responseJSON = String(data: data, encoding: .utf8) ?? #"{"code":0,"message":"ok","data":{"rooms":[],"people":[]}}"#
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

        RhythmMockProtocol.requests = []
        RhythmMockProtocol.shouldFailNext = false
        RhythmMockProtocol.serverReadyAt = nil
        RhythmMockProtocol.serverOfflineAt = nil
        RhythmMockProtocol.serverWaterAt = nil
        RhythmMockProtocol.serverMeditateAt = nil
        RhythmMockProtocol.serverMeditateCount = nil
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [RhythmMockProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("wao-rhythm-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }

        let profile = AuthSession(
            accountId: "acc1",
            member: Member(id: "me", name: "阿林", initial: "林", color: "#4358d6", role: "成员")
        )
        let space = Workspace(profile: profile, api: api, root: root)
        space.inbox = Inbox(
            rooms: [],
            people: [
                Inbox.Person(roomId: "r1", memberId: "me", name: "阿林", avatarVersion: nil, joinedSeq: 0, readSeq: 1),
                Inbox.Person(roomId: "r1", memberId: "peer", name: "小雨", avatarVersion: nil, joinedSeq: 0, readSeq: 1)
            ]
        )

        // Save an in-progress chat draft that MUST NEVER be cleared by reminder actions.
        let originalDraft = ChatDraft(text: "正在编辑的未发送草稿内容")
        try space.drafts.store(originalDraft, in: "r1")

        // 1. Ready / Water / Meditate / Offline check-ins update local participant state immediately
        let readyAt = try await space.recordDirectReady(in: "r1")
        #expect(readyAt == 1_766_806_800_000)
        #expect(space.inbox.people.first(where: { $0.memberId == "me" })?.lastReadyAt == 1_766_806_800_000)

        let waterAt = try await space.recordDirectWater(in: "r1")
        #expect(waterAt == 1_766_808_600_000)
        #expect(space.inbox.people.first(where: { $0.memberId == "me" })?.lastWaterAt == 1_766_808_600_000)

        let med = try await space.recordDirectMeditate(in: "r1")
        #expect(med == MeditateCheckInResult(lastMeditateAt: 1_766_809_200_000, todayCount: 2))
        #expect(space.inbox.people.first(where: { $0.memberId == "me" })?.lastMeditateAt == 1_766_809_200_000)
        #expect(space.inbox.people.first(where: { $0.memberId == "me" })?.meditateTodayCount == 2)

        let offlineAt = try await space.recordDirectOffline(in: "r1")
        #expect(offlineAt == 1_766_810_400_000)
        #expect(space.inbox.people.first(where: { $0.memberId == "me" })?.lastOfflineAt == 1_766_810_400_000)

        // 2. Remind peer water + 10s anti-double-tap + draft untouched
        let fixedNow = Self.shanghaiDate("2026-12-27T11:30:00+08:00")
        let beforeRemindCount = RhythmMockProtocol.requests.filter { $0.path == "/api/conversations/r1/messages" }.count
        try await space.remindPeerWater(in: "r1", peerLastWaterAt: nil, now: fixedNow)
        // Second call within 10s must be ignored
        try await space.remindPeerWater(in: "r1", peerLastWaterAt: nil, now: fixedNow.addingTimeInterval(3))
        let afterRemindCount = RhythmMockProtocol.requests.filter { $0.path == "/api/conversations/r1/messages" }.count
        #expect(afterRemindCount == beforeRemindCount + 1)
        #expect(try space.restoreChat("r1").text == "正在编辑的未发送草稿内容")

        // 3. Server failure preserves original state untouched
        RhythmMockProtocol.shouldFailNext = true
        RhythmMockProtocol.failStatus = 409
        RhythmMockProtocol.failMessage = "当前已处于下线状态，请先就位后再下线"
        var caughtError: Error?
        do {
            _ = try await space.recordDirectOffline(in: "r1")
        } catch {
            caughtError = error
        }
        #expect(caughtError != nil)
        #expect(caughtError?.localizedDescription == "当前已处于下线状态，请先就位后再下线")
        #expect(space.inbox.people.first(where: { $0.memberId == "me" })?.lastOfflineAt == 1_766_810_400_000)
    }
}
