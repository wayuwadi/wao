#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

struct TextLinkParserTests {
    private func links(
        in text: String,
        richBody: String? = nil,
        parseMarkdown: Bool = true,
        allowMailto: Bool = true
    ) -> [(display: String, url: String)] {
        TextLinkParser.segments(
            from: text,
            richBody: richBody,
            parseMarkdown: parseMarkdown,
            allowMailto: allowMailto
        ).compactMap { segment in
            if case .link(let display, let url) = segment {
                return (display, url.absoluteString)
            }
            return nil
        }
    }

    @Test func bareHTTPAndHTTPSAndLocalHosts() {
        let cases: [(String, String, String)] = [
            ("http://example.com", "http://example.com", "http://example.com"),
            ("https://example.com/a/b?x=1&y=2#top", "https://example.com/a/b?x=1&y=2#top", "https://example.com/a/b?x=1&y=2#top"),
            ("HTTPS://Example.COM/Path", "HTTPS://Example.COM/Path", "https://Example.COM/Path"),
            ("http://localhost:8080/api/health", "http://localhost:8080/api/health", "http://localhost:8080/api/health"),
            ("http://127.0.0.1:3000/test", "http://127.0.0.1:3000/test", "http://127.0.0.1:3000/test"),
            ("https://github.com/wayuwadi/wao/pull/42", "https://github.com/wayuwadi/wao/pull/42", "https://github.com/wayuwadi/wao/pull/42"),
        ]
        for (input, expectedDisplay, expectedURL) in cases {
            let found = links(in: input)
            #expect(found.count == 1)
            #expect(found.first?.display == expectedDisplay)
            #expect(found.first?.url == expectedURL)
        }
    }

    @Test func wwwNormalizationAndRejections() {
        let normalized = links(in: "访问 www.example.com/docs?ref=ios")
        #expect(normalized.count == 1)
        #expect(normalized[0].display == "www.example.com/docs?ref=ios")
        #expect(normalized[0].url == "https://www.example.com/docs?ref=ios")

        let upper = links(in: "WWW.GitHub.com/wayuwadi")
        #expect(upper.count == 1)
        #expect(upper[0].url == "https://WWW.GitHub.com/wayuwadi")

        for invalid in [
            "www.",
            "www.a",
            "www.localhost",
            "mywww.example.com",
            "foo.www.example.com",
            "user@www.example.com",
            "ftp://www.example.com",
            "www..example.com",
        ] {
            #expect(links(in: invalid).isEmpty, "Should reject: \(invalid)")
        }
    }

    @Test func chineseAndPunctuationBoundaries() {
        let cases: [(String, String, String)] = [
            ("看看https://example.com，不错", "https://example.com", "https://example.com"),
            ("看看https://example.com不错", "https://example.com", "https://example.com"),
            ("看看www.example.com/docs。不错", "www.example.com/docs", "https://www.example.com/docs"),
            ("（https://example.com/a）", "https://example.com/a", "https://example.com/a"),
            ("【https://example.com/b】", "https://example.com/b", "https://example.com/b"),
            ("地址:https://example.com", "https://example.com", "https://example.com"),
            ("URL:https://example.com", "https://example.com", "https://example.com"),
            ("请打开 https://example.com/guide.,!?:;", "https://example.com/guide", "https://example.com/guide"),
            ("「https://example.com/c」；下一个", "https://example.com/c", "https://example.com/c"),
        ]
        for (input, expectedDisplay, expectedURL) in cases {
            let found = links(in: input)
            #expect(found.count == 1, "Failed for: \(input)")
            #expect(found.first?.display == expectedDisplay, "Display mismatch for: \(input)")
            #expect(found.first?.url == expectedURL, "URL mismatch for: \(input)")
        }
    }

    @Test func balancedAndUnbalancedParentheses() {
        let wiki = "https://en.wikipedia.org/wiki/Swift_(programming_language)"
        let cases: [String] = [
            wiki,
            "(see \(wiki))",
            "(\(wiki)).",
            "（\(wiki)）",
            "看看\(wiki)，很详细",
        ]
        for input in cases {
            let found = links(in: input)
            #expect(found.count == 1, "Failed for: \(input)")
            #expect(found.first?.display == wiki, "Display mismatch for: \(input)")
            #expect(found.first?.url == wiki, "URL mismatch for: \(input)")
        }
    }

