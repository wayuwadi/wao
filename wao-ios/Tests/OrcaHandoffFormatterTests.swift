#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

struct OrcaHandoffFormatterTests {
    private func makeMessage(
        seq: Int,
        senderId: String = "demo",
        author: String = "阿林",
        body: String = "",
        createdAt: String = "2026-12-20T19:52:10",
        fileName: String? = nil,
        mediaType: String? = nil,
        recalled: Bool = false,
        revision: Int = 1,
        replySeq: Int? = nil,
        quoteAuthor: String? = nil,
        quote: String? = nil,
        quoteFileName: String? = nil,
        taskCommentMention: Bool? = nil
    ) -> Message {
        Message(
            seq: seq,
            senderId: senderId,
            author: author,
            body: body,
            createdAt: createdAt,
            richBody: nil,
            quote: quote,
            quoteAuthor: quoteAuthor,
            quoteFileName: quoteFileName,
            fileName: fileName,
            mediaType: mediaType,
            nonce: nil,
            recalled: recalled,
            revision: revision,
            taskCommentMention: taskCommentMention,
            replySeq: replySeq
        )
    }

    private func makeNode(
        id: String = "mac_1",
        label: String = "wagedeMacBook-Pro",
        platform: String = "macos",
        onlineState: OrcaNodeOnlineState = .online,
        lastSeenAt: String = "2026-12-20T19:52:00",
        bots: [OrcaNodeBot] = [
            OrcaNodeBot(id: "b1", name: "研发", agent: "antigravity", paused: false, specialty: "", hasHomeChat: true)
        ]
    ) -> OrcaNode {
        OrcaNode(
            deviceId: id,
            deviceLabel: label,
            platform: platform,
            appVersion: "1.2.0",
            orcaInstalled: true,
            orcaRunning: onlineState == .online,
            onlineState: onlineState,
            lastSeenAt: lastSeenAt,
            bots: bots
        )
    }

    @Test func singleTextMessageMatchesWebFormat() {
        let msg = makeMessage(seq: 12, author: "娃弟", body: "优化一下手机长按菜单", createdAt: "2026-12-20T19:53:44")
        let md = OrcaHandoffFormatter.buildMarkdown(
            roomId: "room_abc",
            roomTitle: "娃弟",
            isDirect: true,
            messages: [msg],
            attachments: [],
            instruction: "先出方案"
        )
        let expected = """
        【来自 WAO 聊天需求转交】
        - 会话：娃弟（私聊，roomId: room_abc，seq: 12）
        - 发送人：娃弟 · 2026-12-20 19:53
        - 补充指令：先出方案

        ### 聊天原文
        优化一下手机长按菜单
        """
        #expect(md == expected)
    }

    @Test func blankInstructionAndBlankRoomTitleFallback() {
        let msg = makeMessage(seq: 5, body: "排查线上接口", createdAt: "2026-12-20T10:00:00")
        let md = OrcaHandoffFormatter.buildMarkdown(
            roomId: "r1",
            roomTitle: "   ",
            isDirect: false,
            messages: [msg],
            attachments: [],
            instruction: "   \n  "
        )
        #expect(md.contains("- 会话：群聊（群聊，roomId: r1，seq: 5）"))
        #expect(!md.contains("补充指令"))
    }

    @Test func multiMessageDeduplicatesSortsFiltersRecalledAndFormatsMarkers() {
        let m2 = makeMessage(seq: 20, author: "阿林", body: "补充第二条", createdAt: "2026-12-20T11:05:00", fileName: "spec.pdf", mediaType: "application/pdf")
        let m1Old = makeMessage(seq: 10, author: "小雨", body: "旧版", revision: 1)
        let m1New = makeMessage(seq: 10, author: "小雨", body: "请看截图", createdAt: "2026-12-20T11:00:00", revision: 2)
        let recalled = makeMessage(seq: 15, body: "已撤回", recalled: true)
        let atts = [
            Attachment(seq: 10, idx: 0, fileName: "shot1.png", mediaType: "image/png"),
            Attachment(seq: 10, idx: 1, fileName: "shot2.jpg", mediaType: "image/jpeg"),
            Attachment(seq: 20, idx: 1, fileName: "voice-5s.m4a", mediaType: "audio/mp4"),
            Attachment(seq: 20, idx: 0, fileName: "spec.pdf", mediaType: "application/pdf")
        ]
        let md = OrcaHandoffFormatter.buildMarkdown(
            roomId: "g1",
            roomTitle: "研发群",
            isDirect: false,
            messages: [m2, m1Old, recalled, m1New],
            attachments: atts,
            includeQuotes: false
        )
        #expect(md.contains("- 会话：研发群（群聊，roomId: g1，seq: 10, 20）"))
        #expect(!md.contains("- 发送人："))
        #expect(md.contains("[10] 小雨 · 2026-12-20 11:00\n请看截图\n[图1] [图2]"))
        #expect(md.contains("[20] 阿林 · 2026-12-20 11:05\n补充第二条\n[文件1] spec.pdf"))
        #expect(!md.contains("voice-5s.m4a"))
        #expect(!md.contains("旧版"))
        #expect(!md.contains("已撤回"))
    }

