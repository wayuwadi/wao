#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
#if os(iOS)
import UIKit
#endif
@testable import WAO

@Suite(.serialized) struct ChatRichTextMarkdownTests {
    private func makeMessage(
        seq: Int = 10,
        senderId: String = "peer",
        author: String = "小雨",
        body: String = "",
        richBody: String? = nil,
        quote: String? = nil,
        quoteAuthor: String? = nil,
        quoteFileName: String? = nil,
        recalled: Bool = false,
        revision: Int = 0
    ) -> Message {
        Message(
            seq: seq,
            senderId: senderId,
            author: author,
            body: body,
            createdAt: "2026-12-30T10:00:00",
            richBody: richBody,
            quote: quote,
            quoteAuthor: quoteAuthor,
            quoteFileName: quoteFileName,
            fileName: nil,
            mediaType: nil,
            nonce: nil,
            recalled: recalled,
            revision: revision
        )
    }

    // MARK: - 1. Strict Anti-False-Positive Markdown Detection

    @Test func markdownDetectorRejectsCasualChatAndTriggersOnStructuredMarkdown() {
        let nonMarkdownCases = [
            "",
            "   \n  ",
            "1. 先这样",
            "- 好的",
            "foo_bar_baz",
            "---",
            "https://wao.wayuwa.cn/docs",
            "http://example.com/a/b?x=1",
            "普通中文消息，下午两点见",
            "好呀~~谢谢~~",
            "3 * 4 * 5 = 60"
        ]
        for sample in nonMarkdownCases {
            #expect(!ChatMarkdownDetector.looksLikeMarkdown(sample), "Should NOT trigger Markdown for: \(sample)")
            let doc = ChatRichTextMarkdown.parseDocument(body: sample, richBody: nil)
            #expect(doc.kind == .plain, "Expected .plain document for: \(sample)")
        }

        let markdownSample = """
        ### 迭代发布检查清单
        请核对 **核心排版** 与 `foo_bar_baz` 参数。
        - 保留浅色锁定
        - 检查 [设计规范](https://wao.wayuwa.cn/docs/spec)
        ---
        1. 第一步验证
        2. 第二步回归
        """
        #expect(ChatMarkdownDetector.looksLikeMarkdown(markdownSample))

        // Individual strong structures aligned with markdownPaste.ts
        #expect(ChatMarkdownDetector.looksLikeMarkdown("### 标题"))
        #expect(ChatMarkdownDetector.looksLikeMarkdown("这是 **加粗** 文本"))
        #expect(ChatMarkdownDetector.looksLikeMarkdown("> 引用内容"))
        #expect(ChatMarkdownDetector.looksLikeMarkdown("- 第一项\n- 第二项"))
        #expect(ChatMarkdownDetector.looksLikeMarkdown("1. 第一项\n2. 第二项"))
        #expect(ChatMarkdownDetector.looksLikeMarkdown("段落一\n---\n段落二"))
        #expect(ChatMarkdownDetector.looksLikeMarkdown("```\nlet x = 1\n```"))
        #expect(ChatMarkdownDetector.looksLikeMarkdown("参考 [文档](https://wao.wayuwa.cn/docs)"))

        // Identifier with underscores must remain literal inside a triggered Markdown document.
        let docWithIdent = ChatRichTextMarkdown.parseDocument(
            body: "### 参数说明\n保持 foo_bar_baz 原样，支持 _斜体_ 强调。",
            richBody: nil
        )
        #expect(docWithIdent.kind == .markdown)
        if case .paragraph(let inlines) = docWithIdent.blocks[1] {
            let identSpan = inlines.first {
                if case .text(let s, _) = $0 { return s.contains("foo_bar_baz") }
                return false
            }
            if case .text(_, let style)? = identSpan {
                #expect(!style.italic)
            } else {
                Issue.record("Expected literal foo_bar_baz span")
            }
            let italicSpan = inlines.first {
                if case .text(let s, let st) = $0 { return s == "斜体" && st.italic }
                return false
            }
            #expect(italicSpan != nil)
        } else {
            Issue.record("Expected paragraph at block index 1")
        }
    }

    // MARK: - 2. Multi-Paragraph Markdown Parsing & Symbol-Stripped Plain Text

