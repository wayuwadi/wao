#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

private final class UxFixesStubURLProtocol: URLProtocol {
    nonisolated(unsafe) static var handler: ((URLRequest) throws -> (Int, [String: String], Data))?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        guard let handler = Self.handler else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        do {
            let (status, headers, data) = try handler(request)
            let response = HTTPURLResponse(
                url: request.url!,
                statusCode: status,
                httpVersion: nil,
                headerFields: headers
            )!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }
}

@Suite(.serialized) struct IOSUxThreeFixesTests {
    private var demoProfile: AuthSession {
        AuthSession(
            accountId: "ux-three-fixes",
            member: Member(id: "demo", name: "阿林", initial: "林", color: "#4358d6", role: "成员")
        )
    }

    private func makeClient(
        handler: @escaping (URLRequest) throws -> (Int, [String: String], Data)
    ) -> APIClient {
        let config = URLSessionConfiguration.ephemeral
        UxFixesStubURLProtocol.handler = handler
        config.protocolClasses = [UxFixesStubURLProtocol.self]
        return APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))
    }

    private func envelope(_ data: String, code: Int = 0, message: String = "ok") -> Data {
        Data(#"{"code":\#(code),"message":"\#(message)","data":\#(data)}"#.utf8)
    }

    private func tempRoot() -> URL {
        URL.temporaryDirectory.appending(path: "wao-ux-fixes-" + String.requestID)
    }

    // MARK: - Fix 1: Chat Unread Badge & Async Image Bottom Tracking

    @Test func asyncImageExpansionWhileAtBottomKeepsAtEndAndRequestsAutoFollow() {
        // Initial geometry anchored at bottom with placeholder image (height 112).
        let beforeImage = ConversationTimelineLayout.ScrollViewportMetrics(
            viewportMaxY: 600,
            contentHeight: 612
        )
        // Async image finishes decoding and expands bubble height by +128pt without user scrolling up.
        let afterImage = ConversationTimelineLayout.ScrollViewportMetrics(
            viewportMaxY: 600,
            contentHeight: 740
        )

        let update = ConversationTimelineLayout.evaluateBottomScroll(
            previous: beforeImage,
            current: afterImage,
            wasAtEnd: true,
            allowAutoFollow: true
        )
        #expect(update.atEnd)
        #expect(update.shouldAutoScrollToBottom)
        #expect(!ConversationTimelineLayout.shouldShowJumpToBottom(
            atEnd: update.atEnd,
            ready: true,
            hasMessages: true
        ))

        // Partially clipped tall image at the bottom still counts as visible for read tracking.
        let imageVisible = ConversationTimelineLayout.isLatestMessageVisible(
            viewportMinY: -400,
            viewportMaxY: 160,
            rowHeight: 220
        )
        #expect(imageVisible)
        #expect(ConversationTimelineLayout.canMarkLatestRead(
            atEnd: false,
            latestMessageVisible: imageVisible,
            isJumpingToHistory: false
        ))
    }

    @Test func scrollingUpIntoHistoryDoesNotMarkUnseenMessagesAsRead() {
        let atBottom = ConversationTimelineLayout.ScrollViewportMetrics(
            viewportMaxY: 740,
            contentHeight: 740
        )
        // User scrolls upward into earlier history: viewportMaxY decreases while contentHeight is unchanged.
        let scrolledUp = ConversationTimelineLayout.ScrollViewportMetrics(
            viewportMaxY: 260,
            contentHeight: 740
        )
        let scrollUpdate = ConversationTimelineLayout.evaluateBottomScroll(
            previous: atBottom,
            current: scrolledUp,
            wasAtEnd: true,
            allowAutoFollow: true
        )
        #expect(!scrollUpdate.atEnd)
        #expect(!scrollUpdate.shouldAutoScrollToBottom)

        // While already scrolled up, even if content grows (e.g. new incoming message), do NOT auto-follow.
        let newMessageArrivedWhileScrolledUp = ConversationTimelineLayout.ScrollViewportMetrics(
            viewportMaxY: 260,
            contentHeight: 860
        )
        let arrivalUpdate = ConversationTimelineLayout.evaluateBottomScroll(
            previous: scrolledUp,
            current: newMessageArrivedWhileScrolledUp,
            wasAtEnd: false,
            allowAutoFollow: true
        )
        #expect(!arrivalUpdate.atEnd)
        #expect(!arrivalUpdate.shouldAutoScrollToBottom)

        // Latest message sits far below the visible viewport -> must NOT mark read.
        let latestVisible = ConversationTimelineLayout.isLatestMessageVisible(
            viewportMinY: -700,
            viewportMaxY: -220,
            rowHeight: 120
        )
        #expect(!latestVisible)
        #expect(!ConversationTimelineLayout.canMarkLatestRead(
            atEnd: false,
            latestMessageVisible: latestVisible,
            isJumpingToHistory: false
        ))

        // Jumping to an older searched/referenced message must also block auto markRead.
        #expect(!ConversationTimelineLayout.canMarkLatestRead(
            atEnd: true,
            latestMessageVisible: true,
            isJumpingToHistory: true
        ))
    }

    @MainActor @Test func optimisticMarkReadClearsUnreadAndPreventsStaleInboxBounce() async throws {
        defer { UxFixesStubURLProtocol.handler = nil }
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }

        var readCalls: [String] = []
        var serverMode = "stale"
        let api = makeClient { req in
            let path = req.url?.path ?? ""
            if req.httpMethod == "PUT", path.hasPrefix("/api/conversations/room-wage/read/") {
                readCalls.append(path)
                return (200, ["Content-Type": "application/json"], self.envelope("null"))
            }
            if req.httpMethod == "GET", path == "/api/conversations" {
                let body: String
                switch serverMode {
                case "stale":
                    // Stale snapshot still reporting unread=1, readSeq=99.
                    body = """
                    {"rooms":[{"id":"room-wage","title":"娃哥","updatedAt":"2026-12-31T15:00:00","direct":true,"pinned":false,"muted":false,"unread":1,"lastSeq":100,"readSeq":99,"latestUnreadSeq":100,"preview":"[图片]","manualUnread":false}],"people":[{"roomId":"room-wage","memberId":"peer","name":"娃哥","joinedSeq":0,"readSeq":99}]}
                    """
                case "newer":
                    // Server still behind on readSeq=99, but a brand new message seq=101 arrived!
                    body = """
                    {"rooms":[{"id":"room-wage","title":"娃哥","updatedAt":"2026-12-31T15:02:00","direct":true,"pinned":false,"muted":false,"unread":2,"lastSeq":101,"readSeq":99,"latestUnreadSeq":101,"preview":"新消息","manualUnread":false}],"people":[{"roomId":"room-wage","memberId":"peer","name":"娃哥","joinedSeq":0,"readSeq":99}]}
                    """
                default:
                    // Converged server snapshot reflecting readSeq=100, unread=0.
                    body = """
                    {"rooms":[{"id":"room-wage","title":"娃哥","updatedAt":"2026-12-31T15:00:00","direct":true,"pinned":false,"muted":false,"unread":0,"lastSeq":100,"readSeq":100,"preview":"[图片]","manualUnread":false}],"people":[{"roomId":"room-wage","memberId":"peer","name":"娃哥","joinedSeq":0,"readSeq":99}]}
                    """
                }
                return (200, ["Content-Type": "application/json", "ETag": "\"etag-\(serverMode)\""], self.envelope(body))
            }
            return (404, ["Content-Type": "application/json"], self.envelope("null", code: 404, message: "not found"))
        }

        let space = Workspace(profile: demoProfile, api: api, root: root, network: NetworkMonitor(initialOnline: true))
        await space.refreshInbox()
        #expect(space.room(id: "room-wage")?.unread == 1)
        #expect(space.inbox.badge == 1)

        // Trigger read through seq 100 while server still returns stale inbox snapshot.
        let revisionBefore = space.inboxRevision
        let ok = await space.markRoomReadAndWait("room-wage", through: 100)
        #expect(ok)
        #expect(readCalls == ["/api/conversations/room-wage/read/100"])
        #expect(space.inboxRevision > revisionBefore)
        #expect(space.room(id: "room-wage")?.unread == 0)
        #expect(space.room(id: "room-wage")?.readSeq == 100)
        #expect(space.inbox.badge == 0)

        // Another stale poll arriving out-of-order MUST NOT bounce unread back to 1.
        await space.refreshInbox()
        #expect(space.room(id: "room-wage")?.unread == 0)
        #expect(space.inbox.badge == 0)

        // A genuinely newer message (seq 101 > read floor 100) MUST still surface unread=1.
        serverMode = "newer"
        await space.refreshInbox()
        #expect(space.room(id: "room-wage")?.lastSeq == 101)
        #expect(space.room(id: "room-wage")?.unread == 1)
        #expect(space.inbox.badge == 1)

        // Once server converges to readSeq=100, unread=0, guard prunes cleanly.
        serverMode = "converged"
        await space.refreshInbox()
        #expect(space.room(id: "room-wage")?.unread == 0)
        #expect(space.inbox.badge == 0)
    }

    @Test func manualUnreadRoomProducesReadTargetEvenWhenLastReadMatchesSeq() {
        let room = Room(
            id: "r1", title: "娃哥", updatedAt: "2026-12-31T15:00:00",
            direct: true, pinned: false, muted: false,
            unread: 0, lastSeq: 100, readSeq: 100,
            joinedSeq: 0, latestUnreadSeq: nil, preview: "hi",
            manualUnread: true, avatarVersion: nil
        )
        #expect(ConversationTimelineLayout.readTargetSeq(latestSeq: 100, lastReadSeq: 100, room: room) == 100)
        let cleared = room.markingRead(through: 100)
        #expect(cleared.unread == 0)
        #expect(cleared.manualUnread == false)
    }

    @Test func latestVisibleSeqDoesNotMarkNewlyArrivedOffscreenMessageAsRead() {
        // User scrolled up slightly (atEnd == false), but seq 100 is still partially visible.
        var latestVisibleSeq: Int? = nil
        latestVisibleSeq = ConversationTimelineLayout.updatedLatestVisibleSeq(
            current: latestVisibleSeq,
            messageSeq: 100,
            isVisible: true
        )
        #expect(latestVisibleSeq == 100)

        // New message seq 101 arrives off-screen before layout updates -> latestVisibleSeq is still 100 != 101.
        let latestArrivedSeq = 101
        let canMarkBefore101Visible = ConversationTimelineLayout.canMarkLatestRead(
            atEnd: false,
            latestMessageVisible: latestVisibleSeq == latestArrivedSeq,
            isJumpingToHistory: false
        )
        #expect(!canMarkBefore101Visible)

        // Once user scrolls down and seq 101 actually enters viewport, latestVisibleSeq becomes 101.
        latestVisibleSeq = ConversationTimelineLayout.updatedLatestVisibleSeq(
            current: latestVisibleSeq,
            messageSeq: 101,
            isVisible: true
        )
        #expect(latestVisibleSeq == 101)
        #expect(ConversationTimelineLayout.canMarkLatestRead(
            atEnd: false,
            latestMessageVisible: latestVisibleSeq == latestArrivedSeq,
            isJumpingToHistory: false
        ))

        // Leaving viewport clears only the matching seq without clobbering a newer visible seq.
        #expect(ConversationTimelineLayout.updatedLatestVisibleSeq(current: 101, messageSeq: 100, isVisible: false) == 101)
        #expect(ConversationTimelineLayout.updatedLatestVisibleSeq(current: 101, messageSeq: 101, isVisible: false) == nil)
    }

    @MainActor @Test func markRoomReadOfflineNoOpsAndServer500RestoresRealUnread() async throws {
        defer { UxFixesStubURLProtocol.handler = nil }
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }

        var readAttempts = 0
        var shouldFailRead = true
        let api = makeClient { req in
            let path = req.url?.path ?? ""
            if req.httpMethod == "PUT", path == "/api/conversations/room-err/read/50" {
                readAttempts += 1
                if shouldFailRead {
                    return (500, ["Content-Type": "application/json"], self.envelope("null", code: 500, message: "internal error"))
                }
                return (200, ["Content-Type": "application/json"], self.envelope("null"))
            }
            if req.httpMethod == "GET", path == "/api/conversations" {
                let unread = shouldFailRead ? 1 : 0
                let readSeq = shouldFailRead ? 49 : 50
                let body = """
                {"rooms":[{"id":"room-err","title":"娃哥","updatedAt":"2026-12-31T15:05:00","direct":true,"pinned":false,"muted":false,"unread":\(unread),"lastSeq":50,"readSeq":\(readSeq),"latestUnreadSeq":\(shouldFailRead ? "50" : "null"),"preview":"[图片]","manualUnread":false}],"people":[{"roomId":"room-err","memberId":"peer","name":"娃哥","joinedSeq":0,"readSeq":49}]}
                """
                return (200, ["Content-Type": "application/json"], self.envelope(body))
            }
            return (404, ["Content-Type": "application/json"], self.envelope("null", code: 404, message: "not found"))
        }

        let net = NetworkMonitor(initialOnline: true)
        let space = Workspace(profile: demoProfile, api: api, root: root, network: net)
        await space.refreshInbox()
        #expect(space.room(id: "room-err")?.unread == 1)
        #expect(space.inbox.badge == 1)

        // 1) Offline: markRoomRead must NOT zero local unread or persist fake read state.
        net.setOnline(false)
        space.markRoomRead("room-err", through: 50)
        let offlineResult = await space.markRoomReadAndWait("room-err", through: 50)
        #expect(!offlineResult)
        #expect(readAttempts == 0)
        #expect(space.room(id: "room-err")?.unread == 1)
        #expect(space.inbox.badge == 1)
        #expect(space.drafts.cachedInbox()?.rooms.first(where: { $0.id == "room-err" })?.unread == 1)

        // 2) Online HTTP 500: guard clears and refreshes inbox to restore true unread=1.
        net.setOnline(true)
        let failResult = await space.markRoomReadAndWait("room-err", through: 50)
        #expect(!failResult)
        #expect(readAttempts == 1)
        #expect(space.room(id: "room-err")?.unread == 1)
        #expect(space.inbox.badge == 1)

        // 3) Subsequent retry succeeds and clears unread cleanly.
        shouldFailRead = false
        let okResult = await space.markRoomReadAndWait("room-err", through: 50)
        #expect(okResult)
        #expect(readAttempts == 2)
        #expect(space.room(id: "room-err")?.unread == 0)
        #expect(space.inbox.badge == 0)
    }

    @MainActor @Test func workspaceManualUnreadGuardBlocksStaleBounceAndRespectsSubsequentManualUnread() async throws {
        defer { UxFixesStubURLProtocol.handler = nil }
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }

        var serverManualUnread = true
        let api = makeClient { req in
            let path = req.url?.path ?? ""
            if req.httpMethod == "PUT", path == "/api/conversations/room-manual/read/100" {
                return (200, ["Content-Type": "application/json"], self.envelope("null"))
            }
            if req.httpMethod == "GET", path == "/api/conversations" {
                let body = """
                {"rooms":[{"id":"room-manual","title":"娃哥","updatedAt":"2026-12-31T15:00:00","direct":true,"pinned":false,"muted":false,"unread":0,"lastSeq":100,"readSeq":100,"preview":"已读后标未读","manualUnread":\(serverManualUnread ? "true" : "false")}],"people":[{"roomId":"room-manual","memberId":"peer","name":"娃哥","joinedSeq":0,"readSeq":100}]}
                """
                return (200, ["Content-Type": "application/json"], self.envelope(body))
            }
            return (404, ["Content-Type": "application/json"], self.envelope("null", code: 404, message: "not found"))
        }

        let space = Workspace(profile: demoProfile, api: api, root: root, network: NetworkMonitor(initialOnline: true))
        await space.refreshInbox()
        #expect(space.room(id: "room-manual")?.manualUnread == true)

        // Mark read while server inbox still briefly returns stale manualUnread=true.
        let cleared = await space.markRoomReadAndWait("room-manual", through: 100)
        #expect(cleared)
        #expect(space.room(id: "room-manual")?.manualUnread == false)

        // Stale poll immediately after read MUST NOT bounce manualUnread back to true.
        await space.refreshInbox()
        #expect(space.room(id: "room-manual")?.manualUnread == false)

        // Server converges to manualUnread=false -> guard prunes cleanly.
        serverManualUnread = false
        await space.refreshInbox()
        #expect(space.room(id: "room-manual")?.manualUnread == false)

        // Later manualUnread=true from Web/Mac MUST surface immediately.
        serverManualUnread = true
        await space.refreshInbox()
        #expect(space.room(id: "room-manual")?.manualUnread == true)

        // Explicit clearLocalReadGuard immediately removes an active guard.
        _ = await space.markRoomReadAndWait("room-manual", through: 100)
        #expect(space.room(id: "room-manual")?.manualUnread == false)
        space.clearLocalReadGuard(for: "room-manual")
        await space.refreshInbox()
        #expect(space.room(id: "room-manual")?.manualUnread == true)
    }

    // MARK: - Fix 2: Quick Note Drafts Folded into `+` Button

    @MainActor @Test func quickNoteDraftAutoSavesRestoresOnReopenAndClearsOnSaveOrDiscard() async throws {
        defer { UxFixesStubURLProtocol.handler = nil }
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }

        let api = makeClient { req in
            if req.httpMethod == "PUT", let path = req.url?.path, path.hasPrefix("/api/docs/notes/") {
                let id = String(path.dropFirst("/api/docs/notes/".count))
                let noteJSON = """
                {"id":"\(id)","title":"继续记录的想法","author":"demo","updated":"2026-12-31T15:10:00","created":"2026-12-31T15:10:00","kbId":"kb-notes","rev":1,"tags":["思考"],"content":{"markdown":"继续记录的想法"},"blocks":[{"p":"继续记录的想法"}],"bodyLoaded":true}
                """
                return (200, ["Content-Type": "application/json"], self.envelope(noteJSON))
            }
            return (200, ["Content-Type": "application/json"], self.envelope("null"))
        }

        let space = Workspace(profile: demoProfile, api: api, root: root, network: NetworkMonitor(initialOnline: true))
        #expect(!space.hasQuickNoteDraft)
        #expect(space.quickNoteDraft == nil)

        // Opening + with an active tag but no typed text does NOT leave behind a ghost draft.
        let untouched = space.openQuickNoteDraft(defaultTag: "思考")
        #expect(untouched.labels == "思考")
        try space.storeNoteDraft(untouched)
        #expect(!space.hasQuickNoteDraft)

        // Unrelated drafts (existing note edit draft & daily review draft) must NOT hijack the + quick draft.
        let existingEditDraft = NoteDraft(id: "existing-note", title: "旧小记", text: "编辑中", labels: "", revision: 3)
        let dailyReviewDraft = NoteDraft(id: "review-1", title: "今日复盘", text: "复盘内容", labels: "每日总结", revision: nil, reviewDay: "2026-12-31")
        try space.storeNoteDraft(existingEditDraft)
        try space.storeNoteDraft(dailyReviewDraft)
        #expect(!space.hasQuickNoteDraft)

        // Typing content into + auto-saves and persists across relaunch.
        var quick = space.openQuickNoteDraft(defaultTag: "思考")
        quick.text = "半截想法"
        try space.storeNoteDraft(quick)
        #expect(space.hasQuickNoteDraft)
        #expect(space.quickNoteDraft?.id == quick.id)

        // Reopen Workspace (simulating app kill / reopen) -> tapping + restores the exact draft automatically.
        let reopened = Workspace(profile: demoProfile, api: api, root: root, network: NetworkMonitor(initialOnline: true))
        #expect(reopened.hasQuickNoteDraft)
        let restored = reopened.openQuickNoteDraft(defaultTag: "其他标签")
        #expect(restored.id == quick.id)
        #expect(restored.text == "半截想法")
        #expect(restored.labels == "思考")

        // Explicit close -> "放弃草稿" clears the + draft while keeping unrelated drafts intact.
        try reopened.discardNoteDraft(restored)
        #expect(!reopened.hasQuickNoteDraft)
        let freshAfterDiscard = reopened.openQuickNoteDraft()
        #expect(freshAfterDiscard.id != quick.id)
        #expect(freshAfterDiscard.text.isEmpty)
        #expect(reopened.localNotes.contains { $0.id == "existing-note" })
        #expect(reopened.localNotes.contains { $0.id == "review-1" })

        // Saving a draft via "保存" submits the note and clears the + draft cleanly.
        var toSave = reopened.openQuickNoteDraft(defaultTag: "思考")
        toSave.text = "继续记录的想法"
        try reopened.storeNoteDraft(toSave)
        #expect(reopened.hasQuickNoteDraft)
        let (savedNote, synced) = try await reopened.saveNoteLocalFirst(toSave)
        #expect(synced)
        #expect(savedNote.id == toSave.id)
        #expect(!reopened.hasQuickNoteDraft)
        #expect(reopened.openQuickNoteDraft().text.isEmpty)
    }

    // MARK: - Fix 3: Calendar Hides All-Day / Holidays by Default

    @Test func calendarDefaultsToHidingAllDayHolidaysAndRestoresWhenToggledOn() throws {
        // Default preference hides all-day & holidays without triggering active filter badge.
        let defaults = AgendaFilterPreferences()
        #expect(!defaults.showAllDaySection)
        #expect(!defaults.hasActiveFilters)

        // Legacy saved preferences JSON without `showAllDaySection` decodes with `false` while keeping other toggles.
        let legacyJSON = #"{"showPersonal":true,"showTaskExecution":true,"showTaskDeadline":false,"showCompletedTasks":true,"hiddenFeedIDs":["f-old"],"deviceCalendarEnabled":false,"hiddenDeviceCalendarIDs":[]}"#
        let decodedLegacy = try JSONDecoder().decode(AgendaFilterPreferences.self, from: Data(legacyJSON.utf8))
        #expect(!decodedLegacy.showAllDaySection)
        #expect(!decodedLegacy.showTaskDeadline)
        #expect(decodedLegacy.showCompletedTasks)
        #expect(decodedLegacy.hiddenFeedIDs == ["f-old"])

        let feeds = [
            ExternalCalendarFeed(
                id: "amersports", provider: "MAC_EVENTKIT", name: "节假日", color: "#B8860B",
                accountName: "user@amersports.com", enabled: true, sortOrder: 0, hideTitle: false,
                events: [
                    ExternalCalendarEvent(key: "ny1", title: "元旦", start: "2027-01-01T00:00:00", end: "2027-01-02T00:00:00", allDay: true, location: nil, url: nil, busy: nil),
                    ExternalCalendarEvent(key: "m1", title: "FW: AmerBI项目 | 日会", start: "2027-01-01T10:00:00", end: "2027-01-01T10:30:00", allDay: false, location: nil, url: nil, busy: nil)
                ]
            ),
            ExternalCalendarFeed(
                id: "estee", provider: "MAC_EVENTKIT", name: "节假日", color: "#E11D48",
                accountName: "user@hk.estee.com", enabled: true, sortOrder: 1, hideTitle: false,
                events: [
                    ExternalCalendarEvent(key: "ny2", title: "元旦", start: "2027-01-01T00:00:00", end: "2027-01-02T00:00:00", allDay: true, location: nil, url: nil, busy: nil),
                    ExternalCalendarEvent(key: "m2", title: "吃饭休息时间", start: "2027-01-01T11:30:00", end: "2027-01-01T13:30:00", allDay: false, location: nil, url: nil, busy: nil)
                ]
            )
        ]
        let personal = [
            AgendaItem(
                id: "p-allday", revision: 1, part: 0, occurrence: "2027-01-01",
                entry: AgendaEntry(title: "家庭出游", start: "2027-01-01T00:00:00", end: "2027-01-02T00:00:00", allDay: true, frequency: "NONE")
            ),
            AgendaItem(
                id: "p-timed", revision: 1, part: 0, occurrence: "2027-01-01",
                entry: AgendaEntry(title: "周报 + 报工", start: "2027-01-01T13:30:00", end: "2027-01-01T14:00:00", allDay: false, frequency: "NONE")
            )
        ]
        let todos = [
            PhoneTodo(
                id: "t-untimed", title: "全天待办", status: "待办", owner: "demo", project: "",
                due: "2027-01-01", start: nil, startAt: nil, endAt: nil, desc: nil,
                completedAt: nil, workItemType: "task", editVersion: "v1"
            )
        ]

        // Default mode hides all-day holidays, all-day events, and untimed todos; timed events remain intact.
        let defaultSnap = AgendaDayAggregator.build(
            day: "2027-01-01",
            personalItems: personal,
            todos: todos,
            externalFeeds: feeds,
            deviceEvents: [],
            filters: defaults
        )
        #expect(defaultSnap.allDayItems.isEmpty)
        #expect(defaultSnap.timedItems.map(\.title) == ["FW: AmerBI项目 | 日会", "吃饭休息时间", "周报 + 报工"])

        // A day containing ONLY an all-day holiday has no dot when showAllDaySection == false.
        let holidayOnlyFeed = [
            ExternalCalendarFeed(
                id: "only-holiday", provider: "MAC_EVENTKIT", name: "节假日", color: "#B8860B",
                accountName: "holiday", enabled: true, sortOrder: 0, hideTitle: false,
                events: [
                    ExternalCalendarEvent(key: "h-only", title: "元旦", start: "2027-01-02T00:00:00", end: "2027-01-03T00:00:00", allDay: true, location: nil, url: nil, busy: nil)
                ]
            )
        ]
        let activeHidden = AgendaDayAggregator.daysWithActivity(
            days: ["2027-01-01", "2027-01-02"],
            personalByDay: ["2027-01-01": personal],
            todos: [],
            externalFeeds: holidayOnlyFeed,
            deviceEvents: [],
            filters: defaults
        )
        #expect(activeHidden == ["2027-01-01"])

        // Turning showAllDaySection ON restores all-day holidays, personal all-day items, and untimed todos.
        var enabled = defaults
        enabled.showAllDaySection = true
        let enabledSnap = AgendaDayAggregator.build(
            day: "2027-01-01",
            personalItems: personal,
            todos: todos,
            externalFeeds: feeds,
            deviceEvents: [],
            filters: enabled
        )
        #expect(enabledSnap.allDayItems.count == 4)
        #expect(enabledSnap.allDayItems.filter { $0.title == "元旦" }.count == 2)
        #expect(enabledSnap.timedItems.map(\.title) == ["FW: AmerBI项目 | 日会", "吃饭休息时间", "周报 + 报工"])

        let activeShown = AgendaDayAggregator.daysWithActivity(
            days: ["2027-01-01", "2027-01-02"],
            personalByDay: ["2027-01-01": personal],
            todos: [],
            externalFeeds: holidayOnlyFeed,
            deviceEvents: [],
            filters: enabled
        )
        #expect(activeShown == ["2027-01-01", "2027-01-02"])

        // Persistence round-trip in isolated UserDefaults suite.
        let suiteName = "wao.ux.fixes.calendar.\(String.requestID)"
        let suite = try #require(UserDefaults(suiteName: suiteName))
        defer { suite.removePersistentDomain(forName: suiteName) }
        #expect(!AgendaFilterPreferences.load(from: suite).showAllDaySection)
        enabled.save(to: suite)
        #expect(AgendaFilterPreferences.load(from: suite).showAllDaySection)
    }
}
#endif