    @Test func quoteContextAndImageFallbackSubject() {
        let quoted = makeMessage(seq: 1, senderId: "peer", author: "小雨", body: "原图说明", fileName: "ref.png", mediaType: "image/png")
        let replyMsg = makeMessage(
            seq: 2,
            author: "阿林",
            body: "",
            fileName: "new.png",
            mediaType: "image/png",
            replySeq: 1,
            quoteAuthor: "回退作者",
            quote: "回退文本"
        )
        let imgOnly = [Attachment(seq: 2, idx: 0, fileName: "new.png", mediaType: "image/png")]
        let withQuotes = OrcaHandoffFormatter.buildMarkdown(
            roomId: "chat",
            roomTitle: "小雨",
            isDirect: true,
            messages: [replyMsg],
            attachments: imgOnly,
            quotedMessages: [1: quoted],
            includeQuotes: true
        )
        #expect(withQuotes.contains("[图1]"))
        #expect(withQuotes.contains("### 引用上下文\n> 小雨：原图说明 [引用图]"))

        let withoutQuotes = OrcaHandoffFormatter.buildMarkdown(
            roomId: "chat",
            roomTitle: "小雨",
            isDirect: true,
            messages: [replyMsg],
            attachments: imgOnly,
            quotedMessages: [1: quoted],
            includeQuotes: false
        )
        #expect(!withoutQuotes.contains("### 引用上下文"))

        let fallbackMd = OrcaHandoffFormatter.buildMarkdown(
            roomId: "chat",
            roomTitle: "小雨",
            isDirect: true,
            messages: [makeMessage(seq: 3, body: "", fileName: "voice-3s.m4a", mediaType: "audio/mp4")],
            attachments: []
        )
        #expect(fallbackMd.contains("（仅附件消息，请结合下方截图查看）"))

        let imgSubject = OrcaHandoffFormatter.buildSubject(roomTitle: "小雨", isDirect: true, messages: [replyMsg], attachments: imgOnly)
        #expect(imgSubject == "WAO 聊天截图需求（小雨）")

        let textSubject = OrcaHandoffFormatter.buildSubject(
            roomTitle: "小雨",
            isDirect: true,
            messages: [makeMessage(seq: 4, body: String(repeating: "长", count: 60) + "\n第二行")],
            attachments: []
        )
        #expect(textSubject.count == 48)
    }

