#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

extension WorkspaceTests {
    @Test func standaloneCardRecognition() throws {
        let origin = "https://wao.wayuwa.cn"
        let task = origin + "/todo?task=t1"
        func parse(_ value: String, _ rich: String? = nil) -> ChatCard? {
            ChatCard(body: value, rich: rich, files: [])
        }
        #expect(parse(task)?.kind == .task)
        #expect(parse("示例", "<p><a href=\"\(task)&amp;sub=a\">示例</a></p>")?.kind == .sub)
        #expect(parse("[计划](<\(origin)/s/t/demo>)")?.title == "计划")
        #expect(parse(origin + "/s/n/demo")?.kind == .document)
        #expect(parse(origin + "/api/share/notes/abc.md")?.kind == .document)
        #expect(parse(origin + "/kb/a?doc=b")?.kind == .document)
        #expect(parse(origin + "/notes?note=demo")?.kind == .note)
        #expect(parse(origin + "/s/drawing#abc")?.kind == .drawing)
        #expect(parse(origin + "/calendar?date=2026-12-19&importantDateId=e")?.kind == .event)
        for text in [task + " 附言", task + "，", task + "\n" + task, origin + "/todo?task=..%2Fa",
                     origin + ".example/todo?task=t1", origin + "@example.test/todo?task=t1",
                     "https://evil@wao.wayuwa.cn/todo?task=t1", origin + ":9000/todo?task=t1"] {
            #expect(parse(text) == nil)
        }
        #expect(parse(task, "<code>\(task)</code>") == nil)
        #expect(parse(task, "<p>继续<a href=\"\(task)\">查看</a></p>") == nil)
        for (name, label) in [("note","小记"), ("task","任务"), ("document","文档")] {
            let file = Attachment(seq: 1, idx: 0, fileName: "wao-\(name)-v1-demo.txt", mediaType: "text/plain")
            let text = "[\(label)] 周末\n一起去散步"
            let card = try #require(ChatCard(body: text, rich: nil, files: [file]))
            #expect(card.title == "周末" && card.excerpt == "一起去散步" && card.url == nil)
            #expect(ChatCard(body: text, rich: nil, files: [file, file]) == nil)
            #expect(ChatCard(body: task, rich: nil, files: [file]) == nil)
        }
    }

    @MainActor @Test func queuedMediaSurvivesReopeningAndLateReceipt() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FixtureProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://example.test")!, session: URLSession(configuration: config))
        let root = URL.temporaryDirectory.appending(path: String.requestID)
        defer { try? FileManager.default.removeItem(at: root) }
        let profile: AuthSession = try await api.get("/api/auth/session")
        let store = DraftStore(profile: profile, root: root)
        let photo = ChatDraft(text: "照片", reply: 2, media: [DraftMedia(Data([1,2,3]))])
        let audio = ChatDraft(voice: Data([1,2]), voiceSeconds: 5)
        for draft in [photo, audio] {
            try store.store(draft, in: "chat")
            try store.enqueue(draft, in: "chat")
            #expect(try store.chat("chat").isEmpty)
        }
        let next = ChatDraft(text: "下一条")
        try store.store(next, in: "chat")
        let workspace = Workspace(profile: profile, api: api, root: root)
        #expect(try workspace.restoreChat("chat") == next)
        let entries = try #require(workspace.outgoing["chat"])
        #expect(entries.count == 2 && entries.allSatisfy { $0.failure != nil })
        #expect(entries.contains { $0.draft == photo } && entries.contains { $0.draft == audio })
        #expect(try store.outbox("another").pending().isEmpty)
        let other = AuthSession(accountId: "other", member: profile.member)
        #expect(try DraftStore(profile: other, root: root).outbox("chat").pending().isEmpty)
        let receipt = try JSONDecoder().decode(Message.self, from: Data("""
        {"seq":7,"senderId":"demo","author":"测试","body":"","nonce":"\(photo.nonce)","createdAt":"","recalled":false,"revision":1}
        """.utf8))
        workspace.reconcile([receipt], in: "chat")
        #expect(try store.outbox("chat").pending() == [audio])
        try workspace.discardFailed(audio.nonce, in: "chat")
        #expect(try store.outbox("chat").pending().isEmpty)
        #expect(try store.chat("chat") == next)
    }

}
#endif
