import Foundation

/// Only recognize markup produced by GroupWebhookCard. Never load HTML or fetch remote assets.
struct GroupNotice {
    enum Part: Equatable { case paragraph(String), link(String, URL) }
    let title: String
    let parts: [Part]

    init?(_ message: Message) {
        guard message.senderId.hasPrefix("bot:"), !message.recalled, message.fileName == nil,
              let html = message.richBody, html.utf16.count <= 96000,
              let header = html.prefixMatch(of: #/<p><strong>([^<>]+)<\/strong><\/p>/#) else { return nil }
        // Spring HtmlUtils also emits named entities such as &middot; and &rarr;.
        // Decode a single reference at a time, never parse the message as Markdown or HTML.
        var decoded: [String: String] = [:]
        func plain(_ value: Substring) -> String {
            guard value.contains("&") else { return String(value) }
            return String(value).replacing(#/&(?:[A-Za-z][A-Za-z0-9]{1,31}|#[0-9]{1,8}|#[xX][0-9a-fA-F]{1,8});/#) { match in
                let entity = String(match.output)
                if let text = decoded[entity] { return text }
                guard let parsed = try? AttributedString(markdown: entity,
                    options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) else { return entity }
                let text = String(parsed.characters)
                decoded[entity] = text
                return text
            }
        }
        title = plain(header.1)
        var rest = html[header.range.upperBound...]
        var content: [Part] = []
        while !rest.isEmpty {
            guard let element = rest.prefixMatch(of: #/<p>((?:[^<]|<a href="[^"<>]+">[^<>]+<\/a>)+)<\/p>/#) else { return nil }
            var body = element.1
            if !body.contains("<") { content.append(.paragraph(plain(body))) }
            else {
                while !body.isEmpty {
                    guard let button = body.prefixMatch(of: #/<a href="([^"<>]+)">([^<>]+)<\/a>\s*/#) else { return nil }
                    let href = plain(button.1)
                    guard !href.contains(where: { $0.isWhitespace || $0.isNewline }),
                          let url = URL(string: href), url.scheme?.lowercased() == "https",
                          url.host?.isEmpty == false, url.user == nil, url.password == nil else { return nil }
                    content.append(.link(plain(button.2), url))
                    body = body[button.range.upperBound...]
                }
            }
            rest = rest[element.range.upperBound...]
        }
        guard !content.isEmpty else { return nil }
        parts = content
    }
}

struct ChatEdit: Codable {
    let revision: Int
    var text: String
}

extension Message {
    var inlineImageDescriptors: [InlineAttachmentDescriptor] {
        ChatRichMedia.inlineAttachmentDescriptors(in: richBody)
    }
    var inlineImages: [String] {
        inlineImageDescriptors.map { String($0.idx) }
    }
    var hasInlineAttachments: Bool {
        !inlineImageDescriptors.isEmpty
    }
    var draftText: String {
        ChatRichMedia.editableDraftText(for: self)
    }
    var canEdit: Bool {
        guard !recalled, taskCommentMention != true, !body.trimmed.isEmpty else { return false }
        return !(fileName?.hasPrefix("wao-") == true && fileName?.contains("-v1-") == true)
    }
}

struct MessageChange: Encodable {
    let revision: Int
    let recall: Bool
    let body: String
    let richBody: String?

    init(_ message: Message, edit: ChatEdit?, files: [Attachment] = []) {
        revision = edit?.revision ?? message.revision
        recall = edit == nil
        if recall {
            body = ""
            richBody = nil
            return
        }
        let payload = ChatRichMedia.buildEditedPayload(
            for: message,
            editedText: edit?.text ?? "",
            files: files
        )
        body = payload.body
        richBody = payload.richBody
    }
}

extension APIClient {
    func change(_ room: String, message: Message, edit: ChatEdit?, files: [Attachment] = []) async throws {
        _ = try await send("/api/conversations/\(room)/messages/\(message.seq)", method: .patch,
                           body: MessageChange(message, edit: edit, files: files), as: EmptyResponse.self)
    }

    func collect(_ message: Message) async throws {
        struct InboxTask: Encodable {
            let title, desc: String
            let project = ""
            let pr = "P2"
        }
        struct Created: Decodable { let id, project: String }
        let titleSource = message.hasInlineAttachments
            ? ChatRichMedia.cleanTitleLine(for: message)
            : String(message.summary.trimmed.split(whereSeparator: \.isNewline).first ?? "")
        let title = String((titleSource.isEmpty ? "附件" : titleSource).prefix(80))
        let description = [message.author + " · " + message.createdAt, message.body, message.fileName ?? ""]
            .filter { !$0.isEmpty }.joined(separator: "\n")
        let result: Created = try await send("/api/tasks", method: .post, body: InboxTask(title: title, desc: description))
        guard result.project.isEmpty, !result.id.isEmpty else { throw APIError.invalidResponse }
    }
}

struct ChatBotProfile: Codable, Equatable { let id: String; let avatarVersion: Int }
