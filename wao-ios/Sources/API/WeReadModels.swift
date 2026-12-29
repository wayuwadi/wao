import Foundation

// MARK: - WeRead (weread-v1) API Models

struct WeReadBindingStatus: Codable, Equatable {
    let bound: Bool
    let keyHint: String?
    let shareReadingEnabled: Bool
    let lastSyncedAt: String?

    init(
        bound: Bool,
        keyHint: String? = nil,
        shareReadingEnabled: Bool = false,
        lastSyncedAt: String? = nil
    ) {
        self.bound = bound
        self.keyHint = keyHint
        self.shareReadingEnabled = shareReadingEnabled
        self.lastSyncedAt = lastSyncedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        bound = try c.decodeIfPresent(Bool.self, forKey: .bound) ?? false
        keyHint = try c.decodeIfPresent(String.self, forKey: .keyHint)
        shareReadingEnabled = try c.decodeIfPresent(Bool.self, forKey: .shareReadingEnabled) ?? false
        lastSyncedAt = try c.decodeIfPresent(String.self, forKey: .lastSyncedAt)
    }
}

struct WeReadBindingUpdateRequest: Encodable, Equatable {
    let apiKey: String?
    let shareReadingEnabled: Bool?

    private enum CodingKeys: String, CodingKey {
        case apiKey
        case shareReadingEnabled
    }

    init(apiKey: String? = nil, shareReadingEnabled: Bool? = nil) {
        self.apiKey = apiKey
        self.shareReadingEnabled = shareReadingEnabled
    }

    static func bind(apiKey: String, shareReadingEnabled: Bool = true) -> WeReadBindingUpdateRequest {
        WeReadBindingUpdateRequest(
            apiKey: apiKey.trimmed,
            shareReadingEnabled: shareReadingEnabled
        )
    }

    static func toggleShare(enabled: Bool) -> WeReadBindingUpdateRequest {
        WeReadBindingUpdateRequest(apiKey: nil, shareReadingEnabled: enabled)
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        if let apiKey {
            try c.encode(apiKey, forKey: .apiKey)
        }
        if let shareReadingEnabled {
            try c.encode(shareReadingEnabled, forKey: .shareReadingEnabled)
        }
    }
}

struct WeReadDailyBar: Codable, Equatable, Identifiable {
    let date: String
    let label: String
    let durationSec: Int

    var id: String { date }

    init(date: String, label: String, durationSec: Int) {
        self.date = date
        self.label = label
        self.durationSec = max(0, durationSec)
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        date = try c.decodeIfPresent(String.self, forKey: .date) ?? ""
        label = try c.decodeIfPresent(String.self, forKey: .label) ?? ""
        durationSec = max(0, WeReadDecoding.decodeInt(c, forKey: .durationSec) ?? 0)
    }
}

struct WeReadBook: Codable, Equatable, Hashable, Identifiable {
    let bookId: String
    let title: String
    let author: String
    let cover: String?
    let progress: Int?
    let readingTimeSec: Int?
    let secret: Bool
    let readerLink: String?
    let deepLink: String?
    let updatedAt: String?
    let noteCount: Int?
    let finished: Bool?

    var id: String { bookId }

    init(
        bookId: String,
        title: String,
        author: String = "",
        cover: String? = nil,
        progress: Int? = nil,
        readingTimeSec: Int? = nil,
        secret: Bool = false,
        readerLink: String? = nil,
        deepLink: String? = nil,
        updatedAt: String? = nil,
        noteCount: Int? = nil,
        finished: Bool? = nil
    ) {
        self.bookId = bookId
        self.title = title
        self.author = author
        self.cover = cover
        self.progress = WeReadPresentation.clampedProgress(progress)
        self.readingTimeSec = readingTimeSec.map { max(0, $0) }
        self.secret = secret
        self.readerLink = readerLink
        self.deepLink = deepLink
        self.updatedAt = updatedAt
        self.noteCount = noteCount.map { max(0, $0) }
        self.finished = finished
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        bookId = WeReadDecoding.decodeFlexibleString(c, forKey: .bookId) ?? ""
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        author = try c.decodeIfPresent(String.self, forKey: .author) ?? ""
        cover = try c.decodeIfPresent(String.self, forKey: .cover)
        progress = WeReadPresentation.clampedProgress(WeReadDecoding.decodeInt(c, forKey: .progress))
        readingTimeSec = WeReadDecoding.decodeInt(c, forKey: .readingTimeSec).map { max(0, $0) }
        secret = WeReadDecoding.decodeFlexibleBool(c, forKey: .secret) ?? false
        readerLink = try c.decodeIfPresent(String.self, forKey: .readerLink)
        deepLink = try c.decodeIfPresent(String.self, forKey: .deepLink)
        updatedAt = WeReadDecoding.decodeFlexibleString(c, forKey: .updatedAt)
        noteCount = WeReadDecoding.decodeInt(c, forKey: .noteCount).map { max(0, $0) }
        finished = WeReadDecoding.decodeFlexibleBool(c, forKey: .finished)
    }
}

