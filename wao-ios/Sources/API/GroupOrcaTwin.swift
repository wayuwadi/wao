import Foundation

// MARK: - Group Bot & Orca Twin Models

enum GroupBotKind: String, Codable, Equatable {
    case webhook
    case orcaTwin = "orca_twin"

    init(from decoder: Decoder) throws {
        let raw = (try? decoder.singleValueContainer().decode(String.self))?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        switch raw {
        case "orca_twin": self = .orcaTwin
        default: self = .webhook
        }
    }
}

enum GroupBotInvokePolicy: String, Codable, Equatable, CaseIterable {
    case ownerOnly = "owner_only"
    case whitelist
    case allMembers = "all_members"

    init(from decoder: Decoder) throws {
        let raw = (try? decoder.singleValueContainer().decode(String.self))?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        switch raw {
        case "whitelist": self = .whitelist
        case "all_members": self = .allMembers
        default: self = .ownerOnly
        }
    }

    var label: String {
        switch self {
        case .ownerOnly: return "仅主人可唤醒"
        case .whitelist: return "指定群友白名单"
        case .allMembers: return "全群可唤醒"
        }
    }

    var shortLabel: String {
        switch self {
        case .ownerOnly: return "仅自己"
        case .whitelist: return "指定白名单"
        case .allMembers: return "全群成员"
        }
    }

    var description: String {
        switch self {
        case .ownerOnly:
            return "只有本人可以 @ 召唤或引用续聊，群友仅可查看回群成果"
        case .whitelist:
            return "仅本人与勾选的指定群友可唤醒，未授权成员 @ 会被拦截"
        case .allMembers:
            return "适合完全信任的小群；切换需二次确认，回复仍受隐私脱敏保护"
        }
    }

    static var directCases: [GroupBotInvokePolicy] { [.ownerOnly, .allMembers] }

    var normalizedForDirect: GroupBotInvokePolicy {
        self == .ownerOnly ? .ownerOnly : .allMembers
    }

    private static func resolvedPeerName(_ peerName: String?) -> String {
        let trimmed = peerName?.trimmed ?? ""
        return trimmed.isEmpty ? "对方" : trimmed
    }

    func displayLabel(isDirect: Bool, peerName: String?, isOwner: Bool = true) -> String {
        guard isDirect else { return label }
        let peer = Self.resolvedPeerName(peerName)
        switch self {
        case .ownerOnly:
            return isOwner ? "仅我可唤醒" : "仅主人可唤醒"
        case .whitelist, .allMembers:
            return isOwner ? "允许 \(peer) 一起唤醒" : "双方均可唤醒"
        }
    }

    func pickerLabel(isDirect: Bool, peerName: String?) -> String {
        guard isDirect else { return shortLabel }
        let peer = Self.resolvedPeerName(peerName)
        switch self {
        case .ownerOnly:
            return "仅我可唤醒（默认）"
        case .whitelist, .allMembers:
            return "允许 \(peer) 一起唤醒"
        }
    }

    func displayDescription(isDirect: Bool, peerName: String?) -> String {
        guard isDirect else { return description }
        let peer = Self.resolvedPeerName(peerName)
        switch self {
        case .ownerOnly:
            return "仅本人可 @ 召唤或引用续聊，\(peer)仅可查看共享结果"
        case .whitelist, .allMembers:
            return "允许 \(peer) 在当前会话中 @ 召唤或引用续聊，回复仍受隐私脱敏保护"
        }
    }
}

struct ChatBotProfile: Codable, Equatable, Identifiable {
    let id: String
    let name: String
    let description: String
    let avatarColor: String
    let avatarVersion: Int
    let botKind: GroupBotKind
    let ownerMemberId: String?
    let ownerName: String?
    let orcaBotId: String?
    let preferredNodeId: String?
    let preferredNodeLabel: String?
    let invokePolicy: GroupBotInvokePolicy
    let allowedMemberIds: [String]?
    let paused: Bool
    let online: Bool
    let onlineState: OrcaNodeOnlineState?
    let canInvoke: Bool

