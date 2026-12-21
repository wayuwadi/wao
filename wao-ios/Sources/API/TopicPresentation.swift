import Foundation

struct TopicInlineCardSummary: Equatable {
    let roomId: String?
    let title: String
    let botName: String?
    let status: TopicStatus
    let replyCount: Int?
    let latestReplyPreview: String?
    let unread: Int
    let accessible: Bool

    var showsStatusBadge: Bool {
        status == .needsUser || status == .resolved
    }

    var replyCountText: String {
        if !accessible {
            return "私密话题 · 仅参与者可见"
        }
        if let replyCount {
            return replyCount > 0 ? "\(replyCount) 条回复" : "暂无回复"
        }
        return "话题讨论"
    }

    init(item: MessageConversionItem, room: Room?) {
        self.roomId = item.targetId
        self.accessible = item.accessible
        self.unread = room?.unread ?? 0

        let resolvedTitle = [room?.title.trimmed, item.targetTitle?.trimmed]
            .compactMap { $0 }
            .first { !$0.isEmpty }
        self.title = resolvedTitle ?? "话题讨论"

        self.botName = [room?.topic?.orcaBotName?.trimmed, item.meta?["label"]?.trimmed]
            .compactMap { $0 }
            .first { !$0.isEmpty }

        if let roomStatus = room?.topic?.topicStatus {
            self.status = roomStatus
        } else if let raw = item.targetStatus, let parsed = TopicStatus(rawValue: raw) {
            self.status = parsed
        } else {
            self.status = .open
        }

        if let room {
            let count = max(0, room.lastSeq - 1)
            self.replyCount = count
            if count > 0, let rawPreview = room.preview?.trimmed, !rawPreview.isEmpty {
                self.latestReplyPreview = room.previewText
            } else {
                self.latestReplyPreview = nil
            }
        } else {
            self.replyCount = nil
            self.latestReplyPreview = nil
        }
    }
}

struct TopicThreadSplit: Equatable {
    let rootMessage: Message?
    let replies: [Message]
    let replyCount: Int

    var dividerLabel: String {
        replyCount > 0 ? "\(replyCount) 条回复" : "暂无回复"
    }

    init(messages: [Message], hasEarlier: Bool, roomLastSeq: Int) {
        let root = messages.first(where: { $0.seq == 1 }) ?? (!hasEarlier ? messages.first : nil)
        self.rootMessage = root
        if let root {
            let remaining = messages.filter { $0.seq != root.seq }
            self.replies = remaining
            self.replyCount = max(remaining.count, max(0, roomLastSeq - root.seq))
        } else {
            self.replies = messages
            self.replyCount = max(messages.count, max(0, roomLastSeq - 1))
        }
    }
}

struct TopicInboxRowSummary: Equatable {
    let title: String
    let status: TopicStatus
    let visibleStatusBadge: TopicStatus?
    let botName: String?
    let subtitle: String

    init(room: Room, showPreview: Bool) {
        self.title = room.title.trimmed.isEmpty ? "未命名话题" : room.title
        let resolvedStatus = room.topic?.topicStatus ?? .open
        self.status = resolvedStatus
        self.visibleStatusBadge = (resolvedStatus == .needsUser || resolvedStatus == .resolved) ? resolvedStatus : nil
        self.botName = room.topic?.orcaBotName?.trimmed.isEmpty == false ? room.topic?.orcaBotName?.trimmed : nil

        let previewPart = showPreview
            ? room.previewText
            : (room.unread > 0 ? "有新消息" : "已隐藏消息内容")

        var parts: [String] = []
        if let parent = room.topic?.parentRoomTitle?.trimmed, !parent.isEmpty {
            parts.append("来自「\(parent)」")
        } else if let bot = self.botName {
            parts.append(bot)
        }
        if !previewPart.isEmpty {
            parts.append(previewPart)
        }
        self.subtitle = parts.joined(separator: " · ")
    }
}

enum TopicThreadPresentation {
    static func composerPlaceholder(isTopic: Bool, roomName: String, hasMedia: Bool) -> String {
        if hasMedia {
            return "添加文字说明（可选）"
        }
        if isTopic {
            return "回复话题..."
        }
        return "发送给 " + roomName
    }

    static func navigationTitle(isTopic: Bool, roomName: String, selecting: Bool, selectedCount: Int) -> String {
        if selecting {
            return "已选 \(selectedCount) 条"
        }
        let clean = roomName.trimmed
        if isTopic {
            return clean.isEmpty ? "话题" : clean
        }
        return clean
    }
}

struct ChatMentionToken: Equatable {
    let range: Range<String.Index>
    let query: String
}

struct TopicMentionCandidate: Equatable, Identifiable {
    enum Kind: Equatable {
        case member
        case orcaBot
    }

    let id: String
    let kind: Kind
    let name: String
    let memberId: String?
    let botId: String?
    let nodeId: String?
    let subtitle: String?
    let isBound: Bool
}

enum TopicMentionBuilder {
    private static let stopCharacters = CharacterSet.whitespacesAndNewlines
        .union(CharacterSet(charactersIn: "@＠，。；！？、,:;!?…\u{FFFC}"))