struct WeReadOverview: Codable, Equatable {
    let stale: Bool
    let error: String?
    let weeklyDurationSec: Int
    let weeklyCompareSec: Int?
    let weeklyActiveDays: Int
    let streakDays: Int
    let dailyBars: [WeReadDailyBar]
    let shelfTotalCount: Int
    let ebookCount: Int
    let albumCount: Int
    let mpCount: Int
    let topBooks: [WeReadBook]
    let books: [WeReadBook]

    var primaryCurrentBook: WeReadBook? {
        topBooks.first ?? books.first
    }

    var displayBooks: [WeReadBook] {
        books.isEmpty ? topBooks : books
    }

    init(
        stale: Bool = false,
        error: String? = nil,
        weeklyDurationSec: Int = 0,
        weeklyCompareSec: Int? = nil,
        weeklyActiveDays: Int = 0,
        streakDays: Int = 0,
        dailyBars: [WeReadDailyBar] = [],
        shelfTotalCount: Int = 0,
        ebookCount: Int = 0,
        albumCount: Int = 0,
        mpCount: Int = 0,
        topBooks: [WeReadBook] = [],
        books: [WeReadBook] = []
    ) {
        self.stale = stale
        self.error = error
        self.weeklyDurationSec = max(0, weeklyDurationSec)
        self.weeklyCompareSec = weeklyCompareSec
        self.weeklyActiveDays = max(0, weeklyActiveDays)
        self.streakDays = max(0, streakDays)
        self.dailyBars = dailyBars
        self.shelfTotalCount = max(0, shelfTotalCount)
        self.ebookCount = max(0, ebookCount)
        self.albumCount = max(0, albumCount)
        self.mpCount = max(0, mpCount)
        self.topBooks = topBooks
        self.books = books
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        stale = try c.decodeIfPresent(Bool.self, forKey: .stale) ?? false
        error = try c.decodeIfPresent(String.self, forKey: .error)
        weeklyDurationSec = max(0, WeReadDecoding.decodeInt(c, forKey: .weeklyDurationSec) ?? 0)
        weeklyCompareSec = WeReadDecoding.decodeInt(c, forKey: .weeklyCompareSec)
        weeklyActiveDays = max(0, WeReadDecoding.decodeInt(c, forKey: .weeklyActiveDays) ?? 0)
        streakDays = max(0, WeReadDecoding.decodeInt(c, forKey: .streakDays) ?? 0)
        dailyBars = try c.decodeIfPresent([WeReadDailyBar].self, forKey: .dailyBars) ?? []
        shelfTotalCount = max(0, WeReadDecoding.decodeInt(c, forKey: .shelfTotalCount) ?? 0)
        ebookCount = max(0, WeReadDecoding.decodeInt(c, forKey: .ebookCount) ?? 0)
        albumCount = max(0, WeReadDecoding.decodeInt(c, forKey: .albumCount) ?? 0)
        mpCount = max(0, WeReadDecoding.decodeInt(c, forKey: .mpCount) ?? 0)
        topBooks = try c.decodeIfPresent([WeReadBook].self, forKey: .topBooks) ?? []
        books = try c.decodeIfPresent([WeReadBook].self, forKey: .books) ?? []
    }
}

enum WeReadNoteItemType: Codable, Equatable {
    case highlight
    case thought
    case unknown(String)

