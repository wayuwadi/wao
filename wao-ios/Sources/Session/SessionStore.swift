import SwiftUI

enum PollingBackoff {
    static func inboxSeconds(unchangedRounds: Int, onMessagesTab: Bool) -> Double {
        if !onMessagesTab {
            return unchangedRounds >= 2 ? 20 : 12
        }
        switch max(0, unchangedRounds) {
        case 0: return 4
        case 1: return 6
        case 2: return 8
        default: return 12
        }
    }

    static func conversationSeconds(unchangedRounds: Int) -> Double {
        switch max(0, unchangedRounds) {
        case 0: return 4
        case 1: return 6
        default: return 10
        }
    }
}

@MainActor
final class SessionStore: ObservableObject {
    enum State: Equatable { case restoring, signedOut, signedIn(AuthSession) }
    @Published private(set) var state: State = .restoring
    @Published var errorMessage: String?
    @Published private(set) var isSubmitting = false
    @Published private(set) var sessionVerifiedOnline = false
    let network: NetworkMonitor
    private let sessionCache: SessionCache
    private(set) var api: APIClient
    private var didRestore = false
    private var verifying = false

    init(api: APIClient = APIClient(), root: URL = .applicationSupportDirectory, network: NetworkMonitor? = nil) {
        self.api = api
        self.sessionCache = SessionCache(root: root)
        self.network = network ?? NetworkMonitor()
    }

    private func enter(_ profile: AuthSession, verifiedOnline: Bool) async {
        sessionVerifiedOnline = verifiedOnline
        await api.whenExpired { [weak self, weak api] in
            guard let self, let api, self.api === api else { return }
            self.sessionCache.clear()
            self.api = APIClient()
            self.sessionVerifiedOnline = false
            self.state = .signedOut
            self.errorMessage = APIError.unauthorized.localizedDescription
        }
        state = .signedIn(profile)
    }

    private var skipsSessionCache: Bool {
        #if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
        return ProcessInfo.processInfo.arguments.contains("-login")
        #else
        return false
        #endif
    }

    func restore() async {
        guard !didRestore else { return }
        didRestore = true
        if !skipsSessionCache, let cached = sessionCache.load() {
            await enter(cached, verifiedOnline: false)
            if network.isOnline {
                await verifySessionInBackground()
            }
            return
        }
        do {
            let profile: AuthSession = try await api.get("/api/auth/session")
            try? sessionCache.store(profile)
            await enter(profile, verifiedOnline: true)
        } catch {
            if error as? APIError == .unauthorized {
                sessionCache.clear()
            } else {
                errorMessage = error.localizedDescription
            }
            state = .signedOut
        }
    }

    func revalidateIfNeeded() async {
        guard case .signedIn = state, !sessionVerifiedOnline, network.isOnline else { return }
        await verifySessionInBackground()
    }

    private func verifySessionInBackground() async {
        guard !verifying else { return }
        verifying = true
        let currentAPI = api
        defer { verifying = false }
        do {
            let profile: AuthSession = try await currentAPI.get("/api/auth/session")
            guard api === currentAPI else { return }
            try? sessionCache.store(profile)
            sessionVerifiedOnline = true
            if case .signedIn(let existing) = state, existing != profile {
                state = .signedIn(profile)
            }
        } catch APIError.unauthorized {
            guard api === currentAPI else { return }
            sessionCache.clear()
            await currentAPI.invalidate()
            api = APIClient()
            sessionVerifiedOnline = false
            state = .signedOut
            errorMessage = APIError.unauthorized.localizedDescription
        } catch {
            // Keep cached signed-in state during offline / transient errors.
        }
    }

    func login(email: String, password: String) async {
        guard !isSubmitting, !email.trimmed.isEmpty, !password.isEmpty else { return }
        isSubmitting = true
        errorMessage = nil
        defer { isSubmitting = false }
        do {
            let profile: AuthSession = try await api.send("/api/auth/email/login", method: .post,
                body: EmailLoginRequest(email: email.trimmed, password: password))
            try? sessionCache.store(profile)
            await enter(profile, verifiedOnline: true)
        } catch { errorMessage = error.localizedDescription }
    }

    func logout() async {
        guard !isSubmitting else { return }
        isSubmitting = true
        let previous = api
        sessionCache.clear()
        sessionVerifiedOnline = false
        state = .signedOut
        errorMessage = nil
        try? await previous.reportPresenceOffline(reason: "logout")
        _ = try? await previous.send("/api/auth/logout", method: .post, as: EmptyResponse.self)
        await previous.invalidate()
        api = APIClient()
        isSubmitting = false
    }
}

@MainActor
final class Workspace: ObservableObject {
    let api: APIClient
    let me: String
    let meName: String
    let account: String
    let drafts: DraftStore
    let network: NetworkMonitor
    let mediaCache: MediaDiskCache
    @Published var outgoing: [String: [OutgoingMessage]] = [:]
    @Published var outboxError: [String: String] = [:]
    var activeChat: String?
    var sendingRooms: Set<String> = []
    #if os(iOS)
    let avatars: ChatPictures
    let thumbnails: ChatPictures
    #endif
    @Published private(set) var recentEmoji: [ChatEmoji]
    @Published private(set) var quickReactions: [ChatEmoji]
    private var quickReactionState: QuickReactionState

    func rememberEmoji(_ emoji: ChatEmoji) {
        guard emoji.daily != true, recentEmoji.first?.id != emoji.id else { return }
        recentEmoji = ChatEmoji.recent([emoji.key] + recentEmoji.map(\.key))
        try? drafts.storeRecentEmoji(recentEmoji.map(\.key))
    }

    func rememberQuickReaction(_ emoji: ChatEmoji, now: Date = .now) {
        guard emoji.daily != true else { return }
        quickReactionState = QuickReactionEngine.record(
            state: quickReactionState,
            emojiKey: emoji.key,
            now: now.timeIntervalSince1970
        )
        quickReactions = QuickReactionEngine.resolve(state: quickReactionState)
        try? drafts.storeQuickReactionState(quickReactionState)
        rememberEmoji(emoji)
    }

    var selfDisplayName: String {
        let trimmed = meName.trimmed
        return trimmed.isEmpty ? "我" : trimmed
    }

    var myAvatarVersion: Int? {
        inbox.people.first(where: { $0.memberId == me })?.avatarVersion
    }

    func isSelfChatRoom(_ room: Room) -> Bool {
        if room.isSelfChat == true { return true }
        guard room.direct, !room.isLegacyTopic else { return false }
        if let roomPeople = peopleByRoom[room.id], !roomPeople.isEmpty {
            return roomPeople.keys.allSatisfy { $0 == me }
        }
        return false
    }

    var selfChatRoom: Room? {
        inbox.rooms.first(where: { isSelfChatRoom($0) })
    }

    func openSelfChat() async throws -> Conversation {
        if let cached = selfChatRoom {
            if network.isOnline {
                Task { await refreshInbox() }
            }
            return Conversation(id: cached.id, name: selfDisplayName, direct: true)
        }
        guard network.isOnline else {
            throw APIError.server("当前离线，联网后即可开启自我对话空间")
        }
        let roomId = try await api.ensureSelfChat().trimmed
        guard !roomId.isEmpty else {
            throw APIError.invalidResponse
        }
        Task { await refreshInbox() }
        return Conversation(id: roomId, name: selfDisplayName, direct: true)
    }

    struct ChatJumpTarget: Equatable {
        let roomId: String
        let seq: Int
        let token: UUID
        init(roomId: String, seq: Int, token: UUID = UUID()) {
            self.roomId = roomId
            self.seq = seq
            self.token = token
        }
    }

    @Published var banner: MessageAlert?
    @Published var notificationRoom: String?
    @Published var pendingChatJump: ChatJumpTarget?
    @Published var pendingTodoJumpId: String?
    @Published var editingNote = false
    @Published var inbox = Inbox(rooms: [], people: [])
    @Published var notes: [Note] = []
    @Published var inboxError: String?
    @Published var notesError: String?
    @Published var loadedInbox = false
    @Published var loadedNotes = false
    @Published var knowledgeBases: [KnowledgeBase] = []
    @Published var knowledgeDocs: [KnowledgeDoc] = []
    @Published var loadedKnowledge = false
    @Published var knowledgeError: String?
    @Published var voiceRecordingsCache: [VoiceRecordingSummary] = []
    @Published var localNotes: [NoteDraft] = []
    @Published var draftError: String?
    @Published private(set) var inboxRevision = 0
    @Published var todos: [PhoneTodo] = []
    @Published var loadedTodos = false
    @Published var contacts: [Member] = []
    @Published private(set) var agendaRevision = 0
    @Published private(set) var externalFeedsRevision = 0
    let timeAnchors: CalendarTimeAnchorStore
    @Published private(set) var pendingSyncOps: [PendingSyncOp] = []
    @Published private(set) var syncingLocal = false
    @Published private(set) var lastSyncedAt: Date?
    @Published private(set) var messageConversions: [String: [Int: MessageConversion]] = [:]
    @Published var waterReminderCooldownUntil: [String: Date] = [:]
    @Published var meditateReminderCooldownUntil: [String: Date] = [:]
    /// 聊天转小记失败后重试沿用同一 noteId（room + seqs 为键），弱网/超时重试不会重复创建；成功或排入本机队列后清除。
    private var pendingChatNoteIDs: [String: String] = [:]
    struct ConversionUpdate: Equatable {
        let roomId: String
        let seqs: [Int]
        let items: [MessageConversionItem]?
    }
    @Published private(set) var conversionEventTick = 0
    @Published private(set) var lastConversionEvent: APIClient.ConversationEvent?
    @Published private(set) var lastConversionUpdate: ConversionUpdate?
    private var conversionUpdateHistory: [(tick: Int, update: ConversionUpdate)] = []
    @Published private(set) var messageUpdateTick = 0
    @Published private(set) var lastMessageUpdateEvent: APIClient.ConversationEvent?
    @Published private(set) var threadSummaryTick = 0
    @Published private(set) var lastThreadSummaryEvent: ThreadSummaryEvent?
    private var threadSummaryHistory: [(tick: Int, event: ThreadSummaryEvent)] = []
    @Published private(set) var threadMessageTick = 0
    @Published private(set) var lastThreadMessageEvent: ThreadMessageEvent?
    private var threadMessageHistory: [(tick: Int, event: ThreadMessageEvent)] = []
    @Published private(set) var directMediaStates: [String: DirectMediaStateResponse] = [:]
    @Published private(set) var directMediaEventTick = 0
    @Published private(set) var lastDirectMediaEvent: DirectMediaSSEEvent?
    private var directMediaEventHistory: [(tick: Int, event: DirectMediaSSEEvent)] = []
    @Published private(set) var activeDirectCallAlert: DirectMediaGlobalAlert?
    @Published var activeDirectMediaRoomId: String? = nil
    private var visibleChatRoomId: String? = nil
    private var dismissedDirectCallKeys: Set<String> = []
    static let maxOrcaSelectMessages = 60
    @Published private(set) var orcaNodes: [OrcaNode] = []
    @Published private(set) var orcaSharedTargets: [OrcaSharedTarget] = []
    // Memory-only WeRead state; plaintext API keys are never persisted or cached.
    @Published private(set) var weReadBinding: WeReadBindingStatus?
    @Published private(set) var weReadOverview: WeReadOverview?
    @Published private(set) var weReadLoaded = false
    var isWeReadBound: Bool { weReadBinding?.bound == true }
    @Published private(set) var autoEvolveCurrent: AutoEvolveCurrentResponse?
    @Published private(set) var autoEvolveHistory: [AutoEvolveRun] = []
    var autoEvolveCompactBadge: AutoEvolveCompactBadge {
        AutoEvolveCompactBadge.from(active: autoEvolveCurrent?.active)
    }

    private struct LocalReadGuard {
        var seq: Int
        var inFlight: Bool
        var token: Int
        var settledAt: Date?
        var clearingManualUnread: Bool
    }

    private var inboxRequest = 0
    private var inboxEtag: String?
    private var localReadGuards: [String: LocalReadGuard] = [:]
    private var localReadToken = 0
    private var localReadTasks: [String: Task<Void, Never>] = [:]
    var localReadGuardTTL: TimeInterval = 30
    private var notesRequest = 0
    private var todosRequest = 0
    private var lastWarmAt: Date?
    private var peopleByRoom: [String: [String: Inbox.Person]] = [:]
    private var peerByRoom: [String: Inbox.Person] = [:]
    private var timelines: [String: Timeline] = [:]
    private var timelineOrder: [String] = []
    private var persistedSnapshots: [String: Timeline] = [:]
    private var botsByRoom: [String: [ChatBotProfile]] = [:]
    private var serverTodos: [PhoneTodo] = []
    private var serverNotes: [Note] = []
    private var serverAgendaByDay: [String: [AgendaItem]] = [:]
    private var agendaByDay: [String: [AgendaItem]] = [:]
    private var agendaFeeds: [String: CalendarFeed] = [:]
    private var externalFeedsByRange: [String: [ExternalCalendarFeed]] = [:]
    private var persistedInboxRooms: [Room] = []
    private var persistedInboxPeople: [Inbox.Person] = []
    private var presenceVersionByMember: [String: Int64] = [:]
    private let presenceWindowID = UUID()
    private var presencePolicy: PresencePolicy?
    private var pendingPresenceOfflineTask: Task<Void, Never>?
    private var offlineReportedForDeparture = false
    @Published private(set) var typingByRoom: [String: [ActiveTyper]] = [:]
    private var typingExpiryTasks: [String: Task<Void, Never>] = [:]
    var typingNowProvider: () -> Date = { .now }
    var typingLocalSafetyTTL: TimeInterval = TypingConstants.localSafetyTTL
    private lazy var typingReporter: ChatTypingReporter = {
        let client = api
        return ChatTypingReporter(
            nowProvider: { [weak self] in self?.typingNowProvider() ?? .now },
            sendTyping: { roomId, typing in
                try await Self.sendTypingRequest(client: client, roomId: roomId, typing: typing)
            }
        )
    }()

    init(profile: AuthSession, api: APIClient, root: URL = .applicationSupportDirectory, network: NetworkMonitor? = nil) {
        self.api = api
        me = profile.member.id
        meName = profile.member.name
        account = profile.accountId
        drafts = DraftStore(profile: profile, root: root)
        let resolvedNetwork = network ?? NetworkMonitor()
        self.network = resolvedNetwork
        timeAnchors = CalendarTimeAnchorStore(api: api, drafts: drafts, network: resolvedNetwork)
        let disk = MediaDiskCache(directory: drafts.mediaCacheDirectory)
        self.mediaCache = disk
        #if os(iOS)
        avatars = ChatPictures(megabytes: 6, disk: disk, namespace: "avatar")
        thumbnails = ChatPictures(megabytes: 32, disk: disk, namespace: "thumb")
        #endif
        let legacyEmojiKeys = drafts.recentEmojiKeys()
        recentEmoji = ChatEmoji.recent(legacyEmojiKeys)
        let initialQuickState = drafts.quickReactionState()
            ?? QuickReactionEngine.seed(fromLegacyKeys: legacyEmojiKeys, now: Date.now.timeIntervalSince1970)
        quickReactionState = initialQuickState
        quickReactions = QuickReactionEngine.resolve(state: initialQuickState)

        // Restore persisted local sync queue and reset any interrupted .syncing markers.
        var ops = drafts.pendingSyncOps()
        var resetSyncing = false
        for index in ops.indices where ops[index].status == .syncing {
            ops[index].status = .pending
            resetSyncing = true
        }
        pendingSyncOps = ops
        if resetSyncing { try? drafts.storePendingSyncOps(ops) }

        if let cached = drafts.cachedInbox() {
            let sanitized = Self.stripLegacyTopics(from: cached)
            inbox = sanitized.inbox
            persistedInboxRooms = sanitized.inbox.rooms
            persistedInboxPeople = sanitized.inbox.people
            indexPeople(sanitized.inbox.people)
            if sanitized.removedTopics {
                try? drafts.storeCachedInbox(sanitized.inbox)
                let allowed = Set(sanitized.inbox.rooms.map(\.id))
                drafts.pruneCachedTimelines(keeping: allowed)
            }
        }
        if let cachedTodos = drafts.cachedTodos() {
            serverTodos = cachedTodos
            todos = PendingSyncOp.applyTodos(ops: ops, to: cachedTodos, me: me)
            loadedTodos = true
        } else if ops.contains(where: { if case .saveTodo = $0.kind { return true }; return false }) {
            todos = PendingSyncOp.applyTodos(ops: ops, to: [], me: me)
            loadedTodos = true
        }
        if let cachedNotes = drafts.cachedNotes() {
            serverNotes = cachedNotes
            notes = PendingSyncOp.applyNotes(ops: ops, to: cachedNotes, me: me)
            loadedNotes = true
        } else if ops.contains(where: { if case .saveNote = $0.kind { return true }; return false }) {
            notes = PendingSyncOp.applyNotes(ops: ops, to: [], me: me)
            loadedNotes = true
        }
        serverAgendaByDay = drafts.cachedAgenda()
        for (day, items) in serverAgendaByDay {
            agendaByDay[day] = PendingSyncOp.applyAgenda(ops: ops, to: items, day: day)
        }
        agendaFeeds = drafts.cachedAgendaFeeds()
        externalFeedsByRange = drafts.cachedExternalFeeds()
        contacts = drafts.cachedContacts() ?? []
        botsByRoom = drafts.cachedBots()

        let allowedCachedRooms = Set(persistedInboxRooms.map(\.id))
        let storedConversions = drafts.cachedMessageConversions()
        var decodedConversions: [String: [Int: MessageConversion]] = [:]
        var prunedLegacyRoomConversions = false
        for (room, entries) in storedConversions {
            if !allowedCachedRooms.isEmpty && !allowedCachedRooms.contains(room) {
                prunedLegacyRoomConversions = true
                continue
            }
            var map: [Int: MessageConversion] = [:]
            for (seqKey, value) in entries where !value.isEmpty {
                if let seq = Int(seqKey) { map[seq] = value }
            }
            if !map.isEmpty { decodedConversions[room] = map }
        }
        messageConversions = decodedConversions
        if prunedLegacyRoomConversions {
            persistMessageConversions()
        }
        refreshDrafts()
    }

