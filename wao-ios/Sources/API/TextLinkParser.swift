import Foundation

enum TextLinkSegment: Equatable, Hashable, Sendable {
    case text(String)
    case link(display: String, url: URL)
}

struct RichHTMLAnchor: Equatable, Hashable, Sendable {
    let label: String
    let url: URL
}

struct DetectedLink: Identifiable, Equatable, Hashable, Sendable {
    let display: String
    let url: URL
    var id: String { url.absoluteString }

    var compactLabel: String {
        let trimmedDisplay = display.trimmed
        if !trimmedDisplay.isEmpty, !Self.looksLikeRawURL(trimmedDisplay, matching: url) {
            return Self.truncate(trimmedDisplay, limit: 44)
        }
        let host = url.host ?? ""
        let path = url.path == "/" ? "" : url.path
        let combined = host + path
        return Self.truncate(combined.isEmpty ? url.absoluteString : combined, limit: 44)
    }

    private static func looksLikeRawURL(_ text: String, matching url: URL) -> Bool {
        if text.caseInsensitiveCompare(url.absoluteString) == .orderedSame { return true }
        if let sanitized = TextLinkParser.sanitizeURL(text, allowMailto: true),
           sanitized.absoluteString == url.absoluteString {
            return true
        }
        return false
    }

    private static func truncate(_ value: String, limit: Int) -> String {
        guard value.count > limit else { return value }
        return String(value.prefix(limit - 1)) + "…"
    }
}

enum TextLinkParser {
    private static let blockedCompoundSchemes: Set<String> = [
        "javascript", "vbscript", "data", "file", "blob", "about", "view-source", "filesystem"
    ]

    private static let blockedWWWPrecedingSchemes: Set<String> = [
        "javascript", "vbscript", "data", "file", "blob", "about", "view-source", "filesystem", "ftp"
    ]

    private static let richAnchorRegex = try! NSRegularExpression(
        pattern: #"<a(?:\s+[^<>]*?)?\s+href\s*=\s*(?:"([^"<>]+)"|'([^'<>]+)')[^<>]*>([^<>]+)<\/a>"#,
        options: [.caseInsensitive]
    )

    private static let emailRegex = try! NSRegularExpression(
        pattern: #"\A[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\z"#
    )

    private static let hostLabelRegex = try! NSRegularExpression(
        pattern: #"\A[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\z"#
    )

    private static let schemePrefixRegex = try! NSRegularExpression(
        pattern: #"\A([A-Za-z][A-Za-z0-9+.-]*):"#
    )

    private static let entityRegex = try! NSRegularExpression(
        pattern: #"&(?:([A-Za-z]+)|#([0-9]{1,8})|#[xX]([0-9a-fA-F]{1,8}));"#
    )

    static func isSafeOpenableURL(_ url: URL, allowMailto: Bool = true) -> Bool {
        sanitizeURL(url.absoluteString, allowMailto: allowMailto) != nil
    }

    static func sanitizeURL(_ raw: String, allowMailto: Bool = true) -> URL? {
        let trimmed = raw.trimmed
        guard !trimmed.isEmpty else { return nil }
        for char in trimmed {
            if char.isWhitespace || char.isNewline { return nil }
        }
        for scalar in trimmed.unicodeScalars {
            if scalar.value < 0x20 || scalar.value == 0x7F { return nil }
        }

        let lower = trimmed.lowercased()
        if lower.hasPrefix("mailto:") {
            guard allowMailto else { return nil }
            if lower.contains("//") { return nil }
            guard let components = URLComponents(string: trimmed),
                  components.scheme?.lowercased() == "mailto",
                  components.user == nil,
                  components.password == nil,
                  components.host == nil else { return nil }
            let address = components.path
            guard !address.isEmpty,
                  emailRegex.firstMatch(in: address, range: NSRange(address.startIndex..., in: address)) != nil else {
                return nil
            }
            let domain = address.split(separator: "@", maxSplits: 1).last.map(String.init) ?? ""
            guard !domain.isEmpty, !domain.contains(".."), !domain.hasPrefix("."), !domain.hasSuffix(".") else {
                return nil
            }
            var normalized = components
            normalized.scheme = "mailto"
            return normalized.url
        }

        let candidate: String
        let requiresMultiDotHost: Bool
        if lower.hasPrefix("http://") || lower.hasPrefix("https://") {
            candidate = trimmed
            requiresMultiDotHost = false
        } else if lower.hasPrefix("www.") {
            candidate = "https://" + trimmed
            requiresMultiDotHost = true
        } else {
            return nil
        }

        var components = URLComponents(string: candidate)
        if components == nil {
            let encoded = percentEncodeNonASCII(candidate)
            components = URLComponents(string: encoded)
        }
        guard var validComponents = components,
              let scheme = validComponents.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              validComponents.user == nil,
              validComponents.password == nil,
              let host = validComponents.host,
              isValidHost(host, requiresMultiDot: requiresMultiDotHost) else {
            return nil
        }

        validComponents.scheme = scheme
        return validComponents.url
    }

