import Foundation
import Testing
@testable import WAO

@Suite("DirectPresenceTests")
struct DirectPresenceTests {
    // MARK: - Device ID Persistence & Validation

    @Test func deviceIdPersistsValidIosFormatAndRejectsInvalidValues() {
        let suiteName = "wao.test.presence.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let first = PresenceDeviceIdentity.current(defaults: defaults)
        #expect(first.hasPrefix("ios-"))
        #expect(first.count <= 64)
        #expect(first == first.lowercased())
        #expect(PresenceDeviceIdentity.isValid(first))

        let second = PresenceDeviceIdentity.current(defaults: defaults)
        #expect(second == first)

        // Corrupt stored value (invalid chars / too long) is replaced.
        defaults.set("bad device id with spaces!", forKey: PresenceDeviceIdentity.storageKey)
        let regenerated = PresenceDeviceIdentity.current(defaults: defaults)
        #expect(regenerated.hasPrefix("ios-"))
        #expect(regenerated != first)
        #expect(PresenceDeviceIdentity.isValid(regenerated))

        #expect(!PresenceDeviceIdentity.isValid(String(repeating: "a", count: 65)))
        #expect(!PresenceDeviceIdentity.isValid("ios bad"))
        #expect(PresenceDeviceIdentity.isValid("ios-7f3a91c2-1234-4abc-8def-0123456789ab"))
    }

    // MARK: - APIClient Headers, Heartbeat & Offline Payload

    @Test func apiClientInjectsPresenceHeadersAndOmitsWindowOnOffline() async throws {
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
                    var buffer = [UInt8](repeating: 0, count: 1024)
                    while true {
                        let read = stream.read(&buffer, maxLength: buffer.count)
                        if read <= 0 { break }
                        body.append(buffer, count: read)
                    }
                }
                let path = request.url?.path ?? ""
                let method = request.httpMethod ?? ""
                let headers = request.allHTTPHeaderFields ?? [:]
                Self.requests.append((path, method, headers, body))

                let responseJSON: String
                switch path {
                case "/api/conversations":
                    responseJSON = #"{"code":0,"message":"ok","data":{"rooms":[],"people":[]}}"#
                case "/api/conversations/presence":
                    responseJSON = #"{"code":0,"message":"ok","data":{"mode":"FULL","revision":"rev-2"}}"#
                case "/api/conversations/presence/offline":
                    responseJSON = #"{"code":0,"message":"ok","data":null}"#
                default:
                    responseJSON = #"{"code":0,"message":"ok","data":null}"#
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
        let fixedDeviceId = "ios-11111111-2222-3333-4444-555555555555"
        let client = APIClient(
            baseURL: URL(string: "https://wao.example")!,
            session: URLSession(configuration: config),
            deviceId: fixedDeviceId
        )

        let _: ConditionalGet<Inbox> = try await client.getConditional("/api/conversations?client=ios", etag: nil, as: Inbox.self)
        let windowID = UUID()
        let policy = try await client.reportPresence(member: "u1", window: windowID, state: "MOBILE", revision: "rev-1")
        #expect(policy == PresencePolicy(mode: "FULL", revision: "rev-2"))

        try await client.reportPresenceOffline(reason: "background")

        #expect(RecorderProtocol.requests.count == 3)

        // 1. GET /api/conversations
        let inboxReq = RecorderProtocol.requests[0]
        #expect(inboxReq.headers["X-WAO-Device-Id"] == fixedDeviceId)
        #expect(inboxReq.headers["X-WAO-Client-Platform"] == "ios")

        // 2. POST /api/conversations/presence
        let beatReq = RecorderProtocol.requests[1]
        #expect(beatReq.headers["X-WAO-Device-Id"] == fixedDeviceId)
        #expect(beatReq.headers["X-WAO-Client-Platform"] == "ios")
        let beatJSON = try JSONSerialization.jsonObject(with: beatReq.body) as? [String: Any]
        #expect(beatJSON?["member"] as? String == "u1")
        #expect(beatJSON?["window"] as? String == windowID.uuidString.lowercased())
        #expect(beatJSON?["state"] as? String == "MOBILE")
        #expect(beatJSON?["revision"] as? String == "rev-1")
        #expect(beatJSON?["deviceId"] as? String == fixedDeviceId)
        #expect(beatJSON?["platform"] as? String == "ios")

        // 3. POST /api/conversations/presence/offline (MUST NOT contain "window")
        let offlineReq = RecorderProtocol.requests[2]
        #expect(offlineReq.headers["X-WAO-Device-Id"] == fixedDeviceId)
        #expect(offlineReq.headers["X-WAO-Client-Platform"] == "ios")
        let offlineJSON = try JSONSerialization.jsonObject(with: offlineReq.body) as? [String: Any]
        #expect(offlineJSON?["deviceId"] as? String == fixedDeviceId)
        #expect(offlineJSON?["platform"] as? String == "ios")
        #expect(offlineJSON?["reason"] as? String == "background")
        #expect(offlineJSON?["window"] == nil)
    }

