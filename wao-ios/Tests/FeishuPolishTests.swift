#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

@Suite(.serialized) struct FeishuPolishTests {
    private func makeMessage(
        seq: Int,
        senderId: String = "demo",
        author: String = "阿林",
        body: String = "正文内容",
        createdAt: String = "2026-12-21T09:00:00",
        recalled: Bool = false
    ) -> Message {
        Message(
            seq: seq,
            senderId: senderId,
            author: author,
            body: body,
            createdAt: createdAt,
            richBody: nil,
            quote: nil,
            quoteAuthor: nil,
            quoteFileName: nil,
            fileName: nil,
            mediaType: nil,
            nonce: nil,
            recalled: recalled,
            revision: 0
        )
    }

    // MARK: - 1. Emoji Catalog Regression

    @Test func emojiCatalogIsBundledNonEmptyAndComplete() throws {
        #expect(!ChatEmoji.items.isEmpty)
        #expect(ChatEmoji.items.count == 291)
        #expect(ChatEmoji.dailyItems.count == 12)
        #expect(ChatEmoji.defaultItems.count == 279)
        #expect(ChatEmoji.byKey.count == ChatEmoji.items.count)
        #expect(ChatEmoji.byToken.count == ChatEmoji.items.count)

        let recent = ChatEmoji.recent([])
        #expect(recent.count == ChatEmoji.columns * 2)
        #expect(recent.allSatisfy { $0.daily != true })
        #expect(recent.first?.key == "OK")

        let customRecent = ChatEmoji.recent(["HEART", "UNKNOWN_KEY", "WAO_WATER", "HEART"])
        #expect(customRecent.count == 14)
        #expect(customRecent.first?.key == "HEART")
        #expect(!customRecent.contains { $0.daily == true })

        let outgoing = ChatEmoji.outgoing("收到[OK][赞]")
        let html = try #require(outgoing.html)
        #expect(html.contains("data-chat-emoji=\"OK\""))
        #expect(html.contains("data-chat-emoji=\"THUMBSUP\""))
        let parsed = ChatEmoji.parts(outgoing.text, rich: html)
        #expect(parsed.compactMap { $0.1?.key } == ["OK", "THUMBSUP"])
    }

    // MARK: - 2. Forced Light Mode Policy & Config