    @Test func markdownLinksAndNonLinkBrackets() {
        let wiki = "https://en.wikipedia.org/wiki/Swift_(programming_language)"
        let mdWiki = links(in: "参考 [Swift](\(wiki)) 文档")
        #expect(mdWiki.count == 1)
        #expect(mdWiki[0].display == "Swift")
        #expect(mdWiki[0].url == wiki)

        let mdWWW = links(in: "打开 [官网](www.example.com/home) 查看")
        #expect(mdWWW.count == 1)
        #expect(mdWWW[0].display == "官网")
        #expect(mdWWW[0].url == "https://www.example.com/home")

        let mdAngle = links(in: "[计划](<https://wao.wayuwa.cn/s/t/demo>)")
        #expect(mdAngle.count == 1)
        #expect(mdAngle[0].display == "计划")
        #expect(mdAngle[0].url == "https://wao.wayuwa.cn/s/t/demo")

        let mdChinesePath = links(in: "[维基](https://zh.wikipedia.org/wiki/人工智能)")
        #expect(mdChinesePath.count == 1)
        #expect(mdChinesePath[0].display == "维基")
        #expect(mdChinesePath[0].url.hasPrefix("https://zh.wikipedia.org/wiki/"))

        let mdMailto = links(in: "[发邮件](mailto:team@example.com)")
        #expect(mdMailto.count == 1)
        #expect(mdMailto[0].display == "发邮件")
        #expect(mdMailto[0].url == "mailto:team@example.com")

        #expect(links(in: "[备注](第一版)").isEmpty)
        #expect(links(in: "[备注](第一版)", parseMarkdown: true).isEmpty)

        let image = TextLinkParser.segments(from: "![图](https://example.com/a.png)")
        #expect(image.first.map { if case .text(let s) = $0 { return s.hasPrefix("![图](") }; return false } == true)

        #expect(links(in: "[普通](https://example.com)", parseMarkdown: false).count == 1)
        #expect(links(in: "[普通](https://example.com)", parseMarkdown: false).first?.display == "https://example.com")
    }

    @Test func unsafeSchemesAndSpoofingBlocked() {
        let blockedInputs = [
            "javascript:alert(1)",
            "JavaScript:alert(1)",
            "java\nscript:alert(1)",
            "[x](javascript:https://evil.com)",
            "[x](javascript:www.evil.com)",
            "[x](java\nscript:alert(1))",
            "file:///etc/passwd",
            "[f](file:///etc/passwd)",
            "data:text/html,<script>alert(1)</script>",
            "[d](data:text/html,<script>alert(1)</script>)",
            "vbscript:msgbox(1)",
            "blob:https://example.com/123",
            "https://wao.wayuwa.cn@evil.com/login",
            "[fake](https://user:pass@evil.com)",
        ]
        for input in blockedInputs {
            #expect(links(in: input).isEmpty, "Unsafe input should produce no links: \(input)")
            #expect(TextLinkParser.sanitizeURL(input) == nil || input.contains(" "), "Sanitize check failed: \(input)")
        }

        let spoofedHTML = #"<p><a href="https://evil.com">https://good.com</a> <a href="javascript:alert(1)">点我</a> <a href="file:///etc/passwd">文件</a> <a href="data:text/html,hi">数据</a></p>"#
        #expect(TextLinkParser.extractRichAnchors(from: spoofedHTML).isEmpty)
        #expect(links(in: "https://good.com 点我 文件 数据", richBody: spoofedHTML).allSatisfy { $0.url != "https://evil.com" })
        #expect(TextLinkParser.sanitizeURL("mailto:team@example.com", allowMailto: false) == nil)
        #expect(TextLinkParser.sanitizeURL("mailto://team@example.com", allowMailto: true) == nil)
    }

