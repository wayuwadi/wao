import Foundation

enum ChatTimestampFormatter {
    static let serverBusinessTimeZone = TimeZone(identifier: "Asia/Shanghai") ?? TimeZone(secondsFromGMT: 8 * 3600)!

    private static let cacheLock = NSLock()
    private static var cachedDayKey = ""
    private static var cachedZoneId = ""
    private static var cachedDayExpires: TimeInterval = 0
    private static let shortTimeCache = BoundedLRUCache<String, String>(capacity: 512)

    private static func currentDayKey(in timeZone: TimeZone) -> String {
        let now = Date().timeIntervalSinceReferenceDate
        let zoneId = timeZone.identifier
        cacheLock.lock()
        defer { cacheLock.unlock() }
        if now < cachedDayExpires && cachedZoneId == zoneId && !cachedDayKey.isEmpty {
            return cachedDayKey
        }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        let comps = cal.dateComponents([.year, .month, .day], from: Date(timeIntervalSinceReferenceDate: now))
        cachedDayKey = String(format: "%04d-%02d-%02d", comps.year ?? 0, comps.month ?? 0, comps.day ?? 0)
        cachedZoneId = zoneId
        cachedDayExpires = now + 30
        return cachedDayKey
    }

    private static func parseDigits(_ bytes: ArraySlice<UInt8>, start: inout Int, count: Int) -> Int? {
        guard start + count <= bytes.count else { return nil }
        let base = bytes.startIndex
        var value = 0
        for offset in 0..<count {
            let b = bytes[base + start + offset]
            guard b >= 48 && b <= 57 else { return nil }
            value = value * 10 + Int(b - 48)
        }
        start += count
        return value
    }

    static func parse(_ raw: String, naiveTimeZone: TimeZone = serverBusinessTimeZone) -> Date? {
        let trimmed = raw.trimmed
        guard !trimmed.isEmpty else { return nil }
        let bytes = ArraySlice(trimmed.utf8)
        var idx = 0
        let count = bytes.count
        let base = bytes.startIndex

        // YYYY-MM-DD[T ]HH:mm(:ss)?(.frac)?(Z|z|[+-]HH:?MM?)?
        guard let year = parseDigits(bytes, start: &idx, count: 4),
              idx < count, bytes[base + idx] == 45 else { return nil }
        idx += 1
        guard let month = parseDigits(bytes, start: &idx, count: 2),
              (1...12).contains(month),
              idx < count, bytes[base + idx] == 45 else { return nil }
        idx += 1
        guard let day = parseDigits(bytes, start: &idx, count: 2),
              (1...31).contains(day),
              idx < count, (bytes[base + idx] == 84 || bytes[base + idx] == 32) else { return nil }
        idx += 1
        guard let hour = parseDigits(bytes, start: &idx, count: 2),
              (0...23).contains(hour),
              idx < count, bytes[base + idx] == 58 else { return nil }
        idx += 1
        guard let minute = parseDigits(bytes, start: &idx, count: 2),
              (0...59).contains(minute) else { return nil }

        var second = 0
        if idx < count && bytes[base + idx] == 58 {
            idx += 1
            guard let parsedSecond = parseDigits(bytes, start: &idx, count: 2),
                  (0...59).contains(parsedSecond) else { return nil }
            second = parsedSecond
        }

        var nanosecond = 0
        if idx < count && bytes[base + idx] == 46 {
            idx += 1
            var fracDigits = 0
            var multiplier = 100_000_000
            while idx < count {
                let b = bytes[base + idx]
                guard b >= 48 && b <= 57 else { break }
                if fracDigits < 9 {
                    nanosecond += Int(b - 48) * multiplier
                    multiplier /= 10
                }
                fracDigits += 1
                idx += 1
            }
            guard fracDigits > 0 else { return nil }
        }

        let resolvedTimeZone: TimeZone
        if idx == count {
            resolvedTimeZone = naiveTimeZone
        } else {
            let marker = bytes[base + idx]
            if marker == 90 || marker == 122 { // 'Z' or 'z'
                idx += 1
                guard idx == count else { return nil }
                resolvedTimeZone = TimeZone(secondsFromGMT: 0)!
            } else if marker == 43 || marker == 45 { // '+' or '-'
                let sign = marker == 43 ? 1 : -1
                idx += 1
                guard let offsetHours = parseDigits(bytes, start: &idx, count: 2),
                      (0...23).contains(offsetHours) else { return nil }
                var offsetMinutes = 0
                if idx < count {
                    if bytes[base + idx] == 58 {
                        idx += 1
                        guard let parsedMins = parseDigits(bytes, start: &idx, count: 2),
                              (0...59).contains(parsedMins) else { return nil }
                        offsetMinutes = parsedMins
                    } else if idx + 2 == count {
                        guard let parsedMins = parseDigits(bytes, start: &idx, count: 2),
                              (0...59).contains(parsedMins) else { return nil }
                        offsetMinutes = parsedMins
                    } else {
                        return nil
                    }
                }
                guard idx == count else { return nil }
                let totalSeconds = sign * (offsetHours * 3600 + offsetMinutes * 60)
                guard let tz = TimeZone(secondsFromGMT: totalSeconds) else { return nil }
                resolvedTimeZone = tz
            } else {
                return nil
            }
        }

        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = resolvedTimeZone
        var comps = DateComponents()
        comps.calendar = cal
        comps.timeZone = resolvedTimeZone
        comps.year = year
        comps.month = month
        comps.day = day
        comps.hour = hour
        comps.minute = minute
        comps.second = second
        comps.nanosecond = nanosecond
        guard let date = cal.date(from: comps) else { return nil }
        let verify = cal.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
        guard verify.year == year, verify.month == month, verify.day == day,
              verify.hour == hour, verify.minute == minute, verify.second == second else {
            return nil
        }
        return date
    }

    static func formatServerLocalISO(_ date: Date = Date(), timeZone: TimeZone = serverBusinessTimeZone) -> String {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        let c = cal.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
        return String(
            format: "%04d-%02d-%02dT%02d:%02d:%02d",
            c.year ?? 0, c.month ?? 0, c.day ?? 0,
            c.hour ?? 0, c.minute ?? 0, c.second ?? 0
        )
    }

    static func shortTime(
        for raw: String,
        now: Date = Date(),
        displayTimeZone: TimeZone = .current,
        naiveTimeZone: TimeZone = serverBusinessTimeZone
    ) -> String {
        guard let parsed = parse(raw, naiveTimeZone: naiveTimeZone) else {
            return raw
        }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = displayTimeZone
        let dateComps = cal.dateComponents([.year, .month, .day, .hour, .minute], from: parsed)
        let nowComps = cal.dateComponents([.year, .month, .day], from: now)
        if dateComps.year == nowComps.year && dateComps.month == nowComps.month && dateComps.day == nowComps.day {
            return String(format: "%02d:%02d", dateComps.hour ?? 0, dateComps.minute ?? 0)
        }
        return String(format: "%02d/%02d", dateComps.month ?? 0, dateComps.day ?? 0)
    }

    fileprivate static func cachedShortTime(for raw: String) -> String {
        let tz = TimeZone.current
        let dayKey = currentDayKey(in: tz)
        let cacheKey = "\(tz.identifier)|\(dayKey)|\(raw)"
        if let hit = shortTimeCache.get(cacheKey) {
            return hit
        }
        let formatted = shortTime(for: raw, now: Date(), displayTimeZone: tz, naiveTimeZone: serverBusinessTimeZone)
        shortTimeCache.set(formatted, for: cacheKey)
        return formatted
    }
}

extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
    static var requestID: String { UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "") }
    var shortTime: String {
        ChatTimestampFormatter.cachedShortTime(for: self)
    }
}

struct Inbox: Codable, Equatable {
    let rooms: [Room]
    var people: [Person]
    var onlineByMember: [String: Bool]?
    var activityByMember: [String: String]?
    var presenceByMember: [String: MemberPresence]?
    var typingByRoom: [String: [TypingMember]]?

    private enum CodingKeys: String, CodingKey {
        case rooms, people, onlineByMember, activityByMember, presenceByMember, typingByRoom
    }

    init(
        rooms: [Room],
        people: [Person],
        onlineByMember: [String: Bool]? = nil,
        activityByMember: [String: String]? = nil,
        presenceByMember: [String: MemberPresence]? = nil,
        typingByRoom: [String: [TypingMember]]? = nil
    ) {
        self.rooms = rooms
        self.people = people
        self.onlineByMember = onlineByMember
        self.activityByMember = activityByMember
        self.presenceByMember = presenceByMember
        self.typingByRoom = typingByRoom
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        rooms = try container.decode([Room].self, forKey: .rooms)
        people = try container.decode([Person].self, forKey: .people)
        onlineByMember = try container.decodeIfPresent([String: Bool].self, forKey: .onlineByMember)
        activityByMember = try container.decodeIfPresent([String: String].self, forKey: .activityByMember)
        presenceByMember = try container.decodeIfPresent([String: MemberPresence].self, forKey: .presenceByMember)
        typingByRoom = (try? container.decodeIfPresent([String: [TypingMember]].self, forKey: .typingByRoom)) ?? nil
    }

    // Never persist volatile presence or typing signals to disk cache.
    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(rooms, forKey: .rooms)
        try container.encode(people, forKey: .people)
    }

    func online(_ id: String) -> Bool? {
        if let presence = presenceByMember?[id]?.normalizedForDisplay() { return presence.online }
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
        var lastWaterAt: Int64?
        var lastReadyAt: Int64?
        var lastOfflineAt: Int64?
        var lastMeditateAt: Int64?
        var meditateTodayCount: Int?
        let groupAdmin: Bool?

        private enum CodingKeys: String, CodingKey {
            case roomId, memberId, name, avatarVersion, joinedSeq, readSeq
            case lastWaterAt, lastReadyAt, lastOfflineAt, lastMeditateAt, meditateTodayCount
            case groupAdmin
        }

        init(roomId: String, memberId: String, name: String, avatarVersion: Int?,
             joinedSeq: Int?, readSeq: Int?, lastReadyAt: Int64? = nil, lastOfflineAt: Int64? = nil,
             groupAdmin: Bool? = nil, lastWaterAt: Int64? = nil, lastMeditateAt: Int64? = nil,
             meditateTodayCount: Int? = nil) {
            self.roomId = roomId
            self.memberId = memberId
            self.name = name
            self.avatarVersion = avatarVersion
            self.joinedSeq = joinedSeq
            self.readSeq = readSeq
            self.lastWaterAt = lastWaterAt.flatMap { $0 > 0 ? $0 : nil }
            self.lastReadyAt = lastReadyAt.flatMap { $0 > 0 ? $0 : nil }
            self.lastOfflineAt = lastOfflineAt.flatMap { $0 > 0 ? $0 : nil }
            self.lastMeditateAt = lastMeditateAt.flatMap { $0 > 0 ? $0 : nil }
            self.meditateTodayCount = meditateTodayCount
            self.groupAdmin = groupAdmin
        }

        private static func decodeOptionalEpochMillis(
            _ container: KeyedDecodingContainer<CodingKeys>,
            forKey key: CodingKeys
        ) -> Int64? {
            if let intValue = try? container.decodeIfPresent(Int64.self, forKey: key) {
                return intValue > 0 ? intValue : nil
            }
            if let doubleValue = try? container.decodeIfPresent(Double.self, forKey: key),
               doubleValue.isFinite, doubleValue > 0 {
                return Int64(doubleValue)
            }
            if let stringValue = try? container.decodeIfPresent(String.self, forKey: key) {
                let trimmed = stringValue.trimmed
                if let intValue = Int64(trimmed) {
                    return intValue > 0 ? intValue : nil
                }
                if let date = PresencePresentation.parseTimestamp(trimmed) {
                    let ms = DirectRhythmEngine.epochMillis(date)
                    return ms > 0 ? ms : nil
                }
            }
            return nil
        }

        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            roomId = try container.decode(String.self, forKey: .roomId)
            memberId = try container.decode(String.self, forKey: .memberId)
            name = try container.decode(String.self, forKey: .name)
            avatarVersion = try container.decodeIfPresent(Int.self, forKey: .avatarVersion)
            joinedSeq = try container.decodeIfPresent(Int.self, forKey: .joinedSeq)
            readSeq = try container.decodeIfPresent(Int.self, forKey: .readSeq)
            lastWaterAt = Self.decodeOptionalEpochMillis(container, forKey: .lastWaterAt)
            lastReadyAt = Self.decodeOptionalEpochMillis(container, forKey: .lastReadyAt)
            lastOfflineAt = Self.decodeOptionalEpochMillis(container, forKey: .lastOfflineAt)
            lastMeditateAt = Self.decodeOptionalEpochMillis(container, forKey: .lastMeditateAt)
            meditateTodayCount = try? container.decodeIfPresent(Int.self, forKey: .meditateTodayCount)
            groupAdmin = try container.decodeIfPresent(Bool.self, forKey: .groupAdmin)
        }
    }
    func title(for room: Room, me: String) -> String {
        if room.direct, let peer = people.first(where: { $0.roomId == room.id && $0.memberId != me }) {
            return peer.name
        }
        return room.title.trimmed.isEmpty ? (room.direct ? "私聊" : "群聊") : room.title
    }

    func withRooms(_ rooms: [Room]) -> Inbox {
        Inbox(
            rooms: rooms,
            people: people,
            onlineByMember: onlineByMember,
            activityByMember: activityByMember,
            presenceByMember: presenceByMember,
            typingByRoom: typingByRoom
        )
    }
}

struct ChatStatus {
    let direct: Bool
    let isSelfChat: Bool
    let mine: Inbox.Person?
    let peers: [Inbox.Person]
    let peer: Inbox.Person?
    let online: Bool?
    let activity: String?
    let presence: MemberPresence?

    var canShowDirectRhythm: Bool {
        DirectRhythmEngine.shouldShowRhythmSection(isDirect: direct, isSelfChat: isSelfChat) && peer != nil
    }

    init(_ chat: Conversation, inbox: Inbox, me: String) {
        direct = chat.direct
        mine = inbox.people.first { $0.roomId == chat.id && $0.memberId == me }
        peers = inbox.people.filter { $0.roomId == chat.id && $0.memberId != me }
        let roomIsSelf = inbox.rooms.first(where: { $0.id == chat.id })?.isSelfChat == true
        isSelfChat = roomIsSelf || (chat.direct && peers.isEmpty)
        if chat.direct && peers.count == 1 {
            let single = peers[0]
            let normalizedPresence = inbox.presenceByMember?[single.memberId]?.normalizedForDisplay()
            peer = single
            online = normalizedPresence?.online ?? inbox.online(single.memberId)
            activity = normalizedPresence?.activity ?? inbox.activityByMember?[single.memberId]
            presence = normalizedPresence
        } else {
            peer = nil
            online = nil
            activity = nil
            presence = nil
        }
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
    let ownerId: String?
    let isSelfChat: Bool?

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
        ownerId: String? = nil,
        isSelfChat: Bool? = nil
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
        self.ownerId = ownerId
        self.isSelfChat = isSelfChat
    }