    static func extractRichAnchors(from richBody: String?) -> [RichHTMLAnchor] {
        guard let html = richBody,
              html.utf16.count <= 96_000,
              html.range(of: "<a", options: .caseInsensitive) != nil else {
            return []
        }

        let matches = richAnchorRegex.matches(in: html, range: NSRange(html.startIndex..., in: html))
        var anchors: [RichHTMLAnchor] = []
        anchors.reserveCapacity(matches.count)

        for match in matches {
            let hrefRange = match.range(at: 1).location != NSNotFound ? match.range(at: 1) : match.range(at: 2)
            let labelRange = match.range(at: 3)
            guard let swiftHrefRange = Range(hrefRange, in: html),
                  let swiftLabelRange = Range(labelRange, in: html) else {
                continue
            }
            let rawHref = decodeHTMLEntities(String(html[swiftHrefRange]))
            let rawLabel = decodeHTMLEntities(String(html[swiftLabelRange]))
            let trimmedLabel = rawLabel.trimmed
            guard !trimmedLabel.isEmpty,
                  let validURL = sanitizeURL(rawHref, allowMailto: true) else {
                continue
            }

            let lowerLabel = trimmedLabel.lowercased()
            if lowerLabel.hasPrefix("http://") || lowerLabel.hasPrefix("https://") || lowerLabel.hasPrefix("www.") {
                guard let labelURL = sanitizeURL(trimmedLabel, allowMailto: false),
                      labelURL.absoluteString == validURL.absoluteString else {
                    continue
                }
            }

            anchors.append(RichHTMLAnchor(label: trimmedLabel, url: validURL))
        }
        return anchors
    }

    static func markdownLink(
        in text: String,
        startingAt start: String.Index,
        allowMailto: Bool = true
    ) -> (display: String, url: URL, endIndex: String.Index)? {
        guard let parsed = parseMarkdownBracketAndDest(in: text, startingAt: start),
              let url = sanitizeURL(parsed.destination, allowMailto: allowMailto) else {
            return nil
        }
        return (parsed.display, url, parsed.endIndex)
    }

    static func blockedMarkdownSpanEnd(in text: String, startingAt start: String.Index) -> String.Index? {
        guard let parsed = parseMarkdownBracketAndDest(in: text, startingAt: start) else {
            return nil
        }
        let cleaned = parsed.destination.unicodeScalars.filter { $0.value >= 0x20 && $0.value != 0x7F }
        let stripped = String(String.UnicodeScalarView(cleaned)).trimmed
        guard !stripped.isEmpty else { return nil }
        let lower = stripped.lowercased()
        let explicitBlocked = [
            "javascript:", "vbscript:", "data:", "file:", "blob:", "about:", "view-source:", "ftp:", "filesystem:"
        ]
        if explicitBlocked.contains(where: { lower.hasPrefix($0) }) {
            return parsed.endIndex
        }
        if let match = schemePrefixRegex.firstMatch(in: stripped, range: NSRange(stripped.startIndex..., in: stripped)),
           let schemeRange = Range(match.range(at: 1), in: stripped) {
            let scheme = stripped[schemeRange].lowercased()
            if scheme != "http" && scheme != "https" && scheme != "mailto" {
                return parsed.endIndex
            }
        }
        return nil
    }

