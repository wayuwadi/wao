import Foundation
import Testing
@testable import WAO

@Suite("DirectCallRecordTests", .serialized)
struct DirectCallRecordTests {

    private func makeMessage(
        seq: Int = 1,
        senderId: String = "peer",
        author: String = "小雨",
        body: String = "通话记录兜底文本",
        revision: Int = 0,
        meta: MessageMeta? = nil,
        replySeq: Int? = nil,
        quote: String? = nil,
        quoteAuthor: String? = nil
    ) -> Message {
        Message(
            seq: seq,
            senderId: senderId,
            author: author,
            body: body,
            createdAt: "2026-12-30T14:20:00",
            richBody: nil,
            quote: quote,
            quoteAuthor: quoteAuthor,
            quoteFileName: nil,
            fileName: nil,
            mediaType: nil,
            nonce: nil,
            recalled: false,
            revision: revision,
            taskCommentMention: nil,
            replySeq: replySeq,
            meta: meta
        )
    }

    // MARK: - 1. All 4 States × 3 Modes Decoding & Copy Matrix

    @Test func allFourStatesAcrossThreeModesDecodeAndMapCopyAccurately() throws {
        let baseStartMs: Int64 = 1_798_620_000_000
        let activeNow = Date(timeIntervalSince1970: Double(baseStartMs + 192_000) / 1000.0) // +03:12

        // State 1: active × (video, audio, screen)
        let activeCases: [(mode: String, expectedMode: DirectCallMode, symbol: String, bubble: String, subtitle: String, preview: String)] = [
            ("video", .video, "video", "视频通话中 03:12", "点击一键加入通话", "[视频通话中]"),
            ("audio", .audio, "phone", "语音通话中 03:12", "点击一键加入通话", "[语音通话中]"),
            ("screen", .screen, "display", "共享屏幕中 03:12", "点击进入看屏与语音", "[共享屏幕中]")
        ]
        for item in activeCases {
            let json = """
            {
              "kind": "direct_call",
              "version": 1,
              "callId": "call-active-\(item.mode)",
              "mode": "\(item.mode)",
              "status": "active",
              "startedAt": \(baseStartMs),
              "peerJoined": true,
              "initiatorId": "peer"
            }
            """
            let record = try #require(DirectCallRecord.decode(fromJSONString: json))
            #expect(record.mode == item.expectedMode)
            #expect(record.mode.symbolName == item.symbol)
            #expect(record.status == .active)
            #expect(record.bubblePrimaryText(now: activeNow) == item.bubble)
            #expect(record.bubbleSubtitleText == item.subtitle)
            #expect(record.previewText == item.preview)
            #expect(record.copyText == item.preview)
        }

        // State 2: ended + peerJoined == true × (video, audio, screen)
        let endedJoinedCases: [(mode: String, sec: Int, symbol: String, bubble: String, preview: String)] = [
            ("video", 846, "video", "通话时长 14:06", "[视频通话 14:06]"),
            ("audio", 320, "phone", "通话时长 05:20", "[语音通话 05:20]"),
            ("screen", 521, "display", "共享屏幕 08:41", "[共享屏幕 08:41]")
        ]
        for item in endedJoinedCases {
            let json = """
            {
              "kind": "direct_call",
              "version": 1,
              "callId": "call-joined-\(item.mode)",
              "mode": "\(item.mode)",
              "status": "ended",
              "startedAt": \(baseStartMs),
              "endedAt": \(baseStartMs + Int64(item.sec) * 1000),
              "durationSec": \(item.sec),
              "peerJoined": true,
              "initiatorId": "demo"
            }
            """
            let record = try #require(DirectCallRecord.decode(fromJSONString: json))
            #expect(record.status == .ended)
            #expect(record.peerJoined == true)
            #expect(record.mode.symbolName == item.symbol)
            #expect(record.bubblePrimaryText() == item.bubble)
            #expect(record.bubbleSubtitleText == nil)
            #expect(record.previewText == item.preview)
            #expect(record.copyText == item.preview)
        }

        // State 3: ended + peerJoined == false (solo companion) × (video, audio, screen)
        let endedSoloCases: [(mode: String, sec: Int, symbol: String, bubble: String, preview: String)] = [
            ("video", 192, "video", "伴随视频 03:12", "[伴随视频 03:12]"),
            ("audio", 95, "phone", "伴随语音 01:35", "[伴随语音 01:35]"),
            ("screen", 521, "display", "共享屏幕 08:41", "[共享屏幕 08:41]")
        ]
        for item in endedSoloCases {
            let json = """
            {
              "kind": "direct_call",
              "version": 1,
              "callId": "call-solo-\(item.mode)",
              "mode": "\(item.mode)",
              "status": "ended",
              "startedAt": \(baseStartMs),
              "endedAt": \(baseStartMs + Int64(item.sec) * 1000),
              "durationSec": \(item.sec),
              "peerJoined": false,
              "initiatorId": "demo"
            }
            """
            let record = try #require(DirectCallRecord.decode(fromJSONString: json))
            #expect(record.status == .ended)
            #expect(record.peerJoined == false)
            #expect(record.mode.symbolName == item.symbol)
            #expect(record.bubblePrimaryText() == item.bubble)
            #expect(record.bubbleSubtitleText == nil)
            #expect(record.previewText == item.preview)
            #expect(record.copyText == item.preview)
        }

        // State 4: canceled × (video, audio, screen)
        let canceledCases: [(mode: String, symbol: String, bubble: String, preview: String)] = [
            ("video", "video", "已取消", "[通话已取消]"),
            ("audio", "phone", "已取消", "[通话已取消]"),
            ("screen", "display", "已取消", "[共享屏幕已取消]")
        ]
        for item in canceledCases {
            let json = """
            {
              "kind": "direct_call",
              "version": 1,
              "callId": "call-canceled-\(item.mode)",
              "mode": "\(item.mode)",
              "status": "canceled",
              "startedAt": \(baseStartMs),
              "peerJoined": false,
              "initiatorId": "demo"
            }
            """
            let record = try #require(DirectCallRecord.decode(fromJSONString: json))
            #expect(record.status == .canceled)
            #expect(record.mode.symbolName == item.symbol)
            #expect(record.bubblePrimaryText() == item.bubble)
            #expect(record.bubbleSubtitleText == nil)
            #expect(record.previewText == item.preview)
            #expect(record.copyText == item.preview)
        }
    }

