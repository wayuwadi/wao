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

    func rememberEmoji(_ emoji: ChatEmoji) {
        guard emoji.daily != true, recentEmoji.first?.id != emoji.id else { return }
        recentEmoji = ChatEmoji.recent([emoji.key] + recentEmoji.map(\.key))
        try? drafts.storeRecentEmoji(recentEmoji.map(\.key))
    }

    @Published var banner: MessageAlert?
    @Published var notificationRoom: String?
    @Published var editingNote = false
    @Published var inbox = Inbox(rooms: [], people: [])
    @Published var notes: [Note] = []
    @Published var inboxError: String?
    @Published var notesError: String?
    @Published var loadedInbox = false
    @Published var loadedNotes = false
    @Published var localNotes: [NoteDraft] = []
    @Published var draftError: String?
    @Published private(set) var inboxRevision = 0
    @Published var todos: [PhoneTodo] = []
    @Published var loadedTodos = false
    @Published var contacts: [Member] = []
    @Published private(set) var agendaRevision = 0
    @Published private(set) var externalFeedsRevision = 0
    @Published private(set) var pendingSyncOps: [PendingSyncOp] = []
    @Published private(set) var syncingLocal = false
    @Published private(set) var lastSyncedAt: Date?
    @Published private(set) var messageConversions: [String: [Int: MessageConversion]] = [:]
    struct ConversionUpdate: Equatable {
        let roomId: String
        let seqs: [Int]
        let items: [MessageConversionItem]?
    }
    @Published private(set) var conversionEventTick = 0
    @Published private(set) var lastConversionEvent: APIClient.ConversationEvent?
    @Published private(set) var lastConversionUpdate: ConversionUpdate?
    static let maxOrcaSelectMessages = 60
    @Published private(set) var orcaNodes: [OrcaNode] = []
    @Published private(set) var topics: [TopicListItem] = []
    @Published private(set) var topicEventTick = 0
    @Published private(set) var lastTopicChangedRoomId: String?

    private var inboxRequest = 0
    private var inboxEtag: String?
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

    init(profile: AuthSession, api: APIClient, root: URL = .applicationSupportDirectory, network: NetworkMonitor? = nil) {
        self.api = api
        me = profile.member.id
        account = profile.accountId
        drafts = DraftStore(profile: profile, root: root)
        self.network = network ?? NetworkMonitor()
        let disk = MediaDiskCache(directory: drafts.mediaCacheDirectory)
        self.mediaCache = disk
        #if os(iOS)
        avatars = ChatPictures(megabytes: 6, disk: disk, namespace: "avatar")
        thumbnails = ChatPictures(megabytes: 32, disk: disk, namespace: "thumb")
        #endif
        recentEmoji = ChatEmoji.recent(drafts.recentEmojiKeys())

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
            inbox = cached
            persistedInboxRooms = cached.rooms
            persistedInboxPeople = cached.people
            indexPeople(cached.people)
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

        let storedConversions = drafts.cachedMessageConversions()
        var decodedConversions: [String: [Int: MessageConversion]] = [:]
        for (room, entries) in storedConversions {
            var map: [Int: MessageConversion] = [:]
            for (seqKey, value) in entries where !value.isEmpty {
                if let seq = Int(seqKey) { map[seq] = value }
            }
            if !map.isEmpty { decodedConversions[room] = map }
        }
        messageConversions = decodedConversions
        refreshDrafts()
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
        if room.isTopic {
            return room.title.trimmed.isEmpty ? "未命名话题" : room.title
        }
        if room.direct, let peer = peerByRoom[room.id] { return peer.name }
        return room.title.trimmed.isEmpty ? (room.direct ? "私聊" : "群聊") : room.title
    }

    func room(id: String) -> Room? {
        inbox.rooms.first { $0.id == id }
    }

    func roomReadSeq(for room: String) -> Int {
        guard let item = inbox.rooms.first(where: { $0.id == room }),
              item.unread == 0, item.manualUnread != true else { return 0 }
        return item.readSeq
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
        let draft = NoteDraft(
            title: built.title,
            text: built.markdown,
            sourceRoom: room,
            sourceSeq: seqs.first,
            sourceSeqs: seqs,
            disableAutoAi: true
        )
        let (_, synced) = try await saveNoteLocalFirst(draft)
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

    func saveOrcaPrefs(botId: String, mode: OrcaSendMode) {
        if let data = try? JSONEncoder().encode(OrcaPrefs(botId: botId, mode: mode)) {
            UserDefaults.standard.set(data, forKey: orcaPrefsKey)
        }
    }

    func loadOrcaNodes() async throws -> OrcaNodesResponse {
        let response = try await api.orcaNodes()
        orcaNodes = response.nodes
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

    // MARK: - Conversation Topics

    @discardableResult
    func refreshTopics(status: String = "all", parentRoomId: String? = nil, limit: Int = 50) async throws -> [TopicListItem] {
        guard network.isOnline else { return topics }
        let items = try await api.listTopics(status: status, parentRoomId: parentRoomId, limit: limit)
        topics = items
        return items
    }

    @discardableResult
    func createTopic(_ request: CreateTopicRequest) async throws -> TopicDetailResponse {
        guard network.isOnline else {
            throw APIError.server("开启话题需要联网")
        }
        let detail = try await api.createTopic(request)
        if let parentRoomId = request.parentRoomId, !parentRoomId.isEmpty {
            let seqs = request.sourceSeqs ?? []
            if let convs = detail.conversions, !convs.isEmpty {
                let targetSeqs = seqs.isEmpty ? Array(Set(convs.map(\.seq))).sorted() : seqs
                applyServerConversions(convs, in: parentRoomId, for: targetSeqs)
            } else if !seqs.isEmpty, let refreshed = try? await api.conversions(in: parentRoomId, seqs: seqs) {
                applyServerConversions(refreshed, in: parentRoomId, for: seqs)
            }
        }
        inboxEtag = nil
        await refreshInbox()
        lastTopicChangedRoomId = detail.roomId
        topicEventTick += 1
        return detail
    }

    @discardableResult
    func updateTopic(roomId: String, _ request: UpdateTopicRequest) async throws -> TopicMeta {
        guard network.isOnline else {
            throw APIError.server("更新话题需要联网")
        }
        let updated = try await api.updateTopic(roomId: roomId, request)
        applyTopicMetaLocally(updated, roomId: roomId, title: request.title)
        inboxEtag = nil
        await refreshInbox()
        lastTopicChangedRoomId = roomId
        topicEventTick += 1
        return updated
    }

    @discardableResult
    func syncTopicToOrca(roomId: String, instruction: String? = nil, targetNodeId: String? = nil) async throws -> OrcaDispatch {
        guard network.isOnline else {
            throw APIError.server("同步给 Orca 需要联网")
        }
        let dispatch = try await api.syncTopicToOrca(roomId: roomId, instruction: instruction, targetNodeId: targetNodeId)
        inboxEtag = nil
        if let meta = try? await api.getTopic(roomId: roomId) {
            applyTopicMetaLocally(meta, roomId: roomId)
        }
        await refreshInbox()
        lastTopicChangedRoomId = roomId
        topicEventTick += 1
        return dispatch
    }

    func loadTopicMeta(roomId: String) async throws -> TopicMeta {
        let meta = try await api.getTopic(roomId: roomId)
        applyTopicMetaLocally(meta, roomId: roomId)
        return meta
    }

    private func applyTopicMetaLocally(_ meta: TopicMeta, roomId: String, title: String? = nil) {
        guard let index = inbox.rooms.firstIndex(where: { $0.id == roomId }) else { return }
        var updatedRooms = inbox.rooms
        updatedRooms[index] = updatedRooms[index].withTopic(meta, title: title?.trimmed.isEmpty == false ? title?.trimmed : nil)
        inbox = Inbox(
            rooms: updatedRooms,
            people: inbox.people,
            onlineByMember: inbox.onlineByMember,
            activityByMember: inbox.activityByMember
        )
        persistedInboxRooms = updatedRooms
        try? drafts.storeCachedInbox(inbox)
        inboxRevision += 1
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

    func applyServerConversions(_ items: [MessageConversionItem], in room: String, for seqs: [Int]) {
        if var timeline = cachedTimeline(room) {
            timeline.applyConversions(items, for: seqs)
            storeTimeline(timeline, in: room)
        }
        lastConversionUpdate = ConversionUpdate(roomId: room, seqs: seqs, items: items)
        lastConversionEvent = APIClient.ConversationEvent(roomId: room, seqs: seqs)
        conversionEventTick += 1
    }

    func handleConversationEvent(_ event: APIClient.ConversationEvent) async {
        guard network.isOnline else { return }
        switch event.kind {
        case .conversionChanged:
            if let fetched = try? await api.conversions(in: event.roomId, seqs: event.seqs) {
                applyServerConversions(fetched, in: event.roomId, for: event.seqs)
            } else {
                lastConversionUpdate = ConversionUpdate(roomId: event.roomId, seqs: event.seqs, items: nil)
                lastConversionEvent = event
                conversionEventTick += 1
            }
        case .topicChanged:
            inboxEtag = nil
            await refreshInbox()
            lastTopicChangedRoomId = event.roomId
            topicEventTick += 1
        }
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

    func pauseInbox() {
        inboxRequest += 1
        inboxEtag = nil
        if inbox.onlineByMember != nil { inbox.onlineByMember = nil }
        if inbox.activityByMember != nil { inbox.activityByMember = nil }
    }

    func refreshInbox() async {
        _ = await refreshInboxCheckingChanges()
    }

    @discardableResult
    func refreshInboxCheckingChanges() async -> Bool {
        inboxRequest += 1
        let request = inboxRequest
        do {
            let response: ConditionalGet<Inbox> = try await api.getConditional(
                "/api/conversations?client=ios",
                etag: loadedInbox ? inboxEtag : nil,
                as: Inbox.self
            )
            guard !Task.isCancelled, request == inboxRequest else { return false }
            switch response {
            case .notModified(let tag):
                if let tag { inboxEtag = tag }
                if inboxError != nil { inboxError = nil }
                if !loadedInbox { loadedInbox = true }
                return false
            case .modified(let result, let tag):
                inboxEtag = tag
                let changed = inbox != result
                let peopleChanged = inbox.people != result.people
                if peopleChanged { indexPeople(result.people) }
                if changed { inbox = result }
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
}
