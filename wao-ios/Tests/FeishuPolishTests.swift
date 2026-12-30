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
        #expect(sectionItems.contains { $0.kind == .select })
        #expect(sectionItems.contains { $0.kind == .copy })
        #expect(sectionItems.contains { $0.kind == .copyLink })
        #expect(Set(layout.allItems.map(\.kind)).count == layout.allItems.count)

        // Delete item sits at the very bottom of manage with destructive styling
        let manageItems = try #require(layout.sections.last?.items)
        #expect(layout.sections.last?.id == "manage")
        let deleteItem = try #require(manageItems.last)
        #expect(deleteItem.kind == .delete)
        #expect(deleteItem.title == "删除")
        #expect(deleteItem.systemImage == "trash")
        #expect(deleteItem.isDestructive)

        // Peer message & bot message keep top 4 cards untouched and expose destructive delete at bottom of manage
        for candidate in [
            makeMessage(seq: 11, senderId: "peer", author: "小雨", body: "别人的消息"),
            makeMessage(seq: 12, senderId: "bot:assistant", author: "助手", body: "机器人通知")
        ] {
            let candidateLayout = ChatMessageMenuModel.layout(
                for: candidate,
                mine: false,
                files: [],
                hasOwnTodo: false,
                hasOwnNote: false,
                selecting: false
            )
            #expect(candidateLayout.quickCards.map(\.kind) == [.reply, .orca, .collect, .note])
            let lastManage = try #require(candidateLayout.sections.last?.items.last)
            #expect(lastManage.kind == .delete)
            #expect(lastManage.isDestructive)
            #expect(!candidateLayout.allItems.contains { $0.kind == .recall })
        }

        // Recalled placeholder exposes only destructive delete in manage (no quick cards)
        let recalledMsg = makeMessage(seq: 13, senderId: "peer", author: "小雨", body: "", recalled: true)
        let recalledLayout = ChatMessageMenuModel.layout(
            for: recalledMsg,
            mine: false,
            files: [],
            hasOwnTodo: false,
            hasOwnNote: false,
            selecting: false
        )
        #expect(recalledLayout.quickCards.isEmpty)
        #expect(recalledLayout.sections.map(\.id) == ["manage"])
        #expect(recalledLayout.sections[0].items.map(\.kind) == [.delete])
        #expect(recalledLayout.sections[0].items[0].isDestructive)

        // Local unpersisted pending message (seq <= 0) exposes no menu actions
        let pendingMsg = makeMessage(seq: 0, body: "发送中的消息")
        #expect(ChatMessageMenuModel.layout(
            for: pendingMsg,
            mine: true,
            files: [],
            hasOwnTodo: false,
            hasOwnNote: false,
            selecting: false
        ).isEmpty)
    }

    // MARK: - 4. Legacy Topic Cache Decoding & Cold-Start Filtering

    @Test func legacyTopicCacheDecodesSafelyAndFiltersOutTopics() throws {
        // 1. Legacy cached Inbox JSON containing a roomKind="topic" room and nested "topic" metadata
        let legacyInboxJSON = """
        {
          "rooms": [
            {
              "id": "chat-1",
              "title": "小雨",
              "updatedAt": "2026-12-21T09:00:00",
              "direct": true,
              "pinned": false,
              "muted": false,
              "unread": 1,
              "lastSeq": 5,
              "readSeq": 4,
              "roomKind": "direct"
            },
            {
              "id": "topic-legacy-1",
              "title": "旧话题房间",
              "updatedAt": "2026-12-21T09:10:00",
              "direct": false,
              "pinned": false,
              "muted": false,
              "unread": 3,
              "lastSeq": 4,
              "readSeq": 1,
              "roomKind": "topic",
              "topic": {
                "roomId": "topic-legacy-1",
                "parentRoomId": "chat-1",
                "status": "open",
                "orcaBotName": "WAO负责人"
              }
            }
          ],
          "people": [
            {"roomId": "chat-1", "memberId": "peer", "name": "小雨"},
            {"roomId": "topic-legacy-1", "memberId": "peer", "name": "小雨"}
          ]
        }
        """
        let decodedInbox = try JSONDecoder().decode(Inbox.self, from: Data(legacyInboxJSON.utf8))
        #expect(decodedInbox.rooms.count == 2)
        #expect(decodedInbox.rooms[1].isLegacyTopic)

        let sanitized = Workspace.stripLegacyTopics(from: decodedInbox)
        #expect(sanitized.removedTopics)
        #expect(sanitized.inbox.rooms.map(\.id) == ["chat-1"])
        #expect(sanitized.inbox.people.map(\.roomId) == ["chat-1"])
        #expect(InboxFilter.allCases == [.all, .unread, .direct, .groups])

        let partitioned = InboxFilter.partition(rooms: decodedInbox.rooms, filter: .all, query: "", titleProvider: { $0.title })
        #expect(partitioned.active.map(\.id) == ["chat-1"])
        #expect(partitioned.completed.isEmpty)

        // 2. Legacy cached Timeline JSON containing a "kind": "topic" conversion alongside "orca"
        let legacyTimelineJSON = """
        {
          "messages": [
            {"seq": 1, "senderId": "demo", "author": "阿林", "body": "你好", "createdAt": "2026-12-21T09:00:00", "recalled": false, "revision": 0}
          ],
          "conversions": {
            "1": [
              {
                "id": "conv-topic-old",
                "seq": 1,
                "kind": "topic",
                "status": "active",
                "creatorId": "demo",
                "creatorName": "阿林",
                "mine": true,
                "accessible": true,
                "targetId": "topic-legacy-1",
                "targetTitle": "旧话题房间"
              },
              {
                "id": "conv-orca-keep",
                "seq": 1,
                "kind": "orca",
                "status": "succeeded",
                "creatorId": "demo",
                "creatorName": "阿林",
                "mine": true,
                "accessible": false,
                "meta": {"label": "WAO负责人"}
              }
            ]
          },
          "hasEarlier": false
        }
        """
        let decodedTimeline = try JSONDecoder().decode(Timeline.self, from: Data(legacyTimelineJSON.utf8))
        let items = decodedTimeline.conversions[1] ?? []
        #expect(items.count == 1)
        #expect(items[0].id == "conv-orca-keep")
        #expect(items[0].kind == .orca)
    }
}
#endif