    // MARK: - 2. Duration Formatting & Edge-Case Resilience

    @Test func durationFormattingCoversShortMediumOverOneHourNegativeAndMissing() {
        #expect(DirectCallPresentation.formatDuration(9) == "00:09")
        #expect(DirectCallPresentation.formatDuration(846) == "14:06")
        #expect(DirectCallPresentation.formatDuration(3725) == "1:02:05")
        #expect(DirectCallPresentation.formatDuration(3600) == "1:00:00")
        #expect(DirectCallPresentation.formatDuration(3599) == "59:59")
        #expect(DirectCallPresentation.formatDuration(0) == "00:00")
        #expect(DirectCallPresentation.formatDuration(-1) == "00:00")
        #expect(DirectCallPresentation.formatDuration(-9999) == "00:00")
        #expect(DirectCallPresentation.formatDuration(nil) == "00:00")

        // Negative durationSec in ended record clamps safely to 00:00
        let negativeEnded = DirectCallRecord(
            mode: .video, status: .ended, durationSec: -42, peerJoined: true
        )
        #expect(negativeEnded.bubblePrimaryText() == "通话时长 00:00")

        // Missing durationSec falls back to (endedAt - startedAt) / 1000
        let computedEnded = DirectCallRecord(
            mode: .audio, status: .ended,
            startedAt: 1_798_620_000_000, endedAt: 1_798_623_725_000,
            durationSec: nil, peerJoined: true
        )
        #expect(computedEnded.bubblePrimaryText() == "通话时长 1:02:05")

        // Missing both durationSec and timestamps safely shows 00:00
        let missingEnded = DirectCallRecord(
            mode: .screen, status: .ended,
            startedAt: nil, endedAt: nil, durationSec: nil, peerJoined: false
        )
        #expect(missingEnded.bubblePrimaryText() == "共享屏幕 00:00")

        // Active call with future startedAt (clock skew) clamps safely to 00:00
        let futureActive = DirectCallRecord(
            mode: .video, status: .active, startedAt: 1_798_620_500_000
        )
        let earlierNow = Date(timeIntervalSince1970: 1_798_620_000)
        #expect(futureActive.bubblePrimaryText(now: earlierNow) == "视频通话中 00:00")

        // Injectable DirectCallClock works deterministically
        defer { DirectCallClock.setFixedDate(nil) }
        DirectCallClock.setFixedDate(Date(timeIntervalSince1970: 1_798_620_105))
        let screenActive = DirectCallRecord(
            mode: .screen, status: .active, startedAt: 1_798_620_000_000
        )
        #expect(screenActive.bubblePrimaryText() == "共享屏幕中 01:45")
    }