    static func segments(
        from text: String,
        richBody: String? = nil,
        parseMarkdown: Bool = true,
        allowMailto: Bool = true
    ) -> [TextLinkSegment] {
        ChatParsedContentCache.shared.linkSegments(
            text: text,
            richBody: richBody,
            parseMarkdown: parseMarkdown,
            allowMailto: allowMailto
        ) {
            let anchors = extractRichAnchors(from: richBody)
            var anchorIndex = 0
            return segments(
                from: text,
                richAnchors: anchors,
                anchorIndex: &anchorIndex,
                parseMarkdown: parseMarkdown,
                allowMailto: allowMailto
            )
        }
    }

    static func segments(
        from text: String,
        richAnchors: [RichHTMLAnchor],
        anchorIndex: inout Int,
        parseMarkdown: Bool = true,
        allowMailto: Bool = true
    ) -> [TextLinkSegment] {
        guard !text.isEmpty else { return [] }

        var raw: [TextLinkSegment] = []
        var textBufferStart = text.startIndex
        var cursor = text.startIndex

        func flushText(upTo end: String.Index) {
            guard textBufferStart < end else { return }
            let slice = String(text[textBufferStart..<end])
            if case .text(let previous)? = raw.last {
                raw[raw.count - 1] = .text(previous + slice)
            } else {
                raw.append(.text(slice))
            }
            textBufferStart = end
        }

        while cursor < text.endIndex {
            let ch = text[cursor]

            if parseMarkdown, ch == "[", !isEscapedOrImagePrefix(in: text, at: cursor) {
                if let md = markdownLink(in: text, startingAt: cursor, allowMailto: allowMailto) {
                    flushText(upTo: cursor)
                    raw.append(.link(display: md.display, url: md.url))
                    cursor = md.endIndex
                    textBufferStart = cursor
                    continue
                }
                if let blockedEnd = blockedMarkdownSpanEnd(in: text, startingAt: cursor) {
                    flushText(upTo: blockedEnd)
                    cursor = blockedEnd
                    textBufferStart = cursor
                    continue
                }
            }

            if (ch == "h" || ch == "H"),
               hasPrefixCaseInsensitive(text, at: cursor, prefix: "http://") ||
               hasPrefixCaseInsensitive(text, at: cursor, prefix: "https://"),
               isValidBareSchemeLeftBoundary(in: text, at: cursor) {
                let end = scanBareURL(in: text, from: cursor)
                let candidate = trimTrailingURLBoundary(String(text[cursor..<end]))
                if !candidate.isEmpty, let url = sanitizeURL(candidate, allowMailto: false) {
                    let matchEnd = text.index(cursor, offsetBy: candidate.count)
                    flushText(upTo: cursor)
                    raw.append(.link(display: candidate, url: url))
                    cursor = matchEnd
                    textBufferStart = cursor
                    continue
                }
            }

            if (ch == "w" || ch == "W"),
               hasPrefixCaseInsensitive(text, at: cursor, prefix: "www."),
               isValidBareWWWLeftBoundary(in: text, at: cursor) {
                let end = scanBareURL(in: text, from: cursor)
                let candidate = trimTrailingURLBoundary(String(text[cursor..<end]))
                if !candidate.isEmpty, let url = sanitizeURL(candidate, allowMailto: false) {
                    let matchEnd = text.index(cursor, offsetBy: candidate.count)
                    flushText(upTo: cursor)
                    raw.append(.link(display: candidate, url: url))
                    cursor = matchEnd
                    textBufferStart = cursor
                    continue
                }
            }

            if allowMailto,
               (ch == "m" || ch == "M"),
               hasPrefixCaseInsensitive(text, at: cursor, prefix: "mailto:"),
               isValidMailtoLeftBoundary(in: text, at: cursor) {
                let prefixEnd = text.index(cursor, offsetBy: 7)
                let end = scanMailto(in: text, from: prefixEnd)
                var candidate = String(text[cursor..<end])
                while candidate.hasSuffix(".") {
                    candidate.removeLast()
                }
                if candidate.count > 7, let url = sanitizeURL(candidate, allowMailto: true) {
                    let matchEnd = text.index(cursor, offsetBy: candidate.count)
                    flushText(upTo: cursor)
                    raw.append(.link(display: candidate, url: url))
                    cursor = matchEnd
                    textBufferStart = cursor
                    continue
                }
            }

            cursor = text.index(after: cursor)
        }

        flushText(upTo: text.endIndex)
        guard anchorIndex < richAnchors.count else { return raw }
        return applyRichAnchors(to: raw, anchors: richAnchors, anchorIndex: &anchorIndex)
    }