    private static func isEmailLocalChar(_ scalar: UnicodeScalar) -> Bool {
        let v = scalar.value
        return (v >= 0x30 && v <= 0x39)
            || (v >= 0x41 && v <= 0x5A)
            || (v >= 0x61 && v <= 0x7A)
            || scalar == "." || scalar == "_" || scalar == "%" || scalar == "+" || scalar == "-"
            || scalar == "@" || scalar == "＠"
    }

    static func tokenAtEnd(of text: String) -> ChatMentionToken? {
        guard !text.isEmpty else { return nil }
        var index = text.endIndex
        while index > text.startIndex {
            let prev = text.index(before: index)
            let ch = text[prev]
            if ch == "@" || ch == "＠" {
                if prev > text.startIndex {
                    let beforeAt = text.index(before: prev)
                    if let scalar = text[beforeAt].unicodeScalars.last, isEmailLocalChar(scalar) {
                        return nil
                    }
                }
                let query = String(text[index..<text.endIndex])
                return ChatMentionToken(range: prev..<text.endIndex, query: query)
            }
            if ch.unicodeScalars.contains(where: { stopCharacters.contains($0) }) {
                return nil
            }
            index = prev
        }
        return nil
    }

    static func candidates(
        isTopic: Bool,
        query: String,
        participants: [Inbox.Person],
        me: String,
        orcaNodes: [OrcaNode],
        boundTopic: TopicMeta?
    ) -> [TopicMentionCandidate] {
        let q = query.trimmed.lowercased()
        let members: [TopicMentionCandidate] = participants
            .filter { $0.memberId != me && (q.isEmpty || $0.name.lowercased().contains(q)) }
            .sorted { $0.memberId < $1.memberId }
            .map {
                TopicMentionCandidate(
                    id: "member:\($0.memberId)",
                    kind: .member,
                    name: $0.name,
                    memberId: $0.memberId,
                    botId: nil,
                    nodeId: nil,
                    subtitle: nil,
                    isBound: false
                )
            }

        guard isTopic else { return members }

        var bots: [TopicMentionCandidate] = []
        var byBotId: [String: Int] = [:]
        var byLowerName: [String: Int] = [:]

        func upsertBot(
            botId: String?,
            name: String,
            nodeId: String?,
            subtitle: String?,
            isBound: Bool
        ) {
            let cleanName = name.trimmed
            guard !cleanName.isEmpty else { return }
            let cleanId = botId?.trimmed
            let lowerName = cleanName.lowercased()
            let existingIndex = (cleanId.flatMap { !$0.isEmpty ? byBotId[$0] : nil }) ?? byLowerName[lowerName]
            if let idx = existingIndex {
                let cur = bots[idx]
                let mergedId = (cur.botId?.isEmpty == false ? cur.botId : cleanId)
                let merged = TopicMentionCandidate(
                    id: cur.id,
                    kind: .orcaBot,
                    name: cur.name,
                    memberId: nil,
                    botId: mergedId,
                    nodeId: cur.nodeId ?? nodeId,
                    subtitle: cur.subtitle ?? subtitle,
                    isBound: cur.isBound || isBound
                )
                bots[idx] = merged
                if let mergedId, !mergedId.isEmpty { byBotId[mergedId] = idx }
                return
            }
            let entry = TopicMentionCandidate(
                id: "orca:\(cleanId?.isEmpty == false ? cleanId! : cleanName)",
                kind: .orcaBot,
                name: cleanName,
                memberId: nil,
                botId: cleanId?.isEmpty == false ? cleanId : nil,
                nodeId: nodeId,
                subtitle: subtitle,
                isBound: isBound
            )
            let idx = bots.count
            bots.append(entry)
            if let cleanId, !cleanId.isEmpty { byBotId[cleanId] = idx }
            byLowerName[lowerName] = idx
        }

        if let boundName = boundTopic?.orcaBotName?.trimmed, !boundName.isEmpty {
            upsertBot(
                botId: boundTopic?.orcaBotId,
                name: boundName,
                nodeId: boundTopic?.orcaNodeId,
                subtitle: "当前话题已关联",
                isBound: true
            )
        }

        let boundId = boundTopic?.orcaBotId?.trimmed
        for entry in OrcaHandoffFormatter.aggregateBots(from: orcaNodes) where !entry.bot.paused {
            let host = entry.preferredNode
            upsertBot(
                botId: entry.bot.id,
                name: entry.bot.name,
                nodeId: host.deviceId,
                subtitle: "\(host.deviceLabel) · \(host.onlineState.label)",
                isBound: boundId == entry.bot.id
            )
        }

        let matchedBots = bots.filter { bot in
            guard !q.isEmpty else { return true }
            if bot.name.lowercased().contains(q) { return true }
            if let botId = bot.botId, botId.lowercased().contains(q) { return true }
            return false
        }
        return members + matchedBots
    }

    static func applying(_ candidate: TopicMentionCandidate, to text: String, token: ChatMentionToken) -> String {
        var next = text
        next.replaceSubrange(token.range, with: "@\(candidate.name) ")
        return next
    }
}
