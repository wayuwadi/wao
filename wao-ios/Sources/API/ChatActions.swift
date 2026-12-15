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
        func plain(_ value: Substring) -> String {
            String(value).replacingOccurrences(of: "&lt;", with: "<")
                .replacingOccurrences(of: "&gt;", with: ">")
                .replacingOccurrences(of: "&quot;", with: "\"")
                .replacingOccurrences(of: "&#39;", with: "'")
                .replacingOccurrences(of: "&amp;", with: "&")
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
                    guard let button = body.prefixMatch(of: #/<a href="([^"<>]+)">([^<>]+)<\/a>\s*/#),
                          let url = URL(string: plain(button.1)), url.scheme?.lowercased() == "https",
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
    var draftText: String {
        ChatEmoji.parts(body, rich: richBody).map { $0.1?.draftToken ?? $0.0 }.joined()
    }
    var inlineImages: [String] {
        (richBody ?? "").matches(of: #/\sdata-chat-attachment="([0-9]+)"/#).map { String($0.1) }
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

    init(_ message: Message, edit: ChatEdit?) {
        revision = edit?.revision ?? message.revision
        recall = edit == nil
        let outgoing = ChatEmoji.outgoing(edit?.text.trimmed ?? "")
        body = outgoing.text
        let images = message.inlineImages
        if recall || images.isEmpty { richBody = outgoing.html }
        else {
            let text = outgoing.html ?? "<p>" + body.replacingOccurrences(of: "&", with: "&amp;")
                .replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
                .replacingOccurrences(of: "\n", with: "<br>") + "</p>"
            richBody = text + images.map { "<span data-chat-attachment=\"\($0)\"></span>" }.joined()
        }
    }
}

extension APIClient {
    func change(_ room: String, message: Message, edit: ChatEdit?) async throws {
        _ = try await send("/api/conversations/\(room)/messages/\(message.seq)", method: .patch,
                           body: MessageChange(message, edit: edit), as: EmptyResponse.self)
    }

    func collect(_ message: Message) async throws {
        struct InboxTask: Encodable {
            let title, desc: String
            let project = ""
            let pr = "P2"
        }
        struct Created: Decodable { let id, project: String }
        let title = String((message.summary.trimmed.split(whereSeparator: \.isNewline).first ?? "附件").prefix(80))
        let description = [message.author + " · " + message.createdAt, message.body, message.fileName ?? ""]
            .filter { !$0.isEmpty }.joined(separator: "\n")
        let result: Created = try await send("/api/tasks", method: .post, body: InboxTask(title: title, desc: description))
        guard result.project.isEmpty, !result.id.isEmpty else { throw APIError.invalidResponse }
    }
}

struct ChatBotProfile: Decodable { let id: String; let avatarVersion: Int }
