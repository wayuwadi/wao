import Foundation

// MARK: - chat-branch-v1 Frozen Cross-End Protocol Models

enum ThreadAutoContinueTarget: String, Codable, Equatable, Hashable, CaseIterable {
    case twin = "twin"
    case ai = "ai"
    case none = "none"

    init(from decoder: Decoder) throws {
        let raw = (try? decoder.singleValueContainer().decode(String.self))?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        switch raw {
        case "twin": self = .twin
        case "ai": self = .ai
        default: self = .none
        }
    }
}

struct MessageThreadSummary: Codable, Equatable, Hashable {
    var rootSeq: Int
    var replyCount: Int
    var participantNames: [String]
    var latestReplyAt: String?
    var boundTwinBotId: String?
    var boundTwinName: String?
    var boundAi: Bool
    var generating: Bool

    private enum CodingKeys: String, CodingKey {
        case rootSeq, replyCount, participantNames, latestReplyAt
        case boundTwinBotId, boundTwinName, boundAi, generating
    }

    init(
        rootSeq: Int,
        replyCount: Int = 0,
        participantNames: [String] = [],
        latestReplyAt: String? = nil,
        boundTwinBotId: String? = nil,
        boundTwinName: String? = nil,
        boundAi: Bool = false,
        generating: Bool = false
    ) {
        self.rootSeq = rootSeq
        self.replyCount = max(0, replyCount)
        self.participantNames = participantNames.map(\.trimmed).filter { !$0.isEmpty }
        let cleanLatest = latestReplyAt?.trimmed
        self.latestReplyAt = (cleanLatest?.isEmpty == false) ? cleanLatest : nil
        let cleanBotId = boundTwinBotId?.trimmed
        self.boundTwinBotId = (cleanBotId?.isEmpty == false) ? cleanBotId : nil
        let cleanBotName = boundTwinName?.trimmed
        self.boundTwinName = (cleanBotName?.isEmpty == false) ? cleanBotName : nil
        self.boundAi = boundAi
        self.generating = generating
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        rootSeq = Self.decodeFlexibleInt(c, forKey: .rootSeq) ?? 0
        replyCount = max(0, Self.decodeFlexibleInt(c, forKey: .replyCount) ?? 0)
        let rawNames = (try? c.decodeIfPresent([String].self, forKey: .participantNames)) ?? []
        participantNames = rawNames.map(\.trimmed).filter { !$0.isEmpty }
        let rawLatest = (try? c.decodeIfPresent(String.self, forKey: .latestReplyAt))?.trimmed
        latestReplyAt = (rawLatest?.isEmpty == false) ? rawLatest : nil
        let rawBotId = (try? c.decodeIfPresent(String.self, forKey: .boundTwinBotId))?.trimmed
        boundTwinBotId = (rawBotId?.isEmpty == false) ? rawBotId : nil
        let rawBotName = (try? c.decodeIfPresent(String.self, forKey: .boundTwinName))?.trimmed
        boundTwinName = (rawBotName?.isEmpty == false) ? rawBotName : nil
        boundAi = Self.decodeFlexibleBool(c, forKey: .boundAi) ?? false
        generating = Self.decodeFlexibleBool(c, forKey: .generating) ?? false
    }

    private static func decodeFlexibleInt(
        _ c: KeyedDecodingContainer<CodingKeys>,
        forKey key: CodingKeys
    ) -> Int? {
        if let value = try? c.decodeIfPresent(Int.self, forKey: key) { return value }
        if let value = try? c.decodeIfPresent(Int64.self, forKey: key) { return Int(value) }
        if let raw = try? c.decodeIfPresent(String.self, forKey: key), let value = Int(raw.trimmed) { return value }
        return nil
    }

    private static func decodeFlexibleBool(
        _ c: KeyedDecodingContainer<CodingKeys>,
        forKey key: CodingKeys
    ) -> Bool? {
        if let value = try? c.decodeIfPresent(Bool.self, forKey: key) { return value }
        if let value = try? c.decodeIfPresent(Int.self, forKey: key) { return value != 0 }
        if let raw = try? c.decodeIfPresent(String.self, forKey: key) {
            switch raw.trimmed.lowercased() {
            case "true", "1", "yes": return true
            case "false", "0", "no": return false
            default: return nil
            }
        }
        return nil
    }

    var shouldShowPill: Bool {
        replyCount > 0 || generating
    }

    var hasBoundTwin: Bool {
        boundTwinBotId != nil
    }

    var hasBoundResponder: Bool {
        hasBoundTwin || boundAi
    }

    var defaultAutoContinueTarget: ThreadAutoContinueTarget {
        if boundTwinBotId != nil { return .twin }
        if boundAi { return .ai }
        return .none
    }