    var isLegacyTopic: Bool { roomKind == "topic" }
    var isCompleted: Bool { completed == true }
    var isGroup: Bool { !direct && !isLegacyTopic }

    var previewText: String {
        guard let value = preview?.trimmed, !value.isEmpty else { return "暂无消息" }
        if let callPreview = DirectCallPresentation.sanitizePreviewText(value) { return callPreview }
        if value.hasPrefix("video-") && value.hasSuffix(".mp4") { return "[视频]" }
        if value.hasPrefix("voice-") && value.hasSuffix("s.m4a") { return "[语音]" }
        if value.hasPrefix("语音-") && ["m4a","webm","ogg","mp4","mpeg"].contains((value as NSString).pathExtension) { return "[语音]" }
        let cleaned = ChatRichTextMarkdown.stripForPreview(value)
        return cleaned.isEmpty ? value : cleaned
    }

    func markingRead(through seq: Int) -> Room {
        guard seq > 0 else { return self }
        let nextReadSeq = max(readSeq, seq)
        if lastSeq <= nextReadSeq {
            if unread == 0 && readSeq == nextReadSeq && manualUnread != true && latestUnreadSeq == nil {
                return self
            }
            return Room(
                id: id,
                title: title,
                updatedAt: updatedAt,
                direct: direct,
                pinned: pinned,
                muted: muted,
                unread: 0,
                lastSeq: lastSeq,
                readSeq: nextReadSeq,
                joinedSeq: joinedSeq,
                latestUnreadSeq: nil,
                preview: preview,
                manualUnread: false,
                avatarVersion: avatarVersion,
                completed: completed,
                roomKind: roomKind,
                ownerId: ownerId,
                isSelfChat: isSelfChat
            )
        }
        guard readSeq < nextReadSeq else { return self }
        let remainingCeiling = max(1, lastSeq - nextReadSeq)
        let nextUnread = unread > 0 ? min(unread, remainingCeiling) : remainingCeiling
        let nextLatestUnread: Int? = {
            if let latestUnreadSeq, latestUnreadSeq > nextReadSeq { return latestUnreadSeq }
            return lastSeq
        }()
        return Room(
            id: id,
            title: title,
            updatedAt: updatedAt,
            direct: direct,
            pinned: pinned,
            muted: muted,
            unread: nextUnread,
            lastSeq: lastSeq,
            readSeq: nextReadSeq,
            joinedSeq: joinedSeq,
            latestUnreadSeq: nextLatestUnread,
            preview: preview,
            manualUnread: false,
            avatarVersion: avatarVersion,
            completed: completed,
            roomKind: roomKind,
            ownerId: ownerId,
            isSelfChat: isSelfChat
        )
    }
}

struct Conversation: Hashable, Identifiable {
    let id, name: String
    let direct: Bool

    init(id: String, name: String, direct: Bool) {
        self.id = id
        self.name = name
        self.direct = direct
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
    var meta: MessageMeta? = nil
    var quoteDeleted: Bool? = nil
    var threadSummary: MessageThreadSummary? = nil
    var threadRootSeq: Int? = nil

    private enum CodingKeys: String, CodingKey {
        case seq, senderId, author, body, createdAt, richBody
        case quote, quoteAuthor, quoteFileName, fileName, mediaType, nonce
        case recalled, revision, taskCommentMention, replySeq, meta, quoteDeleted
        case threadSummary, threadRootSeq
        case metaJson, meta_json
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(seq, forKey: .seq)
        try container.encode(senderId, forKey: .senderId)
        try container.encode(author, forKey: .author)
        try container.encode(body, forKey: .body)
        try container.encode(createdAt, forKey: .createdAt)
        try container.encodeIfPresent(richBody, forKey: .richBody)
        try container.encodeIfPresent(quote, forKey: .quote)
        try container.encodeIfPresent(quoteAuthor, forKey: .quoteAuthor)
        try container.encodeIfPresent(quoteFileName, forKey: .quoteFileName)
        try container.encodeIfPresent(fileName, forKey: .fileName)
        try container.encodeIfPresent(mediaType, forKey: .mediaType)
        try container.encodeIfPresent(nonce, forKey: .nonce)
        try container.encode(recalled, forKey: .recalled)
        try container.encode(revision, forKey: .revision)
        try container.encodeIfPresent(taskCommentMention, forKey: .taskCommentMention)
        try container.encodeIfPresent(replySeq, forKey: .replySeq)
        try container.encodeIfPresent(meta, forKey: .meta)
        try container.encodeIfPresent(quoteDeleted, forKey: .quoteDeleted)
        try container.encodeIfPresent(threadSummary, forKey: .threadSummary)
        try container.encodeIfPresent(threadRootSeq, forKey: .threadRootSeq)
    }

    var id: Int { seq }
    var isQuoteDeleted: Bool { quoteDeleted == true }
    var isOrcaTwinMessage: Bool { meta?.kind == "orca_twin" }
    var isOrcaTwinNotice: Bool { meta?.kind == "orca_twin_notice" }
    var isAiAnswerMessage: Bool {
        senderId == "bot:wao-ai" || meta?.kind == "ai_answer" || meta?.kind == "chat_ai"
    }
    var isAssistantCardMessage: Bool { isOrcaTwinMessage || isAiAnswerMessage }
    var directCallRecord: DirectCallRecord? { meta?.directCallRecord() }
    var isDirectCallMessage: Bool { directCallRecord != nil }
    var copyableText: String { directCallRecord?.copyText ?? body }
    var weReadQuotePayload: WeReadQuoteCardPayload? { meta?.weReadQuotePayload(fallbackBody: body) }
    var isWeReadQuoteMessage: Bool { weReadQuotePayload != nil }
    var summary: String {
        if recalled { return "消息已撤回" }
        if let call = directCallRecord { return call.previewText }
        if !body.isEmpty { return body }
        if let quote = weReadQuotePayload {
            return "《\(quote.bookTitle)》\(quote.quote)"
        }
        return fileName ?? "附件"
    }
    var quotePreview: String? {
        if quoteDeleted == true {
            return "原消息已删除"
        }
        // 普通消息的 quote 可能是空字符串。
        guard let rawContent = [quote, quoteFileName].compactMap({ $0?.trimmed }).first(where: { !$0.isEmpty }) else {
            return nil
        }
        let content: String
        if let callPreview = DirectCallPresentation.sanitizePreviewText(rawContent) {
            content = callPreview
        } else {
            let stripped = ChatRichTextMarkdown.stripForPreview(rawContent)
            content = stripped.isEmpty ? rawContent : stripped
        }
        guard let author = quoteAuthor?.trimmed, !author.isEmpty else { return content }
        return "\(author) · \(content)"
    }
}

extension Message {
    private static func decodeMeta(from container: KeyedDecodingContainer<CodingKeys>) -> MessageMeta? {
        for key in [CodingKeys.meta, CodingKeys.metaJson, CodingKeys.meta_json] {
            if let direct = try? container.decodeIfPresent(MessageMeta.self, forKey: key) {
                return direct
            }
            if let rawString = try? container.decodeIfPresent(String.self, forKey: key),
               let data = rawString.trimmed.data(using: .utf8),
               let parsed = try? JSONDecoder().decode(MessageMeta.self, from: data) {
                return parsed
            }
        }
        return nil
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        seq = try container.decode(Int.self, forKey: .seq)
        senderId = try container.decode(String.self, forKey: .senderId)
        author = try container.decode(String.self, forKey: .author)
        body = try container.decode(String.self, forKey: .body)
        createdAt = try container.decode(String.self, forKey: .createdAt)
        richBody = (try? container.decodeIfPresent(String.self, forKey: .richBody)) ?? nil
        quote = (try? container.decodeIfPresent(String.self, forKey: .quote)) ?? nil
        quoteAuthor = (try? container.decodeIfPresent(String.self, forKey: .quoteAuthor)) ?? nil
        quoteFileName = (try? container.decodeIfPresent(String.self, forKey: .quoteFileName)) ?? nil
        fileName = (try? container.decodeIfPresent(String.self, forKey: .fileName)) ?? nil
        mediaType = (try? container.decodeIfPresent(String.self, forKey: .mediaType)) ?? nil
        nonce = (try? container.decodeIfPresent(String.self, forKey: .nonce)) ?? nil
        recalled = try container.decode(Bool.self, forKey: .recalled)
        revision = try container.decode(Int.self, forKey: .revision)
        taskCommentMention = (try? container.decodeIfPresent(Bool.self, forKey: .taskCommentMention)) ?? nil
        replySeq = (try? container.decodeIfPresent(Int.self, forKey: .replySeq)) ?? nil
        meta = Self.decodeMeta(from: container)
        quoteDeleted = (try? container.decodeIfPresent(Bool.self, forKey: .quoteDeleted)) ?? nil
        var decodedSummary = (try? container.decodeIfPresent(MessageThreadSummary.self, forKey: .threadSummary)) ?? nil
        if var summary = decodedSummary, summary.rootSeq <= 0 {
            summary.rootSeq = seq
            decodedSummary = summary
        }
        threadSummary = decodedSummary
        if let rootSeqInt = try? container.decodeIfPresent(Int.self, forKey: .threadRootSeq) {
            threadRootSeq = rootSeqInt
        } else if let rootSeqInt64 = try? container.decodeIfPresent(Int64.self, forKey: .threadRootSeq) {
            threadRootSeq = Int(rootSeqInt64)
        } else {
            threadRootSeq = nil
        }
    }
}

struct DeleteMessagesRequest: Encodable, Equatable {
    let seqs: [Int]
}

struct DeleteMessagesResult: Codable, Equatable {
    let roomId: String
    let deletedSeqs: [Int]
    let alreadyDeletedSeqs: [Int]
    let latestVisibleSeq: Int

