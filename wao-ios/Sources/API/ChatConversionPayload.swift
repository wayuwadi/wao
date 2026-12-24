import Foundation

enum ChatConversionPayload {
    private static let genericImageExtPattern = #/\.(?i:png|jpe?g|gif|webp|bmp)$/#
    private static let genericImageStemPattern = try! NSRegularExpression(
        pattern: #"^(?:image|img|photo|picture|pic|clipboard|paste|pasted(?:[-_ ]?image)?|screenshot|screen[-_ ]?shot|capture|blob|untitled|wao截图|微信图片|图片|截图|截屏|照片|未命名)(?:[-_ .]*(?:\d+|\(\d+\)|copy|副本|at[-_ .\d]+|@\dx))*$"#,
        options: [.caseInsensitive]
    )
    private static let cameraImageStemPattern = try! NSRegularExpression(
        pattern: #"^(?:wx|img|pxl|dsc|dcim)[-_]?\d[\d_-]*(?:@\dx)?$"#,
        options: [.caseInsensitive]
    )

    private static let maxTitleLength = 80

    private static func normalizedMessages(_ messages: [Message]) -> [Message] {
        var seen = Set<Int>()
        var valid: [Message] = []
        for message in messages where !message.recalled && message.seq > 0 {
            if seen.insert(message.seq).inserted {
                valid.append(message)
            }
        }
        return valid.sorted { $0.seq < $1.seq }
    }

    static func attachmentKey(seq: Int, idx: Int) -> String {
        "\(seq):\(idx)"
    }

    static func fileURL(room: String, seq: Int, idx: Int) -> String {
        idx > 0 ? "/api/conversations/\(room)/files/\(seq)/\(idx)" : "/api/conversations/\(room)/files/\(seq)"
    }

    static func isGenericImageFileName(_ fileName: String) -> Bool {
        let trimmed = fileName.trimmed
        guard !trimmed.isEmpty, trimmed.contains(genericImageExtPattern) else { return false }
        let stem = trimmed.replacing(genericImageExtPattern, with: "").trimmed
        guard !stem.isEmpty else { return true }
        let range = NSRange(stem.startIndex..., in: stem)
        return genericImageStemPattern.firstMatch(in: stem, range: range) != nil
            || cameraImageStemPattern.firstMatch(in: stem, range: range) != nil
    }

    static func attachments(for message: Message, in filesBySeq: [Int: [Attachment]]) -> [Attachment] {
        var list = (filesBySeq[message.seq] ?? []).sorted { $0.idx < $1.idx }
        if let name = message.fileName?.trimmed, !name.isEmpty, !list.contains(where: { $0.idx == 0 }) {
            list.insert(Attachment(seq: message.seq, idx: 0, fileName: name, mediaType: message.mediaType), at: 0)
        }
        return list.sorted { $0.idx < $1.idx }
    }

    static func imageAttachments(in messages: [Message], filesBySeq: [Int: [Attachment]]) -> [Attachment] {
        var seen = Set<String>()
        var result: [Attachment] = []
        for message in normalizedMessages(messages) {
            for att in attachments(for: message, in: filesBySeq) where att.isImage {
                let key = attachmentKey(seq: message.seq, idx: att.idx)
                if seen.insert(key).inserted {
                    result.append(att)
                }
            }
        }
        return result
    }

    static func escapeMarkdownLabel(_ name: String) -> String {
        let clean = name
            .replacingOccurrences(of: "[", with: "\\[")
            .replacingOccurrences(of: "]", with: "\\]")
            .components(separatedBy: .newlines)
            .joined(separator: " ")
            .trimmed
        return clean.isEmpty ? "附件" : clean
    }

    private static func formatAttachmentMarkdown(
        room: String,
        seq: Int,
        att: Attachment,
        imageUrls: [String: String]
    ) -> String {
        let label = escapeMarkdownLabel(att.fileName)
        if att.isImage {
            let url = imageUrls[attachmentKey(seq: seq, idx: att.idx)] ?? fileURL(room: room, seq: seq, idx: att.idx)
            return "![\(label)](\(url))"
        }
        return "[附件 · \(label)](\(fileURL(room: room, seq: seq, idx: att.idx)))"
    }

    private static func buildMessageContent(
        room: String,
        message: Message,
        attachments: [Attachment],
        imageUrls: [String: String]
    ) -> String {
        let segments = ChatRichMedia.buildExportSegments(message: message, files: attachments)
        var parts: [String] = []
        for segment in segments {
            switch segment {
            case .text(let text):
                let clean = text.trimmed
                if !clean.isEmpty { parts.append(clean) }
            case .images(let items):
                for att in items {
                    parts.append(formatAttachmentMarkdown(room: room, seq: message.seq, att: att, imageUrls: imageUrls))
                }
            case .file(let att):
                parts.append(formatAttachmentMarkdown(room: room, seq: message.seq, att: att, imageUrls: imageUrls))
            }
        }
        return parts.joined(separator: "\n\n").trimmed
    }

    private static func firstNonEmptyLine(_ text: String) -> String {
        text.split(whereSeparator: \.isNewline).map { String($0).trimmed }.first { !$0.isEmpty } ?? ""
    }