    // MARK: - 3. Malformed JSON, Unknown Fields/Enums & Safe Body Fallback

    @Test func malformedPayloadsAndUnknownEnumsFallBackSafelyToPlainBody() throws {
        // Missing optional fields (callId, endedAt, durationSec, peerJoined, initiatorId) still decode cleanly
        let minimalJSON = #"{"kind":"direct_call","version":1,"mode":"video","status":"canceled","extraUnknownField":"ignored"}"#
        let minimal = try #require(DirectCallRecord.decode(fromJSONString: minimalJSON))
        #expect(minimal.mode == .video)
        #expect(minimal.status == .canceled)
        #expect(minimal.peerJoined == false)
        #expect(minimal.callId == nil)

        // Unknown version / mode / status / malformed JSON all return nil
        #expect(DirectCallRecord.decode(fromJSONString: #"{"kind":"direct_call","version":2,"mode":"video","status":"ended"}"#) == nil)
        #expect(DirectCallRecord.decode(fromJSONString: #"{"kind":"direct_call","version":0,"mode":"video","status":"ended"}"#) == nil)
        #expect(DirectCallRecord.decode(fromJSONString: #"{"kind":"direct_call","mode":"video","status":"ended"}"#) == nil)
        #expect(DirectCallRecord.decode(fromJSONString: #"{"kind":"direct_call","version":1,"mode":"hologram","status":"ended"}"#) == nil)
        #expect(DirectCallRecord.decode(fromJSONString: #"{"kind":"direct_call","version":1,"mode":"video","status":"ringing"}"#) == nil)
        #expect(DirectCallRecord.decode(fromJSONString: #"{"kind":"other_kind","version":1,"mode":"video","status":"ended"}"#) == nil)
        #expect(DirectCallRecord.decode(fromJSONString: #"{broken json"#) == nil)

        // Message with unsupported version or malformed meta_json decodes cleanly and falls back to plain body
        let fallbackMessageJSON = """
        {
          "seq": 10,
          "senderId": "peer",
          "author": "小雨",
          "body": "视频通话已结束（14:06）",
          "createdAt": "2026-12-30T14:20:00",
          "recalled": false,
          "revision": 0,
          "meta": {
            "kind": "direct_call",
            "version": 99,
            "mode": "vr_spatial",
            "status": "unknown_state"
          }
        }
        """
        let fallbackMsg = try JSONDecoder().decode(Message.self, from: Data(fallbackMessageJSON.utf8))
        #expect(fallbackMsg.directCallRecord == nil)
        #expect(fallbackMsg.isDirectCallMessage == false)
        #expect(fallbackMsg.summary == "视频通话已结束（14:06）")
        #expect(fallbackMsg.copyableText == "视频通话已结束（14:06）")
        #expect(!fallbackMsg.summary.contains("{"))

        // Message with corrupted meta_json string also decodes safely to plain body without throwing
        let corruptedMetaStringJSON = """
        {
          "seq": 11,
          "senderId": "peer",
          "author": "小雨",
          "body": "[视频通话 02:10]",
          "createdAt": "2026-12-30T14:21:00",
          "recalled": false,
          "revision": 0,
          "meta_json": "{not-valid-json"
        }
        """
        let corruptedMsg = try JSONDecoder().decode(Message.self, from: Data(corruptedMetaStringJSON.utf8))
        #expect(corruptedMsg.directCallRecord == nil)
        #expect(corruptedMsg.summary == "[视频通话 02:10]")

        // Message with valid meta_json string decodes into DirectCallRecord
        let stringMetaJSON = """
        {
          "seq": 12,
          "senderId": "peer",
          "author": "小雨",
          "body": "兜底文本",
          "createdAt": "2026-12-30T14:22:00",
          "recalled": false,
          "revision": 0,
          "meta_json": "{\\"kind\\":\\"direct_call\\",\\"version\\":1,\\"mode\\":\\"screen\\",\\"status\\":\\"ended\\",\\"durationSec\\":521,\\"peerJoined\\":true}"
        }
        """
        let stringMetaMsg = try JSONDecoder().decode(Message.self, from: Data(stringMetaJSON.utf8))
        #expect(stringMetaMsg.directCallRecord?.mode == .screen)
        #expect(stringMetaMsg.directCallRecord?.bubblePrimaryText() == "共享屏幕 08:41")
        #expect(stringMetaMsg.summary == "[共享屏幕 08:41]")
    }