    init(roomId: String, deletedSeqs: [Int], alreadyDeletedSeqs: [Int], latestVisibleSeq: Int) {
        self.roomId = roomId
        self.deletedSeqs = deletedSeqs
        self.alreadyDeletedSeqs = alreadyDeletedSeqs
        self.latestVisibleSeq = latestVisibleSeq
    }

    private enum CodingKeys: String, CodingKey {
        case roomId, deletedSeqs, alreadyDeletedSeqs, latestVisibleSeq
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        roomId = try container.decode(String.self, forKey: .roomId)
        deletedSeqs = try container.decodeIfPresent([Int].self, forKey: .deletedSeqs) ?? []
        alreadyDeletedSeqs = try container.decodeIfPresent([Int].self, forKey: .alreadyDeletedSeqs) ?? []
        latestVisibleSeq = try container.decodeIfPresent(Int.self, forKey: .latestVisibleSeq) ?? 0
    }

    var allRemovedSeqs: Set<Int> {
        Set(deletedSeqs).union(alreadyDeletedSeqs)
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
    case note, todo, task, orca
    case unknown(String)

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer().decode(String.self)
        switch value {
        case "note": self = .note
        case "todo": self = .todo
        case "task": self = .task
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
        case .orca: return "orca"
        case .unknown(let value): return value
        }
    }

    var sortOrder: Int {
        switch self {
        case .todo: return 0
        case .task: return 1
        case .note: return 2
        case .orca: return 3
        case .unknown: return 99
        }
    }
}

private enum TolerantMetaValue: Decodable {
    case string(String)
    case bool(Bool)
    case int(Int)
    case double(Double)
    case intArray([Int])
    case stringArray([String])
    case null

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let str = try? container.decode(String.self) {
            self = .string(str)
        } else if let boolVal = try? container.decode(Bool.self) {
            self = .bool(boolVal)
        } else if let intVal = try? container.decode(Int.self) {
            self = .int(intVal)
        } else if let doubleVal = try? container.decode(Double.self) {
            self = .double(doubleVal)
        } else if let ints = try? container.decode([Int].self) {
            self = .intArray(ints)
        } else if let strs = try? container.decode([String].self) {
            self = .stringArray(strs)
        } else {
            self = .null
        }
    }

    var stringRepresentation: String? {
        switch self {
        case .string(let s): return s
        case .bool(let b): return b ? "true" : "false"
        case .int(let i): return String(i)
        case .double(let d):
            if d.rounded() == d, d >= Double(Int.min), d <= Double(Int.max) {
                return String(Int(d))
            }
            return String(d)
        case .intArray(let arr): return arr.map(String.init).joined(separator: ",")
        case .stringArray(let arr): return arr.joined(separator: ",")
        case .null: return nil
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

    init(
        id: String,
        seq: Int,
        kind: ConversionKind,
        status: String,
        creatorId: String,
        creatorName: String,
        mine: Bool,
        accessible: Bool,
        targetId: String? = nil,
        targetTitle: String? = nil,
        targetStatus: String? = nil,
        targetRoute: String? = nil,
        meta: [String: String]? = nil,
        createdAt: String? = nil,
        updatedAt: String? = nil
    ) {
        self.id = id
        self.seq = seq
        self.kind = kind
        self.status = status
        self.creatorId = creatorId
        self.creatorName = creatorName
        self.mine = mine
        self.accessible = accessible
        self.targetId = targetId
        self.targetTitle = targetTitle
        self.targetStatus = targetStatus
        self.targetRoute = targetRoute
        self.meta = meta
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }

    private enum CodingKeys: String, CodingKey {
        case id, seq, kind, status, creatorId, creatorName, mine, accessible
        case targetId, targetTitle, targetStatus, targetRoute, meta, createdAt, updatedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        seq = try c.decode(Int.self, forKey: .seq)
        kind = try c.decode(ConversionKind.self, forKey: .kind)
        status = try c.decode(String.self, forKey: .status)
        creatorId = try c.decode(String.self, forKey: .creatorId)
        creatorName = try c.decode(String.self, forKey: .creatorName)
        mine = try c.decode(Bool.self, forKey: .mine)
        accessible = try c.decode(Bool.self, forKey: .accessible)
        targetId = try c.decodeIfPresent(String.self, forKey: .targetId)
        targetTitle = try c.decodeIfPresent(String.self, forKey: .targetTitle)
        targetStatus = try c.decodeIfPresent(String.self, forKey: .targetStatus)
        targetRoute = try c.decodeIfPresent(String.self, forKey: .targetRoute)
        createdAt = try c.decodeIfPresent(String.self, forKey: .createdAt)
        updatedAt = try c.decodeIfPresent(String.self, forKey: .updatedAt)
        if let rawMeta = try c.decodeIfPresent([String: TolerantMetaValue].self, forKey: .meta) {
            var normalized: [String: String] = [:]
            for (key, value) in rawMeta {
                if let str = value.stringRepresentation {
                    normalized[key] = str
                }
            }
            meta = normalized
        } else {
            meta = nil
        }
    }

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
        let rawConversions = try container.decodeIfPresent([Int: [MessageConversionItem]].self, forKey: .conversions) ?? [:]
        conversions = rawConversions.mapValues { $0.filter(\.isVisible) }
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
            conversions[seq] = items.filter { $0.seq == seq && $0.isVisible }
        }
    }