    init(
        id: String,
        name: String = "",
        description: String = "",
        avatarColor: String = "#4358d6",
        avatarVersion: Int = 0,
        botKind: GroupBotKind = .webhook,
        ownerMemberId: String? = nil,
        ownerName: String? = nil,
        orcaBotId: String? = nil,
        preferredNodeId: String? = nil,
        preferredNodeLabel: String? = nil,
        invokePolicy: GroupBotInvokePolicy = .ownerOnly,
        allowedMemberIds: [String]? = nil,
        paused: Bool = false,
        online: Bool = false,
        onlineState: OrcaNodeOnlineState? = nil,
        canInvoke: Bool = false
    ) {
        self.id = id
        self.name = name
        self.description = description
        self.avatarColor = avatarColor
        self.avatarVersion = avatarVersion
        self.botKind = botKind
        self.ownerMemberId = ownerMemberId
        self.ownerName = ownerName
        self.orcaBotId = orcaBotId
        self.preferredNodeId = preferredNodeId
        self.preferredNodeLabel = preferredNodeLabel
        self.invokePolicy = invokePolicy
        self.allowedMemberIds = allowedMemberIds
        self.paused = paused
        self.online = online
        self.onlineState = onlineState
        self.canInvoke = canInvoke
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, description, avatarColor, avatarVersion, botKind
        case ownerMemberId, ownerName, orcaBotId, preferredNodeId, preferredNodeLabel
        case invokePolicy, allowedMemberIds, paused, online, onlineState, canInvoke
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
        avatarColor = try c.decodeIfPresent(String.self, forKey: .avatarColor) ?? "#4358d6"
        avatarVersion = try c.decodeIfPresent(Int.self, forKey: .avatarVersion) ?? 0
        botKind = try c.decodeIfPresent(GroupBotKind.self, forKey: .botKind) ?? .webhook
        ownerMemberId = try c.decodeIfPresent(String.self, forKey: .ownerMemberId)
        ownerName = try c.decodeIfPresent(String.self, forKey: .ownerName)
        orcaBotId = try c.decodeIfPresent(String.self, forKey: .orcaBotId)
        preferredNodeId = try c.decodeIfPresent(String.self, forKey: .preferredNodeId)
        preferredNodeLabel = try c.decodeIfPresent(String.self, forKey: .preferredNodeLabel)
        invokePolicy = try c.decodeIfPresent(GroupBotInvokePolicy.self, forKey: .invokePolicy) ?? .ownerOnly
        allowedMemberIds = try c.decodeIfPresent([String].self, forKey: .allowedMemberIds)
        paused = try c.decodeIfPresent(Bool.self, forKey: .paused) ?? false
        online = try c.decodeIfPresent(Bool.self, forKey: .online) ?? false
        if let rawOnline = try c.decodeIfPresent(String.self, forKey: .onlineState) {
            onlineState = OrcaNodeOnlineState(rawValue: rawOnline) ?? .offline
        } else {
            onlineState = nil
        }
        canInvoke = try c.decodeIfPresent(Bool.self, forKey: .canInvoke) ?? false
    }

    var isOrcaTwin: Bool { botKind == .orcaTwin }

    var statusLabel: String {
        if paused { return "已暂停" }
        if online { return "在线" }
        if onlineState == .sleepingOrStale { return "可能休眠" }
        return "暂离线"
    }

    func isOwned(by memberId: String) -> Bool {
        guard !memberId.isEmpty, let ownerMemberId else { return false }
        return ownerMemberId == memberId
    }

    func canBeInvoked(by viewerId: String?) -> Bool {
        guard isOrcaTwin, !paused else { return false }
        if canInvoke { return true }
        guard let viewerId, !viewerId.isEmpty else { return false }
        if isOwned(by: viewerId) { return true }
        if invokePolicy == .allMembers { return true }
        if invokePolicy == .whitelist, let allowed = allowedMemberIds, allowed.contains(viewerId) { return true }
        return false
    }
}

struct GroupBotUpsertRequest: Encodable, Equatable {
    var name: String
    var description: String
    var avatarColor: String
    var botKind: GroupBotKind?
    var orcaBotId: String?
    var preferredNodeId: String?
    var invokePolicy: GroupBotInvokePolicy?
    var allowedMemberIds: [String]?
    var paused: Bool?
}

struct CreatedGroupBotResponse: Decodable, Equatable {
    let id: String
    let token: String?
    let profile: ChatBotProfile?
}

// MARK: - MessageMeta & Twin State Machine

enum OrcaTwinMessageState: String, Codable, Equatable {
    case queued
    case offlineQueued = "offline_queued"
    case running
    case succeeded
    case failed
    case cancelled
    case timeout
    case unauthorized
    case unknown

    init(from decoder: Decoder) throws {
        let raw = (try? decoder.singleValueContainer().decode(String.self))?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        switch raw {
        case "queued": self = .queued
        case "offline_queued": self = .offlineQueued
        case "running": self = .running
        case "succeeded": self = .succeeded
        case "failed": self = .failed
        case "cancelled": self = .cancelled
        case "timeout": self = .timeout
        case "unauthorized": self = .unauthorized
        default: self = .unknown
        }
    }
}

