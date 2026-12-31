import Foundation

struct InlineAttachmentDescriptor: Equatable, Hashable, Sendable {
    let idx: Int
    let ariaLabel: String?
}

struct ChatNumberedAttachment: Equatable, Identifiable, Sendable {
    let attachment: Attachment
    let number: Int
    var id: Int { attachment.idx }
}

enum ChatRichInlineToken: Equatable, Hashable, Sendable {
    case text(String)
    case emoji(key: String, label: String, fallbackText: String)
    case link(display: String, url: URL)
    case imageBadge(idx: Int, number: Int, fileName: String)
}

enum ChatBubbleSegment: Equatable, Sendable {
    case richText([ChatRichInlineToken])
    case plainText(body: String, richBody: String?)
    case compactImages([ChatNumberedAttachment])
    case classicFile(Attachment)
}

enum ChatExportSegment: Equatable, Sendable {
    case text(String)
    case images([Attachment])
    case file(Attachment)
}

enum ChatRichMedia {
    private static let maxRichBodyUTF16Length = 96_000

    static let cjkClosingPunctuation: Set<Character> = [
        "，", "。", "！", "？", "；", "：", "、", "）", "】", "》", "」", "』", "”", "’"
    ]

    private static let cjkOpeningPunctuation: Set<Character> = [
        "（", "【", "《", "「", "『", "“", "‘"
    ]

    private static let asciiClosingPunctuation: Set<Character> = [
        ",", ".", "!", "?", ";", ":", ")", "]"
    ]

    private static let namedEntities: [String: String] = [
        "amp": "&",
        "lt": "<",
        "gt": ">",
        "quot": "\"",
        "apos": "'",
        "nbsp": " ",
        "middot": "\u{00B7}",
        "ldquo": "\u{201C}",
        "rdquo": "\u{201D}",
        "lsquo": "\u{2018}",
        "rsquo": "\u{2019}",
        "mdash": "\u{2014}",
        "ndash": "\u{2013}",
        "hellip": "\u{2026}",
        "rarr": "\u{2192}",
        "larr": "\u{2190}",
        "bull": "\u{2022}",
        "copy": "\u{00A9}",
        "times": "\u{00D7}"
    ]

    private static let entityRegex = try! NSRegularExpression(
        pattern: #"&(?:([A-Za-z]+)|#([0-9]{1,8})|#[xX]([0-9a-fA-F]{1,8}));"#
    )

    private static let placeholderStripRegex = try! NSRegularExpression(
        pattern: #"[ \t]*\[图片[ \t]*#\d+\][ \t]*"#
    )

    private static let placeholderCaptureRegex = try! NSRegularExpression(
        pattern: #"\[图片[ \t]*#(\d+)\]"#
    )

    private static let attrRegex = try! NSRegularExpression(
        pattern: #"([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?"#
    )

    private static let mentionRegex = try! NSRegularExpression(
        pattern: #"@([^\s@，。！？；：、,.!?;:()（）\[\]【】{}<>《》"'/\\|]{1,24})"#
    )

    private static let sentinelPlaceholderRegex = try! NSRegularExpression(
        pattern: #"\x00(\[图片 #\d+\])\x00"#
    )

    // MARK: - Entities & Escaping

