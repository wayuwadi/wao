import Foundation

private enum TodayDayCache {
    private static let lock = NSLock()
    private static var day = ""
    private static var expires: TimeInterval = 0

    static func current() -> String {
        let now = Date().timeIntervalSinceReferenceDate
        lock.lock()
        defer { lock.unlock() }
        if now < expires && !day.isEmpty { return day }
        let cal = Calendar.current
        let date = Date(timeIntervalSinceReferenceDate: now)
        let comps = cal.dateComponents([.year, .month, .day], from: date)
        day = String(format: "%04d-%02d-%02d", comps.year ?? 0, comps.month ?? 0, comps.day ?? 0)
        // Recompute at most once per 30s (also catches midnight/timezone shifts promptly).
        expires = now + 30
        return day
    }
}

extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
    static var requestID: String { UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "") }
    var shortTime: String {
        let parts = split(whereSeparator: { $0 == "T" || $0 == " " })
        guard parts.count > 1, parts[0].count == 10 else { return self }
        let day = String(parts[0])
        if day == TodayDayCache.current() {
            return String(parts[1].prefix(5))
        }
        return String(day.suffix(5)).replacingOccurrences(of: "-", with: "/")
    }
}

struct Inbox: Codable, Equatable {
    let rooms: [Room]
    let people: [Person]
    var onlineByMember: [String: Bool]?
    var activityByMember: [String: String]?

    private enum CodingKeys: String, CodingKey {
        case rooms, people, onlineByMember, activityByMember
    }

    init(rooms: [Room], people: [Person], onlineByMember: [String: Bool]? = nil, activityByMember: [String: String]? = nil) {
        self.rooms = rooms
        self.people = people
        self.onlineByMember = onlineByMember
        self.activityByMember = activityByMember
    }

    // Never persist volatile presence signals to disk cache.
    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(rooms, forKey: .rooms)
        try container.encode(people, forKey: .people)
    }

    func online(_ id: String) -> Bool? {
        if let value = onlineByMember?[id] { return value }
        switch activityByMember?[id] {
        case "WAO", "COMPUTER", "MOBILE", "IDLE", "AWAY", "ONLINE": return true
        case "OFFLINE": return false
        default: return nil
        }
    }
    struct Person: Codable, Equatable {
        let roomId, memberId, name: String
        let avatarVersion: Int?
        let joinedSeq, readSeq: Int?
        let lastReadyAt: Int64?
        let lastOfflineAt: Int64?

        init(roomId: String, memberId: String, name: String, avatarVersion: Int?,
             joinedSeq: Int?, readSeq: Int?, lastReadyAt: Int64? = nil, lastOfflineAt: Int64? = nil) {
            self.roomId = roomId
            self.memberId = memberId
            self.name = name
            self.avatarVersion = avatarVersion
            self.joinedSeq = joinedSeq
            self.readSeq = readSeq
            self.lastReadyAt = lastReadyAt
            self.lastOfflineAt = lastOfflineAt
        }
    }
    func title(for room: Room, me: String) -> String {
        if room.isTopic {
            return room.title.trimmed.isEmpty ? "未命名话题" : room.title
        }
        if room.direct, let peer = people.first(where: { $0.roomId == room.id && $0.memberId != me }) {
            return peer.name
        }
        return room.title.trimmed.isEmpty ? (room.direct ? "私聊" : "群聊") : room.title
    }
}

struct ChatStatus {
    let direct: Bool
    let peers: [Inbox.Person]
    let online: Bool?

    init(_ chat: Conversation, inbox: Inbox, me: String) {
        direct = chat.direct
        peers = inbox.people.filter { $0.roomId == chat.id && $0.memberId != me }
        online = chat.direct && peers.count == 1 ? inbox.online(peers[0].memberId) : nil
    }

    struct Receipt: Equatable {
        let label: String
        let unread: Int
    }

    // 与网页端一致，只计算发送时已经加入会话的其他成员。
    func receipt(for seq: Int) -> Receipt? {
        var total = 0, unread = 0
        for peer in peers {
            guard let joined = peer.joinedSeq else { return nil }
            if joined >= seq { continue }
            guard let read = peer.readSeq else { return nil }
            total += 1
            if read < seq { unread += 1 }
        }
        guard total > 0 else { return nil }
        let label = direct ? (unread == 0 ? "已读" : "未读")
                           : (unread == 0 ? "全部已读" : "\(unread) 人未读")
        return Receipt(label: label, unread: unread)
    }
}

struct Room: Identifiable, Codable, Equatable {
    let id, title, updatedAt: String
    let direct, pinned, muted: Bool
    let unread, lastSeq, readSeq: Int
    let joinedSeq, latestUnreadSeq: Int?
    let preview: String?
    let manualUnread: Bool?
    let avatarVersion: Int?
    let completed: Bool?
    let roomKind: String?
    let topic: TopicMeta?