    @Test func parsesMultiParagraphMarkdownAndStripsSymbolsWhileKeepingLineBreaksAndNumbers() throws {
        let source = """
        # 一级标题
        ## 二级标题
        ### 三级标题
        正文含 **加粗**、*斜体*、~~删除线~~、`inline_code` 与 [文档](https://wao.wayuwa.cn/docs) 及 [危险](javascript:alert(1))。
        - 无序甲
        - [x] 已完成任务
        1. 有序一
        2. 有序二
        > 一段引用
        ---
        ```swift
        let ok = true
        ```
        """
        let doc = ChatRichTextMarkdown.parseDocument(body: source, richBody: nil)
        #expect(doc.kind == .markdown)
        #expect(doc.blocks.contains { if case .heading(level: 1, _) = $0 { return true }; return false })
        #expect(doc.blocks.contains { if case .heading(level: 2, _) = $0 { return true }; return false })
        #expect(doc.blocks.contains { if case .heading(level: 3, _) = $0 { return true }; return false })
        #expect(doc.blocks.contains { if case .unorderedListItem(_, checked: nil) = $0 { return true }; return false })
        #expect(doc.blocks.contains { if case .unorderedListItem(_, checked: true) = $0 { return true }; return false })
        #expect(doc.blocks.contains { if case .orderedListItem(number: 1, _) = $0 { return true }; return false })
        #expect(doc.blocks.contains { if case .orderedListItem(number: 2, _) = $0 { return true }; return false })
        #expect(doc.blocks.contains { if case .blockquote = $0 { return true }; return false })
        #expect(doc.blocks.contains { if case .horizontalRule = $0 { return true }; return false })
        #expect(doc.blocks.contains { if case .codeBlock(language: "swift", code: "let ok = true") = $0 { return true }; return false })

        // Verify safe link preserved and javascript: link blocked
        if case .paragraph(let inlines) = doc.blocks[3] {
            let safeURLs = inlines.compactMap { inline -> String? in
                if case .link(_, let url, _) = inline { return url.absoluteString }
                return nil
            }
            #expect(safeURLs == ["https://wao.wayuwa.cn/docs"])
        } else {
            Issue.record("Expected paragraph at index 3")
        }

        let msg = makeMessage(body: source)
        let plain = ChatRichTextMarkdown.plainTextForCopy(for: msg)
        #expect(!plain.contains("#"))
        #expect(!plain.contains("**"))
        #expect(!plain.contains("~~"))
        #expect(!plain.contains("`"))
        #expect(!plain.contains("---"))
        #expect(!plain.contains("> "))
        #expect(!plain.contains("https://wao.wayuwa.cn/docs"))
        #expect(plain.contains("一级标题\n\n二级标题\n\n三级标题"))
        #expect(plain.contains("加粗、斜体、删除线、inline_code 与 文档"))
        #expect(plain.contains("1. 有序一\n2. 有序二"))
        #expect(plain.contains("一段引用"))
        #expect(plain.contains("let ok = true"))
    }

    // MARK: - 3. Defensive Decoding, Whitelist Parsing, Sizes, Contrast & XSS Sanitization

    @Test func messageDecodesMissingNullAndMalformedRichBodyDefensively() throws {
        let omittedJSON = #"{"seq":1,"senderId":"p","author":"小雨","body":"hi","createdAt":"2026-12-30T09:00:00","recalled":false,"revision":0}"#
        let omitted = try JSONDecoder().decode(Message.self, from: Data(omittedJSON.utf8))
        #expect(omitted.richBody == nil)

        let nullJSON = #"{"seq":2,"senderId":"p","author":"小雨","body":"hi","richBody":null,"createdAt":"2026-12-30T09:00:00","recalled":false,"revision":0}"#
        let nullMsg = try JSONDecoder().decode(Message.self, from: Data(nullJSON.utf8))
        #expect(nullMsg.richBody == nil)

        let malformedJSON = #"{"seq":3,"senderId":"p","author":"小雨","body":"hi","richBody":12345,"createdAt":"2026-12-30T09:00:00","recalled":false,"revision":0}"#
        let malformed = try JSONDecoder().decode(Message.self, from: Data(malformedJSON.utf8))
        #expect(malformed.richBody == nil)
    }