    var boundResponderLabel: String {
        if let boundTwinName, !boundTwinName.isEmpty { return boundTwinName }
        if boundTwinBotId != nil { return "数字分身" }
        if boundAi { return "WAO AI" }
        return ""
    }
}

struct ThreadMessagesPage: Codable, Equatable {
    let rootMessage: Message
    let originQuestion: Message?
    let messages: [Message]
    let hasMore: Bool
    let threadSummary: MessageThreadSummary?
    let attachments: [Attachment]?
    let reactions: [Reaction]?
    let conversions: [MessageConversionItem]?

    private enum CodingKeys: String, CodingKey {
        case rootMessage, originQuestion, messages, hasMore, threadSummary
        case attachments, reactions, conversions
    }

    init(
        rootMessage: Message,
        originQuestion: Message? = nil,
        messages: [Message] = [],
        hasMore: Bool = false,
        threadSummary: MessageThreadSummary? = nil,
        attachments: [Attachment]? = nil,
        reactions: [Reaction]? = nil,
        conversions: [MessageConversionItem]? = nil
    ) {
        self.rootMessage = rootMessage
        self.originQuestion = originQuestion
        self.messages = messages
        self.hasMore = hasMore
        self.threadSummary = threadSummary
        self.attachments = attachments
        self.reactions = reactions
        self.conversions = conversions
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        rootMessage = try c.decode(Message.self, forKey: .rootMessage)
        originQuestion = (try? c.decodeIfPresent(Message.self, forKey: .originQuestion)) ?? nil
        messages = (try? c.decodeIfPresent([Message].self, forKey: .messages)) ?? []
        hasMore = (try? c.decodeIfPresent(Bool.self, forKey: .hasMore)) ?? false
        threadSummary = (try? c.decodeIfPresent(MessageThreadSummary.self, forKey: .threadSummary)) ?? nil
        attachments = (try? c.decodeIfPresent([Attachment].self, forKey: .attachments)) ?? nil
        reactions = (try? c.decodeIfPresent([Reaction].self, forKey: .reactions)) ?? nil
        conversions = (try? c.decodeIfPresent([MessageConversionItem].self, forKey: .conversions)) ?? nil
    }
}

struct ThreadMessageEvent: Codable, Equatable {
    let roomId: String
    let rootSeq: Int
    let message: Message

    private enum CodingKeys: String, CodingKey {
        case roomId, rootSeq, message
    }

    init(roomId: String, rootSeq: Int, message: Message) {
        self.roomId = roomId
        self.rootSeq = rootSeq
        self.message = message
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        roomId = try c.decode(String.self, forKey: .roomId).trimmed
        if let seqInt = try? c.decode(Int.self, forKey: .rootSeq) {
            rootSeq = seqInt
        } else {
            rootSeq = Int(try c.decode(Int64.self, forKey: .rootSeq))
        }
        message = try c.decode(Message.self, forKey: .message)
    }
}

struct ThreadSummaryEvent: Codable, Equatable {
    let roomId: String
    let rootSeq: Int
    let threadSummary: MessageThreadSummary

    private enum CodingKeys: String, CodingKey {
        case roomId, rootSeq, threadSummary
    }

    init(roomId: String, rootSeq: Int, threadSummary: MessageThreadSummary) {
        self.roomId = roomId
        self.rootSeq = rootSeq
        self.threadSummary = threadSummary
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        roomId = try c.decode(String.self, forKey: .roomId).trimmed
        var summary = try c.decode(MessageThreadSummary.self, forKey: .threadSummary)
        let decodedRootSeq: Int
        if let seqInt = try? c.decodeIfPresent(Int.self, forKey: .rootSeq) {
            decodedRootSeq = seqInt
        } else if let seqInt64 = try? c.decodeIfPresent(Int64.self, forKey: .rootSeq) {
            decodedRootSeq = Int(seqInt64)
        } else {
            decodedRootSeq = summary.rootSeq
        }
        rootSeq = decodedRootSeq > 0 ? decodedRootSeq : summary.rootSeq
        if summary.rootSeq <= 0 {
            summary.rootSeq = rootSeq
        }
        threadSummary = summary
    }
}

struct SendThreadMessageRequest: Encodable, Equatable {
    let nonce: String
    let body: String
    let reply: Int?
    let richBody: String?
    let threadRootSeq: Int
    let autoContinueTarget: String
    let autoContinueTwinBotId: String?

