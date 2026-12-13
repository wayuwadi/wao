#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

@Suite(.serialized) struct WorkspaceTests {
    private func makeClient() -> APIClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FixtureProtocol.self]
        return APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))
    }

    @Test func inboxAndContacts() async throws {
        let api = makeClient()
        let inbox: Inbox = try await api.get("/api/conversations")
        #expect(inbox.rooms.count == 2)
        #expect(inbox.title(for: inbox.rooms[0], me: "demo") == "小雨")
        #expect(inbox.title(for: inbox.rooms[1], me: "demo") == "周末读书会")
        _ = try await api.openChat(["p1","p2"], title: "group", nonce: "sampleID")
        let payload = try JSONSerialization.jsonObject(with: FixtureProtocol.lastBody) as? [String: Any]
        #expect(payload?["group"] as? Bool == true)
        #expect(payload?["members"] as? [String] == ["p1", "p2"])
    }

    @Test func retryReadAndPhoto() async throws {
        let api = makeClient()
        var draft = ChatDraft(text: "示例消息", reply: 1)
        let seq = try await api.post(draft, to: "chat")
        let again = try await api.post(draft, to: "chat")
        #expect(seq == again)
        let page = try await api.messages("chat")
        #expect(page.messages.filter { $0.nonce == draft.nonce }.count == 1)
        try await api.read("chat", through: seq)
        #expect(FixtureProtocol.lastRequest?.httpMethod == "PUT")
        draft.photo = Data([1,2,3])
        draft.revise()
        let sent = try await api.post(draft, to: "chat")
        #expect(sent == 42)
        let data = String(decoding: FixtureProtocol.lastBody, as: UTF8.self)
        #expect(data.contains("name=\"file\"; filename=\"photo.jpg\""))
        #expect(data.contains(draft.nonce))
        #expect(data.contains("name=\"reply\"\r\n\r\n1"))
    }

    @Test func noteScopeReplayAndConflict() async throws {
        let api = makeClient()
        let notes = try await api.notes(member: "demo")
        #expect(notes.count >= 2 && notes.allSatisfy { $0.kbId == "kb-notes" && $0.author == "demo" })
        var draft = NoteDraft(title: "样本", text: "第一行\n第二行", labels: "生活，测试,生活")
        let note = try await api.save(draft)
        #expect(note.tags == ["生活", "测试"])
        #expect(note.text == draft.text)
        #expect(FixtureProtocol.lastRequest?.url?.path == "/api/docs/notes/" + draft.id)
        #expect(FixtureProtocol.lastRequest?.httpMethod == "PUT")
        let replay = try await api.save(draft)
        #expect(replay.id == note.id)
        draft.revision = note.rev
        draft.text += "。"
        let edited = try await api.save(draft)
        #expect(edited.rev == 2)
        #expect(FixtureProtocol.lastRequest?.httpMethod == "PATCH")
        let replayEdit = try await api.save(draft)
        #expect(replayEdit.rev == edited.rev)
        draft.text = "本地另一次修改"
        await #expect(throws: APIError.conflict) { _ = try await api.save(draft) }
        let copy = draft.copy
        #expect(copy.revision == nil && copy.id != draft.id && copy.text == draft.text)
    }

    @Test func historyRevisionsAndRecall() throws {
        func page(_ seq: Int, _ revision: Int, _ recalled: Bool = false) throws -> MessagePage {
            let row: [String: Any] = ["seq":seq, "senderId":"test", "author":"作者", "body":"例子",
                                      "revision":revision, "createdAt":"2026-01-01T08:00:00",
                                      "recalled":recalled, "fileName":"photo.png"]
            let bytes = try JSONSerialization.data(withJSONObject: ["messages":[row]])
            return try JSONDecoder().decode(MessagePage.self, from: bytes)
        }
        var model = Timeline()
        model.merge(try page(2, 1))
        model.merge(try page(1, 1), earlier: true)
        #expect(model.messages.map(\.seq) == [1, 2])
        #expect(model.files[2]?.count == 1)
        model.merge(try page(2, 2, true))
        model.merge(try page(2, 1))
        #expect(model.messages.last?.recalled == true)
        #expect(model.files[2]?.isEmpty == true)
        model.merge(try page(100, 1))
        #expect(model.messages.count == 1 && model.hasEarlier)
    }

    @Test func richContentProtection() throws {
        let raw = #"{"id":"a","author":"demo","kbId":"kb-notes","rev":3,"content":{"markdown":"hello","document":{"type":"doc","content":[{"type":"image"}]}}}"#
        let rich = try JSONDecoder().decode(Note.self, from: Data(raw.utf8))
        #expect(!rich.editable(by: "demo"))
        #expect(rich.text == "hello")
    }

    @Test func accountDraftIsolation() async throws {
        #expect(NoteDraft(labels: "生活，测试").draftHeading == "#生活")
        #expect(NoteDraft(text: "   ").draftHeading == "未命名草稿")
        let base = URL.temporaryDirectory.appending(path: String.requestID)
        defer { try? FileManager.default.removeItem(at: base) }
        let profile: AuthSession = try await makeClient().get("/api/auth/session")
        let a = DraftStore(profile: profile, root: base)
        let b = DraftStore(profile: AuthSession(accountId: "other", member: profile.member), root: base)
        let draft = ChatDraft(text: "本机", photo: Data([3,4]))
        try a.store(draft, in: "chat")
        #expect(try a.chat("chat") == draft)
        #expect(try b.chat("chat").isEmpty)
        #expect(try a.chat("group").isEmpty)
        let next = ChatDraft(text: "下一条")
        try a.store(next, in: "chat")
        try a.acknowledge(draft.nonce, in: "chat")
        #expect(try a.chat("chat") == next)
        try a.acknowledge(next.nonce, in: "chat")
        #expect(try a.chat("chat").isEmpty)
        let note = NoteDraft(text: "草稿")
        try a.store(note)
        #expect(try a.notes() == [note])
        #expect(try b.notes().isEmpty)
        try a.discard(note)
        #expect(try a.notes().isEmpty)
    }

    @Test func sessionAndHost() async throws {
        let api = makeClient()
        await #expect(throws: APIError.invalidConfiguration) { let _: Inbox = try await api.get("https://example.org/api/conversations") }
        await #expect(throws: APIError.unauthorized) { let _: Inbox = try await api.get("/api/expired") }
        await api.invalidate()
        await #expect(throws: CancellationError.self) { let _: Inbox = try await api.get("/api/conversations") }
    }
}
#endif