    // MARK: - Inbox Decoding, Unknown Platform Resilience & Disk Cache Stripping

    @Test func inboxDecodesPresenceByMemberAndStripsVolatilePresenceOnEncode() throws {
        let json = """
        {
          "rooms": [],
          "people": [
            {"roomId": "r1", "memberId": "wd", "name": "小雨"}
          ],
          "onlineByMember": {"wd": true},
          "activityByMember": {"wd": "WAO"},
          "presenceByMember": {
            "wd": {
              "memberId": "wd",
              "online": true,
              "activity": "WAO",
              "devices": [
                {
                  "deviceId": "ios-7f3a91c2",
                  "platform": "ios",
                  "label": "iOS 手机",
                  "activity": "MOBILE",
                  "onlineSince": "2026-12-26T18:02:00+08:00",
                  "lastSeenAt": "2026-12-26T18:19:52+08:00"
                },
                {
                  "deviceId": "future-12345678",
                  "platform": "visionos",
                  "activity": "ONLINE"
                }
              ],
              "onlineSince": "2026-12-26T16:35:00+08:00",
              "previousOnlineAt": "2026-12-26T12:50:00+08:00",
              "lastOnlineAt": "2026-12-26T12:50:00+08:00",
              "lastPlatform": "ios"
            }
          }
        }
        """
        let decoded = try JSONDecoder().decode(Inbox.self, from: Data(json.utf8))
        let presence = try #require(decoded.presenceByMember?["wd"])
        #expect(presence.online == true)
        #expect(presence.devices.count == 2)
        #expect(presence.devices[0].platform == .ios)
        #expect(presence.devices[1].platform == .unknown("visionos"))
        #expect(presence.devices[1].displayLabel == "未知设备")
        #expect(presence.lastPlatform == .ios)
        #expect(decoded.online("wd") == true)

        // Persisting to disk cache strips all volatile presence maps.
        let encoded = try JSONEncoder().encode(decoded)
        let roundTripped = try JSONDecoder().decode(Inbox.self, from: encoded)
        #expect(roundTripped.onlineByMember == nil)
        #expect(roundTripped.activityByMember == nil)
        #expect(roundTripped.presenceByMember == nil)
        #expect(roundTripped.people.count == 1)
    }

    // MARK: - SSE presence_changed Parsing

