import Foundation
#if os(iOS)
import UIKit
#endif

// MARK: - Semantic Font Size & High-Contrast Light-Mode Colors (chat-richtext-md-v1)

enum ChatSemanticFontSize: String, CaseIterable, Equatable, Hashable, Sendable {
    case sm
    case md
    case lg

    init?(attributeValue: String?) {
        guard let raw = attributeValue?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              let matched = Self(rawValue: raw) else {
            return nil
        }
        self = matched
    }

    func pointSize(base: Double = 17.0) -> Double {
        switch self {
        case .sm:
            return max(12.5, (base * 0.82).rounded())
        case .md:
            return base
        case .lg:
            return (base * 1.24).rounded()
        }
    }
}

enum ChatSemanticColor: String, CaseIterable, Equatable, Hashable, Sendable {
    case gray
    case red
    case orange
    case green
    case blue
    case purple

    init?(attributeValue: String?) {
        guard let raw = attributeValue?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              let matched = Self(rawValue: raw) else {
            return nil
        }
        self = matched
    }

    /// Light-mode high-contrast sRGB (0...255) values verified >= 4.5:1 on both
    /// white incoming bubbles (#FFFFFF) and tinted outgoing bubbles (#DEE1F3).
    var sRGB255: (r: Int, g: Int, b: Int) {
        switch self {
        case .gray:   return (87, 96, 106)    // #57606A (white 6.39:1, outgoing 4.92:1)
        case .red:    return (194, 29, 29)    // #C21D1D (white 6.02:1, outgoing 4.64:1)
        case .orange: return (158, 69, 0)     // #9E4500 (white 6.35:1, outgoing 4.89:1)
        case .green:  return (14, 110, 60)    // #0E6E3C (white 6.34:1, outgoing 4.88:1)
        case .blue:   return (29, 78, 216)    // #1D4ED8 (white 6.70:1, outgoing 5.16:1)
        case .purple: return (118, 42, 189)   // #762ABD (white 7.40:1, outgoing 5.70:1)
        }
    }

    var hexString: String {
        let c = sRGB255
        return String(format: "#%02X%02X%02X", c.r, c.g, c.b)
    }

    func contrastRatio(against background: (r: Int, g: Int, b: Int) = (255, 255, 255)) -> Double {
        Self.wcagContrastRatio(foreground: sRGB255, background: background)
    }

    static func wcagContrastRatio(
        foreground: (r: Int, g: Int, b: Int),
        background: (r: Int, g: Int, b: Int)
    ) -> Double {
        func linearize(_ channel: Int) -> Double {
            let c = Double(channel) / 255.0
            return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
        }
        func luminance(_ rgb: (r: Int, g: Int, b: Int)) -> Double {
            0.2126 * linearize(rgb.r) + 0.7152 * linearize(rgb.g) + 0.0722 * linearize(rgb.b)
        }
        let l1 = luminance(foreground)
        let l2 = luminance(background)
        return (max(l1, l2) + 0.05) / (min(l1, l2) + 0.05)
    }

    #if os(iOS)
    var uiColor: UIColor {
        let c = sRGB255
        return UIColor(
            red: CGFloat(c.r) / 255.0,
            green: CGFloat(c.g) / 255.0,
            blue: CGFloat(c.b) / 255.0,
            alpha: 1.0
        )
    }
    #endif
}

// MARK: - Formatted Document AST

struct ChatInlineStyle: Equatable, Hashable, Sendable {
    var bold: Bool = false
    var italic: Bool = false
    var underline: Bool = false
    var strikethrough: Bool = false
    var code: Bool = false
    var fontSize: ChatSemanticFontSize? = nil
    var color: ChatSemanticColor? = nil
}

enum ChatFormattedInline: Equatable, Hashable, Sendable {
    case text(String, ChatInlineStyle)
    case lineBreak
    case emoji(key: String, label: String, fallbackText: String)
    case link(display: String, url: URL, style: ChatInlineStyle)
    case imageBadge(idx: Int, number: Int, fileName: String)
}

enum ChatFormattedBlock: Equatable, Hashable, Sendable {
    case heading(level: Int, inlines: [ChatFormattedInline])
    case paragraph([ChatFormattedInline])
    case unorderedListItem(inlines: [ChatFormattedInline], checked: Bool?)
    case orderedListItem(number: Int, inlines: [ChatFormattedInline])
    case blockquote([ChatFormattedInline])
    case codeBlock(language: String?, code: String)
    case horizontalRule
}

enum ChatContentKind: Equatable, Sendable {
    case plain
    case markdown
    case richHTML
}

struct ChatFormattedDocument: Equatable, Sendable {
    let kind: ChatContentKind
    let blocks: [ChatFormattedBlock]
}

// MARK: - Strict Anti-False-Positive Markdown Detector (aligned with markdownPaste.ts)