    @Test func richBodySizesAndAllSixSemanticColorsMeetWCAGContrast() {
        let sm = ChatSemanticFontSize.sm.pointSize(base: 17)
        let md = ChatSemanticFontSize.md.pointSize(base: 17)
        let lg = ChatSemanticFontSize.lg.pointSize(base: 17)
        #expect(sm < md)
        #expect(md < lg)
        #expect(ChatSemanticFontSize(attributeValue: "SM") == .sm)
        #expect(ChatSemanticFontSize(attributeValue: "xl") == nil)

        let whiteBg = (r: 255, g: 255, b: 255)
        let outgoingBg = (r: 222, g: 225, b: 243)
        #expect(ChatSemanticColor.allCases.count == 6)
        for color in ChatSemanticColor.allCases {
            #expect(color.contrastRatio(against: whiteBg) >= 4.5, "\(color.rawValue) failed contrast on white")
            #expect(color.contrastRatio(against: outgoingBg) >= 4.5, "\(color.rawValue) failed contrast on outgoing bubble")
            #if os(iOS)
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            #expect(color.uiColor.getRed(&r, green: &g, blue: &b, alpha: &a))
            #expect(a == 1.0)
            #endif
        }
        #expect(ChatSemanticColor(attributeValue: "Blue") == .blue)
        #expect(ChatSemanticColor(attributeValue: "pink") == nil)
    }