struct MessageMeta: Codable, Equatable {
    var kind: String?
    var state: OrcaTwinMessageState?
    var dispatchId: String?
    var groupBotId: String?
    var orcaBotId: String?
    var botName: String?
    var ownerMemberId: String?
    var requesterId: String?
    var requesterName: String?
    var targetSeq: Int?
    var autoFollowup: Bool?
    var cancellable: Bool?
    var retryable: Bool?
    var nodeLabel: String?
    var expiresAt: String?
    var resultChatId: String?
    var charCount: Int?
    var collapsible: Bool?
    var cardTitle: String?
    var cardSummary: String?
    var redacted: Bool?
    var errorCode: String?
    var errorMessage: String?
    var bookId: String? = nil
    var bookTitle: String? = nil
    var chapterTitle: String? = nil
    var quote: String? = nil
    var thought: String? = nil
    // direct-call-v1 structured fields
    var version: Int? = nil
    var callId: String? = nil
    var mode: String? = nil
    var status: String? = nil
    var startedAt: Int64? = nil
    var endedAt: Int64? = nil
    var durationSec: Int? = nil
    var peerJoined: Bool? = nil
    var initiatorId: String? = nil

    private enum CodingKeys: String, CodingKey {
        case kind, state, dispatchId, groupBotId, orcaBotId, botName
        case ownerMemberId, requesterId, requesterName, targetSeq
        case autoFollowup, cancellable, retryable, nodeLabel, expiresAt
        case resultChatId, charCount, collapsible, cardTitle, cardSummary
        case redacted, errorCode, errorMessage
        case bookId, bookTitle, chapterTitle, quote, thought
        case version, callId, mode, status, startedAt, endedAt
        case durationSec, peerJoined, initiatorId
    }