    init(
        id: String,
        title: String,
        updatedAt: String,
        direct: Bool,
        pinned: Bool,
        muted: Bool,
        unread: Int,
        lastSeq: Int,
        readSeq: Int,
        joinedSeq: Int?,
        latestUnreadSeq: Int?,
        preview: String?,
        manualUnread: Bool?,
        avatarVersion: Int?,
        completed: Bool? = nil,
        roomKind: String? = nil,
        topic: TopicMeta? = nil
    ) {
        self.id = id
        self.title = title
        self.updatedAt = updatedAt
        self.direct = direct
        self.pinned = pinned
        self.muted = muted
        self.unread = unread
        self.lastSeq = lastSeq
        self.readSeq = readSeq
        self.joinedSeq = joinedSeq
        self.latestUnreadSeq = latestUnreadSeq
        self.preview = preview
        self.manualUnread = manualUnread
        self.avatarVersion = avatarVersion
        self.completed = completed
        self.roomKind = roomKind
        self.topic = topic
    }

    var isTopic: Bool { roomKind == "topic" || topic != nil }
    var isCompleted: Bool { completed == true || topic?.isResolved == true }
    var isGroup: Bool { !direct && !isTopic }

    func withTopic(_ updatedTopic: TopicMeta, title updatedTitle: String? = nil, completed updatedCompleted: Bool? = nil) -> Room {
        Room(
            id: id,
            title: updatedTitle ?? title,
            updatedAt: updatedTopic.updatedAt ?? updatedAt,
            direct: direct,
            pinned: pinned,
            muted: muted,
            unread: unread,
            lastSeq: lastSeq,
            readSeq: readSeq,
            joinedSeq: joinedSeq,
            latestUnreadSeq: latestUnreadSeq,
            preview: preview,
            manualUnread: manualUnread,
            avatarVersion: avatarVersion,
            completed: updatedCompleted ?? (updatedTopic.isResolved ? true : false),
            roomKind: roomKind ?? "topic",
            topic: updatedTopic
        )
    }

    var previewText: String {
        guard let value = preview?.trimmed, !value.isEmpty else { return "暂无消息" }
        if value.hasPrefix("video-") && value.hasSuffix(".mp4") { return "[视频]" }
        if value.hasPrefix("voice-") && value.hasSuffix("s.m4a") { return "[语音]" }
        if value.hasPrefix("语音-") && ["m4a","webm","ogg","mp4","mpeg"].contains((value as NSString).pathExtension) { return "[语音]" }
        return value
    }
}

struct Conversation: Hashable, Identifiable {
    let id, name: String
    let direct: Bool
    let isTopic: Bool

    init(id: String, name: String, direct: Bool, isTopic: Bool = false) {
        self.id = id
        self.name = name
        self.direct = direct
        self.isTopic = isTopic
    }
}

struct Message: Identifiable, Codable, Equatable {
    let seq: Int
    let senderId, author: String
    var body: String
    let createdAt: String
    var richBody: String?
    var quote, quoteAuthor, quoteFileName, fileName, mediaType, nonce: String?
    var recalled: Bool
    var revision: Int
    var taskCommentMention: Bool?
    var replySeq: Int?
    var id: Int { seq }
    var summary: String { recalled ? "消息已撤回" : (body.isEmpty ? fileName ?? "附件" : body) }
    var quotePreview: String? {
        // 普通消息的 quote 可能是空字符串。
        guard let content = [quote, quoteFileName].compactMap({ $0?.trimmed }).first(where: { !$0.isEmpty }) else {
            return nil
        }
        guard let author = quoteAuthor?.trimmed, !author.isEmpty else { return content }
        return "\(author) · \(content)"
    }
}
struct Attachment: Identifiable, Codable, Equatable {
    let seq, idx: Int
    let fileName: String
    let mediaType: String?
    var id: Int { idx }
    var orcaKey: String { "\(seq):\(idx)" }
    var isImage: Bool {
        let mime = mediaType?.lowercased() ?? ""
        if mime.hasPrefix("image/") { return true }
        if mime.isEmpty || mime == "application/octet-stream" {
            let ext = (fileName as NSString).pathExtension.lowercased()
            return ["png", "jpg", "jpeg", "gif", "webp"].contains(ext)
        }
        return false
    }
    var isVideo: Bool {
        mediaType?.hasPrefix("video/") == true ||
            ["mp4", "mov", "m4v"].contains((fileName as NSString).pathExtension.lowercased())
    }
    var isAudioOrVideo: Bool {
        let mime = mediaType?.lowercased() ?? ""
        if mime.hasPrefix("audio/") || mime.hasPrefix("video/") { return true }
        let ext = (fileName as NSString).pathExtension.lowercased()
        return ["mp3", "m4a", "wav", "ogg", "oga", "opus", "aac", "flac", "mp4", "mov", "m4v", "webm", "ogv"].contains(ext)
    }
    var orcaSelectable: Bool { !isAudioOrVideo }
}
struct Reaction: Codable, Hashable {
    let seq: Int
    let memberId, emoji: String
    var label: String {
        emoji.hasPrefix("fs|") ? String(emoji.split(separator: "|").last ?? "表情") : emoji
    }
}

enum ConversionKind: Codable, Equatable, Hashable {
    case note, todo, task, topic, orca
    case unknown(String)

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer().decode(String.self)
        switch value {
        case "note": self = .note
        case "todo": self = .todo
        case "task": self = .task
        case "topic": self = .topic
        case "orca": self = .orca
        default: self = .unknown(value)
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }

    var rawValue: String {
        switch self {
        case .note: return "note"
        case .todo: return "todo"
        case .task: return "task"
        case .topic: return "topic"
        case .orca: return "orca"
        case .unknown(let value): return value
        }
    }

    var sortOrder: Int {
        switch self {
        case .todo: return 0
        case .task: return 1
        case .note: return 2
        case .topic: return 3
        case .orca: return 4
        case .unknown: return 99
        }
    }
}

struct MessageConversionItem: Codable, Equatable, Identifiable {
    let id: String
    let seq: Int
    let kind: ConversionKind
    let status: String
    let creatorId: String
    let creatorName: String
    let mine: Bool
    let accessible: Bool
    var targetId: String?
    var targetTitle: String?
    var targetStatus: String?
    var targetRoute: String?
    var meta: [String: String]?
    var createdAt: String?
    var updatedAt: String?

    var isVisible: Bool {
        status != "revoked" && kind != .unknown(kind.rawValue)
    }
}

struct MessagePage: Decodable {
    let reactions: [Reaction]?
    let messages: [Message]
    let attachments: [Attachment]?
    let conversions: [MessageConversionItem]?

    init(reactions: [Reaction]?, messages: [Message], attachments: [Attachment]?, conversions: [MessageConversionItem]? = nil) {
        self.reactions = reactions
        self.messages = messages
        self.attachments = attachments
        self.conversions = conversions
    }
}
struct Timeline: Codable, Equatable {
    private(set) var messages: [Message] = []
    private(set) var files: [Int: [Attachment]] = [:]
    private(set) var reactions: [Int: [Reaction]] = [:]
    private(set) var conversions: [Int: [MessageConversionItem]] = [:]
    var hasEarlier = false

    private enum CodingKeys: String, CodingKey {
        case messages, files, reactions, conversions, hasEarlier
    }

    init() {}

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        messages = try container.decodeIfPresent([Message].self, forKey: .messages) ?? []
        files = try container.decodeIfPresent([Int: [Attachment]].self, forKey: .files) ?? [:]
        reactions = try container.decodeIfPresent([Int: [Reaction]].self, forKey: .reactions) ?? [:]
        conversions = try container.decodeIfPresent([Int: [MessageConversionItem]].self, forKey: .conversions) ?? [:]
        hasEarlier = try container.decodeIfPresent(Bool.self, forKey: .hasEarlier) ?? false
    }

    func snapshot(limit: Int = 60) -> Timeline {
        guard messages.count > limit else { return self }
        let kept = Array(messages.suffix(limit))
        let seqs = Set(kept.map(\.seq))
        var copy = Timeline()
        copy.messages = kept
        copy.files = files.filter { seqs.contains($0.key) }
        copy.reactions = reactions.filter { seqs.contains($0.key) }
        copy.conversions = conversions.filter { seqs.contains($0.key) }
        copy.hasEarlier = true
        return copy
    }

    mutating func confirm(_ change: MessageChange, seq: Int) {
        guard let index = messages.firstIndex(where: { $0.seq == seq }),
              messages[index].revision == change.revision else { return }
        messages[index].revision += 1
        messages[index].body = change.body
        messages[index].richBody = change.richBody
        messages[index].recalled = change.recall
        if change.recall {
            messages[index].fileName = nil
            messages[index].mediaType = nil
            files[seq] = []
            reactions[seq] = []
            conversions[seq] = []
        }
        for i in messages.indices where messages[i].replySeq == seq {
            messages[i].quote = change.recall ? "消息已撤回" : String(change.body.prefix(120))
            if change.recall { messages[i].quoteFileName = nil }
        }
    }

    mutating func applyConversions(_ items: [MessageConversionItem], for seqs: [Int]) {
        let targetSet = Set(seqs)
        for seq in targetSet {
            conversions[seq] = items.filter { $0.seq == seq && $0.status != "revoked" }
        }
    }

    mutating func setReaction(_ value: Reaction, active: Bool) {
        guard messages.contains(where: { $0.seq == value.seq && !$0.recalled }) else { return }
        reactions[value.seq, default: []].removeAll { $0 == value }
        if active { reactions[value.seq, default: []].append(value) }
    }
    mutating func merge(_ page: MessagePage, earlier: Bool = false) {
        let responses = Dictionary(grouping: page.reactions ?? [], by: \.seq)
        let grouped = Dictionary(grouping: page.attachments ?? [], by: \.seq)
        let groupedConversions = Dictionary(grouping: page.conversions ?? [], by: \.seq)
        if earlier || messages.isEmpty { hasEarlier = page.messages.count == 60 }
        // Reconnect after a long gap: don't splice two disjoint pages together.
        if !earlier, let first = page.messages.first, let last = messages.last, first.seq > last.seq + 1 {
            messages = []
            files = [:]
            reactions = [:]
            conversions = [:]
            hasEarlier = true
        }
        var byID = Dictionary(uniqueKeysWithValues: messages.map { ($0.seq, $0) })
        for message in page.messages {
            if let old = byID[message.seq], old.revision > message.revision { continue }
            byID[message.seq] = message
            reactions[message.seq] = message.recalled ? [] : responses[message.seq] ?? []
            if page.conversions != nil {
                conversions[message.seq] = message.recalled ? [] : (groupedConversions[message.seq] ?? []).filter { $0.status != "revoked" }
            } else if message.recalled {
                conversions[message.seq] = []
            }
            // WAO returns the first file on the message, and subsequent files separately.
            var attachments = grouped[message.seq] ?? []
            if let name = message.fileName, !attachments.contains(where: { $0.idx == 0 }) {
                attachments.insert(Attachment(seq: message.seq, idx: 0, fileName: name, mediaType: message.mediaType), at: 0)
            }
            files[message.seq] = message.recalled ? [] : attachments
        }
        messages = byID.values.sorted { $0.seq < $1.seq }
    }
}