enum ChatMarkdownDetector {
    private static let headingRegex = try! NSRegularExpression(pattern: #"^ {0,3}#{1,6}[ \t]+\S"#)
    private static let taskRegex = try! NSRegularExpression(pattern: #"^ {0,6}[-*+][ \t]+\[[ xX]\][ \t]+\S"#)
    private static let bulletRegex = try! NSRegularExpression(pattern: #"^ {0,6}[-*+][ \t]+\S"#)
    private static let orderedRegex = try! NSRegularExpression(pattern: #"^ {0,6}\d{1,3}[.)][ \t]+\S"#)
    private static let quoteRegex = try! NSRegularExpression(pattern: #"^ {0,3}>[ \t]?\S"#)
    private static let fenceRegex = try! NSRegularExpression(pattern: #"^ {0,3}(`{3,}|~{3,})"#)
    private static let ruleRegex = try! NSRegularExpression(pattern: #"^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$"#)
    private static let tableRowRegex = try! NSRegularExpression(pattern: #"^ {0,3}\|?.*\S.*\|.*$"#)
    private static let tableSeparatorRegex = try! NSRegularExpression(
        pattern: #"^ {0,3}\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$"#
    )
    // ASCII [A-Za-z0-9_] instead of \w because ICU \w matches CJK characters.
    private static let boldRegex = try! NSRegularExpression(
        pattern: #"(?:^|[^*A-Za-z0-9_])\*\*(?:[^*\s]|[^*\s][^*\n]{0,198}?[^*\s])\*\*(?!\*)"#
    )
    private static let linkRegex = try! NSRegularExpression(
        pattern: #"\[[^\]\n]{1,200}\]\((?:https?:\/\/|\/)[^)\s]{1,2000}\)"#
    )

    static func singleHttpUrl(_ text: String) -> URL? {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty,
              value.count <= 2048,
              !value.contains(where: { $0.isWhitespace || $0.isNewline }) else {
            return nil
        }
        let lower = value.lowercased()
        guard lower.hasPrefix("http://") || lower.hasPrefix("https://"),
              let url = URL(string: value),
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = url.host, !host.isEmpty else {
            return nil
        }
        return url
    }

    static func looksLikeMarkdown(_ text: String) -> Bool {
        let normalized = text
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalized.isEmpty, singleHttpUrl(normalized) == nil else {
            return false
        }

        let lines = normalized.components(separatedBy: "\n")
        var strong = 0
        var bullets = 0
        var ordered = 0
        var rules = 0
        var fences = 0

        for index in lines.indices {
            let line = lines[index]
            if matches(fenceRegex, in: line) {
                fences += 1
                continue
            }
            if matches(headingRegex, in: line) || matches(taskRegex, in: line) || matches(quoteRegex, in: line) {
                strong += 1
                continue
            }
            if matches(ruleRegex, in: line) {
                rules += 1
                continue
            }
            if matches(bulletRegex, in: line) {
                bullets += 1
                continue
            }
            if matches(orderedRegex, in: line) {
                ordered += 1
                continue
            }
            if index + 1 < lines.count,
               matches(tableRowRegex, in: line),
               matches(tableSeparatorRegex, in: lines[index + 1]) {
                strong += 1
            }
        }

        if fences >= 2 { strong += 1 }
        // Single casual chat lines like "- 好的" or "1. 先这样" must not trigger Markdown.
        if bullets >= 2 || ordered >= 2 || bullets + ordered >= 3 { strong += 1 }
        if matches(boldRegex, in: normalized) || matches(linkRegex, in: normalized) { strong += 1 }
        // Standalone "---" does not trigger; horizontal rule with >= 3 lines does.
        if rules > 0 && lines.count >= 3 { strong += 1 }
        if strong > 0 && (rules > 0 || bullets > 0 || ordered > 0) { strong += 1 }
        return strong > 0
    }

    private static func matches(_ regex: NSRegularExpression, in text: String) -> Bool {
        let ns = text as NSString
        return regex.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)) != nil
    }
}

// MARK: - Whitelist HTML Sanitizer & Parser

enum ChatRichHTMLParser {
    private static let maxUTF16Length = 96_000

    static let allowedTags: Set<String> = [
        "p", "br", "span", "strong", "b", "em", "i", "u", "s",
        "h1", "h2", "h3", "ol", "ul", "li", "blockquote", "code", "pre", "hr", "a"
    ]

    private static let richFormattingTags: Set<String> = [
        "strong", "b", "em", "i", "u", "s",
        "h1", "h2", "h3", "ol", "ul", "li", "blockquote", "code", "pre", "hr"
    ]

    private static let dangerousContainerTags: Set<String> = [
        "script", "style", "iframe", "object", "embed", "svg", "math",
        "template", "noscript", "head", "textarea", "select", "option",
        "form", "audio", "video", "canvas"
    ]

    private static let voidDisallowedTags: Set<String> = [
        "img", "input", "meta", "link", "base", "source", "track", "area", "param"
    ]

    private static let attrRegex = try! NSRegularExpression(
        pattern: #"([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?"#
    )

    private static let htmlTagProbeRegex = try! NSRegularExpression(
        pattern: #"<(?:\/?[A-Za-z][A-Za-z0-9-]*\b|!--)"#
    )

    static func looksLikeHTML(_ text: String) -> Bool {
        guard text.contains("<") else { return false }
        let ns = text as NSString
        return htmlTagProbeRegex.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)) != nil
    }

    static func hasRichFormatting(_ richBody: String?) -> Bool {
        guard let html = richBody,
              !html.isEmpty,
              html.utf16.count <= maxUTF16Length,
              html.contains("<") else {
            return false
        }
        let tokens = tokenize(html)
        var i = 0
        while i < tokens.count {
            switch tokens[i] {
            case .openTag(let name, let attrs, let selfClosing):
                if dangerousContainerTags.contains(name) {
                    i = skipSubtree(tokens: tokens, from: i + 1, tagName: name, selfClosing: selfClosing)
                    continue
                }
                if voidDisallowedTags.contains(name) || !allowedTags.contains(name) {
                    i += 1
                    continue
                }
                if richFormattingTags.contains(name) {
                    return true
                }
                if ChatSemanticFontSize(attributeValue: attrs["data-chat-size"].map(ChatRichMedia.decodeHTMLEntities)) != nil {
                    return true
                }
                if ChatSemanticColor(attributeValue: attrs["data-chat-color"].map(ChatRichMedia.decodeHTMLEntities)) != nil {
                    return true
                }
                if name == "a", let rawHref = attrs["href"] {
                    let href = ChatRichMedia.decodeHTMLEntities(rawHref)
                    let (label, nextIndex) = readAnchorPlainText(tokens: tokens, from: i + 1, selfClosing: selfClosing)
                    let trimmedLabel = label.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !trimmedLabel.isEmpty,
                       let safeURL = sanitizeAnchorURL(href: href, display: trimmedLabel),
                       !isDisplaySameAsURL(trimmedLabel, url: safeURL) {
                        return true
                    }
                    i = nextIndex
                    continue
                }
                i += 1
            default:
                i += 1
            }
        }
        return false
    }

    static func parseBlocks(_ html: String) -> [ChatFormattedBlock] {
        guard !html.isEmpty, html.utf16.count <= maxUTF16Length else { return [] }
        let tokens = tokenize(html)

        enum ActiveBlockKind: Equatable {
            case none
            case paragraph
            case heading(Int)
            case unorderedItem
            case orderedItem(Int)
            case blockquote
            case codeBlock
        }

        enum ListKind {
            case unordered
            case ordered(nextNumber: Int)
        }

        var blocks: [ChatFormattedBlock] = []
        var activeKind: ActiveBlockKind = .none
        var activeInlines: [ChatFormattedInline] = []
        var codeBuffer = ""
        var listStack: [ListKind] = []
        var insideListItem = false
        var insideBlockquote = false
        var styleStack: [(tag: String, previous: ChatInlineStyle)] = []
        var currentStyle = ChatInlineStyle()

        func flushActive() {
            switch activeKind {
            case .none:
                break
            case .codeBlock:
                let cleaned = codeBuffer.replacingOccurrences(of: "\u{00A0}", with: " ")
                let trimmedEnd = cleaned.replacing(#/\n+$/#, with: "")
                if !trimmedEnd.isEmpty {
                    blocks.append(.codeBlock(language: nil, code: trimmedEnd))
                }
                codeBuffer = ""
            case .heading(let level):
                let norm = normalizeInlines(activeInlines)
                if !norm.isEmpty {
                    blocks.append(.heading(level: min(max(level, 1), 3), inlines: norm))
                }
            case .unorderedItem:
                let norm = normalizeInlines(activeInlines)
                if !norm.isEmpty {
                    blocks.append(.unorderedListItem(inlines: norm, checked: nil))
                }
            case .orderedItem(let num):
                let norm = normalizeInlines(activeInlines)
                if !norm.isEmpty {
                    blocks.append(.orderedListItem(number: num, inlines: norm))
                }
            case .blockquote:
                let norm = normalizeInlines(activeInlines)
                if !norm.isEmpty {
                    blocks.append(.blockquote(norm))
                }
            case .paragraph:
                let norm = normalizeInlines(activeInlines)
                if !norm.isEmpty {
                    blocks.append(.paragraph(norm))
                }
            }
            activeKind = .none
            activeInlines = []
        }

        func resetInlineStyles() {
            styleStack.removeAll()
            currentStyle = ChatInlineStyle()
        }

        func ensureActiveContentBlock() {
            if activeKind == .none {
                if insideBlockquote {
                    activeKind = .blockquote
                } else if insideListItem {
                    activeKind = .unorderedItem
                } else {
                    activeKind = .paragraph
                }
            }
        }

        func appendText(_ text: String) {
            guard !text.isEmpty else { return }
            if activeKind == .codeBlock {
                codeBuffer += text
                return
            }
            ensureActiveContentBlock()
            if case .text(let prev, let prevStyle)? = activeInlines.last, prevStyle == currentStyle {
                activeInlines[activeInlines.count - 1] = .text(prev + text, prevStyle)
            } else {
                activeInlines.append(.text(text, currentStyle))
            }
        }

        func appendLineBreak() {
            if activeKind == .codeBlock {
                codeBuffer += "\n"
                return
            }
            ensureActiveContentBlock()
            activeInlines.append(.lineBreak)
        }

        func hasContentInCurrentBlock() -> Bool {
            !activeInlines.isEmpty && activeInlines.contains {
                switch $0 {
                case .text(let s, _): return !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                case .lineBreak: return false
                default: return true
                }
            }
        }

        func nextListItemKind() -> ActiveBlockKind {
            guard !listStack.isEmpty else { return .unorderedItem }
            let lastIdx = listStack.count - 1
            switch listStack[lastIdx] {
            case .unordered:
                return .unorderedItem
            case .ordered(let next):
                listStack[lastIdx] = .ordered(nextNumber: next + 1)
                return .orderedItem(next)
            }
        }

        var i = 0
        while i < tokens.count {
            let token = tokens[i]
            switch token {
            case .text(let raw):
                let decoded = ChatRichMedia.decodeHTMLEntities(raw)
                appendText(decoded)
                i += 1

            case .openTag(let name, let attrs, let selfClosing):
                if dangerousContainerTags.contains(name) {
                    i = skipSubtree(tokens: tokens, from: i + 1, tagName: name, selfClosing: selfClosing)
                    continue
                }
                if voidDisallowedTags.contains(name) || !allowedTags.contains(name) {
                    i += 1
                    continue
                }

                // Inline emoji span (preserve existing WAO sprite catalog compatibility)
                if let emojiKey = attrs["data-chat-emoji"].map(ChatRichMedia.decodeHTMLEntities)?.trimmingCharacters(in: .whitespacesAndNewlines),
                   !emojiKey.isEmpty, activeKind != .codeBlock {
                    let aria = attrs["aria-label"].map(ChatRichMedia.decodeHTMLEntities)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                    let (inner, nextIdx) = readRawTextSubtree(tokens: tokens, from: i + 1, tagName: name, selfClosing: selfClosing)
                    let cleanedInner = inner.trimmingCharacters(in: .whitespacesAndNewlines)
                    let strippedLabel = cleanedInner.replacing(#/^\[|\]$/#, with: "")
                    let label = !aria.isEmpty ? aria : strippedLabel
                    let fallback = !cleanedInner.isEmpty ? cleanedInner : (label.isEmpty ? "" : "[\(label)]")
                    ensureActiveContentBlock()
                    activeInlines.append(.emoji(key: emojiKey, label: label, fallbackText: fallback))
                    i = nextIdx
                    continue
                }

                // Inline attachment placeholder span: skip fallback text inside tag.
                if attrs["data-chat-attachment"] != nil || attrs["data-chat-attachment-key"] != nil {
                    i = skipSubtree(tokens: tokens, from: i + 1, tagName: name, selfClosing: selfClosing)
                    continue
                }

                switch name {
                case "br":
                    appendLineBreak()
                    i += 1

                case "hr":
                    flushActive()
                    resetInlineStyles()
                    blocks.append(.horizontalRule)
                    i += 1

                case "h1", "h2", "h3":
                    flushActive()
                    resetInlineStyles()
                    let level = Int(name.dropFirst()) ?? 1
                    activeKind = .heading(level)
                    i += 1

                case "ul":
                    flushActive()
                    resetInlineStyles()
                    listStack.append(.unordered)
                    i += 1

                case "ol":
                    flushActive()
                    resetInlineStyles()
                    listStack.append(.ordered(nextNumber: 1))
                    i += 1

                case "li":
                    flushActive()
                    resetInlineStyles()
                    insideListItem = true
                    activeKind = nextListItemKind()
                    i += 1

                case "blockquote":
                    flushActive()
                    resetInlineStyles()
                    insideBlockquote = true
                    activeKind = .blockquote
                    i += 1

                case "pre":
                    flushActive()
                    resetInlineStyles()
                    activeKind = .codeBlock
                    codeBuffer = ""
                    i += 1

                case "p":
                    if activeKind == .codeBlock {
                        if !codeBuffer.isEmpty && !codeBuffer.hasSuffix("\n") {
                            codeBuffer += "\n"
                        }
                    } else if insideListItem || insideBlockquote {
                        if hasContentInCurrentBlock() {
                            appendLineBreak()
                        }
                    } else {
                        flushActive()
                        resetInlineStyles()
                        activeKind = .paragraph
                    }
                    i += 1

                case "a":
                    if activeKind == .codeBlock {
                        i += 1
                        continue
                    }
                    let rawHref = attrs["href"].map(ChatRichMedia.decodeHTMLEntities) ?? ""
                    let (innerInlines, nextIdx) = readAnchorInlines(
                        tokens: tokens,
                        from: i + 1,
                        selfClosing: selfClosing,
                        baseStyle: currentStyle
                    )
                    let display = innerInlines.map { inline -> String in
                        switch inline {
                        case .text(let s, _): return s
                        case .lineBreak: return "\n"
                        case .emoji(_, let label, let fb): return label.isEmpty ? fb : "[\(label)]"
                        case .link(let d, _, _): return d
                        case .imageBadge(_, let n, _): return "[图片 #\(n)]"
                        }
                    }.joined()
                    let trimmedDisplay = display.trimmingCharacters(in: .whitespacesAndNewlines)
                    ensureActiveContentBlock()
                    if !trimmedDisplay.isEmpty,
                       let safeURL = sanitizeAnchorURL(href: rawHref, display: trimmedDisplay) {
                        var linkStyle = currentStyle
                        // Inherit explicit nested style on first text node inside <a> if any.
                        if case .text(_, let firstStyle)? = innerInlines.first {
                            linkStyle.bold = linkStyle.bold || firstStyle.bold
                            linkStyle.italic = linkStyle.italic || firstStyle.italic
                            linkStyle.underline = linkStyle.underline || firstStyle.underline
                            linkStyle.strikethrough = linkStyle.strikethrough || firstStyle.strikethrough
                            if linkStyle.fontSize == nil { linkStyle.fontSize = firstStyle.fontSize }
                            if linkStyle.color == nil { linkStyle.color = firstStyle.color }
                        }
                        activeInlines.append(.link(display: display, url: safeURL, style: linkStyle))
                    } else {
                        activeInlines.append(contentsOf: innerInlines)
                    }
                    i = nextIdx

                case "strong", "b", "em", "i", "u", "s", "code", "span":
                    if activeKind == .codeBlock {
                        i += 1
                        continue
                    }
                    if !selfClosing {
                        styleStack.append((tag: name, previous: currentStyle))
                        applyInlineTag(name: name, attrs: attrs, to: &currentStyle)
                    }
                    i += 1

                default:
                    i += 1
                }

            case .closeTag(let name):
                if dangerousContainerTags.contains(name) || voidDisallowedTags.contains(name) || !allowedTags.contains(name) {
                    i += 1
                    continue
                }
                switch name {
                case "h1", "h2", "h3":
                    flushActive()
                    resetInlineStyles()
                case "p":
                    if activeKind == .codeBlock {
                        if !codeBuffer.hasSuffix("\n") { codeBuffer += "\n" }
                    } else if !insideListItem && !insideBlockquote {
                        flushActive()
                        resetInlineStyles()
                    }
                case "li":
                    flushActive()
                    resetInlineStyles()
                    insideListItem = false
                case "ul", "ol":
                    flushActive()
                    resetInlineStyles()
                    if !listStack.isEmpty { listStack.removeLast() }
                    insideListItem = false
                case "blockquote":
                    flushActive()
                    resetInlineStyles()
                    insideBlockquote = false
                case "pre":
                    if activeKind == .codeBlock {
                        flushActive()
                    }
                    resetInlineStyles()
                case "strong", "b", "em", "i", "u", "s", "code", "span":
                    if activeKind != .codeBlock,
                       let matchIdx = styleStack.lastIndex(where: { $0.tag == name }) {
                        currentStyle = styleStack[matchIdx].previous
                        styleStack.removeSubrange(matchIdx...)
                    }
                default:
                    break
                }
                i += 1
            }
        }
        flushActive()
        return blocks
    }

    private static func applyInlineTag(name: String, attrs: [String: String], to style: inout ChatInlineStyle) {
        switch name {
        case "strong", "b": style.bold = true
        case "em", "i": style.italic = true
        case "u": style.underline = true
        case "s": style.strikethrough = true
        case "code": style.code = true
        default: break
        }
        // Strictly ignore inline style="", on* handlers, class, id, src, etc.
        if let sizeVal = attrs["data-chat-size"].map(ChatRichMedia.decodeHTMLEntities),
           let parsedSize = ChatSemanticFontSize(attributeValue: sizeVal) {
            style.fontSize = parsedSize
        }
        if let colorVal = attrs["data-chat-color"].map(ChatRichMedia.decodeHTMLEntities),
           let parsedColor = ChatSemanticColor(attributeValue: colorVal) {
            style.color = parsedColor
        }
    }

    private static func sanitizeAnchorURL(href: String, display: String) -> URL? {
        guard let url = TextLinkParser.sanitizeURL(href, allowMailto: true) else { return nil }
        let lowerDisplay = display.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if lowerDisplay.hasPrefix("http://") || lowerDisplay.hasPrefix("https://") || lowerDisplay.hasPrefix("www.") {
            guard let displayURL = TextLinkParser.sanitizeURL(display, allowMailto: false),
                  displayURL.absoluteString == url.absoluteString else {
                return nil
            }
        }
        return url
    }

    private static func isDisplaySameAsURL(_ display: String, url: URL) -> Bool {
        if display.caseInsensitiveCompare(url.absoluteString) == .orderedSame { return true }
        if let normalized = TextLinkParser.sanitizeURL(display, allowMailto: true),
           normalized.absoluteString == url.absoluteString {
            return true
        }
        return false
    }

    private static func normalizeInlines(_ raw: [ChatFormattedInline]) -> [ChatFormattedInline] {
        var merged: [ChatFormattedInline] = []
        for item in raw {
            switch item {
            case .text(let s, let style):
                guard !s.isEmpty else { continue }
                if case .text(let prev, let prevStyle)? = merged.last, prevStyle == style {
                    merged[merged.count - 1] = .text(prev + s, prevStyle)
                } else {
                    merged.append(.text(s, style))
                }
            default:
                merged.append(item)
            }
        }
        while let first = merged.first {
            if case .lineBreak = first {
                merged.removeFirst()
            } else if case .text(let s, let style) = first {
                let trimmed = s.replacing(#/^[ \t\r\n]+/#, with: "")
                if trimmed.isEmpty {
                    merged.removeFirst()
                } else {
                    merged[0] = .text(trimmed, style)
                    break
                }
            } else {
                break
            }
        }
        while let last = merged.last {
            if case .lineBreak = last {
                merged.removeLast()
            } else if case .text(let s, let style) = last {
                let trimmed = s.replacing(#/[ \t\r\n]+$/#, with: "")
                if trimmed.isEmpty {
                    merged.removeLast()
                } else {
                    merged[merged.count - 1] = .text(trimmed, style)
                    break
                }
            } else {
                break
            }
        }
        return merged
    }

    // MARK: - Tokenizer

    private enum HTMLToken {
        case text(String)
        case openTag(name: String, attrs: [String: String], selfClosing: Bool)
        case closeTag(name: String)
    }

    private static func tokenize(_ html: String) -> [HTMLToken] {
        var tokens: [HTMLToken] = []
        var cursor = html.startIndex

        while cursor < html.endIndex {
            guard let lt = html[cursor...].firstIndex(of: "<") else {
                let tail = String(html[cursor...])
                if !tail.isEmpty { tokens.append(.text(tail)) }
                break
            }
            if lt > cursor {
                tokens.append(.text(String(html[cursor..<lt])))
            }
            let afterLT = html.index(after: lt)
            guard afterLT < html.endIndex else {
                tokens.append(.text("<"))
                break
            }
            if html[afterLT...].hasPrefix("!--"),
               let commentEnd = html[afterLT...].range(of: "-->") {
                cursor = commentEnd.upperBound
                continue
            }
            let first = html[afterLT]
            let isClosing = first == "/"
            let nameIdx = isClosing ? html.index(after: afterLT) : afterLT
            guard nameIdx < html.endIndex, html[nameIdx].isASCII && html[nameIdx].isLetter else {
                tokens.append(.text("<"))
                cursor = afterLT
                continue
            }
            guard let gt = findTagClose(in: html, from: afterLT) else {
                tokens.append(.text(String(html[lt...])))
                break
            }
            let inside = String(html[afterLT..<gt])
            if isClosing {
                let name = String(inside.dropFirst())
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                    .split(whereSeparator: \.isWhitespace)
                    .first
                    .map { String($0).lowercased() } ?? ""
                if !name.isEmpty {
                    tokens.append(.closeTag(name: name))
                }
            } else {
                let trimmed = inside.trimmingCharacters(in: .whitespacesAndNewlines)
                let selfClosing = trimmed.hasSuffix("/")
                let body = selfClosing ? String(trimmed.dropLast()).trimmingCharacters(in: .whitespacesAndNewlines) : trimmed
                let splitIdx = body.firstIndex(where: \.isWhitespace) ?? body.endIndex
                let name = String(body[..<splitIdx]).lowercased()
                let attrRaw = splitIdx < body.endIndex ? String(body[splitIdx...]) : ""
                let attrs = parseAttributes(attrRaw)
                tokens.append(.openTag(name: name, attrs: attrs, selfClosing: selfClosing))
            }
            cursor = html.index(after: gt)
        }
        return tokens
    }

    private static func findTagClose(in html: String, from start: String.Index) -> String.Index? {
        var idx = start
        var quote: Character?
        while idx < html.endIndex {
            let ch = html[idx]
            if let q = quote {
                if ch == q { quote = nil }
            } else if ch == "\"" || ch == "'" {
                quote = ch
            } else if ch == ">" {
                return idx
            }
            idx = html.index(after: idx)
        }
        return nil
    }

    private static func parseAttributes(_ raw: String) -> [String: String] {
        guard !raw.isEmpty else { return [:] }
        var attrs: [String: String] = [:]
        let ns = raw as NSString
        for match in attrRegex.matches(in: raw, range: NSRange(location: 0, length: ns.length)) {
            let key = ns.substring(with: match.range(at: 1)).lowercased()
            let val: String
            if match.range(at: 2).location != NSNotFound {
                val = ns.substring(with: match.range(at: 2))
            } else if match.range(at: 3).location != NSNotFound {
                val = ns.substring(with: match.range(at: 3))
            } else if match.range(at: 4).location != NSNotFound {
                val = ns.substring(with: match.range(at: 4))
            } else {
                val = ""
            }
            if attrs[key] == nil {
                attrs[key] = val
            }
        }
        return attrs
    }

    private static func skipSubtree(tokens: [HTMLToken], from start: Int, tagName: String, selfClosing: Bool) -> Int {
        guard !selfClosing else { return start }
        var i = start
        var depth = 1
        while i < tokens.count && depth > 0 {
            switch tokens[i] {
            case .openTag(let nested, _, let nestedSelf) where nested == tagName && !nestedSelf:
                depth += 1
            case .closeTag(let closed) where closed == tagName:
                depth -= 1
            default:
                break
            }
            i += 1
        }
        return i
    }

    private static func readRawTextSubtree(tokens: [HTMLToken], from start: Int, tagName: String, selfClosing: Bool) -> (String, Int) {
        guard !selfClosing else { return ("", start) }
        var text = ""
        var i = start
        var depth = 1
        while i < tokens.count && depth > 0 {
            switch tokens[i] {
            case .text(let s) where depth == 1:
                text += ChatRichMedia.decodeHTMLEntities(s)
            case .openTag(let nested, _, let nestedSelf) where nested == tagName && !nestedSelf:
                depth += 1
            case .closeTag(let closed) where closed == tagName:
                depth -= 1
            default:
                break
            }
            i += 1
        }
        return (text, i)
    }

    private static func readAnchorPlainText(tokens: [HTMLToken], from start: Int, selfClosing: Bool) -> (String, Int) {
        guard !selfClosing else { return ("", start) }
        var text = ""
        var i = start
        while i < tokens.count {
            switch tokens[i] {
            case .closeTag(let closed) where closed == "a":
                return (text, i + 1)
            case .text(let s):
                text += ChatRichMedia.decodeHTMLEntities(s)
                i += 1
            case .openTag(let nested, _, let nestedSelf):
                if dangerousContainerTags.contains(nested) {
                    i = skipSubtree(tokens: tokens, from: i + 1, tagName: nested, selfClosing: nestedSelf)
                } else if nested == "br" {
                    text += " "
                    i += 1
                } else {
                    i += 1
                }
            case .closeTag:
                i += 1
            }
        }
        return (text, i)
    }

    private static func readAnchorInlines(
        tokens: [HTMLToken],
        from start: Int,
        selfClosing: Bool,
        baseStyle: ChatInlineStyle
    ) -> ([ChatFormattedInline], Int) {
        guard !selfClosing else { return ([], start) }
        var result: [ChatFormattedInline] = []
        var stack: [(tag: String, previous: ChatInlineStyle)] = []
        var style = baseStyle
        var i = start

        while i < tokens.count {
            switch tokens[i] {
            case .closeTag(let closed) where closed == "a":
                return (result, i + 1)
            case .text(let s):
                let decoded = ChatRichMedia.decodeHTMLEntities(s)
                if !decoded.isEmpty {
                    result.append(.text(decoded, style))
                }
                i += 1
            case .openTag(let nested, let attrs, let nestedSelf):
                if dangerousContainerTags.contains(nested) {
                    i = skipSubtree(tokens: tokens, from: i + 1, tagName: nested, selfClosing: nestedSelf)
                } else if attrs["data-chat-attachment"] != nil || attrs["data-chat-attachment-key"] != nil {
                    i = skipSubtree(tokens: tokens, from: i + 1, tagName: nested, selfClosing: nestedSelf)
                } else if nested == "br" {
                    result.append(.lineBreak)
                    i += 1
                } else if allowedTags.contains(nested), !nestedSelf {
                    stack.append((tag: nested, previous: style))
                    applyInlineTag(name: nested, attrs: attrs, to: &style)
                    i += 1
                } else {
                    i += 1
                }
            case .closeTag(let closed):
                if let matchIdx = stack.lastIndex(where: { $0.tag == closed }) {
                    style = stack[matchIdx].previous
                    stack.removeSubrange(matchIdx...)
                }
                i += 1
            }
        }
        return (result, i)
    }
}

// MARK: - Strict Markdown Block & Inline Parser

enum ChatMarkdownParser {
    private static let fenceOpenRegex = try! NSRegularExpression(pattern: #"^ {0,3}(`{3,}|~{3,})[ \t]*([A-Za-z0-9_+-]*)[ \t]*$"#)
    private static let headingRegex = try! NSRegularExpression(pattern: #"^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$"#)
    private static let ruleRegex = try! NSRegularExpression(pattern: #"^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$"#)
    private static let taskRegex = try! NSRegularExpression(pattern: #"^ {0,6}[-*+][ \t]+\[([ xX])\][ \t]+(.+)$"#)
    private static let bulletRegex = try! NSRegularExpression(pattern: #"^ {0,6}[-*+][ \t]+(.+)$"#)
    private static let orderedRegex = try! NSRegularExpression(pattern: #"^ {0,6}(\d{1,3})[.)][ \t]+(.+)$"#)
    private static let quoteRegex = try! NSRegularExpression(pattern: #"^ {0,3}>[ \t]?(.*)$"#)

    static func parseBlocks(_ markdown: String) -> [ChatFormattedBlock] {
        let normalized = markdown
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        let lines = normalized.components(separatedBy: "\n")
        var blocks: [ChatFormattedBlock] = []
        var i = 0

        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty {
                i += 1
                continue
            }

            // Fenced code block
            if let open = capture(fenceOpenRegex, in: line) {
                let marker = open[1]
                let fenceChar = marker.first ?? "`"
                let minLen = marker.count
                let lang = open[2].isEmpty ? nil : open[2]
                var codeLines: [String] = []
                i += 1
                while i < lines.count {
                    let candidate = lines[i].trimmingCharacters(in: .whitespaces)
                    if candidate.count >= minLen,
                       candidate.allSatisfy({ $0 == fenceChar }) {
                        i += 1
                        break
                    }
                    codeLines.append(lines[i])
                    i += 1
                }
                blocks.append(.codeBlock(language: lang, code: codeLines.joined(separator: "\n")))
                continue
            }

            // Heading
            if let head = capture(headingRegex, in: line) {
                let level = min(max(head[1].count, 1), 3)
                blocks.append(.heading(level: level, inlines: parseInlines(head[2])))
                i += 1
                continue
            }

            // Horizontal rule
            if matches(ruleRegex, in: line) {
                blocks.append(.horizontalRule)
                i += 1
                continue
            }

            // Blockquote (merge consecutive > lines)
            if matches(quoteRegex, in: line) {
                var quoteLines: [String] = []
                while i < lines.count, let q = capture(quoteRegex, in: lines[i]) {
                    quoteLines.append(q[1])
                    i += 1
                }
                var inlines: [ChatFormattedInline] = []
                for (idx, qLine) in quoteLines.enumerated() {
                    if idx > 0 { inlines.append(.lineBreak) }
                    inlines.append(contentsOf: parseInlines(qLine))
                }
                blocks.append(.blockquote(inlines))
                continue
            }

            // Task list item
            if let task = capture(taskRegex, in: line) {
                let checked = task[1].lowercased() == "x"
                blocks.append(.unorderedListItem(inlines: parseInlines(task[2]), checked: checked))
                i += 1
                continue
            }

            // Unordered list item
            if let bullet = capture(bulletRegex, in: line) {
                blocks.append(.unorderedListItem(inlines: parseInlines(bullet[1]), checked: nil))
                i += 1
                continue
            }

            // Ordered list item
            if let ordered = capture(orderedRegex, in: line), let number = Int(ordered[1]) {
                blocks.append(.orderedListItem(number: number, inlines: parseInlines(ordered[2])))
                i += 1
                continue
            }

            // Paragraph (group consecutive plain lines)
            var paraLines: [String] = []
            while i < lines.count {
                let current = lines[i]
                if current.trimmingCharacters(in: .whitespaces).isEmpty || isBlockStart(current) {
                    break
                }
                paraLines.append(current)
                i += 1
            }
            var inlines: [ChatFormattedInline] = []
            for (idx, pLine) in paraLines.enumerated() {
                if idx > 0 { inlines.append(.lineBreak) }
                inlines.append(contentsOf: parseInlines(pLine))
            }
            if !inlines.isEmpty {
                blocks.append(.paragraph(inlines))
            }
        }
        return blocks
    }

    private static func isBlockStart(_ line: String) -> Bool {
        matches(fenceOpenRegex, in: line)
            || matches(headingRegex, in: line)
            || matches(ruleRegex, in: line)
            || matches(quoteRegex, in: line)
            || matches(taskRegex, in: line)
            || matches(bulletRegex, in: line)
            || matches(orderedRegex, in: line)
    }

    static func parseInlines(_ text: String, baseStyle: ChatInlineStyle = ChatInlineStyle()) -> [ChatFormattedInline] {
        var result: [ChatFormattedInline] = []
        var buffer = ""
        var idx = text.startIndex

        func flushBuffer() {
            guard !buffer.isEmpty else { return }
            if baseStyle.code {
                appendText(&result, buffer, style: baseStyle)
            } else {
                // Keep custom emoji tokens intact on non-code text spans.
                let emojiParts = ChatEmoji.parts(buffer)
                for part in emojiParts {
                    if let emoji = part.1 {
                        result.append(.emoji(key: emoji.key, label: emoji.label, fallbackText: part.0))
                    } else {
                        appendText(&result, part.0, style: baseStyle)
                    }
                }
            }
            buffer = ""
        }

        while idx < text.endIndex {
            let ch = text[idx]

            // Backslash escape for punctuation
            if ch == "\\", let next = nextIndex(in: text, after: idx) {
                let escaped = text[next]
                if "\\`*_{}[]()#+-.!~".contains(escaped) {
                    buffer.append(escaped)
                    idx = text.index(after: next)
                    continue
                }
            }

            // Inline code span
            if ch == "`" {
                let tickStart = idx
                var tickEnd = idx
                while tickEnd < text.endIndex && text[tickEnd] == "`" {
                    tickEnd = text.index(after: tickEnd)
                }
                let tickCount = text.distance(from: tickStart, to: tickEnd)
                let delimiter = String(repeating: "`", count: tickCount)
                if let closeRange = text[tickEnd...].range(of: delimiter),
                   closeRange.lowerBound > tickEnd {
                    flushBuffer()
                    let rawCode = String(text[tickEnd..<closeRange.lowerBound])
                    let codeContent = rawCode.count >= 2 && rawCode.hasPrefix(" ") && rawCode.hasSuffix(" ")
                        ? String(rawCode.dropFirst().dropLast())
                        : rawCode
                    var codeStyle = baseStyle
                    codeStyle.code = true
                    appendText(&result, codeContent, style: codeStyle)
                    idx = closeRange.upperBound
                    continue
                }
                buffer += delimiter
                idx = tickEnd
                continue
            }

            // Markdown link [label](url)
            if ch == "[" {
                let isImageOrEscaped = idx > text.startIndex && (text[text.index(before: idx)] == "!" || text[text.index(before: idx)] == "\\")
                if !isImageOrEscaped {
                    if let md = TextLinkParser.markdownLink(in: text, startingAt: idx, allowMailto: true) {
                        flushBuffer()
                        result.append(.link(display: md.display, url: md.url, style: baseStyle))
                        idx = md.endIndex
                        continue
                    }
                    if let blockedEnd = TextLinkParser.blockedMarkdownSpanEnd(in: text, startingAt: idx) {
                        buffer += String(text[idx..<blockedEnd])
                        idx = blockedEnd
                        continue
                    }
                }
            }

            // ***bold italic***
            if text[idx...].hasPrefix("***"),
               let close = findClosingDelimiter("***", in: text, from: text.index(idx, offsetBy: 3)) {
                flushBuffer()
                var style = baseStyle
                style.bold = true
                style.italic = true
                let inner = String(text[text.index(idx, offsetBy: 3)..<close.lowerBound])
                result.append(contentsOf: parseInlines(inner, baseStyle: style))
                idx = close.upperBound
                continue
            }

            // **bold**
            if text[idx...].hasPrefix("**"),
               let close = findClosingDelimiter("**", in: text, from: text.index(idx, offsetBy: 2)) {
                flushBuffer()
                var style = baseStyle
                style.bold = true
                let inner = String(text[text.index(idx, offsetBy: 2)..<close.lowerBound])
                result.append(contentsOf: parseInlines(inner, baseStyle: style))
                idx = close.upperBound
                continue
            }

            // ~~strikethrough~~
            if text[idx...].hasPrefix("~~"),
               let close = findClosingDelimiter("~~", in: text, from: text.index(idx, offsetBy: 2)) {
                flushBuffer()
                var style = baseStyle
                style.strikethrough = true
                let inner = String(text[text.index(idx, offsetBy: 2)..<close.lowerBound])
                result.append(contentsOf: parseInlines(inner, baseStyle: style))
                idx = close.upperBound
                continue
            }

            // *italic* (single asterisk, non-whitespace inner edge, not followed by another *)
            if ch == "*",
               !text[idx...].hasPrefix("**"),
               let close = findSingleDelimiter("*", in: text, from: text.index(after: idx), requireWordBoundary: false) {
                flushBuffer()
                var style = baseStyle
                style.italic = true
                let inner = String(text[text.index(after: idx)..<close.lowerBound])
                result.append(contentsOf: parseInlines(inner, baseStyle: style))
                idx = close.upperBound
                continue
            }

            // _italic_ (ONLY with non-ASCII-alphanumeric boundaries so foo_bar_baz is never italicized!)
            if ch == "_",
               !text[idx...].hasPrefix("__"),
               isLeftBoundaryForUnderscore(in: text, at: idx),
               let close = findSingleDelimiter("_", in: text, from: text.index(after: idx), requireWordBoundary: true) {
                flushBuffer()
                var style = baseStyle
                style.italic = true
                let inner = String(text[text.index(after: idx)..<close.lowerBound])
                result.append(contentsOf: parseInlines(inner, baseStyle: style))
                idx = close.upperBound
                continue
            }

            buffer.append(ch)
            idx = text.index(after: idx)
        }
        flushBuffer()
        return result
    }

    private static func appendText(_ target: inout [ChatFormattedInline], _ text: String, style: ChatInlineStyle) {
        guard !text.isEmpty else { return }
        if case .text(let prev, let prevStyle)? = target.last, prevStyle == style {
            target[target.count - 1] = .text(prev + text, prevStyle)
        } else {
            target.append(.text(text, style))
        }
    }

    private static func nextIndex(in text: String, after idx: String.Index) -> String.Index? {
        let next = text.index(after: idx)
        return next < text.endIndex ? next : nil
    }

    private static func isASCIIIdentifierChar(_ ch: Character) -> Bool {
        guard ch.unicodeScalars.count == 1, let scalar = ch.unicodeScalars.first else { return false }
        let v = scalar.value
        return (0x30...0x39).contains(v) || (0x41...0x5A).contains(v) || (0x61...0x7A).contains(v) || v == 0x5F
    }

    private static func isLeftBoundaryForUnderscore(in text: String, at idx: String.Index) -> Bool {
        guard idx > text.startIndex else { return true }
        return !isASCIIIdentifierChar(text[text.index(before: idx)])
    }

    private static func findClosingDelimiter(_ delim: String, in text: String, from start: String.Index) -> Range<String.Index>? {
        guard start < text.endIndex, !text[start].isWhitespace else { return nil }
        var search = start
        while search < text.endIndex, let found = text[search...].range(of: delim) {
            if found.lowerBound > start {
                let prev = text[text.index(before: found.lowerBound)]
                if !prev.isWhitespace {
                    // For "**", avoid matching inside "***" if followed immediately by extra "*".
                    if delim == "**", found.upperBound < text.endIndex, text[found.upperBound] == "*" {
                        search = text.index(after: found.lowerBound)
                        continue
                    }
                    return found
                }
            }
            search = text.index(after: found.lowerBound)
        }
        return nil
    }

    private static func findSingleDelimiter(
        _ delim: Character,
        in text: String,
        from start: String.Index,
        requireWordBoundary: Bool
    ) -> Range<String.Index>? {
        guard start < text.endIndex, !text[start].isWhitespace, text[start] != delim else { return nil }
        var idx = start
        while idx < text.endIndex {
            let ch = text[idx]
            if ch == "\\" {
                let next = text.index(after: idx)
                if next < text.endIndex {
                    idx = text.index(after: next)
                    continue
                }
            }
            if ch == delim {
                let prev = text[text.index(before: idx)]
                let after = text.index(after: idx)
                let doubled = after < text.endIndex && text[after] == delim
                if !doubled && !prev.isWhitespace {
                    if requireWordBoundary {
                        let rightOK = after == text.endIndex || !isASCIIIdentifierChar(text[after])
                        if rightOK { return idx..<after }
                    } else {
                        return idx..<after
                    }
                }
                if doubled {
                    idx = text.index(after: after)
                    continue
                }
            }
            idx = text.index(after: idx)
        }
        return nil
    }

    private static func matches(_ regex: NSRegularExpression, in text: String) -> Bool {
        let ns = text as NSString
        return regex.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)) != nil
    }

    private static func capture(_ regex: NSRegularExpression, in text: String) -> [String]? {
        let ns = text as NSString
        guard let match = regex.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)) else {
            return nil
        }
        return (0..<match.numberOfRanges).map { idx in
            let range = match.range(at: idx)
            return range.location == NSNotFound ? "" : ns.substring(with: range)
        }
    }
}

// MARK: - Unified Public Facade (Parsing, Serialization, Copy Payloads, Previews)

enum ChatRichTextMarkdown {
    private static let fencedLineRegex = try! NSRegularExpression(pattern: #"^ {0,3}(?:`{3,}|~{3,})[^\n]*$"#)
    private static let ruleLineRegex = try! NSRegularExpression(pattern: #"^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$"#)
    private static let headingPrefixRegex = try! NSRegularExpression(pattern: #"^ {0,3}#{1,6}[ \t]+"#)
    private static let quotePrefixRegex = try! NSRegularExpression(pattern: #"^ {0,3}>[ \t]?"#)
    private static let bulletPrefixRegex = try! NSRegularExpression(pattern: #"^ {0,6}[-*+•][ \t]+"#)
    private static let taskBoxRegex = try! NSRegularExpression(pattern: #"^\[[ xX]\][ \t]+"#)
    private static let orderedPrefixRegex = try! NSRegularExpression(pattern: #"^ {0,6}\d{1,3}[.)][ \t]+"#)
    private static let imageMarkdownRegex = try! NSRegularExpression(pattern: #"!\[([^\]]*)\]\([^)]*\)"#)
    private static let linkMarkdownRegex = try! NSRegularExpression(pattern: #"\[([^\]]+)\]\([^)]*\)"#)
    private static let boldRegex = try! NSRegularExpression(pattern: #"\*\*([^*\n]+?)\*\*"#)
    private static let strikeRegex = try! NSRegularExpression(pattern: #"~~([^~\n]+?)~~"#)
    private static let inlineCodeRegex = try! NSRegularExpression(pattern: #"`([^`\n]+?)`"#)
    private static let italicStarRegex = try! NSRegularExpression(pattern: #"(?<!\*)\*([^\s*\n](?:[^*\n]*?[^\s*\n])?)\*(?!\*)"#)
    private static let italicUnderscoreRegex = try! NSRegularExpression(pattern: #"(?<![A-Za-z0-9_])_([^\s_\n](?:[^_\n]*?[^\s_\n])?)_(?![A-Za-z0-9_])"#)
    private static let strongInlineProbeRegex = try! NSRegularExpression(pattern: #"\*\*[^*\n]+?\*\*|~~[^~\n]+?~~|`[^`\n]+?`|\[[^\]]+\]\((?:https?:\/\/|\/)[^)\s]+\)"#)

    static func parseDocument(body: String, richBody: String?) -> ChatFormattedDocument {
        ChatParsedContentCache.shared.markdownDocument(body: body, richBody: richBody) {
            parseDocumentUncached(body: body, richBody: richBody)
        }
    }

    private static func parseDocumentUncached(body: String, richBody: String?) -> ChatFormattedDocument {
        if let rich = richBody, ChatRichHTMLParser.hasRichFormatting(rich) {
            let blocks = ChatRichHTMLParser.parseBlocks(rich)
            if !blocks.isEmpty {
                return ChatFormattedDocument(kind: .richHTML, blocks: blocks)
            }
        }
        if ChatMarkdownDetector.looksLikeMarkdown(body) {
            let blocks = ChatMarkdownParser.parseBlocks(body)
            if !blocks.isEmpty {
                return ChatFormattedDocument(kind: .markdown, blocks: blocks)
            }
        }
        if body.isEmpty, let rich = richBody, ChatRichHTMLParser.looksLikeHTML(rich) {
            let sanitizedBlocks = ChatRichHTMLParser.parseBlocks(rich)
            return ChatFormattedDocument(kind: .plain, blocks: sanitizedBlocks)
        }
        let plainInlines: [ChatFormattedInline] = body.isEmpty ? [] : [.text(body, ChatInlineStyle())]
        return ChatFormattedDocument(kind: .plain, blocks: plainInlines.isEmpty ? [] : [.paragraph(plainInlines)])
    }

    static func supportsDualCopy(for message: Message) -> Bool {
        guard !message.recalled, !message.isDirectCallMessage else { return false }
        let hasContent = !message.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !(message.richBody?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
        guard hasContent else { return false }
        return ChatRichHTMLParser.hasRichFormatting(message.richBody)
            || ChatMarkdownDetector.looksLikeMarkdown(message.body)
    }

    static func plainText(for document: ChatFormattedDocument) -> String {
        var chunks: [(isList: Bool, text: String)] = []
        for block in document.blocks {
            switch block {
            case .heading(_, let inlines):
                let s = flattenInlinesToPlainText(inlines).trimmingCharacters(in: .whitespacesAndNewlines)
                if !s.isEmpty { chunks.append((false, s)) }
            case .paragraph(let inlines):
                let s = flattenInlinesToPlainText(inlines).trimmingCharacters(in: .whitespacesAndNewlines)
                if !s.isEmpty { chunks.append((false, s)) }
            case .unorderedListItem(let inlines, let checked):
                let content = flattenInlinesToPlainText(inlines).trimmingCharacters(in: .whitespacesAndNewlines)
                guard !content.isEmpty else { continue }
                let prefix = checked.map { $0 ? "☑ " : "☐ " } ?? ""
                chunks.append((true, prefix + content))
            case .orderedListItem(let number, let inlines):
                let content = flattenInlinesToPlainText(inlines).trimmingCharacters(in: .whitespacesAndNewlines)
                guard !content.isEmpty else { continue }
                chunks.append((true, "\(number). \(content)"))
            case .blockquote(let inlines):
                let s = flattenInlinesToPlainText(inlines).trimmingCharacters(in: .whitespacesAndNewlines)
                if !s.isEmpty { chunks.append((false, s)) }
            case .codeBlock(_, let code):
                let s = code.trimmingCharacters(in: .newlines)
                if !s.isEmpty { chunks.append((false, s)) }
            case .horizontalRule:
                continue
            }
        }
        guard !chunks.isEmpty else { return "" }
        var output = chunks[0].text
        for idx in 1..<chunks.count {
            let prev = chunks[idx - 1]
            let curr = chunks[idx]
            output += (prev.isList && curr.isList) ? "\n" : "\n\n"
            output += curr.text
        }
        return output.replacing(#/\n{3,}/#, with: "\n\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func plainTextForCopy(for message: Message) -> String {
        if let call = message.directCallRecord { return call.copyText }
        guard supportsDualCopy(for: message) else { return message.body }
        let doc = parseDocument(body: message.body, richBody: message.richBody)
        let stripped = plainText(for: doc)
        return stripped.isEmpty ? stripForPreview(message.body) : stripped
    }

    static func richBodyToMarkdown(_ richBody: String) -> String {
        let blocks = ChatRichHTMLParser.parseBlocks(richBody)
        guard !blocks.isEmpty else { return "" }

        var parts: [(isList: Bool, text: String)] = []
        for block in blocks {
            switch block {
            case .heading(let level, let inlines):
                let content = serializeInlinesToMarkdown(inlines).trimmingCharacters(in: .whitespacesAndNewlines)
                if !content.isEmpty {
                    let hashes = String(repeating: "#", count: min(max(level, 1), 3))
                    parts.append((false, "\(hashes) \(content)"))
                }
            case .paragraph(let inlines):
                let content = serializeInlinesToMarkdown(inlines).trimmingCharacters(in: .whitespacesAndNewlines)
                if !content.isEmpty { parts.append((false, content)) }
            case .unorderedListItem(let inlines, let checked):
                let content = serializeInlinesToMarkdown(inlines).trimmingCharacters(in: .whitespacesAndNewlines)
                guard !content.isEmpty else { continue }
                let marker: String
                if let checked {
                    marker = checked ? "- [x] " : "- [ ] "
                } else {
                    marker = "- "
                }
                parts.append((true, marker + content))
            case .orderedListItem(let number, let inlines):
                let content = serializeInlinesToMarkdown(inlines).trimmingCharacters(in: .whitespacesAndNewlines)
                guard !content.isEmpty else { continue }
                parts.append((true, "\(number). \(content)"))
            case .blockquote(let inlines):
                let content = serializeInlinesToMarkdown(inlines).trimmingCharacters(in: .whitespacesAndNewlines)
                guard !content.isEmpty else { continue }
                let quoted = content
                    .components(separatedBy: "\n")
                    .map { "> \($0)" }
                    .joined(separator: "\n")
                parts.append((false, quoted))
            case .codeBlock(let language, let code):
                let lang = language ?? ""
                let fence = code.contains("```") ? "~~~~" : "```"
                parts.append((false, "\(fence)\(lang)\n\(code)\n\(fence)"))
            case .horizontalRule:
                parts.append((false, "---"))
            }
        }
        guard !parts.isEmpty else { return "" }
        var output = parts[0].text
        for idx in 1..<parts.count {
            let prev = parts[idx - 1]
            let curr = parts[idx]
            output += (prev.isList && curr.isList) ? "\n" : "\n\n"
            output += curr.text
        }
        return output.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func markdownForCopy(for message: Message) -> String {
        if let call = message.directCallRecord { return call.copyText }
        if let rich = message.richBody, ChatRichHTMLParser.hasRichFormatting(rich) {
            let serialized = richBodyToMarkdown(rich)
            if !serialized.isEmpty { return serialized }
        }
        // Original Markdown (or plain) messages return body verbatim, character-for-character.
        return message.body
    }

    static func stripForPreview(message: Message) -> String {
        if let rich = message.richBody, ChatRichHTMLParser.hasRichFormatting(rich) {
            let doc = ChatFormattedDocument(kind: .richHTML, blocks: ChatRichHTMLParser.parseBlocks(rich))
            let flat = flattenMultilineToSingleLine(plainText(for: doc))
            if !flat.isEmpty { return flat }
        }
        return stripForPreview(message.summary)
    }

    static func stripForPreview(_ raw: String) -> String {
        guard !raw.isEmpty else { return "" }
        let normalized = raw
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalized.isEmpty else { return "" }

        if ChatRichHTMLParser.looksLikeHTML(normalized) {
            let blocks = ChatRichHTMLParser.parseBlocks(normalized)
            let plain = plainText(for: ChatFormattedDocument(kind: .richHTML, blocks: blocks))
            let flat = flattenMultilineToSingleLine(plain)
            return flat
        }

        let lines = normalized.components(separatedBy: "\n")
        let isMultiLine = lines.count >= 2
        let hasStrongInline = matches(strongInlineProbeRegex, in: normalized)
        let hasHeadingOrQuote = lines.contains { matches(headingPrefixRegex, in: $0) || matches(quotePrefixRegex, in: $0) }
        let shouldStripBullet = isMultiLine || hasStrongInline || hasHeadingOrQuote

        var outLines: [String] = []
        for rawLine in lines {
            var line = rawLine.trimmingCharacters(in: .whitespaces)
            if line.isEmpty { continue }
            if matches(fencedLineRegex, in: line) || matches(ruleLineRegex, in: line) {
                continue
            }
            for _ in 0..<4 {
                let before = line
                line = replaceFirst(headingPrefixRegex, in: line, with: "")
                line = replaceFirst(quotePrefixRegex, in: line, with: "")
                if shouldStripBullet {
                    line = replaceFirst(bulletPrefixRegex, in: line, with: "")
                    line = replaceFirst(taskBoxRegex, in: line, with: "")
                }
                line = line.trimmingCharacters(in: .whitespaces)
                if line == before { break }
            }
            if line.isEmpty { continue }
            line = replaceAll(imageMarkdownRegex, in: line, with: "$1")
            line = replaceAll(linkMarkdownRegex, in: line, with: "$1")
            line = replaceAll(inlineCodeRegex, in: line, with: "$1")
            line = replaceAll(boldRegex, in: line, with: "$1")
            line = replaceAll(strikeRegex, in: line, with: "$1")
            line = replaceAll(italicStarRegex, in: line, with: "$1")
            // Preserve foo_bar_baz identifiers cleanly.
            line = replaceAll(italicUnderscoreRegex, in: line, with: "$1")
            line = line.replacing(#/[ \t]{2,}/#, with: " ").trimmingCharacters(in: .whitespaces)
            if !line.isEmpty { outLines.append(line) }
        }
        return flattenMultilineToSingleLine(outLines.joined(separator: " "))
    }

    // MARK: - Private Serialization Helpers

    private static func flattenInlinesToPlainText(_ inlines: [ChatFormattedInline]) -> String {
        var out = ""
        for item in inlines {
            switch item {
            case .text(let s, _): out += s
            case .lineBreak: out += "\n"
            case .emoji(let key, let label, let fallback):
                if let known = ChatEmoji.byKey[key] {
                    out += known.token
                } else if !label.isEmpty {
                    out += "[\(label)]"
                } else {
                    out += fallback
                }
            case .link(let display, _, _): out += display
            case .imageBadge(_, let number, _): out += "[图片 #\(number)]"
            }
        }
        return out
    }

    private struct MarkdownMarks: Equatable {
        var bold: Bool
        var italic: Bool
        var strikethrough: Bool
        var code: Bool

        static func from(_ style: ChatInlineStyle) -> MarkdownMarks {
            MarkdownMarks(
                bold: style.bold,
                italic: style.italic,
                strikethrough: style.strikethrough,
                code: style.code
            )
        }
    }

    private static func serializeInlinesToMarkdown(_ inlines: [ChatFormattedInline]) -> String {
        // Merge adjacent text spans with identical Markdown marks (ignoring color/size/underline)
        // so e.g. <span data-chat-color="red"><strong>A</strong></span><strong>B</strong> emits **AB**.
        enum Piece {
            case text(String, MarkdownMarks)
            case lineBreak
            case raw(String)
            case link(String, URL, MarkdownMarks)
        }
        var pieces: [Piece] = []
        for item in inlines {
            switch item {
            case .text(let s, let style):
                guard !s.isEmpty else { continue }
                let marks = MarkdownMarks.from(style)
                if case .text(let prev, let prevMarks)? = pieces.last, prevMarks == marks {
                    pieces[pieces.count - 1] = .text(prev + s, marks)
                } else {
                    pieces.append(.text(s, marks))
                }
            case .lineBreak:
                pieces.append(.lineBreak)
            case .emoji(let key, let label, let fallback):
                if let known = ChatEmoji.byKey[key] {
                    pieces.append(.raw(known.token))
                } else if !label.isEmpty {
                    pieces.append(.raw("[\(label)]"))
                } else {
                    pieces.append(.raw(fallback))
                }
            case .link(let display, let url, let style):
                pieces.append(.link(display, url, MarkdownMarks.from(style)))
            case .imageBadge(_, let number, _):
                pieces.append(.raw("[图片 #\(number)]"))
            }
        }

        var out = ""
        for piece in pieces {
            switch piece {
            case .lineBreak:
                out += "\n"
            case .raw(let s):
                out += s
            case .text(let s, let marks):
                if marks.code {
                    let delim = s.contains("`") ? "``" : "`"
                    let pad = s.contains("`") ? " " : ""
                    out += wrapMarks("\(delim)\(pad)\(s)\(pad)\(delim)", marks: MarkdownMarks(bold: marks.bold, italic: marks.italic, strikethrough: marks.strikethrough, code: false))
                } else {
                    out += wrapMarks(s, marks: marks)
                }
            case .link(let display, let url, let marks):
                let mdLink = "[\(display)](\(url.absoluteString))"
                out += wrapMarks(mdLink, marks: MarkdownMarks(bold: marks.bold, italic: marks.italic, strikethrough: marks.strikethrough, code: false))
            }
        }
        return out
    }

    private static func wrapMarks(_ text: String, marks: MarkdownMarks) -> String {
        guard marks.bold || marks.italic || marks.strikethrough else { return text }
        guard !text.isEmpty else { return "" }
        let leadingCount = text.prefix(while: { $0 == " " || $0 == "\t" }).count
        let trailingCount = text.reversed().prefix(while: { $0 == " " || $0 == "\t" }).count
        if leadingCount + trailingCount >= text.count { return text }
        let lead = String(text.prefix(leadingCount))
        let trail = String(text.suffix(trailingCount))
        var core = String(text.dropFirst(leadingCount).dropLast(trailingCount))
        if marks.italic { core = "*\(core)*" }
        if marks.bold { core = "**\(core)**" }
        if marks.strikethrough { core = "~~\(core)~~" }
        return lead + core + trail
    }

    private static func flattenMultilineToSingleLine(_ text: String) -> String {
        text
            .replacingOccurrences(of: "\n", with: " ")
            .replacing(#/[ \t]{2,}/#, with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func matches(_ regex: NSRegularExpression, in text: String) -> Bool {
        let ns = text as NSString
        return regex.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)) != nil
    }

    private static func replaceFirst(_ regex: NSRegularExpression, in text: String, with template: String) -> String {
        let ns = text as NSString
        guard let m = regex.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)) else { return text }
        return regex.stringByReplacingMatches(in: text, range: m.range, withTemplate: template)
    }

    private static func replaceAll(_ regex: NSRegularExpression, in text: String, with template: String) -> String {
        let ns = text as NSString
        return regex.stringByReplacingMatches(in: text, range: NSRange(location: 0, length: ns.length), withTemplate: template)
    }
}