    @Test func forcedLightModePolicyAndProjectConfig() throws {
        #expect(AppAppearancePolicy.forcesLightMode)
        #expect(AppAppearancePolicy.infoPlistKey == "UIUserInterfaceStyle")
        #expect(AppAppearancePolicy.infoPlistValue == "Light")

        let packageRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let plistURL = packageRoot.appendingPathComponent("Info.plist")
        if FileManager.default.fileExists(atPath: plistURL.path) {
            let data = try Data(contentsOf: plistURL)
            let plist = try #require(
                PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
            )
            #expect(plist["UIUserInterfaceStyle"] as? String == "Light")
        }
        let projectYmlURL = packageRoot.appendingPathComponent("project.yml")
        if FileManager.default.fileExists(atPath: projectYmlURL.path) {
            let yml = try String(contentsOf: projectYmlURL, encoding: .utf8)
            #expect(yml.contains("INFOPLIST_KEY_UIUserInterfaceStyle: Light"))
        }
    }

    // MARK: - 3. Feishu Message Action Sheet Model

    @Test func feishuMenuGroupingAndMessageLinkBuilder() throws {
        let baseURL = try #require(URL(string: "https://wao.wayuwa.cn"))
        let link = ChatMessageMenuModel.messageLinkURL(baseURL: baseURL, roomId: "topic-abc", seq: 42)
        #expect(link == "https://wao.wayuwa.cn/communication?room=topic-abc&message=42")
        #expect(ChatMessageMenuModel.messageLinkURL(baseURL: baseURL, roomId: "  ", seq: 1) == nil)
        #expect(ChatMessageMenuModel.messageLinkURL(baseURL: baseURL, roomId: "chat", seq: 0) == nil)

        let msg = makeMessage(seq: 10, body: "排查一下发布日志")
        let layout = ChatMessageMenuModel.layout(
            for: msg,
            mine: true,
            files: [],
            hasOwnTodo: false,
            hasOwnNote: false,
            selecting: false
        )
        #expect(layout.quickCards.count == 4)
        #expect(layout.quickCards.map(\.kind) == [.reply, .orca, .collect, .note])
        #expect(layout.quickCards.map(\.shortTitle) == ["回复", "转到 Orca", "转待办", "转小记"])
        #expect(layout.sections.map(\.id) == ["primary", "manage"])
        let sectionItems = layout.sections.flatMap(\.items)
        #expect(sectionItems.contains { $0.kind == .topic })
        #expect(sectionItems.contains { $0.kind == .copy })
        #expect(sectionItems.contains { $0.kind == .copyLink })
        #expect(Set(layout.allItems.map(\.kind)).count == layout.allItems.count)
    }

    // MARK: - 4. Feishu Topic Inline Card, Thread Split & Inbox Row

    @Test func feishuTopicInlineCardAndGracefulDegradation() {
        let item = MessageConversionItem(
            id: "conv-1",
            seq: 10,
            kind: .topic,
            status: "active",
            creatorId: "wd",
            creatorName: "娃弟",
            mine: true,
            accessible: true,
            targetId: "topic-1",
            targetTitle: "排查表情面板",
            targetStatus: "open",
            targetRoute: "/communication?room=topic-1",
            meta: ["label": "WAO负责人"],
            createdAt: nil,
            updatedAt: nil
        )

        // When Room is not yet cached: graceful fallback
        let fallback = TopicInlineCardSummary(item: item, room: nil)
        #expect(fallback.title == "排查表情面板")
        #expect(fallback.botName == "WAO负责人")
        #expect(fallback.replyCount == nil)
        #expect(fallback.latestReplyPreview == nil)
        #expect(fallback.replyCountText == "话题讨论")
        #expect(!fallback.showsStatusBadge)

        // When Room is cached with replies & needs_user status
        let cachedRoom = Room(
            id: "topic-1",
            title: "排查表情面板",
            updatedAt: "2026-12-21T09:10:00",
            direct: false,
            pinned: false,
            muted: false,
            unread: 2,
            lastSeq: 4,
            readSeq: 2,
            joinedSeq: 0,
            latestUnreadSeq: 4,
            preview: "WAO负责人：已定位根因",
            manualUnread: nil,
            avatarVersion: nil,
            completed: false,
            roomKind: "topic",
            topic: TopicMeta(
                roomId: "topic-1",
                parentRoomId: "r-direct",
                parentRoomTitle: "娃哥",
                status: "needs_user",
                orcaBotName: "WAO负责人"
            )
        )
        let rich = TopicInlineCardSummary(item: item, room: cachedRoom)
        #expect(rich.replyCount == 3)
        #expect(rich.replyCountText == "3 条回复")
        #expect(rich.latestReplyPreview == "WAO负责人：已定位根因")
        #expect(rich.unread == 2)
        #expect(rich.showsStatusBadge)
        #expect(rich.status == .needsUser)

        // Private inaccessible topic
        let privateItem = MessageConversionItem(
            id: "conv-2",
            seq: 11,
            kind: .topic,
            status: "active",
            creatorId: "other",
            creatorName: "小雨",
            mine: false,
            accessible: false,
            targetId: nil,
            targetTitle: nil,
            targetStatus: nil,
            targetRoute: nil,
            meta: nil,
            createdAt: nil,
            updatedAt: nil
        )
        let locked = TopicInlineCardSummary(item: privateItem, room: nil)
        #expect(!locked.accessible)
        #expect(locked.replyCountText == "私密话题 · 仅参与者可见")
    }

    @Test func feishuTopicThreadSplitAndInboxPresentation() {
        let m1 = makeMessage(seq: 1, author: "娃哥", body: "手机表情坏了")
        let m2 = makeMessage(seq: 2, senderId: "bot:orca_1", author: "WAO负责人", body: "排查中")
        let m3 = makeMessage(seq: 3, author: "娃弟", body: "已修复")

        let split = TopicThreadSplit(messages: [m1, m2, m3], hasEarlier: false, roomLastSeq: 3)
        #expect(split.rootMessage?.seq == 1)
        #expect(split.replies.map(\.seq) == [2, 3])
        #expect(split.replyCount == 2)
        #expect(split.dividerLabel == "2 条回复")

        let noReplies = TopicThreadSplit(messages: [m1], hasEarlier: false, roomLastSeq: 1)
        #expect(noReplies.rootMessage?.seq == 1)
        #expect(noReplies.replies.isEmpty)
        #expect(noReplies.dividerLabel == "暂无回复")

        let openTopicRoom = Room(
            id: "t-open",
            title: "话题 A",
            updatedAt: "2026-12-21T09:15:00",
            direct: false,
            pinned: false,
            muted: false,
            unread: 0,
            lastSeq: 3,
            readSeq: 3,
            joinedSeq: 0,
            latestUnreadSeq: nil,
            preview: "娃弟：已修复",
            manualUnread: nil,
            avatarVersion: nil,
            completed: false,
            roomKind: "topic",
            topic: TopicMeta(roomId: "t-open", parentRoomId: "r1", parentRoomTitle: "娃哥", status: "open")
        )
        let openSummary = TopicInboxRowSummary(room: openTopicRoom, showPreview: true)
        #expect(openSummary.visibleStatusBadge == nil)
        #expect(openSummary.subtitle == "来自「娃哥」 · 娃弟：已修复")

        let resolvedTopicRoom = openTopicRoom.withTopic(
            TopicMeta(roomId: "t-open", parentRoomId: "r1", parentRoomTitle: "娃哥", status: "resolved")
        )
        let resolvedSummary = TopicInboxRowSummary(room: resolvedTopicRoom, showPreview: true)
        #expect(resolvedSummary.visibleStatusBadge == .resolved)

        #expect(TopicThreadPresentation.composerPlaceholder(isTopic: true, roomName: "话题 A", hasMedia: false) == "回复话题...")
        #expect(TopicThreadPresentation.composerPlaceholder(isTopic: false, roomName: "娃哥", hasMedia: false) == "发送给 娃哥")
        #expect(TopicThreadPresentation.composerPlaceholder(isTopic: true, roomName: "话题 A", hasMedia: true) == "添加文字说明（可选）")
    }
}
#endif
