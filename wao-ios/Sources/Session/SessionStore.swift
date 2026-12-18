import SwiftUI

@MainActor
final class SessionStore: ObservableObject {
    enum State: Equatable { case restoring, signedOut, signedIn(AuthSession) }
    @Published private(set) var state: State = .restoring
    @Published var errorMessage: String?
    @Published private(set) var isSubmitting = false
    private(set) var api = APIClient()
    private var didRestore = false

    private func enter(_ profile: AuthSession) async {
        await api.whenExpired { [weak self, weak api] in
            guard let self, let api, self.api === api else { return }
            self.api = APIClient()
            self.state = .signedOut
            self.errorMessage = APIError.unauthorized.localizedDescription
        }
        state = .signedIn(profile)
    }

    func restore() async {
        guard !didRestore else { return }
        didRestore = true
        do {
            try await enter(api.get("/api/auth/session"))
        } catch {
            if error as? APIError != .unauthorized { errorMessage = error.localizedDescription }
            state = .signedOut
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
            await enter(profile)
        } catch { errorMessage = error.localizedDescription }
    }

    func logout() async {
        guard !isSubmitting else { return }
        isSubmitting = true
        let previous = api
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
    @Published var outgoing: [String: [OutgoingMessage]] = [:]
    @Published var outboxError: [String: String] = [:]
    var activeChat: String?
    var sendingRooms: Set<String> = []
    #if os(iOS)
    let avatars = ChatPictures(megabytes: 6)
    let thumbnails = ChatPictures(megabytes: 32)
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
    var todos: [PhoneTodo] = []
    var loadedTodos = false
    private var inboxRequest = 0
    private var notesRequest = 0
    private var peopleByRoom: [String: [String: Inbox.Person]] = [:]
    private var peerByRoom: [String: Inbox.Person] = [:]
    private var timelines: [String: Timeline] = [:]
    private var timelineOrder: [String] = []
    private var persistedSnapshots: [String: Timeline] = [:]
    private var botsByRoom: [String: [ChatBotProfile]] = [:]
    private var agendaByDay: [String: [AgendaItem]] = [:]
    private var persistedInboxRooms: [Room] = []
    private var persistedInboxPeople: [Inbox.Person] = []

    init(profile: AuthSession, api: APIClient, root: URL = .applicationSupportDirectory) {
        self.api = api
        me = profile.member.id
        account = profile.accountId
        drafts = DraftStore(profile: profile, root: root)
        recentEmoji = ChatEmoji.recent(drafts.recentEmojiKeys())
        if let cached = drafts.cachedInbox() {
            inbox = cached
            persistedInboxRooms = cached.rooms
            persistedInboxPeople = cached.people
            indexPeople(cached.people)
        }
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

    func peer(in room: String) -> Inbox.Person? {
        peerByRoom[room]
    }

    func roomTitle(for room: Room) -> String {
        if room.direct, let peer = peerByRoom[room.id] { return peer.name }
        return room.title.trimmed.isEmpty ? (room.direct ? "私聊" : "群聊") : room.title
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
    func storeBots(_ bots: [ChatBotProfile], in room: String) { botsByRoom[room] = bots }

    func cachedAgenda(_ day: String) -> [AgendaItem]? { agendaByDay[day] }
    func storeAgenda(_ items: [AgendaItem], for day: String) {
        agendaByDay[day] = items
        if agendaByDay.count > 14, let drop = agendaByDay.keys.first(where: { $0 != day }) {
            agendaByDay.removeValue(forKey: drop)
        }
    }

    func refreshDrafts() {
        do { localNotes = try drafts.notes(); draftError = nil }
        catch { draftError = "无法读取本机草稿，请检查设备存储" }
    }

    func pauseInbox() {
        inboxRequest += 1
        if inbox.onlineByMember != nil { inbox.onlineByMember = nil }
        if inbox.activityByMember != nil { inbox.activityByMember = nil }
    }

    func refreshInbox() async {
        inboxRequest += 1
        let request = inboxRequest
        do {
            let result: Inbox = try await api.get("/api/conversations?client=ios")
            guard !Task.isCancelled, request == inboxRequest else { return }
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
                drafts.pruneCachedTimelines(keeping: allowed)
            }
            if changed || !loadedInbox { inboxRevision += 1 }
        } catch {
            guard !Task.isCancelled, request == inboxRequest else { return }
            if inboxError != error.localizedDescription { inboxError = error.localizedDescription }
        }
        if !loadedInbox { loadedInbox = true }
    }

    func refreshNotes() async {
        notesRequest += 1
        let request = notesRequest
        do {
            let result = try await api.notes(member: me)
            guard request == notesRequest else { return }
            let known = Dictionary(notes.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            notes = result.map { item in
                if let old = known[item.id], (old.rev ?? 0) > (item.rev ?? 0) { return old }
                return item
            }
            notesError = nil
        } catch {
            guard !Task.isCancelled, request == notesRequest else { return }
            notesError = error.localizedDescription
        }
        loadedNotes = true
    }

    func accept(_ note: Note) {
        notesRequest += 1
        notes.removeAll { $0.id == note.id }
        notes.insert(note, at: 0)
        loadedNotes = true
        refreshDrafts()
    }
}
