import Foundation

struct HistoryHit: Identifiable {
    let message: Message
    let files: [Attachment]
    var id: Int { message.seq }

    // Keep a match visible even when it occurs deep in a long message or in a later attachment.
    func excerpt(_ term: String) -> String {
        let text = ([message.body] + files.map(\.fileName)).filter { !$0.isEmpty }
            .joined(separator: " · ").replacing(#/\s+/#, with: " ")
        guard !term.isEmpty, let range = text.range(of: term, options: [.caseInsensitive, .diacriticInsensitive]) else {
            return String(text.prefix(160))
        }
        let start = text.index(range.lowerBound, offsetBy: -18, limitedBy: text.startIndex) ?? text.startIndex
        return (start == text.startIndex ? "" : "…") + text[start..<range.upperBound] + text[range.upperBound...].prefix(100)
    }
}

struct HistoryFilter: Hashable {
    enum Kind: String, CaseIterable {
        case all = "全部", files = "文件", media = "图片与视频", voice = "语音", links = "链接"
    }
    var term = ""
    var kind = Kind.all
    var sender = ""
    var day = ""

    func hits(_ page: MessagePage, joined: Int, before: Int? = nil) -> [HistoryHit] {
        var timeline = Timeline()
        timeline.merge(page)
        return timeline.messages.reversed().compactMap { message -> HistoryHit? in
            guard message.seq > joined, message.seq < (before ?? .max), !message.recalled,
                  sender.isEmpty || message.senderId == sender,
                  day.isEmpty || message.createdAt.prefix(10) == day else { return nil }
            let files = timeline.files[message.seq] ?? []
            switch kind {
            case .all: break
            case .voice: guard files.contains(where: { $0.mediaType?.hasPrefix("audio/") == true }) else { return nil }
            case .files: guard files.contains(where: { !$0.historyMedia && $0.mediaType?.hasPrefix("audio/") != true }) else { return nil }
            case .media: guard files.contains(where: \.historyMedia) else { return nil }
            case .links:
                guard TextLinkParser.containsLink(in: message.body, richBody: message.richBody) else { return nil }
            }
            return HistoryHit(message: message, files: files)
        }
    }

    struct Batch {
        var hits: [HistoryHit] = []
        var before: Int?
    }

    typealias Fetch = (_ before: Int?, _ query: String) async throws -> MessagePage

    func load(before: Int?, joined: Int, last: Int, fetch: Fetch) async throws -> Batch {
        var batch = Batch(before: before)
        if before == nil, !day.isEmpty, last - joined > 60 {
            batch.before = try await dayEnd(joined: joined, last: last, fetch: fetch)
        }
        // Advance on the raw server page even when every result is filtered out.
        // Bound each tap to three pages and offer an explicit continuation for sparse filters.
        for _ in 0..<3 {
            try Task.checkCancellation()
            let page = try await fetch(batch.before, term)
            batch.hits = hits(page, joined: joined, before: batch.before)
            guard page.messages.count == 60, let first = page.messages.first,
                  first.seq > joined + 1, first.seq < (batch.before ?? .max),
                  day.isEmpty || first.createdAt.prefix(10) >= day else {
                batch.before = nil
                break
            }
            batch.before = first.seq
            if !batch.hits.isEmpty { break }
        }
        return batch
    }

    // Sequence numbers increase with server time. Locate the day before applying keyword search.
    private func dayEnd(joined: Int, last: Int, fetch: Fetch) async throws -> Int? {
        var low = joined, high = last + 1
        while high - low > 1 {
            try Task.checkCancellation()
            let mid = low + (high - low) / 2
            let page = try await fetch(mid + 1, "")
            guard let first = page.messages.first, let pageLast = page.messages.last else {
                low = mid
                continue
            }
            guard first.seq <= pageLast.seq, pageLast.seq <= mid else { return nil }
            if let match = page.messages.last(where: { $0.createdAt.prefix(10) <= day }) {
                if match.seq < pageLast.seq { return match.seq + 1 }
                low = mid
            } else {
                let nextHigh = min(first.seq, mid)
                if nextHigh <= low { return nextHigh }
                high = nextHigh
            }
        }
        return high == last + 1 ? nil : high
    }
}

private extension Attachment {
    var historyMedia: Bool {
        guard mediaType?.hasPrefix("audio/") != true else { return false }
        return isVideo || mediaType?.hasPrefix("image/") == true ||
            ["jpg", "jpeg", "png", "gif", "webp", "heic", "avif", "webm"].contains((fileName as NSString).pathExtension.lowercased())
    }
}

// One scoped request per room. The inbox starts this only on explicit search, never on each keystroke.
struct InboxHistorySearch {
    struct Result: Identifiable {
        let id: String
        let latest: HistoryHit
        let count: Int
        let more: Bool
    }
    let term: String
    private(set) var pending: [Room]
    private(set) var failed: [Room] = []
    private(set) var results: [Result] = []

    init(term: String, rooms: [Room]) {
        self.term = term.trimmed
        pending = rooms.filter { $0.lastSeq > ($0.joinedSeq ?? 0) }
    }

    mutating func load(retrying: Bool, api: APIClient) async throws {
        guard !term.isEmpty, term.utf16.count <= 120 else { throw APIError.server("请输入 1 到 120 个字符") }
        let filter = HistoryFilter(term: term)
        let rooms = Array((retrying ? failed : pending).prefix(12))
        var found: [Result] = []
        var errors: [Room] = []
        for start in stride(from: 0, to: rooms.count, by: 3) {
            try Task.checkCancellation()
            await withTaskGroup(of: (Room, MessagePage?).self) { group in
                for room in rooms[start...].prefix(3) {
                    group.addTask { (room, try? await api.messages(room.id, query: filter.term)) }
                }
                for await (room, page) in group {
                    guard let page else { errors.append(room); continue }
                    let joined = room.joinedSeq ?? 0
                    let hits = filter.hits(page, joined: joined)
                    if let latest = hits.first {
                        let more = page.messages.count == 60 && (page.messages.first?.seq ?? 0) > joined + 1
                        found.append(Result(id: room.id, latest: latest, count: hits.count, more: more))
                    }
                }
            }
        }
        try Task.checkCancellation()
        if retrying { failed.removeFirst(rooms.count) } else { pending.removeFirst(rooms.count) }
        failed += errors
        results += found
        results.sort { $0.latest.message.createdAt > $1.latest.message.createdAt }
    }
}