    static func attributedString(
        from text: String,
        richBody: String? = nil,
        parseMarkdown: Bool = true,
        allowMailto: Bool = true,
        linksEnabled: Bool = true
    ) -> AttributedString {
        let parsed = segments(
            from: text,
            richBody: richBody,
            parseMarkdown: parseMarkdown,
            allowMailto: allowMailto
        )
        return attributedString(from: parsed, linksEnabled: linksEnabled)
    }

    static func attributedString(
        from segments: [TextLinkSegment],
        linksEnabled: Bool = true
    ) -> AttributedString {
        var result = AttributedString()
        for segment in segments {
            switch segment {
            case .text(let value):
                result.append(AttributedString(value))
            case .link(let display, let url):
                var run = AttributedString(display)
                if linksEnabled {
                    run.link = url
                }
                result.append(run)
            }
        }
        return result
    }

    static func containsLink(
        in text: String,
        richBody: String? = nil,
        parseMarkdown: Bool = true
    ) -> Bool {
        segments(from: text, richBody: richBody, parseMarkdown: parseMarkdown, allowMailto: true)
            .contains {
                if case .link = $0 { return true }
                return false
            }
    }

    static func extractLinks(
        from texts: [String],
        richBody: String? = nil,
        parseMarkdown: Bool = true,
        allowMailto: Bool = true
    ) -> [DetectedLink] {
        let anchors = extractRichAnchors(from: richBody)
        var anchorIndex = 0
        var seen = Set<String>()
        var results: [DetectedLink] = []

        for text in texts where !text.isEmpty {
            let parsed = segments(
                from: text,
                richAnchors: anchors,
                anchorIndex: &anchorIndex,
                parseMarkdown: parseMarkdown,
                allowMailto: allowMailto
            )
            for segment in parsed {
                if case .link(let display, let url) = segment,
                   seen.insert(url.absoluteString).inserted {
                    results.append(DetectedLink(display: display, url: url))
                }
            }
        }
        return results
    }

    // MARK: - Private Helpers

    private static func isValidHost(_ host: String, requiresMultiDot: Bool) -> Bool {
        guard !host.isEmpty,
              !host.hasPrefix("."), !host.hasSuffix("."),
              !host.hasPrefix("-"), !host.hasSuffix("-"),
              !host.contains(".."),
              !host.contains(where: { $0.isWhitespace || $0.isNewline }) else {
            return false
        }

        if host.hasPrefix("[") && host.hasSuffix("]") {
            return !requiresMultiDot && host.count > 2 && host.contains(":")
        }
        if host.contains(":") {
            return !requiresMultiDot && host.count > 1
        }
        if host.caseInsensitiveCompare("localhost") == .orderedSame {
            return !requiresMultiDot
        }

        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        if !requiresMultiDot && isValidIPv4(labels) {
            return true
        }

        let minLabels = requiresMultiDot ? 3 : 2
        guard labels.count >= minLabels else { return false }

        for label in labels {
            let str = String(label)
            guard !str.isEmpty,
                  hostLabelRegex.firstMatch(in: str, range: NSRange(str.startIndex..., in: str)) != nil else {
                return false
            }
        }

        let tld = String(labels[labels.count - 1]).lowercased()
        if tld.hasPrefix("xn--") {
            return tld.count >= 4
        }
        return tld.count >= 2 && tld.allSatisfy { $0.isASCII && $0.isLetter }
    }

    private static func isValidIPv4(_ labels: [Substring]) -> Bool {
        guard labels.count == 4 else { return false }
        for label in labels {
            guard !label.isEmpty, label.allSatisfy({ $0.isASCII && $0.isNumber }),
                  let value = Int(label), (0...255).contains(value) else {
                return false
            }
        }
        return true
    }