    init(
        kind: String? = nil,
        state: OrcaTwinMessageState? = nil,
        dispatchId: String? = nil,
        groupBotId: String? = nil,
        orcaBotId: String? = nil,
        botName: String? = nil,
        ownerMemberId: String? = nil,
        requesterId: String? = nil,
        requesterName: String? = nil,
        targetSeq: Int? = nil,
        autoFollowup: Bool? = nil,
        cancellable: Bool? = nil,
        retryable: Bool? = nil,
        nodeLabel: String? = nil,
        expiresAt: String? = nil,
        resultChatId: String? = nil,
        charCount: Int? = nil,
        collapsible: Bool? = nil,
        cardTitle: String? = nil,
        cardSummary: String? = nil,
        redacted: Bool? = nil,
        errorCode: String? = nil,
        errorMessage: String? = nil,
        bookId: String? = nil,
        bookTitle: String? = nil,
        chapterTitle: String? = nil,
        quote: String? = nil,
        thought: String? = nil,
        version: Int? = nil,
        callId: String? = nil,
        mode: String? = nil,
        status: String? = nil,
        startedAt: Int64? = nil,
        endedAt: Int64? = nil,
        durationSec: Int? = nil,
        peerJoined: Bool? = nil,
        initiatorId: String? = nil
    ) {
        self.kind = kind
        self.state = state
        self.dispatchId = dispatchId
        self.groupBotId = groupBotId
        self.orcaBotId = orcaBotId
        self.botName = botName
        self.ownerMemberId = ownerMemberId
        self.requesterId = requesterId
        self.requesterName = requesterName
        self.targetSeq = targetSeq
        self.autoFollowup = autoFollowup
        self.cancellable = cancellable
        self.retryable = retryable
        self.nodeLabel = nodeLabel
        self.expiresAt = expiresAt
        self.resultChatId = resultChatId
        self.charCount = charCount
        self.collapsible = collapsible
        self.cardTitle = cardTitle
        self.cardSummary = cardSummary
        self.redacted = redacted
        self.errorCode = errorCode
        self.errorMessage = errorMessage
        self.bookId = bookId
        self.bookTitle = bookTitle
        self.chapterTitle = chapterTitle
        self.quote = quote
        self.thought = thought
        self.version = version
        self.callId = callId
        self.mode = mode
        self.status = status
        self.startedAt = startedAt
        self.endedAt = endedAt
        self.durationSec = durationSec
        self.peerJoined = peerJoined
        self.initiatorId = initiatorId
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = (try? c.decodeIfPresent(String.self, forKey: .kind)) ?? nil
        state = (try? c.decodeIfPresent(OrcaTwinMessageState.self, forKey: .state)) ?? nil
        dispatchId = (try? c.decodeIfPresent(String.self, forKey: .dispatchId)) ?? nil
        groupBotId = (try? c.decodeIfPresent(String.self, forKey: .groupBotId)) ?? nil
        orcaBotId = (try? c.decodeIfPresent(String.self, forKey: .orcaBotId)) ?? nil
        botName = (try? c.decodeIfPresent(String.self, forKey: .botName)) ?? nil
        ownerMemberId = (try? c.decodeIfPresent(String.self, forKey: .ownerMemberId)) ?? nil
        requesterId = (try? c.decodeIfPresent(String.self, forKey: .requesterId)) ?? nil
        requesterName = (try? c.decodeIfPresent(String.self, forKey: .requesterName)) ?? nil
        targetSeq = (try? c.decodeIfPresent(Int.self, forKey: .targetSeq)) ?? nil
        autoFollowup = (try? c.decodeIfPresent(Bool.self, forKey: .autoFollowup)) ?? nil
        cancellable = (try? c.decodeIfPresent(Bool.self, forKey: .cancellable)) ?? nil
        retryable = (try? c.decodeIfPresent(Bool.self, forKey: .retryable)) ?? nil
        nodeLabel = (try? c.decodeIfPresent(String.self, forKey: .nodeLabel)) ?? nil
        expiresAt = (try? c.decodeIfPresent(String.self, forKey: .expiresAt)) ?? nil
        resultChatId = (try? c.decodeIfPresent(String.self, forKey: .resultChatId)) ?? nil
        charCount = (try? c.decodeIfPresent(Int.self, forKey: .charCount)) ?? nil
        collapsible = (try? c.decodeIfPresent(Bool.self, forKey: .collapsible)) ?? nil
        cardTitle = (try? c.decodeIfPresent(String.self, forKey: .cardTitle)) ?? nil
        cardSummary = (try? c.decodeIfPresent(String.self, forKey: .cardSummary)) ?? nil
        redacted = (try? c.decodeIfPresent(Bool.self, forKey: .redacted)) ?? nil
        errorCode = (try? c.decodeIfPresent(String.self, forKey: .errorCode)) ?? nil
        errorMessage = (try? c.decodeIfPresent(String.self, forKey: .errorMessage)) ?? nil
        bookId = (try? c.decodeIfPresent(String.self, forKey: .bookId)) ?? nil
        bookTitle = (try? c.decodeIfPresent(String.self, forKey: .bookTitle)) ?? nil
        chapterTitle = (try? c.decodeIfPresent(String.self, forKey: .chapterTitle)) ?? nil
        quote = (try? c.decodeIfPresent(String.self, forKey: .quote)) ?? nil
        thought = (try? c.decodeIfPresent(String.self, forKey: .thought)) ?? nil
        version = Self.decodeFlexibleInt(c, forKey: .version)
        callId = (try? c.decodeIfPresent(String.self, forKey: .callId)) ?? nil
        mode = (try? c.decodeIfPresent(String.self, forKey: .mode)) ?? nil
        status = (try? c.decodeIfPresent(String.self, forKey: .status)) ?? nil
        startedAt = Self.decodeFlexibleInt64(c, forKey: .startedAt)
        endedAt = Self.decodeFlexibleInt64(c, forKey: .endedAt)
        durationSec = Self.decodeFlexibleInt(c, forKey: .durationSec)
        peerJoined = Self.decodeFlexibleBool(c, forKey: .peerJoined)
        initiatorId = (try? c.decodeIfPresent(String.self, forKey: .initiatorId)) ?? nil
    }

    private static func decodeFlexibleInt(_ c: KeyedDecodingContainer<CodingKeys>, forKey key: CodingKeys) -> Int? {
        if let v = try? c.decodeIfPresent(Int.self, forKey: key) { return v }
        if let v = try? c.decodeIfPresent(Double.self, forKey: key), v.isFinite { return Int(v) }
        if let raw = try? c.decodeIfPresent(String.self, forKey: key), let v = Int(raw.trimmed) { return v }
        return nil
    }

    private static func decodeFlexibleInt64(_ c: KeyedDecodingContainer<CodingKeys>, forKey key: CodingKeys) -> Int64? {
        if let v = try? c.decodeIfPresent(Int64.self, forKey: key) { return v }
        if let v = try? c.decodeIfPresent(Double.self, forKey: key), v.isFinite { return Int64(v) }
        if let raw = try? c.decodeIfPresent(String.self, forKey: key), let v = Int64(raw.trimmed) { return v }
        return nil
    }

    private static func decodeFlexibleBool(_ c: KeyedDecodingContainer<CodingKeys>, forKey key: CodingKeys) -> Bool? {
        if let v = try? c.decodeIfPresent(Bool.self, forKey: key) { return v }
        if let v = try? c.decodeIfPresent(Int.self, forKey: key) { return v != 0 }
        if let raw = try? c.decodeIfPresent(String.self, forKey: key) {
            switch raw.trimmed.lowercased() {
            case "true", "1", "yes": return true
            case "false", "0", "no": return false
            default: return nil
            }
        }
        return nil
    }