    @Test func parseSSEEventHandlesPresenceChangedOnlineOfflineAndHidden() {
        let onlineData = """
        {"memberId":"wd","hidden":false,"version":1766744400000,"presence":{"memberId":"wd","online":true,"activity":"MOBILE","devices":[{"deviceId":"ios-7f3a91c2","platform":"ios","label":"iOS 手机","activity":"MOBILE","onlineSince":"2026-12-26T18:02:00+08:00","lastSeenAt":"2026-12-26T18:19:52+08:00"}],"onlineSince":"2026-12-26T18:02:00+08:00","previousOnlineAt":null,"lastOnlineAt":null,"lastPlatform":"ios"}}
        """
        let parsed = APIClient.parseSSEEvent(event: "presence_changed", data: onlineData)
        #expect(parsed?.kind == .presenceChanged)
        #expect(parsed?.version == 1766744400000)
        #expect(parsed?.presenceEvent?.memberId == "wd")
        #expect(parsed?.presenceEvent?.hidden == false)
        #expect(parsed?.presenceEvent?.presence?.online == true)
        #expect(parsed?.presenceEvent?.presence?.devices.first?.platform == .ios)

        let hiddenData = #"{"memberId":"wd","hidden":true,"presence":null,"version":1766744500000}"#
        let hiddenParsed = APIClient.parseSSEEvent(event: "presence_changed", data: hiddenData)
        #expect(hiddenParsed?.kind == .presenceChanged)
        #expect(hiddenParsed?.presenceEvent?.hidden == true)
        #expect(hiddenParsed?.presenceEvent?.presence == nil)

        #expect(APIClient.parseSSEEvent(event: "presence_changed", data: #"{"memberId":"  ","hidden":false,"version":1}"#) == nil)
    }

    // MARK: - Workspace Monotonic Version Guard & HIDDEN Removal

    @Test @MainActor func workspaceAppliesPresenceEventsWithMonotonicVersionAndHiddenRemoval() {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("wao-presence-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let profile = AuthSession(
            accountId: "acc1",
            member: Member(id: "me", name: "我", initial: "我", color: "#4358d6", role: "成员")
        )
        let space = Workspace(profile: profile, api: APIClient(), root: root)

        let onlinePresence = MemberPresence(
            memberId: "wd",
            online: true,
            activity: "MOBILE",
            devices: [
                PresenceDevice(deviceId: "ios-1", platform: .ios, label: "iOS 手机", activity: "MOBILE", onlineSince: "2026-12-26T18:02:00+08:00", lastSeenAt: "2026-12-26T18:19:52+08:00")
            ],
            onlineSince: "2026-12-26T18:02:00+08:00",
            previousOnlineAt: "2026-12-26T12:50:00+08:00",
            lastOnlineAt: "2026-12-26T12:50:00+08:00",
            lastPlatform: .ios
        )
        space.applyPresenceChanged(PresenceChangedEvent(memberId: "wd", hidden: false, presence: onlinePresence, version: 200))
        #expect(space.inbox.onlineByMember?["wd"] == true)
        #expect(space.inbox.activityByMember?["wd"] == "MOBILE")
        #expect(space.inbox.presenceByMember?["wd"] == onlinePresence)

        // Older out-of-order event (version 150 < 200) must be ignored.
        let staleOffline = MemberPresence(
            memberId: "wd",
            online: false,
            activity: "OFFLINE",
            devices: [],
            onlineSince: nil,
            previousOnlineAt: nil,
            lastOnlineAt: "2026-12-26T17:00:00+08:00",
            lastPlatform: .mac
        )
        space.applyPresenceChanged(PresenceChangedEvent(memberId: "wd", hidden: false, presence: staleOffline, version: 150))
        #expect(space.inbox.onlineByMember?["wd"] == true)
        #expect(space.inbox.presenceByMember?["wd"]?.online == true)

        // Newer HIDDEN event removes member from all three maps.
        space.applyPresenceChanged(PresenceChangedEvent(memberId: "wd", hidden: true, presence: nil, version: 250))
        #expect(space.inbox.onlineByMember?["wd"] == nil)
        #expect(space.inbox.activityByMember?["wd"] == nil)
        #expect(space.inbox.presenceByMember?["wd"] == nil)

        // pauseInbox clears presenceByMember as well.
        space.applyPresenceChanged(PresenceChangedEvent(memberId: "wd", hidden: false, presence: onlinePresence, version: 300))
        #expect(space.inbox.presenceByMember?["wd"] != nil)
        space.pauseInbox()
        #expect(space.inbox.presenceByMember == nil)
        #expect(space.inbox.onlineByMember == nil)
        #expect(space.inbox.activityByMember == nil)
    }