    private static func percentEncodeNonASCII(_ value: String) -> String {
        var encoded = ""
        encoded.reserveCapacity(value.utf8.count)
        let hex = Array("0123456789ABCDEF".utf8)
        for byte in value.utf8 {
            if byte < 0x80 {
                encoded.append(Character(UnicodeScalar(byte)))
            } else {
                encoded.append("%")
                encoded.append(Character(UnicodeScalar(hex[Int(byte >> 4)])))
                encoded.append(Character(UnicodeScalar(hex[Int(byte & 0x0F)])))
            }
        }
        return encoded
    }

    private static func decodeHTMLEntities(_ value: String) -> String {
        guard value.contains("&") else { return value }
        let ns = value as NSString
        let matches = entityRegex.matches(in: value, range: NSRange(location: 0, length: ns.length))
        guard !matches.isEmpty else { return value }

        var result = ""
        var lastEnd = 0
        for match in matches {
            let range = match.range
            if range.location > lastEnd {
                result += ns.substring(with: NSRange(location: lastEnd, length: range.location - lastEnd))
            }
            let full = ns.substring(with: range)
            if match.range(at: 1).location != NSNotFound {
                let name = ns.substring(with: match.range(at: 1))
                switch name {
                case "amp": result += "&"
                case "lt": result += "<"
                case "gt": result += ">"
                case "quot": result += "\""
                case "apos": result += "'"
                case "nbsp": result += " "
                default: result += full
                }
            } else if match.range(at: 2).location != NSNotFound,
                      let code = UInt32(ns.substring(with: match.range(at: 2)), radix: 10),
                      let scalar = UnicodeScalar(code) {
                result.unicodeScalars.append(scalar)
            } else if match.range(at: 3).location != NSNotFound,
                      let code = UInt32(ns.substring(with: match.range(at: 3)), radix: 16),
                      let scalar = UnicodeScalar(code) {
                result.unicodeScalars.append(scalar)
            } else {
                result += full
            }
            lastEnd = range.location + range.length
        }
        if lastEnd < ns.length {
            result += ns.substring(from: lastEnd)
        }
        return result
    }

    private static func isEscapedOrImagePrefix(in text: String, at index: String.Index) -> Bool {
        guard index > text.startIndex else { return false }
        let prev = text[text.index(before: index)]
        return prev == "\\" || prev == "!"
    }