    mutating func upsertConversions(_ updated: [MessageConversionItem]) {
        let grouped = Dictionary(grouping: updated, by: \.seq)
        for (seq, incoming) in grouped {
            var current = conversions[seq] ?? []
            for item in incoming {
                if let idx = current.firstIndex(where: { $0.id == item.id }) {
                    if item.isVisible {
                        current[idx] = item
                    } else {
                        current.remove(at: idx)
                    }
                } else if item.isVisible {
                    current.append(item)
                }
            }
            conversions[seq] = current
        }
    }

    @discardableResult
    mutating func applyMessageUpdate(_ event: APIClient.ConversationEvent) -> Bool {
        guard event.kind == .messageUpdated,
              event.updatedBody != nil || event.updatedMeta != nil else {
            return false
        }
        var changed = false
        for seq in event.seqs {
            guard let index = messages.firstIndex(where: { $0.seq == seq }) else { continue }
            if let incomingRev = event.revision, incomingRev < messages[index].revision {
                continue
            }
            var updated = messages[index]
            if let newBody = event.updatedBody {
                updated.body = newBody
            }
            if let newMeta = event.updatedMeta {
                updated.meta = newMeta
            }
            if let incomingRev = event.revision {
                updated.revision = max(updated.revision, incomingRev)
            }
            if updated != messages[index] {
                messages[index] = updated
                changed = true
                let refreshedQuote = OrcaTwinPresentation.cleanQuotePreview(for: updated, maxLength: 120)
                for i in messages.indices where messages[i].replySeq == seq {
                    messages[i].quote = refreshedQuote
                }
            }
        }
        return changed
    }

    @discardableResult
    mutating func applyThreadSummary(_ event: ThreadSummaryEvent) -> Bool {
        let targetSeq = event.rootSeq > 0 ? event.rootSeq : event.threadSummary.rootSeq
        guard targetSeq > 0,
              let index = messages.firstIndex(where: { $0.seq == targetSeq }) else {
            return false
        }
        var summary = event.threadSummary
        if summary.rootSeq <= 0 { summary.rootSeq = targetSeq }
        guard messages[index].threadSummary != summary else { return false }
        messages[index].threadSummary = summary
        return true
    }

    mutating func setReaction(_ value: Reaction, active: Bool) {
        guard messages.contains(where: { $0.seq == value.seq && !$0.recalled }) else { return }
        reactions[value.seq, default: []].removeAll { $0 == value }
        if active { reactions[value.seq, default: []].append(value) }
    }
    @discardableResult
    mutating func removeDeleted(seqs: Set<Int>) -> Bool {
        let targets = seqs.filter { $0 > 0 }
        guard !targets.isEmpty else { return false }
        var changed = false
        let beforeCount = messages.count
        messages.removeAll { targets.contains($0.seq) }
        if messages.count != beforeCount { changed = true }
        for seq in targets {
            if files.removeValue(forKey: seq) != nil { changed = true }
            if reactions.removeValue(forKey: seq) != nil { changed = true }
            if conversions.removeValue(forKey: seq) != nil { changed = true }
        }
        for i in messages.indices {
            guard let replySeq = messages[i].replySeq, targets.contains(replySeq) else { continue }
            if messages[i].quoteDeleted != true
                || messages[i].quote != "原消息已删除"
                || messages[i].quoteFileName != nil {
                messages[i].quoteDeleted = true
                messages[i].quote = "原消息已删除"
                messages[i].quoteFileName = nil
                changed = true
            }
        }
        return changed
    }

    mutating func upsert(_ page: MessagePage) {
        let responses = Dictionary(grouping: page.reactions ?? [], by: \.seq)
        let grouped = Dictionary(grouping: page.attachments ?? [], by: \.seq)
        let groupedConversions = Dictionary(grouping: page.conversions ?? [], by: \.seq)
        var byID = Dictionary(uniqueKeysWithValues: messages.map { ($0.seq, $0) })
        applyIncomingMessages(
            page.messages,
            into: &byID,
            responses: responses,
            grouped: grouped,
            groupedConversions: groupedConversions,
            hasConversions: page.conversions != nil
        )
        messages = byID.values.sorted { $0.seq < $1.seq }
    }

    mutating func merge(_ page: MessagePage, earlier: Bool = false, before: Int? = nil) {
        let responses = Dictionary(grouping: page.reactions ?? [], by: \.seq)
        let grouped = Dictionary(grouping: page.attachments ?? [], by: \.seq)
        let groupedConversions = Dictionary(grouping: page.conversions ?? [], by: \.seq)
        let persistedIncoming = page.messages.filter { $0.seq > 0 }
        let incomingSeqs = Set(persistedIncoming.map(\.seq))
        let incomingNonces = Set(persistedIncoming.compactMap { $0.nonce?.trimmed }.filter { !$0.isEmpty })
        let pageMinSeq = persistedIncoming.map(\.seq).min()
        let pageMaxSeq = persistedIncoming.map(\.seq).max()

        // Preserve local optimistic/unpersisted pending rows (seq <= 0) whose nonce has not yet landed.
        let preservedPending = messages.filter { msg in
            guard msg.seq <= 0 else { return false }
            if let nonce = msg.nonce?.trimmed, !nonce.isEmpty, incomingNonces.contains(nonce) {
                return false
            }
            return true
        }

        let hadPersisted = messages.contains { $0.seq > 0 }
        let lastPersistedSeq = messages.last(where: { $0.seq > 0 })?.seq

        // Reconnect after a long gap: don't splice two disjoint pages together.
        var didResetForGap = false
        if !earlier, before == nil, let first = pageMinSeq, let last = lastPersistedSeq, first > last + 1 {
            messages = preservedPending
            files = [:]
            reactions = [:]
            conversions = [:]
            hasEarlier = true
            didResetForGap = true
        }

        if earlier || !hadPersisted {
            hasEarlier = persistedIncoming.count == 60
        } else if !didResetForGap && !earlier && before == nil && persistedIncoming.count < 60 {
            hasEarlier = false
        }

        var byID = Dictionary(uniqueKeysWithValues: messages.map { ($0.seq, $0) })

        for (seq, existing) in byID where seq <= 0 {
            if let nonce = existing.nonce?.trimmed, !nonce.isEmpty, incomingNonces.contains(nonce) {
                byID.removeValue(forKey: seq)
            }
        }

        // Prune persisted messages (seq > 0) that disappeared inside the returned server window.
        if !didResetForGap {
            let pruneRange: ClosedRange<Int>?
            if !earlier && before == nil {
                if persistedIncoming.isEmpty {
                    pruneRange = 1...Int.max
                } else if persistedIncoming.count == 60, let minSeq = pageMinSeq {
                    pruneRange = minSeq...Int.max
                } else {
                    pruneRange = 1...Int.max
                }
            } else if earlier {
                let upper: Int? = before.map { $0 - 1 } ?? pageMaxSeq
                if let upper, upper >= 1 {
                    let lower = (persistedIncoming.count == 60 ? pageMinSeq : nil) ?? 1
                    pruneRange = lower <= upper ? lower...upper : nil
                } else {
                    pruneRange = nil
                }
            } else if let before {
                let upper = max(before - 1, pageMaxSeq ?? 0)
                if upper >= 1 {
                    let lower = (persistedIncoming.count == 60 ? pageMinSeq : nil) ?? 1
                    pruneRange = lower <= upper ? lower...upper : nil
                } else {
                    pruneRange = nil
                }
            } else {
                pruneRange = nil
            }

            if let range = pruneRange {
                var prunedSeqs = Set<Int>()
                for seq in Array(byID.keys) where seq > 0 && range.contains(seq) && !incomingSeqs.contains(seq) {
                    byID.removeValue(forKey: seq)
                    files.removeValue(forKey: seq)
                    reactions.removeValue(forKey: seq)
                    conversions.removeValue(forKey: seq)
                    prunedSeqs.insert(seq)
                }
                if !prunedSeqs.isEmpty {
                    for (seq, var existing) in byID {
                        if let replySeq = existing.replySeq, prunedSeqs.contains(replySeq) {
                            existing.quoteDeleted = true
                            existing.quote = "原消息已删除"
                            existing.quoteFileName = nil
                            byID[seq] = existing
                        }
                    }
                }
            }
        }

        applyIncomingMessages(
            page.messages,
            into: &byID,
            responses: responses,
            grouped: grouped,
            groupedConversions: groupedConversions,
            hasConversions: page.conversions != nil
        )
        messages = byID.values.sorted { $0.seq < $1.seq }
    }