    // MARK: - Logout Sends Offline Before Auth Logout

    @Test @MainActor func sessionStoreLogoutCallsPresenceOfflineBeforeLogout() async {
        final class LogoutOrderProtocol: URLProtocol {
            nonisolated(unsafe) static var paths: [String] = []
            nonisolated(unsafe) static var offlineReason: String?

            override class func canInit(with request: URLRequest) -> Bool { true }
            override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
            override func stopLoading() {}

            override func startLoading() {
                let path = request.url?.path ?? ""
                Self.paths.append(path)
                if path == "/api/conversations/presence/offline" {
                    var body = request.httpBody ?? Data()
                    if let stream = request.httpBodyStream {
                        stream.open()
                        defer { stream.close() }
                        var buf = [UInt8](repeating: 0, count: 1024)
                        while true {
                            let n = stream.read(&buf, maxLength: buf.count)
                            if n <= 0 { break }
                            body.append(buf, count: n)
                        }
                    }
                    if let obj = try? JSONSerialization.jsonObject(with: body) as? [String: Any] {
                        Self.offlineReason = obj["reason"] as? String
                    }
                }
                let resp = HTTPURLResponse(
                    url: request.url!,
                    statusCode: 200,
                    httpVersion: "HTTP/1.1",
                    headerFields: ["Content-Type": "application/json"]
                )!
                client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: Data(#"{"code":0,"message":"ok","data":null}"#.utf8))
                client?.urlProtocolDidFinishLoading(self)
            }
        }

        LogoutOrderProtocol.paths = []
        LogoutOrderProtocol.offlineReason = nil
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [LogoutOrderProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("wao-logout-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let store = SessionStore(api: api, root: root)

        await store.logout()

        #expect(LogoutOrderProtocol.paths == ["/api/conversations/presence/offline", "/api/auth/logout"])
        #expect(LogoutOrderProtocol.offlineReason == "logout")
    }

    @Test @MainActor func lifecycleInactiveDebounceCancelsAndBackgroundSendsImmediately() async throws {
        final class LifecycleProtocol: URLProtocol {
            nonisolated(unsafe) static var reasons: [String] = []

            override class func canInit(with request: URLRequest) -> Bool { true }
            override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
            override func stopLoading() {}

            override func startLoading() {
                if request.url?.path == "/api/conversations/presence/offline" {
                    var body = request.httpBody ?? Data()
                    if let stream = request.httpBodyStream {
                        stream.open()
                        defer { stream.close() }
                        var buf = [UInt8](repeating: 0, count: 1024)
                        while true {
                            let n = stream.read(&buf, maxLength: buf.count)
                            if n <= 0 { break }
                            body.append(buf, count: n)
                        }
                    }
                    if let obj = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
                       let reason = obj["reason"] as? String {
                        Self.reasons.append(reason)
                    }
                }
                let resp = HTTPURLResponse(
                    url: request.url!,
                    statusCode: 200,
                    httpVersion: "HTTP/1.1",
                    headerFields: ["Content-Type": "application/json"]
                )!
                client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: Data(#"{"code":0,"message":"ok","data":null}"#.utf8))
                client?.urlProtocolDidFinishLoading(self)
            }
        }

        LifecycleProtocol.reasons = []
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [LifecycleProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("wao-lifecycle-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let profile = AuthSession(
            accountId: "acc1",
            member: Member(id: "me", name: "我", initial: "我", color: "#4358d6", role: "成员")
        )
        let space = Workspace(profile: profile, api: api, root: root)

        // Brief inactive cancelled by returning to active should not send offline.
        space.scheduleInactivePresenceOffline(debounceMilliseconds: 120)
        try await Task.sleep(for: .milliseconds(30))
        space.cancelPendingPresenceOffline()
        try await Task.sleep(for: .milliseconds(150))
        #expect(LifecycleProtocol.reasons.isEmpty)

        // Entering background sends immediately with reason "background".
        space.reportBackgroundPresenceOffline()
        try await Task.sleep(for: .milliseconds(120))
        #expect(LifecycleProtocol.reasons == ["background"])

        // Duplicate background call while still departed does not re-send until active again.
        space.reportBackgroundPresenceOffline()
        try await Task.sleep(for: .milliseconds(60))
        #expect(LifecycleProtocol.reasons == ["background"])
    }

    // MARK: - Platform Summary Sorting & Time Formatting

    @Test func platformSummaryDeduplicatesAndSortsByPriority() {
        let devices = [
            PresenceDevice(deviceId: "web-1", platform: PresencePlatform(rawPlatform: "web")),
            PresenceDevice(deviceId: "win-1", platform: .windows),
            PresenceDevice(deviceId: "mac-1", platform: .mac),
            PresenceDevice(deviceId: "and-1", platform: .android),
            PresenceDevice(deviceId: "ios-1", platform: .ios)
        ]
        let sorted = PresencePresentation.sortedDevices(devices)
        #expect(sorted.map(\.platform) == [.ios, .android, .mac, .windows])
        #expect(PresencePresentation.summarizeOnlineDevices(devices) == "手机、电脑在线")

        let mobileAndMac = [
            PresenceDevice(deviceId: "mac-1", platform: .mac),
            PresenceDevice(deviceId: "ios-1", platform: .ios)
        ]
        #expect(PresencePresentation.summarizeOnlineDevices(mobileAndMac) == "手机、电脑在线")
        #expect(PresencePresentation.summarizeOnlineDevices([PresenceDevice(deviceId: "ios-1", platform: .ios)]) == "手机在线")
        #expect(PresencePresentation.summarizeOnlineDevices([PresenceDevice(deviceId: "mac-1", platform: .mac)]) == "电脑在线")
        #expect(PresencePresentation.summarizeOnlineDevices([], fallbackActivity: "MOBILE") == "手机在线")
        #expect(PresencePresentation.summarizeOnlineDevices([], fallbackActivity: "COMPUTER") == "电脑在线")
        #expect(PresencePresentation.summarizeOnlineDevices([], fallbackActivity: nil) == "在线")
    }

    @Test func defensiveFilteringStripsWebDevicesAndRecomputesOnlineStateAndSince() {
        let tz = TimeZone(identifier: "Asia/Shanghai")!
        let now = PresencePresentation.parseTimestamp("2026-12-26T09:20:00+08:00")!
        let webPlatform = PresencePlatform(rawPlatform: "web")
        #expect(!webPlatform.isSupported)
        #expect(webPlatform.shortLabel == "")
        #expect(webPlatform.label == "未知设备")
        #expect(webPlatform.symbolName != "globe")

        // Mixed Mac(09:11) + Web(08:58): filters web, recomputes onlineSince to 09:11 and activity to COMPUTER
        let mixed = MemberPresence(
            memberId: "wg",
            online: true,
            activity: "WAO",
            devices: [
                PresenceDevice(
                    deviceId: "mac-1",
                    platform: .mac,
                    label: "Mac 电脑",
                    activity: "COMPUTER",
                    onlineSince: "2026-12-26T09:11:00+08:00",
                    lastSeenAt: "2026-12-26T09:20:00+08:00"
                ),
                PresenceDevice(
                    deviceId: "web-1",
                    platform: webPlatform,
                    label: "网页",
                    activity: "ONLINE",
                    onlineSince: "2026-12-26T08:58:00+08:00",
                    lastSeenAt: "2026-12-26T09:20:00+08:00"
                )
            ],
            onlineSince: "2026-12-26T08:58:00+08:00",
            previousOnlineAt: "2026-12-26T08:43:00+08:00",
            lastOnlineAt: "2026-12-26T08:43:00+08:00",
            lastPlatform: webPlatform
        )
        let normalizedMixed = mixed.normalizedForDisplay()
        #expect(normalizedMixed.online == true)
        #expect(normalizedMixed.activity == "COMPUTER")
        #expect(normalizedMixed.devices.count == 1)
        #expect(normalizedMixed.devices[0].platform == .mac)
        #expect(normalizedMixed.onlineSince == "2026-12-26T09:11:00+08:00")
        #expect(normalizedMixed.lastPlatform == nil)

        let mixedSummary = PresencePresentation.headerSummary(
            presence: mixed,
            fallbackOnline: true,
            fallbackActivity: "WAO",
            now: now,
            timeZone: tz
        )
        #expect(mixedSummary.status == .online)
        #expect(mixedSummary.primaryText == "电脑在线")
        #expect(mixedSummary.secondaryText == "09:11 上线")
        #expect(mixedSummary.headerSubtitle == "电脑在线")

        // Web-only presence from un-deployed server is treated as offline everywhere
        let webOnly = MemberPresence(
            memberId: "wg",
            online: true,
            activity: "ONLINE",
            devices: [
                PresenceDevice(
                    deviceId: "web-1",
                    platform: webPlatform,
                    label: "网页",
                    activity: "ONLINE",
                    onlineSince: "2026-12-26T08:58:00+08:00",
                    lastSeenAt: "2026-12-26T09:20:00+08:00"
                )
            ],
            onlineSince: "2026-12-26T08:58:00+08:00",
            previousOnlineAt: "2026-12-26T08:43:00+08:00",
            lastOnlineAt: "2026-12-26T09:08:00+08:00",
            lastPlatform: webPlatform
        )
        let normalizedWebOnly = webOnly.normalizedForDisplay()
        #expect(normalizedWebOnly.online == false)
        #expect(normalizedWebOnly.activity == "OFFLINE")
        #expect(normalizedWebOnly.devices.isEmpty)
        #expect(normalizedWebOnly.onlineSince == nil)
        #expect(normalizedWebOnly.lastPlatform == nil)

        let webOnlySummary = PresencePresentation.headerSummary(
            presence: webOnly,
            fallbackOnline: true,
            fallbackActivity: "ONLINE",
            now: now,
            timeZone: tz
        )
        #expect(webOnlySummary.status == .offline)
        #expect(webOnlySummary.primaryText == "离线")
        #expect(webOnlySummary.headerSubtitle == "离线 · 上次在线 12 分钟前")

        let inbox = Inbox(
            rooms: [],
            people: [
                Inbox.Person(roomId: "direct", memberId: "me", name: "我", avatarVersion: nil, joinedSeq: 0, readSeq: 1),
                Inbox.Person(roomId: "direct", memberId: "wg", name: "娃哥", avatarVersion: nil, joinedSeq: 0, readSeq: 1)
            ],
            onlineByMember: ["wg": true],
            activityByMember: ["wg": "ONLINE"],
            presenceByMember: ["wg": webOnly]
        )
        #expect(inbox.online("wg") == false)
        let status = ChatStatus(Conversation(id: "direct", name: "娃哥", direct: true), inbox: inbox, me: "me")
        #expect(status.online == false)
        #expect(status.activity == "OFFLINE")
        #expect(status.presence?.devices.isEmpty == true)
    }

    @Test func timeFormattingAndHeaderSummariesMatchSpecWithNoRawISO() {
        let tz = TimeZone(identifier: "Asia/Shanghai")!
        let now = PresencePresentation.parseTimestamp("2026-12-26T18:38:00+08:00")!

        #expect(PresencePresentation.formatRelative("2026-12-26T18:37:40+08:00", now: now, timeZone: tz) == "刚刚")
        #expect(PresencePresentation.formatRelative("2026-12-26T18:26:00+08:00", now: now, timeZone: tz) == "12 分钟前")
        #expect(PresencePresentation.formatRelative("2026-12-26T16:35:00+08:00", now: now, timeZone: tz) == "今天 16:35")
        #expect(PresencePresentation.formatRelative("2026-12-25T21:40:00+08:00", now: now, timeZone: tz) == "昨天 21:40")
        #expect(PresencePresentation.formatRelative("2026-12-20T09:15:00+08:00", now: now, timeZone: tz) == "12月20日 09:15")

        #expect(PresencePresentation.formatDetailTime("2026-12-26T16:35:00+08:00", now: now, timeZone: tz) == "今天 16:35")
        #expect(PresencePresentation.formatDetailTime("2026-12-25T21:40:00+08:00", now: now, timeZone: tz) == "昨天 21:40")
        #expect(PresencePresentation.formatDetailTime(nil, now: now, timeZone: tz) == "暂无记录")
        #expect(PresencePresentation.formatDetailTime("not-a-date", now: now, timeZone: tz) == "暂无记录")

        #expect(PresencePresentation.formatDeviceOnlineSince("2026-12-26T18:02:00+08:00", now: now, timeZone: tz) == "18:02 上线")

        let offlineWithHistory = MemberPresence(
            memberId: "wd",
            online: false,
            activity: "OFFLINE",
            devices: [],
            onlineSince: nil,
            previousOnlineAt: nil,
            lastOnlineAt: "2026-12-26T18:26:00+08:00",
            lastPlatform: .ios
        )
        let offlineSummary = PresencePresentation.headerSummary(
            presence: offlineWithHistory,
            fallbackOnline: false,
            now: now,
            timeZone: tz
        )
        #expect(offlineSummary.status == .offline)
        #expect(offlineSummary.headerSubtitle == "离线 · 上次在线 12 分钟前")
        #expect(!offlineSummary.headerSubtitle.contains("T"))

        let offlineNoHistory = MemberPresence(memberId: "wd", online: false, activity: "OFFLINE")
        let noHistorySummary = PresencePresentation.headerSummary(
            presence: offlineNoHistory,
            fallbackOnline: false,
            now: now,
            timeZone: tz
        )
        #expect(noHistorySummary.headerSubtitle == "离线")
    }

    @Test func chatStatusOnlyExposesPresenceForDirectPeerChats() {
        let presence = MemberPresence(memberId: "peer", online: true, activity: "MOBILE")
        let inbox = Inbox(
            rooms: [],
            people: [
                Inbox.Person(roomId: "direct", memberId: "me", name: "我", avatarVersion: nil, joinedSeq: 0, readSeq: 1),
                Inbox.Person(roomId: "direct", memberId: "peer", name: "小雨", avatarVersion: nil, joinedSeq: 0, readSeq: 1),
                Inbox.Person(roomId: "self", memberId: "me", name: "我", avatarVersion: nil, joinedSeq: 0, readSeq: 1),
                Inbox.Person(roomId: "group", memberId: "me", name: "我", avatarVersion: nil, joinedSeq: 0, readSeq: 1),
                Inbox.Person(roomId: "group", memberId: "peer", name: "小雨", avatarVersion: nil, joinedSeq: 0, readSeq: 1),
                Inbox.Person(roomId: "group", memberId: "other", name: "陈默", avatarVersion: nil, joinedSeq: 0, readSeq: 1)
            ],
            onlineByMember: ["peer": true],
            presenceByMember: ["peer": presence]
        )

        let directStatus = ChatStatus(Conversation(id: "direct", name: "小雨", direct: true), inbox: inbox, me: "me")
        #expect(directStatus.peer?.memberId == "peer")
        #expect(directStatus.presence == presence)

        let selfStatus = ChatStatus(Conversation(id: "self", name: "我", direct: true), inbox: inbox, me: "me")
        #expect(selfStatus.peer == nil)
        #expect(selfStatus.presence == nil)

        let groupStatus = ChatStatus(Conversation(id: "group", name: "研发群", direct: false), inbox: inbox, me: "me")
        #expect(groupStatus.peer == nil)
        #expect(groupStatus.presence == nil)
    }
}