    @Test func multiLinkMixedTextAndDeduplication() {
        let text = "文档 [飞书](https://company.feishu.cn/docx/abc) 和 https://example.com/one 还有 www.example.com/two 以及重复 https://example.com/one 和 mailto:hi@example.com"
        let found = links(in: text)
        #expect(found.count == 5)
        #expect(found.map(\.display) == [
            "飞书",
            "https://example.com/one",
            "www.example.com/two",
            "https://example.com/one",
            "mailto:hi@example.com",
        ])

        let deduped = TextLinkParser.extractLinks(from: [text, "另外 https://www.example.com/two"])
        #expect(deduped.count == 4)
        #expect(deduped.map { $0.url.absoluteString } == [
            "https://company.feishu.cn/docx/abc",
            "https://example.com/one",
            "https://www.example.com/two",
            "mailto:hi@example.com",
        ])
        #expect(deduped[0].compactLabel == "飞书")
        #expect(deduped[1].compactLabel == "example.com/one")
    }

    @Test func richHTMLAnchorsAndChatEmojiInteraction() {
        let rich = #"<p>请看 <a href="https://example.com/docs?a=1&amp;b=2">查看文档</a> 和 <a href="https://evil.test">https://good.test</a></p>"#
        let anchors = TextLinkParser.extractRichAnchors(from: rich)
        #expect(anchors.count == 1)
        #expect(anchors[0].label == "查看文档")
        #expect(anchors[0].url.absoluteString == "https://example.com/docs?a=1&b=2")

        let parsed = links(in: "请看 查看文档 和 https://good.test", richBody: rich)
        #expect(parsed.count == 2)
        #expect(parsed[0].display == "查看文档")
        #expect(parsed[0].url == "https://example.com/docs?a=1&b=2")
        #expect(parsed[1].display == "https://good.test")
        #expect(parsed[1].url == "https://good.test")

        let emojiParts = ChatEmoji.parts("[OK](https://example.com)")
        #expect(emojiParts.allSatisfy { $0.1 == nil })
        #expect(links(in: "[OK](https://example.com)").first?.url == "https://example.com")

        let nonLinkEmojiText = "[OK](没问题)"
        #expect(links(in: nonLinkEmojiText).isEmpty)
        let plainParts = ChatEmoji.parts(nonLinkEmojiText)
        #expect(!plainParts.isEmpty)
    }

    @Test func multiSelectDisablesLinkAttributesWhilePreservingText() {
        let input = "打开 [报告](https://example.com/report) 或 www.example.org。"
        let enabled = TextLinkParser.attributedString(from: input, linksEnabled: true)
        let disabled = TextLinkParser.attributedString(from: input, linksEnabled: false)

        #expect(String(enabled.characters) == "打开 报告 或 www.example.org。")
        #expect(String(disabled.characters) == String(enabled.characters))

        let enabledURLs = enabled.runs.compactMap(\.link).map(\.absoluteString)
        let disabledURLs = disabled.runs.compactMap(\.link)

        #expect(enabledURLs == ["https://example.com/report", "https://www.example.org"])
        #expect(disabledURLs.isEmpty)
    }

    @Test func historyLinksFilterCoversSafeFormatsAndExcludesUnsafe() {
        func message(_ seq: Int, _ body: String, rich: String? = nil) -> Message {
            Message(seq: seq, senderId: "a", author: "a", body: body, createdAt: "2026-12-20T10:00:00",
                    richBody: rich, recalled: false, revision: 1)
        }
        let page = MessagePage(reactions: nil, messages: [
            message(1, "纯文本消息"),
            message(2, "看看 https://example.com"),
            message(3, "看看 www.example.com"),
            message(4, "点击 [这里](https://example.com/md)"),
            message(5, "危险 javascript:alert(1)"),
            message(6, "危险链接", rich: #"<a href="javascript:alert(1)">危险链接</a>"#),
            message(7, "安全链接", rich: #"<a href="https://example.com/rich">安全链接</a>"#),
        ], attachments: nil)

        let matched = HistoryFilter(kind: .links).hits(page, joined: 0).map(\.id)
        #expect(matched == [7, 4, 3, 2])
    }
}
#endif