    // MARK: - 4. Previews (Inbox, Quote Reply) & Long-Press Copy Consistency

    @Test func previewsQuoteAndLongPressCopyStayReadableAndNeverLeakRawJSON() {
        let meta = MessageMeta(
            kind: "direct_call",
            version: 1,
            callId: "call-1",
            mode: "video",
            status: "ended",
            startedAt: 1_798_620_000_000,
            endedAt: 1_798_620_846_000,
            durationSec: 846,
            peerJoined: true,
            initiatorId: "peer"
        )
        // Even if raw body were accidentally noisy or empty, directCallRecord drives all user-facing strings
        let msg = makeMessage(seq: 7, body: #"{"kind":"direct_call","version":1}"#, meta: meta)

        // Message summary & quote preview
        #expect(msg.summary == "[视频通话 14:06]")
        #expect(OrcaTwinPresentation.cleanQuotePreview(for: msg) == "[视频通话 14:06]")

        // Copy pipeline (menu model + clipboard helpers + no dual copy + not editable)
        #expect(msg.canEdit == false)
        #expect(ChatRichTextMarkdown.supportsDualCopy(for: msg) == false)
        #expect(ChatMessageMenuModel.copyKind(for: msg, files: []) == .text)
        #expect(msg.copyableText == "[视频通话 14:06]")
        #expect(ChatRichTextMarkdown.plainTextForCopy(for: msg) == "[视频通话 14:06]")
        #expect(ChatRichTextMarkdown.markdownForCopy(for: msg) == "[视频通话 14:06]")

        // Menu layout hides edit button even for own direct call message
        let ownMenu = ChatMessageMenuModel.layout(
            for: msg, mine: true, files: [],
            hasOwnTodo: false, hasOwnNote: false, selecting: false
        )
        #expect(!ownMenu.allItems.contains(where: { $0.kind == .edit }))
        #expect(ownMenu.allItems.contains(where: { $0.kind == .copy && $0.copyKind == .text }))

        // Conversation list Room.previewText preserves readable call previews and sanitizes raw JSON
        let roomActive = Room(
            id: "r1", title: "小雨", updatedAt: "2026-12-30T14:30:00",
            direct: true, pinned: true, muted: false, unread: 1, lastSeq: 5, readSeq: 4,
            joinedSeq: 0, latestUnreadSeq: 5, preview: "[视频通话中]",
            manualUnread: nil, avatarVersion: nil
        )
        #expect(roomActive.previewText == "[视频通话中]")
        #expect(DirectCallPresentation.isActivePreview(roomActive.previewText))

        let roomRawJSON = Room(
            id: "r2", title: "陈默", updatedAt: "2026-12-30T13:18:00",
            direct: true, pinned: false, muted: false, unread: 0, lastSeq: 3, readSeq: 3,
            joinedSeq: 0, latestUnreadSeq: nil,
            preview: #"{"kind":"direct_call","version":1,"mode":"audio","status":"ended","durationSec":320,"peerJoined":true}"#,
            manualUnread: nil, avatarVersion: nil
        )
        #expect(roomRawJSON.previewText == "[语音通话 05:20]")
        #expect(!roomRawJSON.previewText.contains("{"))

        let roomBrokenCallJSON = Room(
            id: "r3", title: "林溪", updatedAt: "2026-12-30T11:00:00",
            direct: true, pinned: false, muted: false, unread: 0, lastSeq: 2, readSeq: 2,
            joinedSeq: 0, latestUnreadSeq: nil,
            preview: #"{"kind":"direct_call","version":99,"broken":true}"#,
            manualUnread: nil, avatarVersion: nil
        )
        #expect(roomBrokenCallJSON.previewText == "[通话记录]")
        #expect(!roomBrokenCallJSON.previewText.contains("{"))

        // Embedded quote sanitizes raw JSON if ever received in quote column
        let replyWithRawQuote = makeMessage(
            seq: 8,
            body: "好的",
            replySeq: 7,
            quote: #"{"kind":"direct_call","version":1,"mode":"video","status":"ended","durationSec":192,"peerJoined":false}"#,
            quoteAuthor: "小雨"
        )
        #expect(replyWithRawQuote.quotePreview == "小雨 · [伴随视频 03:12]")
    }

    // MARK: - 5. SSE `message_updated` In-Place Refresh (active -> ended / canceled)

    @Test func sseMessageUpdatedTransitionsActiveCallInPlaceToEndedAndCanceled() throws {
        let activeMeta = MessageMeta(
            kind: "direct_call",
            version: 1,
            callId: "call-live-1",
            mode: "video",
            status: "active",
            startedAt: 1_798_620_000_000,
            peerJoined: false,
            initiatorId: "peer"
        )
        let activeMsg = makeMessage(seq: 20, body: "[视频通话中]", revision: 1, meta: activeMeta)
        let replyMsg = makeMessage(
            seq: 21, senderId: "demo", author: "阿林",
            body: "等会聊完发我", revision: 0,
            replySeq: 20, quote: "[视频通话中]", quoteAuthor: "小雨"
        )

        var timeline = Timeline()
        timeline.merge(MessagePage(reactions: nil, messages: [activeMsg, replyMsg], attachments: nil))
        #expect(timeline.messages[0].directCallRecord?.status == .active)

        // Transition 1: SSE message_updated with meta_json string transitions active -> ended (peerJoined: true)
        let endedSSE = #"""
        {
          "roomId": "chat",
          "seq": 20,
          "revision": 2,
          "body": "[视频通话 14:06]",
          "meta_json": "{\"kind\":\"direct_call\",\"version\":1,\"callId\":\"call-live-1\",\"mode\":\"video\",\"status\":\"ended\",\"startedAt\":1798620000000,\"endedAt\":1798620846000,\"durationSec\":846,\"peerJoined\":true,\"initiatorId\":\"peer\"}"
        }
        """#
        let endedEvent = try #require(APIClient.parseSSEEvent(event: "message_updated", data: endedSSE))
        #expect(endedEvent.kind == .messageUpdated)
        #expect(endedEvent.roomId == "chat")
        #expect(endedEvent.seqs == [20])
        #expect(endedEvent.updatedMeta?.directCallRecord()?.status == .ended)

        let appliedEnded = timeline.applyMessageUpdate(endedEvent)
        #expect(appliedEnded == true)
        #expect(timeline.messages[0].directCallRecord?.status == .ended)
        #expect(timeline.messages[0].directCallRecord?.bubblePrimaryText() == "通话时长 14:06")
        #expect(timeline.messages[0].revision == 2)
        // Replying message quote refreshes in place as well
        #expect(timeline.messages[1].quotePreview == "小雨 · [视频通话 14:06]")

        // Stale lower revision must be ignored
        let staleSSE = #"""
        {
          "roomId": "chat",
          "seq": 20,
          "revision": 1,
          "body": "[视频通话中]",
          "meta": {"kind":"direct_call","version":1,"mode":"video","status":"active"}
        }
        """#
        let staleEvent = try #require(APIClient.parseSSEEvent(event: "message_updated", data: staleSSE))
        #expect(timeline.applyMessageUpdate(staleEvent) == false)
        #expect(timeline.messages[0].directCallRecord?.status == .ended)

        // Transition 2: Separate active call -> canceled via SSE message_updated with nested meta object
        let activeAudioMeta = MessageMeta(
            kind: "direct_call", version: 1, callId: "call-live-2",
            mode: "audio", status: "active", startedAt: 1_798_621_000_000,
            peerJoined: false, initiatorId: "demo"
        )
        let activeAudio = makeMessage(seq: 22, senderId: "demo", author: "阿林", body: "[语音通话中]", revision: 0, meta: activeAudioMeta)
        timeline.merge(MessagePage(reactions: nil, messages: [activeAudio], attachments: nil))

        let canceledSSE = #"""
        {
          "roomId": "chat",
          "seqs": [22],
          "revision": 1,
          "body": "[通话已取消]",
          "meta": {
            "kind": "direct_call",
            "version": 1,
            "callId": "call-live-2",
            "mode": "audio",
            "status": "canceled",
            "startedAt": 1798621000000,
            "peerJoined": false,
            "initiatorId": "demo"
          }
        }
        """#
        let canceledEvent = try #require(APIClient.parseSSEEvent(event: "message_updated", data: canceledSSE))
        #expect(timeline.applyMessageUpdate(canceledEvent) == true)
        let updatedAudio = try #require(timeline.messages.first(where: { $0.seq == 22 }))
        #expect(updatedAudio.directCallRecord?.status == .canceled)
        #expect(updatedAudio.directCallRecord?.bubblePrimaryText() == "已取消")
        #expect(updatedAudio.summary == "[通话已取消]")
    }

    // MARK: - 6. WCAG AA (>= 4.5:1) Light-Mode Contrast Verification

    @Test func lightModeColorTokensMeetWCAGAAOnBothIncomingAndOutgoingBubbles() {
        let incomingBg = DirectCallColorTokens.incomingBubbleBackground
        let outgoingBg = DirectCallColorTokens.outgoingBubbleBackground
        let pinnedBg = DirectCallColorTokens.pinnedRowBackground

        for fg in [
            DirectCallColorTokens.primaryInk,
            DirectCallColorTokens.canceledInk,
            DirectCallColorTokens.captionInk
        ] {
            let incomingRatio = ChatSemanticColor.wcagContrastRatio(foreground: fg, background: incomingBg)
            let outgoingRatio = ChatSemanticColor.wcagContrastRatio(foreground: fg, background: outgoingBg)
            #expect(incomingRatio >= 4.5, "Expected >= 4.5:1 on white bubble, got \(incomingRatio)")
            #expect(outgoingRatio >= 4.5, "Expected >= 4.5:1 on outgoing bubble, got \(outgoingRatio)")
        }

        let activePreviewOnWhite = ChatSemanticColor.wcagContrastRatio(
            foreground: DirectCallColorTokens.activePreviewInk,
            background: incomingBg
        )
        let activePreviewOnPinned = ChatSemanticColor.wcagContrastRatio(
            foreground: DirectCallColorTokens.activePreviewInk,
            background: pinnedBg
        )
        #expect(activePreviewOnWhite >= 4.5)
        #expect(activePreviewOnPinned >= 4.5)

        // PR #401 P2-5: Active live dot deepened to #15803D for clean contrast on #DEE1F3 outgoing bubble
        #expect(DirectCallColorTokens.liveDotGreen == (21, 128, 61))
        let liveDotOnOutgoing = ChatSemanticColor.wcagContrastRatio(
            foreground: DirectCallColorTokens.liveDotGreen,
            background: outgoingBg
        )
        let liveDotOnIncoming = ChatSemanticColor.wcagContrastRatio(
            foreground: DirectCallColorTokens.liveDotGreen,
            background: incomingBg
        )
        #expect(liveDotOnOutgoing >= 3.5)
        #expect(liveDotOnIncoming >= 4.5)
    }
}
