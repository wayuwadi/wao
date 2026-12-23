import Foundation

enum NoteChatShareError: LocalizedError, Equatable {
    case unsynced, notOwned, bodyUnavailable, empty, tooLarge

    var errorDescription: String? {
        switch self {
        case .unsynced: return "请先保存并同步后重试"
        case .notOwned: return "只能分享自己已保存的小记"
        case .bodyUnavailable: return "小记正文尚未加载，请稍后重试"
        case .empty: return "这篇小记没有可分享的文字正文"
        case .tooLarge: return "正文超过聊天附件的 20 MiB 限制"
        }
    }
}

/// 小记「分享到聊天」的文字副本。消息格式必须与 wao-web `chatSnapshot.ts` 的 `snapshot('note', …)` 一致，
/// 这样网页端和 `ChatCard(.snapshot)` 都能把它识别为小记卡片：
/// - 消息正文：`[小记] 标题\n摘要`，标题至多 160 个字符，摘要至多 96 个字符，空白折叠为单个空格。
/// - 附件：`wao-note-v1-<小记 id>.txt`，内容为 `标题\n\n正文`，仅含文字，不含图片，不同步后续修改。
struct NoteChatSnapshot: Equatable {
    static let maxBytes = 20 * 1024 * 1024
    static let untitled = "未命名小记"

    let noteID: String
    let title: String
    let text: String
    let body: String
    let fileName: String
    let data: Data

    init(note: Note, member: String) throws {
        guard note.id.wholeMatch(of: #/[a-zA-Z0-9_-]{1,128}/#) != nil else { throw NoteChatShareError.unsynced }
        guard note.kbId == "kb-notes", note.author == member else { throw NoteChatShareError.notOwned }
        guard note.bodyLoaded != false else { throw NoteChatShareError.bodyUnavailable }
        // 与网页一致只分享文字：renderedBody.summary 已经去掉图片 Markdown。
        let text = note.renderedBody.summary.trimmed
        guard !text.isEmpty else { throw NoteChatShareError.empty }
        let collapsedTitle = Self.collapsed(note.title ?? "")
        let title = collapsedTitle.isEmpty ? Self.untitled : String(collapsedTitle.prefix(160))
        let excerpt = String(Self.collapsed(text).prefix(96))
        let data = Data((title + "\n\n" + text).utf8)
        guard data.count <= Self.maxBytes else { throw NoteChatShareError.tooLarge }
        noteID = note.id
        self.title = title
        self.text = text
        body = "[小记] " + title + "\n" + excerpt
        fileName = "wao-note-v1-" + note.id + ".txt"
        self.data = data
    }

    private static func collapsed(_ value: String) -> String {
        value.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// `POST /api/conversations/{room}/files` 的 multipart 载荷，字段与网页 `send(room, {nonce, body}, file)` 一致。
    func multipart(nonce: String, boundary: String) -> Data {
        var payload = Data()
        func add(_ value: String) { payload.append(contentsOf: value.utf8) }
        add("--\(boundary)\r\nContent-Disposition: form-data; name=\"nonce\"\r\n\r\n\(nonce)\r\n")
        add("--\(boundary)\r\nContent-Disposition: form-data; name=\"body\"\r\n\r\n\(body)\r\n")
        add("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(fileName)\"\r\nContent-Type: text/plain\r\n\r\n")
        payload.append(data)
        add("\r\n--\(boundary)--\r\n")
        return payload
    }
}

struct NoteChatShareOutcome: Equatable {
    struct Failure: Equatable {
        let message: String
        /// 小记卡片已送达，只有附带留言失败时为 true，重试只补发留言，不会重复发卡片。
        let cardSent: Bool
    }
    var delivered: [String] = []
    var failed: [String: Failure] = [:]
}

/// 多个会话的逐个投递与重试状态。每个会话的卡片和留言各用固定 nonce，
/// 重试时服务端按 nonce 去重，不会重复投递已经成功的消息。
@MainActor
final class NoteChatShareDelivery {
    private struct Entry {
        var cardNonce = String.requestID
        var messageNonce = String.requestID
        var messageText: String?
        var cardSent = false
        var messageSent = false
    }

    let snapshot: NoteChatSnapshot
    private var entries: [String: Entry] = [:]

    init(snapshot: NoteChatSnapshot) { self.snapshot = snapshot }

    func deliver(
        to rooms: [String],
        message: String,
        postCard: (_ snapshot: NoteChatSnapshot, _ nonce: String, _ room: String) async throws -> Void,
        postMessage: (_ text: String, _ nonce: String, _ room: String) async throws -> Void
    ) async -> NoteChatShareOutcome {
        var outcome = NoteChatShareOutcome()
        let note = message.trimmed
        for room in rooms {
            var entry = entries[room] ?? Entry()
            do {
                if !entry.cardSent {
                    try await postCard(snapshot, entry.cardNonce, room)
                    entry.cardSent = true
                    entries[room] = entry
                }
                if !note.isEmpty, !entry.messageSent {
                    // 留言改过就换 nonce，避免服务端把新内容当成旧消息的重试。
                    if let last = entry.messageText, last != note { entry.messageNonce = .requestID }
                    entry.messageText = note
                    entries[room] = entry
                    try await postMessage(note, entry.messageNonce, room)
                    entry.messageSent = true
                    entries[room] = entry
                }
                outcome.delivered.append(room)
            } catch {
                entries[room] = entry
                outcome.failed[room] = NoteChatShareOutcome.Failure(message: error.localizedDescription, cardSent: entry.cardSent)
            }
        }
        return outcome
    }
}
