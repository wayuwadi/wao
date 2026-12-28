#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

extension WorkspaceTests {
    private func sharedNote(
        id: String = "n1", title: String? = "周末散步", text: String = "路上买一束花。",
        author: String = "demo", kb: String = "kb-notes", loaded: Bool? = true
    ) -> Note {
        Note(id: id, title: title, author: author, updated: "2026-12-19T08:00:00", created: "2026-12-19T08:00:00",
             kbId: kb, rev: 1, tags: nil, content: Note.Content(markdown: text, document: nil),
             blocks: nil, bodyLoaded: loaded)
    }

    @Test func noteChatSnapshotMatchesWebCardFormat() throws {
        let note = sharedNote(title: "  周末 \n 散步  ",
                              text: "第一段\n\n![图](/api/images/abc123/raw)\n\n第二段   继续")
        let snapshot = try NoteChatSnapshot(note: note, member: "demo")
        #expect(snapshot.title == "周末 散步")
        #expect(snapshot.text == "第一段\n第二段   继续")
        #expect(snapshot.body == "[小记] 周末 散步\n第一段 第二段 继续")
        #expect(snapshot.fileName == "wao-note-v1-n1.txt")
        #expect(String(data: snapshot.data, encoding: .utf8) == "周末 散步\n\n第一段\n第二段   继续")
        // 发出的消息必须能被 iOS 自己的聊天卡片识别。
        let file = Attachment(seq: 1, idx: 0, fileName: snapshot.fileName, mediaType: "text/plain")
        let card = try #require(ChatCard(body: snapshot.body, rich: nil, files: [file]))
        #expect(card.kind == .note && card.title == "周末 散步" && card.excerpt == "第一段 第二段 继续")
    }

    @Test func noteChatSnapshotLimitsTitleAndExcerpt() throws {
        let untitled = try NoteChatSnapshot(note: sharedNote(title: " \n "), member: "demo")
        #expect(untitled.title == "未命名小记" && untitled.body.hasPrefix("[小记] 未命名小记\n"))
        let nilTitle = try NoteChatSnapshot(note: sharedNote(title: nil), member: "demo")
        #expect(nilTitle.title == "未命名小记")
        let long = try NoteChatSnapshot(note: sharedNote(title: String(repeating: "题", count: 200),
                                                        text: String(repeating: "文", count: 300)), member: "demo")
        let lines = long.body.components(separatedBy: "\n")
        #expect(lines.count == 2)
        #expect(lines[0] == "[小记] " + String(repeating: "题", count: 160))
        #expect(lines[1] == String(repeating: "文", count: 96))
        #expect(long.text.count == 300)
    }

    @Test func noteChatSnapshotRejectsUnsafeNotes() {
        func failure(_ note: Note) -> NoteChatShareError? {
            do { _ = try NoteChatSnapshot(note: note, member: "demo"); return nil }
            catch { return error as? NoteChatShareError }
        }
        #expect(failure(sharedNote(author: "other")) == .notOwned)
        #expect(failure(sharedNote(kb: "kb-docs")) == .notOwned)
        #expect(failure(sharedNote(loaded: false)) == .bodyUnavailable)
        #expect(failure(sharedNote(id: "../x")) == .unsynced)
        #expect(failure(sharedNote(id: "")) == .unsynced)
        #expect(failure(sharedNote(text: "   \n")) == .empty)
        #expect(failure(sharedNote(text: "![图](/api/images/abc123/raw)")) == .empty)
        #expect(failure(sharedNote()) == nil)
    }