struct DraftMedia: Codable, Equatable, Identifiable {
    static let maxBytes = 20 * 1024 * 1024
    let id: UUID
    var bytes: Data
    let video: Video?
    var isOriginal: Bool?
    var isEdited: Bool?

    struct Video: Codable, Equatable {
        let seconds: Int
        let poster: Data
    }

    init(_ bytes: Data, video: Video? = nil, isOriginal: Bool? = nil, isEdited: Bool? = nil) {
        id = UUID()
        self.bytes = bytes
        self.video = video
        self.isOriginal = isOriginal
        self.isEdited = isEdited
    }
}

struct ChatDraft: Codable, Equatable {
    var text = ""
    var nonce = String.requestID
    var reply: Int?
    var quote: String?
    var media: [DraftMedia] = []
    var voice: Data?
    var voiceSeconds: Int?

    var isEmpty: Bool { text.isEmpty && media.isEmpty && reply == nil && voice == nil }
    var canSend: Bool { !text.trimmed.isEmpty || !media.isEmpty || voice != nil }
    mutating func revise() { nonce = .requestID }

    func validateMedia(_ additions: [DraftMedia]) throws {
        guard voice == nil else { throw APIError.server("请先移除语音") }
        let all = media + additions
        guard all.count <= 9 else { throw APIError.server("每条消息最多添加 9 个图片或视频") }
        guard all.allSatisfy({ !$0.bytes.isEmpty && $0.bytes.count <= DraftMedia.maxBytes }) else {
            throw APIError.server("单个附件不能为空或超过 20 MB")
        }
        guard all.reduce(0, { $0 + $1.bytes.count }) <= 60 * 1024 * 1024 else {
            throw APIError.server("图片和视频合计超过 60 MB，请分批选择")
        }
    }

    mutating func appendMedia(_ additions: [DraftMedia]) throws {
        try validateMedia(additions)
        media += additions
        revise()
    }
}

// Older versions saved the first photo separately.
extension ChatDraft {
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        text = try values.decode(String.self, forKey: .text)
        nonce = try values.decode(String.self, forKey: .nonce)
        reply = try values.decodeIfPresent(Int.self, forKey: .reply)
        quote = try values.decodeIfPresent(String.self, forKey: .quote)
        voice = try values.decodeIfPresent(Data.self, forKey: .voice)
        voiceSeconds = try values.decodeIfPresent(Int.self, forKey: .voiceSeconds)
        if let items = try values.decodeIfPresent([DraftMedia].self, forKey: .media) {
            media = items
        } else {
            enum Old: CodingKey { case photo, additionalPhotos }
            let old = try decoder.container(keyedBy: Old.self)
            if let first = try old.decodeIfPresent(Data.self, forKey: .photo) { media.append(DraftMedia(first)) }
            for data in try old.decodeIfPresent([Data].self, forKey: .additionalPhotos) ?? [] {
                media.append(DraftMedia(data))
            }
        }
    }
}

struct MessageConversion: Codable, Equatable {
    var todoId: String?
    var noteId: String?
    var hasTodo: Bool { todoId != nil }
    var hasNote: Bool { noteId != nil }
    var isEmpty: Bool { !hasTodo && !hasNote }
}