    @Test func relayStateEvaluationCoversAllBoundaries() {
        let onlineNode = makeNode(onlineState: .online)
        let bot = onlineNode.bots[0]
        let pausedBot = OrcaNodeBot(id: "b2", name: "暂停中", agent: "codex", paused: true, specialty: "", hasHomeChat: false)
        let offlineNode = makeNode(onlineState: .offline)
        let staleNode = makeNode(onlineState: .sleepingOrStale)

        let loading = OrcaRelayState.evaluate(isOnline: true, loading: true, nodes: [], selectedNode: nil, selectedBot: nil, loadError: nil, isNotFoundError: false)
        #expect(loading == .loading)
        #expect(!loading.canSubmitRemote && loading.isLocalFallbackPrimary && !loading.canRetryDetect)

        let offline = OrcaRelayState.evaluate(isOnline: false, loading: false, nodes: [onlineNode], selectedNode: onlineNode, selectedBot: bot, loadError: nil, isNotFoundError: false)
        #expect(offline == .offline)
        #expect(!offline.canSubmitRemote && offline.isLocalFallbackPrimary && !offline.canRetryDetect)

        let unsupported = OrcaRelayState.evaluate(isOnline: true, loading: false, nodes: [], selectedNode: nil, selectedBot: nil, loadError: "当前服务端暂不支持此功能", isNotFoundError: true)
        #expect(unsupported == .serverUnsupported)
        #expect(!unsupported.canSubmitRemote && unsupported.isLocalFallbackPrimary && unsupported.canRetryDetect)

        let noNodes = OrcaRelayState.evaluate(isOnline: true, loading: false, nodes: [], selectedNode: nil, selectedBot: nil, loadError: nil, isNotFoundError: false)
        #expect(noNodes == .noNodes)
        #expect(noNodes.isLocalFallbackPrimary && noNodes.canRetryDetect)

        let failed = OrcaRelayState.evaluate(isOnline: true, loading: false, nodes: [], selectedNode: nil, selectedBot: nil, loadError: "HTTP 502", isNotFoundError: false)
        #expect(failed == .loadFailed("HTTP 502"))
        #expect(failed.isLocalFallbackPrimary && failed.canRetryDetect)

        let noBots = OrcaRelayState.evaluate(isOnline: true, loading: false, nodes: [onlineNode], selectedNode: onlineNode, selectedBot: pausedBot, loadError: nil, isNotFoundError: false)
        #expect(noBots == .noAvailableBots(nodeLabel: "wagedeMacBook-Pro"))
        #expect(noBots.isLocalFallbackPrimary && noBots.canRetryDetect)

        let noBotsFallback = OrcaRelayState.evaluate(isOnline: true, loading: false, nodes: [onlineNode], selectedNode: nil, selectedBot: nil, loadError: nil, isNotFoundError: false)
        #expect(noBotsFallback == .noAvailableBots(nodeLabel: "执行节点"))

        let queuedOffline = OrcaRelayState.evaluate(isOnline: true, loading: false, nodes: [offlineNode], selectedNode: offlineNode, selectedBot: bot, loadError: nil, isNotFoundError: false)
        #expect(queuedOffline == .remoteQueued(node: offlineNode))
        #expect(queuedOffline.canSubmitRemote && !queuedOffline.isLocalFallbackPrimary)
        #expect(queuedOffline.bannerTitle == "wagedeMacBook-Pro（macOS）· 离线")

        let queuedStale = OrcaRelayState.evaluate(isOnline: true, loading: false, nodes: [staleNode], selectedNode: staleNode, selectedBot: bot, loadError: nil, isNotFoundError: false)
        #expect(queuedStale == .remoteQueued(node: staleNode))
        #expect(queuedStale.canSubmitRemote)
        #expect(queuedStale.bannerTitle == "wagedeMacBook-Pro（macOS）· 可能休眠")

        let ready = OrcaRelayState.evaluate(isOnline: true, loading: false, nodes: [onlineNode], selectedNode: onlineNode, selectedBot: bot, loadError: nil, isNotFoundError: false)
        #expect(ready == .remoteReady(node: onlineNode))
        #expect(ready.canSubmitRemote && !ready.isLocalFallbackPrimary)
        #expect(ready.bannerTitle == "wagedeMacBook-Pro（macOS）· 在线")

        for state in [loading, offline, unsupported, noNodes, failed, noBots, queuedOffline, queuedStale, ready] {
            #expect(!state.bannerTitle.contains("家中 Mac"))
            #expect(!state.bannerDetail.contains("家中 Mac"))
        }

        #expect(OrcaRelayState.localPrimaryActionTitle(orcaAppInstalled: true) == "复制并打开 Orca")
        #expect(OrcaRelayState.localPrimaryActionTitle(orcaAppInstalled: false) == "一键复制打包内容")
    }