    init(from decoder: Decoder) throws {
        let raw = (try? decoder.singleValueContainer().decode(String.self))?.trimmed.lowercased() ?? ""
        switch raw {
        case "highlight": self = .highlight
        case "thought": self = .thought
        default: self = .unknown(raw)
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .highlight: try container.encode("highlight")
        case .thought: try container.encode("thought")
        case .unknown(let raw): try container.encode(raw)
        }
    }

    var label: String {
        switch self {
        case .highlight: return "划线"
        case .thought: return "想法"
        case .unknown: return "笔记"
        }
    }
}

struct WeReadBookNoteItem: Codable, Equatable, Identifiable {
    let id: String
    let type: WeReadNoteItemType
    let markText: String
    let thoughtText: String?
    let createdAt: String?

    init(
        id: String,
        type: WeReadNoteItemType,
        markText: String,
        thoughtText: String? = nil,
        createdAt: String? = nil
    ) {
        self.id = id
        self.type = type
        self.markText = markText
        self.thoughtText = thoughtText
        self.createdAt = createdAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = WeReadDecoding.decodeFlexibleString(c, forKey: .id) ?? UUID().uuidString
        type = try c.decodeIfPresent(WeReadNoteItemType.self, forKey: .type) ?? .highlight
        markText = try c.decodeIfPresent(String.self, forKey: .markText) ?? ""
        thoughtText = try c.decodeIfPresent(String.self, forKey: .thoughtText)
        createdAt = WeReadDecoding.decodeFlexibleString(c, forKey: .createdAt)
    }
}

struct WeReadBookChapter: Codable, Equatable, Identifiable {
    let chapterUid: String
    let chapterTitle: String
    let items: [WeReadBookNoteItem]

    var id: String { chapterUid }

    init(chapterUid: String, chapterTitle: String, items: [WeReadBookNoteItem]) {
        self.chapterUid = chapterUid
        self.chapterTitle = chapterTitle
        self.items = items
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let uid = WeReadDecoding.decodeFlexibleString(c, forKey: .chapterUid) ?? ""
        let title = try c.decodeIfPresent(String.self, forKey: .chapterTitle) ?? ""
        chapterUid = uid.isEmpty ? title : uid
        chapterTitle = title.trimmed.isEmpty ? "未分章" : title
        items = try c.decodeIfPresent([WeReadBookNoteItem].self, forKey: .items) ?? []
    }
}

struct WeReadBookNotes: Codable, Equatable {
    let book: WeReadBook
    let chapters: [WeReadBookChapter]

    init(book: WeReadBook, chapters: [WeReadBookChapter]) {
        self.book = book
        self.chapters = chapters
    }
}

enum WeReadImportSourceType: String, Codable, Equatable {
    case doc
    case note
    case voiceRecording = "voice_recording"
}

struct WeReadImportFileRequest: Encodable, Equatable {
    let sourceType: WeReadImportSourceType
    let sourceId: String
}

struct WeReadImportFileResponse: Codable, Equatable {
    let ok: Bool
    let title: String?

    init(ok: Bool, title: String? = nil) {
        self.ok = ok
        self.title = title
    }
}

struct WeReadPeerBook: Codable, Equatable {
    let title: String
    let author: String?
    let progress: Int?
    let updatedAt: String?

    init(title: String, author: String? = nil, progress: Int? = nil, updatedAt: String? = nil) {
        self.title = title
        self.author = author
        self.progress = WeReadPresentation.clampedProgress(progress)
        self.updatedAt = updatedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        author = try c.decodeIfPresent(String.self, forKey: .author)
        progress = WeReadPresentation.clampedProgress(WeReadDecoding.decodeInt(c, forKey: .progress))
        updatedAt = WeReadDecoding.decodeFlexibleString(c, forKey: .updatedAt)
    }
}

struct WeReadPeerReading: Codable, Equatable {
    let visible: Bool
    let book: WeReadPeerBook?

    init(visible: Bool, book: WeReadPeerBook? = nil) {
        self.visible = visible
        self.book = book
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        visible = try c.decodeIfPresent(Bool.self, forKey: .visible) ?? false
        book = try c.decodeIfPresent(WeReadPeerBook.self, forKey: .book)
    }
}