    init(
        nonce: String,
        body: String,
        reply: Int? = nil,
        richBody: String? = nil,
        threadRootSeq: Int,
        autoContinueTarget: ThreadAutoContinueTarget,
        autoContinueTwinBotId: String? = nil
    ) {
        self.nonce = nonce
        self.body = body
        self.reply = reply
        self.richBody = richBody
        self.threadRootSeq = threadRootSeq
        self.autoContinueTarget = autoContinueTarget.rawValue
        if autoContinueTarget == .twin, let trimmed = autoContinueTwinBotId?.trimmed, !trimmed.isEmpty {
            self.autoContinueTwinBotId = trimmed
        } else {
            self.autoContinueTwinBotId = nil
        }
    }
}

struct ThreadResponderBinding: Equatable {
    let target: ThreadAutoContinueTarget
    let twinBotId: String?
    let displayName: String

    static let none = ThreadResponderBinding(target: .none, twinBotId: nil, displayName: "")

    var isBound: Bool { target != .none }
}

struct ChatBranchDestination: Hashable, Identifiable {
    let roomId: String
    let roomName: String
    let isDirect: Bool
    let rootSeq: Int
    let initialRootMessage: Message
    let initialOriginQuestion: Message?

    var id: String { "\(roomId)-\(rootSeq)" }

    init(
        roomId: String,
        roomName: String,
        isDirect: Bool,
        rootMessage: Message,
        originQuestion: Message? = nil
    ) {
        self.roomId = roomId
        self.roomName = roomName
        self.isDirect = isDirect
        self.rootSeq = rootMessage.seq
        self.initialRootMessage = rootMessage
        self.initialOriginQuestion = originQuestion
    }

    static func == (lhs: ChatBranchDestination, rhs: ChatBranchDestination) -> Bool {
        lhs.roomId == rhs.roomId && lhs.rootSeq == rhs.rootSeq
    }

    func hash(into hasher: inout Hasher) {
        hasher.combine(roomId)
        hasher.combine(rootSeq)
    }
}

// MARK: - Pure Presentation & Merge Logic (Unit-Testable)

enum ChatBranchPresentation {
    struct PillDisplay: Equatable {
        let participantsText: String?
        let countText: String
        let statusBadge: String?
        let isGenerating: Bool

        var combinedSummaryText: String {
            var parts: [String] = []
            if let participantsText, !participantsText.isEmpty {
                parts.append(participantsText)
            }
            if !countText.isEmpty {
                parts.append(countText)
            }
            var base = parts.joined(separator: " · ")
            if let statusBadge, !statusBadge.isEmpty {
                base = base.isEmpty ? statusBadge : "\(base) · \(statusBadge)"
            }
            return base
        }

        var accessibilityLabel: String {
            let core = combinedSummaryText
            return core.isEmpty ? "查看分支回复" : "\(core)，点按查看分支回复"
        }
    }

    static let rootJumpHighlightDurationMilliseconds = 1500

    static func anchorFetchBeforeSeq(for targetSeq: Int) -> Int {
        targetSeq + 21
    }

    static func navigationTitle(replyCount: Int) -> String {
        replyCount > 0 ? "分支回复 · \(replyCount) 条" : "分支回复"
    }

    static func pillDisplay(for summary: MessageThreadSummary) -> PillDisplay? {
        guard summary.shouldShowPill else { return nil }
        var seen = Set<String>()
        var uniqueNames: [String] = []
        for name in summary.participantNames {
            let clean = name.trimmed
            guard !clean.isEmpty, seen.insert(clean).inserted else { continue }
            uniqueNames.append(clean)
        }
        let participantsText: String?
        if uniqueNames.isEmpty {
            participantsText = nil
        } else if uniqueNames.count <= 2 {
            participantsText = uniqueNames.joined(separator: "、")
        } else {
            participantsText = uniqueNames.prefix(2).joined(separator: "、") + "等"
        }

        if summary.replyCount == 0 && summary.generating {
            let responder = summary.boundResponderLabel
            let label = responder.isEmpty ? "正在分支回复…" : "\(responder) 正在分支回复…"
            return PillDisplay(
                participantsText: nil,
                countText: label,
                statusBadge: nil,
                isGenerating: true
            )
        }

        if summary.generating {
            return PillDisplay(
                participantsText: participantsText,
                countText: "\(summary.replyCount) 条分支",
                statusBadge: "回复中",
                isGenerating: true
            )
        }

        return PillDisplay(
            participantsText: participantsText,
            countText: "\(summary.replyCount) 条分支回复",
            statusBadge: nil,
            isGenerating: false
        )
    }

