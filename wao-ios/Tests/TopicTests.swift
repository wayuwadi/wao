#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

@Suite(.serialized) struct TopicTests {
    private func makeClient() -> APIClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FixtureProtocol.self]
        return APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))
    }

    @Test func roomBackwardCompatibleAndTopicDecoding() throws {
        // Legacy server payload without roomKind, topic, or completed
        let legacyJSON = """
        {
          "id": "r-direct",
          "title": "",
          "updatedAt": "2026-12-19T09:00:00",
          "direct": true,
          "pinned": false,
          "muted": false,
          "unread": 2,
          "lastSeq": 10,
          "readSeq": 8,
          "preview": "你好"
        }
        """
        let legacy = try JSONDecoder().decode(Room.self, from: Data(legacyJSON.utf8))
        #expect(!legacy.isTopic)
        #expect(!legacy.isGroup)
        #expect(!legacy.isCompleted)
        #expect(legacy.roomKind == nil)
        #expect(legacy.topic == nil)

        // Phase 1 topic payload with full TopicMeta
        let topicJSON = """
        {
          "id": "topic-abc",
          "title": "排查发布链路",
          "updatedAt": "2026-12-19T10:30:00",
          "direct": false,
          "pinned": false,
          "muted": false,
          "unread": 1,
          "lastSeq": 5,
          "readSeq": 4,
          "completed": false,
          "roomKind": "topic",
          "topic": {
            "roomId": "topic-abc",
            "parentRoomId": "r-direct",
            "parentRoomTitle": "娃哥",
            "sourceSeqs": [3913],
            "status": "needs_user",
            "visibility": "shared",
            "createdBy": "wd",
            "orcaOwnerMemberId": "wd",
            "orcaBotId": "086b394c",
            "orcaBotName": "WAO负责人",
            "orcaNodeId": "mac_1",
            "orcaChatId": "chat-uuid",
            "orcaAutoDispatch": true,
            "orcaTriggerPolicy": "owner_only",
            "lastDispatchedSeq": 3,
            "createdAt": "2026-12-19T10:00:00",
            "updatedAt": "2026-12-19T10:30:00",
            "resolvedAt": null
          }
        }
        """
        let topicRoom = try JSONDecoder().decode(Room.self, from: Data(topicJSON.utf8))
        #expect(topicRoom.isTopic)
        #expect(!topicRoom.isGroup)
        #expect(!topicRoom.isCompleted)
        let meta = try #require(topicRoom.topic)
        #expect(meta.parentRoomId == "r-direct")
        #expect(meta.parentRoomTitle == "娃哥")
        #expect(meta.sourceSeqs == [3913])
        #expect(meta.topicStatus == .needsUser)
        #expect(meta.topicVisibility == .shared)
        #expect(meta.triggerPolicy == .ownerOnly)
        #expect(meta.hasOrcaBinding)
        #expect(meta.autoDispatchEnabled)
        #expect(meta.canSyncToOrca(memberId: "wd", roomLastSeq: topicRoom.lastSeq))
        #expect(!meta.canSyncToOrca(memberId: "wg", roomLastSeq: topicRoom.lastSeq))
        #expect(!meta.canSyncToOrca(memberId: "wd", roomLastSeq: 3))
    }

    @Test func conversionKindTopicDecodingAndVisibility() throws {
        let json = """
        {
          "id": "conv-topic-1",
          "seq": 3913,
          "kind": "topic",
          "status": "active",
          "creatorId": "wd",
          "creatorName": "娃弟",
          "mine": true,
          "accessible": true,
          "targetId": "topic-abc",
          "targetTitle": "排查发布链路",
          "targetStatus": "needs_user",
          "targetRoute": "/communication?room=topic-abc",
          "meta": { "label": "WAO负责人" }
        }
        """
        let item = try JSONDecoder().decode(MessageConversionItem.self, from: Data(json.utf8))
        #expect(item.kind == .topic)
        #expect(item.isVisible)
        #expect(item.targetId == "topic-abc")
        #expect(item.targetTitle == "排查发布链路")
        #expect(item.targetStatus == "needs_user")
        #expect(item.targetRoute == "/communication?room=topic-abc")
        #expect(item.meta?["label"] == "WAO负责人")
        #expect(ConversionKind.topic.sortOrder < ConversionKind.orca.sortOrder)
    }

    @Test func inboxTopicFilterAndCompletedPartitioning() {
        let direct = Room(id: "d1", title: "小雨", updatedAt: "", direct: true, pinned: false, muted: false,
                          unread: 1, lastSeq: 2, readSeq: 1, joinedSeq: 0, latestUnreadSeq: 2,
                          preview: "hi", manualUnread: nil, avatarVersion: nil, completed: false, roomKind: "direct", topic: nil)
        let group = Room(id: "g1", title: "读书会", updatedAt: "", direct: false, pinned: false, muted: false,
                         unread: 0, lastSeq: 3, readSeq: 3, joinedSeq: 0, latestUnreadSeq: nil,
                         preview: "ok", manualUnread: nil, avatarVersion: nil, completed: false, roomKind: "group", topic: nil)
        let openTopic = Room(id: "t1", title: "接口排查", updatedAt: "", direct: false, pinned: false, muted: false,
                             unread: 1, lastSeq: 4, readSeq: 3, joinedSeq: 0, latestUnreadSeq: 4,
                             preview: "Bot 回复", manualUnread: nil, avatarVersion: nil, completed: false, roomKind: "topic",
                             topic: TopicMeta(roomId: "t1", parentRoomId: "d1", parentRoomTitle: "小雨", status: "open", orcaBotName: "WAO负责人"))
        let resolvedTopic = Room(id: "t2", title: "历史问题", updatedAt: "", direct: false, pinned: false, muted: false,
                                 unread: 0, lastSeq: 2, readSeq: 2, joinedSeq: 0, latestUnreadSeq: nil,
                                 preview: "已解决", manualUnread: nil, avatarVersion: nil, completed: true, roomKind: "topic",
                                 topic: TopicMeta(roomId: "t2", status: "resolved"))

        let rooms = [direct, group, openTopic, resolvedTopic]

        // 全部: active has direct, group, openTopic; completed has resolvedTopic
        let allPart = InboxFilter.partition(rooms: rooms, filter: .all, query: "", titleProvider: \.title)
        #expect(allPart.active.map(\.id) == ["d1", "g1", "t1"])
        #expect(allPart.completed.map(\.id) == ["t2"])

        // 群聊 excludes topics
        let groupPart = InboxFilter.partition(rooms: rooms, filter: .groups, query: "", titleProvider: \.title)
        #expect(groupPart.active.map(\.id) == ["g1"])
        #expect(groupPart.completed.isEmpty)

        // 话题 includes open + resolved (partitioned into active vs completed)
        let topicPart = InboxFilter.partition(rooms: rooms, filter: .topics, query: "", titleProvider: \.title)
        #expect(topicPart.active.map(\.id) == ["t1"])
        #expect(topicPart.completed.map(\.id) == ["t2"])

        // Search matches bot name & parent room title on topic
        let botSearch = InboxFilter.partition(rooms: rooms, filter: .topics, query: "WAO负责人", titleProvider: \.title)
        #expect(botSearch.active.map(\.id) == ["t1"])
    }

    @Test func topicRequestBuilderDefaultsAndOwnerOnlyPolicy() {
        // Standalone new topic -> default visibility private, no forced Orca policy when unbound
        let standalone = TopicRequestBuilder.makeCreateRequest(
            nonce: "n1",
            title: "独立思考",
            parentRoomId: nil
        )
        #expect(standalone.visibility == "private")
        #expect(standalone.parentRoomId == nil)
        #expect(standalone.orcaTriggerPolicy == nil)
        #expect(standalone.orcaAutoDispatch == nil)

        // Standalone with Bot -> private + mandatory default owner_only
        let standaloneWithBot = TopicRequestBuilder.makeCreateRequest(
            nonce: "n2",
            title: "找机器人排查",
            parentRoomId: nil,
            orcaBotId: "bot-1",
            orcaBotName: "WAO负责人"
        )
        #expect(standaloneWithBot.visibility == "private")
        #expect(standaloneWithBot.orcaTriggerPolicy == "owner_only")
        #expect(standaloneWithBot.orcaAutoDispatch == true)

        // From chat message -> default visibility shared + owner_only when bound
        let fromChat = TopicRequestBuilder.makeFusedOrcaTopicRequest(
            nonce: "n3",
            title: "  ",
            roomId: "chat",
            seqs: [3, 1, 3],
            instruction: "先排查原因",
            botId: "bot_dev_1",
            botName: "研发负责人",
            targetNodeId: "mac_home_1111",
            selectedAttachments: ["1:0"]
        )
        #expect(fromChat.title == nil)
        #expect(fromChat.parentRoomId == "chat")
        #expect(fromChat.sourceSeqs == [1, 3])
        #expect(fromChat.visibility == "shared")
        #expect(fromChat.orcaTriggerPolicy == "owner_only")
        #expect(fromChat.orcaAutoDispatch == true)
        #expect(fromChat.initialMessage == "先排查原因")
        #expect(fromChat.includeQuotes == true)
        #expect(fromChat.selectedAttachments == ["1:0"])

        // Explicit private override from chat
        let privateOverride = TopicRequestBuilder.makeFusedOrcaTopicRequest(
            nonce: "n4",
            roomId: "chat",
            seqs: [2],
            visibility: .private,
            botId: "bot_dev_1",
            botName: "研发负责人"
        )
        #expect(privateOverride.visibility == "private")
        #expect(privateOverride.orcaTriggerPolicy == "owner_only")
    }

    @MainActor @Test func topicApiAndWorkspaceRoundTrip() async throws {
        FixtureProtocol.resetTopics()
        defer { FixtureProtocol.resetTopics() }

        let api = makeClient()
        let root = URL.temporaryDirectory.appending(path: String.requestID)
        defer { try? FileManager.default.removeItem(at: root) }
        let profile: AuthSession = try await api.get("/api/auth/session")
        let workspace = Workspace(profile: profile, api: api, root: root)

        let req = TopicRequestBuilder.makeFusedOrcaTopicRequest(
            nonce: "ios_topic_roundtrip",
            title: "书店行程跟进",
            roomId: "chat",
            seqs: [1],
            instruction: "整理一下路线",
            botId: "bot_dev_1",
            botName: "研发负责人",
            targetNodeId: "mac_home_1111"
        )
        let detail = try await workspace.createTopic(req)
        #expect(detail.title == "书店行程跟进")
        #expect(detail.topic.visibility == "shared")
        #expect(detail.topic.orcaTriggerPolicy == "owner_only")
        #expect(detail.conversions?.first?.kind == .topic)
        #expect(detail.conversions?.first?.targetId == detail.roomId)

        let filterIds = try await api.topicFilterRoomIds()
        #expect(filterIds.contains(detail.roomId))

        let listed = try await workspace.refreshTopics()
        #expect(listed.contains { $0.roomId == detail.roomId && $0.title == "书店行程跟进" })

        let updated = try await workspace.updateTopic(
            roomId: detail.roomId,
            UpdateTopicRequest(status: TopicStatus.resolved.rawValue, orcaTriggerPolicy: TopicOrcaTriggerPolicy.mentionOnly.rawValue)
        )
        #expect(updated.topicStatus == .resolved)
        #expect(updated.triggerPolicy == .mentionOnly)
        #expect(workspace.room(id: detail.roomId)?.isCompleted == true)

        let synced = try await workspace.syncTopicToOrca(roomId: detail.roomId)
        #expect(synced.dispatchKind == "topic_turn")
        #expect(synced.botName == "研发负责人")
    }

    @Test func topicMentionBuilderMergesHumansAndOrcaBotsAndIsolatesNonTopicRooms() {
        #expect(TopicMentionBuilder.tokenAtEnd(of: "wadi@wayuwa.cn") == nil)
        #expect(TopicMentionBuilder.tokenAtEnd(of: "@@") == nil)
        let atToken = TopicMentionBuilder.tokenAtEnd(of: "@")
        #expect(atToken?.query == "")
        let filterToken = TopicMentionBuilder.tokenAtEnd(of: "帮我看下 @WAO")
        #expect(filterToken?.query == "WAO")

        let participants = [
            Inbox.Person(roomId: "t1", memberId: "wd", name: "娃弟", avatarVersion: nil, joinedSeq: 0, readSeq: 2),
            Inbox.Person(roomId: "t1", memberId: "wg", name: "娃哥", avatarVersion: nil, joinedSeq: 0, readSeq: 2),
        ]
        let nodes = [
            OrcaNode(
                deviceId: "mac_wd_1",
                deviceLabel: "娃弟 Mac",
                platform: "macos",
                appVersion: "1.1.10",
                orcaInstalled: true,
                orcaRunning: true,
                onlineState: .online,
                lastSeenAt: "2026-12-21T12:00:00",
                bots: [
                    OrcaNodeBot(id: "bot_wao", name: "WAO负责人", agent: "antigravity", paused: false, specialty: "WAO", hasHomeChat: true),
                    OrcaNodeBot(id: "bot_wd", name: "娃弟", agent: "codex", paused: false, specialty: "助理", hasHomeChat: true),
                    OrcaNodeBot(id: "bot_paused", name: "暂停Bot", agent: "codex", paused: true, specialty: "", hasHomeChat: false),
                ]
            ),
            OrcaNode(
                deviceId: "win_wd_2",
                deviceLabel: "家里 Win",
                platform: "windows",
                appVersion: "1.1.10",
                orcaInstalled: true,
                orcaRunning: false,
                onlineState: .offline,
                lastSeenAt: "2026-12-21T11:00:00",
                bots: [
                    OrcaNodeBot(id: "bot_wao", name: "WAO负责人", agent: "antigravity", paused: false, specialty: "WAO", hasHomeChat: true),
                ]
            ),
        ]
        let boundTopic = TopicMeta(
            roomId: "t1",
            parentRoomId: "r1",
            parentRoomTitle: "娃哥",
            sourceSeqs: [1],
            status: "open",
            visibility: "shared",
            createdBy: "wd",
            orcaOwnerMemberId: "wd",
            orcaBotId: "bot_wao",
            orcaBotName: "WAO负责人",
            orcaNodeId: "mac_wd_1",
            orcaChatId: nil,
            orcaAutoDispatch: true,
            orcaTriggerPolicy: "owner_only",
            lastDispatchedSeq: 1,
            createdAt: nil,
            updatedAt: nil,
            resolvedAt: nil
        )

        // Topic room: includes human peers (excluding me) + deduplicated Orca bots (excluding paused)
        let allInTopic = TopicMentionBuilder.candidates(
            isTopic: true,
            query: "",
            participants: participants,
            me: "wd",
            orcaNodes: nodes,
            boundTopic: boundTopic
        )
        #expect(allInTopic.map(\.name) == ["娃哥", "WAO负责人", "娃弟"])
        #expect(allInTopic.filter { $0.kind == .orcaBot }.map(\.name) == ["WAO负责人", "娃弟"])
        #expect(allInTopic.first { $0.name == "WAO负责人" }?.isBound == true)

        // Filtering by @WAO
        let filtered = TopicMentionBuilder.candidates(
            isTopic: true,
            query: "WAO",
            participants: participants,
            me: "wd",
            orcaNodes: nodes,
            boundTopic: boundTopic
        )
        #expect(filtered.count == 1)
        #expect(filtered[0].name == "WAO负责人")
        #expect(filtered[0].kind == .orcaBot)

        // Applying candidate replaces @WAO with @WAO负责人 
        let applied = TopicMentionBuilder.applying(filtered[0], to: "帮我看下 @WAO", token: filterToken!)
        #expect(applied == "帮我看下 @WAO负责人 ")

        // Non-topic room: NEVER includes Orca bots
        let inGroup = TopicMentionBuilder.candidates(
            isTopic: false,
            query: "",
            participants: participants,
            me: "wd",
            orcaNodes: nodes,
            boundTopic: nil
        )
        #expect(inGroup.map(\.name) == ["娃哥"])
        #expect(inGroup.allSatisfy { $0.kind == .member })
    }
}
#endif