    @discardableResult
    mutating func applyAnchorPage(_ page: MessagePage, before: Int) -> Bool {
        let persistedIncoming = page.messages.filter { $0.seq > 0 }
        let existingPersisted = messages.filter { $0.seq > 0 }
        let incomingMax = persistedIncoming.map(\.seq).max()
        let existingMin = existingPersisted.map(\.seq).min()

        if existingPersisted.isEmpty || (incomingMax ?? 0) >= (existingMin ?? 0) - 1 {
            merge(page, earlier: true, before: before)
            return false
        }

        let responses = Dictionary(grouping: page.reactions ?? [], by: \.seq)
        let grouped = Dictionary(grouping: page.attachments ?? [], by: \.seq)
        let groupedConversions = Dictionary(grouping: page.conversions ?? [], by: \.seq)
        let incomingNonces = Set(persistedIncoming.compactMap { $0.nonce?.trimmed }.filter { !$0.isEmpty })
        let preservedPending = messages.filter { msg in
            guard msg.seq <= 0 else { return false }
            if let nonce = msg.nonce?.trimmed, !nonce.isEmpty, incomingNonces.contains(nonce) {
                return false
            }
            return true
        }

        messages = preservedPending
        files = [:]
        reactions = [:]
        conversions = [:]
        hasEarlier = persistedIncoming.count == 60

        var byID = Dictionary(uniqueKeysWithValues: messages.map { ($0.seq, $0) })
        applyIncomingMessages(
            page.messages,
            into: &byID,
            responses: responses,
            grouped: grouped,
            groupedConversions: groupedConversions,
            hasConversions: page.conversions != nil
        )
        messages = byID.values.sorted { $0.seq < $1.seq }
        return true
    }