struct Note: Codable, Equatable, Identifiable {
    let id: String
    let title, author, updated, created, kbId: String?
    let rev: Int?
    let tags: [String]?
    let content: Content?
    let blocks: [Block]?
    let bodyLoaded: Bool?
    struct Block: Codable, Equatable {
        var p, h, call: String?
        var ul, q: [String]?
        var body: String { [h, p, call, ul?.joined(separator: "\n"), q?.joined(separator: "\n")].compactMap { $0 }.joined(separator: "\n") }
    }
    struct Content: Codable, Equatable {
        let markdown: String?
        let document: Node?
        struct Node: Codable, Equatable {
            let type: String?
            let content: [Node]?
            let marks: [Mark]?
            let attrs: Attributes?
            struct Attributes: Codable, Equatable {
                let src, alt: String?
                private enum CodingKeys: CodingKey { case src, alt }
                init(src: String? = nil, alt: String? = nil) {
                    self.src = src
                    self.alt = alt
                }
                init(from decoder: Decoder) throws {
                    let values = try? decoder.container(keyedBy: CodingKeys.self)
                    src = try? values?.decode(String.self, forKey: .src)
                    alt = try? values?.decode(String.self, forKey: .alt)
                }
                func encode(to encoder: Encoder) throws {
                    var container = encoder.container(keyedBy: CodingKeys.self)
                    try container.encodeIfPresent(src, forKey: .src)
                    try container.encodeIfPresent(alt, forKey: .alt)
                }
            }
            struct Mark: Codable, Equatable {}
            var simple: Bool {
                ["doc","paragraph","text","hardBreak"].contains(type ?? "") &&
                (marks ?? []).isEmpty && (content ?? []).allSatisfy(\.simple)
            }
        }
    }
    var text: String {
        if let value = content?.markdown, !value.isEmpty { return value }
        return blocks?.map(\.body).joined(separator: "\n") ?? ""
    }
    var heading: String {
        if let title = title?.trimmed, !title.isEmpty { return title }
        let body = renderedBody
        if !body.summary.trimmed.isEmpty { return String(body.summary.trimmed.prefix(32)) }
        if let alt = body.images.first?.alt, !alt.isEmpty { return alt }
        return body.images.isEmpty ? "未命名小记" : "图片小记"
    }
    var plain: Bool {
        if let document = content?.document { return document.simple && content?.markdown?.isEmpty == false }
        if content?.markdown != nil { return true }
        return (blocks ?? []).allSatisfy { $0.h == nil && $0.ul == nil && $0.q == nil && $0.call == nil }
    }
    func editable(by member: String) -> Bool {
        kbId == "kb-notes" && author == member && rev != nil && bodyLoaded != false && plain
    }
}

struct NoteDraft: Codable, Equatable, Identifiable {
    var id = String.requestID
    var title = ""
    var text = ""
    var labels = ""
    var revision: Int?
    var reviewDay: String?
    var sourceRoom: String? = nil
    var sourceSeq: Int? = nil
    var sourceSeqs: [Int]? = nil
    var disableAutoAi: Bool = false

    private enum CodingKeys: String, CodingKey {
        case id, title, text, labels, revision, reviewDay, sourceRoom, sourceSeq, sourceSeqs, disableAutoAi
    }

    init(
        id: String = String.requestID,
        title: String = "",
        text: String = "",
        labels: String = "",
        revision: Int? = nil,
        reviewDay: String? = nil,
        sourceRoom: String? = nil,
        sourceSeq: Int? = nil,
        sourceSeqs: [Int]? = nil,
        disableAutoAi: Bool = false
    ) {
        self.id = id
        self.title = title
        self.text = text
        self.labels = labels
        self.revision = revision
        self.reviewDay = reviewDay
        self.sourceRoom = sourceRoom
        self.sourceSeq = sourceSeq
        self.sourceSeqs = sourceSeqs
        self.disableAutoAi = disableAutoAi
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decodeIfPresent(String.self, forKey: .id) ?? String.requestID
        title = try container.decodeIfPresent(String.self, forKey: .title) ?? ""
        text = try container.decodeIfPresent(String.self, forKey: .text) ?? ""
        labels = try container.decodeIfPresent(String.self, forKey: .labels) ?? ""
        revision = try container.decodeIfPresent(Int.self, forKey: .revision)
        reviewDay = try container.decodeIfPresent(String.self, forKey: .reviewDay)
        sourceRoom = try container.decodeIfPresent(String.self, forKey: .sourceRoom)
        sourceSeq = try container.decodeIfPresent(Int.self, forKey: .sourceSeq)
        sourceSeqs = try container.decodeIfPresent([Int].self, forKey: .sourceSeqs)
        disableAutoAi = try container.decodeIfPresent(Bool.self, forKey: .disableAutoAi) ?? false
    }

    var resolvedSourceSeqs: [Int] {
        if let list = sourceSeqs {
            let valid = Array(Set(list.filter { $0 > 0 })).sorted()
            if !valid.isEmpty { return valid }
        }
        if let single = sourceSeq, single > 0 { return [single] }
        return []
    }

    var tags: [String] {
        var seen = Set<String>()
        return labels.components(separatedBy: CharacterSet(charactersIn: ",，\n"))
            .map(\.trimmed).filter { !$0.isEmpty && seen.insert($0).inserted }
    }
    var isEmpty: Bool { title.isEmpty && text.isEmpty && labels.isEmpty }
    var draftHeading: String {
        if !title.trimmed.isEmpty { return title.trimmed }
        if !text.trimmed.isEmpty { return String(text.trimmed.prefix(60)) }
        return tags.first.map { "#" + $0 } ?? "未命名草稿"
    }
    var copy: NoteDraft {
        NoteDraft(
            title: title,
            text: text,
            labels: labels,
            sourceRoom: sourceRoom,
            sourceSeq: sourceSeq,
            sourceSeqs: sourceSeqs,
            disableAutoAi: disableAutoAi
        )
    }
    static func editing(_ note: Note) -> NoteDraft {
        NoteDraft(id: note.id, title: note.title ?? "", text: note.text,
                  labels: (note.tags ?? []).joined(separator: "，"), revision: note.rev)
    }
}