    nonisolated static func stripLegacyTopics(from source: Inbox) -> (inbox: Inbox, removedTopics: Bool) {
        let cleanRooms = source.rooms.filter { !$0.isLegacyTopic }
        let removed = cleanRooms.count != source.rooms.count
        guard removed else { return (source, false) }
        let allowed = Set(cleanRooms.map(\.id))
        let cleanPeople = source.people.filter { allowed.contains($0.roomId) }
        return (
            Inbox(
                rooms: cleanRooms,
                people: cleanPeople,
                onlineByMember: source.onlineByMember,
                activityByMember: source.activityByMember,
                presenceByMember: source.presenceByMember,
                typingByRoom: source.typingByRoom?.filter { allowed.contains($0.key) }
            ),
            true
        )
    }

    private func indexPeople(_ people: [Inbox.Person]) {
        var byRoom: [String: [String: Inbox.Person]] = [:]
        var peers: [String: Inbox.Person] = [:]
        for person in people {
            byRoom[person.roomId, default: [:]][person.memberId] = person
            if person.memberId != me && peers[person.roomId] == nil {
                peers[person.roomId] = person
            }
        }
        peopleByRoom = byRoom
        peerByRoom = peers
    }

    func person(in room: String, member: String) -> Inbox.Person? {
        peopleByRoom[room]?[member]
    }

    func participants(in room: String) -> [Inbox.Person] {
        (peopleByRoom[room].map { Array($0.values) } ?? []).sorted { $0.memberId < $1.memberId }
    }

    func peer(in room: String) -> Inbox.Person? {
        peerByRoom[room]
    }

    func roomTitle(for room: Room) -> String {
        if isSelfChatRoom(room) { return selfDisplayName }
        if room.direct, let peer = peerByRoom[room.id] { return peer.name }
        return room.title.trimmed.isEmpty ? (room.direct ? "私聊" : "群聊") : room.title
    }

    func room(id: String) -> Room? {
        inbox.rooms.first { $0.id == id }
    }

    func canManageGroup(_ roomId: String) -> Bool {
        if room(id: roomId)?.ownerId == me { return true }
        return person(in: roomId, member: me)?.groupAdmin == true
    }

    func roomReadSeq(for room: String) -> Int {
        guard let item = inbox.rooms.first(where: { $0.id == room }),
              item.unread == 0, item.manualUnread != true else { return 0 }
        let guarded = localReadGuards[room]?.seq ?? 0
        return max(item.readSeq, guarded)
    }

    func clearLocalReadGuard(for roomId: String) {
        let trimmedRoom = roomId.trimmed
        guard !trimmedRoom.isEmpty else { return }
        localReadTasks[trimmedRoom]?.cancel()
        localReadTasks.removeValue(forKey: trimmedRoom)
        localReadGuards.removeValue(forKey: trimmedRoom)
    }

    func markRoomRead(_ roomId: String, through seq: Int) {
        let trimmedRoom = roomId.trimmed
        guard network.isOnline, !trimmedRoom.isEmpty, seq > 0 else { return }
        if let existing = localReadGuards[trimmedRoom],
           existing.inFlight,
           existing.seq >= seq,
           let currentRoom = room(id: trimmedRoom),
           currentRoom.readSeq >= seq,
           currentRoom.lastSeq > seq || (currentRoom.unread == 0 && currentRoom.manualUnread != true) {
            return
        }
        let targetSeq = max(seq, localReadGuards[trimmedRoom]?.seq ?? 0)
        let clearingManual = (room(id: trimmedRoom)?.manualUnread == true)
            || (localReadGuards[trimmedRoom]?.clearingManualUnread == true)
        localReadToken += 1
        let token = localReadToken
        localReadGuards[trimmedRoom] = LocalReadGuard(
            seq: targetSeq,
            inFlight: true,
            token: token,
            settledAt: nil,
            clearingManualUnread: clearingManual
        )
        applyOptimisticReadToInbox()
        localReadTasks[trimmedRoom]?.cancel()
        localReadTasks[trimmedRoom] = Task { [weak self] in
            guard let self else { return }
            _ = await self.performRoomRead(roomId: trimmedRoom, seq: targetSeq, token: token)
        }
    }

    @discardableResult
    func markRoomReadAndWait(_ roomId: String, through seq: Int) async -> Bool {
        let trimmedRoom = roomId.trimmed
        guard network.isOnline, !trimmedRoom.isEmpty, seq > 0 else { return false }
        let targetSeq = max(seq, localReadGuards[trimmedRoom]?.seq ?? 0)
        let clearingManual = (room(id: trimmedRoom)?.manualUnread == true)
            || (localReadGuards[trimmedRoom]?.clearingManualUnread == true)
        localReadToken += 1
        let token = localReadToken
        localReadGuards[trimmedRoom] = LocalReadGuard(
            seq: targetSeq,
            inFlight: true,
            token: token,
            settledAt: nil,
            clearingManualUnread: clearingManual
        )
        applyOptimisticReadToInbox()
        localReadTasks[trimmedRoom]?.cancel()
        localReadTasks[trimmedRoom] = nil
        return await performRoomRead(roomId: trimmedRoom, seq: targetSeq, token: token)
    }

    private func applyOptimisticReadToInbox() {
        inboxRequest += 1
        inboxEtag = nil
        let updated = applyLocalReadGuards(to: inbox, pruneConverged: false)
        guard updated != inbox else { return }
        inbox = updated
        if updated.rooms != persistedInboxRooms {
            persistedInboxRooms = updated.rooms
            try? drafts.storeCachedInbox(updated)
        }
        inboxRevision += 1
    }

    private func performRoomRead(roomId: String, seq: Int, token: Int) async -> Bool {
        defer {
            if localReadGuards[roomId]?.token == token {
                localReadTasks[roomId] = nil
            }
        }
        guard network.isOnline else {
            if localReadGuards[roomId]?.token == token {
                localReadGuards.removeValue(forKey: roomId)
            }
            return false
        }
        do {
            try await api.read(roomId, through: seq)
            guard !Task.isCancelled else {
                if localReadGuards[roomId]?.token == token {
                    localReadGuards.removeValue(forKey: roomId)
                }
                return false
            }
            if localReadGuards[roomId]?.token == token {
                localReadGuards[roomId]?.inFlight = false
                localReadGuards[roomId]?.settledAt = Date.now
            }
            inboxEtag = nil
            await refreshInbox()
            return true
        } catch {
            let isCurrent = localReadGuards[roomId]?.token == token
            if isCurrent {
                localReadGuards.removeValue(forKey: roomId)
            }
            if isCurrent && !(error is CancellationError) && network.isOnline {
                inboxEtag = nil
                await refreshInbox()
            }
            return false
        }
    }

    private func applyLocalReadGuards(to source: Inbox, pruneConverged: Bool) -> Inbox {
        guard !localReadGuards.isEmpty else { return source }
        let now = Date.now
        let adjusted = source.rooms.map { room -> Room in
            guard let readGuard = localReadGuards[room.id] else { return room }
            if !readGuard.inFlight,
               let settled = readGuard.settledAt,
               now.timeIntervalSince(settled) > localReadGuardTTL {
                if pruneConverged {
                    localReadGuards.removeValue(forKey: room.id)
                }
                return room
            }
            if room.readSeq >= readGuard.seq {
                if room.manualUnread == true {
                    if readGuard.inFlight || readGuard.clearingManualUnread {
                        return room.markingRead(through: readGuard.seq)
                    }
                    if pruneConverged {
                        localReadGuards.removeValue(forKey: room.id)
                    }
                    return room
                }
                if pruneConverged && !readGuard.inFlight {
                    localReadGuards.removeValue(forKey: room.id)
                }
                return room
            }
            return room.markingRead(through: readGuard.seq)
        }
        if adjusted == source.rooms { return source }
        return source.withRooms(adjusted)
    }

    func cachedTimeline(_ room: String) -> Timeline? {
        if let existing = timelines[room] {
            touchTimeline(room)
            return existing
        }
        guard let stored = drafts.cachedTimeline(room) else { return nil }
        timelines[room] = stored
        persistedSnapshots[room] = stored
        touchTimeline(room)
        return stored
    }

    func storeTimeline(_ timeline: Timeline, in room: String) {
        timelines[room] = timeline
        touchTimeline(room)
        let snap = timeline.snapshot(limit: 60)
        if persistedSnapshots[room] != snap {
            persistedSnapshots[room] = snap
            try? drafts.storeCachedTimeline(snap, in: room)
        }
    }

    private func touchTimeline(_ room: String) {
        timelineOrder.removeAll { $0 == room }
        timelineOrder.append(room)
        while timelineOrder.count > 24 {
            let evicted = timelineOrder.removeFirst()
            timelines.removeValue(forKey: evicted)
        }
    }

    func cachedBots(_ room: String) -> [ChatBotProfile] { botsByRoom[room] ?? [] }
    func storeBots(_ bots: [ChatBotProfile], in room: String) {
        guard botsByRoom[room] != bots else { return }
        botsByRoom[room] = bots
        try? drafts.storeCachedBots(botsByRoom)
    }

    func cachedAgenda(_ day: String) -> [AgendaItem]? {
        let base = serverAgendaByDay[day]
        let hasPendingForDay = pendingSyncOps.contains { op in
            guard op.isOverlayActive, case .saveAgenda(let draft, _) = op.kind else { return false }
            let item = AgendaItem.optimistic(from: draft)
            return PendingSyncOp.agendaMatches(entry: item.entry, occurrence: item.occurrence, day: day)
        }
        if base == nil && !hasPendingForDay { return nil }
        return PendingSyncOp.applyAgenda(ops: pendingSyncOps, to: base ?? [], day: day)
    }

    func storeAgenda(_ items: [AgendaItem], for day: String) {
        serverAgendaByDay[day] = items
        agendaByDay[day] = PendingSyncOp.applyAgenda(ops: pendingSyncOps, to: items, day: day)
        trimAgendaCache(keeping: day)
        try? drafts.storeCachedAgenda(serverAgendaByDay)
        agendaRevision += 1
    }

    private func trimAgendaCache(keeping day: String) {
        if serverAgendaByDay.count > 60 {
            let sorted = serverAgendaByDay.keys.sorted()
            for key in sorted where serverAgendaByDay.count > 60 && key != day {
                serverAgendaByDay.removeValue(forKey: key)
                agendaByDay.removeValue(forKey: key)
            }
        }
    }

    func cachedAgendaFeed(source: CalendarSource, day: String) -> CalendarFeed? {
        agendaFeeds["\(source.rawValue):\(day)"]
    }

    func storeAgendaFeed(_ feed: CalendarFeed, source: CalendarSource, day: String) {
        agendaFeeds["\(source.rawValue):\(day)"] = feed
        if agendaFeeds.count > 30, let drop = agendaFeeds.keys.sorted().first(where: { $0 != "\(source.rawValue):\(day)" }) {
            agendaFeeds.removeValue(forKey: drop)
        }
        try? drafts.storeCachedAgendaFeeds(agendaFeeds)
    }

    func cachedAgendaDays(_ days: [String]) -> [String: [AgendaItem]] {
        var result: [String: [AgendaItem]] = [:]
        for day in days {
            if let items = cachedAgenda(day) {
                result[day] = items
            }
        }
        return result
    }

    func cachedExternalFeeds(from: String, to: String) -> [ExternalCalendarFeed] {
        let key = "\(from):\(to)"
        if let exact = externalFeedsByRange[key] { return exact }
        // Fall back to any cached range that covers [from, to], or the latest cached list for source discovery.
        for (rangeKey, feeds) in externalFeedsByRange {
            let parts = rangeKey.split(separator: ":")
            if parts.count == 2, String(parts[0]) <= from, String(parts[1]) >= to {
                return feeds
            }
        }
        return externalFeedsByRange.sorted(by: { $0.key > $1.key }).first?.value ?? []
    }

    func storeExternalFeeds(_ feeds: [ExternalCalendarFeed], from: String, to: String) {
        let key = "\(from):\(to)"
        externalFeedsByRange[key] = feeds
        if externalFeedsByRange.count > 16, let drop = externalFeedsByRange.keys.sorted().first(where: { $0 != key }) {
            externalFeedsByRange.removeValue(forKey: drop)
        }
        try? drafts.storeCachedExternalFeeds(externalFeedsByRange)
        externalFeedsRevision += 1
    }

    // MARK: - Message Conversion Badges

    func conversion(in room: String, seq: Int) -> MessageConversion {
        messageConversions[room]?[seq] ?? MessageConversion()
    }

    func markConvertedToTodo(room: String, seq: Int, todoId: String) {
        guard !room.isEmpty, seq > 0, !todoId.isEmpty else { return }
        var entry = messageConversions[room]?[seq] ?? MessageConversion()
        entry.todoId = todoId
        messageConversions[room, default: [:]][seq] = entry
        persistMessageConversions()
    }

    func markConvertedToNote(room: String, seq: Int, noteId: String) {
        guard !room.isEmpty, seq > 0, !noteId.isEmpty else { return }
        var entry = messageConversions[room]?[seq] ?? MessageConversion()
        entry.noteId = noteId
        messageConversions[room, default: [:]][seq] = entry
        persistMessageConversions()
    }

    func clearConversions(room: String, seq: Int) {
        guard messageConversions[room]?.removeValue(forKey: seq) != nil else { return }
        if messageConversions[room]?.isEmpty == true {
            messageConversions.removeValue(forKey: room)
        }
        persistMessageConversions()
    }

    private func clearNoteConversionReferences(noteId: String) {
        var changed = false
        for room in Array(messageConversions.keys) {
            guard var entries = messageConversions[room] else { continue }
            for seq in Array(entries.keys) {
                if entries[seq]?.noteId == noteId {
                    entries[seq]?.noteId = nil
                    if entries[seq]?.isEmpty == true {
                        entries.removeValue(forKey: seq)
                    }
                    changed = true
                }
            }
            if entries.isEmpty {
                messageConversions.removeValue(forKey: room)
            } else {
                messageConversions[room] = entries
            }
        }
        if changed {
            persistMessageConversions()
        }
    }

    private func persistMessageConversions() {
        var encoded: [String: [String: MessageConversion]] = [:]
        for (room, entries) in messageConversions {
            var map: [String: MessageConversion] = [:]
            for (seq, value) in entries where !value.isEmpty {
                map[String(seq)] = value
            }
            if !map.isEmpty { encoded[room] = map }
        }
        try? drafts.storeCachedMessageConversions(encoded)
    }