    func directCallRecord() -> DirectCallRecord? {
        DirectCallRecord(meta: self)
    }

    var resolvedState: OrcaTwinMessageState { state ?? .succeeded }

    func weReadQuotePayload(fallbackBody: String = "") -> WeReadQuoteCardPayload? {
        guard kind == "weread_quote" else { return nil }
        let rawQuote = quote?.trimmed ?? ""
        let resolvedQuote = rawQuote.isEmpty ? fallbackBody.trimmed : rawQuote
        guard !resolvedQuote.isEmpty else { return nil }
        let resolvedTitle = bookTitle?.trimmed ?? ""
        let resolvedChapter = chapterTitle?.trimmed
        let resolvedThought = thought?.trimmed
        return WeReadQuoteCardPayload(
            bookTitle: resolvedTitle.isEmpty ? "微信读书摘录" : resolvedTitle,
            chapterTitle: (resolvedChapter?.isEmpty == false) ? resolvedChapter : nil,
            quote: resolvedQuote,
            thought: (resolvedThought?.isEmpty == false) ? resolvedThought : nil
        )
    }

    var isActiveStatus: Bool {
        switch resolvedState {
        case .queued, .offlineQueued, .running:
            return true
        default:
            return false
        }
    }

    func canOperate(viewerId: String) -> Bool {
        guard !viewerId.isEmpty else { return false }
        return ownerMemberId == viewerId || requesterId == viewerId
    }

    func canCancel(viewerId: String) -> Bool {
        guard isActiveStatus, (cancellable ?? true), canOperate(viewerId: viewerId) else { return false }
        guard let dispatchId = dispatchId?.trimmed, !dispatchId.isEmpty else { return false }
        return true
    }

    func canRetry(viewerId: String) -> Bool {
        guard [.failed, .cancelled, .timeout].contains(resolvedState),
              (retryable ?? true),
              canOperate(viewerId: viewerId) else { return false }
        guard let dispatchId = dispatchId?.trimmed, !dispatchId.isEmpty else { return false }
        return true
    }
}

// MARK: - Presentation & Markdown Sanitizer

enum OrcaTwinPresentation {
    static let collapsibleCharThreshold = 300