    @Test func aggregatesBotsAcrossNodesWithOnlinePriorityAndPlatformLabels() {
        #expect(OrcaHandoffFormatter.platformLabel("windows") == "Windows")
        #expect(OrcaHandoffFormatter.platformLabel("win32") == "Windows")
        #expect(OrcaHandoffFormatter.platformLabel("macos") == "macOS")
        #expect(OrcaHandoffFormatter.platformLabel("darwin") == "macOS")
        #expect(OrcaHandoffFormatter.platformLabel("linux") == "Linux")
        #expect(OrcaHandoffFormatter.platformLabel("  ") == "未知平台")

        let sharedOnMac = OrcaNodeBot(id: "bot_shared", name: "WAO-研发负责人（24h）", agent: "antigravity", paused: false, specialty: "旧快照", hasHomeChat: true)
        let macOnly = OrcaNodeBot(id: "bot_mac_only", name: "Mac 本机助手", agent: "codex", paused: false, specialty: "macOS", hasHomeChat: true)
        let sharedOnWin = OrcaNodeBot(id: "bot_shared", name: "WAO-研发负责人（24h）", agent: "antigravity", paused: false, specialty: "Windows 24h", hasHomeChat: true)

        let offlineMac = makeNode(
            id: "mac_pro_1",
            label: "wagedeMacBook-Pro",
            platform: "macos",
            onlineState: .offline,
            lastSeenAt: "2026-12-20T18:00:00",
            bots: [sharedOnMac, macOnly]
        )
        let onlineWin = makeNode(
            id: "win_home_24h",
            label: "Home-Win32G",
            platform: "windows",
            onlineState: .online,
            lastSeenAt: "2026-12-21T10:00:00",
            bots: [sharedOnWin]
        )

        let aggregated = OrcaHandoffFormatter.aggregateBots(from: [offlineMac, onlineWin])
        #expect(aggregated.count == 2)
        #expect(aggregated[0].id == "bot_shared")
        #expect(aggregated[0].preferredNode.deviceId == "win_home_24h")
        #expect(aggregated[0].hostNodes.map(\.deviceId) == ["win_home_24h", "mac_pro_1"])
        #expect(OrcaHandoffFormatter.botOptionLabel(aggregated[0]) == "WAO-研发负责人（24h）（Home-Win32G · 在线）")
        #expect(OrcaHandoffFormatter.nodeOptionLabel(onlineWin) == "Home-Win32G · Windows（在线）")

        #expect(aggregated[1].id == "bot_mac_only")
        #expect(aggregated[1].preferredNode.deviceId == "mac_pro_1")
        #expect(OrcaHandoffFormatter.botOptionLabel(aggregated[1]) == "Mac 本机助手（wagedeMacBook-Pro · 离线）")
    }