    func collectMessageToTodo(
        _ message: Message,
        in room: String,
        roomTitle: String? = nil,
        attachments: [Attachment] = []
    ) async throws -> String {
        if hasOwnTodo(in: room, seq: message.seq, server: timelines[room]?.conversions[message.seq] ?? []) {
            return "已转待办"
        }
        var filesBySeq = timelines[room]?.files ?? [:]
        if !attachments.isEmpty { filesBySeq[message.seq] = attachments }
        let resolvedAttachments = ChatConversionPayload.attachments(for: message, in: filesBySeq)
        let imageAtts = ChatConversionPayload.imageAttachments(in: [message], filesBySeq: [message.seq: resolvedAttachments])
        var imageUrls: [String: String] = [:]
        if !imageAtts.isEmpty {
            guard network.isOnline else {
                throw APIError.server("转存包含图片的消息需要联网")
            }
            imageUrls = try await api.materializeChatImages(room: room, target: "todo", attachments: imageAtts)
        }
        let draft = TodoDraft.fromMessage(
            message,
            room: room,
            roomTitle: roomTitle,
            attachments: resolvedAttachments,
            imageUrls: imageUrls
        )
        let synced = try await saveTodoLocalFirst(draft)
        markConvertedToTodo(room: room, seq: message.seq, todoId: draft.id)
        if synced {
            await pushConversion(room: room, seq: message.seq, kind: .todo, targetId: draft.id)
        }
        return synced ? "任务已添加到我的收集箱" : "已转待办并保存本机，联网后自动同步"
    }

    func collectMessagesToTodo(
        _ messages: [Message],
        in room: String,
        roomTitle: String? = nil,
        attachmentsBySeq: [Int: [Attachment]] = [:]
    ) async throws -> String {
        var seen = Set<Int>()
        var valid: [Message] = []
        for message in messages where !message.recalled && message.seq > 0 {
            if seen.insert(message.seq).inserted {
                valid.append(message)
            }
        }
        valid.sort { $0.seq < $1.seq }
        guard !valid.isEmpty else { return "请选择有效消息" }
        guard valid.count <= Workspace.maxOrcaSelectMessages else {
            throw APIError.server("单次最多选择 \(Workspace.maxOrcaSelectMessages) 条消息")
        }
        var mergedFiles = timelines[room]?.files ?? [:]
        for (seq, list) in attachmentsBySeq where !list.isEmpty {
            mergedFiles[seq] = list
        }
        let actionable = valid.filter {
            !$0.body.trimmed.isEmpty || !ChatConversionPayload.attachments(for: $0, in: mergedFiles).isEmpty
        }
        guard !actionable.isEmpty else { return "请选择包含文字或附件的消息" }
        if actionable.count == 1, let single = actionable.first {
            return try await collectMessageToTodo(
                single,
                in: room,
                roomTitle: roomTitle,
                attachments: ChatConversionPayload.attachments(for: single, in: mergedFiles)
            )
        }
        let imageAtts = ChatConversionPayload.imageAttachments(in: actionable, filesBySeq: mergedFiles)
        var imageUrls: [String: String] = [:]
        if !imageAtts.isEmpty {
            guard network.isOnline else {
                throw APIError.server("转存包含图片的消息需要联网")
            }
            imageUrls = try await api.materializeChatImages(room: room, target: "todo", attachments: imageAtts)
        }
        let built = ChatConversionPayload.buildTodo(
            messages: actionable,
            room: room,
            roomTitle: roomTitle,
            filesBySeq: mergedFiles,
            imageUrls: imageUrls
        )
        let seqs = actionable.map(\.seq)
        var draft = TodoDraft(due: "")
        draft.title = built.title
        draft.desc = built.desc
        draft.sourceRoom = room
        draft.sourceSeq = seqs.first
        draft.sourceSeqs = seqs
        let synced = try await saveTodoLocalFirst(draft)
        for seq in seqs {
            markConvertedToTodo(room: room, seq: seq, todoId: draft.id)
        }
        if synced && network.isOnline {
            await pushConversions(room: room, seqs: seqs, kind: .todo, targetId: draft.id)
        }
        return synced ? "已合并 \(seqs.count) 条消息并创建 1 条任务" : "已保存本机待办（\(seqs.count) 条消息），联网后自动同步"
    }

    nonisolated static func chatNoteRetryKey(room: String, seqs: [Int]) -> String {
        room + "|" + seqs.sorted().map(String.init).joined(separator: ",")
    }

    /// 聊天转小记：单条与多选共用，不弹编辑器、不二次确认，直接按规则生成并保存（离线则本机排队）。
    func collectMessagesToNote(
        _ messages: [Message],
        in room: String,
        roomTitle: String? = nil,
        attachmentsBySeq: [Int: [Attachment]] = [:]
    ) async throws -> String {
        var seen = Set<Int>()
        var valid: [Message] = []
        for message in messages where !message.recalled && message.seq > 0 {
            if seen.insert(message.seq).inserted {
                valid.append(message)
            }
        }
        valid.sort { $0.seq < $1.seq }
        guard !valid.isEmpty else { return "请选择有效消息" }
        guard valid.count <= Workspace.maxOrcaSelectMessages else {
            throw APIError.server("单次最多选择 \(Workspace.maxOrcaSelectMessages) 条消息")
        }
        var mergedFiles = timelines[room]?.files ?? [:]
        for (seq, list) in attachmentsBySeq where !list.isEmpty {
            mergedFiles[seq] = list
        }
        let actionable = valid.filter {
            !$0.body.trimmed.isEmpty || !ChatConversionPayload.attachments(for: $0, in: mergedFiles).isEmpty
        }
        guard !actionable.isEmpty else { return "请选择包含文字或附件的消息" }
        let imageAtts = ChatConversionPayload.imageAttachments(in: actionable, filesBySeq: mergedFiles)
        var imageUrls: [String: String] = [:]
        if !imageAtts.isEmpty {
            guard network.isOnline else {
                throw APIError.server("转存包含图片的消息需要联网")
            }
            imageUrls = try await api.materializeChatImages(room: room, target: "note", attachments: imageAtts)
        }
        let built = ChatConversionPayload.buildNote(
            messages: actionable,
            room: room,
            roomTitle: roomTitle,
            filesBySeq: mergedFiles,
            imageUrls: imageUrls
        )
        guard !built.markdown.trimmed.isEmpty else {
            throw APIError.server("选中的消息没有可保存内容")
        }
        let seqs = actionable.map(\.seq)
        let retryKey = Self.chatNoteRetryKey(room: room, seqs: seqs)
        let noteId = pendingChatNoteIDs[retryKey] ?? String.requestID
        pendingChatNoteIDs[retryKey] = noteId
        let draft = NoteDraft(
            id: noteId,
            title: built.title,
            text: built.markdown,
            sourceRoom: room,
            sourceSeq: seqs.first,
            sourceSeqs: seqs,
            disableAutoAi: true
        )
        let (_, synced) = try await saveNoteLocalFirst(draft)
        pendingChatNoteIDs[retryKey] = nil
        if seqs.count > 1 {
            return synced ? "已合并 \(seqs.count) 条消息并存为 1 条小记" : "已保存本机小记（\(seqs.count) 条消息），联网后自动同步"
        }
        return synced ? "已存为小记" : "已保存本机小记，联网后自动同步"
    }

    // MARK: - Remote Orca Relay

    private var orcaPrefsKey: String { "wao.orca.prefs.\(account).\(me)" }

    func orcaPrefs() -> OrcaPrefs {
        guard let data = UserDefaults.standard.data(forKey: orcaPrefsKey),
              let saved = try? JSONDecoder().decode(OrcaPrefs.self, from: data) else {
            return OrcaPrefs(botId: "", mode: .home)
        }
        return saved
    }

    func saveOrcaPrefs(botId: String, mode: OrcaSendMode, sharedGroupBotId: String? = nil) {
        if let data = try? JSONEncoder().encode(OrcaPrefs(botId: botId, mode: mode, sharedGroupBotId: sharedGroupBotId)) {
            UserDefaults.standard.set(data, forKey: orcaPrefsKey)
        }
    }

    func loadOrcaNodes() async throws -> OrcaNodesResponse {
        let response = try await api.orcaNodes()
        orcaNodes = response.nodes
        return response
    }

    func loadOrcaTargets(roomId: String? = nil) async throws -> OrcaTargetsResponse {
        let response = try await api.orcaTargets(roomId: roomId)
        orcaNodes = response.nodes
        orcaSharedTargets = response.sharedTargets
        return response
    }

    @discardableResult
    func dispatchToOrca(_ request: CreateOrcaDispatchRequest) async throws -> CreateOrcaDispatchResponse {
        guard network.isOnline else {
            throw APIError.server("远程派发需要联网，避免重复提交")
        }
        let response = try await api.createOrcaDispatch(request)
        let seqs = response.dispatch.seqs.isEmpty ? request.seqs : response.dispatch.seqs
        if !response.conversions.isEmpty {
            applyServerConversions(response.conversions, in: request.roomId, for: seqs)
        } else if !seqs.isEmpty, let refreshed = try? await api.conversions(in: request.roomId, seqs: seqs) {
            applyServerConversions(refreshed, in: request.roomId, for: seqs)
        }
        return response
    }

    @discardableResult
    func cancelOrcaDispatch(id: String, in roomId: String) async throws -> OrcaDispatch {
        guard network.isOnline else {
            throw APIError.server("当前离线，无法取消排队")
        }
        let cancelled = try await api.cancelOrcaDispatch(id: id)
        if !cancelled.seqs.isEmpty, let refreshed = try? await api.conversions(in: roomId, seqs: cancelled.seqs) {
            applyServerConversions(refreshed, in: roomId, for: cancelled.seqs)
        }
        return cancelled
    }

    func pushConversion(room: String, seq: Int, kind: ConversionKind, targetId: String) async {
        await pushConversions(room: room, seqs: [seq], kind: kind, targetId: targetId)
    }

    func pushConversions(room: String, seqs: [Int], kind: ConversionKind, targetId: String) async {
        let valid = Array(Set(seqs.filter { $0 > 0 })).sorted()
        guard network.isOnline, !room.isEmpty, !valid.isEmpty, !targetId.isEmpty else { return }
        do {
            let updated = try await api.recordConversionsBatch(room: room, seqs: valid, kind: kind, targetId: targetId)
            applyServerConversions(updated, in: room, for: valid)
        } catch {
            if valid.count == 1, error.isNotFoundError,
               let updated = try? await api.recordConversion(room: room, seq: valid[0], kind: kind, targetId: targetId) {
                applyServerConversions(updated, in: room, for: valid)
            }
        }
    }

    func conversionUpdates(for roomId: String, after tick: Int) -> [(tick: Int, update: ConversionUpdate)] {
        conversionUpdateHistory.filter { $0.tick > tick && $0.update.roomId == roomId }
    }

    private func recordConversionUpdate(_ update: ConversionUpdate, event: APIClient.ConversationEvent) {
        let nextTick = conversionEventTick + 1
        conversionUpdateHistory.append((tick: nextTick, update: update))
        if conversionUpdateHistory.count > 32 {
            conversionUpdateHistory.removeFirst(conversionUpdateHistory.count - 32)
        }
        lastConversionUpdate = update
        lastConversionEvent = event
        conversionEventTick = nextTick
    }

    func applyServerConversions(_ items: [MessageConversionItem], in room: String, for seqs: [Int]) {
        if var timeline = cachedTimeline(room) {
            timeline.applyConversions(items, for: seqs)
            storeTimeline(timeline, in: room)
        }
        recordConversionUpdate(
            ConversionUpdate(roomId: room, seqs: seqs, items: items),
            event: APIClient.ConversationEvent(roomId: room, seqs: seqs)
        )
    }

    func upsertServerConversions(_ items: [MessageConversionItem], in room: String) {
        let seqs = Array(Set(items.map(\.seq).filter { $0 > 0 })).sorted()
        guard !seqs.isEmpty else { return }
        var mergedItems: [MessageConversionItem] = items
        if var timeline = cachedTimeline(room) {
            timeline.upsertConversions(items)
            storeTimeline(timeline, in: room)
            mergedItems = seqs.flatMap { timeline.conversions[$0] ?? [] }
        }
        recordConversionUpdate(
            ConversionUpdate(roomId: room, seqs: seqs, items: mergedItems),
            event: APIClient.ConversationEvent(roomId: room, seqs: seqs)
        )
    }

    @discardableResult
    func markOrcaConversionDone(roomId: String, seq: Int, conversionId: String) async throws -> [MessageConversionItem] {
        guard network.isOnline else {
            throw APIError.server("当前离线，联网后才能标记已完成")
        }
        let existingTimeline = cachedTimeline(roomId)
        var siblingSeqs: [Int] = []
        let targetItem = existingTimeline?.conversions[seq]?.first { $0.id == conversionId }
        if let dispatchId = targetItem?.meta?["dispatchId"]?.trimmed, !dispatchId.isEmpty,
           let allConversions = existingTimeline?.conversions {
            for (otherSeq, list) in allConversions {
                if list.contains(where: { $0.kind == .orca && $0.meta?["dispatchId"]?.trimmed == dispatchId }) {
                    siblingSeqs.append(otherSeq)
                }
            }
        }
        let receipt = try await api.updateOrcaConversionReceipt(
            roomId: roomId,
            seq: seq,
            conversionId: conversionId,
            status: "done"
        )
        let targetSeqs = Array(Set([seq] + receipt.affectedSeqs + siblingSeqs)).sorted()
        if let refreshed = try? await api.conversions(in: roomId, seqs: targetSeqs) {
            applyServerConversions(refreshed, in: roomId, for: targetSeqs)
            return refreshed
        }
        if !receipt.items.isEmpty {
            upsertServerConversions(receipt.items, in: roomId)
            return receipt.items
        }
        if var synthetic = targetItem {
            synthetic = MessageConversionItem(
                id: synthetic.id,
                seq: synthetic.seq,
                kind: synthetic.kind,
                status: "done",
                creatorId: synthetic.creatorId,
                creatorName: synthetic.creatorName,
                mine: synthetic.mine,
                accessible: synthetic.accessible,
                targetId: synthetic.targetId,
                targetTitle: synthetic.targetTitle,
                targetStatus: synthetic.targetStatus,
                targetRoute: synthetic.targetRoute,
                meta: synthetic.meta,
                createdAt: synthetic.createdAt,
                updatedAt: synthetic.updatedAt
            )
            upsertServerConversions([synthetic], in: roomId)
            return [synthetic]
        }
        recordConversionUpdate(
            ConversionUpdate(roomId: roomId, seqs: targetSeqs, items: nil),
            event: APIClient.ConversationEvent(roomId: roomId, seqs: targetSeqs)
        )
        return []
    }

    func applyPresenceChanged(_ event: PresenceChangedEvent) {
        let memberId = event.memberId.trimmed
        guard !memberId.isEmpty else { return }
        if let lastVersion = presenceVersionByMember[memberId], event.version < lastVersion {
            return
        }
        presenceVersionByMember[memberId] = event.version

        var nextOnline = inbox.onlineByMember ?? [:]
        var nextActivity = inbox.activityByMember ?? [:]
        var nextPresence = inbox.presenceByMember ?? [:]

        if event.hidden || event.presence == nil {
            nextOnline.removeValue(forKey: memberId)
            nextActivity.removeValue(forKey: memberId)
            nextPresence.removeValue(forKey: memberId)
        } else if let rawDetail = event.presence {
            let detail = rawDetail.normalizedForDisplay()
            nextOnline[memberId] = detail.online
            nextActivity[memberId] = detail.activity ?? (detail.online ? "ONLINE" : "OFFLINE")
            nextPresence[memberId] = detail
        }

        inbox.onlineByMember = nextOnline
        inbox.activityByMember = nextActivity
        inbox.presenceByMember = nextPresence
    }

    private func updateOwnParticipant(in roomId: String, mutate: (inout Inbox.Person) -> Void) {
        if let idx = inbox.people.firstIndex(where: { $0.roomId == roomId && $0.memberId == me }) {
            mutate(&inbox.people[idx])
        } else {
            var person = Inbox.Person(
                roomId: roomId,
                memberId: me,
                name: "我",
                avatarVersion: nil,
                joinedSeq: nil,
                readSeq: nil
            )
            mutate(&person)
            inbox.people.append(person)
        }
        inboxRevision += 1
    }

    private func notifyDirectRhythmMessageSent(in roomId: String, seq: Int) {
        lastMessageUpdateEvent = APIClient.ConversationEvent(
            kind: .messageUpdated,
            roomId: roomId,
            seqs: [seq],
            version: nil,
            presenceEvent: nil
        )
        messageUpdateTick += 1
    }