struct NoteWrite: Encodable {
    let title: String
    let tags: [String]
    let expectedRev: Int?
    let blocks: [Note.Block]
    struct Content: Encodable {
        let version = 1
        let markdown: String
    }
    struct SourceConversation: Encodable {
        let roomId: String
        let seqs: [Int]
    }
    let content: Content
    let autoTitle: Bool?
    let autoImage: Bool?
    let autoPolish: Bool?
    let autoPolishDisabled: Bool?
    let sourceConversation: SourceConversation?
    init(_ draft: NoteDraft) {
        title = draft.title.trimmed
        tags = draft.tags
        expectedRev = draft.revision
        blocks = [Note.Block(p: draft.text)]
        content = Content(markdown: draft.text)
        let isCreate = draft.revision == nil
        if isCreate && draft.disableAutoAi {
            autoTitle = false
            autoImage = false
            autoPolish = false
            autoPolishDisabled = true
        } else {
            autoTitle = nil
            autoImage = nil
            autoPolish = nil
            autoPolishDisabled = nil
        }
        if isCreate, let room = draft.sourceRoom?.trimmed, !room.isEmpty, !draft.resolvedSourceSeqs.isEmpty {
            sourceConversation = SourceConversation(roomId: room, seqs: draft.resolvedSourceSeqs)
        } else {
            sourceConversation = nil
        }
    }
}

enum OrcaSendMode: String, Codable, CaseIterable, Equatable {
    case home
    case newChat = "new_chat"

    var label: String {
        switch self {
        case .home: return "主对话"
        case .newChat: return "新建对话"
        }
    }
}

enum OrcaNodeOnlineState: String, Codable, Equatable {
    case online
    case sleepingOrStale = "sleeping_or_stale"
    case offline

    init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = OrcaNodeOnlineState(rawValue: raw) ?? .offline
    }

    var label: String {
        switch self {
        case .online: return "在线"
        case .sleepingOrStale: return "可能休眠"
        case .offline: return "离线"
        }
    }
}

struct OrcaNodeBot: Codable, Equatable, Identifiable {
    let id: String
    let name: String
    let agent: String
    let paused: Bool
    let specialty: String
    let hasHomeChat: Bool
}

struct OrcaNode: Codable, Equatable, Identifiable {
    let deviceId: String
    let deviceLabel: String
    let platform: String
    let appVersion: String
    let orcaInstalled: Bool
    let orcaRunning: Bool
    let onlineState: OrcaNodeOnlineState
    let lastSeenAt: String
    let bots: [OrcaNodeBot]
    var id: String { deviceId }
    var platformLabel: String { OrcaHandoffFormatter.platformLabel(platform) }
}

struct OrcaNodesResponse: Codable, Equatable {
    let serverNow: String
    let nodes: [OrcaNode]
}

struct CreateOrcaDispatchRequest: Encodable, Equatable {
    let clientRequestId: String
    let targetNodeId: String?
    let botId: String
    let botName: String
    let mode: String
    let roomId: String
    let seqs: [Int]
    let includeQuotes: Bool
    let selectedAttachments: [String]?
    let instruction: String?
}

struct OrcaDispatch: Codable, Equatable, Identifiable {
    let id: String
    let targetNodeId: String?
    let claimedNodeId: String?
    let botId: String
    let botName: String
    let mode: String
    let roomId: String
    let seqs: [Int]
    let includeQuotes: Bool
    let selectedAttachments: [String]?
    let status: String
    let errorCode: String?
    let errorMessage: String?
    let createdAt: String
    let updatedAt: String
    let expiresAt: String
    let finishedAt: String?
    let dispatchKind: String?
    let targetChatId: String?
    let resultChatId: String?
}

struct CreateOrcaDispatchResponse: Codable, Equatable {
    let dispatch: OrcaDispatch
    let conversions: [MessageConversionItem]
}

struct OrcaPrefs: Codable, Equatable {
    var botId: String
    var mode: OrcaSendMode
}

// MARK: - Conversation Topics

enum TopicStatus: String, Codable, CaseIterable, Equatable {
    case open
    case needsUser = "needs_user"
    case resolved

    init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = TopicStatus(rawValue: raw) ?? .open
    }

    var label: String {
        switch self {
        case .open: return "进行中"
        case .needsUser: return "待确认"
        case .resolved: return "已完成"
        }
    }
}

enum TopicVisibility: String, Codable, CaseIterable, Equatable {
    case shared
    case `private`

    var label: String {
        switch self {
        case .shared: return "会话成员共享"
        case .private: return "仅自己可见"
        }
    }

    static func defaultVisibility(parentRoomId: String?) -> TopicVisibility {
        guard let parent = parentRoomId?.trimmed, !parent.isEmpty else { return .private }
        return .shared
    }
}

enum TopicOrcaTriggerPolicy: String, Codable, CaseIterable, Equatable {
    case ownerOnly = "owner_only"
    case mentionOnly = "mention_only"
    case allParticipants = "all_participants"

    var label: String {
        switch self {
        case .ownerOnly: return "仅属主触发"
        case .mentionOnly: return "仅 @Bot 触发"
        case .allParticipants: return "所有成员触发"
        }
    }
}