    @Test func menuOrderAndAdaptiveCopyRules() {
        // Own editable text: 4 Feishu quick cards + grouped sections, destructive recall in manage group
        let ownText = makeMessage(seq: 1, body: "今天进度")
        let ownLayout = ChatMessageMenuModel.layout(for: ownText, mine: true, files: [], hasOwnTodo: false, hasOwnNote: false, selecting: false)
        #expect(ownLayout.quickCards.map(\.kind) == [.reply, .orca, .collect, .note])
        #expect(ownLayout.quickCards.map(\.shortTitle) == ["回复", "转到 Orca", "转待办", "转小记"])
        #expect(ownLayout.sections.map(\.id) == ["primary", "manage"])
        #expect(ownLayout.sections[0].items.map(\.kind) == [.branchReply, .select, .aiExplain])
        #expect(ownLayout.sections[1].items.map(\.kind) == [.copy, .copyLink, .edit, .recall, .delete])
        #expect(ownLayout.sections[1].items.first?.title == "复制文字")
        #expect(ownLayout.sections[1].items.first?.shortTitle == "复制")
        #expect(ownLayout.sections[1].items.dropLast().last?.title == "撤回消息")
        #expect(ownLayout.sections[1].items.dropLast().last?.isDestructive == true)
        #expect(ownLayout.sections[1].items.last?.title == "删除")
        #expect(ownLayout.sections[1].items.last?.isDestructive == true)
        #expect(Set(ownLayout.allItems.map(\.kind)).count == ownLayout.allItems.count)

        // Own non-editable (task mention / snapshot card): no edit; already converted -> toggle cancel
        let mention = makeMessage(seq: 2, body: "评论", taskCommentMention: true)
        let mentionItems = ChatMessageMenuModel.items(for: mention, mine: true, files: [], hasOwnTodo: true, hasOwnNote: true, selecting: false)
        #expect(mentionItems.map(\.kind) == [.reply, .orca, .collect, .note, .branchReply, .select, .aiExplain, .copy, .copyLink, .recall, .delete])
        #expect(mentionItems.first { $0.kind == .collect }?.title == "取消转待办")
        #expect(mentionItems.first { $0.kind == .collect }?.isDisabled == false)
        #expect(mentionItems.first { $0.kind == .collect }?.isActive == true)
        #expect(mentionItems.first { $0.kind == .note }?.title == "取消转小记")
        #expect(mentionItems.first { $0.kind == .note }?.isActive == true)

        // Peer text: no edit, no recall, delete available
        let peerText = makeMessage(seq: 3, senderId: "peer", author: "小雨", body: "收到")
        let peerItems = ChatMessageMenuModel.items(for: peerText, mine: false, files: [], hasOwnTodo: false, hasOwnNote: false, selecting: false)
        #expect(peerItems.map(\.kind) == [.reply, .orca, .collect, .note, .branchReply, .select, .aiExplain, .copy, .copyLink, .delete])

        // Image only: copy image in manage section next to copyLink
        let imageAtt = [Attachment(seq: 4, idx: 0, fileName: "pic.png", mediaType: "image/png")]
        let imageOnly = makeMessage(seq: 4, senderId: "peer", body: "", fileName: "pic.png", mediaType: "image/png")
        let imageItems = ChatMessageMenuModel.items(for: imageOnly, mine: false, files: imageAtt, hasOwnTodo: false, hasOwnNote: false, selecting: false)
        let imageCopy = imageItems.first { $0.kind == .copy }
        #expect(imageCopy?.copyKind == .image)
        #expect(imageCopy?.title == "复制图片")

        // Text + image: defaults to copy text
        let mixed = makeMessage(seq: 5, senderId: "peer", body: "图文消息", fileName: "pic.png", mediaType: "image/png")
        let mixedItems = ChatMessageMenuModel.items(for: mixed, mine: false, files: imageAtt, hasOwnTodo: false, hasOwnNote: false, selecting: false)
        let mixedCopy = mixedItems.first { $0.kind == .copy }
        #expect(mixedCopy?.copyKind == .text)
        #expect(mixedCopy?.title == "复制文字")

        // Non-media file only: copy filename
        let fileAtt = [Attachment(seq: 6, idx: 0, fileName: "report.pdf", mediaType: "application/pdf")]
        let fileOnly = makeMessage(seq: 6, senderId: "peer", body: "", fileName: "report.pdf", mediaType: "application/pdf")
        let fileItems = ChatMessageMenuModel.items(for: fileOnly, mine: false, files: fileAtt, hasOwnTodo: false, hasOwnNote: false, selecting: false)
        let fileCopy = fileItems.first { $0.kind == .copy }
        #expect(fileCopy?.copyKind == .fileName)
        #expect(fileCopy?.title == "复制文件名")

        // Audio / video only: no copy item, note still supported (files non-empty), no duplicates
        let voiceAtt = [Attachment(seq: 7, idx: 0, fileName: "voice-4s.m4a", mediaType: "audio/mp4")]
        let voiceOnly = makeMessage(seq: 7, body: "", fileName: "voice-4s.m4a", mediaType: "audio/mp4")
        let voiceLayout = ChatMessageMenuModel.layout(for: voiceOnly, mine: true, files: voiceAtt, hasOwnTodo: false, hasOwnNote: false, selecting: false)
        #expect(voiceLayout.quickCards.map(\.kind) == [.reply, .orca, .collect, .note])
        #expect(voiceLayout.allItems.map(\.kind) == [.reply, .orca, .collect, .note, .branchReply, .select, .copyLink, .recall, .delete])

        // Empty body & no files: note unsupported, select promoted to 4th quick card and not duplicated below
        let emptyOnly = makeMessage(seq: 8, body: "   ")
        let emptyLayout = ChatMessageMenuModel.layout(for: emptyOnly, mine: false, files: [], hasOwnTodo: false, hasOwnNote: false, selecting: false)
        #expect(emptyLayout.quickCards.map(\.kind) == [.reply, .orca, .collect, .select])
        #expect(emptyLayout.sections.map(\.id) == ["primary", "manage"])
        #expect(emptyLayout.sections[0].items.map(\.kind) == [.branchReply])
        #expect(emptyLayout.sections[1].items.map(\.kind) == [.copyLink, .delete])
        #expect(Set(emptyLayout.allItems.map(\.kind)).count == emptyLayout.allItems.count)

        // Recalled placeholder supports only delete; seq<=0 & selecting mode -> empty
        #expect(ChatMessageMenuModel.items(for: makeMessage(seq: 9, recalled: true), mine: true, files: [], hasOwnTodo: false, hasOwnNote: false, selecting: false).map(\.kind) == [.delete])
        #expect(ChatMessageMenuModel.items(for: makeMessage(seq: 0, body: "草稿"), mine: true, files: [], hasOwnTodo: false, hasOwnNote: false, selecting: false).isEmpty)
        #expect(ChatMessageMenuModel.items(for: ownText, mine: true, files: [], hasOwnTodo: false, hasOwnNote: false, selecting: true).isEmpty)
    }