struct WeReadShareQuoteRequest: Encodable, Equatable {
    let roomId: String
    let bookId: String
    let bookTitle: String
    let chapterTitle: String?
    let quote: String
    let thought: String?

    private enum CodingKeys: String, CodingKey {
        case roomId, bookId, bookTitle, chapterTitle, quote, thought
    }

    init(
        roomId: String,
        bookId: String,
        bookTitle: String,
        chapterTitle: String? = nil,
        quote: String,
        thought: String? = nil
    ) {
        self.roomId = roomId
        self.bookId = bookId
        self.bookTitle = bookTitle
        self.chapterTitle = chapterTitle
        self.quote = quote
        self.thought = thought
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(roomId, forKey: .roomId)
        try c.encode(bookId, forKey: .bookId)
        try c.encode(bookTitle, forKey: .bookTitle)
        if let chapter = chapterTitle?.trimmed, !chapter.isEmpty {
            try c.encode(chapter, forKey: .chapterTitle)
        }
        try c.encode(quote, forKey: .quote)
        if let comment = thought?.trimmed, !comment.isEmpty {
            try c.encode(comment, forKey: .thought)
        }
    }
}

struct WeReadShareQuoteResponse: Codable, Equatable {
    let ok: Bool
    let seq: Int?
    let roomId: String?

    init(ok: Bool = true, seq: Int? = nil, roomId: String? = nil) {
        self.ok = ok
        self.seq = seq
        self.roomId = roomId
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ok = try c.decodeIfPresent(Bool.self, forKey: .ok) ?? true
        seq = WeReadDecoding.decodeInt(c, forKey: .seq)
        roomId = try c.decodeIfPresent(String.self, forKey: .roomId)
    }
}

struct WeReadQuoteCardPayload: Equatable {
    let bookTitle: String
    let chapterTitle: String?
    let quote: String
    let thought: String?
}

// MARK: - Defensive Decoding Helpers

private enum WeReadDecoding {
    static func decodeInt<K: CodingKey>(_ container: KeyedDecodingContainer<K>, forKey key: K) -> Int? {
        if let value = try? container.decodeIfPresent(Int.self, forKey: key) {
            return value
        }
        if let value = try? container.decodeIfPresent(Double.self, forKey: key), value.isFinite {
            return Int(value.rounded())
        }
        if let raw = try? container.decodeIfPresent(String.self, forKey: key) {
            let trimmed = raw.trimmed
            if let value = Int(trimmed) { return value }
            if let value = Double(trimmed), value.isFinite { return Int(value.rounded()) }
        }
        return nil
    }

    static func decodeFlexibleBool<K: CodingKey>(_ container: KeyedDecodingContainer<K>, forKey key: K) -> Bool? {
        if let value = try? container.decodeIfPresent(Bool.self, forKey: key) {
            return value
        }
        if let value = try? container.decodeIfPresent(Int.self, forKey: key) {
            return value != 0
        }
        if let raw = try? container.decodeIfPresent(String.self, forKey: key) {
            switch raw.trimmed.lowercased() {
            case "1", "true", "yes": return true
            case "0", "false", "no": return false
            default: return nil
            }
        }
        return nil
    }

    static func decodeFlexibleString<K: CodingKey>(_ container: KeyedDecodingContainer<K>, forKey key: K) -> String? {
        if let value = try? container.decodeIfPresent(String.self, forKey: key) {
            return value
        }
        if let value = try? container.decodeIfPresent(Int64.self, forKey: key) {
            return String(value)
        }
        if let value = try? container.decodeIfPresent(Double.self, forKey: key), value.isFinite {
            return String(Int64(value.rounded()))
        }
        return nil
    }
}

// MARK: - Presentation & Draft Builders

enum WeReadPresentation {
    enum CompareDirection: Equatable {
        case up, down, flat
    }

    static let secretBookShareDisabledReason = "该书在微信读书中设为私密阅读，已禁用分享到聊天"

    private static let timezoneSuffixRegex = try! NSRegularExpression(
        pattern: #"(?:Z|[+-]\d{2}:?\d{2})$"#,
        options: [.caseInsensitive]
    )