struct TopicMeta: Codable, Equatable {
    let roomId: String?
    let parentRoomId: String?
    let parentRoomTitle: String?
    let sourceSeqs: [Int]?
    let status: String?
    let visibility: String?
    let createdBy: String?
    let orcaOwnerMemberId: String?
    let orcaBotId: String?
    let orcaBotName: String?
    let orcaNodeId: String?
    let orcaChatId: String?
    let orcaAutoDispatch: Bool?
    let orcaTriggerPolicy: String?
    let lastDispatchedSeq: Int?
    let createdAt: String?
    let updatedAt: String?
    let resolvedAt: String?

    init(
        roomId: String? = nil,
        parentRoomId: String? = nil,
        parentRoomTitle: String? = nil,
        sourceSeqs: [Int]? = nil,
        status: String? = TopicStatus.open.rawValue,
        visibility: String? = TopicVisibility.private.rawValue,
        createdBy: String? = nil,
        orcaOwnerMemberId: String? = nil,
        orcaBotId: String? = nil,
        orcaBotName: String? = nil,
        orcaNodeId: String? = nil,
        orcaChatId: String? = nil,
        orcaAutoDispatch: Bool? = nil,
        orcaTriggerPolicy: String? = TopicOrcaTriggerPolicy.ownerOnly.rawValue,
        lastDispatchedSeq: Int? = nil,
        createdAt: String? = nil,
        updatedAt: String? = nil,
        resolvedAt: String? = nil
    ) {
        self.roomId = roomId
        self.parentRoomId = parentRoomId
        self.parentRoomTitle = parentRoomTitle
        self.sourceSeqs = sourceSeqs
        self.status = status
        self.visibility = visibility
        self.createdBy = createdBy
        self.orcaOwnerMemberId = orcaOwnerMemberId
        self.orcaBotId = orcaBotId
        self.orcaBotName = orcaBotName
        self.orcaNodeId = orcaNodeId
        self.orcaChatId = orcaChatId
        self.orcaAutoDispatch = orcaAutoDispatch
        self.orcaTriggerPolicy = orcaTriggerPolicy
        self.lastDispatchedSeq = lastDispatchedSeq
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.resolvedAt = resolvedAt
    }

    var topicStatus: TopicStatus {
        TopicStatus(rawValue: status ?? "") ?? .open
    }

    var isResolved: Bool {
        topicStatus == .resolved
    }

    var topicVisibility: TopicVisibility {
        TopicVisibility(rawValue: visibility ?? "") ?? .private
    }

    var triggerPolicy: TopicOrcaTriggerPolicy {
        TopicOrcaTriggerPolicy(rawValue: orcaTriggerPolicy ?? "") ?? .ownerOnly
    }

    var hasOrcaBinding: Bool {
        !(orcaBotId?.trimmed.isEmpty ?? true) || !(orcaBotName?.trimmed.isEmpty ?? true)
    }

    var autoDispatchEnabled: Bool {
        orcaAutoDispatch ?? true
    }

    func canSyncToOrca(memberId: String, roomLastSeq: Int) -> Bool {
        guard hasOrcaBinding, orcaOwnerMemberId == memberId else { return false }
        return roomLastSeq > (lastDispatchedSeq ?? 0)
    }

    func isOrcaOwner(_ memberId: String) -> Bool {
        guard let owner = orcaOwnerMemberId?.trimmed, !owner.isEmpty else { return false }
        return owner == memberId
    }
}

struct CreateTopicRequest: Encodable, Equatable {
    let nonce: String
    let title: String?
    let parentRoomId: String?
    let sourceSeqs: [Int]?
    let visibility: String?
    let initialMessage: String?
    let orcaBotId: String?
    let orcaBotName: String?
    let orcaNodeId: String?
    let orcaAutoDispatch: Bool?
    let orcaTriggerPolicy: String?
    let includeQuotes: Bool?
    let selectedAttachments: [String]?
}

struct UpdateTopicRequest: Encodable, Equatable {
    let title: String?
    let status: String?
    let orcaBotId: String?
    let orcaBotName: String?
    let orcaNodeId: String?
    let orcaAutoDispatch: Bool?
    let orcaTriggerPolicy: String?
    let unbindOrca: Bool?

    init(
        title: String? = nil,
        status: String? = nil,
        orcaBotId: String? = nil,
        orcaBotName: String? = nil,
        orcaNodeId: String? = nil,
        orcaAutoDispatch: Bool? = nil,
        orcaTriggerPolicy: String? = nil,
        unbindOrca: Bool? = nil
    ) {
        self.title = title
        self.status = status
        self.orcaBotId = orcaBotId
        self.orcaBotName = orcaBotName
        self.orcaNodeId = orcaNodeId
        self.orcaAutoDispatch = orcaAutoDispatch
        self.orcaTriggerPolicy = orcaTriggerPolicy
        self.unbindOrca = unbindOrca
    }
}

struct SyncTopicOrcaRequest: Encodable, Equatable {
    let instruction: String?
    let targetNodeId: String?
}

struct TopicDetailResponse: Codable, Equatable {
    let roomId: String
    let title: String
    let topic: TopicMeta
    let anchorSeq: Int?
    let dispatch: OrcaDispatch?
    let conversions: [MessageConversionItem]?
}