    private static func parseMarkdownBracketAndDest(
        in text: String,
        startingAt start: String.Index
    ) -> (display: String, destination: String, endIndex: String.Index)? {
        guard start < text.endIndex, text[start] == "[" else { return nil }
        var idx = text.index(after: start)
        let labelStart = idx
        var bracketDepth = 1

        while idx < text.endIndex {
            let ch = text[idx]
            if ch == "\n" || ch == "\r" { return nil }
            if ch == "\\" {
                let next = text.index(after: idx)
                if next < text.endIndex, text[next] != "\n", text[next] != "\r" {
                    idx = text.index(after: next)
                    continue
                }
            }
            if ch == "[" {
                bracketDepth += 1
            } else if ch == "]" {
                bracketDepth -= 1
                if bracketDepth == 0 { break }
            }
            idx = text.index(after: idx)
        }

        guard bracketDepth == 0, idx < text.endIndex else { return nil }
        let display = String(text[labelStart..<idx])
        guard !display.isEmpty else { return nil }

        let openParenIndex = text.index(after: idx)
        guard openParenIndex < text.endIndex, text[openParenIndex] == "(" else { return nil }

        var p = text.index(after: openParenIndex)
        while p < text.endIndex && (text[p] == " " || text[p] == "\t") {
            p = text.index(after: p)
        }
        guard p < text.endIndex else { return nil }

        if text[p] == "<" {
            let destStart = text.index(after: p)
            var d = destStart
            while d < text.endIndex, text[d] != ">" {
                if text[d] == "\n" || text[d] == "\r" { return nil }
                d = text.index(after: d)
            }
            guard d < text.endIndex, text[d] == ">" else { return nil }
            let destination = String(text[destStart..<d])
            guard !destination.isEmpty else { return nil }

            var tail = text.index(after: d)
            while tail < text.endIndex && (text[tail] == " " || text[tail] == "\t") {
                tail = text.index(after: tail)
            }
            if tail < text.endIndex && (text[tail] == "\"" || text[tail] == "'") {
                guard let afterTitle = consumeMarkdownTitle(in: text, startingAt: tail) else { return nil }
                tail = afterTitle
                while tail < text.endIndex && (text[tail] == " " || text[tail] == "\t") {
                    tail = text.index(after: tail)
                }
            }
            guard tail < text.endIndex, text[tail] == ")" else { return nil }
            return (display, destination, text.index(after: tail))
        }

        let destStart = p
        var parenDepth = 1
        while p < text.endIndex {
            let ch = text[p]
            if ch == "\n" || ch == "\r" { return nil }
            if ch == " " || ch == "\t" {
                let destination = String(text[destStart..<p])
                guard !destination.isEmpty, parenDepth == 1 else { return nil }
                var tail = p
                while tail < text.endIndex && (text[tail] == " " || text[tail] == "\t") {
                    tail = text.index(after: tail)
                }
                if tail < text.endIndex && (text[tail] == "\"" || text[tail] == "'") {
                    guard let afterTitle = consumeMarkdownTitle(in: text, startingAt: tail) else { return nil }
                    tail = afterTitle
                    while tail < text.endIndex && (text[tail] == " " || text[tail] == "\t") {
                        tail = text.index(after: tail)
                    }
                }
                guard tail < text.endIndex, text[tail] == ")" else { return nil }
                return (display, destination, text.index(after: tail))
            }
            if ch == "(" {
                parenDepth += 1
            } else if ch == ")" {
                parenDepth -= 1
                if parenDepth == 0 {
                    let destination = String(text[destStart..<p])
                    guard !destination.isEmpty else { return nil }
                    return (display, destination, text.index(after: p))
                }
            }
            p = text.index(after: p)
        }
        return nil
    }

    private static func consumeMarkdownTitle(in text: String, startingAt start: String.Index) -> String.Index? {
        let quote = text[start]
        var idx = text.index(after: start)
        while idx < text.endIndex {
            let ch = text[idx]
            if ch == "\n" || ch == "\r" { return nil }
            if ch == "\\" {
                let next = text.index(after: idx)
                if next < text.endIndex, text[next] != "\n", text[next] != "\r" {
                    idx = text.index(after: next)
                    continue
                }
            }
            if ch == quote {
                return text.index(after: idx)
            }
            idx = text.index(after: idx)
        }
        return nil
    }

    private static func hasPrefixCaseInsensitive(_ text: String, at index: String.Index, prefix: String) -> Bool {
        guard let end = text.index(index, offsetBy: prefix.count, limitedBy: text.endIndex) else {
            return false
        }
        return text[index..<end].caseInsensitiveCompare(prefix) == .orderedSame
    }

    private static func isASCIIAlphaNumeric(_ ch: Character) -> Bool {
        guard let scalar = ch.unicodeScalars.first, ch.unicodeScalars.count == 1 else { return false }
        let v = scalar.value
        return (0x30...0x39).contains(v) || (0x41...0x5A).contains(v) || (0x61...0x7A).contains(v)
    }

    private static func precedingSchemeToken(in text: String, beforeColon colonIndex: String.Index) -> String? {
        var start = colonIndex
        while start > text.startIndex {
            let prev = text.index(before: start)
            let ch = text[prev]
            if isASCIIAlphaNumeric(ch) || ch == "+" || ch == "-" || ch == "." {
                start = prev
            } else {
                break
            }
        }
        guard start < colonIndex else { return nil }
        return String(text[start..<colonIndex]).lowercased()
    }

    private static func isValidBareSchemeLeftBoundary(in text: String, at index: String.Index) -> Bool {
        guard index > text.startIndex else { return true }
        let prevIndex = text.index(before: index)
        let prev = text[prevIndex]
        if isASCIIAlphaNumeric(prev) || prev == "_" { return false }
        if prev == ":", let token = precedingSchemeToken(in: text, beforeColon: prevIndex),
           blockedCompoundSchemes.contains(token) {
            return false
        }
        return true
    }