    static func decodeHTMLEntities(_ value: String) -> String {
        guard value.contains("&") else { return value }
        let ns = value as NSString
        let matches = entityRegex.matches(in: value, range: NSRange(location: 0, length: ns.length))
        guard !matches.isEmpty else { return value }

        var result = ""
        result.reserveCapacity(value.count)
        var lastEnd = 0
        for match in matches {
            let range = match.range
            if range.location > lastEnd {
                result += ns.substring(with: NSRange(location: lastEnd, length: range.location - lastEnd))
            }
            let full = ns.substring(with: range)
            if match.range(at: 1).location != NSNotFound {
                let name = ns.substring(with: match.range(at: 1))
                result += namedEntities[name] ?? full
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

    static func escapeHTML(_ value: String) -> String {
        value
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
    }

    // MARK: - Placeholders & Mentions

    static func stripImagePlaceholders(_ text: String) -> String {
        guard text.contains("[图片") else { return text.trimmed }
        let nsRange = NSRange(text.startIndex..., in: text)
        var result = placeholderStripRegex.stringByReplacingMatches(in: text, range: nsRange, withTemplate: " ")
        result = result.replacing(#/[ \t]+\n/#, with: "\n")
        result = result.replacing(#/\n[ \t]+/#, with: "\n")
        result = result.replacing(#/[ \t]{2,}/#, with: " ")
        result = result.replacing(#/\n{3,}/#, with: "\n\n")
        return result.trimmed
    }

    static func mentionRanges(in text: String) -> [Range<String.Index>] {
        guard text.contains("@") else { return [] }
        let matches = mentionRegex.matches(in: text, range: NSRange(text.startIndex..., in: text))
        var ranges: [Range<String.Index>] = []
        for match in matches {
            guard let fullRange = Range(match.range, in: text) else { continue }
            if fullRange.lowerBound > text.startIndex {
                let prev = text[text.index(before: fullRange.lowerBound)]
                if isIdentifierOrEmailPrefixChar(prev) {
                    continue
                }
            }
            ranges.append(fullRange)
        }
        return ranges
    }

    private static func isIdentifierOrEmailPrefixChar(_ ch: Character) -> Bool {
        if ch == "." || ch == "_" || ch == "-" || ch == "+" { return true }
        guard ch.unicodeScalars.count == 1, let scalar = ch.unicodeScalars.first else { return false }
        let v = scalar.value
        return (0x30...0x39).contains(v) || (0x41...0x5A).contains(v) || (0x61...0x7A).contains(v)
    }

    // MARK: - Descriptors & Number Mapping

    static func mergedAttachments(for message: Message, files: [Attachment]) -> [Attachment] {
        var list = files.sorted { $0.idx < $1.idx }
        if let name = message.fileName?.trimmed, !name.isEmpty,
           !list.contains(where: { $0.idx == 0 }) {
            list.insert(Attachment(seq: message.seq, idx: 0, fileName: name, mediaType: message.mediaType), at: 0)
        }
        return list.sorted { $0.idx < $1.idx }
    }

    static func inlineAttachmentDescriptors(in richBody: String?) -> [InlineAttachmentDescriptor] {
        guard let html = richBody,
              html.utf16.count <= maxRichBodyUTF16Length,
              html.contains("data-chat-attachment") else {
            return []
        }
        let tokens = tokenizeHTML(html)
        var seen = Set<Int>()
        var descriptors: [InlineAttachmentDescriptor] = []
        for token in tokens {
            guard case .openTag(_, let attrs, _) = token,
                  let rawIdx = attrs["data-chat-attachment"]?.trimmed,
                  !rawIdx.isEmpty,
                  rawIdx.allSatisfy({ $0.isASCII && $0.isNumber }),
                  let idx = Int(rawIdx),
                  seen.insert(idx).inserted else {
                continue
            }
            let rawAria = attrs["aria-label"].map(decodeHTMLEntities)?.trimmed
            let aria = (rawAria?.isEmpty == false) ? rawAria : nil
            descriptors.append(InlineAttachmentDescriptor(idx: idx, ariaLabel: aria))
        }
        return descriptors
    }

    static func imageNumberMap(for attachments: [Attachment]) -> [Int: Int] {
        let imageIndices = attachments.filter(\.isImage).map(\.idx)
        return imageNumberMap(forIndices: imageIndices)
    }

    static func imageNumberMap(forIndices indices: [Int]) -> [Int: Int] {
        let sortedUnique = Array(Set(indices)).sorted()
        var map: [Int: Int] = [:]
        map.reserveCapacity(sortedUnique.count)
        for (offset, idx) in sortedUnique.enumerated() {
            map[idx] = offset + 1
        }
        return map
    }

    static func hasOnlyInlineImages(richBody: String?) -> Bool {
        guard let html = richBody,
              html.utf16.count <= maxRichBodyUTF16Length,
              html.contains("data-chat-attachment") else {
            return false
        }
        let blocks = parseBlocks(html)
        var foundAttachment = false
        for block in blocks {
            for item in block.items {
                switch item {
                case .attachment:
                    foundAttachment = true
                case .text(let value):
                    if !value.trimmed.isEmpty { return false }
                case .emoji, .link:
                    return false
                case .lineBreak:
                    continue
                }
            }
        }
        return foundAttachment
    }

    // MARK: - Bubble Segments (Scheme A)

    static func buildBubbleSegments(message: Message, files: [Attachment]) -> [ChatBubbleSegment] {
        ChatParsedContentCache.shared.bubbleSegments(message: message, files: files) {
            buildBubbleSegmentsUncached(message: message, files: files)
        }
    }

    private static func buildBubbleSegmentsUncached(message: Message, files: [Attachment]) -> [ChatBubbleSegment] {
        let attachments = mergedAttachments(for: message, files: files)
        guard let rich = message.richBody,
              rich.utf16.count <= maxRichBodyUTF16Length,
              rich.contains("data-chat-attachment") else {
            return classicBubbleSegments(body: message.body, richBody: message.richBody, attachments: attachments)
        }

        // Pure-image messages sent from Web keep classic presentation (no [#N] badge or compact corners).
        if hasOnlyInlineImages(richBody: rich) {
            return attachments.map(ChatBubbleSegment.classicFile)
        }

        let byIdx = Dictionary(uniqueKeysWithValues: attachments.map { ($0.idx, $0) })
        let numbers = imageNumberMap(for: attachments)
        let blocks = parseBlocks(rich)

        var used = Set<Int>()
        var segments: [ChatBubbleSegment] = []
        var pendingBlankLine = false

        func appendRichText(_ rawTokens: [ChatRichInlineToken]) {
            let cleaned = normalizeRichTokens(rawTokens)
            guard !cleaned.isEmpty else { return }
            if pendingBlankLine, case .richText(let prevTokens)? = segments.last {
                segments[segments.count - 1] = .richText(normalizeRichTokens(prevTokens + [.text("\n\n")] + cleaned))
            } else {
                segments.append(.richText(cleaned))
            }
            pendingBlankLine = false
        }

        func appendCompactImages(_ items: [ChatNumberedAttachment]) {
            guard !items.isEmpty else { return }
            if case .compactImages(let existing)? = segments.last {
                segments[segments.count - 1] = .compactImages(existing + items)
            } else {
                segments.append(.compactImages(items))
            }
            pendingBlankLine = false
        }

        for block in blocks {
            var tokens: [ChatRichInlineToken] = []
            var blockImages: [ChatNumberedAttachment] = []
            var blockFiles: [Attachment] = []
            var hasMeaningfulContent = false

            for item in block.items {
                switch item {
                case .text(let value):
                    tokens.append(.text(value))
                    if !value.trimmed.isEmpty { hasMeaningfulContent = true }
                case .lineBreak:
                    tokens.append(.text("\n"))
                case .emoji(let key, let label, let fallback):
                    tokens.append(.emoji(key: key, label: label, fallbackText: fallback))
                    hasMeaningfulContent = true
                case .link(let display, let url):
                    tokens.append(.link(display: display, url: url))
                    hasMeaningfulContent = true
                case .attachment(let idx):
                    guard let att = byIdx[idx] else { continue }
                    if att.isImage {
                        let num = numbers[idx] ?? 1
                        if used.insert(idx).inserted {
                            blockImages.append(ChatNumberedAttachment(attachment: att, number: num))
                        }
                        tokens.append(.imageBadge(idx: idx, number: num, fileName: att.fileName))
                    } else if used.insert(idx).inserted {
                        blockFiles.append(att)
                    }
                }
            }

            if hasMeaningfulContent {
                appendRichText(tokens)
            } else if blockImages.isEmpty && blockFiles.isEmpty && block.isExplicitEmptyParagraph {
                if case .richText? = segments.last {
                    pendingBlankLine = true
                }
            }

            if !blockImages.isEmpty {
                appendCompactImages(blockImages)
            }
            for file in blockFiles {
                segments.append(.classicFile(file))
                pendingBlankLine = false
            }
        }

        // Fallback: append any attachments not referenced in richBody in idx order.
        for att in attachments where !used.contains(att.idx) {
            if att.isImage {
                let num = numbers[att.idx] ?? 1
                appendCompactImages([ChatNumberedAttachment(attachment: att, number: num)])
            } else {
                segments.append(.classicFile(att))
                pendingBlankLine = false
            }
        }

        if segments.isEmpty {
            let stripped = stripImagePlaceholders(message.body)
            return classicBubbleSegments(body: stripped, richBody: nil, attachments: attachments)
        }
        return segments
    }

    private static func classicBubbleSegments(
        body: String,
        richBody: String?,
        attachments: [Attachment]
    ) -> [ChatBubbleSegment] {
        var result: [ChatBubbleSegment] = []
        if !body.isEmpty {
            result.append(.plainText(body: body, richBody: richBody))
        }
        for att in attachments {
            result.append(.classicFile(att))
        }
        return result
    }

    // MARK: - Export Segments (Note / Todo / Orca)

    static func buildExportSegments(message: Message, files: [Attachment]) -> [ChatExportSegment] {
        let attachments = mergedAttachments(for: message, files: files)
        guard let rich = message.richBody,
              rich.utf16.count <= maxRichBodyUTF16Length,
              rich.contains("data-chat-attachment") else {
            var segments: [ChatExportSegment] = []
            let body = message.body.trimmed
            if !body.isEmpty {
                segments.append(.text(body))
            }
            for att in attachments {
                pushExportAttachment(&segments, att)
            }
            return segments
        }

        let byIdx = Dictionary(uniqueKeysWithValues: attachments.map { ($0.idx, $0) })
        let blocks = parseBlocks(rich)
        var used = Set<Int>()
        var segments: [ChatExportSegment] = []
        var hasText = false

        for block in blocks {
            var buffer = ""
            func flushBuffer() {
                let cleaned = buffer
                    .replacing(#/\n{3,}/#, with: "\n\n")
                    .trimmed
                buffer = ""
                guard !cleaned.isEmpty else { return }
                hasText = true
                if case .text(let prev)? = segments.last {
                    segments[segments.count - 1] = .text(prev + "\n\n" + cleaned)
                } else {
                    segments.append(.text(cleaned))
                }
            }

            for item in block.items {
                switch item {
                case .text(let value):
                    buffer += value
                case .lineBreak:
                    buffer += "\n"
                case .emoji(let key, let label, let fallback):
                    if let known = ChatEmoji.byKey[key] {
                        buffer += known.token
                    } else if !label.isEmpty {
                        buffer += "[\(label)]"
                    } else {
                        buffer += fallback
                    }
                case .link(let display, _):
                    buffer += display
                case .attachment(let idx):
                    flushBuffer()
                    guard let att = byIdx[idx], used.insert(idx).inserted else { continue }
                    pushExportAttachment(&segments, att)
                }
            }
            flushBuffer()
        }

        if !hasText {
            let fallbackText = stripImagePlaceholders(message.body)
            if !fallbackText.isEmpty {
                segments.insert(.text(fallbackText), at: 0)
            }
        }

        for att in attachments where !used.contains(att.idx) {
            pushExportAttachment(&segments, att)
        }
        return segments
    }

    private static func pushExportAttachment(_ segments: inout [ChatExportSegment], _ att: Attachment) {
        if att.isImage {
            if case .images(let list)? = segments.last {
                segments[segments.count - 1] = .images(list + [att])
            } else {
                segments.append(.images([att]))
            }
        } else {
            segments.append(.file(att))
        }
    }

    static func cleanTitleLine(for message: Message) -> String {
        let hasInline = !inlineAttachmentDescriptors(in: message.richBody).isEmpty
        if hasInline {
            let stripped = stripImagePlaceholders(message.body)
            if let line = firstNonEmptyLine(stripped) { return line }
            let export = buildExportSegments(message: message, files: [])
            for seg in export {
                if case .text(let value) = seg, let line = firstNonEmptyLine(value) {
                    return line
                }
            }
            return ""
        }
        return firstNonEmptyLine(message.body) ?? ""
    }

    private static func firstNonEmptyLine(_ text: String) -> String? {
        text.split(whereSeparator: \.isNewline)
            .map { String($0).trimmed }
            .first { !$0.isEmpty }
    }

    // MARK: - P0 Editing Helpers

    static func editableDraftText(for message: Message, files: [Attachment] = []) -> String {
        let descriptors = inlineAttachmentDescriptors(in: message.richBody)
        guard let rich = message.richBody, !descriptors.isEmpty else {
            return ChatEmoji.parts(message.body, rich: message.richBody).map { $0.1?.draftToken ?? $0.0 }.joined()
        }

        let numberByIdx = editingNumberMap(descriptors: descriptors, files: files)
        let blocks = parseBlocks(rich)
        var lines: [String] = []
        var fallbackCounter = 0

        for block in blocks {
            var raw = ""
            for item in block.items {
                switch item {
                case .text(let value):
                    raw += value
                case .lineBreak:
                    raw += "\n"
                case .emoji(let key, let label, let fallback):
                    if let known = ChatEmoji.byKey[key] {
                        raw += known.draftToken
                    } else if !label.isEmpty {
                        raw += "[\(label)]"
                    } else {
                        raw += fallback
                    }
                case .link(let display, _):
                    raw += display
                case .attachment(let idx):
                    let num: Int
                    if let mapped = numberByIdx[idx] {
                        num = mapped
                    } else {
                        fallbackCounter += 1
                        num = fallbackCounter
                    }
                    raw += "\u{0000}[图片 #\(num)]\u{0000}"
                }
            }
            lines.append(normalizeSentinelLine(raw))
        }

        while let first = lines.first, first.trimmed.isEmpty { lines.removeFirst() }
        while let last = lines.last, last.trimmed.isEmpty { lines.removeLast() }
        return lines.joined(separator: "\n")
    }

    static func buildPlainBodyWithImagePlaceholders(
        richBody: String,
        numberByIdx: [Int: Int]
    ) -> String {
        guard !richBody.isEmpty else { return "" }
        let blocks = parseBlocks(richBody)
        var hasNonImage = false
        for block in blocks {
            for item in block.items {
                switch item {
                case .text(let value):
                    if !value.trimmed.isEmpty { hasNonImage = true }
                case .emoji, .link:
                    hasNonImage = true
                case .attachment, .lineBreak:
                    continue
                }
            }
        }
        guard hasNonImage else { return "" }

        var fallbackCounter = 0
        var lines: [String] = []
        for block in blocks {
            var raw = ""
            for item in block.items {
                switch item {
                case .text(let value):
                    raw += value
                case .lineBreak:
                    raw += "\n"
                case .emoji(let key, let label, let fallback):
                    if let known = ChatEmoji.byKey[key] {
                        raw += known.token
                    } else if !label.isEmpty {
                        raw += "[\(label)]"
                    } else {
                        raw += fallback
                    }
                case .link(let display, _):
                    raw += display
                case .attachment(let idx):
                    let num: Int
                    if let mapped = numberByIdx[idx] {
                        num = mapped
                    } else {
                        fallbackCounter += 1
                        num = fallbackCounter
                    }
                    raw += "\u{0000}[图片 #\(num)]\u{0000}"
                }
            }
            lines.append(normalizeSentinelLine(raw))
        }

        while let first = lines.first, first.trimmed.isEmpty { lines.removeFirst() }
        while let last = lines.last, last.trimmed.isEmpty { lines.removeLast() }
        return lines.joined(separator: "\n").trimmed
    }

    static func buildEditedPayload(
        for message: Message,
        editedText: String,
        files: [Attachment] = []
    ) -> (body: String, richBody: String?) {
        let descriptors = inlineAttachmentDescriptors(in: message.richBody)
        guard !descriptors.isEmpty else {
            let outgoing = ChatEmoji.outgoing(editedText.trimmed)
            return (outgoing.text, outgoing.html)
        }

        let numberByIdx = editingNumberMap(descriptors: descriptors, files: files)
        var descriptorByNumber: [Int: InlineAttachmentDescriptor] = [:]
        for desc in descriptors {
            if let num = numberByIdx[desc.idx] {
                descriptorByNumber[num] = desc
            }
        }

        let normalizedInput = editedText
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        var rawLines = normalizedInput.components(separatedBy: "\n")
        while let first = rawLines.first, first.trimmed.isEmpty { rawLines.removeFirst() }
        while let last = rawLines.last, last.trimmed.isEmpty { rawLines.removeLast() }

        var placedIndices = Set<Int>()
        var htmlBlocks: [String] = []

        func renderTextChunkWithEmoji(_ chunk: String) -> String {
            guard !chunk.isEmpty else { return "" }
            return ChatEmoji.parts(chunk).map { text, item in
                guard let item else { return escapeHTML(text) }
                return "<span data-chat-emoji=\"\(escapeHTML(item.key))\" aria-label=\"\(escapeHTML(item.label))\">\(escapeHTML(item.token))</span>"
            }.joined()
        }

        func attachmentSpan(_ desc: InlineAttachmentDescriptor) -> String {
            if let aria = desc.ariaLabel, !aria.isEmpty {
                return "<span data-chat-attachment=\"\(desc.idx)\" aria-label=\"\(escapeHTML(aria))\"></span>"
            }
            return "<span data-chat-attachment=\"\(desc.idx)\"></span>"
        }

        for line in rawLines {
            if line.trimmed.isEmpty {
                htmlBlocks.append("<p></p>")
                continue
            }
            let matches = placeholderCaptureRegex.matches(in: line, range: NSRange(line.startIndex..., in: line))
            var cursor = line.startIndex
            var inner = ""
            for match in matches {
                guard let fullRange = Range(match.range, in: line),
                      let numRange = Range(match.range(at: 1), in: line),
                      let num = Int(line[numRange]) else {
                    continue
                }
                if cursor < fullRange.lowerBound {
                    inner += renderTextChunkWithEmoji(String(line[cursor..<fullRange.lowerBound]))
                }
                if let desc = descriptorByNumber[num] {
                    if placedIndices.insert(desc.idx).inserted {
                        inner += attachmentSpan(desc)
                    }
                    // Duplicate [图片 #N] for an already-placed attachment is stripped to avoid 409 and redundant markers.
                } else {
                    inner += escapeHTML(String(line[fullRange]))
                }
                cursor = fullRange.upperBound
            }
            if cursor < line.endIndex {
                inner += renderTextChunkWithEmoji(String(line[cursor...]))
            }
            let trimmedInner = inner.trimmingCharacters(in: CharacterSet(charactersIn: " \t"))
            if !trimmedInner.isEmpty {
                htmlBlocks.append("<p>\(inner)</p>")
            }
        }

        let unplaced = descriptors.filter { !placedIndices.contains($0.idx) }
        if !unplaced.isEmpty {
            htmlBlocks.append("<p>\(unplaced.map(attachmentSpan).joined())</p>")
        }

        let rich = htmlBlocks.joined()
        let plain = buildPlainBodyWithImagePlaceholders(richBody: rich, numberByIdx: numberByIdx)
        return (plain, rich.isEmpty ? nil : rich)
    }

    private static func editingNumberMap(
        descriptors: [InlineAttachmentDescriptor],
        files: [Attachment]
    ) -> [Int: Int] {
        var imageIndices = Set(files.filter(\.isImage).map(\.idx))
        let nonImageIndices = Set(files.filter { !$0.isImage }.map(\.idx))
        for desc in descriptors where !nonImageIndices.contains(desc.idx) {
            imageIndices.insert(desc.idx)
        }
        if imageIndices.isEmpty {
            imageIndices = Set(descriptors.map(\.idx))
        }
        return imageNumberMap(forIndices: Array(imageIndices))
    }

    private static func normalizeSentinelLine(_ raw: String) -> String {
        let ns = raw as NSString
        let matches = sentinelPlaceholderRegex.matches(in: raw, range: NSRange(location: 0, length: ns.length))
        guard !matches.isEmpty else {
            return raw.replacing(#/[ \t]{2,}/#, with: " ").replacing(#/[ \t]+$/#, with: "")
        }
        var out = ""
        var lastEnd = 0
        for match in matches {
            let range = match.range
            if range.location > lastEnd {
                out += ns.substring(with: NSRange(location: lastEnd, length: range.location - lastEnd))
            }
            let token = ns.substring(with: match.range(at: 1))
            let beforeScalar = range.location > 0 ? ns.character(at: range.location - 1) : 0
            let afterPos = range.location + range.length
            let afterScalar = afterPos < ns.length ? ns.character(at: afterPos) : 0
            let beforeChar = UnicodeScalar(beforeScalar).map(Character.init)
            let afterChar = UnicodeScalar(afterScalar).map(Character.init)
            let isAfterClosingPunct = afterChar.map {
                cjkClosingPunctuation.contains($0) || asciiClosingPunctuation.contains($0)
            } ?? false
            let isBeforeOpeningPunct = beforeChar.map { cjkOpeningPunctuation.contains($0) } ?? false
            let needSpaceBefore = range.location > 0 && !isHorizontalOrSentinel(beforeScalar) && !isBeforeOpeningPunct
            let needSpaceAfter = afterPos < ns.length && !isHorizontalOrSentinel(afterScalar) && !isAfterClosingPunct
            out += (needSpaceBefore ? " " : "") + token + (needSpaceAfter ? " " : "")
            lastEnd = afterPos
        }
        if lastEnd < ns.length {
            out += ns.substring(from: lastEnd)
        }
        out = out.replacingOccurrences(of: "\u{0000}", with: "")
        out = out.replacing(#/[ \t]{2,}/#, with: " ")
        out = out.replacing(#/[ \t]+$/#, with: "")
        return out
    }

    private static func isHorizontalOrSentinel(_ codeUnit: unichar) -> Bool {
        codeUnit == 0 || codeUnit == 0x20 || codeUnit == 0x09 || codeUnit == 0x0A || codeUnit == 0x0D
    }

    // MARK: - Rich Token Normalization

    private static func normalizeRichTokens(_ tokens: [ChatRichInlineToken]) -> [ChatRichInlineToken] {
        var merged: [ChatRichInlineToken] = []
        for token in tokens {
            switch token {
            case .text(let value):
                guard !value.isEmpty else { continue }
                if case .text(let prev)? = merged.last {
                    merged[merged.count - 1] = .text(prev + value)
                } else {
                    merged.append(.text(value))
                }
            default:
                merged.append(token)
            }
        }
        // Trim leading/trailing newlines and stray outer whitespace on edge text tokens.
        while let first = merged.first {
            if case .text(let value) = first {
                let trimmedLeading = value.replacing(#/^[\s\r\n]+/#, with: "")
                if trimmedLeading.isEmpty {
                    merged.removeFirst()
                } else {
                    merged[0] = .text(trimmedLeading)
                    break
                }
            } else {
                break
            }
        }
        while let last = merged.last {
            if case .text(let value) = last {
                let trimmedTrailing = value.replacing(#/[\s\r\n]+$/#, with: "")
                if trimmedTrailing.isEmpty {
                    merged.removeLast()
                } else {
                    merged[merged.count - 1] = .text(trimmedTrailing)
                    break
                }
            } else {
                break
            }
        }
        // Strip stray horizontal whitespace between an inline [#N] badge and CJK closing punctuation.
        if merged.count >= 2 {
            var tightened: [ChatRichInlineToken] = []
            tightened.reserveCapacity(merged.count)
            for index in merged.indices {
                let current = merged[index]
                if case .text(let text) = current,
                   case .imageBadge? = tightened.last {
                    let stripped = text.replacing(#/^[ \t]+/#, with: "")
                    if let first = stripped.first, cjkClosingPunctuation.contains(first) {
                        tightened.append(.text(stripped))
                        continue
                    }
                }
                tightened.append(current)
            }
            return tightened
        }
        return merged
    }

    // MARK: - Lightweight HTML Tokenizer & Block Parser

    private enum HTMLToken {
        case text(String)
        case openTag(name: String, attrs: [String: String], selfClosing: Bool)
        case closeTag(name: String)
    }

    private enum InlineNode {
        case text(String)
        case lineBreak
        case emoji(key: String, label: String, fallback: String)
        case link(display: String, url: URL)
        case attachment(idx: Int)
    }

    private struct BlockNode {
        var items: [InlineNode] = []
        var isExplicitEmptyParagraph = false
    }

    private static let blockTags: Set<String> = ["p", "div", "li", "blockquote", "pre", "ul", "ol"]
    private static let contentBlockTags: Set<String> = ["p", "div", "li", "blockquote", "pre"]

    private static func tokenizeHTML(_ html: String) -> [HTMLToken] {
        var tokens: [HTMLToken] = []
        var cursor = html.startIndex

        while cursor < html.endIndex {
            guard let ltIndex = html[cursor...].firstIndex(of: "<") else {
                let tail = String(html[cursor...])
                if !tail.isEmpty { tokens.append(.text(tail)) }
                break
            }
            if ltIndex > cursor {
                tokens.append(.text(String(html[cursor..<ltIndex])))
            }
            let afterLT = html.index(after: ltIndex)
            guard afterLT < html.endIndex else {
                tokens.append(.text(String(html[ltIndex...])))
                break
            }
            // HTML comment <!-- ... -->
            if html[afterLT...].hasPrefix("!--"),
               let commentEnd = html[afterLT...].range(of: "-->") {
                cursor = commentEnd.upperBound
                continue
            }
            let firstChar = html[afterLT]
            let isClosing = firstChar == "/"
            let nameCheckIdx = isClosing ? html.index(after: afterLT) : afterLT
            guard nameCheckIdx < html.endIndex, html[nameCheckIdx].isASCII && html[nameCheckIdx].isLetter else {
                // Not a valid tag; treat "<" as literal text.
                tokens.append(.text("<"))
                cursor = afterLT
                continue
            }
            guard let gtIndex = findTagClose(in: html, from: afterLT) else {
                tokens.append(.text(String(html[ltIndex...])))
                break
            }
            let rawInside = String(html[afterLT..<gtIndex])
            if isClosing {
                let name = String(rawInside.dropFirst())
                    .trimmed
                    .split(whereSeparator: \.isWhitespace)
                    .first
                    .map { String($0).lowercased() } ?? ""
                if !name.isEmpty {
                    tokens.append(.closeTag(name: name))
                }
            } else {
                let trimmedInside = rawInside.trimmed
                let selfClosing = trimmedInside.hasSuffix("/")
                let body = selfClosing ? String(trimmedInside.dropLast()).trimmed : trimmedInside
                let splitIdx = body.firstIndex(where: \.isWhitespace) ?? body.endIndex
                let name = String(body[..<splitIdx]).lowercased()
                let attrString = splitIdx < body.endIndex ? String(body[splitIdx...]) : ""
                let attrs = parseAttributes(attrString)
                tokens.append(.openTag(name: name, attrs: attrs, selfClosing: selfClosing))
            }
            cursor = html.index(after: gtIndex)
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
        let matches = attrRegex.matches(in: raw, range: NSRange(location: 0, length: ns.length))
        for match in matches {
            let key = ns.substring(with: match.range(at: 1)).lowercased()
            let value: String
            if match.range(at: 2).location != NSNotFound {
                value = ns.substring(with: match.range(at: 2))
            } else if match.range(at: 3).location != NSNotFound {
                value = ns.substring(with: match.range(at: 3))
            } else if match.range(at: 4).location != NSNotFound {
                value = ns.substring(with: match.range(at: 4))
            } else {
                value = ""
            }
            if attrs[key] == nil {
                attrs[key] = value
            }
        }
        return attrs
    }

    private static func parseBlocks(_ html: String) -> [BlockNode] {
        let tokens = tokenizeHTML(html)
        var blocks: [BlockNode] = []
        var current = BlockNode()
        var currentHasExplicitBlock = false

        func flushCurrent(explicitEmpty: Bool = false) {
            if !current.items.isEmpty {
                let onlyBreak = current.items.allSatisfy {
                    if case .lineBreak = $0 { return true }
                    if case .text(let s) = $0 { return s.trimmed.isEmpty }
                    return false
                }
                if onlyBreak && currentHasExplicitBlock {
                    blocks.append(BlockNode(items: [], isExplicitEmptyParagraph: true))
                } else if !onlyBreak || !current.items.isEmpty {
                    let hasNonWhitespace = current.items.contains {
                        if case .text(let s) = $0 { return !s.trimmed.isEmpty }
                        if case .lineBreak = $0 { return false }
                        return true
                    }
                    if hasNonWhitespace {
                        blocks.append(current)
                    } else if currentHasExplicitBlock {
                        blocks.append(BlockNode(items: [], isExplicitEmptyParagraph: true))
                    }
                }
            } else if explicitEmpty {
                blocks.append(BlockNode(items: [], isExplicitEmptyParagraph: true))
            }
            current = BlockNode()
            currentHasExplicitBlock = false
        }

        var i = 0
        while i < tokens.count {
            let token = tokens[i]
            switch token {
            case .text(let raw):
                let decoded = decodeHTMLEntities(raw)
                if !decoded.isEmpty {
                    current.items.append(.text(decoded))
                }
                i += 1

            case .openTag(let name, let attrs, let selfClosing):
                if name == "br" {
                    current.items.append(.lineBreak)
                    i += 1
                    continue
                }

                if blockTags.contains(name) {
                    flushCurrent(explicitEmpty: false)
                    if contentBlockTags.contains(name) {
                        currentHasExplicitBlock = true
                    }
                    i += 1
                    continue
                }

                if let rawIdx = attrs["data-chat-attachment"]?.trimmed,
                   !rawIdx.isEmpty,
                   rawIdx.allSatisfy({ $0.isASCII && $0.isNumber }),
                   let idx = Int(rawIdx) {
                    current.items.append(.attachment(idx: idx))
                    i += 1
                    if !selfClosing {
                        // Skip inner fallback content up to matching closing tag.
                        var depth = 1
                        while i < tokens.count && depth > 0 {
                            switch tokens[i] {
                            case .openTag(let nestedName, _, let nestedSelf) where nestedName == name && !nestedSelf:
                                depth += 1
                            case .closeTag(let closeName) where closeName == name:
                                depth -= 1
                            default:
                                break
                            }
                            i += 1
                        }
                    }
                    continue
                }

                if let emojiKey = attrs["data-chat-emoji"].map(decodeHTMLEntities)?.trimmed,
                   !emojiKey.isEmpty {
                    let aria = attrs["aria-label"].map(decodeHTMLEntities)?.trimmed ?? ""
                    var innerText = ""
                    i += 1
                    if !selfClosing {
                        var depth = 1
                        while i < tokens.count && depth > 0 {
                            switch tokens[i] {
                            case .text(let s) where depth == 1:
                                innerText += decodeHTMLEntities(s)
                            case .openTag(let nestedName, _, let nestedSelf) where nestedName == name && !nestedSelf:
                                depth += 1
                            case .closeTag(let closeName) where closeName == name:
                                depth -= 1
                            default:
                                break
                            }
                            i += 1
                        }
                    }
                    let cleanedInner = innerText.trimmed
                    let strippedLabel = cleanedInner.replacing(#/^\[|\]$/#, with: "")
                    let label = !aria.isEmpty ? aria : strippedLabel
                    let fallback = !cleanedInner.isEmpty ? cleanedInner : (label.isEmpty ? "" : "[\(label)]")
                    current.items.append(.emoji(key: emojiKey, label: label, fallback: fallback))
                    continue
                }

                if name == "a", let rawHref = attrs["href"] {
                    let href = decodeHTMLEntities(rawHref)
                    var display = ""
                    var innerNodes: [InlineNode] = []
                    i += 1
                    if !selfClosing {
                        while i < tokens.count {
                            if case .closeTag(let closeName) = tokens[i], closeName == "a" {
                                i += 1
                                break
                            }
                            switch tokens[i] {
                            case .text(let s):
                                let decoded = decodeHTMLEntities(s)
                                display += decoded
                                innerNodes.append(.text(decoded))
                            case .openTag(let nestedName, let nestedAttrs, let nestedSelf):
                                if nestedName == "br" {
                                    display += "\n"
                                    innerNodes.append(.lineBreak)
                                } else if let rawIdx = nestedAttrs["data-chat-attachment"]?.trimmed,
                                          !rawIdx.isEmpty,
                                          rawIdx.allSatisfy({ $0.isASCII && $0.isNumber }),
                                          let idx = Int(rawIdx) {
                                    innerNodes.append(.attachment(idx: idx))
                                    if !nestedSelf {
                                        var d = 1
                                        while i + 1 < tokens.count && d > 0 {
                                            i += 1
                                            if case .openTag(let n, _, let sc) = tokens[i], n == nestedName && !sc { d += 1 }
                                            else if case .closeTag(let c) = tokens[i], c == nestedName { d -= 1 }
                                        }
                                    }
                                }
                            case .closeTag:
                                break
                            }
                            i += 1
                        }
                    }
                    let trimmedDisplay = display.trimmed
                    let hasNestedAttachment = innerNodes.contains {
                        if case .attachment = $0 { return true }
                        return false
                    }
                    if !hasNestedAttachment,
                       !trimmedDisplay.isEmpty,
                       let safeURL = sanitizeAnchorURL(href: href, display: trimmedDisplay) {
                        current.items.append(.link(display: display, url: safeURL))
                    } else {
                        current.items.append(contentsOf: innerNodes)
                    }
                    continue
                }

                // Other inline formatting tags (strong/b/em/i/u/s/code/span) are unwrapped to preserve inner text.
                i += 1

            case .closeTag(let name):
                if blockTags.contains(name) {
                    let wasEmpty = currentHasExplicitBlock && current.items.isEmpty
                    flushCurrent(explicitEmpty: wasEmpty)
                }
                i += 1
            }
        }
        flushCurrent(explicitEmpty: false)
        return blocks
    }

    private static func sanitizeAnchorURL(href: String, display: String) -> URL? {
        guard let url = TextLinkParser.sanitizeURL(href, allowMailto: true) else { return nil }
        let lowerDisplay = display.trimmed.lowercased()
        if lowerDisplay.hasPrefix("http://") || lowerDisplay.hasPrefix("https://") || lowerDisplay.hasPrefix("www.") {
            guard let displayURL = TextLinkParser.sanitizeURL(display, allowMailto: false),
                  displayURL.absoluteString == url.absoluteString else {
                return nil
            }
        }
        return url
    }
}