    func recordDirectReady(in roomId: String) async throws -> Int64 {
        guard network.isOnline else { throw APIError.server(DirectRhythmConstants.offlineActionError) }
        let at = try await api.recordReady(in: roomId, member: me)
        updateOwnParticipant(in: roomId) { $0.lastReadyAt = at }
        if let seq = try? await api.sendPresetMessage(in: roomId, body: DirectRhythmConstants.readyCheckInBody) {
            notifyDirectRhythmMessageSent(in: roomId, seq: seq)
        }
        Task { await refreshInbox() }
        return at
    }

    func recordDirectOffline(in roomId: String) async throws -> Int64 {
        guard network.isOnline else { throw APIError.server(DirectRhythmConstants.offlineActionError) }
        let at = try await api.recordOffline(in: roomId, member: me)
        updateOwnParticipant(in: roomId) { $0.lastOfflineAt = at }
        if let seq = try? await api.sendPresetMessage(in: roomId, body: DirectRhythmConstants.offlineCheckInBody) {
            notifyDirectRhythmMessageSent(in: roomId, seq: seq)
        }
        Task { await refreshInbox() }
        return at
    }

    func recordDirectWater(in roomId: String) async throws -> Int64 {
        guard network.isOnline else { throw APIError.server(DirectRhythmConstants.offlineActionError) }
        let at = try await api.recordWater(in: roomId, member: me)
        updateOwnParticipant(in: roomId) { $0.lastWaterAt = at }
        if let seq = try? await api.sendPresetMessage(
            in: roomId,
            body: DirectRhythmConstants.waterCheckInBody,
            richBody: DirectRhythmConstants.waterCheckInRichBody
        ) {
            notifyDirectRhythmMessageSent(in: roomId, seq: seq)
        }
        Task { await refreshInbox() }
        return at
    }

    func recordDirectMeditate(in roomId: String) async throws -> MeditateCheckInResult {
        guard network.isOnline else { throw APIError.server(DirectRhythmConstants.offlineActionError) }
        let result = try await api.recordMeditate(in: roomId, member: me)
        updateOwnParticipant(in: roomId) {
            $0.lastMeditateAt = result.lastMeditateAt
            $0.meditateTodayCount = result.todayCount
        }
        if let seq = try? await api.sendPresetMessage(
            in: roomId,
            body: DirectRhythmConstants.meditateCheckInBody,
            richBody: DirectRhythmConstants.meditateCheckInRichBody
        ) {
            notifyDirectRhythmMessageSent(in: roomId, seq: seq)
        }
        Task { await refreshInbox() }
        return result
    }

    func remindPeerWater(in roomId: String, peerLastWaterAt: Int64?, now: Date = .now) async throws {
        guard network.isOnline else { throw APIError.server(DirectRhythmConstants.offlineActionError) }
        if DirectRhythmEngine.reminderCooldownRemainingSeconds(until: waterReminderCooldownUntil[roomId], now: now) > 0 {
            return
        }
        let payload = DirectRhythmEngine.buildWaterReminderMessage(peerLastWaterAt: peerLastWaterAt, now: now)
        let seq = try await api.sendPresetMessage(in: roomId, body: payload.body, richBody: payload.richBody)
        waterReminderCooldownUntil[roomId] = now.addingTimeInterval(DirectRhythmConstants.reminderCooldownSeconds)
        notifyDirectRhythmMessageSent(in: roomId, seq: seq)
    }

    func remindPeerMeditate(in roomId: String, peerLastMeditateAt: Int64?, now: Date = .now) async throws {
        guard network.isOnline else { throw APIError.server(DirectRhythmConstants.offlineActionError) }
        if DirectRhythmEngine.reminderCooldownRemainingSeconds(until: meditateReminderCooldownUntil[roomId], now: now) > 0 {
            return
        }
        let payload = DirectRhythmEngine.buildMeditateReminderMessage(peerLastMeditateAt: peerLastMeditateAt, now: now)
        let seq = try await api.sendPresetMessage(in: roomId, body: payload.body, richBody: payload.richBody)
        meditateReminderCooldownUntil[roomId] = now.addingTimeInterval(DirectRhythmConstants.reminderCooldownSeconds)
        notifyDirectRhythmMessageSent(in: roomId, seq: seq)
    }

    func sendPresenceHeartbeat() async {
        guard network.isOnline else { return }
        do {
            let policy: PresencePolicy
            if let cached = presencePolicy {
                policy = cached
            } else {
                let fetched = try await api.presencePolicy()
                presencePolicy = fetched
                policy = fetched
            }
            guard policy.mode != "HIDDEN" else { return }
            let state = policy.mode == "FULL" ? "MOBILE" : "ONLINE"
            let updated = try await api.reportPresence(
                member: me,
                window: presenceWindowID,
                state: state,
                revision: policy.revision
            )
            presencePolicy = updated
            offlineReportedForDeparture = false
        } catch {
            // Presence heartbeat failures are non-fatal; retry on next tick.
        }
    }

    func cancelPendingPresenceOffline() {
        pendingPresenceOfflineTask?.cancel()
        pendingPresenceOfflineTask = nil
        offlineReportedForDeparture = false
    }

    func scheduleInactivePresenceOffline(debounceMilliseconds: Int = 3_000) {
        pendingPresenceOfflineTask?.cancel()
        guard !offlineReportedForDeparture else { return }
        pendingPresenceOfflineTask = Task { [weak self] in
            if debounceMilliseconds > 0 {
                try? await Task.sleep(for: .milliseconds(debounceMilliseconds))
            }
            guard !Task.isCancelled, let self else { return }
            await self.sendPresenceOfflineIfNeeded(reason: "inactive")
        }
    }

    func reportBackgroundPresenceOffline() {
        pendingPresenceOfflineTask?.cancel()
        pendingPresenceOfflineTask = nil
        guard !offlineReportedForDeparture else { return }
        Task { [weak self] in
            await self?.sendPresenceOfflineIfNeeded(reason: "background")
        }
    }

    private func sendPresenceOfflineIfNeeded(reason: String) async {
        guard !offlineReportedForDeparture else { return }
        offlineReportedForDeparture = true
        let client = api
        #if os(iOS)
        var bgTask: UIBackgroundTaskIdentifier = .invalid
        bgTask = UIApplication.shared.beginBackgroundTask(withName: "WAOPresenceOffline") {
            if bgTask != .invalid {
                UIApplication.shared.endBackgroundTask(bgTask)
                bgTask = .invalid
            }
        }
        defer {
            if bgTask != .invalid {
                UIApplication.shared.endBackgroundTask(bgTask)
                bgTask = .invalid
            }
        }
        #endif
        try? await client.reportPresenceOffline(reason: reason)
    }

    private static func sendTypingRequest(client: APIClient, roomId: String, typing: Bool) async throws {
        #if os(iOS)
        var bgTask: UIBackgroundTaskIdentifier = .invalid
        if !typing {
            bgTask = UIApplication.shared.beginBackgroundTask(withName: "WAOTypingStop") {
                if bgTask != .invalid {
                    UIApplication.shared.endBackgroundTask(bgTask)
                    bgTask = .invalid
                }
            }
        }
        defer {
            if bgTask != .invalid {
                UIApplication.shared.endBackgroundTask(bgTask)
                bgTask = .invalid
            }
        }
        #endif
        _ = try await client.setTyping(roomId: roomId, typing: typing)
    }

    func activeTypers(in roomId: String, now: Date? = nil) -> [ActiveTyper] {
        let currentNow = now ?? typingNowProvider()
        guard let list = typingByRoom[roomId], !list.isEmpty else { return [] }
        return list
            .filter { $0.memberId != me && $0.localExpiresAt > currentNow }
            .sorted { lhs, rhs in
                if lhs.startedAt != rhs.startedAt { return lhs.startedAt < rhs.startedAt }
                return lhs.memberId < rhs.memberId
            }
    }

    private func resolvedTyperName(roomId: String, memberId: String, preferred: String, existing: String?) -> String {
        let trimmedPreferred = preferred.trimmed
        if !trimmedPreferred.isEmpty { return trimmedPreferred }
        if let existing, !existing.trimmed.isEmpty { return existing.trimmed }
        if let personName = person(in: roomId, member: memberId)?.name.trimmed, !personName.isEmpty {
            return personName
        }
        return "对方"
    }

    private func sortActiveTypers(_ typers: [ActiveTyper]) -> [ActiveTyper] {
        typers.sorted { lhs, rhs in
            if lhs.startedAt != rhs.startedAt { return lhs.startedAt < rhs.startedAt }
            return lhs.memberId < rhs.memberId
        }
    }

    func applyTypingEvent(_ event: TypingEvent, now: Date? = nil) {
        let roomId = event.roomId.trimmed
        let memberId = event.memberId.trimmed
        guard !roomId.isEmpty, !memberId.isEmpty, memberId != me else { return }
        let currentNow = now ?? typingNowProvider()

        if !event.typing {
            clearTyping(in: roomId, memberId: memberId)
            return
        }

        guard let effectiveExpiry = TypingPresentation.effectiveExpirationDate(
            expiresAtMs: event.expiresAt,
            receivedAt: currentNow,
            localSafetyTTL: typingLocalSafetyTTL
        ) else {
            clearTyping(in: roomId, memberId: memberId)
            return
        }

        var nextList = (typingByRoom[roomId] ?? []).filter { $0.memberId != me && $0.localExpiresAt > currentNow }
        let existingIndex = nextList.firstIndex { $0.memberId == memberId }
        let existing = existingIndex.map { nextList[$0] }
        let name = resolvedTyperName(
            roomId: roomId,
            memberId: memberId,
            preferred: event.memberName,
            existing: existing?.memberName
        )
        let entry = ActiveTyper(
            memberId: memberId,
            memberName: name,
            expiresAt: event.expiresAt,
            localExpiresAt: effectiveExpiry,
            startedAt: existing?.startedAt ?? currentNow
        )
        if let existingIndex {
            nextList[existingIndex] = entry
        } else {
            nextList.append(entry)
        }
        typingByRoom[roomId] = sortActiveTypers(nextList)
        scheduleTypingExpiry(for: roomId)
    }

    func syncTypingSnapshot(_ snapshot: [String: [TypingMember]]?, now: Date? = nil) {
        guard let snapshot else { return }
        let currentNow = now ?? typingNowProvider()
        var nextMap: [String: [ActiveTyper]] = [:]

        for (rawRoomId, members) in snapshot {
            let roomId = rawRoomId.trimmed
            guard !roomId.isEmpty else { continue }
            let existingByMember = Dictionary(
                (typingByRoom[roomId] ?? []).map { ($0.memberId, $0) },
                uniquingKeysWith: { first, _ in first }
            )
            var resolved: [ActiveTyper] = []
            var seen = Set<String>()
            for member in members {
                let memberId = member.memberId.trimmed
                guard !memberId.isEmpty, memberId != me, seen.insert(memberId).inserted else { continue }
                guard let effectiveExpiry = TypingPresentation.effectiveExpirationDate(
                    expiresAtMs: member.expiresAt,
                    receivedAt: currentNow,
                    localSafetyTTL: typingLocalSafetyTTL
                ) else { continue }
                let existing = existingByMember[memberId]
                let name = resolvedTyperName(
                    roomId: roomId,
                    memberId: memberId,
                    preferred: member.memberName,
                    existing: existing?.memberName
                )
                resolved.append(ActiveTyper(
                    memberId: memberId,
                    memberName: name,
                    expiresAt: member.expiresAt,
                    localExpiresAt: effectiveExpiry,
                    startedAt: existing?.startedAt ?? currentNow
                ))
            }
            if !resolved.isEmpty {
                nextMap[roomId] = sortActiveTypers(resolved)
            }
        }

        let removedRooms = Set(typingExpiryTasks.keys).subtracting(nextMap.keys)
        for roomId in removedRooms {
            typingExpiryTasks[roomId]?.cancel()
            typingExpiryTasks.removeValue(forKey: roomId)
        }
        typingByRoom = nextMap
        for roomId in nextMap.keys {
            scheduleTypingExpiry(for: roomId)
        }
    }

    func syncRoomTyping(_ response: RoomTypingResponse, now: Date? = nil) {
        let roomId = response.roomId.trimmed
        guard !roomId.isEmpty else { return }
        let currentNow = now ?? typingNowProvider()
        let existingByMember = Dictionary(
            (typingByRoom[roomId] ?? []).map { ($0.memberId, $0) },
            uniquingKeysWith: { first, _ in first }
        )
        var resolved: [ActiveTyper] = []
        var seen = Set<String>()
        for member in response.typers {
            let memberId = member.memberId.trimmed
            guard !memberId.isEmpty, memberId != me, seen.insert(memberId).inserted else { continue }
            guard let effectiveExpiry = TypingPresentation.effectiveExpirationDate(
                expiresAtMs: member.expiresAt,
                receivedAt: currentNow,
                localSafetyTTL: typingLocalSafetyTTL
            ) else { continue }
            let existing = existingByMember[memberId]
            let name = resolvedTyperName(
                roomId: roomId,
                memberId: memberId,
                preferred: member.memberName,
                existing: existing?.memberName
            )
            resolved.append(ActiveTyper(
                memberId: memberId,
                memberName: name,
                expiresAt: member.expiresAt,
                localExpiresAt: effectiveExpiry,
                startedAt: existing?.startedAt ?? currentNow
            ))
        }
        if resolved.isEmpty {
            typingByRoom.removeValue(forKey: roomId)
            typingExpiryTasks[roomId]?.cancel()
            typingExpiryTasks.removeValue(forKey: roomId)
        } else {
            typingByRoom[roomId] = sortActiveTypers(resolved)
            scheduleTypingExpiry(for: roomId)
        }
    }

    func refreshRoomTyping(roomId: String) async {
        let trimmedRoom = roomId.trimmed
        guard network.isOnline, !trimmedRoom.isEmpty else { return }
        if let response = try? await api.roomTyping(roomId: trimmedRoom), !Task.isCancelled {
            syncRoomTyping(response)
        }
    }

    func clearTyping(in roomId: String, memberId: String) {
        let trimmedRoom = roomId.trimmed
        let trimmedMember = memberId.trimmed
        guard !trimmedRoom.isEmpty, !trimmedMember.isEmpty,
              var list = typingByRoom[trimmedRoom] else { return }
        let before = list.count
        list.removeAll { $0.memberId == trimmedMember }
        guard list.count != before else { return }
        if list.isEmpty {
            typingByRoom.removeValue(forKey: trimmedRoom)
            typingExpiryTasks[trimmedRoom]?.cancel()
            typingExpiryTasks.removeValue(forKey: trimmedRoom)
        } else {
            typingByRoom[trimmedRoom] = list
            scheduleTypingExpiry(for: trimmedRoom)
        }
    }

    func clearTypingForArrivedMessages(_ messages: [Message], in roomId: String) {
        for message in messages {
            clearTyping(in: roomId, memberId: message.senderId)
        }
    }

    func pruneExpiredTypers(in roomId: String, now: Date? = nil) {
        let currentNow = now ?? typingNowProvider()
        guard let list = typingByRoom[roomId] else {
            typingExpiryTasks[roomId]?.cancel()
            typingExpiryTasks.removeValue(forKey: roomId)
            return
        }
        let alive = list.filter { $0.memberId != me && $0.localExpiresAt > currentNow }
        if alive.isEmpty {
            typingByRoom.removeValue(forKey: roomId)
            typingExpiryTasks[roomId]?.cancel()
            typingExpiryTasks.removeValue(forKey: roomId)
        } else {
            if alive.count != list.count {
                typingByRoom[roomId] = sortActiveTypers(alive)
            }
            scheduleTypingExpiry(for: roomId)
        }
    }

    private func scheduleTypingExpiry(for roomId: String) {
        typingExpiryTasks[roomId]?.cancel()
        typingExpiryTasks.removeValue(forKey: roomId)
        guard let earliest = typingByRoom[roomId]?.map(\.localExpiresAt).min() else { return }
        let currentNow = typingNowProvider()
        let delay = max(0, earliest.timeIntervalSince(currentNow))
        let nanos = UInt64((delay * 1_000_000_000).rounded())
        typingExpiryTasks[roomId] = Task { [weak self] in
            if nanos > 0 {
                try? await Task.sleep(nanoseconds: nanos)
            }
            guard !Task.isCancelled, let self else { return }
            self.pruneExpiredTypers(in: roomId)
        }
    }