struct TopicListItem: Codable, Equatable, Identifiable {
    let roomId: String
    let title: String
    let lastSeq: Int
    let unread: Int
    let preview: String?
    let updatedAt: String
    let completed: Bool
    let topic: TopicMeta
    var id: String { roomId }
}

enum TopicRequestBuilder {
    static func makeCreateRequest(
        nonce: String = "ios_topic_" + String.requestID,
        title: String? = nil,
        parentRoomId: String? = nil,
        sourceSeqs: [Int]? = nil,
        visibility: TopicVisibility? = nil,
        initialMessage: String? = nil,
        orcaBotId: String? = nil,
        orcaBotName: String? = nil,
        orcaNodeId: String? = nil,
        orcaAutoDispatch: Bool? = nil,
        orcaTriggerPolicy: TopicOrcaTriggerPolicy? = nil,
        includeQuotes: Bool? = nil,
        selectedAttachments: [String]? = nil
    ) -> CreateTopicRequest {
        let cleanParent = parentRoomId?.trimmed
        let resolvedParent = (cleanParent?.isEmpty == false) ? cleanParent : nil
        let resolvedVisibility = visibility ?? TopicVisibility.defaultVisibility(parentRoomId: resolvedParent)
        let cleanTitle = title?.trimmed
        let cleanInitial = initialMessage?.trimmed
        let cleanBotId = orcaBotId?.trimmed
        let cleanBotName = orcaBotName?.trimmed
        let hasBot = (cleanBotId?.isEmpty == false) || (cleanBotName?.isEmpty == false)
        let resolvedPolicy = orcaTriggerPolicy ?? .ownerOnly
        let validSeqs = sourceSeqs.map { Array(Set($0.filter { $0 > 0 })).sorted() }
        return CreateTopicRequest(
            nonce: nonce,
            title: cleanTitle?.isEmpty == false ? cleanTitle : nil,
            parentRoomId: resolvedParent,
            sourceSeqs: validSeqs?.isEmpty == false ? validSeqs : nil,
            visibility: resolvedVisibility.rawValue,
            initialMessage: cleanInitial?.isEmpty == false ? cleanInitial : nil,
            orcaBotId: cleanBotId?.isEmpty == false ? cleanBotId : nil,
            orcaBotName: cleanBotName?.isEmpty == false ? cleanBotName : nil,
            orcaNodeId: orcaNodeId?.trimmed.isEmpty == false ? orcaNodeId?.trimmed : nil,
            orcaAutoDispatch: hasBot ? (orcaAutoDispatch ?? true) : nil,
            orcaTriggerPolicy: hasBot ? resolvedPolicy.rawValue : nil,
            includeQuotes: includeQuotes,
            selectedAttachments: selectedAttachments
        )
    }

    static func makeFusedOrcaTopicRequest(
        nonce: String = "ios_topic_" + String.requestID,
        title: String? = nil,
        roomId: String,
        seqs: [Int],
        visibility: TopicVisibility? = nil,
        instruction: String? = nil,
        botId: String,
        botName: String,
        targetNodeId: String? = nil,
        triggerPolicy: TopicOrcaTriggerPolicy = .ownerOnly,
        includeQuotes: Bool = true,
        selectedAttachments: [String]? = nil
    ) -> CreateTopicRequest {
        makeCreateRequest(
            nonce: nonce,
            title: title,
            parentRoomId: roomId,
            sourceSeqs: seqs,
            visibility: visibility ?? TopicVisibility.defaultVisibility(parentRoomId: roomId),
            initialMessage: instruction,
            orcaBotId: botId,
            orcaBotName: botName,
            orcaNodeId: targetNodeId,
            orcaAutoDispatch: true,
            orcaTriggerPolicy: triggerPolicy,
            includeQuotes: includeQuotes,
            selectedAttachments: selectedAttachments
        )
    }
}

enum InboxFilter: String, CaseIterable, Equatable {
    case all = "全部"
    case unread = "未读"
    case direct = "私聊"
    case groups = "群聊"
    case topics = "话题"

    func includes(_ room: Room) -> Bool {
        switch self {
        case .all: return true
        case .unread: return room.unread > 0 || room.manualUnread == true
        case .direct: return room.direct
        case .groups: return room.isGroup
        case .topics: return room.isTopic
        }
    }

    static func partition(rooms: [Room], filter: InboxFilter, query: String, titleProvider: (Room) -> String) -> (active: [Room], completed: [Room]) {
        let term = query.trimmed
        let matched = rooms.filter { room in
            guard filter.includes(room) else { return false }
            guard !term.isEmpty else { return true }
            if titleProvider(room).localizedCaseInsensitiveContains(term) { return true }
            if room.preview?.localizedCaseInsensitiveContains(term) == true { return true }
            if room.topic?.orcaBotName?.localizedCaseInsensitiveContains(term) == true { return true }
            if room.topic?.parentRoomTitle?.localizedCaseInsensitiveContains(term) == true { return true }
            return false
        }
        let active = matched.filter { !$0.isCompleted }
        let completed = matched.filter(\.isCompleted)
        return (active, completed)
    }
}