    static func formatCompactDuration(seconds: Int) -> String {
        if seconds <= 0 { return "0m" }
        if seconds < 60 { return "1m" }
        if seconds < 3600 { return "\(seconds / 60)m" }
        let roundedTenths = Int((Double(seconds) / 360.0).rounded())
        let whole = roundedTenths / 10
        let tenths = roundedTenths % 10
        if tenths == 0 {
            return "\(whole)h"
        }
        return "\(whole).\(tenths)h"
    }

    static func formatDetailedDuration(seconds: Int) -> String {
        if seconds <= 0 { return "0 分钟" }
        if seconds < 60 { return "不到 1 分钟" }
        if seconds < 3600 { return "\(seconds / 60) 分钟" }
        let hours = seconds / 3600
        let minutes = (seconds % 3600) / 60
        if minutes == 0 {
            return "\(hours) 小时"
        }
        return "\(hours) 小时 \(minutes) 分钟"
    }

    static func formatCompareDelta(seconds: Int?) -> (text: String, direction: CompareDirection)? {
        guard let seconds else { return nil }
        if seconds == 0 {
            return ("与上周持平", .flat)
        }
        let direction: CompareDirection = seconds > 0 ? .up : .down
        let sign = seconds > 0 ? "+" : "-"
        let magnitude = abs(seconds)
        if magnitude < 60 {
            return ("较上周 \(sign)1 分钟", direction)
        }
        if magnitude < 3600 {
            return ("较上周 \(sign)\(magnitude / 60) 分钟", direction)
        }
        let roundedTenths = Int((Double(magnitude) / 360.0).rounded())
        let whole = roundedTenths / 10
        let tenths = roundedTenths % 10
        if tenths == 0 {
            return ("较上周 \(sign)\(whole) 小时", direction)
        }
        return ("较上周 \(sign)\(whole).\(tenths) 小时", direction)
    }

    static func clampedProgress(_ raw: Int?) -> Int? {
        guard let raw else { return nil }
        return min(100, max(0, raw))
    }

    static func formatProgress(_ raw: Int?) -> String? {
        clampedProgress(raw).map { "\($0)%" }
    }

    static func breathingBarTitle(overview: WeReadOverview?) -> String {
        guard let overview else {
            return "微信读书 · 进入阅读书房"
        }
        let duration = formatCompactDuration(seconds: overview.weeklyDurationSec)
        if let current = overview.primaryCurrentBook, !current.title.trimmed.isEmpty {
            return "本周阅读 \(duration) · 在读《\(current.title.trimmed)》"
        }
        return "本周阅读 \(duration) · 进入阅读书房"
    }

    static func shelfTotalLabel(overview: WeReadOverview) -> String {
        "共 \(max(0, overview.shelfTotalCount)) 项"
    }

    static func shelfCompositionItems(overview: WeReadOverview) -> [(label: String, count: Int)] {
        [
            ("电子书", max(0, overview.ebookCount)),
            ("有声书", max(0, overview.albumCount)),
            ("文章收藏", max(0, overview.mpCount))
        ]
    }

    static func canShareQuote(for book: WeReadBook) -> Bool {
        !book.secret
    }

    static func peerReadingText(_ reading: WeReadPeerReading?) -> String? {
        guard let reading, reading.visible, let book = reading.book else { return nil }
        let title = book.title.trimmed
        guard !title.isEmpty else { return nil }
        if let progress = formatProgress(book.progress) {
            return "最近在读《\(title)》· \(progress)"
        }
        return "最近在读《\(title)》"
    }

    static func formatTimestamp(_ raw: String?, timeZone: TimeZone = .current) -> String? {
        guard let raw = raw?.trimmed, !raw.isEmpty else { return nil }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = "yyyy-MM-dd HH:mm"

        if raw.allSatisfy(\.isNumber), let numeric = Double(raw), numeric > 0 {
            let seconds = numeric > 1_000_000_000_000 ? numeric / 1000.0 : numeric
            return formatter.string(from: Date(timeIntervalSince1970: seconds))
        }

        let range = NSRange(raw.startIndex..., in: raw)
        if timezoneSuffixRegex.firstMatch(in: raw, range: range) != nil {
            let isoFraction = ISO8601DateFormatter()
            isoFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            let isoPlain = ISO8601DateFormatter()
            isoPlain.formatOptions = [.withInternetDateTime]
            if let date = isoFraction.date(from: raw) ?? isoPlain.date(from: raw) {
                return formatter.string(from: date)
            }
        }

        let normalized = raw.replacingOccurrences(of: "T", with: " ")
        if normalized.count >= 16 {
            return String(normalized.prefix(16))
        }
        return normalized
    }

