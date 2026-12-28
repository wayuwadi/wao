#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
#if os(iOS)
import AVFAudio
import UIKit
#endif
@testable import WAO

@Suite(.serialized) struct WorkspaceTests {
    private func makeClient() -> APIClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FixtureProtocol.self]
        return APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))
    }

    @Test func noticeOnlyAcceptsServerCardAndHTTPS() throws {
        func card(_ sender: String, _ url: String) -> GroupNotice? {
            let html = #"<p><strong>新书 &amp; 阅读</strong></p><p>共读</p><p><a href="\#(url)">书单</a> </p>"#
            let message = Message(seq: 1, senderId: sender, author: "读书助手", body: "摘要", createdAt: "", richBody: html,
                                  quote: nil, quoteAuthor: nil, quoteFileName: nil, fileName: nil, mediaType: nil,
                                  nonce: nil, recalled: false, revision: 0)
            return GroupNotice(message)
        }
        let notice = try #require(card("bot:x", "https://example.test/?a=1&amp;b=2"))
        #expect(notice.title == "新书 & 阅读")
        #expect(notice.parts == [.paragraph("共读"), .link("书单", URL(string: "https://example.test/?a=1&b=2")!)])
        #expect(card("member", "https://example.test/") == nil)
        #expect(card("bot:x", "javascript:alert(1)") == nil)
        #expect(card("bot:x", "https://user@example.test/") == nil)
    }

    @Test func noticeDecodesEntitiesOnceAndPreservesLiteralText() throws {
        let html = """
        <p><strong>更新 &middot; &ldquo;测试&rdquo;</strong></p><p>**原文** &lt;a&gt; &amp;lt; &#39; &#x1F680; &rarr; &hellip;
        &unknown;</p><p><a href="https://example.test/?x=1&#38;y=2">查看&nbsp;详情</a> </p>
        """
        let message = Message(seq: 1, senderId: "bot:test", author: "通知", body: "摘要", createdAt: "", richBody: html,
                              quote: nil, quoteAuthor: nil, quoteFileName: nil, fileName: nil, mediaType: nil,
                              nonce: nil, recalled: false, revision: 0)
        let notice = try #require(GroupNotice(message))
        #expect(notice.title == "更新 · “测试”")
        #expect(notice.parts == [.paragraph("**原文** <a> &lt; ' 🚀 → …\n&unknown;"),
                                 .link("查看\u{a0}详情", URL(string: "https://example.test/?x=1&y=2")!)])
    }

    @Test func personalTodoRoundTrip() async throws {
        let api = makeClient()
        var draft = TodoDraft(due: WorkDate.day(offset: 1))
        draft.title = "准备好明天的书"
        let created = try await api.saveTodo(draft, account: "fixture", me: "demo")
        let retry = try await api.saveTodo(draft, account: "fixture", me: "demo")
        #expect(created.editVersion == retry.editVersion && created.inbox)
        let tasks = try await api.myTodos("demo")
        #expect(!tasks.contains { $0.id == "other" || $0.id == "hidden" })
        #expect(tasks.filter { $0.id == draft.id }.count == 1)
        var edit = TodoDraft(created)
        edit.status = "已完成"
        let result = try await api.saveTodo(edit, account: "fixture", me: "demo")
        #expect(result.done && result.matches(.today, now: .now))
    }

    @Test func todoRetryAndConcurrentEdit() async throws {
        let api = makeClient()
        var draft = TodoDraft(due: WorkDate.day())
        draft.title = "原任务"
        let created = try await api.saveTodo(draft, account: "fixture", me: "demo")
        var edit = TodoDraft(created)
        edit.status = "已完成"
        let latest = try await api.saveTodo(edit, account: "fixture", me: "demo")
        let retry = try await api.saveTodo(edit, account: "fixture", me: "demo")
        #expect(latest.editVersion == retry.editVersion && retry.done)
        var stale = TodoDraft(created)
        stale.title = "手机修改"
        await #expect(throws: APIError.self) { try await api.saveTodo(stale, account: "fixture", me: "demo") }
        let rebased = try #require(stale.rebased(on: latest))
        #expect(rebased.operation != stale.operation && rebased.rebased(on: latest) == nil)
        let result = try await api.saveTodo(rebased, account: "fixture", me: "demo")
        #expect(result.title == "手机修改" && result.done)
    }

    @Test func optionalAgendaFeed() async throws {
        let api = makeClient()
        let feed = try await api.agendaFeed(.feishu, day: "2026-12-16")
        #expect(feed?.events.first?.timeLabel == "14:30 – 15:30")
        #expect(try await api.agendaFeed(.wecom, day: "2026-12-16") == nil)
    }

    @Test func agendaRoundTripAndConflict() async throws {
        let api = makeClient()
        var draft = AgendaDraft(day: .now)
        draft.title = "读书会"
        try await api.saveAgenda(draft)
        try await api.saveAgenda(draft)
        let items = try await api.agenda(WorkDate.day())
        let item = try #require(items.first { $0.id == draft.series })
        #expect(item.revision == 1 && item.entry.title == draft.title)
        var edit = try AgendaDraft(item)
        edit.title = "新安排"
        try await api.saveAgenda(edit)
        let stale = try AgendaDraft(item)
        await #expect(throws: APIError.self) { try await api.saveAgenda(stale) }
        let current = try await api.agenda(WorkDate.day())
        let saved = try #require(current.first { $0.id == draft.series })
        try await api.saveAgenda(AgendaDraft(saved), delete: true)
        #expect(try await api.agenda(WorkDate.day()).allSatisfy { $0.id != draft.series })
    }

    @Test func vaultCreateAndRejectMissingSecret() async throws {
        let api = makeClient()
        let entry = NewVaultItem(name: "图书馆", user: "reader", site: "https://example.test", secret: "fixture-only", groupId: "demo")
        let saved: VaultItem = try await api.send("/api/vault/items", method: .post, body: entry)
        #expect(saved.hasSecret && saved.name == entry.name)
        #expect(FixtureProtocol.lastRequest?.url?.path == "/api/vault/items")
        let payload = try JSONDecoder().decode([String:String].self, from: FixtureProtocol.lastBody)
        #expect(payload["groupId"] == "demo" && payload["user"] == "reader")
        let empty = VaultItem(id: "empty", name: "无密码", user: nil, site: nil, note: nil, hasSecret: false)
        await #expect(throws: APIError.invalidConfiguration) { try await api.revealVault(empty) }
        #expect(FixtureProtocol.lastRequest?.url?.path == "/api/vault/items")
    }

    @Test func vaultLoadsMetadataBeforeExplicitReveal() async throws {
        let api = makeClient()
        let groups: [VaultGroup] = try await api.get("/api/vault")
        let group = try #require(groups.first)
        #expect(group.matching("reader").count == 1 && group.matching("unrelated").isEmpty)
        #expect(FixtureProtocol.lastRequest?.url?.path == "/api/vault")
        let item = try #require(group.items.first)
        let value = try await api.revealVault(item)
        #expect(!value.isEmpty)
        #expect(FixtureProtocol.lastRequest?.url?.path == "/api/vault/items/item1/reveal")
        #expect(FixtureProtocol.lastRequest?.httpMethod == "POST")
    }

    @Test func searchHistoryAcrossRooms() async throws {
        let api = makeClient()
        let inbox: Inbox = try await api.get("/api/conversations")
        var search = InboxHistorySearch(term: " 书店 ", rooms: inbox.rooms)
        try await search.load(retrying: false, api: api)
        #expect(search.pending.isEmpty && search.failed.isEmpty)
        #expect(search.results.contains { $0.id == "chat" && $0.latest.id == 1 })
        #expect(FixtureProtocol.lastRequest?.httpMethod == "GET")
        #expect(FixtureProtocol.lastRequest?.url?.path.hasSuffix("/messages") == true)

        // Missing fixture rooms return 404, as when membership has changed since the inbox loaded.
        let missing = try (1...12).map { n in
            let raw = #"{"id":"removed\#(n)","title":"","direct":true,"updatedAt":"","lastSeq":2,"pinned":false,"muted":false,"unread":0,"readSeq":1}"#
            return try JSONDecoder().decode(Room.self, from: Data(raw.utf8))
        }
        var partial = InboxHistorySearch(term: "书店", rooms: missing + [inbox.rooms[0]])
        try await partial.load(retrying: false, api: api)
        #expect(partial.pending.count == 1 && partial.failed.count == 12)
        try await partial.load(retrying: false, api: api)
        #expect(partial.pending.isEmpty && partial.results.count == 1)
        try await partial.load(retrying: true, api: api)
        #expect(partial.failed.count == 12 && partial.results.count == 1)
    }

    @Test func searchCollectEditAndRecall() async throws {
        let api = makeClient()
        let result = try await api.messages("chat", before: 3, query: "书店")
        #expect(result.messages.map(\.seq) == [1])
        _ = try await api.messages("chat", before: 5, query: "a+b&x=1")
        #expect(FixtureProtocol.lastRequest?.url?.query == "before=5&query=a%2Bb%26x%3D1")
        try await api.collect(result.messages[0])
        let json = try JSONDecoder().decode([String:String].self, from: FixtureProtocol.lastBody)
        #expect(json["project"] == "")
        #expect(json["desc"]?.contains("小雨") == true)
        var timeline = Timeline()
        let page = try await api.messages("chat")
        timeline.merge(page)
        var first = page.messages[0]
        first.richBody = #"<span data-chat-attachment="2"></span>"#
        let change = MessageChange(first, edit: ChatEdit(revision: first.revision, text: "新文字<"))
        #expect(change.body == "新文字<\n[图片 #1]")
        #expect(change.richBody?.contains("新文字&lt;") == true)
        #expect(change.richBody?.contains(#"data-chat-attachment="2""#) == true)
        timeline.confirm(change, seq: 1)
        #expect(timeline.messages[1].quote == "新文字<\n[图片 #1]")
        timeline.confirm(MessageChange(timeline.messages[0], edit: nil), seq: 1)
        timeline.merge(page)
        #expect(timeline.messages[0].recalled)
        #expect(timeline.files[1]?.isEmpty == true)
    }

    @Test func buildNumbersOnlyAdvance() throws {
        let current = try #require(PhoneBuild(version: "0.4.0", build: "4"))
        #expect(PhoneBuild(version: "0.4.0", build: "5")?.isNewer(than: current) == true)
        #expect(PhoneBuild(version: "0.10.0", build: "10")?.isNewer(than: current) == true)
        #expect(!current.isNewer(than: current))
        #expect(PhoneBuild(version: "0.3.0", build: "99")?.isNewer(than: current) == false)
        #expect(PhoneBuild(version: "0.4.1", build: "3")?.isNewer(than: current) == false)
        #expect(PhoneBuild(version: "0.4.1", build: "-1") == nil)
        #expect(PhoneBuild(version: "https://example.org", build: "5") == nil)
    }

    @Test func onlineBuildIsBoundToChannel() async throws {
        let key = String(repeating: "a", count: 32)
        let address = "https://test.example/ios/" + key
        for invalid in ["http://test.example/", "https://login@test.example/", "https://test.example/../",
                        "https://test.example/%2f/", "https://test.example/?x="] {
            #expect(PhoneChannel(invalid + key) == nil)
        }
        let channel = try #require(PhoneChannel(address))
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FixtureProtocol.self]
        let item = try await channel.latest(bundle: Bundle.main.bundleIdentifier ?? "test", configuration: config)
        #expect(item.build.number == 90)
        #expect(item.install.absoluteString == "itms-services://?action=download-manifest&url=" + address + "/90/manifest.plist")
        #expect(item.page.absoluteString == address + "/90/index.html")
        #expect(FixtureProtocol.lastRequest?.value(forHTTPHeaderField: "Cookie") == nil)
        #expect(FixtureProtocol.lastRequest?.value(forHTTPHeaderField: "Authorization") == nil)
        let record = Data(#"{"bundle":"test","version":"1.0.0","build":"7","size":100,"notes":"","expires":100,"url":"https://wrong.example"}"#.utf8)
        let past = Date(timeIntervalSince1970: 1)
        #expect(throws: APIError.self) { try channel.parse(record, bundle: "other", now: past) }
        #expect(throws: APIError.self) { try channel.parse(record, bundle: "test") }
        let release = try channel.parse(record, bundle: "test", now: past)
        #expect(release.page.absoluteString == address + "/7/index.html")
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

    @Test func receiptsFollowMemberCursors() throws {
        let people = """
        [
          {"roomId":"r","memberId":"me","name":"甲","joinedSeq":0,"readSeq":0},
          {"roomId":"r","memberId":"b","name":"乙","joinedSeq":0,"readSeq":4},
          {"roomId":"r","memberId":"c","name":"丙","joinedSeq":2,"readSeq":2},
          {"roomId":"other","memberId":"d","name":"丁","joinedSeq":0,"readSeq":0}
        ]
        """
        let members = try JSONDecoder().decode([Inbox.Person].self, from: Data(people.utf8))
        let chat = Conversation(id: "r", name: "示例", direct: false)
        let group = ChatStatus(chat, inbox: Inbox(rooms: [], people: members), me: "me")
        #expect(group.receipt(for: 2)?.label == "全部已读")
        #expect(group.receipt(for: 3)?.label == "1 人未读")
        #expect(group.receipt(for: 5)?.label == "2 人未读")
        #expect(group.online == nil)
        let direct = Conversation(id: "r", name: "乙", direct: true)
        var inbox = Inbox(rooms: [], people: [members[1]])
        let before = ChatStatus(direct, inbox: inbox, me: "me")
        #expect(before.receipt(for: 4)?.label == "已读")
        #expect(before.receipt(for: 5)?.label == "未读")
        #expect(before.online == nil)
        for state in ["WAO", "COMPUTER", "MOBILE", "IDLE", "AWAY", "ONLINE"] {
            inbox.activityByMember = ["b":state]
            #expect(ChatStatus(direct, inbox: inbox, me: "me").online == true)
        }
        inbox.activityByMember = ["b":"OFFLINE"]
        #expect(ChatStatus(direct, inbox: inbox, me: "me").online == false)
        inbox.activityByMember = ["b":"UNRECOGNIZED"]
        #expect(ChatStatus(direct, inbox: inbox, me: "me").online == nil)
        inbox.onlineByMember = ["b":true]
        #expect(ChatStatus(direct, inbox: inbox, me: "me").online == true)
        let legacy = try JSONDecoder().decode(Inbox.self, from: Data(
            #"{"rooms":[],"people":[{"roomId":"r","memberId":"b","name":"乙"}]}"#.utf8))
        #expect(ChatStatus(direct, inbox: legacy, me: "me").receipt(for: 4) == nil)
        #expect(ChatStatus(direct, inbox: Inbox(rooms: [], people: [members[2]]), me: "me").receipt(for: 2) == nil)
    }

    @Test func personDecodesOptionalLastReadyAtAndLastOfflineAt() throws {
        let raw = """
        [
          {"roomId":"r","memberId":"a","name":"甲"},
          {"roomId":"r","memberId":"b","name":"乙","lastReadyAt":null,"lastOfflineAt":null},
          {"roomId":"r","memberId":"c","name":"丙","lastReadyAt":1766232000123},
          {"roomId":"r","memberId":"d","name":"丁","lastOfflineAt":1766235600456},
          {"roomId":"r","memberId":"e","name":"戊","lastReadyAt":1766232000123,"lastOfflineAt":1766235600456}
        ]
        """
        let people = try JSONDecoder().decode([Inbox.Person].self, from: Data(raw.utf8))
        #expect(people.count == 5)
        #expect(people[0].lastReadyAt == nil)
        #expect(people[0].lastOfflineAt == nil)
        #expect(people[1].lastReadyAt == nil)
        #expect(people[1].lastOfflineAt == nil)
        #expect(people[2].lastReadyAt == 1766232000123)
        #expect(people[2].lastOfflineAt == nil)
        #expect(people[3].lastReadyAt == nil)
        #expect(people[3].lastOfflineAt == 1766235600456)
        #expect(people[4].lastReadyAt == 1766232000123)
        #expect(people[4].lastOfflineAt == 1766235600456)
    }

    @Test func quotePreviewRequiresContent() async throws {
        let page = try await makeClient().messages("chat")
        #expect(page.messages[0].quotePreview == nil)
        #expect(page.messages[1].quotePreview == "小雨 · 上次说的那家书店，这周末去吗？")
        #expect(page.messages[2].quotePreview == nil)

        func preview(_ quote: String?, file: String?, author: String?) -> String? {
            Message(seq: 4, senderId: "demo", author: "阿林", body: "收到", createdAt: "", richBody: nil,
                    quote: quote, quoteAuthor: author, quoteFileName: file, fileName: nil, mediaType: nil,
                    nonce: nil, recalled: false, revision: 1).quotePreview
        }
        #expect(preview(" \n", file: " ", author: "小雨") == nil)
        #expect(preview("", file: "书单.pdf", author: "小雨") == "小雨 · 书单.pdf")
        #expect(preview("[图片]", file: "photo.jpg", author: " ") == "[图片]")
        #expect(preview("消息已撤回", file: nil, author: nil) == "消息已撤回")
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
        draft.media = [DraftMedia(Data([1,2,3]))]
        draft.revise()
        let sent = try await api.post(draft, to: "chat")
        #expect(sent == 42)
        let data = String(decoding: FixtureProtocol.lastBody, as: UTF8.self)
        #expect(data.contains("name=\"file\"; filename=\"photo.jpg\""))
        #expect(data.contains(draft.nonce))
        #expect(data.contains("name=\"reply\"\r\n\r\n1"))
    }

    @Test func reactionsSyncAndUndo() async throws {
        let api = makeClient()
        var timeline = Timeline()
        let response = Reaction(seq: 2, memberId: "demo", emoji: "❤️")
        try await api.react("chat", seq: 2, emoji: response.emoji, active: true)
        #expect(FixtureProtocol.lastRequest?.httpMethod == "PUT")
        timeline.merge(try await api.messages("chat"))
        #expect(timeline.reactions[2]?.contains(response) == true)
        try await api.react("chat", seq: 2, emoji: response.emoji, active: false)
        timeline.merge(try await api.messages("chat"))
        #expect(timeline.reactions[2]?.map(\.memberId) == ["peer"])
    }

    @Test func multiPhotoAndVoice() async throws {
        let api = makeClient()
        var draft = ChatDraft(text: "📷")
        draft.media = [DraftMedia(Data([1,2])), DraftMedia(Data([3,4]))]
        _ = try await api.post(draft, to: "chat")
        let body = String(decoding: FixtureProtocol.lastBody, as: UTF8.self)
        #expect(body.components(separatedBy: "Content-Type: image/jpeg").count == 3)
        let page = #"{"messages":[{"seq":1,"senderId":"peer","author":"同事","body":"","createdAt":"2026-11-19","revision":1,"recalled":false,"fileName":"one.jpg","mediaType":"image/jpeg"}],"attachments":[{"seq":1,"idx":1,"fileName":"two.jpg","mediaType":"image/jpeg"}]}"#
        var timeline = Timeline()
        timeline.merge(try JSONDecoder().decode(MessagePage.self, from: Data(page.utf8)))
        #expect(timeline.files[1]?.map(\.fileName) == ["one.jpg", "two.jpg"])
        let old = try JSONDecoder().decode(ChatDraft.self, from: Data(#"{"text":"","nonce":"old","photo":"AQI="}"#.utf8))
        #expect(old.media.map(\.bytes) == [Data([1,2])])
        let clip = ChatDraft(voice: Data([1,2,3]), voiceSeconds: 4)
        #expect(clip.canSend && !clip.isEmpty)
        #expect(try JSONDecoder().decode(ChatDraft.self, from: JSONEncoder().encode(clip)) == clip)
        _ = try await api.post(clip, to: "chat")
        let audio = String(decoding: FixtureProtocol.lastBody, as: UTF8.self)
        #expect(audio.contains("voice-4s.m4a") && audio.contains("audio/mp4") && audio.contains(clip.nonce))
    }

    #if os(iOS)
    @MainActor @Test func chatPictureReuseAndRevision() async throws {
        let source = try #require(UIImage(named: "Mark")?.pngData())
        let cache = ChatPictures()
        var requests = 0
        func avatar(_ version: Int) async throws -> UIImage {
            try await cache.load("peer-\(version)", edge: 144) {
                requests += 1
                try await Task.sleep(for: .milliseconds(150))
                return source
            }
        }
        let rows = (0..<24).map { _ in Task { try await avatar(1) } }
        let first = try await rows[0].value
        for row in rows { #expect(try await row.value === first) }
        #expect(try await avatar(1) === first)
        #expect(requests == 1 && first.size.width <= 144)
        _ = try await avatar(2)
        #expect(requests == 2)
        let otherSession = ChatPictures()
        #expect(otherSession.cached("peer-1") == nil)
        await cache.prepareSent([DraftMedia(source), DraftMedia(source)], nonce: "sample")
        for idx in 0...1 {
            let preview = try await cache.load("sent/sample/\(idx)", edge: 720) { throw APIError.invalidResponse }
            #expect(preview.size.width > 0)
        }
        do {
            _ = try await cache.load("failed", edge: 720) { throw URLError(.timedOut) }
            Issue.record("意外缓存了失败的图片")
        } catch { #expect((error as? URLError)?.code == .timedOut) }
        _ = try await cache.load("failed", edge: 720) { source }
    }

    @MainActor @Test func photoTransferSizeAndPreviewPath() async throws {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let source = UIGraphicsImageRenderer(size: CGSize(width: 4032, height: 3024), format: format).image { renderer in
            for y in stride(from: 0, to: 3024, by: 24) {
                for x in stride(from: 0, to: 4032, by: 24) {
                    UIColor(hue: CGFloat((x * 31 + y) % 997) / 997, saturation: 0.6, brightness: 0.8, alpha: 1).setFill()
                    renderer.fill(CGRect(x: x, y: y, width: 24, height: 24))
                }
            }
        }
        let bytes = try #require(source.jpegData(compressionQuality: 0.96))
        let previous = await UIImage(data: bytes)?.byPreparingThumbnail(ofSize: CGSize(width: 2400, height: 2400))
        let baseline = try #require(previous?.jpegData(compressionQuality: 0.86))
        let smaller = try await ChatCamera.jpeg(bytes)
        let result = try #require(UIImage(data: smaller))
        print("聊天测试图 4032×3024，优化前后 JPEG 字节数", baseline.count, smaller.count)
        #expect(result.size.width == 1920 && result.size.height == 1440)
        #expect(smaller.count < baseline.count)
        let api = makeClient()
        let attachment = Attachment(seq: 3, idx: 1, fileName: "test.jpg", mediaType: "image/jpeg")
        _ = try await api.file("chat", attachment: attachment, preview: true)
        #expect(FixtureProtocol.lastRequest?.url?.path == "/api/conversations/chat/files/3/1")
        #expect(FixtureProtocol.lastRequest?.url?.query == "preview=true")
        _ = try await api.file("chat", attachment: attachment)
        #expect(FixtureProtocol.lastRequest?.url?.query == nil)
        let receipt = try await api.post(ChatDraft(media: [DraftMedia(smaller)]), to: "chat", progress: { _ in })
        #expect(receipt == 42)
    }

    @MainActor @Test func recentEmojiSurvivesWorkspaceRecreation() async throws {
        let base = URL.temporaryDirectory.appending(path: String.requestID)
        defer { try? FileManager.default.removeItem(at: base) }
        let profile: AuthSession = try await makeClient().get("/api/auth/session")
        func workspace(_ account: AuthSession) -> Workspace {
            Workspace(profile: account, api: makeClient(), root: base)
        }
        let space = workspace(profile)
        let initial = space.recentEmoji.map(\.key)
        #expect(initial.count == 14)
        #expect(Set(initial).count == 14)
        #expect(ChatEmoji.recent(["unknown", "WAO_WATER", "OK", "OK"]).map(\.key) == initial)
        for key in ["HEART", "THUMBSUP", "HEART", "WAO_WORK"] {
            space.rememberEmoji(try #require(ChatEmoji.byKey[key]))
        }
        let saved = workspace(profile).recentEmoji.map(\.key)
        #expect(saved == ["HEART", "THUMBSUP", "OK"] + initial.dropFirst(2).dropLast())
        #expect(workspace(AuthSession(accountId: "other", member: profile.member)).recentEmoji.map(\.key) == initial)
    }

    @Test func dailyEmoji() throws {
        let daily = ChatEmoji.items.filter { $0.daily == true }
        #expect(daily.map(\.label) == ["喝水", "休息", "撒尿", "工作", "下楼转转", "吃饭",
                                      "跑步", "冥想", "闭眼休息", "躺着睡觉", "认真工作", "我来了（闲了）"])
        for item in daily {
            #expect(item.image != nil)
            let result = ChatEmoji.outgoing(item.draftToken)
            #expect(ChatEmoji.parts(result.text, rich: result.html).first?.1?.key == item.key)
        }
        let meal = try #require(ChatEmoji.byKey["WAO_MEAL"])
        let both = ChatEmoji.outgoing("[吃饭]" + meal.draftToken)
        #expect(both.text == "[吃饭][吃饭]")
        #expect(ChatEmoji.parts(both.text, rich: both.html).compactMap { $0.1?.key } == ["EatingFood", "WAO_MEAL"])
    }

    @Test func workspaceEmojiMarkup() async throws {
        let api = makeClient()
        let draft = ChatDraft(text: "<收到> [赞] & [OK]")
        _ = try await api.post(draft, to: "chat")
        let payload = try #require(JSONSerialization.jsonObject(with: FixtureProtocol.lastBody) as? [String: Any])
        let html = try #require(payload["richBody"] as? String)
        #expect(html.contains("data-chat-emoji=\"THUMBSUP\""))
        #expect(html.contains("&lt;收到&gt;") && html.contains("&amp;"))
        #expect(ChatEmoji.parts(draft.text, rich: html).compactMap { $0.1?.key } == ["THUMBSUP", "OK"])
        #expect(ChatEmoji.byKey["THUMBSUP"]?.image != nil)
        #expect(ChatEmoji.byToken.count == ChatEmoji.items.count)
        let tone = try #require(ChatEmoji.byKey["DarkWavingHand"])
        let sent = ChatEmoji.outgoing(tone.draftToken)
        #expect(sent.text == "[挥手]")
        #expect(ChatEmoji.parts(sent.text, rich: sent.html).first?.1?.key == tone.key)
        #expect(ChatEmoji.outgoing("普通消息[未知表情]").html == nil)
    }

    @MainActor @Test func voicePreviewWithSyntheticSilence() async throws {
        // Exercise the actual iOS AAC codec and player for historical voice playback.
        let url = URL.temporaryDirectory.appending(path: String.requestID + ".m4a")
        defer { try? FileManager.default.removeItem(at: url) }
        do {
            let settings: [String: Any] = [
                AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 24000,
                AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 48000
            ]
            let file = try AVAudioFile(forWriting: url, settings: settings)
            let buffer = try #require(AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 24000))
            buffer.frameLength = 24000
            buffer.floatChannelData?[0].update(repeating: 0, count: 24000)
            try file.write(from: buffer)
        }
        let clip = try Data(contentsOf: url)
        let audio = ChatAudio()
        defer { audio.stop() }
        try audio.play(clip, id: "history-1-0")
        #expect(audio.playing == "history-1-0")
        audio.changeSpeed()
        #expect(audio.speed == 1.5)
        audio.changeSpeed()
        #expect(audio.speed == 2)
        audio.changeSpeed()
        #expect(audio.speed == 1)
        try await Task.sleep(for: .milliseconds(350))
        #expect(audio.progress > 0)
        audio.stop()
        #expect(audio.playing == nil && audio.progress == 0)
    }
    #endif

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

    @Test func noteDeleteEndpointAndTitlelessDisplayRules() async throws {
        let api = makeClient()
        let draft = NoteDraft(text: "### 今天复盘记录\n第二行详细内容")
        let created = try await api.save(draft)
        #expect(created.title == "今天复盘记录")

        // Delete created note succeeds with DELETE /api/docs/{id}.
        try await api.deleteNote(id: created.id)
        #expect(FixtureProtocol.lastRequest?.httpMethod == "DELETE")
        #expect(FixtureProtocol.lastRequest?.url?.path == "/api/docs/" + created.id)
        let remaining = try await api.notes(member: "demo")
        #expect(remaining.allSatisfy { $0.id != created.id })

        // Deleting missing/non-owned note returns 404; invalid id rejected locally.
        await #expect(throws: APIError.notFound) { try await api.deleteNote(id: "other") }
        await #expect(throws: APIError.invalidConfiguration) { try await api.deleteNote(id: "../bad") }

        // Note.displayBodyText rules: body first, legacy title fallback, pure-image no forced placeholder, empty fallback.
        func makeNote(title: String?, text: String) -> Note {
            Note(
                id: "n", title: title, author: "demo", updated: "2026-12-28T09:00:00",
                created: "2026-12-28T09:00:00", kbId: "kb-notes", rev: 1, tags: nil,
                content: Note.Content(markdown: text, document: nil), blocks: nil, bodyLoaded: true
            )
        }
        #expect(makeNote(title: "旧标题", text: "真正正文").displayBodyText == "真正正文")
        #expect(makeNote(title: "只有标题的历史小记", text: "   ").displayBodyText == "只有标题的历史小记")
        #expect(makeNote(title: nil, text: "![](/api/images/img1/raw)").displayBodyText == "")
        #expect(makeNote(title: nil, text: "![封面](/api/images/img1/raw)").displayBodyText == "封面")
        #expect(makeNote(title: nil, text: "   ").displayBodyText == "（空小记）")

        // Editing legacy title-only note backfills title into text so user can seamlessly edit.
        let legacyDraft = NoteDraft.editing(makeNote(title: "纯标题小记", text: ""))
        #expect(legacyDraft.text == "纯标题小记")

        // NoteDraft.draftHeading prioritizes body first line over legacy title.
        #expect(NoteDraft(title: "旧标题", text: "正文首行\n正文次行").draftHeading == "正文首行")
        #expect(NoteDraft(title: "仅标题草稿", text: "  ").draftHeading == "仅标题草稿")

        // NoteWrite.derivedTitle strips Markdown prefix, truncates >30 chars, handles images & chat conversion.
        #expect(NoteWrite.derivedTitle(from: NoteDraft(text: "- [x] 整理需求\n细节")) == "整理需求")
        let longLine = String(repeating: "测", count: 35)
        #expect(NoteWrite.derivedTitle(from: NoteDraft(text: longLine)) == String(repeating: "测", count: 30) + "…")
        #expect(NoteWrite.derivedTitle(from: NoteDraft(text: "![架构图](/api/images/a1/raw)")) == "架构图")
        #expect(NoteWrite.derivedTitle(from: NoteDraft(text: "![](/api/images/a1/raw)")) == "图片小记")
        #expect(NoteWrite.derivedTitle(from: NoteDraft(text: "   ")) == "未命名小记")
        let chatNote = NoteDraft(title: "研发群 · 讨论记录", text: "小雨：方案确定了", disableAutoAi: true)
        #expect(NoteWrite.derivedTitle(from: chatNote) == "研发群 · 讨论记录")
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

    @Test func noteImagesAndTextOrder() async throws {
        let api = makeClient()
        let note: Note = try await api.get("/api/docs/illustrated")
        let rendered = note.renderedBody
        #expect(rendered.images.map(\.key) == ["mark", "colors"])
        #expect(rendered.parts == [.image(0), .text("把标志和配色放在一起，看看它们搭不搭。"), .image(1)])
        #expect(!rendered.summary.contains("/api/images"))
        #expect(NoteDraft.editing(note).text.contains("wao-image-size:50%xauto"))
        let source = "🌲前文![图](https://wao.wayuwa.cn/api/images/example-1/preview?v=2)后文"
        #expect(NoteBody(source).parts == [.text("🌲前文"), .image(0), .text("后文")])
        for path in ["https://other.example/api/images/mark/raw", "/api/images/../raw",
                     "/api/images/a%2Fb/raw", "/api/auth/session", "//other.example/preview"] {
            #expect(NoteImage(source: path, alt: nil) == nil)
        }
        let rich = #"{"id":"a","content":{"markdown":"说明","document":{"type":"doc","content":[{"type":"image","attrs":{"src":"/api/images/one/raw","alt":"图"}}]}}}"#
        let original = try JSONDecoder().decode(Note.self, from: Data(rich.utf8))
        #expect(original.renderedBody.images.map(\.key) == ["one"])
        #expect(!original.plain)
        #expect(NoteBody("![图](/api/images/one/raw)", document: original.content?.document).images.count == 1)
    }

    #if os(iOS)
    @MainActor @Test func cameraReturnsPhotoToDraft() async throws {
        let image = try #require(UIImage(named: "Mark"))
        let jpeg = try await ChatCamera.jpeg(try #require(image.pngData()))
        #expect(jpeg.starts(with: [0xff, 0xd8]))
        var draft = ChatDraft(text: "一起看", reply: 1, media: [DraftMedia(Data([1]))])
        let initial = draft.nonce
        try draft.appendMedia([DraftMedia(jpeg)])
        #expect(draft.media.map(\.bytes) == [Data([1]), jpeg])
        #expect(draft.nonce != initial && draft.text == "一起看" && draft.reply == 1)
        let previous = draft
        #expect(throws: APIError.self) { try draft.appendMedia(Array(repeating: DraftMedia(jpeg), count: 8)) }
        #expect(previous == draft)
        let api = makeClient()
        _ = try await api.post(draft, to: "chat")
        #expect(FixtureProtocol.lastBody.range(of: jpeg) != nil)
    }
    #endif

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
        let draft = ChatDraft(text: "本机", media: [DraftMedia(Data([3,4]))])
        try a.store(draft, in: "chat")
        #expect(try a.chat("chat") == draft)
        #expect(try b.chat("chat").isEmpty)
        #expect(try a.chat("group").isEmpty)
        try a.storeEdit(ChatEdit(revision: 3, text: "修改"), room: "chat", seq: 2)
        #expect(try a.edit("chat", seq: 2)?.text == "修改")
        #expect(try b.edit("chat", seq: 2) == nil)
        #expect(try a.edit("group", seq: 2) == nil)
        #expect(try a.chat("chat") == draft)
        try a.storeEdit(nil, room: "chat", seq: 2)
        #expect(try a.edit("chat", seq: 2) == nil)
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

    @MainActor @Test func messageAndInboxCacheSurvivesRecreationAndIsolatesAccounts() async throws {
        let base = URL.temporaryDirectory.appending(path: String.requestID)
        defer { try? FileManager.default.removeItem(at: base) }
        let profile: AuthSession = try await makeClient().get("/api/auth/session")
        let space = Workspace(profile: profile, api: makeClient(), root: base)
        await space.refreshInbox()
        #expect(space.loadedInbox)
        #expect(!space.inbox.rooms.isEmpty)
        #expect(space.person(in: "chat", member: "peer")?.name == "小雨")
        #expect(space.peer(in: "chat")?.memberId == "peer")

        let page = try await space.api.messages("chat")
        var timeline = Timeline()
        timeline.merge(page)
        space.storeTimeline(timeline, in: "chat")

        // Also cache a room that won't be in the live inbox to verify pruning.
        space.storeTimeline(timeline, in: "stale-room")
        #expect(space.cachedTimeline("stale-room")?.messages.count == timeline.messages.count)

        let reopened = Workspace(profile: profile, api: makeClient(), root: base)
        #expect(!reopened.loadedInbox)
        #expect(reopened.inbox.rooms == space.inbox.rooms)
        #expect(reopened.inbox.onlineByMember == nil)
        #expect(reopened.inbox.activityByMember == nil)
        #expect(reopened.cachedTimeline("chat") == timeline)

        let other = Workspace(profile: AuthSession(accountId: "other", member: profile.member), api: makeClient(), root: base)
        #expect(other.inbox.rooms.isEmpty)
        #expect(other.cachedTimeline("chat") == nil)

        // Verify snapshot caps disk cache to latest 60 messages and sets hasEarlier.
        let many = (1...75).map {
            Message(seq: $0, senderId: "peer", author: "小雨", body: "m\($0)", createdAt: "2026-11-19T10:00:00", recalled: false, revision: 1)
        }
        var longTimeline = Timeline()
        longTimeline.merge(MessagePage(reactions: nil, messages: many, attachments: nil))
        let snap = longTimeline.snapshot(limit: 60)
        #expect(snap.messages.count == 60)
        #expect(snap.messages.first?.seq == 16)
        #expect(snap.messages.last?.seq == 75)
        #expect(snap.hasEarlier)

        // Pruning drops rooms no longer present in the live inbox.
        reopened.drafts.pruneCachedTimelines(keeping: Set(space.inbox.rooms.map(\.id)))
        #expect(reopened.drafts.cachedTimeline("stale-room") == nil)
        #expect(reopened.drafts.cachedTimeline("chat") != nil)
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