    func handleDraftTypingChanged(roomId: String, text: String, isComposing: Bool = false, isSelfChat: Bool) {
        typingReporter.handleDraftChanged(
            roomId: roomId,
            text: text,
            isComposing: isComposing,
            isSelfChat: isSelfChat,
            isOnline: network.isOnline
        )
    }

    func stopOutgoingTyping(roomId: String) {
        typingReporter.stopTyping(roomId: roomId)
    }

    func stopAllOutgoingTyping() {
        typingReporter.stopAll()
    }

    @discardableResult
    func applyDeletedMessages(_ seqs: Set<Int>, in roomId: String) -> Bool {
        let targets = Set(seqs.filter { $0 > 0 })
        guard !targets.isEmpty, !roomId.trimmed.isEmpty else { return false }
        var changed = false
        if var cached = cachedTimeline(roomId) {
            if cached.removeDeleted(seqs: targets) {
                storeTimeline(cached, in: roomId)
                changed = true
            }
        }
        for seq in targets {
            clearConversions(room: roomId, seq: seq)
            try? drafts.storeEdit(nil, room: roomId, seq: seq)
        }
        return changed
    }

    func deleteMessages(in roomId: String, seqs: [Int]) async throws -> DeleteMessagesResult {
        guard network.isOnline else {
            throw APIError.server("当前离线，无法删除消息")
        }
        let result = try await api.deleteMessages(roomId: roomId, seqs: seqs)
        let removed = result.allRemovedSeqs.isEmpty ? Set(seqs.filter { $0 > 0 }) : result.allRemovedSeqs
        applyDeletedMessages(removed, in: roomId)
        inboxEtag = nil
        await refreshInbox()
        return result
    }

    nonisolated static func deleteErrorMessage(for error: Error) -> String {
        if error.isNotFoundError {
            return "删除失败，请确认服务端已更新或稍后重试"
        }
        let detail = error.localizedDescription.trimmed
        if detail.isEmpty {
            return "删除失败，请稍后重试"
        }
        return detail.hasPrefix("删除失败") ? detail : "删除失败：\(detail)"
    }

    func threadSummaryUpdates(for roomId: String, after tick: Int) -> [(tick: Int, event: ThreadSummaryEvent)] {
        threadSummaryHistory.filter { $0.tick > tick && $0.event.roomId == roomId }
    }

    func threadMessageUpdates(for roomId: String, rootSeq: Int, after tick: Int) -> [(tick: Int, event: ThreadMessageEvent)] {
        threadMessageHistory.filter {
            $0.tick > tick && $0.event.roomId == roomId && $0.event.rootSeq == rootSeq
        }
    }

    func recordThreadSummaryEvent(_ event: ThreadSummaryEvent) {
        if var cached = cachedTimeline(event.roomId) {
            if cached.applyThreadSummary(event) {
                storeTimeline(cached, in: event.roomId)
            }
        }
        let nextTick = threadSummaryTick + 1
        threadSummaryHistory.append((tick: nextTick, event: event))
        if threadSummaryHistory.count > 64 {
            threadSummaryHistory.removeFirst(threadSummaryHistory.count - 64)
        }
        lastThreadSummaryEvent = event
        threadSummaryTick = nextTick
    }

    func recordThreadMessageEvent(_ event: ThreadMessageEvent) {
        clearTyping(in: event.roomId, memberId: event.message.senderId)
        let nextTick = threadMessageTick + 1
        threadMessageHistory.append((tick: nextTick, event: event))
        if threadMessageHistory.count > 64 {
            threadMessageHistory.removeFirst(threadMessageHistory.count - 64)
        }
        lastThreadMessageEvent = event
        threadMessageTick = nextTick
    }

    func handleConversationEvent(_ event: APIClient.ConversationEvent) async {
        guard network.isOnline else { return }
        switch event.kind {
        case .conversionChanged:
            if let fetched = try? await api.conversions(in: event.roomId, seqs: event.seqs) {
                applyServerConversions(fetched, in: event.roomId, for: event.seqs)
            } else {
                recordConversionUpdate(
                    ConversionUpdate(roomId: event.roomId, seqs: event.seqs, items: nil),
                    event: event
                )
            }
        case .messageUpdated:
            if event.action == "deleted" {
                applyDeletedMessages(Set(event.seqs), in: event.roomId)
            }
            lastMessageUpdateEvent = event
            messageUpdateTick += 1
            if event.action == "deleted" || event.action == "direct_call" {
                inboxEtag = nil
                await refreshInbox()
            }
        case .presenceChanged:
            if let presenceEvent = event.presenceEvent {
                applyPresenceChanged(presenceEvent)
            }
        case .typing:
            if let typingEvent = event.typingEvent {
                applyTypingEvent(typingEvent)
            }
        case .threadMessage:
            if let threadEvent = event.threadMessageEvent {
                recordThreadMessageEvent(threadEvent)
            }
        case .threadSummary:
            if let summaryEvent = event.threadSummaryEvent {
                recordThreadSummaryEvent(summaryEvent)
            }
        case .directMedia:
            if let dmEvent = event.directMediaEvent {
                applyDirectMediaEvent(dmEvent)
            }
        }
    }

    // MARK: - Direct Media Real-Time State & Cross-Page Alert

    func updateVisibleChatRoom(_ roomId: String?) {
        visibleChatRoomId = roomId
        if let roomId, activeDirectCallAlert?.roomId == roomId {
            activeDirectCallAlert = nil
        }
    }

    func setActiveDirectMediaRoom(_ roomId: String?) {
        activeDirectMediaRoomId = roomId
        if let roomId, activeDirectCallAlert?.roomId == roomId {
            activeDirectCallAlert = nil
        }
    }

    func refreshDirectMediaState(roomId: String) async {
        guard network.isOnline else { return }
        guard let fetched = try? await api.directMediaState(roomId: roomId) else { return }
        applyDirectMediaState(fetched.withRoomIdFallback(roomId))
    }

    func directMediaEvents(for roomId: String, after tick: Int) -> [(tick: Int, event: DirectMediaSSEEvent)] {
        directMediaEventHistory.filter { $0.tick > tick && $0.event.roomId == roomId }
    }

    private func recordDirectMediaEvent(_ event: DirectMediaSSEEvent) {
        let nextTick = directMediaEventTick + 1
        directMediaEventHistory.append((tick: nextTick, event: event))
        if directMediaEventHistory.count > 64 {
            directMediaEventHistory.removeFirst(directMediaEventHistory.count - 64)
        }
        lastDirectMediaEvent = event
        directMediaEventTick = nextTick
    }

    func applyDirectMediaEvent(_ event: DirectMediaSSEEvent) {
        switch event {
        case .state(let state):
            applyDirectMediaState(state)
        case .takeover(let takeover):
            recordDirectMediaEvent(.takeover(takeover))
        }
    }

    func applyDirectMediaState(_ state: DirectMediaStateResponse) {
        let roomId = state.roomId.trimmed
        guard !roomId.isEmpty else { return }
        let normalized = state.withRoomIdFallback(roomId)
        directMediaStates[roomId] = normalized
        recordDirectMediaEvent(.state(normalized))
        reconcileDirectCallAlert(for: normalized)
    }

    func revalidateActiveDirectCallAlertAgainstInbox() {
        guard let currentAlert = activeDirectCallAlert else { return }
        if let state = directMediaStates[currentAlert.roomId] {
            reconcileDirectCallAlert(for: state)
            return
        }
        if let room = inbox.rooms.first(where: { $0.id == currentAlert.roomId }),
           (!room.direct || room.muted || room.isSelfChat == true) {
            activeDirectCallAlert = nil
        }
    }

    func dismissActiveDirectCallAlert() {
        guard let alert = activeDirectCallAlert else { return }
        dismissedDirectCallKeys.insert(alert.callKey)
        activeDirectCallAlert = nil
    }

    func activeDirectCallRecord(for roomId: String, fallbackTimelineMessages: [Message]) -> DirectCallRecord? {
        if let liveState = directMediaStates[roomId] {
            return liveState.activeCallRecord(excluding: me)
        }
        return fallbackTimelineMessages.reversed().compactMap { msg -> DirectCallRecord? in
            guard !msg.recalled, let record = msg.directCallRecord, record.status == .active else {
                return nil
            }
            return record
        }.first
    }

    private func reconcileDirectCallAlert(for state: DirectMediaStateResponse) {
        let roomId = state.roomId
        let room = inbox.rooms.first(where: { $0.id == roomId })
        if let room, (!room.direct || room.muted || room.isSelfChat == true) {
            if activeDirectCallAlert?.roomId == roomId {
                activeDirectCallAlert = nil
            }
            return
        }

        guard let peerMode = state.resolvedPeerMode(excluding: me),
              let peerParticipant = state.activePeerParticipant(excluding: me),
              !state.hasSelfActiveParticipant(me: me),
              activeDirectMediaRoomId != roomId,
              visibleChatRoomId != roomId else {
            if activeDirectCallAlert?.roomId == roomId {
                activeDirectCallAlert = nil
            }
            return
        }

        let callKey: String
        if let callId = state.callId?.trimmed, !callId.isEmpty {
            callKey = callId
        } else {
            callKey = "\(roomId):\(peerParticipant.sessionId)"
        }

        if dismissedDirectCallKeys.contains(callKey) {
            if activeDirectCallAlert?.roomId == roomId {
                activeDirectCallAlert = nil
            }
            return
        }

        let peerName: String = {
            if let room {
                let display = inbox.title(for: room, me: me).trimmed
                if !display.isEmpty { return display }
            }
            if let person = peerByRoom[roomId], !person.name.trimmed.isEmpty {
                return person.name.trimmed
            }
            return "对方"
        }()

        activeDirectCallAlert = DirectMediaGlobalAlert(
            roomId: roomId,
            callKey: callKey,
            peerName: peerName,
            mode: peerMode,
            startedAt: state.startedAt
        )
    }

    func effectiveConversions(in room: String, seq: Int, server: [MessageConversionItem]) -> [MessageConversionItem] {
        var merged = server.filter { $0.isVisible }
        let knownTargets = Set(merged.compactMap(\.targetId))
        var seenOwnKinds = Set(merged.filter(\.mine).map(\.kind))
        for op in pendingSyncOps where op.isOverlayActive {
            switch op.kind {
            case .saveTodo(let draft) where draft.sourceRoom == room && draft.resolvedSourceSeqs.contains(seq):
                guard !knownTargets.contains(draft.id) else { continue }
                merged.append(MessageConversionItem(
                    id: "local-todo-" + draft.id,
                    seq: seq,
                    kind: .todo,
                    status: "active",
                    creatorId: me,
                    creatorName: "我",
                    mine: true,
                    accessible: true,
                    targetId: draft.id,
                    targetTitle: draft.title.trimmed,
                    targetStatus: draft.status,
                    targetRoute: "/todo?task=" + draft.id
                ))
                seenOwnKinds.insert(.todo)
            case .saveNote(let draft) where draft.sourceRoom == room && draft.resolvedSourceSeqs.contains(seq):
                guard !knownTargets.contains(draft.id) else { continue }
                merged.append(MessageConversionItem(
                    id: "local-note-" + draft.id,
                    seq: seq,
                    kind: .note,
                    status: "active",
                    creatorId: me,
                    creatorName: "我",
                    mine: true,
                    accessible: true,
                    targetId: draft.id,
                    targetTitle: draft.draftHeading,
                    targetRoute: "/notes?note=" + draft.id
                ))
                seenOwnKinds.insert(.note)
            default:
                break
            }
        }
        // 兼容未迁移完成前的旧本机转存记录（仅补充本人尚无服务端记录的类型）。
        if let legacy = messageConversions[room]?[seq] {
            if let todoId = legacy.todoId, !knownTargets.contains(todoId), !seenOwnKinds.contains(.todo) {
                merged.append(MessageConversionItem(
                    id: "legacy-todo-" + todoId,
                    seq: seq,
                    kind: .todo,
                    status: "active",
                    creatorId: me,
                    creatorName: "我",
                    mine: true,
                    accessible: true,
                    targetId: todoId,
                    targetTitle: "待办",
                    targetRoute: "/todo?task=" + todoId
                ))
            }
            if let noteId = legacy.noteId, !knownTargets.contains(noteId), !seenOwnKinds.contains(.note) {
                merged.append(MessageConversionItem(
                    id: "legacy-note-" + noteId,
                    seq: seq,
                    kind: .note,
                    status: "active",
                    creatorId: me,
                    creatorName: "我",
                    mine: true,
                    accessible: true,
                    targetId: noteId,
                    targetTitle: "小记",
                    targetRoute: "/notes?note=" + noteId
                ))
            }
        }
        return merged.sorted { a, b in
            if a.kind.sortOrder != b.kind.sortOrder { return a.kind.sortOrder < b.kind.sortOrder }
            return (a.createdAt ?? "") < (b.createdAt ?? "")
        }
    }

    func hasOwnTodo(in room: String, seq: Int, server: [MessageConversionItem]) -> Bool {
        if server.contains(where: { $0.mine && ($0.kind == .todo || $0.kind == .task) && $0.status != "revoked" }) {
            return true
        }
        if pendingSyncOps.contains(where: { op in
            guard op.isOverlayActive, case .saveTodo(let draft) = op.kind else { return false }
            return draft.sourceRoom == room && draft.resolvedSourceSeqs.contains(seq)
        }) {
            return true
        }
        return messageConversions[room]?[seq]?.hasTodo == true
    }

    func hasOwnNote(in room: String, seq: Int, server: [MessageConversionItem]) -> Bool {
        if server.contains(where: { $0.mine && $0.kind == .note && $0.status != "revoked" }) {
            return true
        }
        if pendingSyncOps.contains(where: { op in
            guard op.isOverlayActive, case .saveNote(let draft) = op.kind else { return false }
            return draft.sourceRoom == room && draft.resolvedSourceSeqs.contains(seq)
        }) {
            return true
        }
        return messageConversions[room]?[seq]?.hasNote == true
    }

    private func matchesConversionKind(_ itemKind: ConversionKind, target: ConversionKind) -> Bool {
        switch target {
        case .todo, .task:
            return itemKind == .todo || itemKind == .task
        default:
            return itemKind == target
        }
    }