    @Test func richBodyWhitelistSanitizesDangerousTagsInlineStylesAndUnsafeURLs() {
        let hostileHTML = """
        <h1>主标题</h1><h2>副标题</h2><h3>小标题</h3>
        <p><span data-chat-size="sm" style="font-size:99px;color:#00ff00" onclick="evil()">小字</span>
        <span data-chat-size="md" data-chat-color="red"><strong>红粗</strong></span>
        <span data-chat-size="lg" data-chat-color="purple"><em>紫斜</em></span>
        <u>下划</u><s>删除</s><b>粗</b><i>斜</i><code>行内码</code></p>
        <script>alert('xss')</script>
        <iframe src="https://evil.example">evil frame</iframe>
        <style>body{display:none}</style>
        <img src="x" onerror="alert(2)">
        <p><a href="https://wao.wayuwa.cn/docs" style="color:red">安全链接</a>
        <a href="javascript:alert(3)">危险JS</a>
        <a href="data:text/html,hi">危险Data</a>
        <a href="mailto:hi@example.com">邮件</a></p>
        <ul><li><p>列表项一</p></li><li><p>列表项二</p></li></ul>
        <ol><li><p>步骤一</p></li><li><p>步骤二</p></li></ol>
        <blockquote><p>引用行一</p><p>引用行二</p></blockquote>
        <hr>
        <pre><code>let safe = 1 &lt; 2</code></pre>
        """
        let doc = ChatRichTextMarkdown.parseDocument(body: "fallback", richBody: hostileHTML)
        #expect(doc.kind == .richHTML)

        let plain = ChatRichTextMarkdown.plainText(for: doc)
        #expect(!plain.contains("alert"))
        #expect(!plain.contains("xss"))
        #expect(!plain.contains("evil frame"))
        #expect(!plain.contains("display:none"))
        #expect(!plain.contains("<script"))
        #expect(!plain.contains("<iframe"))
        #expect(!plain.contains("<img"))
        #expect(!plain.contains("style="))
        #expect(plain.contains("主标题"))
        #expect(plain.contains("小字"))
        #expect(plain.contains("红粗"))
        #expect(plain.contains("紫斜"))
        #expect(plain.contains("1. 步骤一\n2. 步骤二"))
        #expect(plain.contains("引用行一\n引用行二"))
        #expect(plain.contains("let safe = 1 < 2"))

        // Verify semantic size & color parsed accurately
        let styledParagraph = doc.blocks.compactMap { block -> [ChatFormattedInline]? in
            if case .paragraph(let inlines) = block { return inlines }
            return nil
        }.first
        #expect(styledParagraph?.contains { inline in
            if case .text(let s, let st) = inline { return s.contains("小字") && st.fontSize == .sm && st.color == nil }
            return false
        } == true)
        #expect(styledParagraph?.contains { inline in
            if case .text(let s, let st) = inline { return s == "红粗" && st.fontSize == .md && st.color == .red && st.bold }
            return false
        } == true)
        #expect(styledParagraph?.contains { inline in
            if case .text(let s, let st) = inline { return s == "紫斜" && st.fontSize == .lg && st.color == .purple && st.italic }
            return false
        } == true)

        // Verify only safe links remain
        let allLinks = doc.blocks.flatMap { block -> [String] in
            let inlines: [ChatFormattedInline]
            switch block {
            case .paragraph(let v), .heading(_, let v), .blockquote(let v),
                 .unorderedListItem(let v, _), .orderedListItem(_, let v):
                inlines = v
            case .codeBlock, .horizontalRule:
                inlines = []
            }
            return inlines.compactMap {
                if case .link(_, let url, _) = $0 { return url.absoluteString }
                return nil
            }
        }
        #expect(allLinks == ["https://wao.wayuwa.cn/docs", "mailto:hi@example.com"])

        // Script-only richBody must NOT enable rich formatting or dual copy.
        let scriptOnly = makeMessage(body: "普通消息", richBody: "<script>alert(1)</script>")
        #expect(!ChatRichHTMLParser.hasRichFormatting(scriptOnly.richBody))
        #expect(!ChatRichTextMarkdown.supportsDualCopy(for: scriptOnly))
    }

    // MARK: - 4. richBody -> Markdown Lossless Serialization

    @Test func serializesRichBodyToCleanStandardMarkdown() {
        let rich = """
        <h1>标题一</h1><h2>标题二</h2><h3>标题三</h3>
        <p><span data-chat-color="red"><strong>重点</strong></span> <em>斜体</em> <s>废弃</s> <code>token</code> <a href="https://wao.wayuwa.cn/spec">规范</a></p>
        <ul><li><p>项甲</p></li><li><p>项乙</p></li></ul>
        <ol><li><p>步一</p></li><li><p>步二</p></li></ol>
        <blockquote><p>引用甲</p><p>引用乙</p></blockquote>
        <hr>
        <pre><code>echo ok</code></pre>
        <script>alert(9)</script>
        """
        let md = ChatRichTextMarkdown.richBodyToMarkdown(rich)
        #expect(md.contains("# 标题一"))
        #expect(md.contains("## 标题二"))
        #expect(md.contains("### 标题三"))
        #expect(md.contains("**重点**"))
        #expect(md.contains("*斜体*"))
        #expect(md.contains("~~废弃~~"))
        #expect(md.contains("`token`"))
        #expect(md.contains("[规范](https://wao.wayuwa.cn/spec)"))
        #expect(md.contains("- 项甲\n- 项乙"))
        #expect(md.contains("1. 步一\n2. 步二"))
        #expect(md.contains("> 引用甲\n> 引用乙"))
        #expect(md.contains("---"))
        #expect(md.contains("```\necho ok\n```"))
        #expect(!md.contains("alert"))
        #expect(!md.contains("data-chat-color"))
        #expect(!md.contains("<script"))
    }

    // MARK: - 5. Dual-Mode Copy Routing & Exact Order

    @MainActor @Test func dualCopyMenuRoutingAndVerbatimMarkdownSource() {
        // Plain text & casual guard strings keep single "复制文字"
        for body in ["排查日志", "1. 先这样", "- 好的", "foo_bar_baz"] {
            let plainMsg = makeMessage(seq: 1, body: body)
            let layout = ChatMessageMenuModel.layout(
                for: plainMsg, mine: false, files: [], hasOwnTodo: false, hasOwnNote: false, selecting: false
            )
            let manage = layout.sections.first { $0.id == "manage" }?.items ?? []
            #expect(manage.map(\.kind) == [.copy, .copyLink, .delete])
            #expect(manage[0].title == "复制文字")
            #expect(!manage.contains { $0.kind == .copyMarkdown })
        }

        // Original Markdown message shows dual copy in exact order & copies original body verbatim
        let rawMarkdown = "### 发布清单  \n\n- **核心项**\n- 次要项\n1. 先校验\n2. 再通知"
        let mdMsg = makeMessage(seq: 2, body: rawMarkdown)
        let mdLayout = ChatMessageMenuModel.layout(
            for: mdMsg, mine: false, files: [], hasOwnTodo: false, hasOwnNote: false, selecting: false
        )
        let mdManage = mdLayout.sections.first { $0.id == "manage" }?.items ?? []
        #expect(mdManage.map(\.kind) == [.copy, .copyMarkdown, .copyLink, .delete])
        #expect(mdManage[0].title == "复制纯文本（去符号）")
        #expect(mdManage[0].copyKind == .plainTextStripped)
        #expect(mdManage[1].title == "复制 Markdown 原文")
        #expect(mdManage[1].copyKind == .markdownSource)
        #expect(ChatRichTextMarkdown.markdownForCopy(for: mdMsg) == rawMarkdown)
        let strippedMD = ChatRichTextMarkdown.plainTextForCopy(for: mdMsg)
        #expect(!strippedMD.contains("###"))
        #expect(!strippedMD.contains("**"))
        #expect(strippedMD.contains("1. 先校验\n2. 再通知"))

        // Rich HTML message shows same dual copy order & serializes Markdown on copyMarkdown
        let richMsg = makeMessage(
            seq: 3,
            body: "重点 说明",
            richBody: #"<p><span data-chat-color="blue"><strong>重点</strong></span> 说明</p><ul><li><p>一条</p></li><li><p>二条</p></li></ul>"#
        )
        let richLayout = ChatMessageMenuModel.layout(
            for: richMsg, mine: true, files: [], hasOwnTodo: false, hasOwnNote: false, selecting: false
        )
        let richManage = richLayout.sections.first { $0.id == "manage" }?.items ?? []
        #expect(richManage.map(\.kind) == [.copy, .copyMarkdown, .copyLink, .edit, .recall, .delete])
        #expect(richManage[0].title == "复制纯文本（去符号）")
        #expect(richManage[1].title == "复制 Markdown 原文")
        #expect(ChatRichTextMarkdown.markdownForCopy(for: richMsg) == "**重点** 说明\n\n- 一条\n- 二条")
        #expect(ChatRichTextMarkdown.plainTextForCopy(for: richMsg) == "重点 说明\n\n一条\n二条")

        #if os(iOS)
        let copiedPlain = ChatMessageClipboard.copyPlainText(for: mdMsg)
        #expect(UIPasteboard.general.string == copiedPlain)
        #expect(copiedPlain == strippedMD)
        let copiedMD = ChatMessageClipboard.copyMarkdown(for: mdMsg)
        #expect(UIPasteboard.general.string == copiedMD)
        #expect(copiedMD == rawMarkdown)
        #endif
    }

    // MARK: - 6. Quote Reply Preview & Inbox Conversation List Preview Stripping

    @Test func previewsStripMarkdownAndHTMLWhilePreservingPlainIdentifiers() {
        let mdQuote = makeMessage(
            quote: "### 迭代发布检查清单\n- **核心项** [文档](https://wao.wayuwa.cn/docs)",
            quoteAuthor: "小雨"
        )
        #expect(mdQuote.quotePreview == "小雨 · 迭代发布检查清单 核心项 文档")

        let htmlQuote = makeMessage(
            quote: #"<p><span data-chat-color="red"><strong>紧急播报</strong></span><script>alert(1)</script></p>"#,
            quoteAuthor: "阿林"
        )
        #expect(htmlQuote.quotePreview == "阿林 · 紧急播报")

        let casualQuote = makeMessage(quote: "1. 先这样", quoteAuthor: "小雨")
        #expect(casualQuote.quotePreview == "小雨 · 1. 先这样")

        let identQuote = makeMessage(quote: "- 好的，参数名保持 foo_bar_baz 不变", quoteAuthor: "小雨")
        #expect(identQuote.quotePreview == "小雨 · - 好的，参数名保持 foo_bar_baz 不变")

        func makeRoom(preview: String?) -> Room {
            Room(
                id: "r1", title: "测试", updatedAt: "2026-12-30T10:00:00",
                direct: true, pinned: false, muted: false, unread: 0, lastSeq: 1, readSeq: 1,
                joinedSeq: 0, latestUnreadSeq: nil, preview: preview, manualUnread: nil, avatarVersion: nil
            )
        }
        #expect(makeRoom(preview: "### 迭代发布检查清单\n已完成 **iOS 聊天富文本** 核对").previewText == "迭代发布检查清单 已完成 iOS 聊天富文本 核对")
        #expect(makeRoom(preview: #"<p><span data-chat-size="lg"><strong>大号字播报</strong></span></p>"#).previewText == "大号字播报")
        #expect(makeRoom(preview: "1. 先这样").previewText == "1. 先这样")
        #expect(makeRoom(preview: "- 好的").previewText == "- 好的")
        #expect(makeRoom(preview: "foo_bar_baz").previewText == "foo_bar_baz")
        #expect(makeRoom(preview: "video-123.mp4").previewText == "[视频]")
        #expect(makeRoom(preview: "voice-4s.m4a").previewText == "[语音]")
        #expect(makeRoom(preview: nil).previewText == "暂无消息")

        let richMsg = makeMessage(
            body: "fallback",
            richBody: #"<p><span data-chat-color="blue"><strong>富文本摘要</strong></span></p>"#
        )
        #expect(OrcaTwinPresentation.cleanQuotePreview(for: richMsg) == "富文本摘要")
    }
}
#endif