    static func safeExternalURL(_ raw: String?) -> URL? {
        guard let raw = raw?.trimmed, !raw.isEmpty,
              let components = URLComponents(string: raw),
              components.scheme?.lowercased() == "https",
              let host = components.host, !host.isEmpty else {
            return nil
        }
        return components.url
    }

    static func buildNoteDraft(
        book: WeReadBook,
        chapterTitle: String?,
        item: WeReadBookNoteItem
    ) -> NoteDraft {
        let title = book.title.trimmed.isEmpty ? "微信读书摘录" : book.title.trimmed
        var lines: [String] = []
        let cleanMark = item.markText.trimmed
        if !cleanMark.isEmpty {
            lines.append("> \(cleanMark)")
        }
        if let thought = item.thoughtText?.trimmed, !thought.isEmpty {
            lines.append("想法：\(thought)")
        }
        var attribution = "—— 《\(title)》"
        if let chapter = chapterTitle?.trimmed, !chapter.isEmpty {
            attribution += " · \(chapter)"
        }
        lines.append(attribution)
        return NoteDraft(
            title: "书摘 · \(title)",
            text: lines.joined(separator: "\n\n"),
            labels: "微信读书",
            disableAutoAi: true
        )
    }

    static func buildNoteDraft(
        fromQuote payload: WeReadQuoteCardPayload,
        roomId: String? = nil,
        seq: Int? = nil
    ) -> NoteDraft {
        let title = payload.bookTitle.trimmed.isEmpty ? "微信读书摘录" : payload.bookTitle.trimmed
        var lines: [String] = []
        let cleanQuote = payload.quote.trimmed
        if !cleanQuote.isEmpty {
            lines.append("> \(cleanQuote)")
        }
        if let thought = payload.thought?.trimmed, !thought.isEmpty {
            lines.append("短评：\(thought)")
        }
        var attribution = "—— 《\(title)》"
        if let chapter = payload.chapterTitle?.trimmed, !chapter.isEmpty {
            attribution += " · \(chapter)"
        }
        lines.append(attribution)
        let cleanRoom = roomId?.trimmed
        let validSeq = seq.flatMap { $0 > 0 ? $0 : nil }
        return NoteDraft(
            title: "金句 · \(title)",
            text: lines.joined(separator: "\n\n"),
            labels: "微信读书，金句",
            sourceRoom: (cleanRoom?.isEmpty == false && validSeq != nil) ? cleanRoom : nil,
            sourceSeq: (cleanRoom?.isEmpty == false && validSeq != nil) ? validSeq : nil,
            sourceSeqs: (cleanRoom?.isEmpty == false && validSeq != nil) ? [validSeq!] : nil,
            disableAutoAi: true
        )
    }

    static func buildTodoDraft(
        book: WeReadBook,
        chapterTitle: String?,
        item: WeReadBookNoteItem
    ) -> TodoDraft {
        let titleBook = book.title.trimmed.isEmpty ? "微信读书" : book.title.trimmed
        let sourceText = (item.thoughtText?.trimmed.isEmpty == false ? item.thoughtText?.trimmed : item.markText.trimmed) ?? ""
        let snippet = String(sourceText.prefix(40))
        var draft = TodoDraft(due: "")
        draft.title = snippet.isEmpty ? "回顾《\(titleBook)》书摘" : "回顾：\(snippet)"
        var details: [String] = ["来源：《\(titleBook)》"]
        if let chapter = chapterTitle?.trimmed, !chapter.isEmpty {
            details.append("章节：\(chapter)")
        }
        let cleanMark = item.markText.trimmed
        if !cleanMark.isEmpty {
            details.append("划线：\(cleanMark)")
        }
        if let thought = item.thoughtText?.trimmed, !thought.isEmpty {
            details.append("想法：\(thought)")
        }
        draft.desc = details.joined(separator: "\n\n")
        return draft
    }
}