    /// 二次点击取消消息转待办/转小记：
    /// 乐观移除本地转化记录、气泡徽标与目标待办/小记，调用 DELETE ...?deleteTarget=true；
    /// 失败时完整回滚本地状态并抛出错误供界面轻提示。
    func cancelMessageConversion(
        room: String,
        seq: Int,
        kind: ConversionKind,
        serverConversions: [MessageConversionItem] = []
    ) async throws -> String {
        guard !room.isEmpty, seq > 0 else {
            throw APIError.invalidConfiguration
        }
        let isTodo = (kind == .todo || kind == .task)
        let successNotice = isTodo ? "已取消转待办" : "已取消转小记"

        // 1. Handle local-only unsynced pending creation (offline conversion before sync).
        if let pendingIndex = pendingSyncOps.firstIndex(where: { op in
            guard op.isOverlayActive else { return false }
            if isTodo, case .saveTodo(let draft) = op.kind {
                return draft.sourceRoom == room && draft.resolvedSourceSeqs.contains(seq)
            }
            if !isTodo, case .saveNote(let draft) = op.kind {
                return draft.sourceRoom == room && draft.resolvedSourceSeqs.contains(seq)
            }
            return false
        }) {
            let op = pendingSyncOps.remove(at: pendingIndex)
            try? drafts.storePendingSyncOps(pendingSyncOps)
            if isTodo {
                if case .saveTodo(let draft) = op.kind {
                    todos.removeAll { $0.id == draft.id }
                }
                if var entry = messageConversions[room]?[seq] {
                    entry.todoId = nil
                    if entry.isEmpty {
                        messageConversions[room]?.removeValue(forKey: seq)
                        if messageConversions[room]?.isEmpty == true { messageConversions.removeValue(forKey: room) }
                    } else {
                        messageConversions[room]?[seq] = entry
                    }
                    persistMessageConversions()
                }
            } else {
                if case .saveNote(let draft) = op.kind {
                    notes.removeAll { $0.id == draft.id }
                }
                if var entry = messageConversions[room]?[seq] {
                    entry.noteId = nil
                    if entry.isEmpty {
                        messageConversions[room]?.removeValue(forKey: seq)
                        if messageConversions[room]?.isEmpty == true { messageConversions.removeValue(forKey: room) }
                    } else {
                        messageConversions[room]?[seq] = entry
                    }
                    persistMessageConversions()
                }
            }
            let remaining = (timelines[room]?.conversions[seq] ?? serverConversions)
                .filter { !($0.mine && matchesConversionKind($0.kind, target: kind)) }
            applyServerConversions(remaining, in: room, for: [seq])
            return successNotice
        }

        // 2. Locate the server conversion record (prefer passed list, then cached timeline, then fetch).
        let baseItems: [MessageConversionItem] = {
            if !serverConversions.isEmpty { return serverConversions }
            return timelines[room]?.conversions[seq] ?? []
        }()
        var targetItem = baseItems.first {
            $0.mine && $0.status != "revoked" && matchesConversionKind($0.kind, target: kind) && !$0.id.hasPrefix("local-")
        }
        var workingItems = baseItems
        if targetItem == nil, network.isOnline,
           let fetched = try? await api.conversions(in: room, seqs: [seq]) {
            workingItems = fetched
            targetItem = fetched.first {
                $0.mine && $0.status != "revoked" && matchesConversionKind($0.kind, target: kind)
            }
        }

        guard let target = targetItem else {
            // Stale local cache only: clear local badge cleanly.
            if var entry = messageConversions[room]?[seq] {
                if isTodo { entry.todoId = nil } else { entry.noteId = nil }
                if entry.isEmpty {
                    messageConversions[room]?.removeValue(forKey: seq)
                    if messageConversions[room]?.isEmpty == true { messageConversions.removeValue(forKey: room) }
                } else {
                    messageConversions[room]?[seq] = entry
                }
                persistMessageConversions()
            }
            let remaining = workingItems.filter { !($0.mine && matchesConversionKind($0.kind, target: kind)) }
            applyServerConversions(remaining, in: room, for: [seq])
            return successNotice
        }

        guard network.isOnline else {
            throw APIError.server("当前离线，联网后才能取消转化")
        }

        // 3. Snapshot for rollback.
        let prevTimelineItems = timelines[room]?.conversions[seq] ?? workingItems
        let prevLocalEntry = messageConversions[room]?[seq]
        let prevTodos = todos
        let prevServerTodos = serverTodos
        let prevNotes = notes
        let prevServerNotes = serverNotes

        // 4. Optimistically remove conversion & target item locally.
        let nextItems = workingItems.filter { $0.id != target.id }
        if var entry = messageConversions[room]?[seq] {
            if isTodo { entry.todoId = nil } else { entry.noteId = nil }
            if entry.isEmpty {
                messageConversions[room]?.removeValue(forKey: seq)
                if messageConversions[room]?.isEmpty == true { messageConversions.removeValue(forKey: room) }
            } else {
                messageConversions[room]?[seq] = entry
            }
        }
        if let targetId = target.targetId, !targetId.isEmpty {
            if isTodo {
                todos.removeAll { $0.id == targetId }
                serverTodos.removeAll { $0.id == targetId }
            } else {
                notes.removeAll { $0.id == targetId }
                serverNotes.removeAll { $0.id == targetId }
            }
        }
        applyServerConversions(nextItems, in: room, for: [seq])

        // 5. Commit on server; rollback on failure.
        do {
            try await api.deleteConversion(
                roomId: room,
                seq: seq,
                conversionId: target.id,
                deleteTarget: true
            )
            persistMessageConversions()
            if isTodo {
                try? drafts.storeCachedTodos(serverTodos)
            } else {
                try? drafts.storeCachedNotes(serverNotes)
            }
            return successNotice
        } catch {
            // Rollback all local state cleanly.
            if let prevLocalEntry {
                messageConversions[room, default: [:]][seq] = prevLocalEntry
            } else {
                messageConversions[room]?.removeValue(forKey: seq)
                if messageConversions[room]?.isEmpty == true { messageConversions.removeValue(forKey: room) }
            }
            persistMessageConversions()
            todos = prevTodos
            serverTodos = prevServerTodos
            notes = prevNotes
            serverNotes = prevServerNotes
            applyServerConversions(prevTimelineItems, in: room, for: [seq])
            throw error
        }
    }

    func migrateLegacyConversionsIfNeeded() async {
        guard network.isOnline, !drafts.conversionsMigratedV1() else { return }
        let legacy = drafts.cachedMessageConversions()
        if legacy.isEmpty {
            drafts.markConversionsMigratedV1()
            return
        }
        var allSucceeded = true
        for (room, entries) in legacy {
            for (seqKey, value) in entries {
                guard let seq = Int(seqKey), seq > 0 else { continue }
                if let todoId = value.todoId, !todoId.isEmpty {
                    do {
                        _ = try await api.recordConversion(room: room, seq: seq, kind: .todo, targetId: todoId)
                    } catch {
                        if error.isNetworkError { allSucceeded = false }
                    }
                }
                if let noteId = value.noteId, !noteId.isEmpty {
                    do {
                        _ = try await api.recordConversion(room: room, seq: seq, kind: .note, targetId: noteId)
                    } catch {
                        if error.isNetworkError { allSucceeded = false }
                    }
                }
            }
        }
        if allSucceeded {
            drafts.markConversionsMigratedV1()
        }
    }

    // MARK: - Pending Sync Queue Queries

    func hasPendingSync(id: String) -> Bool {
        pendingSyncOps.contains { $0.entityID == id && $0.isOverlayActive }
    }

    func pendingTodoDraft(id: String) -> TodoDraft? {
        for op in pendingSyncOps where op.isOverlayActive {
            if case .saveTodo(let draft) = op.kind, draft.id == id { return draft }
        }
        return nil
    }

    func pendingAgendaDraft(id: String) -> AgendaDraft? {
        for op in pendingSyncOps where op.isOverlayActive {
            if case .saveAgenda(let draft, let delete) = op.kind, !delete, draft.id == id { return draft }
        }
        return nil
    }

    func pendingNoteDraft(id: String) -> NoteDraft? {
        for op in pendingSyncOps where op.isOverlayActive {
            if case .saveNote(let draft) = op.kind, draft.id == id { return draft }
        }
        return nil
    }

    private func upsertSyncOp(_ kind: PendingSyncOp.Kind, status: PendingSyncOp.Status = .pending) {
        let key = PendingSyncOp.key(for: kind)
        let now = Date.now
        if let index = pendingSyncOps.firstIndex(where: { $0.id == key }) {
            pendingSyncOps[index].kind = kind
            pendingSyncOps[index].status = status
            pendingSyncOps[index].updatedAt = now
        } else {
            pendingSyncOps.append(PendingSyncOp(kind: kind, status: status, createdAt: now, updatedAt: now))
        }
        try? drafts.storePendingSyncOps(pendingSyncOps)
    }

    private func removeSyncOp(id key: String) {
        let before = pendingSyncOps.count
        pendingSyncOps.removeAll { $0.id == key }
        if pendingSyncOps.count != before {
            try? drafts.storePendingSyncOps(pendingSyncOps)
        }
    }

    func discardPendingSyncOp(id key: String) {
        removeSyncOp(id: key)
        recomputeAllOverlays()
    }

    private func recomputeAllOverlays() {
        todos = PendingSyncOp.applyTodos(ops: pendingSyncOps, to: serverTodos, me: me)
        notes = PendingSyncOp.applyNotes(ops: pendingSyncOps, to: serverNotes, me: me)
        var days = Set(serverAgendaByDay.keys)
        for op in pendingSyncOps where op.isOverlayActive {
            if case .saveAgenda(let draft, _) = op.kind {
                days.insert(draft.occurrence)
                days.insert(WorkDate.day(draft.start))
            }
        }
        for day in days {
            agendaByDay[day] = PendingSyncOp.applyAgenda(ops: pendingSyncOps, to: serverAgendaByDay[day] ?? [], day: day)
        }
        agendaRevision += 1
    }

    // MARK: - Local-First Mutations

    func requestChatJump(roomId: String, seq: Int) {
        guard !roomId.trimmed.isEmpty, seq > 0 else { return }
        pendingChatJump = ChatJumpTarget(roomId: roomId, seq: seq)
    }

    func toggleTodo(_ row: PhoneTodo) async -> String? {
        var draft = pendingTodoDraft(id: row.id) ?? TodoDraft(row)
        let wasDone = draft.status == "已完成"
        draft.status = wasDone ? "待办" : "已完成"
        draft.operation = UUID().uuidString.lowercased()
        // Allow toggling locally created offline tasks too.
        upsertSyncOp(.saveTodo(draft))
        todos = PendingSyncOp.applyTodos(ops: pendingSyncOps, to: serverTodos, me: me)
        loadedTodos = true
        if network.isOnline {
            await syncPendingOps()
            if let op = pendingSyncOps.first(where: { $0.id == "todo:" + draft.id }),
               let message = op.status.message {
                return message
            }
        }
        return nil
    }