    private static func truncateNoteTitle(_ raw: String, limit: Int = 30) -> String {
        let clean = raw.trimmed
        guard !clean.isEmpty else { return "" }
        return clean.count > limit ? String(clean.prefix(limit)) + "…" : clean
    }

    private static func pickAttachmentTitle(_ attachments: [Attachment]) -> String {
        for att in attachments {
            if !att.isImage || !isGenericImageFileName(att.fileName) {
                let name = att.fileName.trimmed
                if !name.isEmpty { return name }
            }
        }
        return ""
    }

    static func imageFallbackTitle(roomTitle: String?, imageCount: Int, kind: String) -> String {
        let room = (roomTitle ?? "").trimmed
        let suffix = imageCount > 1 ? "\(kind)（\(imageCount) 张）" : kind
        let combined = room.isEmpty ? suffix : "\(room) · \(suffix)"
        return String(combined.prefix(maxTitleLength))
    }

    static func buildTodo(
        messages: [Message],
        room: String,
        roomTitle: String? = nil,
        filesBySeq: [Int: [Attachment]] = [:],
        imageUrls: [String: String] = [:]
    ) -> (title: String, desc: String) {
        let valid = normalizedMessages(messages)
        guard !valid.isEmpty else { return ("", "") }

        var title = ""
        for message in valid {
            let line = ChatRichMedia.cleanTitleLine(for: message)
            if !line.isEmpty {
                title = String(line.prefix(maxTitleLength))
                break
            }
        }

        if title.isEmpty {
            let allAttachments = valid.flatMap { attachments(for: $0, in: filesBySeq) }
            let meaningful = pickAttachmentTitle(allAttachments)
            if !meaningful.isEmpty {
                title = String(meaningful.prefix(maxTitleLength))
            } else {
                let imageCount = allAttachments.filter(\.isImage).count
                title = imageCount > 0
                    ? imageFallbackTitle(roomTitle: roomTitle, imageCount: imageCount, kind: "图片待办")
                    : "附件"
            }
        }

        let desc = valid.map { message in
            let header = "\(message.author) · \(message.createdAt)"
            let content = buildMessageContent(
                room: room,
                message: message,
                attachments: attachments(for: message, in: filesBySeq),
                imageUrls: imageUrls
            )
            return [header, content].filter { !$0.isEmpty }.joined(separator: "\n\n")
        }.joined(separator: "\n\n")

        return (title, desc)
    }

    static func buildNote(
        messages: [Message],
        room: String,
        roomTitle: String? = nil,
        filesBySeq: [Int: [Attachment]] = [:],
        imageUrls: [String: String] = [:]
    ) -> (title: String, markdown: String) {
        let valid = normalizedMessages(messages)
        guard !valid.isEmpty else { return ("", "") }

        let roomName = (roomTitle ?? "").trimmed
        if valid.count == 1, let only = valid.first {
            let atts = attachments(for: only, in: filesBySeq)
            let markdown = buildMessageContent(room: room, message: only, attachments: atts, imageUrls: imageUrls)
            let imageCount = atts.filter(\.isImage).count
            let fallback = String((roomName.isEmpty ? "未命名小记" : "\(roomName) · 讨论记录").prefix(maxTitleLength))
            let title: String
            let bodyLine = ChatRichMedia.cleanTitleLine(for: only)
            let meaningfulAtt = pickAttachmentTitle(atts)
            if let meta = only.meta, meta.kind == "orca_twin", meta.resolvedState == .succeeded {
                title = truncateNoteTitle(OrcaTwinPresentation.cardTitle(body: only.body, meta: meta))
            } else if !bodyLine.isEmpty {
                title = truncateNoteTitle(bodyLine)
            } else if !meaningfulAtt.isEmpty {
                title = truncateNoteTitle(meaningfulAtt)
            } else if imageCount > 0 {
                title = imageFallbackTitle(roomTitle: roomName, imageCount: imageCount, kind: "图片小记")
            } else {
                title = fallback
            }
            return (title, markdown)
        }

        let sections = valid.compactMap { message -> String? in
            let content = buildMessageContent(
                room: room,
                message: message,
                attachments: attachments(for: message, in: filesBySeq),
                imageUrls: imageUrls
            )
            guard !content.isEmpty else { return nil }
            if content.hasPrefix("![") || content.contains("\n") {
                return "[\(message.seq)] \(message.author)\n\n\(content)"
            }
            return "[\(message.seq)] \(message.author) · \(content)"
        }
        let hasAnyText = valid.contains { !ChatRichMedia.cleanTitleLine(for: $0).isEmpty }
        let allAttachments = valid.flatMap { attachments(for: $0, in: filesBySeq) }
        let meaningfulAtt = pickAttachmentTitle(allAttachments)
        let imageCount = allAttachments.filter(\.isImage).count
        let title: String
        if !hasAnyText && meaningfulAtt.isEmpty && imageCount > 0 {
            title = imageFallbackTitle(roomTitle: roomName, imageCount: imageCount, kind: "图片小记")
        } else {
            title = String((roomName.isEmpty ? "讨论记录" : "\(roomName) · 讨论记录").prefix(maxTitleLength))
        }
        return (title, sections.joined(separator: "\n\n"))
    }
}