    @Test func inlineMediaOrcaExportStripsPlaceholdersAndFollowsDocumentOrder() {
        let m1 = Message(
            seq: 21,
            senderId: "demo",
            author: "阿林",
            body: "1. 顶部栏留白调整 [图片 #1] 参考这里\n附规范文档",
            createdAt: "2026-12-23T10:15:00",
            richBody: #"<p>1. 顶部栏留白调整 <span data-chat-attachment="0" aria-label="shot.png"></span> 参考这里</p><p>附规范文档 <span data-chat-attachment="1"></span></p>"#,
            quote: nil,
            quoteAuthor: nil,
            quoteFileName: nil,
            fileName: "shot.png",
            mediaType: "image/png",
            nonce: nil,
            recalled: false,
            revision: 1
        )
        let m2 = Message(
            seq: 22,
            senderId: "peer",
            author: "小雨",
            body: "补充第二张 [图片 #1]",
            createdAt: "2026-12-23T10:16:00",
            richBody: #"<p>补充第二张 <span data-chat-attachment="0" aria-label="shot2.png"></span></p>"#,
            quote: nil,
            quoteAuthor: nil,
            quoteFileName: nil,
            fileName: "shot2.png",
            mediaType: "image/png",
            nonce: nil,
            recalled: false,
            revision: 0
        )
        let atts = [
            Attachment(seq: 21, idx: 0, fileName: "shot.png", mediaType: "image/png"),
            Attachment(seq: 21, idx: 1, fileName: "spec.pdf", mediaType: "application/pdf"),
            Attachment(seq: 22, idx: 0, fileName: "shot2.png", mediaType: "image/png")
        ]

        let subject = OrcaHandoffFormatter.buildSubject(
            roomTitle: "研发评审群",
            isDirect: false,
            messages: [m1],
            attachments: atts
        )
        #expect(subject == "1. 顶部栏留白调整 参考这里")
        #expect(!subject.contains("[图片 #1]"))

        let md = OrcaHandoffFormatter.buildMarkdown(
            roomId: "room1",
            roomTitle: "研发评审群",
            isDirect: false,
            messages: [m1, m2],
            attachments: atts,
            includeQuotes: false
        )
        #expect(!md.contains("[图片 #1]"))
        let img1Pos = md.range(of: "[图1]")!.lowerBound
        let refPos = md.range(of: "参考这里")!.lowerBound
        let filePos = md.range(of: "[文件1] spec.pdf")!.lowerBound
        let img2Pos = md.range(of: "[图2]")!.lowerBound
        #expect(img1Pos < refPos)
        #expect(refPos < filePos)
        #expect(filePos < img2Pos)

        // Respects deselected attachment keys.
        let filteredMd = OrcaHandoffFormatter.buildMarkdown(
            roomId: "room1",
            roomTitle: "研发评审群",
            isDirect: false,
            messages: [m1, m2],
            attachments: atts,
            includeQuotes: false,
            selectedAttachmentKeys: ["22:0"]
        )
        #expect(!filteredMd.contains("[图片 #1]"))
        #expect(!filteredMd.contains("spec.pdf"))
        #expect(filteredMd.contains("[图1]"))
    }