    static func responderBinding(
        rootMessage: Message,
        summary: MessageThreadSummary?,
        groupBots: [ChatBotProfile] = [],
        isDirect: Bool = false,
        isSelfChat: Bool = false,
        viewerId: String? = nil
    ) -> ThreadResponderBinding {
        if let summary {
            if let botId = summary.boundTwinBotId, !botId.isEmpty {
                let liveName = groupBots.first(where: { $0.id == botId })?.name.trimmed
                let resolvedName = (summary.boundTwinName?.trimmed.isEmpty == false ? summary.boundTwinName : nil)
                    ?? (liveName?.isEmpty == false ? liveName : nil)
                    ?? "数字分身"
                return ThreadResponderBinding(target: .twin, twinBotId: botId, displayName: resolvedName)
            }
            if summary.boundAi {
                return ThreadResponderBinding(target: .ai, twinBotId: nil, displayName: "WAO AI")
            }
        }

        if rootMessage.isOrcaTwinMessage {
            let inferredBotId = rootMessage.meta?.groupBotId?.trimmed
                ?? (rootMessage.senderId.hasPrefix("bot:") ? String(rootMessage.senderId.dropFirst(4)) : nil)
            if let botId = inferredBotId, !botId.isEmpty {
                let liveBot = groupBots.first(where: { $0.id == botId })
                if liveBot?.paused == true {
                    return .none
                }
                if isDirect && !isSelfChat, let liveBot, !liveBot.canBeInvoked(by: viewerId) {
                    return .none
                }
                let name = (liveBot?.name.trimmed.isEmpty == false ? liveBot?.name : nil)
                    ?? (rootMessage.meta?.botName?.trimmed.isEmpty == false ? rootMessage.meta?.botName : nil)
                    ?? (rootMessage.author.trimmed.isEmpty ? "数字分身" : rootMessage.author.trimmed)
                return ThreadResponderBinding(target: .twin, twinBotId: botId, displayName: name)
            }
        }

        if rootMessage.isAiAnswerMessage {
            return ThreadResponderBinding(target: .ai, twinBotId: nil, displayName: "WAO AI")
        }

        return .none
    }

    static func effectiveSendPayload(
        binding: ThreadResponderBinding,
        autoContinueEnabled: Bool
    ) -> (target: ThreadAutoContinueTarget, twinBotId: String?) {
        guard binding.isBound, autoContinueEnabled else {
            return (.none, nil)
        }
        switch binding.target {
        case .twin:
            return (.twin, binding.twinBotId)
        case .ai:
            return (.ai, nil)
        case .none:
            return (.none, nil)
        }
    }

    static func mergeThreadMessages(
        existing: [Message],
        incoming: [Message]
    ) -> [Message] {
        var result = existing
        for message in incoming {
            result = mergeThreadMessage(message, into: result)
        }
        return result
    }

    static func mergeThreadMessage(
        _ incoming: Message,
        into existing: [Message]
    ) -> [Message] {
        var list = existing
        if let incomingNonce = incoming.nonce?.trimmed, !incomingNonce.isEmpty {
            list.removeAll { item in
                item.seq <= 0 && item.nonce?.trimmed == incomingNonce
            }
        }
        if incoming.seq > 0, let idx = list.firstIndex(where: { $0.seq == incoming.seq }) {
            let current = list[idx]
            if incoming.revision >= current.revision || incoming.body != current.body || incoming.meta != current.meta {
                list[idx] = incoming
            }
        } else {
            list.append(incoming)
        }
        return list.sorted { lhs, rhs in
            if lhs.seq > 0 && rhs.seq > 0 { return lhs.seq < rhs.seq }
            if lhs.seq <= 0 && rhs.seq <= 0 {
                if let lhsDate = ChatTimestampFormatter.parse(lhs.createdAt),
                   let rhsDate = ChatTimestampFormatter.parse(rhs.createdAt) {
                    return lhsDate < rhsDate
                }
                return lhs.createdAt < rhs.createdAt
            }
            return lhs.seq > 0
        }
    }

    static func cleanRootSnippet(for message: Message, maxChars: Int = 120) -> String {
        let stripped = ChatRichTextMarkdown.stripForPreview(message: message)
        if !stripped.isEmpty {
            guard stripped.count > maxChars else { return stripped }
            return String(stripped.prefix(maxChars)) + "…"
        }
        let preview = OrcaTwinPresentation.cleanQuotePreview(for: message, maxLength: maxChars)
        if !preview.isEmpty { return preview }
        let raw = message.summary.trimmed
        guard raw.count > maxChars else { return raw }
        return String(raw.prefix(maxChars)) + "…"
    }

    static func effectiveReplyCount(
        summary: MessageThreadSummary?,
        loadedMessages: [Message]
    ) -> Int {
        let persistedLoaded = loadedMessages.filter { $0.seq > 0 }.count
        return max(summary?.replyCount ?? 0, persistedLoaded)
    }
}