    @Test func noteChatSnapshotMultipartCarriesNonceBodyAndTextFile() throws {
        let snapshot = try NoteChatSnapshot(note: sharedNote(), member: "demo")
        let payload = try #require(String(
            data: snapshot.multipart(nonce: "nonce1", boundary: "B"), encoding: .utf8))
        #expect(payload.contains("name=\"nonce\"\r\n\r\nnonce1\r\n"))
        #expect(payload.contains("name=\"body\"\r\n\r\n[小记] 周末散步\n路上买一束花。\r\n"))
        #expect(payload.contains("name=\"file\"; filename=\"wao-note-v1-n1.txt\"\r\nContent-Type: text/plain\r\n\r\n周末散步\n\n路上买一束花。\r\n"))
        #expect(payload.hasSuffix("--B--\r\n"))
    }

    @MainActor @Test func noteChatDeliveryRetriesOnlyWhatFailed() async throws {
        let snapshot = try NoteChatSnapshot(note: sharedNote(), member: "demo")
        let delivery = NoteChatShareDelivery(snapshot: snapshot)
        struct Offline: LocalizedError { var errorDescription: String? { "网络不可用" } }
        var cards: [(room: String, nonce: String)] = []
        var messages: [(room: String, text: String, nonce: String)] = []
        var failCardIn: Set<String> = ["b"]
        var failMessageIn: Set<String> = ["a"]

        func run(_ rooms: [String], _ text: String) async -> NoteChatShareOutcome {
            await delivery.deliver(
                to: rooms, message: text,
                postCard: { _, nonce, room in
                    if failCardIn.contains(room) { throw Offline() }
                    cards.append((room, nonce))
                },
                postMessage: { body, nonce, room in
                    if failMessageIn.contains(room) { throw Offline() }
                    messages.append((room, body, nonce))
                })
        }

        let first = await run(["a", "b"], " 看看这个 ")
        #expect(first.delivered == [])
        #expect(first.failed["a"] == NoteChatShareOutcome.Failure(message: "网络不可用", cardSent: true))
        #expect(first.failed["b"] == NoteChatShareOutcome.Failure(message: "网络不可用", cardSent: false))
        #expect(cards.map(\.room) == ["a"])
        let cardNonce = try #require(cards.first?.nonce)

        failCardIn = []
        failMessageIn = []
        let second = await run(["a", "b"], "看看这个")
        #expect(second.delivered == ["a", "b"] && second.failed.isEmpty)
        // a 的卡片已送达，不会重复发送；b 补发卡片。
        #expect(cards.map(\.room) == ["a", "b"] && cards[0].nonce == cardNonce)
        #expect(messages.map(\.room) == ["a", "b"] && messages.allSatisfy { $0.text == "看看这个" })

        // 全部成功后再次调用是幂等的。
        let third = await run(["a"], "看看这个")
        #expect(third.delivered == ["a"] && cards.count == 2 && messages.count == 2)
    }

    @MainActor @Test func noteChatDeliveryRenewsMessageNonceOnlyWhenTextChanges() async throws {
        let snapshot = try NoteChatSnapshot(note: sharedNote(), member: "demo")
        let delivery = NoteChatShareDelivery(snapshot: snapshot)
        struct Offline: Error {}
        var nonces: [String] = []
        func attempt(_ text: String) async {
            _ = await delivery.deliver(
                to: ["a"], message: text,
                postCard: { _, _, _ in },
                postMessage: { _, nonce, _ in nonces.append(nonce); throw Offline() })
        }
        await attempt("第一版")
        await attempt("第一版")
        await attempt("第二版")
        #expect(nonces.count == 3 && nonces[0] == nonces[1] && nonces[1] != nonces[2])
    }

    @Test func noteChatSnapshotKeepsWireFormatForTitlelessNotes() throws {
        let draft = NoteDraft(text: "直接写的正文内容，没有手动填标题。")
        let derivedTitle = NoteWrite.derivedTitle(from: draft)
        let note = sharedNote(title: derivedTitle, text: draft.text)
        let snapshot = try NoteChatSnapshot(note: note, member: "demo")
        #expect(snapshot.title == derivedTitle)
        #expect(snapshot.text == draft.text)
        #expect(snapshot.body == "[小记] \(derivedTitle)\n\(draft.text)")
        #expect(snapshot.fileName == "wao-note-v1-n1.txt")
    }
}
#endif