    @Test func sharedTargetsDecodeSafelyAndAllowRemoteSubmitWithoutOwnNodes() throws {
        let targetsJSON = #"""
        {
          "serverNow": "2026-12-28T09:30:00",
          "nodes": [],
          "sharedTargets": [
            {
              "groupBotId": "gbot_main_dev",
              "orcaBotId": "bot_wg_dev",
              "botName": "WAO-研发负责人（24h）",
              "ownerMemberId": "wg",
              "ownerName": "娃哥",
              "sourceRoomId": "r_main",
              "sourceRoomTitle": "产品讨论群",
              "inCurrentRoom": true,
              "paused": false,
              "online": true,
              "onlineState": "online"
            },
            {
              "groupBotId": "gbot_main_paused",
              "orcaBotId": "bot_wg_paused",
              "botName": "暂停分身",
              "ownerMemberId": "wg",
              "ownerName": "娃哥",
              "sourceRoomId": "r_main",
              "sourceRoomTitle": "产品讨论群",
              "inCurrentRoom": true,
              "paused": true,
              "online": false,
              "onlineState": "offline"
            }
          ]
        }
        """#
        let decoded = try JSONDecoder().decode(OrcaTargetsResponse.self, from: Data(targetsJSON.utf8))
        #expect(decoded.nodes.isEmpty)
        #expect(decoded.sharedTargets.count == 2)
        let activeShared = decoded.sharedTargets[0]
        let pausedShared = decoded.sharedTargets[1]

        // 零节点时自动选中可用共享分身，不卡在无设备降级态
        let picked = OrcaHandoffFormatter.pickInitialTarget(
            aggregatedOwned: [],
            sharedTargets: decoded.sharedTargets,
            nodes: [],
            currentSelection: nil,
            currentNodeId: "",
            prefs: OrcaPrefs(botId: "", mode: .home)
        )
        #expect(picked.selection == .shared(groupBotId: "gbot_main_dev"))

        let readySharedState = OrcaRelayState.evaluate(
            isOnline: true,
            loading: false,
            nodes: [],
            selectedNode: nil,
            selectedBot: nil,
            sharedTargets: decoded.sharedTargets,
            selectedSharedTarget: activeShared,
            loadError: nil,
            isNotFoundError: false
        )
        #expect(readySharedState == .remoteSharedReady(target: activeShared))
        #expect(readySharedState.canSubmitRemote)
        #expect(readySharedState.isSelectedTargetOnline)
        #expect(!readySharedState.isLocalFallbackPrimary)
        #expect(OrcaHandoffFormatter.sharedTargetSubtitle(activeShared) == "来自 娃哥 · 在线")
        #expect(OrcaHandoffFormatter.sharedTargetSummary(activeShared) == "由「娃哥」共享的 Orca 分身执行，私密投递至对方 Orca 对话，不会回发到当前聊天")

        // 本人 Mac 离线但选中在线未暂停共享分身，同样允许直接派发
        let offlineMac = makeNode(onlineState: .offline)
        let pickedWithOfflineMac = OrcaHandoffFormatter.pickInitialTarget(
            aggregatedOwned: OrcaHandoffFormatter.aggregateBots(from: [offlineMac]),
            sharedTargets: decoded.sharedTargets,
            nodes: [offlineMac],
            currentSelection: nil,
            currentNodeId: "",
            prefs: OrcaPrefs(botId: "", mode: .home)
        )
        #expect(pickedWithOfflineMac.selection == .shared(groupBotId: "gbot_main_dev"))

        // 离线未暂停共享分身仍允许排队发送
        let offlineShared = OrcaSharedTarget(
            groupBotId: "gbot_off",
            orcaBotId: "bot_off",
            botName: "离线共享分身",
            ownerMemberId: "wg",
            ownerName: "娃哥",
            sourceRoomId: "r_main",
            sourceRoomTitle: "产品讨论群",
            inCurrentRoom: true,
            paused: false,
            online: false,
            onlineState: .offline
        )
        let queuedSharedState = OrcaRelayState.evaluate(
            isOnline: true,
            loading: false,
            nodes: [],
            selectedNode: nil,
            selectedBot: nil,
            sharedTargets: [offlineShared],
            selectedSharedTarget: offlineShared,
            loadError: nil,
            isNotFoundError: false
        )
        #expect(queuedSharedState == .remoteSharedQueued(target: offlineShared))
        #expect(queuedSharedState.canSubmitRemote)
        #expect(!queuedSharedState.isSelectedTargetOnline)

        // 已暂停共享分身禁止提交
        let pausedState = OrcaRelayState.evaluate(
            isOnline: true,
            loading: false,
            nodes: [],
            selectedNode: nil,
            selectedBot: nil,
            sharedTargets: [pausedShared],
            selectedSharedTarget: pausedShared,
            loadError: nil,
            isNotFoundError: false
        )
        #expect(pausedState == .sharedTargetPaused(target: pausedShared))
        #expect(!pausedState.canSubmitRemote)
        #expect(pausedState.isLocalFallbackPrimary)
        #expect(OrcaHandoffFormatter.sharedTargetSubtitle(pausedShared) == "来自 娃哥 · 已暂停")

        // 仅有已暂停共享分身且零节点时，pickInitialTarget 不会误选中已暂停分身
        let pickedOnlyPaused = OrcaHandoffFormatter.pickInitialTarget(
            aggregatedOwned: [],
            sharedTargets: [pausedShared],
            nodes: [],
            currentSelection: nil,
            currentNodeId: "",
            prefs: OrcaPrefs(botId: "", mode: .home, sharedGroupBotId: "gbot_main_paused")
        )
        #expect(pickedOnlyPaused.selection == nil)
    }

    @Test func sharedDispatchRequestOmitsConflictingTargetNodeAndRedactedDispatchDecodesSafely() throws {
        // 即使误传 targetNodeId，只要带了 groupBotId 就必须剥离 targetNodeId，避免服务端拒收 ORCA_TARGET_NODE_FORBIDDEN
        let rawReq = CreateOrcaDispatchRequest(
            clientRequestId: "ios_shared_req_01",
            targetNodeId: "mac_local_should_drop",
            botId: "bot_wg_dev",
            botName: "WAO-研发负责人（24h）",
            mode: "home",
            roomId: "r_main",
            seqs: [3, 4],
            includeQuotes: true,
            selectedAttachments: ["3:0"],
            instruction: "请协助排查",
            groupBotId: "gbot_main_dev"
        )
        #expect(rawReq.targetNodeId == nil)
        #expect(rawReq.groupBotId == "gbot_main_dev")

        let encoded = try JSONEncoder().encode(rawReq)
        let dict = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        #expect(dict["groupBotId"] as? String == "gbot_main_dev")
        #expect(dict["botId"] as? String == "bot_wg_dev")
        #expect(dict["targetNodeId"] == nil)

        // 非属主脱敏响应（省略或 null 的节点/私密会话字段）安全解码
        let redactedJSON = #"""
        {
          "id": "disp_shared_001",
          "targetNodeId": null,
          "claimedNodeId": null,
          "botId": "bot_wg_dev",
          "botName": "WAO-研发负责人（24h）",
          "mode": "home",
          "roomId": "r_main",
          "seqs": [3, 4],
          "includeQuotes": true,
          "selectedAttachments": ["3:0"],
          "status": "failed",
          "errorCode": "EXEC_FAILED",
          "errorMessage": "执行失败",
          "createdAt": "2026-12-28T09:31:00",
          "updatedAt": "2026-12-28T09:32:00",
          "expiresAt": "2026-12-28T21:31:00",
          "finishedAt": "2026-12-28T09:32:00",
          "dispatchKind": "handoff",
          "groupBotId": "gbot_main_dev"
        }
        """#
        let decodedDispatch = try JSONDecoder().decode(OrcaDispatch.self, from: Data(redactedJSON.utf8))
        #expect(decodedDispatch.id == "disp_shared_001")
        #expect(decodedDispatch.targetNodeId == nil)
        #expect(decodedDispatch.claimedNodeId == nil)
        #expect(decodedDispatch.targetChatId == nil)
        #expect(decodedDispatch.resultChatId == nil)
        #expect(decodedDispatch.groupBotId == "gbot_main_dev")
        #expect(decodedDispatch.isSharedDispatch)
        #expect(decodedDispatch.status == "failed")
        #expect(decodedDispatch.errorMessage == "执行失败")
    }
}
#endif
