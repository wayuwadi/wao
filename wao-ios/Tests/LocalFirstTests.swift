#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

private final class StubURLProtocol: URLProtocol {
    static var handler: ((URLRequest) throws -> (Int, Data))?
    static var headerHandler: ((URLRequest) throws -> (Int, [String: String], Data))?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        do {
            let status: Int
            let headers: [String: String]
            let data: Data
            if let headerHandler = Self.headerHandler {
                (status, headers, data) = try headerHandler(request)
            } else if let handler = Self.handler {
                let pair = try handler(request)
                status = pair.0
                headers = ["Content-Type": "application/json"]
                data = pair.1
            } else {
                client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
                return
            }
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil,
                                           headerFields: headers)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }
}

@Suite(.serialized) struct LocalFirstTests {
    private func makeClient(handler: ((URLRequest) throws -> (Int, Data))? = nil) -> APIClient {
        let config = URLSessionConfiguration.ephemeral
        StubURLProtocol.headerHandler = nil
        if let handler {
            StubURLProtocol.handler = handler
            config.protocolClasses = [StubURLProtocol.self]
        } else {
            config.protocolClasses = [FixtureProtocol.self]
        }
        return APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))
    }

    private func makeHeaderClient(handler: @escaping (URLRequest) throws -> (Int, [String: String], Data)) -> APIClient {
        let config = URLSessionConfiguration.ephemeral
        StubURLProtocol.handler = nil
        StubURLProtocol.headerHandler = handler
        config.protocolClasses = [StubURLProtocol.self]
        return APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))
    }

    private func tempRoot() -> URL {
        URL.temporaryDirectory.appending(path: "wao-local-first-" + String.requestID)
    }

    private func envelope(_ data: String, code: Int = 0, message: String = "ok") -> Data {
        Data(#"{"code":\#(code),"message":"\#(message)","data":\#(data)}"#.utf8)
    }

    private var demoProfile: AuthSession {
        AuthSession(
            accountId: "fixture",
            member: Member(id: "demo", name: "阿林", initial: "林", color: "#4358d6", role: "成员")
        )
    }

    @MainActor @Test func sessionCacheEnablesOfflineColdLaunchAndOnly401SignsOut() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let profile = demoProfile
        try SessionCache(root: root).store(profile)

        // Offline cold launch enters signed-in state without hitting the network.
        let offlineNet = NetworkMonitor(initialOnline: false)
        let offlineAPI = makeClient { _ in throw URLError(.notConnectedToInternet) }
        let offlineSession = SessionStore(api: offlineAPI, root: root, network: offlineNet)
        await offlineSession.restore()
        #expect(offlineSession.state == .signedIn(profile))
        #expect(!offlineSession.sessionVerifiedOnline)

        // Online transient error still preserves signed-in state.
        let flakyNet = NetworkMonitor(initialOnline: true)
        let flakyAPI = makeClient { _ in throw URLError(.timedOut) }
        let flakySession = SessionStore(api: flakyAPI, root: root, network: flakyNet)
        await flakySession.restore()
        #expect(flakySession.state == .signedIn(profile))
        #expect(SessionCache(root: root).load() == profile)

        // Explicit 401 signs out and clears cached session.
        let expiredAPI = makeClient { _ in (401, self.envelope("null", code: 401, message: "登录已过期")) }
        let expiredSession = SessionStore(api: expiredAPI, root: root, network: NetworkMonitor(initialOnline: true))
        await expiredSession.restore()
        #expect(expiredSession.state == .signedOut)
        #expect(SessionCache(root: root).load() == nil)
    }

    @Test func draftStoreCachesAllModulesAndIsolatesAccounts() throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let profileA = demoProfile
        let profileB = AuthSession(accountId: "other", member: profileA.member)
        let storeA = DraftStore(profile: profileA, root: root)
        let storeB = DraftStore(profile: profileB, root: root)

        let todo = PhoneTodo(id: "t1", title: "本地待办", status: "待办", owner: "demo", project: "",
                             due: "2026-12-20", start: nil, startAt: nil, endAt: nil, desc: "详情",
                             completedAt: nil, workItemType: "task", editVersion: "v1")
        let note = Note(id: "n1", title: "本地小记", author: "demo", updated: "2026-12-19T08:00:00",
                        created: "2026-12-19T08:00:00", kbId: "kb-notes", rev: 1, tags: ["随记"],
                        content: Note.Content(markdown: "正文", document: nil),
                        blocks: [Note.Block(p: "正文")], bodyLoaded: true)
        let agenda = AgendaItem(id: "a1", revision: 1, part: 0, occurrence: "2026-12-19",
                                entry: AgendaEntry(title: "晨会", start: "2026-12-19T09:00", end: "2026-12-19T09:30",
                                                   allDay: false, frequency: "NONE"))
        let feed = CalendarFeed(events: [CalendarFeed.Event(key: "f1", title: "外部会议", start: "2026-12-19T14:00",
                                                            end: "2026-12-19T15:00", location: nil, allDay: false)], error: nil)
        let contacts = [Member(id: "peer", name: "小雨", initial: "雨", color: "#4358d6", role: "成员")]
        let bots = ["g1": [ChatBotProfile(id: "b1", avatarVersion: 3)]]
        let vault = [VaultGroup(id: "vg", group: "常用", items: [VaultItem(id: "vi", name: "测试账号", user: "u", site: nil, note: nil, hasSecret: true)])]
        let conversions = ["chat": ["1": MessageConversion(todoId: "t1", noteId: "n1")]]
        let ops = [PendingSyncOp(kind: .saveTodo(TodoDraft(todo)))]

        try storeA.storeCachedTodos([todo])
        try storeA.storeCachedNotes([note])
        try storeA.storeCachedAgenda(["2026-12-19": [agenda]])
        try storeA.storeCachedAgendaFeeds(["FEISHU:2026-12-19": feed])
        try storeA.storeCachedContacts(contacts)
        try storeA.storeCachedBots(bots)
        try storeA.storeCachedVault(vault)
        try storeA.storeCachedMessageConversions(conversions)
        try storeA.storePendingSyncOps(ops)

        #expect(storeA.cachedTodos() == [todo])
        #expect(storeA.cachedNotes() == [note])
        #expect(storeA.cachedAgenda()["2026-12-19"] == [agenda])
        #expect(storeA.cachedAgendaFeeds()["FEISHU:2026-12-19"] == feed)
        #expect(storeA.cachedContacts() == contacts)
        #expect(storeA.cachedBots() == bots)
        #expect(storeA.cachedVault() == vault)
        #expect(storeA.cachedMessageConversions() == conversions)
        #expect(storeA.pendingSyncOps().count == 1)

        // Ensure cached files never leak into note() or outbox().pending() scans.
        #expect(try storeA.notes().isEmpty)
        #expect(try storeA.pending().isEmpty)

        // Account isolation.
        #expect(storeB.cachedTodos() == nil)
        #expect(storeB.cachedNotes() == nil)
        #expect(storeB.cachedAgenda().isEmpty)
        #expect(storeB.cachedVault() == nil)
        #expect(storeB.cachedMessageConversions().isEmpty)
        #expect(storeB.pendingSyncOps().isEmpty)

        // Pruning rooms drops stale bots and conversion records.
        storeA.pruneCachedTimelines(keeping: ["other-room"])
        #expect(storeA.cachedBots().isEmpty)
        #expect(storeA.cachedMessageConversions().isEmpty)
    }

    @Test func mediaDiskCacheReadWriteLRUAndClear() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let cache = MediaDiskCache(directory: root, maxBytes: 1200)
        let first = Data(repeating: 1, count: 600)
        let second = Data(repeating: 2, count: 600)
        let third = Data(repeating: 3, count: 600)
        await cache.write(first, for: "a")
        try await Task.sleep(for: .milliseconds(20))
        await cache.write(second, for: "b")
        #expect(await cache.read("a") == first)
        #expect(await cache.totalBytes() == 1200)
        // Verify real LRU eviction with >512KB files exceeding maxBytes (1 MB).
        let lru = MediaDiskCache(directory: root.appending(path: "lru"), maxBytes: 1_000_000)
        let oldBig = Data(repeating: 9, count: 600_000)
        let newBig = Data(repeating: 8, count: 600_000)
        await lru.write(oldBig, for: "old")
        try await Task.sleep(for: .milliseconds(30))
        await lru.write(newBig, for: "new")
        #expect(await lru.read("old") == nil)
        #expect(await lru.read("new") == newBig)
        await cache.write(third, for: "c")
        try await cache.removeAll()
        #expect(await cache.totalBytes() == 0)
        #expect(await cache.read("a") == nil)
    }

    @MainActor @Test func offlineMutationsCoalesceSurviveRefreshAndCancelLocally() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let net = NetworkMonitor(initialOnline: false)
        let space = Workspace(profile: demoProfile, api: makeClient(), root: root, network: net)

        // Create and toggle a todo offline; both edits coalesce into a single op.
        var draft = TodoDraft(due: WorkDate.day())
        draft.title = "离线待办"
        let synced = try await space.saveTodoLocalFirst(draft)
        #expect(!synced)
        #expect(space.todos.contains { $0.id == draft.id && !$0.done })
        #expect(space.pendingSyncOps.count == 1)
        let error = await space.toggleTodo(try #require(space.todos.first { $0.id == draft.id }))
        #expect(error == nil)
        #expect(space.todos.first { $0.id == draft.id }?.done == true)
        #expect(space.pendingSyncOps.count == 1)

        // Refreshing from server overlays pending local edits instead of erasing them.
        _ = await space.refreshTodos()
        #expect(space.todos.contains { $0.id == draft.id && $0.done })

        // Agenda created offline and deleted before sync cancels with zero network requests.
        let agendaDraft = AgendaDraft(day: .now)
        var namedAgenda = agendaDraft
        namedAgenda.title = "临时会议"
        let agendaSynced = try await space.saveAgendaLocalFirst(namedAgenda)
        #expect(!agendaSynced)
        #expect(space.cachedAgenda(WorkDate.day())?.contains { $0.id == namedAgenda.series } == true)
        let deleted = try await space.saveAgendaLocalFirst(namedAgenda, delete: true)
        #expect(deleted)
        #expect((space.cachedAgenda(WorkDate.day()) ?? []).allSatisfy { $0.id != namedAgenda.series })
        #expect(space.pendingSyncOps.allSatisfy { $0.id != "agenda:" + namedAgenda.id })

        // Flush queued todo after coming back online.
        net.setOnline(true)
        await space.syncPendingOps()
        #expect(space.pendingSyncOps.isEmpty)
        #expect(space.todos.contains { $0.id == draft.id && $0.done })
    }

    @MainActor @Test func syncConflictMovesToLocalDraftInsteadOfOverwriting() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let net = NetworkMonitor(initialOnline: false)
        let conflictAPI = makeClient { req in
            if req.httpMethod == "PATCH", req.url?.path.hasPrefix("/api/docs/") == true {
                return (409, self.envelope("null", code: 409, message: "conflict"))
            }
            return (200, self.envelope("null"))
        }
        let space = Workspace(profile: demoProfile, api: conflictAPI, root: root, network: net)
        let draft = NoteDraft(id: "doc1", title: "旧标题", text: "本地修改", labels: "", revision: 1)
        let (_, synced) = try await space.saveNoteLocalFirst(draft)
        #expect(!synced)
        #expect(space.pendingSyncOps.count == 1)

        net.setOnline(true)
        await space.syncPendingOps()
        let op = try #require(space.pendingSyncOps.first)
        #expect(op.status.isConflict)
        #expect(space.localNotes.contains { $0.id == "doc1" })
    }

    @MainActor @Test func messageConversionBadgesPersistIsolateAndClearOnRecall() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let net = NetworkMonitor(initialOnline: true)
        let space = Workspace(profile: demoProfile, api: makeClient(), root: root, network: net)
        let message = Message(seq: 7, senderId: "peer", author: "小雨", body: "周六去书店买书",
                              createdAt: "2026-12-19T08:00:00", recalled: false, revision: 1)

        // Convert to todo (online).
        let msg = try await space.collectMessageToTodo(message, in: "chat")
        #expect(msg.contains("收集箱"))
        #expect(space.conversion(in: "chat", seq: 7).hasTodo)
        #expect(!space.conversion(in: "chat", seq: 7).hasNote)

        // Convert same message to note via NoteDraft source tracking (offline queue path).
        net.setOnline(false)
        let noteDraft = NoteDraft(text: message.body, sourceRoom: "chat", sourceSeq: 7)
        let (_, noteSynced) = try await space.saveNoteLocalFirst(noteDraft)
        #expect(!noteSynced)
        let both = space.conversion(in: "chat", seq: 7)
        #expect(both.hasTodo && both.hasNote)

        // Relaunch restores both badges from disk cache.
        let reopened = Workspace(profile: demoProfile, api: makeClient(), root: root, network: net)
        let restored = reopened.conversion(in: "chat", seq: 7)
        #expect(restored.hasTodo && restored.hasNote)

        // Different account cannot see these badges.
        let other = Workspace(profile: AuthSession(accountId: "other", member: demoProfile.member), api: makeClient(), root: root, network: net)
        #expect(other.conversion(in: "chat", seq: 7).isEmpty)

        // Recalling clears conversion badges and persists removal.
        reopened.clearConversions(room: "chat", seq: 7)
        let afterRecall = Workspace(profile: demoProfile, api: makeClient(), root: root, network: net)
        #expect(afterRecall.conversion(in: "chat", seq: 7).isEmpty)
    }

    @MainActor @Test func sharedConversionsHandlePermissionsUnknownKindLegacyTimelineAndOwnTodo() async throws {
        // Legacy Timeline cache without conversions field must decode cleanly.
        let legacyJSON = #"{"messages":[{"seq":1,"senderId":"peer","author":"小雨","body":"旧消息","createdAt":"2026-12-19T08:00:00","recalled":false,"revision":0}],"files":{},"reactions":{},"hasEarlier":false}"#
        let decodedLegacy = try JSONDecoder().decode(Timeline.self, from: Data(legacyJSON.utf8))
        #expect(decodedLegacy.messages.count == 1)
        #expect(decodedLegacy.conversions.isEmpty)

        // Unknown ConversionKind must decode without crashing and hide from visible badges.
        let itemJSON = #"{"id":"c-u","seq":1,"kind":"future_type","status":"active","creatorId":"peer","creatorName":"小雨","mine":false,"accessible":false}"#
        let unknownItem = try JSONDecoder().decode(MessageConversionItem.self, from: Data(itemJSON.utf8))
        #expect(unknownItem.kind == .unknown("future_type"))
        #expect(!unknownItem.isVisible)

        let peerTodo = MessageConversionItem(
            id: "c1", seq: 1, kind: .todo, status: "active",
            creatorId: "peer", creatorName: "小雨", mine: false, accessible: false,
            targetId: nil, targetTitle: nil, targetStatus: nil, targetRoute: nil
        )
        let orcaItem = MessageConversionItem(
            id: "c2", seq: 1, kind: .orca, status: "failed",
            creatorId: "peer", creatorName: "小雨", mine: false, accessible: false,
            meta: ["label": "修复单测", "errorCode": "TIMEOUT"]
        )

        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let net = NetworkMonitor(initialOnline: true)
        var migratedPaths: [String] = []
        let api = makeClient { req in
            if req.httpMethod == "POST", let path = req.url?.path, path.hasSuffix("/conversions") {
                migratedPaths.append(path)
                return (200, self.envelope("[]"))
            }
            return (200, self.envelope("null"))
        }
        let space = Workspace(profile: demoProfile, api: api, root: root, network: net)

        // Peer's todo must NOT disable current member's own "转任务".
        #expect(!space.hasOwnTodo(in: "chat", seq: 1, server: [peerTodo, orcaItem]))
        let merged = space.effectiveConversions(in: "chat", seq: 1, server: [peerTodo, orcaItem, unknownItem])
        #expect(merged.map(\.id) == ["c1", "c2"])

        // Legacy 0.9.2 local conversions migrate once when online.
        try space.drafts.storeCachedMessageConversions(["chat": ["5": MessageConversion(todoId: "t5", noteId: "n5")]])
        await space.migrateLegacyConversionsIfNeeded()
        #expect(migratedPaths.count == 2)
        #expect(space.drafts.conversionsMigratedV1())
        await space.migrateLegacyConversionsIfNeeded()
        #expect(migratedPaths.count == 2)
    }

    @MainActor @Test func etag304SkipsInboxAndMessageDecodingAndResetsOnPause() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        var seenIfNoneMatch: [String?] = []
        let api = makeHeaderClient { request in
            seenIfNoneMatch.append(request.value(forHTTPHeaderField: "If-None-Match"))
            let path = request.url?.path ?? ""
            if path == "/api/conversations" {
                if request.value(forHTTPHeaderField: "If-None-Match") == "\"inbox-etag-1\"" {
                    return (304, ["ETag": "\"inbox-etag-1\""], Data())
                }
                let body = """
                {"rooms":[],"people":[],"onlineByMember":{"peer":true},"activityByMember":{"peer":"ONLINE"}}
                """
                return (200, ["Content-Type": "application/json", "ETag": "\"inbox-etag-1\""], self.envelope(body))
            }
            if path == "/api/conversations/r1/messages" {
                if request.value(forHTTPHeaderField: "If-None-Match") == "\"msg-etag-1\"" {
                    return (304, ["ETag": "\"msg-etag-1\""], Data())
                }
                let body = """
                {"messages":[],"reactions":[],"attachments":[]}
                """
                return (200, ["Content-Type": "application/json", "ETag": "\"msg-etag-1\""], self.envelope(body))
            }
            return (404, ["Content-Type": "application/json"], self.envelope("null", code: 404, message: "not found"))
        }

        let space = Workspace(profile: demoProfile, api: api, root: root, network: NetworkMonitor(initialOnline: true))
        let firstChanged = await space.refreshInboxCheckingChanges()
        #expect(firstChanged)
        #expect(space.inboxRevision == 1)
        #expect(seenIfNoneMatch.last == .some(nil))

        // Second poll carries If-None-Match, hits 304, skips decode and does not bump inboxRevision.
        let secondChanged = await space.refreshInboxCheckingChanges()
        #expect(!secondChanged)
        #expect(space.inboxRevision == 1)
        #expect(seenIfNoneMatch.last == "\"inbox-etag-1\"")

        // Background pause clears presence and ETag so foreground resume restores fresh online state.
        space.pauseInbox()
        #expect(space.inbox.onlineByMember == nil)
        let resumedChanged = await space.refreshInboxCheckingChanges()
        #expect(resumedChanged)
        #expect(seenIfNoneMatch.last == .some(nil))
        #expect(space.inbox.onlineByMember?["peer"] == true)

        // Messages conditional endpoint also supports ETag -> 304.
        let firstMessages = try await api.messagesConditional("r1", etag: nil)
        guard case .modified(_, let msgTag) = firstMessages else {
            Issue.record("Expected 200 modified for first messages request")
            return
        }
        #expect(msgTag == "\"msg-etag-1\"")
        let secondMessages = try await api.messagesConditional("r1", etag: msgTag)
        guard case .notModified(let sameTag) = secondMessages else {
            Issue.record("Expected 304 notModified for matching messages ETag")
            return
        }
        #expect(sameTag == "\"msg-etag-1\"")

        // Adaptive polling backoff schedule.
        #expect(PollingBackoff.inboxSeconds(unchangedRounds: 0, onMessagesTab: true) == 4)
        #expect(PollingBackoff.inboxSeconds(unchangedRounds: 3, onMessagesTab: true) == 12)
        #expect(PollingBackoff.inboxSeconds(unchangedRounds: 0, onMessagesTab: false) == 12)
        #expect(PollingBackoff.inboxSeconds(unchangedRounds: 2, onMessagesTab: false) == 20)
        #expect(PollingBackoff.conversationSeconds(unchangedRounds: 0) == 4)
        #expect(PollingBackoff.conversationSeconds(unchangedRounds: 2) == 10)
    }

    @MainActor @Test func orcaRelayNodesDispatchBatchConversionAndCancelFlow() async throws {
        // Attachment audio/video selectability filter.
        let imageAtt = Attachment(seq: 1, idx: 0, fileName: "shot.png", mediaType: "image/png")
        let videoAtt = Attachment(seq: 1, idx: 1, fileName: "clip.mp4", mediaType: "video/mp4")
        let audioAtt = Attachment(seq: 1, idx: 2, fileName: "voice.m4a", mediaType: "audio/mp4")
        #expect(imageAtt.orcaSelectable)
        #expect(!videoAtt.orcaSelectable)
        #expect(!audioAtt.orcaSelectable)
        #expect(imageAtt.orcaKey == "1:0")

        // Unknown node onlineState decodes safely as offline.
        let unknownState = try JSONDecoder().decode(OrcaNodeOnlineState.self, from: Data(#""future_state""#.utf8))
        #expect(unknownState == .offline)

        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let net = NetworkMonitor(initialOnline: false)
        let space = Workspace(profile: demoProfile, api: makeClient(), root: root, network: net)

        // Seed cached timeline so optimistic dispatch conversions update in place.
        var timeline = Timeline()
        timeline.merge(MessagePage(
            reactions: [],
            messages: [
                Message(seq: 1, senderId: "peer", author: "小雨", body: "需求一", createdAt: "2026-12-19T09:00:00", recalled: false, revision: 0),
                Message(seq: 2, senderId: "demo", author: "阿林", body: "需求二", createdAt: "2026-12-19T09:01:00", recalled: false, revision: 0),
            ],
            attachments: [],
            conversions: []
        ))
        space.storeTimeline(timeline, in: "chat")

        let req = CreateOrcaDispatchRequest(
            clientRequestId: "ios_req_00000001",
            targetNodeId: "mac_home_1111",
            botId: "bot_dev_1",
            botName: "研发负责人",
            mode: "home",
            roomId: "chat",
            seqs: [1, 2],
            includeQuotes: true,
            selectedAttachments: [],
            instruction: "先出方案"
        )

        // Offline dispatch must fail safely without sending.
        do {
            _ = try await space.dispatchToOrca(req)
            Issue.record("Expected offline dispatch to throw")
        } catch {
            #expect(error.localizedDescription.contains("联网"))
        }

        // Online: load nodes, batch record conversions, dispatch, replay idempotently, and cancel.
        net.setOnline(true)
        let nodes = try await space.loadOrcaNodes()
        #expect(nodes.nodes.count == 1)
        #expect(space.orcaNodes.first?.onlineState == .online)

        let batched = try await space.api.recordConversionsBatch(room: "chat", seqs: [2, 1, 1], kind: .todo, targetId: "todo-batch")
        #expect(batched.map(\.seq) == [1, 2])

        let dispatched = try await space.dispatchToOrca(req)
        #expect(dispatched.dispatch.status == "queued")
        #expect(space.cachedTimeline("chat")?.conversions[1]?.contains(where: { $0.kind == .orca && $0.status == "queued" }) == true)

        // Idempotent replay returns empty conversions array; existing badges must stay intact.
        let replay = try await space.dispatchToOrca(req)
        #expect(replay.dispatch.id == dispatched.dispatch.id)
        #expect(replay.conversions.isEmpty)
        #expect(space.cachedTimeline("chat")?.conversions[1]?.contains(where: { $0.kind == .orca && $0.status == "queued" }) == true)

        let cancelled = try await space.cancelOrcaDispatch(id: dispatched.dispatch.id, in: "chat")
        #expect(cancelled.status == "cancelled")
        let remaining = space.cachedTimeline("chat")?.conversions[1] ?? []
        #expect(remaining.isEmpty)
    }

    @MainActor @Test func orcaTargetsLoadsSharedTargetsFallsBackOn404AndSupportsSharedDispatchLifecycle() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let net = NetworkMonitor(initialOnline: true)

        // 1. 服务端正常返回 /api/orca/targets?roomId=r_main（包含自有节点与共享分身）
        var seenPaths: [String] = []
        let targetsJSON = #"""
        {
          "serverNow": "2026-12-28T09:35:00",
          "nodes": [
            {
              "deviceId": "mac_wd_1",
              "deviceLabel": "wadideMacBook-Pro",
              "platform": "macos",
              "appVersion": "1.2.0",
              "orcaInstalled": true,
              "orcaRunning": false,
              "onlineState": "offline",
              "lastSeenAt": "2026-12-28T08:00:00",
              "bots": [
                {"id": "bot_wd", "name": "本机助手", "agent": "antigravity", "paused": false, "specialty": "", "hasHomeChat": true}
              ]
            }
          ],
          "sharedTargets": [
            {
              "groupBotId": "gbot_wg_24h",
              "orcaBotId": "bot_wg_dev",
              "botName": "WAO-研发负责人（24h）",
              "ownerMemberId": "wg",
              "ownerName": "娃哥",
              "sourceRoomId": "r_main",
              "sourceRoomTitle": "产品讨论群",
              "inCurrentRoom": true,
              "paused": false,
              "online": true,
              "onlineState": "online"
            }
          ]
        }
        """#
        let sharedDispatchJSON = #"""
        {
          "dispatch": {
            "id": "disp_shared_99",
            "botId": "bot_wg_dev",
            "botName": "WAO-研发负责人（24h）",
            "mode": "home",
            "roomId": "r_main",
            "seqs": [3],
            "includeQuotes": true,
            "selectedAttachments": [],
            "status": "queued",
            "createdAt": "2026-12-28T09:36:00",
            "updatedAt": "2026-12-28T09:36:00",
            "expiresAt": "2026-12-28T21:36:00",
            "dispatchKind": "handoff",
            "groupBotId": "gbot_wg_24h"
          },
          "conversions": [
            {
              "id": "conv-orca-disp_shared_99-3",
              "seq": 3,
              "kind": "orca",
              "status": "queued",
              "creatorId": "demo",
              "creatorName": "阿林",
              "mine": true,
              "accessible": false,
              "meta": {"label": "WAO-研发负责人（24h）"}
            }
          ]
        }
        """#
        let cancelledDispatchJSON = #"""
        {
          "id": "disp_shared_99",
          "botId": "bot_wg_dev",
          "botName": "WAO-研发负责人（24h）",
          "mode": "home",
          "roomId": "r_main",
          "seqs": [3],
          "includeQuotes": true,
          "selectedAttachments": [],
          "status": "cancelled",
          "createdAt": "2026-12-28T09:36:00",
          "updatedAt": "2026-12-28T09:37:00",
          "expiresAt": "2026-12-28T21:36:00",
          "dispatchKind": "handoff",
          "groupBotId": "gbot_wg_24h"
        }
        """#

        var capturedCreateBody: [String: Any]?
        let api = makeClient { req in
            let fullPath = (req.url?.path ?? "") + (req.url?.query.map { "?\($0)" } ?? "")
            seenPaths.append("\(req.httpMethod ?? "") \(fullPath)")
            if req.httpMethod == "GET", req.url?.path == "/api/orca/targets" {
                return (200, self.envelope(targetsJSON))
            }
            if req.httpMethod == "POST", req.url?.path == "/api/orca/dispatches" {
                var body = req.httpBody ?? Data()
                if body.isEmpty, let stream = req.httpBodyStream {
                    stream.open()
                    defer { stream.close() }
                    var buffer = [UInt8](repeating: 0, count: 4096)
                    while true {
                        let count = stream.read(&buffer, maxLength: buffer.count)
                        if count <= 0 { break }
                        body.append(buffer, count: count)
                    }
                }
                if let obj = try? JSONSerialization.jsonObject(with: body) as? [String: Any] {
                    capturedCreateBody = obj
                }
                return (200, self.envelope(sharedDispatchJSON))
            }
            if req.httpMethod == "GET", req.url?.path == "/api/orca/dispatches/disp_shared_99" {
                return (200, self.envelope(cancelledDispatchJSON))
            }
            if req.httpMethod == "POST", req.url?.path == "/api/orca/dispatches/disp_shared_99/cancel" {
                return (200, self.envelope(cancelledDispatchJSON))
            }
            if req.httpMethod == "GET", req.url?.path == "/api/conversations/r_main/conversions" {
                return (200, self.envelope("[]"))
            }
            return (404, self.envelope("null", code: 40400))
        }
        let space = Workspace(profile: demoProfile, api: api, root: root, network: net)
        let loaded = try await space.loadOrcaTargets(roomId: "r_main")
        #expect(seenPaths.contains("GET /api/orca/targets?roomId=r_main"))
        #expect(loaded.nodes.count == 1)
        #expect(loaded.sharedTargets.count == 1)
        #expect(space.orcaSharedTargets.first?.groupBotId == "gbot_wg_24h")

        let sharedTarget = try #require(loaded.sharedTargets.first)
        let req = CreateOrcaDispatchRequest.shared(
            clientRequestId: "ios_shared_0001",
            target: sharedTarget,
            mode: .home,
            roomId: "r_main",
            seqs: [3],
            includeQuotes: true,
            selectedAttachments: [],
            instruction: "请帮忙跟进"
        )
        let created = try await space.dispatchToOrca(req)
        #expect(created.dispatch.id == "disp_shared_99")
        #expect(created.dispatch.targetNodeId == nil)
        #expect(created.dispatch.isSharedDispatch)
        #expect(capturedCreateBody?["groupBotId"] as? String == "gbot_wg_24h")
        #expect(capturedCreateBody?["targetNodeId"] == nil)

        let cancelled = try await space.cancelOrcaDispatch(id: "disp_shared_99", in: "r_main")
        #expect(cancelled.status == "cancelled")
        let detail = try await api.orcaDispatch(id: "disp_shared_99")
        #expect(detail.status == "cancelled")
        #expect(detail.targetNodeId == nil)

        // 2. 旧服务端 /api/orca/targets 返回 404 时，优雅降级回退到 /api/orca/nodes 且 sharedTargets 为空
        var fallbackCalls: [String] = []
        let legacyNodesJSON = #"""
        {
          "serverNow": "2026-12-28T09:40:00",
          "nodes": [
            {
              "deviceId": "mac_legacy_1",
              "deviceLabel": "Legacy-Mac",
              "platform": "macos",
              "appVersion": "1.1.0",
              "orcaInstalled": true,
              "orcaRunning": true,
              "onlineState": "online",
              "lastSeenAt": "2026-12-28T09:39:50",
              "bots": [
                {"id": "bot_legacy", "name": "旧版助手", "agent": "antigravity", "paused": false, "specialty": "", "hasHomeChat": true}
              ]
            }
          ]
        }
        """#
        let legacyApi = makeClient { req in
            fallbackCalls.append("\(req.httpMethod ?? "") \(req.url?.path ?? "")")
            if req.url?.path == "/api/orca/targets" {
                return (404, self.envelope("null", code: 40400))
            }
            if req.url?.path == "/api/orca/nodes" {
                return (200, self.envelope(legacyNodesJSON))
            }
            return (404, self.envelope("null", code: 40400))
        }
        let fallbackResult = try await legacyApi.orcaTargets(roomId: "r_main")
        #expect(fallbackCalls == ["GET /api/orca/targets", "GET /api/orca/nodes"])
        #expect(fallbackResult.nodes.count == 1)
        #expect(fallbackResult.nodes.first?.deviceId == "mac_legacy_1")
        #expect(fallbackResult.sharedTargets.isEmpty)
    }

    @MainActor @Test func peerConversionsDisplayAllKindsChunkBy60AndPublishUpdatesWithoutCache() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let net = NetworkMonitor(initialOnline: true)
        var requestedSeqCounts: [Int] = []
        var failConversions = false
        let peerBatchJSON = #"""
        [
          {"id":"p-todo","seq":10,"kind":"todo","status":"active","creatorId":"peer","creatorName":"娃弟","mine":false,"accessible":false},
          {"id":"p-task","seq":10,"kind":"task","status":"active","creatorId":"peer","creatorName":"娃弟","mine":false,"accessible":true,"targetId":"t-shared","targetTitle":"共享任务","targetStatus":"进行中","targetRoute":"/projects/p1?task=t-shared"},
          {"id":"p-note","seq":10,"kind":"note","status":"active","creatorId":"peer","creatorName":"娃弟","mine":false,"accessible":false},
          {"id":"p-orca","seq":10,"kind":"orca","status":"succeeded","creatorId":"peer","creatorName":"娃弟","mine":false,"accessible":false,"meta":{"label":"task-helper"}}
        ]
        """#
        let api = makeClient { req in
            if req.httpMethod == "GET", let url = req.url, url.path.hasSuffix("/conversions") {
                if failConversions {
                    return (500, self.envelope("null"))
                }
                let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
                let seqsParam = components?.queryItems?.first(where: { $0.name == "seqs" })?.value ?? ""
                let seqs = seqsParam.split(separator: ",").filter { !$0.isEmpty }
                requestedSeqCounts.append(seqs.count)
                return (200, self.envelope(seqs.contains("10") ? peerBatchJSON : "[]"))
            }
            return (200, self.envelope("null"))
        }
        let space = Workspace(profile: demoProfile, api: api, root: root, network: net)

        // 1. 超过 60 条 seq 必须自动分片，每片 <= 60。
        let manySeqs = Array(1...125) + [10]
        let chunked = try await space.api.conversions(in: "r-new", seqs: manySeqs)
        #expect(requestedSeqCounts == [60, 60, 5])
        #expect(chunked.map(\.kind) == [.todo, .task, .note, .orca])

        // 2. 成员 B 无须过滤 mine，即可展示他人创建的全部 4 类标识。
        let merged = space.effectiveConversions(in: "r-new", seq: 10, server: chunked)
        #expect(merged.map(\.id) == ["p-todo", "p-task", "p-note", "p-orca"])

        // 3. 即使尚无 cachedTimeline，handleConversationEvent 仍发布 lastConversionUpdate（items 非 nil）。
        let initialTick = space.conversionEventTick
        await space.handleConversationEvent(APIClient.ConversationEvent(roomId: "r-new", seqs: [10]))
        #expect(space.conversionEventTick == initialTick + 1)
        #expect(space.lastConversionUpdate?.roomId == "r-new")
        #expect(space.lastConversionUpdate?.seqs == [10])
        #expect(space.lastConversionUpdate?.items?.count == 4)

        // 4. 事件回读失败时发出 items == nil 的更新信号，通知视图清理 ETag 并重试刷新。
        failConversions = true
        await space.handleConversationEvent(APIClient.ConversationEvent(roomId: "r-new", seqs: [10]))
        #expect(space.conversionEventTick == initialTick + 2)
        #expect(space.lastConversionUpdate?.roomId == "r-new")
        #expect(space.lastConversionUpdate?.items == nil)
    }

    @MainActor @Test func collectMessagesToNoteAndTodoOnlineAndOfflineCoverAllSelectedSeqs() async throws {
        func readBody(_ req: URLRequest) -> Data {
            if let body = req.httpBody, !body.isEmpty { return body }
            guard let stream = req.httpBodyStream else { return Data() }
            stream.open()
            defer { stream.close() }
            var data = Data()
            var buf = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let count = stream.read(&buf, maxLength: buf.count)
                if count <= 0 { break }
                data.append(buf, count: count)
            }
            return data
        }

        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let net = NetworkMonitor(initialOnline: true)
        var capturedNoteSourceSeqs: [Int]?
        var capturedNoteMarkdown = ""
        var capturedTodoDesc = ""
        var materializeTargets: [String] = []
        var batchCalls: [(kind: String, seqs: [Int], targetId: String)] = []

        let api = makeClient { req in
            let path = req.url?.path ?? ""
            let body = readBody(req)
            let obj = (try? JSONSerialization.jsonObject(with: body) as? [String: Any]) ?? [:]
            if req.httpMethod == "POST", path == "/api/conversations/chat/images/materialize" {
                let target = obj["target"] as? String ?? ""
                materializeTargets.append(target)
                let refs = (obj["attachments"] as? [[String: Any]]) ?? []
                let items = refs.map { ref -> [String: Any] in
                    let seq = ref["seq"] as! Int
                    let idx = ref["idx"] as! Int
                    return ["seq": seq, "idx": idx, "id": "\(target)_\(seq)", "url": "/api/images/\(target)_\(seq)/raw"]
                }
                let data = try! JSONSerialization.data(withJSONObject: ["code": 0, "data": items])
                return (200, data)
            }
            if req.httpMethod == "PUT", path.hasPrefix("/api/docs/notes/") {
                let id = String(path.dropFirst("/api/docs/notes/".count))
                let content = obj["content"] as? [String: Any]
                let markdown = content?["markdown"] as? String ?? ""
                capturedNoteMarkdown = markdown
                if let source = obj["sourceConversation"] as? [String: Any] {
                    capturedNoteSourceSeqs = source["seqs"] as? [Int]
                }
                let resp: [String: Any] = [
                    "code": 0,
                    "data": [
                        "id": id,
                        "kbId": "kb-notes",
                        "folderId": "kb-notes-f",
                        "title": obj["title"] as? String ?? "",
                        "author": "demo",
                        "rev": 1,
                        "content": ["version": 1, "markdown": markdown],
                    ],
                ]
                return (200, try! JSONSerialization.data(withJSONObject: resp))
            }
            if req.httpMethod == "PUT", path.contains("/operations/") {
                let parts = path.split(separator: "/")
                let taskId = String(parts[2])
                let task = obj["task"] as? [String: Any] ?? [:]
                capturedTodoDesc = task["desc"] as? String ?? ""
                let resp: [String: Any] = [
                    "code": 0,
                    "data": [
                        "id": taskId,
                        "title": task["title"] as? String ?? "",
                        "desc": capturedTodoDesc,
                        "status": "待办",
                        "owner": "demo",
                        "editVersion": "v1",
                    ],
                ]
                return (200, try! JSONSerialization.data(withJSONObject: resp))
            }
            if req.httpMethod == "POST", path == "/api/conversations/chat/conversions/batch" {
                let seqs = obj["seqs"] as? [Int] ?? []
                let kind = obj["kind"] as? String ?? ""
                let targetId = obj["targetId"] as? String ?? ""
                batchCalls.append((kind: kind, seqs: seqs, targetId: targetId))
                let items = seqs.map { seq -> [String: Any] in
                    [
                        "id": "\(kind)-\(seq)",
                        "seq": seq,
                        "kind": kind,
                        "status": "active",
                        "creatorId": "demo",
                        "creatorName": "阿林",
                        "mine": true,
                        "accessible": true,
                        "targetId": targetId,
                        "targetTitle": "合并项",
                    ]
                }
                return (200, try! JSONSerialization.data(withJSONObject: ["code": 0, "data": items]))
            }
            return (200, self.envelope("null"))
        }

        let space = Workspace(profile: demoProfile, api: api, root: root, network: net)
        let messages = [
            Message(seq: 12, senderId: "peer", author: "小雨", body: "第三条说明", createdAt: "2026-12-20T09:02:00", fileName: "spec.pdf", mediaType: "application/pdf", recalled: false, revision: 0),
            Message(seq: 10, senderId: "peer", author: "小雨", body: "第一条长文\n第二行", createdAt: "2026-12-20T09:00:00", fileName: "shot.png", mediaType: "image/png", recalled: false, revision: 0),
            Message(seq: 11, senderId: "demo", author: "阿林", body: "", createdAt: "2026-12-20T09:01:00", fileName: "image.png", mediaType: "image/png", recalled: false, revision: 0),
        ]
        var timeline = Timeline()
        timeline.merge(MessagePage(reactions: [], messages: messages, attachments: [], conversions: []))
        space.storeTimeline(timeline, in: "chat")

        // 1) 在线多选合并转 1 条小记
        let noteMsg = try await space.collectMessagesToNote(messages, in: "chat", roomTitle: "小雨")
        #expect(noteMsg == "已合并 3 条消息并存为 1 条小记")
        #expect(capturedNoteSourceSeqs == [10, 11, 12])
        #expect(capturedNoteMarkdown.contains("![shot.png](/api/images/note_10/raw)"))
        #expect(capturedNoteMarkdown.contains("![image.png](/api/images/note_11/raw)"))
        #expect(capturedNoteMarkdown.contains("[附件 · spec.pdf](/api/conversations/chat/files/12)"))
        for seq in [10, 11, 12] {
            #expect(space.cachedTimeline("chat")?.conversions[seq]?.contains(where: { $0.kind == .note }) == true)
        }

        // 2) 在线多选合并转 1 条任务
        let todoMsg = try await space.collectMessagesToTodo(messages, in: "chat", roomTitle: "小雨")
        #expect(todoMsg == "已合并 3 条消息并创建 1 条任务")
        #expect(capturedTodoDesc.contains("![shot.png](/api/images/todo_10/raw)"))
        #expect(capturedTodoDesc.contains("![image.png](/api/images/todo_11/raw)"))
        #expect(capturedTodoDesc.contains("[附件 · spec.pdf](/api/conversations/chat/files/12)"))
        #expect(materializeTargets == ["note", "todo"])
        #expect(batchCalls.count == 2)
        #expect(batchCalls[0].kind == "note" && batchCalls[0].seqs == [10, 11, 12])
        #expect(batchCalls[1].kind == "todo" && batchCalls[1].seqs == [10, 11, 12])
        for seq in [10, 11, 12] {
            #expect(space.cachedTimeline("chat")?.conversions[seq]?.contains(where: { $0.kind == .todo }) == true)
        }

        // 3) 离线纯文字多选转小记和任务：所有选中 seq 立即乐观展示标识，重连后批量补报
        net.setOnline(false)
        let offlineMsgs = [
            Message(seq: 20, senderId: "peer", author: "小雨", body: "离线长文一", createdAt: "2026-12-20T10:00:00", recalled: false, revision: 0),
            Message(seq: 21, senderId: "demo", author: "阿林", body: "离线长文二", createdAt: "2026-12-20T10:01:00", recalled: false, revision: 0),
        ]
        let offNoteMsg = try await space.collectMessagesToNote(offlineMsgs, in: "chat", roomTitle: "小雨")
        let offTodoMsg = try await space.collectMessagesToTodo(offlineMsgs, in: "chat", roomTitle: "小雨")
        #expect(offNoteMsg.contains("已保存本机小记（2 条消息）"))
        #expect(offTodoMsg.contains("已保存本机待办（2 条消息）"))
        for seq in [20, 21] {
            let eff = space.effectiveConversions(in: "chat", seq: seq, server: [])
            #expect(eff.contains(where: { $0.kind == .note }))
            #expect(eff.contains(where: { $0.kind == .todo }))
        }
        batchCalls.removeAll()
        net.setOnline(true)
        await space.syncPendingOps()
        #expect(batchCalls.contains(where: { $0.kind == "note" && $0.seqs == [20, 21] }))
        #expect(batchCalls.contains(where: { $0.kind == "todo" && $0.seqs == [20, 21] }))
    }

    /// 单条聊天转小记不再弹 NoteEditor：直接创建并带 sourceConversation；
    /// 失败后重试沿用同一 noteId，成功后再次转小记才使用新 id。
    @MainActor @Test func chatSingleNoteCreatesDirectlyAndRetriesWithSameNoteId() async throws {
        func readBody(_ req: URLRequest) -> Data {
            if let body = req.httpBody, !body.isEmpty { return body }
            guard let stream = req.httpBodyStream else { return Data() }
            stream.open()
            defer { stream.close() }
            var data = Data()
            var buf = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let count = stream.read(&buf, maxLength: buf.count)
                if count <= 0 { break }
                data.append(buf, count: count)
            }
            return data
        }

        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let net = NetworkMonitor(initialOnline: true)
        var putIds: [String] = []
        var putSourceSeqs: [[Int]] = []
        var failNext = true

        let api = makeClient { req in
            let path = req.url?.path ?? ""
            if req.httpMethod == "PUT", path.hasPrefix("/api/docs/notes/") {
                let id = String(path.dropFirst("/api/docs/notes/".count))
                putIds.append(id)
                if failNext {
                    failNext = false
                    return (500, self.envelope("null", code: 50000, message: "服务暂时不可用"))
                }
                let obj = (try? JSONSerialization.jsonObject(with: readBody(req)) as? [String: Any]) ?? [:]
                if let source = obj["sourceConversation"] as? [String: Any] {
                    putSourceSeqs.append(source["seqs"] as? [Int] ?? [])
                }
                let markdown = (obj["content"] as? [String: Any])?["markdown"] as? String ?? ""
                let resp: [String: Any] = [
                    "code": 0,
                    "data": [
                        "id": id,
                        "kbId": "kb-notes",
                        "folderId": "kb-notes-f",
                        "title": obj["title"] as? String ?? "",
                        "author": "demo",
                        "rev": 1,
                        "content": ["version": 1, "markdown": markdown],
                    ],
                ]
                return (200, try! JSONSerialization.data(withJSONObject: resp))
            }
            return (200, self.envelope("[]"))
        }

        let space = Workspace(profile: demoProfile, api: api, root: root, network: net)
        let message = Message(seq: 31, senderId: "peer", author: "小雨", body: "下午两点河边见", createdAt: "2026-12-22T09:00:00", recalled: false, revision: 0)
        var timeline = Timeline()
        timeline.merge(MessagePage(reactions: [], messages: [message], attachments: [], conversions: []))
        space.storeTimeline(timeline, in: "chat")

        // 第一次失败：抛出可重试错误，不落地小记
        do {
            _ = try await space.collectMessagesToNote([message], in: "chat", roomTitle: "小雨")
            Issue.record("首次服务端失败应抛出错误")
        } catch {
            #expect(!error.localizedDescription.isEmpty)
        }
        // 重试：直接成功，toast 文案与多选一致，并沿用同一 noteId、携带 sourceConversation
        let retryMsg = try await space.collectMessagesToNote([message], in: "chat", roomTitle: "小雨")
        #expect(retryMsg == "已存为小记")
        #expect(putIds.count == 2)
        #expect(Set(putIds).count == 1)
        #expect(putSourceSeqs == [[31]])

        // 成功后再次转小记（菜单为「再次转小记」）使用新的 noteId
        let again = try await space.collectMessagesToNote([message], in: "chat", roomTitle: "小雨")
        #expect(again == "已存为小记")
        #expect(putIds.count == 3)
        #expect(putIds[2] != putIds[0])
    }

    @MainActor @Test func deleteNoteCoversLocalUnsyncedOfflineGuard404IdempotentAndRollback() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }

        // 1. Pure local unsynced note -> deletes locally with zero network requests & cleans conversion ref.
        var networkHits = 0
        let net = NetworkMonitor(initialOnline: false)
        let spyAPI = makeClient { req in
            networkHits += 1
            return (200, self.envelope("null"))
        }
        let space = Workspace(profile: demoProfile, api: spyAPI, root: root, network: net)
        let localDraft = NoteDraft(text: "离线新建小记", sourceRoom: "chat", sourceSeq: 9)
        let (unsyncedNote, synced) = try await space.saveNoteLocalFirst(localDraft)
        #expect(!synced)
        #expect(space.isUnsyncedLocalNote(unsyncedNote))
        #expect(space.notes.contains { $0.id == unsyncedNote.id })
        #expect(space.conversion(in: "chat", seq: 9).noteId == unsyncedNote.id)

        let localDeleteMsg = try await space.deleteNote(unsyncedNote)
        #expect(localDeleteMsg == "已删除未同步小记")
        #expect(networkHits == 0)
        #expect(space.notes.allSatisfy { $0.id != unsyncedNote.id })
        #expect(space.pendingSyncOps.allSatisfy { $0.id != "note:" + unsyncedNote.id })
        #expect(space.conversion(in: "chat", seq: 9).noteId == nil)

        // 2. Synced server note while offline -> throws offline guard and preserves cache.
        let syncedNote = Note(
            id: "srv1", title: "云端小记", author: "demo",
            updated: "2026-12-28T08:00:00", created: "2026-12-28T08:00:00",
            kbId: "kb-notes", rev: 2, tags: ["工作"],
            content: Note.Content(markdown: "重要正文", document: nil),
            blocks: [Note.Block(p: "重要正文")], bodyLoaded: true
        )
        space.accept(syncedNote)
        space.markConvertedToNote(room: "chat", seq: 10, noteId: syncedNote.id)
        try space.drafts.store(NoteDraft.editing(syncedNote))
        space.refreshDrafts()
        #expect(!space.isUnsyncedLocalNote(syncedNote))

        await #expect(throws: APIError.server("当前离线，联网后才能移入回收站")) {
            _ = try await space.deleteNote(syncedNote)
        }
        #expect(space.notes.contains { $0.id == syncedNote.id })

        // 3. Server non-404 error (e.g. 400 nested children) -> full rollback restores notes, pending op & cache.
        net.setOnline(true)
        let failingAPI = makeClient { req in
            if req.httpMethod == "DELETE", req.url?.path == "/api/docs/srv1" {
                return (400, self.envelope("null", code: 40000, message: "该文档下存在子文档，无法删除"))
            }
            return (200, self.envelope("null"))
        }
        let rollbackSpace = Workspace(profile: demoProfile, api: failingAPI, root: root, network: net)
        #expect(rollbackSpace.notes.contains { $0.id == syncedNote.id })
        await #expect(throws: APIError.server("该文档下存在子文档，无法删除")) {
            _ = try await rollbackSpace.deleteNote(syncedNote)
        }
        #expect(rollbackSpace.notes.contains { $0.id == syncedNote.id })
        #expect(rollbackSpace.drafts.cachedNotes()?.contains { $0.id == syncedNote.id } == true)

        // 4. Server 404 -> treated as idempotent success, clears local cache, draft & conversion ref.
        let notFoundAPI = makeClient { req in
            if req.httpMethod == "DELETE", req.url?.path == "/api/docs/srv1" {
                return (404, self.envelope("null", code: 40400, message: "文档不存在或无权访问"))
            }
            return (200, self.envelope("null"))
        }
        let idempotentSpace = Workspace(profile: demoProfile, api: notFoundAPI, root: root, network: net)
        let msg404 = try await idempotentSpace.deleteNote(syncedNote)
        #expect(msg404.contains("回收站"))
        #expect(idempotentSpace.notes.allSatisfy { $0.id != syncedNote.id })
        #expect(idempotentSpace.drafts.cachedNotes()?.allSatisfy { $0.id != syncedNote.id } == true)
        #expect(idempotentSpace.localNotes.allSatisfy { $0.id != syncedNote.id })
        #expect(idempotentSpace.conversion(in: "chat", seq: 10).noteId == nil)
    }

    @Test func patch409IdempotentRecoveryAcceptsServerDerivedTitle() async throws {
        var sawPatch = false
        let api = makeClient { req in
            if req.httpMethod == "PATCH", req.url?.path == "/api/docs/n-derive" {
                sawPatch = true
                return (409, self.envelope("null", code: 409, message: "conflict"))
            }
            if req.httpMethod == "GET", req.url?.path == "/api/docs/n-derive" {
                let doc = #"{"id":"n-derive","title":"更新后的正文首行","author":"demo","kbId":"kb-notes","rev":3,"tags":["测试"],"content":{"markdown":"更新后的正文首行\n补充说明"}}"#
                return (200, self.envelope(doc))
            }
            return (404, self.envelope("null", code: 404, message: "not found"))
        }
        let draft = NoteDraft(id: "n-derive", title: "", text: "更新后的正文首行\n补充说明", labels: "测试", revision: 2)
        let saved = try await api.save(draft)
        #expect(sawPatch)
        #expect(saved.rev == 3)
        #expect(saved.title == "更新后的正文首行")
    }
}
#endif