    private static func isValidBareWWWLeftBoundary(in text: String, at index: String.Index) -> Bool {
        guard index > text.startIndex else { return true }
        let prevIndex = text.index(before: index)
        let prev = text[prevIndex]
        if isASCIIAlphaNumeric(prev) || prev == "_" || prev == "/" || prev == "." || prev == "@" {
            return false
        }
        if prev == ":", let token = precedingSchemeToken(in: text, beforeColon: prevIndex),
           blockedWWWPrecedingSchemes.contains(token) {
            return false
        }
        return true
    }

    private static func isValidMailtoLeftBoundary(in text: String, at index: String.Index) -> Bool {
        guard index > text.startIndex else { return true }
        let prev = text[text.index(before: index)]
        return !isASCIIAlphaNumeric(prev) && prev != "_" && prev != ":" && prev != "/"
    }

    private static func isASCIIURLChar(_ ch: Character) -> Bool {
        guard ch.unicodeScalars.count == 1, let scalar = ch.unicodeScalars.first else { return false }
        let v = scalar.value
        if (0x41...0x5A).contains(v) || (0x61...0x7A).contains(v) || (0x30...0x39).contains(v) {
            return true
        }
        switch v {
        case 0x21, // !
             0x23, // #
             0x24, // $
             0x25, // %
             0x26, // &
             0x27, // '
             0x28, // (
             0x29, // )
             0x2A, // *
             0x2B, // +
             0x2C, // ,
             0x2D, // -
             0x2E, // .
             0x2F, // /
             0x3A, // :
             0x3B, // ;
             0x3D, // =
             0x3F, // ?
             0x40, // @
             0x5B, // [
             0x5D, // ]
             0x5F, // _
             0x7E: // ~
            return true
        default:
            return false
        }
    }

    private static func scanBareURL(in text: String, from start: String.Index) -> String.Index {
        var end = start
        while end < text.endIndex && isASCIIURLChar(text[end]) {
            end = text.index(after: end)
        }
        return end
    }

    private static func scanMailto(in text: String, from start: String.Index) -> String.Index {
        var end = start
        while end < text.endIndex {
            let ch = text[end]
            let isEmailChar = isASCIIAlphaNumeric(ch) || "._%+-@".contains(ch)
            if isEmailChar {
                end = text.index(after: end)
            } else {
                break
            }
        }
        return end
    }

    private static func trimTrailingURLBoundary(_ raw: String) -> String {
        var value = raw
        while let last = value.last {
            if ".,!?:;'\"".contains(last) {
                value.removeLast()
            } else if last == ")" && count(of: ")", in: value) > count(of: "(", in: value) {
                value.removeLast()
            } else if last == "]" && count(of: "]", in: value) > count(of: "[", in: value) {
                value.removeLast()
            } else if last == "}" && count(of: "}", in: value) > count(of: "{", in: value) {
                value.removeLast()
            } else {
                break
            }
        }
        return value
    }

    private static func count(of target: Character, in text: String) -> Int {
        text.reduce(0) { $0 + ($1 == target ? 1 : 0) }
    }

    private static func applyRichAnchors(
        to segments: [TextLinkSegment],
        anchors: [RichHTMLAnchor],
        anchorIndex: inout Int
    ) -> [TextLinkSegment] {
        var current = segments
        while anchorIndex < anchors.count {
            let anchor = anchors[anchorIndex]
            let lowerLabel = anchor.label.lowercased()
            if lowerLabel.hasPrefix("http://") || lowerLabel.hasPrefix("https://") || lowerLabel.hasPrefix("www.") {
                anchorIndex += 1
                continue
            }
            var matched = false
            var next: [TextLinkSegment] = []
            for segment in current {
                if !matched, case .text(let value) = segment, let range = value.range(of: anchor.label) {
                    let before = String(value[..<range.lowerBound])
                    let after = String(value[range.upperBound...])
                    if !before.isEmpty { next.append(.text(before)) }
                    next.append(.link(display: anchor.label, url: anchor.url))
                    if !after.isEmpty { next.append(.text(after)) }
                    matched = true
                } else {
                    next.append(segment)
                }
            }
            if matched {
                current = next
                anchorIndex += 1
            } else {
                break
            }
        }
        return current
    }
}
