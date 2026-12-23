#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
#if os(iOS)
import SwiftUI
import UIKit
#endif
@testable import WAO

struct ChatRichMediaTests {
    private func makeMessage(
        seq: Int = 10,
        body: String = "",
        richBody: String? = nil,
        fileName: String? = nil,
        mediaType: String? = nil,
        revision: Int = 1,
        recalled: Bool = false
    ) -> Message {
        Message(
            seq: seq,
            senderId: "demo",
            author: "阿林",
            body: body,
            createdAt: "2026-12-23T10:15:00",
            richBody: richBody,
            quote: nil,
            quoteAuthor: nil,
            quoteFileName: nil,
            fileName: fileName,
            mediaType: mediaType,
            nonce: nil,
            recalled: recalled,
            revision: revision
        )
    }

    // MARK: - P0 Editing Compatibility

    @Test func editWebMixedMessagePreservesMappingWithoutDuplicatePlaceholders() {
        let rich = #"<p>1. 顶栏间距 <span data-chat-attachment="0" aria-label="header.png"></span> 重点看这里</p><p>2. 卡片圆角 <span data-chat-attachment="1" aria-label="card.png"></span></p>"#
        let msg = makeMessage(
            body: "1. 顶栏间距 [图片 #1] 重点看这里\n2. 卡片圆角 [图片 #2]",
            richBody: rich,
            fileName: "header.png",
            mediaType: "image/png"
        )
        let files = [
            Attachment(seq: 10, idx: 0, fileName: "header.png", mediaType: "image/png"),
            Attachment(seq: 10, idx: 1, fileName: "card.png", mediaType: "image/png")
        ]

        #expect(msg.canEdit)
        #expect(msg.draftText == "1. 顶栏间距 [图片 #1] 重点看这里\n2. 卡片圆角 [图片 #2]")

        let edited = "1. 顶栏间距已调整 [图片 #1] 重点看这里\n2. 卡片圆角已对齐 [图片 #2]"
        let change = MessageChange(msg, edit: ChatEdit(revision: msg.revision, text: edited), files: files)

        #expect(change.body == edited)
        #expect(change.body.components(separatedBy: "[图片 #1]").count == 2)
        #expect(change.body.components(separatedBy: "[图片 #2]").count == 2)
        let outDescriptors = ChatRichMedia.inlineAttachmentDescriptors(in: change.richBody)
        #expect(outDescriptors == [
            InlineAttachmentDescriptor(idx: 0, ariaLabel: "header.png"),
            InlineAttachmentDescriptor(idx: 1, ariaLabel: "card.png")
        ])
    }

    @Test func editRecoversDeletedPlaceholdersAndDeduplicatesPastedOnes() {
        let rich = #"<p>前文 <span data-chat-attachment="0" aria-label="a.png"></span> 中间 <span data-chat-attachment="2" aria-label="b.png"></span></p>"#
        let msg = makeMessage(
            body: "前文 [图片 #1] 中间 [图片 #2]",
            richBody: rich,
            fileName: "a.png",
            mediaType: "image/png"
        )
        let files = [
            Attachment(seq: 10, idx: 0, fileName: "a.png", mediaType: "image/png"),
            Attachment(seq: 10, idx: 1, fileName: "spec.pdf", mediaType: "application/pdf"),
            Attachment(seq: 10, idx: 2, fileName: "b.png", mediaType: "image/png")
        ]

        // User pasted [图片 #1] twice and deleted [图片 #2].
        let edited = "新文案 [图片 #1] 再贴一次 [图片 #1]"
        let change = MessageChange(msg, edit: ChatEdit(revision: 1, text: edited), files: files)

        let descriptors = ChatRichMedia.inlineAttachmentDescriptors(in: change.richBody)
        #expect(descriptors.map(\.idx) == [0, 2])
        #expect(change.body.components(separatedBy: "[图片 #1]").count == 2)
        #expect(change.body.components(separatedBy: "[图片 #2]").count == 2)
        #expect(change.richBody?.contains(#"aria-label="a.png""#) == true)
        #expect(change.richBody?.contains(#"aria-label="b.png""#) == true)
    }

    @Test func pureImageAndEmptyRichBodyFallbackRules() {
        let pureWeb = makeMessage(
            body: "",
            richBody: #"<p><span data-chat-attachment="0" aria-label="one.png"></span><span data-chat-attachment="1" aria-label="two.png"></span></p>"#,
            fileName: "one.png",
            mediaType: "image/png"
        )
        #expect(!pureWeb.canEdit)
        #expect(ChatRichMedia.hasOnlyInlineImages(richBody: pureWeb.richBody))
        let pureChange = MessageChange(pureWeb, edit: ChatEdit(revision: 1, text: "[图片 #1] [图片 #2]"))
        #expect(pureChange.body == "")
        #expect(ChatRichMedia.inlineAttachmentDescriptors(in: pureChange.richBody).map(\.idx) == [0, 1])

        // Legacy message without richBody keeps literal text untouched.
        let plain = makeMessage(body: "请参考 [图片 #1] 手打标记", richBody: nil)
        let plainChange = MessageChange(plain, edit: ChatEdit(revision: 1, text: "更新 [图片 #1] 保留"))
        #expect(plainChange.body == "更新 [图片 #1] 保留")
        #expect(plainChange.richBody == nil)

        // Empty richBody string also falls back cleanly.
        let emptyRich = makeMessage(body: "旧文本", richBody: "")
        let emptyRichChange = MessageChange(emptyRich, edit: ChatEdit(revision: 1, text: "新文本"))
        #expect(emptyRichChange.body == "新文本")
        #expect(emptyRichChange.richBody == nil)
    }

    @Test func editPreservesEmojiTokensAlongsideInlineImages() {
        let rich = #"<p>收到 <span data-chat-emoji="THUMBSUP" aria-label="赞">[赞]</span> <span data-chat-attachment="0" aria-label="shot.png"></span></p>"#
        let msg = makeMessage(body: "收到 [赞] [图片 #1]", richBody: rich, fileName: "shot.png", mediaType: "image/png")
        let draft = msg.draftText
        #expect(draft == "收到 [赞] [图片 #1]")

        let change = MessageChange(msg, edit: ChatEdit(revision: 1, text: "收到 [赞] [OK] [图片 #1]"))
        #expect(change.body == "收到 [赞] [OK] [图片 #1]")
        #expect(change.richBody?.contains(#"data-chat-emoji="THUMBSUP""#) == true)
        #expect(change.richBody?.contains(#"data-chat-emoji="OK""#) == true)
        #expect(change.richBody?.contains(#"data-chat-attachment="0""#) == true)
    }

    // MARK: - P1 Scheme A Paragraph Parsing

    @Test func buildBubbleSegmentsGroupsParagraphsWithNumberedBadges() {
        let rich = #"<p>1. 第一段 <span data-chat-attachment="0" aria-label="one.png"></span> 末尾补充</p><p>2. 第二段 <span data-chat-attachment="1" aria-label="two.png"></span> <span data-chat-attachment="2" aria-label="three.png"></span></p>"#
        let msg = makeMessage(
            body: "1. 第一段 [图片 #1] 末尾补充\n2. 第二段 [图片 #2] [图片 #3]",
            richBody: rich,
            fileName: "one.png",
            mediaType: "image/png"
        )
        let files = [
            Attachment(seq: 10, idx: 0, fileName: "one.png", mediaType: "image/png"),
            Attachment(seq: 10, idx: 1, fileName: "two.png", mediaType: "image/png"),
            Attachment(seq: 10, idx: 2, fileName: "three.png", mediaType: "image/png")
        ]

        let segments = ChatRichMedia.buildBubbleSegments(message: msg, files: files)
        #expect(segments.count == 4)
        #expect(segments[0] == .richText([
            .text("1. 第一段 "),
            .imageBadge(idx: 0, number: 1, fileName: "one.png"),
            .text(" 末尾补充")
        ]))
        if case .compactImages(let firstStrip) = segments[1] {
            #expect(firstStrip.map(\.number) == [1])
            #expect(firstStrip.map(\.attachment.idx) == [0])
        } else {
            Issue.record("Expected compactImages at index 1")
        }
        #expect(segments[2] == .richText([
            .text("2. 第二段 "),
            .imageBadge(idx: 1, number: 2, fileName: "two.png"),
            .text(" "),
            .imageBadge(idx: 2, number: 3, fileName: "three.png")
        ]))
        if case .compactImages(let secondStrip) = segments[3] {
            #expect(secondStrip.map(\.number) == [2, 3])
            #expect(secondStrip.map(\.attachment.idx) == [1, 2])
        } else {
            Issue.record("Expected compactImages at index 3")
        }
    }

    @Test func compatPureImagesMixedFilesMissingAndExtraAttachments() {
        // Legacy pure image (body="", richBody=nil) -> classicFile
        let legacyPure = makeMessage(body: "", richBody: nil, fileName: "old.png", mediaType: "image/png")
        let legacySegments = ChatRichMedia.buildBubbleSegments(message: legacyPure, files: [])
        #expect(legacySegments == [.classicFile(Attachment(seq: 10, idx: 0, fileName: "old.png", mediaType: "image/png"))])

        // Web pure image (body="", richBody only attachment spans) -> classicFile (not compact)
        let webPure = makeMessage(
            body: "",
            richBody: #"<p><span data-chat-attachment="0"></span><span data-chat-attachment="1"></span></p>"#,
            fileName: "a.png",
            mediaType: "image/png"
        )
        let webPureFiles = [
            Attachment(seq: 10, idx: 0, fileName: "a.png", mediaType: "image/png"),
            Attachment(seq: 10, idx: 1, fileName: "b.png", mediaType: "image/png")
        ]
        let webPureSegments = ChatRichMedia.buildBubbleSegments(message: webPure, files: webPureFiles)
        #expect(webPureSegments == webPureFiles.map(ChatBubbleSegment.classicFile))

        // Image + PDF + deleted/missing attachment + unreferenced extra image
        let mixed = makeMessage(
            body: "看图 [图片 #1] [图片 #2]",
            richBody: #"<p>看图 <span data-chat-attachment="0"></span> 已删 <span data-chat-attachment="9"></span> 文档 <span data-chat-attachment="1"></span></p>"#,
            fileName: "cover.png",
            mediaType: "image/png"
        )
        let mixedFiles = [
            Attachment(seq: 10, idx: 0, fileName: "cover.png", mediaType: "image/png"),
            Attachment(seq: 10, idx: 1, fileName: "spec.pdf", mediaType: "application/pdf"),
            Attachment(seq: 10, idx: 2, fileName: "extra.png", mediaType: "image/png")
        ]
        let mixedSegments = ChatRichMedia.buildBubbleSegments(message: mixed, files: mixedFiles)
        #expect(mixedSegments.count == 4)
        #expect(mixedSegments[0] == .richText([
            .text("看图 "),
            .imageBadge(idx: 0, number: 1, fileName: "cover.png"),
            .text(" 已删  文档")
        ]))
        if case .compactImages(let img1) = mixedSegments[1] {
            #expect(img1.map(\.number) == [1])
        } else {
            Issue.record("Expected compactImages for idx 0")
        }
        #expect(mixedSegments[2] == .classicFile(mixedFiles[1]))
        if case .compactImages(let imgExtra) = mixedSegments[3] {
            #expect(imgExtra.map(\.attachment.idx) == [2])
            #expect(imgExtra.map(\.number) == [2]) // PDF at idx 1 does not consume image number
        } else {
            Issue.record("Expected fallback compactImages for unreferenced idx 2")
        }
    }

    @Test func htmlEntitiesBlankLinesListsLinksAndMentions() {
        let rich = #"<p>标题 &middot; &ldquo;引用&rdquo; &amp;lt;tag&amp;gt; &#x1F680; &unknown; &nbsp;结束</p><p></p><p>下一段 <a href="https://wao.wayuwa.cn/docs?a=1&amp;b=2">查看文档</a> <a href="javascript:alert(1)">危险</a></p><ul><li>条目一</li><li>条目二</li></ul><p>@小雨 请看 test@example.com<br>换行后 <span data-chat-attachment="0"></span></p>"#
        let msg = makeMessage(body: "fallback", richBody: rich, fileName: "x.png", mediaType: "image/png")
        let files = [Attachment(seq: 10, idx: 0, fileName: "x.png", mediaType: "image/png")]
        let segments = ChatRichMedia.buildBubbleSegments(message: msg, files: files)

        // First richText combines paragraph 1 + blank line + paragraph 2
        if case .richText(let tokens) = segments[0] {
            let joinedText = tokens.compactMap { token -> String? in
                if case .text(let s) = token { return s }
                return nil
            }.joined()
            #expect(joinedText.contains("标题 · “引用” &lt;tag&gt; 🚀 &unknown;  结束"))
            #expect(joinedText.contains("\n\n下一段 "))
            #expect(joinedText.contains(" 危险"))
            #expect(tokens.contains(.link(display: "查看文档", url: URL(string: "https://wao.wayuwa.cn/docs?a=1&b=2")!)))
            #expect(!tokens.contains { token in
                if case .link(_, let url) = token { return url.scheme == "javascript" }
                return false
            })
        } else {
            Issue.record("Expected richText at index 0")
        }

        let mentions = ChatRichMedia.mentionRanges(in: "@小雨 请看 test@example.com 和 @Alice。")
        let matched = mentions.map { String("@小雨 请看 test@example.com 和 @Alice。"[$0]) }
        #expect(matched == ["@小雨", "@Alice"])

        // Export preserves inline order and strips [图片 #N]
        #expect(ChatRichMedia.stripImagePlaceholders("前 [图片 #1] 后\n  [图片 #2]   末尾") == "前 后\n末尾")
    }

    @Test func cjkPunctuationSpacingAfterInlineBadge() {
        let rich = "<p>检查 <span data-chat-attachment=\"0\" aria-label=\"a.png\"></span> ，请确认；细节 <span data-chat-attachment=\"1\" aria-label=\"b.png\"></span>\t。</p>"
        let msg = makeMessage(body: "检查 [图片 #1] ，请确认；细节 [图片 #2]。", richBody: rich)
        let files = [
            Attachment(seq: 10, idx: 0, fileName: "a.png", mediaType: "image/png"),
            Attachment(seq: 10, idx: 1, fileName: "b.png", mediaType: "image/png")
        ]
        let segments = ChatRichMedia.buildBubbleSegments(message: msg, files: files)
        #expect(segments.first == .richText([
            .text("检查 "),
            .imageBadge(idx: 0, number: 1, fileName: "a.png"),
            .text("，请确认；细节 "),
            .imageBadge(idx: 1, number: 2, fileName: "b.png"),
            .text("。")
        ]))

        // Draft/plain serialization must not insert space before CJK/ASCII closing punctuation or after opening bracket.
        let tightRich = #"<p>汇总（<span data-chat-attachment="0"></span>），细节<span data-chat-attachment="1"></span>。</p>"#
        let tightMsg = makeMessage(body: "", richBody: tightRich)
        let draft = ChatRichMedia.editableDraftText(for: tightMsg, files: files)
        #expect(draft == "汇总（[图片 #1]），细节 [图片 #2]。")
        let plain = ChatRichMedia.buildPlainBodyWithImagePlaceholders(
            richBody: tightRich,
            numberByIdx: [0: 1, 1: 2]
        )
        #expect(plain == "汇总（[图片 #1]），细节 [图片 #2]。")
    }

    #if os(iOS)
    @MainActor @Test func richParagraphSizeThatFitsRespondsToWidthWithoutNarrowLockIn() throws {
        var nineTokens: [ChatRichInlineToken] = [.text("九宫格多图巡检记录 ")]
        for i in 0..<9 {
            if i > 0 { nineTokens.append(.text(" ")) }
            nineTokens.append(.imageBadge(idx: i, number: i + 1, fileName: "grid9-\(i + 1).png"))
        }
        nineTokens.append(.text(" 全部已核对。"))

        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }

        // Emulate outgoing MessageBubble layout with Spacer(minLength: 12) + layoutPriority(1) + 3-col grid.
        let probeView = HStack(alignment: .top, spacing: 8) {
            Spacer(minLength: 12)
            VStack(alignment: .trailing, spacing: 5) {
                VStack(alignment: .leading, spacing: 6) {
                    ChatRichParagraphSegmentView(
                        seq: 99,
                        tokens: nineTokens,
                        linksEnabled: true,
                        tone: .outgoingBubble,
                        onOpenAttachment: { _ in }
                    )
                    let columns = Array(repeating: GridItem(.flexible(minimum: 56, maximum: 88), spacing: 6), count: 3)
                    LazyVGrid(columns: columns, alignment: .leading, spacing: 6) {
                        ForEach(0..<9, id: \.self) { _ in
                            Color.gray.aspectRatio(1, contentMode: .fit)
                        }
                    }
                    .frame(maxWidth: 3 * 88 + 12, alignment: .leading)
                }
                .padding(.horizontal, 13)
                .padding(.vertical, 10)
            }
            .layoutPriority(1)
            Color.clear.frame(width: 34, height: 34)
        }
        .padding(.horizontal, 16)

        let host = UIHostingController(rootView: probeView)
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.layoutIfNeeded()

        func findContainer(in root: UIView) -> RichParagraphContainerView? {
            if let found = root as? RichParagraphContainerView { return found }
            for sub in root.subviews {
                if let found = findContainer(in: sub) { return found }
            }
            return nil
        }

        let mounted = try #require(findContainer(in: host.view))
        // Must expand with proposed outgoing bubble width (~276-290pt), never collapse to ~139pt / 6 rows.
        #expect(mounted.bounds.width >= 220)
        #expect(mounted.bounds.height <= 110)

        // Probe narrow -> wide -> ideal -> wide and verify no lock-in or live container pollution.
        let liveWidthBefore = mounted.textView.textContainer.size.width
        _ = mounted.measureSize(maxWidth: 1)
        let narrowSize = mounted.measureSize(maxWidth: 134)
        let wideSize = mounted.measureSize(maxWidth: 276)
        let idealSize = mounted.measureSize(maxWidth: 10_000)
        let wideAgain = mounted.measureSize(maxWidth: 276)

        #expect(wideSize.width > 220)
        #expect(wideSize.height < narrowSize.height)
        #expect(idealSize.width > wideSize.width)
        #expect(wideAgain == wideSize)
        #expect(abs(mounted.textView.textContainer.size.width - liveWidthBefore) < 0.5)
    }

    @MainActor @Test func richParagraphTextViewInitUpdateAndLayoutDoesNotCrash() throws {
        // 1. Verify TextKit 1 container factory initializes all Swift stored properties cleanly.
        let container = RichParagraphContainerView()
        #expect(container.seq == 0)
        #expect(container.linksEnabled == true)
        #expect(container.contentRevision == 0)
        #expect(container.onOpenAttachment == nil)
        #expect(container.onOpenURL == nil)
        #expect(container.textView.textContainer.layoutManager != nil)

        // 2. Host ChatRichParagraphSegmentView in a real UIWindow and trigger initial + updated layout passes.
        let url = try #require(URL(string: "https://wao.wayuwa.cn/docs/inline-media-alignment"))
        let firstTokens: [ChatRichInlineToken] = [
            .text("@小雨 请看 Mixed Typography "),
            .link(display: url.absoluteString, url: url),
            .text(" 详情 "),
            .imageBadge(idx: 0, number: 1, fileName: "one.png"),
            .text(" 与 "),
            .imageBadge(idx: 1, number: 2, fileName: "two.png")
        ]
        let updatedTokens: [ChatRichInlineToken] = [
            .text("已更新文案 "),
            .imageBadge(idx: 0, number: 1, fileName: "one.png"),
            .text(" 完成")
        ]

        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }
        let host = UIHostingController(
            rootView: ChatRichParagraphSegmentView(
                seq: 42,
                tokens: firstTokens,
                linksEnabled: true,
                tone: .standard,
                onOpenAttachment: { _ in }
            )
            .padding()
        )
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.layoutIfNeeded()

        func findContainer(in root: UIView) -> RichParagraphContainerView? {
            if let found = root as? RichParagraphContainerView { return found }
            for sub in root.subviews {
                if let found = findContainer(in: sub) { return found }
            }
            return nil
        }

        let mounted = try #require(findContainer(in: host.view))
        #expect(mounted.bounds.width > 0 && mounted.bounds.width.isFinite)
        #expect(mounted.bounds.height > 0 && mounted.bounds.height.isFinite)
        let firstButtons = mounted.subviews.compactMap { $0 as? UIButton }
        let firstIDs = Set(firstButtons.compactMap(\.accessibilityIdentifier))
        #expect(firstIDs.contains("inlineImageBadge-42-0"))
        #expect(firstIDs.contains("inlineImageBadge-42-1"))

        // Switch tone and tokens to exercise updateUIView Coordinator diffing & overlay rebuild.
        host.rootView = ChatRichParagraphSegmentView(
            seq: 42,
            tokens: updatedTokens,
            linksEnabled: true,
            tone: .outgoingBubble,
            onOpenAttachment: { _ in }
        )
        .padding()
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()

        let updatedButtons = mounted.subviews.compactMap { $0 as? UIButton }
        let updatedIDs = Set(updatedButtons.compactMap(\.accessibilityIdentifier))
        #expect(updatedIDs.contains("inlineImageBadge-42-0"))
        #expect(!updatedIDs.contains("inlineImageBadge-42-1"))
        #expect(mounted.contentRevision >= 2)
    }
    #endif
}
#endif
