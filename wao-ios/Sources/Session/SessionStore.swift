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
    #endif
    @Published private(set) var recentEmoji: [ChatEmoji]

    func rememberEmoji(_ emoji: ChatEmoji) {
        guard emoji.daily != true, recentEmoji.first?.id != emoji.id else { return }
        recentEmoji = ChatEmoji.recent([emoji.key] + recentEmoji.map(\.key))
        try? drafts.storeRecentEmoji(recentEmoji.map(\.key))
    }

    @Published var banner: MessageAlert?
    @Published var call: CallRequest?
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
    private var inboxRequest = 0
    private var notesRequest = 0

    init(profile: AuthSession, api: APIClient, root: URL = .applicationSupportDirectory) {
        self.api = api
        me = profile.member.id
        account = profile.accountId
        drafts = DraftStore(profile: profile, root: root)
        recentEmoji = ChatEmoji.recent(drafts.recentEmojiKeys())
        refreshDrafts()
    }

    func refreshDrafts() {
        do { localNotes = try drafts.notes(); draftError = nil }
        catch { draftError = "无法读取本机草稿，请检查设备存储" }
    }

    func pauseInbox() {
        inboxRequest += 1
        inbox.onlineByMember = nil
        inbox.activityByMember = nil
    }

    func refreshInbox() async {
        inboxRequest += 1
        let request = inboxRequest
        do {
            let result: Inbox = try await api.get("/api/conversations?client=ios")
            guard !Task.isCancelled, request == inboxRequest else { return }
            inbox = result
            inboxRevision += 1
            inboxError = nil
        } catch {
            guard !Task.isCancelled, request == inboxRequest else { return }
            inboxError = error.localizedDescription
        }
        loadedInbox = true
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