    private mutating func applyIncomingMessages(
        _ incoming: [Message],
        into byID: inout [Int: Message],
        responses: [Int: [Reaction]],
        grouped: [Int: [Attachment]],
        groupedConversions: [Int: [MessageConversionItem]],
        hasConversions: Bool
    ) {
        for message in incoming {
            if let old = byID[message.seq], old.revision > message.revision {
                if let incomingSummary = message.threadSummary, old.threadSummary != incomingSummary {
                    var patched = old
                    patched.threadSummary = incomingSummary
                    byID[message.seq] = patched
                }
                continue
            }
            byID[message.seq] = message
            reactions[message.seq] = message.recalled ? [] : responses[message.seq] ?? []
            if hasConversions {
                conversions[message.seq] = message.recalled ? [] : (groupedConversions[message.seq] ?? []).filter(\.isVisible)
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
    }
}

enum ConversationTimelineLayout {
    /// Keep the latest server page (<= 60 messages) eagerly laid out in a single stable VStack
    /// so ScrollView + defaultScrollAnchor(.bottom) always has exact row geometry on room open,
    /// avoiding iOS SwiftUI LazyVStack bottom-anchor blanking and structural VStack<->LazyVStack swaps.
    /// Older pages loaded via "加载更早的消息" stay virtualized in a nested LazyVStack above.
    static let eagerTailLimit = 60
    static let nearBottomTolerance: Double = 24

    static func partition(
        _ messages: [Message],
        tailLimit: Int = eagerTailLimit
    ) -> (older: [Message], recent: [Message]) {
        let safeLimit = max(1, tailLimit)
        guard messages.count > safeLimit else {
            return (older: [], recent: messages)
        }
        let splitIndex = messages.count - safeLimit
        return (
            older: Array(messages.prefix(splitIndex)),
            recent: Array(messages.suffix(from: splitIndex))
        )
    }

    static func isNearBottom(
        viewportMaxY: Double,
        contentHeight: Double,
        tolerance: Double = nearBottomTolerance
    ) -> Bool {
        viewportMaxY >= contentHeight - tolerance
    }

    struct ScrollViewportMetrics: Equatable {
        let viewportMaxY: Double
        let contentHeight: Double
    }

    struct ScrollBottomUpdate: Equatable {
        let atEnd: Bool
        let shouldAutoScrollToBottom: Bool
    }

    static func evaluateBottomScroll(
        previous: ScrollViewportMetrics?,
        current: ScrollViewportMetrics,
        wasAtEnd: Bool,
        allowAutoFollow: Bool,
        tolerance: Double = nearBottomTolerance
    ) -> ScrollBottomUpdate {
        if isNearBottom(viewportMaxY: current.viewportMaxY, contentHeight: current.contentHeight, tolerance: tolerance) {
            return ScrollBottomUpdate(atEnd: true, shouldAutoScrollToBottom: false)
        }
        // When anchored at bottom and async content (e.g., an incoming photo) expands height
        // without the user scrolling upward, keep the bottom anchored instead of dropping atEnd
        // and showing a bogus jump-to-bottom arrow.
        if allowAutoFollow,
           wasAtEnd,
           let previous,
           current.contentHeight > previous.contentHeight + 1.0,
           current.viewportMaxY >= previous.viewportMaxY - 8.0 {
            return ScrollBottomUpdate(atEnd: true, shouldAutoScrollToBottom: true)
        }
        return ScrollBottomUpdate(atEnd: false, shouldAutoScrollToBottom: false)
    }

    static func isLatestMessageVisible(
        viewportMinY: Double,
        viewportMaxY: Double,
        rowHeight: Double,
        minVisiblePoints: Double = 24
    ) -> Bool {
        guard rowHeight > 0 else { return false }
        let visibleTop = max(0, viewportMinY)
        let visibleBottom = min(rowHeight, viewportMaxY)
        let threshold = min(minVisiblePoints, max(1, rowHeight * 0.5))
        return (visibleBottom - visibleTop) >= threshold
    }

    static func updatedLatestVisibleSeq(
        current: Int?,
        messageSeq: Int,
        isVisible: Bool
    ) -> Int? {
        if isVisible { return messageSeq }
        return current == messageSeq ? nil : current
    }

    static func canMarkLatestRead(
        atEnd: Bool,
        latestMessageVisible: Bool,
        isJumpingToHistory: Bool
    ) -> Bool {
        guard !isJumpingToHistory else { return false }
        return atEnd || latestMessageVisible
    }

    static func readTargetSeq(
        latestSeq: Int?,
        lastReadSeq: Int,
        room: Room?
    ) -> Int? {
        guard let seq = latestSeq, seq > 0 else { return nil }
        let hasPendingRoomUnread = (room?.unread ?? 0) > 0 || room?.manualUnread == true
        guard seq > lastReadSeq || hasPendingRoomUnread else { return nil }
        return seq
    }

    static func shouldShowJumpToBottom(
        atEnd: Bool,
        ready: Bool,
        hasMessages: Bool
    ) -> Bool {
        !atEnd && ready && hasMessages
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
    /// 列表卡片与无标题阅读的正文展示文本；历史「只有标题没有正文」的小记兜底展示 title，绝不留白。
    var displayBodyText: String {
        let body = renderedBody
        let summary = body.summary.trimmed
        if !summary.isEmpty { return summary }
        if let legacyTitle = title?.trimmed, !legacyTitle.isEmpty { return legacyTitle }
        if let alt = body.images.first?.alt.trimmed, !alt.isEmpty { return alt }
        return body.images.isEmpty ? "（空小记）" : ""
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
        let bodySummary = NoteBody(text).summary
        if let firstLine = bodySummary.components(separatedBy: .newlines)
            .map(\.trimmed)
            .first(where: { !$0.isEmpty }) {
            return String(firstLine.prefix(60))
        }
        if !title.trimmed.isEmpty { return title.trimmed }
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
        let rawText = note.text
        let legacyTitle = note.title?.trimmed ?? ""
        let effectiveText = rawText.trimmed.isEmpty && !legacyTitle.isEmpty ? legacyTitle : rawText
        return NoteDraft(id: note.id, title: note.title ?? "", text: effectiveText,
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

    private static let markdownPrefixPattern = try! NSRegularExpression(
        pattern: #"^(?:#{1,6}\s+|>\s*|[-*+•☐☑]\s+|\d+[.)]\s+|\[[ xX]\]\s+)+"#
    )

    static func derivedTitle(from draft: NoteDraft) -> String {
        let isCreate = draft.revision == nil
        let explicitTitle = draft.title.trimmed
        if isCreate && draft.disableAutoAi && !explicitTitle.isEmpty {
            return explicitTitle.count > 30 ? String(explicitTitle.prefix(30)) + "…" : explicitTitle
        }

        let body = NoteBody(draft.text)
        let lines = body.summary.components(separatedBy: .newlines)
        for rawLine in lines {
            let trimmed = rawLine.trimmed
            guard !trimmed.isEmpty else { continue }
            let range = NSRange(trimmed.startIndex..., in: trimmed)
            let cleaned = markdownPrefixPattern
                .stringByReplacingMatches(in: trimmed, range: range, withTemplate: "")
                .trimmed
            let candidate = cleaned.isEmpty ? trimmed : cleaned
            if !candidate.isEmpty {
                return candidate.count > 30 ? String(candidate.prefix(30)) + "…" : candidate
            }
        }

        if !body.images.isEmpty {
            if !explicitTitle.isEmpty {
                return explicitTitle.count > 30 ? String(explicitTitle.prefix(30)) + "…" : explicitTitle
            }
            if let alt = body.images.first?.alt.trimmed, !alt.isEmpty {
                return alt.count > 30 ? String(alt.prefix(30)) + "…" : alt
            }
            return "图片小记"
        }

        if !explicitTitle.isEmpty {
            return explicitTitle.count > 30 ? String(explicitTitle.prefix(30)) + "…" : explicitTitle
        }
        return "未命名小记"
    }

    init(_ draft: NoteDraft) {
        title = Self.derivedTitle(from: draft)
        tags = draft.tags
        expectedRev = draft.revision
        blocks = [Note.Block(p: draft.text)]
        content = Content(markdown: draft.text)
        let isCreate = draft.revision == nil
        if isCreate && draft.disableAutoAi {
            autoTitle = false
            autoImage = nil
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

struct OrcaSharedTarget: Codable, Equatable, Identifiable {
    let groupBotId: String
    let orcaBotId: String
    let botName: String
    let ownerMemberId: String
    let ownerName: String
    let sourceRoomId: String
    let sourceRoomTitle: String
    let inCurrentRoom: Bool
    let paused: Bool
    let online: Bool
    let onlineState: OrcaNodeOnlineState

    var id: String { groupBotId }

    var resolvedOnlineState: OrcaNodeOnlineState {
        if online && onlineState == .offline { return .online }
        return onlineState
    }

    init(
        groupBotId: String,
        orcaBotId: String,
        botName: String,
        ownerMemberId: String,
        ownerName: String,
        sourceRoomId: String,
        sourceRoomTitle: String,
        inCurrentRoom: Bool,
        paused: Bool,
        online: Bool,
        onlineState: OrcaNodeOnlineState
    ) {
        self.groupBotId = groupBotId
        self.orcaBotId = orcaBotId
        self.botName = botName
        self.ownerMemberId = ownerMemberId
        self.ownerName = ownerName
        self.sourceRoomId = sourceRoomId
        self.sourceRoomTitle = sourceRoomTitle
        self.inCurrentRoom = inCurrentRoom
        self.paused = paused
        self.online = online
        self.onlineState = onlineState
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        groupBotId = try container.decode(String.self, forKey: .groupBotId)
        orcaBotId = try container.decode(String.self, forKey: .orcaBotId)
        let decodedBotName = try container.decodeIfPresent(String.self, forKey: .botName)?.trimmed ?? ""
        botName = decodedBotName.isEmpty ? orcaBotId : decodedBotName
        ownerMemberId = try container.decodeIfPresent(String.self, forKey: .ownerMemberId) ?? ""
        let decodedOwnerName = try container.decodeIfPresent(String.self, forKey: .ownerName)?.trimmed ?? ""
        ownerName = decodedOwnerName.isEmpty ? ownerMemberId : decodedOwnerName
        sourceRoomId = try container.decodeIfPresent(String.self, forKey: .sourceRoomId) ?? ""
        sourceRoomTitle = try container.decodeIfPresent(String.self, forKey: .sourceRoomTitle) ?? ""
        inCurrentRoom = try container.decodeIfPresent(Bool.self, forKey: .inCurrentRoom) ?? false
        paused = try container.decodeIfPresent(Bool.self, forKey: .paused) ?? false
        let decodedOnline = try container.decodeIfPresent(Bool.self, forKey: .online) ?? false
        online = decodedOnline
        if let decodedState = try container.decodeIfPresent(OrcaNodeOnlineState.self, forKey: .onlineState) {
            onlineState = decodedState
        } else {
            onlineState = decodedOnline ? .online : .offline
        }
    }
}

struct OrcaTargetsResponse: Codable, Equatable {
    let serverNow: String
    let nodes: [OrcaNode]
    let sharedTargets: [OrcaSharedTarget]

    init(serverNow: String, nodes: [OrcaNode], sharedTargets: [OrcaSharedTarget] = []) {
        self.serverNow = serverNow
        self.nodes = nodes
        self.sharedTargets = sharedTargets
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        serverNow = try container.decodeIfPresent(String.self, forKey: .serverNow) ?? ""
        nodes = try container.decodeIfPresent([OrcaNode].self, forKey: .nodes) ?? []
        sharedTargets = try container.decodeIfPresent([OrcaSharedTarget].self, forKey: .sharedTargets) ?? []
    }
}

struct CreateOrcaDispatchRequest: Encodable, Equatable {
    let clientRequestId: String
    let targetNodeId: String?
    let botId: String?
    let botName: String?
    let mode: String
    let roomId: String
    let seqs: [Int]
    let includeQuotes: Bool
    let selectedAttachments: [String]?
    let instruction: String?
    let groupBotId: String?

    init(
        clientRequestId: String,
        targetNodeId: String?,
        botId: String?,
        botName: String?,
        mode: String,
        roomId: String,
        seqs: [Int],
        includeQuotes: Bool,
        selectedAttachments: [String]?,
        instruction: String?,
        groupBotId: String? = nil
    ) {
        self.clientRequestId = clientRequestId
        let trimmedGroupBotId = groupBotId?.trimmed
        let resolvedGroupBotId = (trimmedGroupBotId?.isEmpty == false) ? trimmedGroupBotId : nil
        self.groupBotId = resolvedGroupBotId
        // 共享数字分身派发不传 targetNodeId，避免触发服务端 ORCA_TARGET_NODE_FORBIDDEN。
        if resolvedGroupBotId != nil {
            self.targetNodeId = nil
        } else {
            let trimmedNode = targetNodeId?.trimmed
            self.targetNodeId = (trimmedNode?.isEmpty == false) ? trimmedNode : nil
        }
        let trimmedBotId = botId?.trimmed
        self.botId = (trimmedBotId?.isEmpty == false) ? trimmedBotId : nil
        let trimmedBotName = botName?.trimmed
        self.botName = (trimmedBotName?.isEmpty == false) ? trimmedBotName : nil
        self.mode = mode
        self.roomId = roomId
        self.seqs = seqs
        self.includeQuotes = includeQuotes
        self.selectedAttachments = selectedAttachments
        self.instruction = instruction
    }

    static func shared(
        clientRequestId: String,
        target: OrcaSharedTarget,
        mode: OrcaSendMode,
        roomId: String,
        seqs: [Int],
        includeQuotes: Bool,
        selectedAttachments: [String]?,
        instruction: String?
    ) -> CreateOrcaDispatchRequest {
        CreateOrcaDispatchRequest(
            clientRequestId: clientRequestId,
            targetNodeId: nil,
            botId: target.orcaBotId,
            botName: target.botName,
            mode: mode.rawValue,
            roomId: roomId,
            seqs: seqs,
            includeQuotes: includeQuotes,
            selectedAttachments: selectedAttachments,
            instruction: instruction,
            groupBotId: target.groupBotId
        )
    }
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
    let groupBotId: String?
    let statusMessageSeq: Int?

    var isSharedDispatch: Bool {
        guard let groupBotId else { return false }
        return !groupBotId.trimmed.isEmpty
    }

    init(
        id: String,
        targetNodeId: String?,
        claimedNodeId: String?,
        botId: String,
        botName: String,
        mode: String,
        roomId: String,
        seqs: [Int],
        includeQuotes: Bool,
        selectedAttachments: [String]?,
        status: String,
        errorCode: String?,
        errorMessage: String?,
        createdAt: String,
        updatedAt: String,
        expiresAt: String,
        finishedAt: String?,
        dispatchKind: String? = nil,
        targetChatId: String? = nil,
        resultChatId: String? = nil,
        groupBotId: String? = nil,
        statusMessageSeq: Int? = nil
    ) {
        self.id = id
        self.targetNodeId = targetNodeId
        self.claimedNodeId = claimedNodeId
        self.botId = botId
        self.botName = botName
        self.mode = mode
        self.roomId = roomId
        self.seqs = seqs
        self.includeQuotes = includeQuotes
        self.selectedAttachments = selectedAttachments
        self.status = status
        self.errorCode = errorCode
        self.errorMessage = errorMessage
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.expiresAt = expiresAt
        self.finishedAt = finishedAt
        self.dispatchKind = dispatchKind
        self.targetChatId = targetChatId
        self.resultChatId = resultChatId
        self.groupBotId = groupBotId
        self.statusMessageSeq = statusMessageSeq
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        targetNodeId = try container.decodeIfPresent(String.self, forKey: .targetNodeId)
        claimedNodeId = try container.decodeIfPresent(String.self, forKey: .claimedNodeId)
        botId = try container.decodeIfPresent(String.self, forKey: .botId) ?? ""
        botName = try container.decodeIfPresent(String.self, forKey: .botName) ?? ""
        mode = try container.decodeIfPresent(String.self, forKey: .mode) ?? "home"
        roomId = try container.decodeIfPresent(String.self, forKey: .roomId) ?? ""
        seqs = try container.decodeIfPresent([Int].self, forKey: .seqs) ?? []
        includeQuotes = try container.decodeIfPresent(Bool.self, forKey: .includeQuotes) ?? true
        selectedAttachments = try container.decodeIfPresent([String].self, forKey: .selectedAttachments)
        status = try container.decodeIfPresent(String.self, forKey: .status) ?? "queued"
        errorCode = try container.decodeIfPresent(String.self, forKey: .errorCode)
        errorMessage = try container.decodeIfPresent(String.self, forKey: .errorMessage)
        createdAt = try container.decodeIfPresent(String.self, forKey: .createdAt) ?? ""
        updatedAt = try container.decodeIfPresent(String.self, forKey: .updatedAt) ?? ""
        expiresAt = try container.decodeIfPresent(String.self, forKey: .expiresAt) ?? ""
        finishedAt = try container.decodeIfPresent(String.self, forKey: .finishedAt)
        dispatchKind = try container.decodeIfPresent(String.self, forKey: .dispatchKind)
        targetChatId = try container.decodeIfPresent(String.self, forKey: .targetChatId)
        resultChatId = try container.decodeIfPresent(String.self, forKey: .resultChatId)
        groupBotId = try container.decodeIfPresent(String.self, forKey: .groupBotId)
        statusMessageSeq = try container.decodeIfPresent(Int.self, forKey: .statusMessageSeq)
    }
}

struct CreateOrcaDispatchResponse: Codable, Equatable {
    let dispatch: OrcaDispatch
    let conversions: [MessageConversionItem]
}

struct OrcaPrefs: Codable, Equatable {
    var botId: String
    var mode: OrcaSendMode
    var sharedGroupBotId: String?

    init(botId: String, mode: OrcaSendMode, sharedGroupBotId: String? = nil) {
        self.botId = botId
        self.mode = mode
        self.sharedGroupBotId = sharedGroupBotId
    }
}

enum InboxFilter: String, CaseIterable, Equatable {
    case all = "全部"
    case unread = "未读"
    case direct = "私聊"
    case groups = "群聊"

    func includes(_ room: Room) -> Bool {
        switch self {
        case .all: return true
        case .unread: return room.unread > 0 || room.manualUnread == true
        case .direct: return room.direct
        case .groups: return room.isGroup
        }
    }

    static func partition(rooms: [Room], filter: InboxFilter, query: String, titleProvider: (Room) -> String) -> (active: [Room], completed: [Room]) {
        let term = query.trimmed
        let matched = rooms.filter { room in
            guard !room.isLegacyTopic, filter.includes(room) else { return false }
            guard !term.isEmpty else { return true }
            if titleProvider(room).localizedCaseInsensitiveContains(term) { return true }
            if room.preview?.localizedCaseInsensitiveContains(term) == true { return true }
            return false
        }
        let active = matched.filter { !$0.isCompleted }
        let completed = matched.filter(\.isCompleted)
        return (active, completed)
    }
}