    func toggleSubtaskLocalFirst(parentTask: PhoneTodo, subtaskId: String) async -> String? {
        var draft = pendingTodoDraft(id: parentTask.id) ?? TodoDraft(parentTask)
        var subs = draft.subs ?? parentTask.subs ?? []
        guard let idx = subs.firstIndex(where: { $0.id == subtaskId }) else { return nil }
        subs[idx].done.toggle()
        draft.subs = subs
        draft.subsModified = true
        draft.operation = UUID().uuidString.lowercased()
        do {
            _ = try await saveTodoLocalFirst(draft)
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    /// Optimistically reorders embedded subtasks under `parentSubId`, persists via
    /// `PUT /api/tasks/{id}/subs/order`, and rolls back on failure.
    func reorderSubtasks(
        taskId: String,
        parentSubId: String?,
        orderedIds: [String],
        optimisticSubs: [TodoSubtask]
    ) async throws -> PhoneTodo {
        guard network.isOnline else {
            throw APIError.server("离线状态下暂不支持拖拽排序，请联网后重试")
        }
        let previousServer = serverTodos
        let previousTodos = todos

        if let idx = serverTodos.firstIndex(where: { $0.id == taskId }) {
            let old = serverTodos[idx]
            serverTodos[idx] = PhoneTodo(
                id: old.id, title: old.title, status: old.status, owner: old.owner,
                project: old.project, due: old.due, start: old.start, startAt: old.startAt,
                endAt: old.endAt, desc: old.desc, completedAt: old.completedAt,
                workItemType: old.workItemType, editVersion: old.editVersion, pr: old.pr,
                subs: optimisticSubs, comments: old.comments, schedulePeriod: old.schedulePeriod,
                createdAt: old.createdAt, updatedAt: old.updatedAt,
                parentTaskId: old.parentTaskId, sharedMembers: old.sharedMembers
            )
            todos = PendingSyncOp.applyTodos(ops: pendingSyncOps, to: serverTodos, me: me)
        }

        do {
            let updated = try await api.reorderSubtasks(taskId, parentSubId: parentSubId, orderedIds: orderedIds)
            if let idx = serverTodos.firstIndex(where: { $0.id == updated.id }) {
                serverTodos[idx] = updated
            }
            try? drafts.storeCachedTodos(serverTodos)
            todos = PendingSyncOp.applyTodos(ops: pendingSyncOps, to: serverTodos, me: me)
            lastSyncedAt = .now
            return updated
        } catch {
            serverTodos = previousServer
            todos = previousTodos
            throw error
        }
    }

    /// Optimistically reorders independent child tasks under `parentTaskId`, persists via
    /// `PUT /api/tasks/{id}/children/order`, and rolls back on failure.
    func reorderChildTasks(
        parentTaskId: String,
        orderedIds: [String]
    ) async throws -> [PhoneTodo] {
        guard network.isOnline else {
            throw APIError.server("离线状态下暂不支持拖拽排序，请联网后重试")
        }
        let previousServer = serverTodos
        let previousTodos = todos

        let rankById = Dictionary(uniqueKeysWithValues: orderedIds.enumerated().map { ($0.element, $0.offset) })
        let childSet = Set(orderedIds)
        let reorderedChildren = orderedIds.compactMap { cid in serverTodos.first { $0.id == cid } }
        var nextServer: [PhoneTodo] = []
        var insertedChildren = false
        for item in serverTodos {
            if childSet.contains(item.id) {
                if !insertedChildren {
                    nextServer.append(contentsOf: reorderedChildren)
                    insertedChildren = true
                }
            } else {
                nextServer.append(item)
            }
        }
        _ = rankById
        serverTodos = nextServer
        todos = PendingSyncOp.applyTodos(ops: pendingSyncOps, to: serverTodos, me: me)

        do {
            let updated = try await api.reorderChildTasks(parentTaskId, orderedIds: orderedIds)
            for child in updated {
                if let idx = serverTodos.firstIndex(where: { $0.id == child.id }) {
                    serverTodos[idx] = child
                }
            }
            try? drafts.storeCachedTodos(serverTodos)
            todos = PendingSyncOp.applyTodos(ops: pendingSyncOps, to: serverTodos, me: me)
            lastSyncedAt = .now
            return updated
        } catch {
            serverTodos = previousServer
            todos = previousTodos
            throw error
        }
    }

    @discardableResult
    func saveTodoLocalFirst(_ draft: TodoDraft) async throws -> Bool {
        if !network.isOnline {
            upsertSyncOp(.saveTodo(draft))
            todos = PendingSyncOp.applyTodos(ops: pendingSyncOps, to: serverTodos, me: me)
            loadedTodos = true
            return false
        }
        do {
            let saved = try await api.saveTodo(draft, account: account, me: me)
            removeSyncOp(id: "todo:" + draft.id)
            if let idx = serverTodos.firstIndex(where: { $0.id == saved.id }) {
                serverTodos[idx] = saved
            } else {
                serverTodos.insert(saved, at: 0)
            }
            try? drafts.storeCachedTodos(serverTodos)
            todos = PendingSyncOp.applyTodos(ops: pendingSyncOps, to: serverTodos, me: me)
            loadedTodos = true
            lastSyncedAt = .now
            return true
        } catch {
            if error.isNetworkError {
                upsertSyncOp(.saveTodo(draft))
                todos = PendingSyncOp.applyTodos(ops: pendingSyncOps, to: serverTodos, me: me)
                loadedTodos = true
                return false
            }
            throw error
        }
    }

    @discardableResult
    func saveAgendaLocalFirst(_ draft: AgendaDraft, delete: Bool = false) async throws -> Bool {
        // Deleting a brand-new agenda item that has never reached the server cancels it locally with zero network call.
        if delete && draft.revision == 0 && pendingSyncOps.contains(where: { $0.id == "agenda:" + draft.id }) {
            removeSyncOp(id: "agenda:" + draft.id)
            recomputeAllOverlays()
            return true
        }
        let targetDays = Set([draft.occurrence, WorkDate.day(draft.start)])
        if !network.isOnline {
            upsertSyncOp(.saveAgenda(draft, delete: delete))
            for day in targetDays {
                agendaByDay[day] = PendingSyncOp.applyAgenda(ops: pendingSyncOps, to: serverAgendaByDay[day] ?? [], day: day)
            }
            agendaRevision += 1
            return false
        }
        do {
            try await api.saveAgenda(draft, delete: delete)
            removeSyncOp(id: "agenda:" + draft.id)
            lastSyncedAt = .now
            for day in targetDays {
                await refreshAgenda(day: day)
            }
            return true
        } catch {
            if error.isNetworkError {
                upsertSyncOp(.saveAgenda(draft, delete: delete))
                for day in targetDays {
                    agendaByDay[day] = PendingSyncOp.applyAgenda(ops: pendingSyncOps, to: serverAgendaByDay[day] ?? [], day: day)
                }
                agendaRevision += 1
                return false
            }
            throw error
        }
    }

    func isUnsyncedLocalNote(_ note: Note) -> Bool {
        !serverNotes.contains(where: { $0.id == note.id })
            && note.rev == nil
            && pendingNoteDraft(id: note.id)?.revision == nil
    }

    @discardableResult
    func deleteNote(_ note: Note) async throws -> String {
        let opKey = "note:" + note.id
        // Case A: 纯本机新建、从未落库服务端的小记 -> 零网络请求直删。
        if isUnsyncedLocalNote(note) {
            removeSyncOp(id: opKey)
            if let localDraft = localNotes.first(where: { $0.id == note.id }) {
                try? drafts.discard(localDraft)
            }
            notes = PendingSyncOp.applyNotes(ops: pendingSyncOps, to: serverNotes, me: me)
            refreshDrafts()
            clearNoteConversionReferences(noteId: note.id)
            return "已删除未同步小记"
        }

        // Case B: 已同步服务端小记 -> 离线守卫 + 乐观更新 + 404 幂等 + 非 404 完整回滚。
        guard network.isOnline else {
            throw APIError.server("当前离线，联网后才能移入回收站")
        }

        let prevServerNotes = serverNotes
        let prevPendingOp = pendingSyncOps.first(where: { $0.id == opKey })
        let prevLocalDraft = localNotes.first(where: { $0.id == note.id })

        notesRequest += 1
        serverNotes.removeAll { $0.id == note.id }
        pendingSyncOps.removeAll { $0.id == opKey }
        notes = PendingSyncOp.applyNotes(ops: pendingSyncOps, to: serverNotes, me: me)

        do {
            try await api.deleteNote(id: note.id)
        } catch APIError.notFound {
            // 已在其他设备删除，按幂等成功收尾。
        } catch {
            serverNotes = prevServerNotes
            if let prevPendingOp, !pendingSyncOps.contains(where: { $0.id == prevPendingOp.id }) {
                pendingSyncOps.append(prevPendingOp)
            }
            try? drafts.storeCachedNotes(serverNotes)
            try? drafts.storePendingSyncOps(pendingSyncOps)
            notes = PendingSyncOp.applyNotes(ops: pendingSyncOps, to: serverNotes, me: me)
            throw error
        }

        try? drafts.storeCachedNotes(serverNotes)
        try? drafts.storePendingSyncOps(pendingSyncOps)
        if let prevLocalDraft {
            try? drafts.discard(prevLocalDraft)
        }
        refreshDrafts()
        clearNoteConversionReferences(noteId: note.id)
        lastSyncedAt = .now
        return "小记已移入回收站，7 天内可恢复"
    }

    func saveNoteLocalFirst(_ draft: NoteDraft) async throws -> (note: Note, synced: Bool) {
        if !network.isOnline {
            let existing = serverNotes.first { $0.id == draft.id } ?? notes.first { $0.id == draft.id }
            let optimistic = Note.optimistic(from: draft, existing: existing, me: me)
            upsertSyncOp(.saveNote(draft))
            try? drafts.discard(draft)
            notes = PendingSyncOp.applyNotes(ops: pendingSyncOps, to: serverNotes, me: me)
            loadedNotes = true
            refreshDrafts()
            if let room = draft.sourceRoom, !draft.resolvedSourceSeqs.isEmpty {
                for seq in draft.resolvedSourceSeqs {
                    markConvertedToNote(room: room, seq: seq, noteId: draft.id)
                }
            }
            return (optimistic, false)
        }
        do {
            let saved = try await api.save(draft)
            guard saved.author == me else { throw APIError.invalidResponse }
            removeSyncOp(id: "note:" + draft.id)
            try? drafts.discard(draft)
            accept(saved)
            lastSyncedAt = .now
            if let room = draft.sourceRoom, !draft.resolvedSourceSeqs.isEmpty {
                let seqs = draft.resolvedSourceSeqs
                for seq in seqs {
                    markConvertedToNote(room: room, seq: seq, noteId: saved.id)
                }
                await pushConversions(room: room, seqs: seqs, kind: .note, targetId: saved.id)
            }
            return (saved, true)
        } catch {
            if error.isNetworkError {
                let existing = serverNotes.first { $0.id == draft.id } ?? notes.first { $0.id == draft.id }
                let optimistic = Note.optimistic(from: draft, existing: existing, me: me)
                upsertSyncOp(.saveNote(draft))
                try? drafts.discard(draft)
                notes = PendingSyncOp.applyNotes(ops: pendingSyncOps, to: serverNotes, me: me)
                loadedNotes = true
                refreshDrafts()
                if let room = draft.sourceRoom, !draft.resolvedSourceSeqs.isEmpty {
                    for seq in draft.resolvedSourceSeqs {
                        markConvertedToNote(room: room, seq: seq, noteId: draft.id)
                    }
                }
                return (optimistic, false)
            }
            throw error
        }
    }

    // MARK: - Background Sync Engine

    func syncPendingOps(forceRetryFailed: Bool = false) async {
        guard !syncingLocal, !pendingSyncOps.isEmpty, network.isOnline else { return }
        syncingLocal = true
        defer { syncingLocal = false }

        let orderedIDs = pendingSyncOps.sorted { $0.createdAt < $1.createdAt }.map(\.id)
        var agendaDaysToRefresh = Set<String>()

        for opID in orderedIDs {
            guard !Task.isCancelled, network.isOnline else { break }
            guard let index = pendingSyncOps.firstIndex(where: { $0.id == opID }) else { continue }
            let op = pendingSyncOps[index]
            if op.status.isConflict { continue }
            if case .failed = op.status, !forceRetryFailed { continue }

            pendingSyncOps[index].status = .syncing
            pendingSyncOps[index].attempts += 1
            pendingSyncOps[index].updatedAt = .now
            try? drafts.storePendingSyncOps(pendingSyncOps)

            do {
                switch op.kind {
                case .saveTodo(let draft):
                    let saved = try await api.saveTodo(draft, account: account, me: me)
                    removeSyncOp(id: opID)
                    if let idx = serverTodos.firstIndex(where: { $0.id == saved.id }) {
                        serverTodos[idx] = saved
                    } else {
                        serverTodos.insert(saved, at: 0)
                    }
                    try? drafts.storeCachedTodos(serverTodos)
                    todos = PendingSyncOp.applyTodos(ops: pendingSyncOps, to: serverTodos, me: me)
                    loadedTodos = true
                    if let room = draft.sourceRoom, !draft.resolvedSourceSeqs.isEmpty {
                        let seqs = draft.resolvedSourceSeqs
                        for seq in seqs {
                            markConvertedToTodo(room: room, seq: seq, todoId: saved.id)
                        }
                        await pushConversions(room: room, seqs: seqs, kind: .todo, targetId: saved.id)
                    }
                    lastSyncedAt = .now

                case .saveAgenda(let draft, let delete):
                    try await api.saveAgenda(draft, delete: delete)
                    removeSyncOp(id: opID)
                    agendaDaysToRefresh.insert(draft.occurrence)
                    agendaDaysToRefresh.insert(WorkDate.day(draft.start))
                    lastSyncedAt = .now

                case .saveNote(let draft):
                    let saved = try await api.save(draft)
                    guard saved.author == me else { throw APIError.invalidResponse }
                    removeSyncOp(id: opID)
                    accept(saved)
                    if let room = draft.sourceRoom, !draft.resolvedSourceSeqs.isEmpty {
                        let seqs = draft.resolvedSourceSeqs
                        for seq in seqs {
                            markConvertedToNote(room: room, seq: seq, noteId: saved.id)
                        }
                        await pushConversions(room: room, seqs: seqs, kind: .note, targetId: saved.id)
                    }
                    lastSyncedAt = .now
                }
            } catch APIError.unauthorized {
                setSyncOpStatus(opID, .pending)
                break
            } catch {
                if error.isNetworkError {
                    setSyncOpStatus(opID, .pending)
                    break
                }
                if isConflictError(error, for: op.kind) {
                    moveToLocalDraft(op.kind)
                    setSyncOpStatus(opID, .conflict(error.localizedDescription))
                    recomputeAllOverlays()
                } else {
                    setSyncOpStatus(opID, .failed(error.localizedDescription))
                }
            }
        }

        for day in agendaDaysToRefresh where network.isOnline {
            await refreshAgenda(day: day)
        }
    }

    private func setSyncOpStatus(_ id: String, _ status: PendingSyncOp.Status) {
        guard let index = pendingSyncOps.firstIndex(where: { $0.id == id }) else { return }
        pendingSyncOps[index].status = status
        pendingSyncOps[index].updatedAt = .now
        try? drafts.storePendingSyncOps(pendingSyncOps)
    }

    private func isConflictError(_ error: Error, for kind: PendingSyncOp.Kind) -> Bool {
        if let apiError = error as? APIError {
            if apiError == .conflict { return true }
            if case .server(let message) = apiError {
                return message.contains("已更新") || message.contains("冲突") || message.contains("已在其他设备")
            }
        }
        return false
    }

    private func moveToLocalDraft(_ kind: PendingSyncOp.Kind) {
        switch kind {
        case .saveTodo(let draft):
            try? drafts.keep(draft)
        case .saveAgenda(let draft, let delete):
            if !delete { try? drafts.keep(draft) }
        case .saveNote(let draft):
            try? drafts.store(draft)
            refreshDrafts()
        }
    }

    // MARK: - Refresh, Warmup & Cache Maintenance

    func refreshDrafts() {
        do { localNotes = try drafts.notes(); draftError = nil }
        catch { draftError = "无法读取本机草稿，请检查设备存储" }
    }

    var quickNoteDraft: NoteDraft? {
        localNotes.first {
            $0.revision == nil && $0.reviewDay == nil && (!$0.text.trimmed.isEmpty || !$0.title.trimmed.isEmpty)
        }
    }

    var hasQuickNoteDraft: Bool {
        quickNoteDraft != nil
    }

    func openQuickNoteDraft(defaultTag: String? = nil) -> NoteDraft {
        refreshDrafts()
        if let existing = quickNoteDraft {
            return existing
        }
        return NoteDraft(labels: defaultTag ?? "")
    }

    func storeNoteDraft(_ draft: NoteDraft) throws {
        let hasContent = !draft.text.trimmed.isEmpty || !draft.title.trimmed.isEmpty
        if draft.revision == nil && !hasContent {
            try drafts.discard(draft)
        } else {
            try drafts.store(draft)
        }
        refreshDrafts()
    }

    func discardNoteDraft(_ draft: NoteDraft) throws {
        try drafts.discard(draft)
        refreshDrafts()
    }

    func pauseInbox() {
        inboxRequest += 1
        inboxEtag = nil
        if inbox.onlineByMember != nil { inbox.onlineByMember = nil }
        if inbox.activityByMember != nil { inbox.activityByMember = nil }
        if inbox.presenceByMember != nil { inbox.presenceByMember = nil }
        if inbox.typingByRoom != nil { inbox.typingByRoom = nil }
        presenceVersionByMember.removeAll()
        for task in typingExpiryTasks.values { task.cancel() }
        typingExpiryTasks.removeAll()
        typingByRoom.removeAll()
        stopAllOutgoingTyping()
    }

    func refreshInbox() async {
        _ = await refreshInboxCheckingChanges()
    }

    @discardableResult
    func refreshInboxCheckingChanges() async -> Bool {
        inboxRequest += 1
        let request = inboxRequest
        let effectiveEtag = (loadedInbox && localReadGuards.isEmpty) ? inboxEtag : nil
        do {
            let response: ConditionalGet<Inbox> = try await api.getConditional(
                "/api/conversations?client=ios",
                etag: effectiveEtag,
                as: Inbox.self
            )
            guard !Task.isCancelled, request == inboxRequest else { return false }
            switch response {
            case .notModified(let tag):
                if let tag { inboxEtag = tag }
                if inboxError != nil { inboxError = nil }
                if !loadedInbox { loadedInbox = true }
                revalidateActiveDirectCallAlertAgainstInbox()
                return false
            case .modified(let rawResult, let tag):
                let previousRooms = Dictionary(uniqueKeysWithValues: inbox.rooms.map { ($0.id, $0) })
                let sanitized = Self.stripLegacyTopics(from: rawResult).inbox
                let result = applyLocalReadGuards(to: sanitized, pruneConverged: true)
                inboxEtag = localReadGuards.isEmpty ? tag : nil
                let changed = inbox != result
                let peopleChanged = inbox.people != result.people
                if peopleChanged { indexPeople(result.people) }
                if changed { inbox = result }
                revalidateActiveDirectCallAlertAgainstInbox()
                if let snapshot = result.typingByRoom {
                    syncTypingSnapshot(snapshot)
                } else {
                    for room in result.rooms where room.direct {
                        if let prev = previousRooms[room.id],
                           room.lastSeq > prev.lastSeq,
                           room.unread > prev.unread,
                           let peer = peerByRoom[room.id] {
                            clearTyping(in: room.id, memberId: peer.memberId)
                        }
                    }
                }
                if inboxError != nil { inboxError = nil }
                if result.rooms != persistedInboxRooms || result.people != persistedInboxPeople {
                    persistedInboxRooms = result.rooms
                    persistedInboxPeople = result.people
                    try? drafts.storeCachedInbox(result)
                    let allowed = Set(result.rooms.map(\.id))
                    for key in timelines.keys where !allowed.contains(key) {
                        timelines.removeValue(forKey: key)
                        persistedSnapshots.removeValue(forKey: key)
                        timelineOrder.removeAll { $0 == key }
                    }
                    botsByRoom = botsByRoom.filter { allowed.contains($0.key) }
                    let oldConversionsCount = messageConversions.count
                    messageConversions = messageConversions.filter { allowed.contains($0.key) }
                    if messageConversions.count != oldConversionsCount {
                        persistMessageConversions()
                    }
                    drafts.pruneCachedTimelines(keeping: allowed)
                }
                if changed || !loadedInbox { inboxRevision += 1 }
                if !loadedInbox { loadedInbox = true }
                return changed
            }
        } catch {
            guard !Task.isCancelled, request == inboxRequest else { return false }
            if inboxError != error.localizedDescription { inboxError = error.localizedDescription }
        }
        if !loadedInbox { loadedInbox = true }
        return false
    }

    @discardableResult
    func refreshTodos() async -> Error? {
        todosRequest += 1
        let request = todosRequest
        do {
            let result = try await api.myTodos(me)
            guard !Task.isCancelled, request == todosRequest else { return nil }
            serverTodos = result
            try? drafts.storeCachedTodos(result)
            todos = PendingSyncOp.applyTodos(ops: pendingSyncOps, to: result, me: me)
            loadedTodos = true
            return nil
        } catch {
            return error
        }
    }

    @discardableResult
    func refreshAgenda(day: String) async -> Error? {
        do {
            let result = try await api.agenda(day)
            guard !Task.isCancelled else { return nil }
            storeAgenda(result, for: day)
            return nil
        } catch {
            if error.isNotFoundError { return nil }
            return error
        }
    }

    @discardableResult
    func refreshAgendaRange(days: [String]) async -> Error? {
        guard let from = days.first, let to = days.last else { return nil }
        do {
            let items = try await api.agenda(from: from, to: to)
            guard !Task.isCancelled else { return nil }
            for day in days {
                let matched = items.filter { PendingSyncOp.agendaMatches(entry: $0.entry, occurrence: $0.occurrence, day: day) }
                serverAgendaByDay[day] = matched
                agendaByDay[day] = PendingSyncOp.applyAgenda(ops: pendingSyncOps, to: matched, day: day)
            }
            trimAgendaCache(keeping: from)
            try? drafts.storeCachedAgenda(serverAgendaByDay)
            agendaRevision += 1
            return nil
        } catch {
            if error.isNotFoundError { return nil }
            return error
        }
    }

    @discardableResult
    func refreshExternalFeeds(from: String, to: String) async -> Error? {
        do {
            let feeds = try await api.agendaFeeds(from: from, to: to)
            guard !Task.isCancelled else { return nil }
            storeExternalFeeds(feeds, from: from, to: to)
            return nil
        } catch {
            if error.isNotFoundError { return nil }
            return error
        }
    }

    func refreshContacts() async {
        do {
            let result: [Member] = try await api.get("/api/conversations/contacts")
            guard !Task.isCancelled else { return }
            let filtered = result.filter { $0.id != me }
            contacts = filtered
            try? drafts.storeCachedContacts(filtered)
        } catch {
            // Keep cached contacts on failure.
        }
    }

    func refreshNotes() async {
        notesRequest += 1
        let request = notesRequest
        do {
            let result = try await api.notes(member: me)
            guard request == notesRequest else { return }
            let known = Dictionary(serverNotes.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            let merged = result.map { item in
                if let old = known[item.id], (old.rev ?? 0) > (item.rev ?? 0) { return old }
                return item
            }
            serverNotes = merged
            try? drafts.storeCachedNotes(merged)
            notes = PendingSyncOp.applyNotes(ops: pendingSyncOps, to: merged, me: me)
            notesError = nil
        } catch {
            guard !Task.isCancelled, request == notesRequest else { return }
            notesError = error.localizedDescription
        }
        loadedNotes = true
    }

    func storeNoteDetail(_ note: Note) {
        if let index = serverNotes.firstIndex(where: { $0.id == note.id }) {
            let existing = serverNotes[index]
            if (existing.rev ?? 0) > (note.rev ?? 0) { return }
            serverNotes[index] = note
        } else {
            serverNotes.insert(note, at: 0)
        }
        try? drafts.storeCachedNotes(serverNotes)
        notes = PendingSyncOp.applyNotes(ops: pendingSyncOps, to: serverNotes, me: me)
    }

    func accept(_ note: Note) {
        notesRequest += 1
        serverNotes.removeAll { $0.id == note.id }
        serverNotes.insert(note, at: 0)
        try? drafts.storeCachedNotes(serverNotes)
        notes = PendingSyncOp.applyNotes(ops: pendingSyncOps, to: serverNotes, me: me)
        loadedNotes = true
        refreshDrafts()
    }

    func warmLocalCachesIfNeeded() async {
        guard network.isOnline else { return }
        if let lastWarmAt, Date.now.timeIntervalSince(lastWarmAt) < 300 { return }
        lastWarmAt = .now
        let today = WorkDate.day()
        async let t: Error? = refreshTodos()
        async let n: Void = refreshNotes()
        async let a: Error? = refreshAgenda(day: today)
        async let c: Void = refreshContacts()
        async let m: Void = migrateLegacyConversionsIfNeeded()
        _ = await (t, n, a, c, m)
    }

    func handleNetworkReconnect() async {
        await syncPendingOps()
        retryNetworkFailedOnReconnect()
        await refreshInbox()
    }

    func syncAllNow() async {
        await syncPendingOps(forceRetryFailed: true)
        retryNetworkFailedOnReconnect()
        let today = WorkDate.day()
        async let i: Void = refreshInbox()
        async let t: Error? = refreshTodos()
        async let n: Void = refreshNotes()
        async let a: Error? = refreshAgenda(day: today)
        _ = await (i, t, n, a)
        lastSyncedAt = .now
    }

    func clearMediaCache() async throws {
        try await mediaCache.removeAll()
        #if os(iOS)
        avatars.clearMemory()
        thumbnails.clearMemory()
        #endif
    }

    // MARK: - WeRead (weread-v1)

    func refreshWeReadBinding() async {
        guard network.isOnline else { return }
        do {
            let status = try await api.weReadBinding()
            guard !Task.isCancelled else { return }
            weReadBinding = status
            if !status.bound {
                weReadOverview = nil
            }
        } catch {
            guard !Task.isCancelled else { return }
            if error.isNotFoundError {
                weReadBinding = WeReadBindingStatus(bound: false, keyHint: nil, shareReadingEnabled: false, lastSyncedAt: nil)
                weReadOverview = nil
            }
        }
        weReadLoaded = true
    }

    @discardableResult
    func refreshWeReadOverview(refresh: Bool = false) async throws -> WeReadOverview {
        guard network.isOnline else {
            throw APIError.server("当前离线，联网后再刷新阅读书房")
        }
        let overview = try await api.weReadOverview(refresh: refresh)
        guard !Task.isCancelled else { return overview }
        weReadOverview = overview
        return overview
    }

    func refreshWeReadSummaryIfBound() async {
        await refreshWeReadBinding()
        guard isWeReadBound, network.isOnline else { return }
        if let overview = try? await api.weReadOverview(refresh: false), !Task.isCancelled {
            weReadOverview = overview
        }
    }

    @discardableResult
    func bindWeRead(apiKey: String, shareReadingEnabled: Bool = true) async throws -> WeReadBindingStatus {
        guard network.isOnline else {
            throw APIError.server("当前离线，联网后才能连接微信读书")
        }
        let status = try await api.updateWeReadBinding(.bind(apiKey: apiKey, shareReadingEnabled: shareReadingEnabled))
        weReadBinding = status
        weReadLoaded = true
        if status.bound {
            if let overview = try? await api.weReadOverview(refresh: false) {
                weReadOverview = overview
            }
        } else {
            weReadOverview = nil
        }
        return status
    }

    @discardableResult
    func setWeReadShareReadingEnabled(_ enabled: Bool) async throws -> WeReadBindingStatus {
        guard network.isOnline else {
            throw APIError.server("当前离线，联网后才能修改共享设置")
        }
        let status = try await api.updateWeReadBinding(.toggleShare(enabled: enabled))
        weReadBinding = status
        return status
    }

    func unbindWeRead() async throws {
        guard network.isOnline else {
            throw APIError.server("当前离线，联网后才能解除绑定")
        }
        try await api.unbindWeRead()
        weReadBinding = WeReadBindingStatus(bound: false, keyHint: nil, shareReadingEnabled: false, lastSyncedAt: nil)
        weReadOverview = nil
        weReadLoaded = true
    }

    // MARK: - Auto-Evolve (auto-evolve-v1)

    func loadLocalAutoEvolveHistory() {
        let local = AutoEvolveHistoryStore.load(memberId: me)
        let serverRecent = autoEvolveCurrent?.recent ?? []
        autoEvolveHistory = AutoEvolveHistoryStore.merge(serverRecent: serverRecent, localCached: local)
    }

    @discardableResult
    func refreshAutoEvolveCurrent() async throws -> AutoEvolveCurrentResponse {
        guard network.isOnline else {
            loadLocalAutoEvolveHistory()
            throw APIError.server("当前处于离线状态，联网后可读取或控制自进化会话")
        }
        let snapshot = try await api.autoEvolveCurrent()
        guard !Task.isCancelled else { return snapshot }
        autoEvolveCurrent = snapshot
        autoEvolveHistory = AutoEvolveHistoryStore.mergeAndPersist(
            serverRecent: snapshot.recent,
            memberId: me
        )
        return snapshot
    }

    func refreshAutoEvolveStatusQuietly() async {
        guard network.isOnline else {
            loadLocalAutoEvolveHistory()
            return
        }
        if let snapshot = try? await api.autoEvolveCurrent(), !Task.isCancelled {
            autoEvolveCurrent = snapshot
            autoEvolveHistory = AutoEvolveHistoryStore.mergeAndPersist(
                serverRecent: snapshot.recent,
                memberId: me
            )
        }
    }

    @discardableResult
    func startAutoEvolve(_ request: StartAutoEvolveRequest) async throws -> AutoEvolveRun {
        guard network.isOnline else {
            throw APIError.server("当前处于离线状态，联网后才能开启自进化")
        }
        let run = try await api.startAutoEvolve(request)
        let recent = autoEvolveCurrent?.recent ?? []
        let quotaHint = autoEvolveCurrent?.quotaHint ?? .empty
        autoEvolveCurrent = AutoEvolveCurrentResponse(
            active: run,
            recent: recent,
            quotaHint: quotaHint,
            orcaOnline: run.orcaOnline
        )
        return run
    }

    @discardableResult
    func stopAutoEvolve(runId: String) async throws -> AutoEvolveRun {
        guard network.isOnline else {
            throw APIError.server("当前处于离线状态，联网后才能触发紧急停止")
        }
        let updated = try await api.stopAutoEvolve(runId: runId)
        let prevRecent = autoEvolveCurrent?.recent ?? []
        let quotaHint = autoEvolveCurrent?.quotaHint ?? .empty
        if updated.status.isActive {
            autoEvolveCurrent = AutoEvolveCurrentResponse(
                active: updated,
                recent: prevRecent,
                quotaHint: quotaHint,
                orcaOnline: updated.orcaOnline
            )
        } else {
            let nextRecent = [updated] + prevRecent.filter { $0.id != updated.id }
            autoEvolveCurrent = AutoEvolveCurrentResponse(
                active: nil,
                recent: Array(nextRecent.prefix(10)),
                quotaHint: quotaHint,
                orcaOnline: updated.orcaOnline
            )
            autoEvolveHistory = AutoEvolveHistoryStore.mergeAndPersist(
                serverRecent: nextRecent,
                memberId: me
            )
        }
        return updated
    }

    @discardableResult
    func importNoteToWeRead(noteId: String) async throws -> WeReadImportFileResponse {
        guard network.isOnline else {
            throw APIError.server("当前离线，联网后才能送到微信读书")
        }
        let response = try await api.importToWeRead(sourceType: .note, sourceId: noteId)
        guard response.ok else {
            throw APIError.server("导入微信读书失败，请稍后重试")
        }
        return response
    }

    @discardableResult
    func collectWeReadQuoteToNote(_ payload: WeReadQuoteCardPayload, roomId: String, seq: Int) async throws -> String {
        let draft = WeReadPresentation.buildNoteDraft(fromQuote: payload, roomId: roomId, seq: seq)
        let (_, synced) = try await saveNoteLocalFirst(draft)
        return synced ? "已收藏到小记" : "已保存本机小记，联网后自动同步"
    }

    // MARK: - Knowledge Base Read-Only & Unified Search

    func refreshKnowledge() async {
        guard network.isOnline else {
            if !loadedKnowledge {
                knowledgeError = "当前离线，联网后可浏览知识库目录与文档"
            }
            return
        }
        knowledgeError = nil
        do {
            async let kbsReq = api.knowledgeBases()
            async let docsReq = api.docCatalog()
            let (kbs, docs) = try await (kbsReq, docsReq)
            knowledgeBases = KnowledgeTreeBuilder.browsableBases(from: kbs)
            knowledgeDocs = docs.filter { $0.kbId != "kb-notes" }
            loadedKnowledge = true
        } catch {
            knowledgeError = error.localizedDescription
        }
    }

    func loadKnowledgeDoc(id: String) async throws -> KnowledgeDoc {
        guard network.isOnline else {
            if let cached = knowledgeDocs.first(where: { $0.id == id }), cached.hasBody {
                return cached
            }
            throw APIError.server("当前离线，无法拉取文档正文")
        }
        let doc = try await api.knowledgeDoc(id: id)
        if let idx = knowledgeDocs.firstIndex(where: { $0.id == doc.id }) {
            knowledgeDocs[idx] = doc
        } else {
            knowledgeDocs.append(doc)
        }
        return doc
    }

    @discardableResult
    func importDocToWeRead(docId: String) async throws -> WeReadImportFileResponse {
        guard network.isOnline else {
            throw APIError.server("当前离线，联网后才能送到微信读书")
        }
        if !weReadLoaded {
            await refreshWeReadBinding()
        }
        guard isWeReadBound else {
            throw APIError.server("尚未连接微信读书，请先在「设置 → 微信读书」完成绑定")
        }
        let response = try await api.importToWeRead(sourceType: .doc, sourceId: docId)
        guard response.ok else {
            throw APIError.server("导入微信读书失败，请稍后重试")
        }
        return response
    }

    func refreshUnifiedSearchSources() async {
        guard network.isOnline else { return }
        await withTaskGroup(of: Void.self) { group in
            if !loadedInbox {
                group.addTask { await self.refreshInbox() }
            }
            if !loadedNotes {
                group.addTask { await self.refreshNotes() }
            }
            if !loadedTodos {
                group.addTask {
                    if let list: [PhoneTodo] = try? await self.api.get("/api/tasks") {
                        await MainActor.run {
                            self.todos = list
                            self.loadedTodos = true
                        }
                    }
                }
            }
            if !loadedKnowledge {
                group.addTask { await self.refreshKnowledge() }
            }
            if voiceRecordingsCache.isEmpty {
                group.addTask {
                    if let recs = try? await self.api.voiceRecordings() {
                        await MainActor.run {
                            self.voiceRecordingsCache = recs
                        }
                    }
                }
            }
            group.addTask { await self.refreshWeReadSummaryIfBound() }
        }
    }

    func buildUnifiedSearchCorpus() -> UnifiedSearchCorpus {
        let kbNameById = Dictionary(uniqueKeysWithValues: knowledgeBases.map { ($0.id, $0.name) })
        var folderNameById: [String: String] = [:]
        for kb in knowledgeBases {
            for folder in kb.folders {
                folderNameById[folder.id] = folder.name
            }
        }

        let roomEntries: [UnifiedSearchCorpus.RoomEntry] = inbox.rooms.map { room in
            UnifiedSearchCorpus.RoomEntry(
                id: room.id,
                title: roomTitle(for: room),
                direct: room.direct,
                preview: room.previewText,
                updatedAt: room.updatedAt
            )
        }

        let todoEntries: [UnifiedSearchCorpus.TodoEntry] = todos.map { todo in
            UnifiedSearchCorpus.TodoEntry(
                id: todo.id,
                title: todo.title,
                desc: todo.desc ?? "",
                projectName: todo.project?.trimmed.isEmpty == false ? todo.project! : "收集箱",
                status: todo.done ? "已完成" : (todo.status.trimmed.isEmpty ? "进行中" : todo.status),
                updatedAt: todo.due
            )
        }

        let noteEntries: [UnifiedSearchCorpus.NoteEntry] = notes.map { note in
            UnifiedSearchCorpus.NoteEntry(
                id: note.id,
                title: note.heading,
                body: note.displayBodyText,
                tags: note.tags ?? [],
                updatedAt: note.updated
            )
        }

        let kbEntries: [UnifiedSearchCorpus.KBDocEntry] = knowledgeDocs.map { doc in
            let kbId = doc.kbId ?? ""
            return UnifiedSearchCorpus.KBDocEntry(
                docId: doc.id,
                kbId: kbId,
                kbName: kbNameById[kbId] ?? "知识库",
                folderName: doc.folderId.flatMap { folderNameById[$0] },
                title: doc.displayTitle,
                body: doc.plainExcerpt,
                tags: doc.tags ?? [],
                updatedAt: doc.updated
            )
        }

        let voiceEntries: [UnifiedSearchCorpus.VoiceEntry] = voiceRecordingsCache.map { rec in
            UnifiedSearchCorpus.VoiceEntry(
                id: rec.id,
                title: rec.title,
                excerpt: rec.excerpt ?? "",
                recordedLabel: VoiceRecordingPresentation.formatRecordedAt(ms: rec.recordedAt, fallback: rec.createdAt),
                updatedAt: rec.createdAt
            )
        }

        let wereadEntries: [UnifiedSearchCorpus.WeReadEntry] = (weReadOverview?.books ?? [])
            .filter { !$0.secret }
            .map { book in
                UnifiedSearchCorpus.WeReadEntry(
                    bookId: book.bookId,
                    title: book.title,
                    author: book.author,
                    noteSummary: book.author.trimmed.isEmpty
                        ? "微信读书 · \(book.effectiveNoteCount) 条划线笔记"
                        : "\(book.author) · \(book.effectiveNoteCount) 条划线笔记",
                    noteCount: book.effectiveNoteCount,
                    updatedAt: book.updatedAt
                )
            }

        return UnifiedSearchCorpus(
            rooms: roomEntries,
            todos: todoEntries,
            notes: noteEntries,
            kbDocs: kbEntries,
            voiceRecordings: voiceEntries,
            wereadBooks: wereadEntries
        )
    }

    // MARK: - Daily / Weekly Review Aggregation & Actions

    func refreshDailyReviewSources() async {
        guard network.isOnline else { return }
        await withTaskGroup(of: Void.self) { group in
            group.addTask {
                if let list: [PhoneTodo] = try? await self.api.get("/api/tasks") {
                    await MainActor.run {
                        self.todos = list
                        self.loadedTodos = true
                    }
                }
            }
            group.addTask { await self.refreshNotes() }
            group.addTask { await self.refreshWeReadSummaryIfBound() }
            group.addTask {
                if let recs = try? await self.api.voiceRecordings() {
                    await MainActor.run {
                        self.voiceRecordingsCache = recs
                    }
                }
            }
            group.addTask { _ = try? await self.refreshAutoEvolveCurrent() }
        }
    }

    @discardableResult
    func saveDailyReviewAsNote(_ snapshot: DailyReviewSnapshot) async throws -> String {
        let draft = DailyReviewFormatter.noteDraft(for: snapshot)
        let (_, synced) = try await saveNoteLocalFirst(draft)
        return synced ? "已存为复盘小记" : "已存本机复盘小记，联网后自动同步"
    }

    func sendDailyReviewToSelf(_ snapshot: DailyReviewSnapshot) async throws {
        guard network.isOnline else {
            throw APIError.server("当前处于离线状态，联网后才能发送到「我」")
        }
        let roomId = try await api.ensureSelfChat()
        let body = DailyReviewFormatter.selfChatMessage(for: snapshot)
        _ = try await api.sendPresetMessage(in: roomId, body: body)
    }
}