    private static let fencedCodeRegex = try! NSRegularExpression(pattern: #"^```[^\n]*$"#)
    private static let headingPrefixRegex = try! NSRegularExpression(pattern: #"^#{1,6}\s+"#)
    private static let quotePrefixRegex = try! NSRegularExpression(pattern: #"^>\s?"#)
    private static let bulletPrefixRegex = try! NSRegularExpression(pattern: #"^(?:[-*+•]\s+)"#)
    private static let orderedPrefixRegex = try! NSRegularExpression(pattern: #"^\d+[.)]\s+"#)
    private static let checkboxPrefixRegex = try! NSRegularExpression(pattern: #"^\[[ xX]\]\s+"#)
    private static let imageMarkdownRegex = try! NSRegularExpression(pattern: #"!\[([^\]]*)\]\([^)]*\)"#)
    private static let linkMarkdownRegex = try! NSRegularExpression(pattern: #"\[([^\]]+)\]\([^)]*\)"#)
    private static let italicStarRegex = try! NSRegularExpression(pattern: #"(?<!\*)\*([^*\n]+)\*(?!\*)"#)
    private static let italicUnderscoreRegex = try! NSRegularExpression(pattern: #"(?<![A-Za-z0-9_])_([^_\n]+)_(?![A-Za-z0-9_])"#)
    private static let headingExactRegex = try! NSRegularExpression(pattern: #"^#{1,3}\s+"#)

    static func charCount(body: String, meta: MessageMeta) -> Int {
        if let explicit = meta.charCount, explicit > 0 { return explicit }
        return body.count
    }

    static func isCollapsible(body: String, meta: MessageMeta) -> Bool {
        guard meta.resolvedState == .succeeded else { return false }
        if let explicit = meta.collapsible { return explicit }
        return charCount(body: body, meta: meta) > collapsibleCharThreshold
    }

    static func statusText(body: String, meta: MessageMeta) -> String {
        let rawBot = meta.botName?.trimmed ?? ""
        let botName = rawBot.isEmpty ? "数字分身" : rawBot
        let cleanBody = body.trimmed
        switch meta.resolvedState {
        case .queued:
            if let node = meta.nodeLabel?.trimmed, !node.isEmpty {
                return "\(botName) · 等待节点 \(node) 认领…"
            }
            return "\(botName) · 等待节点认领…"
        case .offlineQueued:
            return cleanBody.isEmpty ? "节点暂离线，已排队等待上线（30 分钟内有效）" : cleanBody
        case .running:
            return "\(botName) · 正在调研整理中…"
        case .cancelled:
            return cleanBody.isEmpty ? "已取消本次分身请求" : cleanBody
        case .timeout:
            return cleanBody.isEmpty ? "节点超时未响应，本次已自动结束" : cleanBody
        case .failed:
            if let error = meta.errorMessage?.trimmed, !error.isEmpty { return error }
            return cleanBody.isEmpty ? "分身执行失败，请稍后重试" : cleanBody
        case .unauthorized:
            return cleanBody.isEmpty ? "当前仅对主人及授权成员开放" : cleanBody
        case .succeeded, .unknown:
            return cleanBody
        }
    }

    static func stripMarkdown(_ raw: String) -> String {
        guard !raw.isEmpty else { return "" }
        let normalized = raw
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        var lines: [String] = []
        for rawLine in normalized.components(separatedBy: "\n") {
            var line = rawLine.trimmingCharacters(in: .whitespaces)
            if line.isEmpty { continue }
            if matches(fencedCodeRegex, in: line) { continue }
            // Repeatedly strip leading block prefixes (e.g. "> - **item**")
            for _ in 0..<4 {
                let next = replaceFirst(headingPrefixRegex, in: line, with: "")
                let q = replaceFirst(quotePrefixRegex, in: next, with: "")
                let b = replaceFirst(bulletPrefixRegex, in: q, with: "")
                let o = replaceFirst(orderedPrefixRegex, in: b, with: "")
                let cb = replaceFirst(checkboxPrefixRegex, in: o, with: "")
                let trimmed = cb.trimmingCharacters(in: .whitespaces)
                if trimmed == line { break }
                line = trimmed
            }
            if line.isEmpty { continue }
            // Images and links -> display label
            line = replaceAll(imageMarkdownRegex, in: line, with: "$1")
            line = replaceAll(linkMarkdownRegex, in: line, with: "$1")
            // Bold, underline, strike, inline code
            line = line
                .replacingOccurrences(of: "**", with: "")
                .replacingOccurrences(of: "__", with: "")
                .replacingOccurrences(of: "~~", with: "")
                .replacingOccurrences(of: "`", with: "")
            line = replaceAll(italicStarRegex, in: line, with: "$1")
            line = replaceAll(italicUnderscoreRegex, in: line, with: "$1")
            // Collapse stray spaces
            line = line.replacing(#/[ \t]{2,}/#, with: " ").trimmed
            if !line.isEmpty { lines.append(line) }
        }
        return lines.joined(separator: " ").trimmed
    }

    static func cardTitle(body: String, meta: MessageMeta) -> String {
        if let explicit = meta.cardTitle?.trimmed, !explicit.isEmpty {
            let clean = stripMarkdown(explicit)
            if !clean.isEmpty { return truncate(clean, maxChars: 48) }
        }
        let normalized = body
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        for line in normalized.components(separatedBy: "\n") {
            let clean = stripMarkdown(line)
            if !clean.isEmpty {
                return truncate(clean, maxChars: 42)
            }
        }
        let botName = meta.botName?.trimmed ?? ""
        return "\(botName.isEmpty ? "数字分身" : botName) · 整理结果"
    }

    static func cardSummary(meta: MessageMeta) -> String? {
        guard let raw = meta.cardSummary?.trimmed, !raw.isEmpty else { return nil }
        let clean = stripMarkdown(raw)
        return clean.isEmpty ? nil : clean
    }

    static func displayBody(body: String, meta: MessageMeta) -> String {
        let raw = body
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        guard isCollapsible(body: raw, meta: meta) else { return raw }
        let title = cardTitle(body: raw, meta: meta)
        let lines = raw.components(separatedBy: "\n")
        guard let firstIdx = lines.firstIndex(where: { !$0.trimmed.isEmpty }) else { return raw }
        let firstTrimmed = lines[firstIdx].trimmed
        if matches(headingExactRegex, in: firstTrimmed) {
            let headingClean = stripMarkdown(firstTrimmed)
            if headingClean == title {
                let rest = lines.dropFirst(firstIdx + 1).joined(separator: "\n")
                return rest.replacing(#/^\s*\n/#, with: "").trimmingCharacters(in: .whitespacesAndNewlines)
            }
        }
        return raw
    }

    static func previewBody(
        displayBody: String,
        maxNonEmptyLines: Int = 6,
        maxTotalLines: Int = 8
    ) -> String {
        let lines = displayBody
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .components(separatedBy: "\n")
        var picked: [String] = []
        var nonEmpty = 0
        for line in lines {
            picked.append(line)
            if !line.trimmed.isEmpty { nonEmpty += 1 }
            if nonEmpty >= maxNonEmptyLines || picked.count >= maxTotalLines { break }
        }
        return picked.joined(separator: "\n")
    }

    static func cleanQuotePreview(for message: Message, maxLength: Int = 120) -> String {
        if let call = message.directCallRecord {
            return truncate(call.previewText, maxChars: maxLength)
        }
        if let meta = message.meta, meta.kind == "orca_twin", meta.resolvedState == .succeeded {
            let title = cardTitle(body: message.body, meta: meta)
            if let summary = cardSummary(meta: meta),
               !summary.isEmpty,
               summary != title,
               !summary.hasPrefix(title) {
                return truncate("\(title) · \(summary)", maxChars: maxLength)
            }
            if !title.isEmpty {
                return truncate(title, maxChars: maxLength)
            }
        }
        let clean = ChatRichTextMarkdown.stripForPreview(message: message)
        let fallback = clean.isEmpty ? message.summary.trimmed : clean
        return truncate(fallback, maxChars: maxLength)
    }

    static func cleanEmbeddedQuote(_ raw: String) -> String {
        if let sanitizedCall = DirectCallPresentation.sanitizePreviewText(raw) {
            return sanitizedCall
        }
        let clean = ChatRichTextMarkdown.stripForPreview(raw)
        return clean.isEmpty ? raw.trimmed : clean
    }

    static func visibleBots(
        _ bots: [ChatBotProfile],
        isDirect: Bool,
        isSelfChat: Bool
    ) -> [ChatBotProfile] {
        // Both 1:1 direct chats and self-chat support Orca digital twins, but never generic webhooks.
        return isDirect ? bots.filter(\.isOrcaTwin) : bots
    }

    static func canRemoveTwin(
        _ bot: ChatBotProfile,
        viewerId: String,
        isDirect: Bool,
        canManageGroup: Bool
    ) -> Bool {
        if isDirect {
            return bot.isOwned(by: viewerId)
        }
        return bot.isOwned(by: viewerId) || canManageGroup
    }

    static func normalizeErrorMessage(_ raw: String, isDirect: Bool) -> String {
        guard isDirect else { return raw }
        return raw
            .replacingOccurrences(of: "本群", with: "当前会话")
            .replacingOccurrences(of: "群内", with: "当前会话")
    }

    static func followupTwin(
        for target: Message?,
        groupBots: [ChatBotProfile],
        isGroup: Bool,
        isDirect: Bool = false,
        isSelfChat: Bool = false,
        viewerId: String? = nil
    ) -> (id: String, name: String)? {
        guard (isGroup || isDirect), let msg = target, !msg.recalled else { return nil }
        let twins = groupBots.filter(\.isOrcaTwin)
        if let meta = msg.meta, meta.kind == "orca_twin", let botId = meta.groupBotId, !botId.isEmpty {
            let live = twins.first { $0.id == botId }
            if live?.paused == true { return nil }
            if isDirect {
                if let live {
                    guard live.canBeInvoked(by: viewerId) else { return nil }
                } else {
                    guard let viewerId, !viewerId.isEmpty, meta.ownerMemberId == viewerId else { return nil }
                }
            }
            let rawName = live?.name.trimmed.isEmpty == false
                ? live?.name
                : (meta.botName?.trimmed.isEmpty == false ? meta.botName : msg.author)
            return (botId, rawName ?? msg.author)
        }
        if msg.senderId.hasPrefix("bot:") {
            let botId = String(msg.senderId.dropFirst(4))
            if let live = twins.first(where: { $0.id == botId && !$0.paused }) {
                if isDirect && !live.canBeInvoked(by: viewerId) { return nil }
                return (live.id, live.name)
            }
        }
        return nil
    }

    private static func truncate(_ value: String, maxChars: Int) -> String {
        let trimmed = value.trimmed
        guard trimmed.count > maxChars else { return trimmed }
        return String(trimmed.prefix(maxChars))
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

// MARK: - Native @ Mention Engine

struct ChatMentionQuery: Equatable {
    let from: Int
    let to: Int
    let query: String
}

struct ChatMentionCandidate: Equatable, Identifiable {
    let id: String
    let name: String
    let isTwin: Bool
    let isPaused: Bool
    let isOnline: Bool
    let onlineState: OrcaNodeOnlineState?
    let ownerName: String?
    let avatarColor: String?
    let avatarVersion: Int?
    let sourceId: String

    var statusText: String {
        if isPaused { return "已暂停" }
        if isOnline { return "在线" }
        if onlineState == .sleepingOrStale { return "可能休眠" }
        return "暂离线"
    }
}

enum ChatMentionEngine {
    // Align with wao-web/src/utils/chatMentions.ts: skip email addresses and consecutive @@.
    private static let mentionPattern = try! NSRegularExpression(
        pattern: #"(?:^|[^a-z0-9._%+@＠-])[@＠]([^\s@＠，。；！？、,:;!?…\uFFFC]*)$"#,
        options: [.caseInsensitive]
    )

    static func detect(in text: String, caretUTF16: Int) -> ChatMentionQuery? {
        let nsText = text as NSString
        let clampedCaret = min(max(0, caretUTF16), nsText.length)
        let prefix = nsText.substring(to: clampedCaret)
        let prefixNS = prefix as NSString
        guard let match = mentionPattern.firstMatch(
            in: prefix,
            range: NSRange(location: 0, length: prefixNS.length)
        ) else {
            return nil
        }
        let queryRange = match.range(at: 1)
        guard queryRange.location != NSNotFound else { return nil }
        let query = prefixNS.substring(with: queryRange)
        let from = clampedCaret - queryRange.length - 1
        guard from >= 0 else { return nil }
        return ChatMentionQuery(from: from, to: clampedCaret, query: query)
    }

    static func shouldShowDirectTwinEmptyGuide(
        isDirect: Bool,
        isSelfChat: Bool,
        bots: [ChatBotProfile]
    ) -> Bool {
        isDirect && bots.filter(\.isOrcaTwin).isEmpty
    }

    static func candidates(
        query: String,
        isGroup: Bool,
        isDirect: Bool = false,
        isSelfChat: Bool = false,
        bots: [ChatBotProfile],
        participants: [Inbox.Person],
        me: String
    ) -> [ChatMentionCandidate] {
        let q = query.trimmed.lowercased()
        let includeTwins = isGroup || isDirect
        let twinItems: [ChatMentionCandidate]
        if includeTwins {
            twinItems = bots
                .filter { $0.isOrcaTwin && (q.isEmpty || $0.name.lowercased().contains(q)) }
                .sorted { lhs, rhs in
                    func rank(_ b: ChatBotProfile) -> Int {
                        if b.paused { return 2 }
                        if b.online { return 0 }
                        return 1
                    }
                    let lr = rank(lhs), rr = rank(rhs)
                    if lr != rr { return lr < rr }
                    let nameOrder = lhs.name.localizedCompare(rhs.name)
                    if nameOrder != .orderedSame { return nameOrder == .orderedAscending }
                    return lhs.id < rhs.id
                }
                .map { bot in
                    ChatMentionCandidate(
                        id: "twin:\(bot.id)",
                        name: bot.name,
                        isTwin: true,
                        isPaused: bot.paused,
                        isOnline: !bot.paused && bot.online,
                        onlineState: bot.onlineState,
                        ownerName: bot.ownerName?.trimmed.isEmpty == false ? bot.ownerName : bot.ownerMemberId,
                        avatarColor: bot.avatarColor,
                        avatarVersion: bot.avatarVersion > 0 ? bot.avatarVersion : nil,
                        sourceId: bot.id
                    )
                }
        } else {
            twinItems = []
        }

        let memberItems: [ChatMentionCandidate] = participants
            .filter { $0.memberId != me && (q.isEmpty || $0.name.lowercased().contains(q)) }
            .sorted { lhs, rhs in
                let nameOrder = lhs.name.localizedCompare(rhs.name)
                if nameOrder != .orderedSame { return nameOrder == .orderedAscending }
                return lhs.memberId < rhs.memberId
            }
            .map { person in
                ChatMentionCandidate(
                    id: "member:\(person.memberId)",
                    name: person.name,
                    isTwin: false,
                    isPaused: false,
                    isOnline: false,
                    onlineState: nil,
                    ownerName: nil,
                    avatarColor: nil,
                    avatarVersion: person.avatarVersion,
                    sourceId: person.memberId
                )
            }

        return twinItems + memberItems
    }

    static func apply(
        candidateName: String,
        to text: String,
        range: ChatMentionQuery
    ) -> (text: String, nextCaretUTF16: Int) {
        let nsText = text as NSString
        let safeFrom = min(max(0, range.from), nsText.length)
        let safeTo = min(max(safeFrom, range.to), nsText.length)
        let insertion = "@\(candidateName) "
        let updated = nsText.replacingCharacters(
            in: NSRange(location: safeFrom, length: safeTo - safeFrom),
            with: insertion
        )
        return (updated, safeFrom + (insertion as NSString).length)
    }
}
