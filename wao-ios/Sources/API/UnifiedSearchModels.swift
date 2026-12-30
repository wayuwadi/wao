import Foundation
import SwiftUI

// MARK: - 7-Category Unified Search (Aligned with PC Wave 3B Cmd+K)

enum UnifiedSearchCategory: String, CaseIterable, Identifiable, Equatable, Hashable, Sendable {
    case all
    case messages
    case todos
    case notes
    case kb
    case voice
    case weread

    var id: String { rawValue }

    var label: String {
        switch self {
        case .all: return "全部"
        case .messages: return "消息"
        case .todos: return "待办"
        case .notes: return "小记"
        case .kb: return "知识库"
        case .voice: return "录音纪要"
        case .weread: return "书摘"
        }
    }

    var systemImage: String {
        switch self {
        case .all: return "magnifyingglass"
        case .messages: return "bubble.left.and.bubble.right.fill"
        case .todos: return "checklist"
        case .notes: return "note.text"
        case .kb: return "books.vertical.fill"
        case .voice: return "waveform"
        case .weread: return "book.closed.fill"
        }
    }

    var badgeText: String {
        switch self {
        case .all: return "全部"
        case .messages: return "消息"
        case .todos: return "待办"
        case .notes: return "小记"
        case .kb: return "知识库"
        case .voice: return "录音"
        case .weread: return "书摘"
        }
    }

    static var contentCategories: [UnifiedSearchCategory] {
        [.messages, .todos, .notes, .kb, .voice, .weread]
    }
}

enum UnifiedSearchDestination: Equatable, Hashable {
    case chat(roomId: String, roomTitle: String, direct: Bool)
    case todo(todoId: String)
    case note(noteId: String)
    case kbDoc(kbId: String, kbName: String, docId: String, docTitle: String)
    case voiceRecording(recordingId: String, title: String)
    case wereadBook(bookId: String, title: String)
}

struct UnifiedSearchItem: Identifiable, Equatable {
    let id: String
    let category: UnifiedSearchCategory
    let title: String
    let snippet: String
    let locationBadge: String
    let updatedAt: String?
    let destination: UnifiedSearchDestination
}

// MARK: - Keyword Highlighting (Range Computation + AttributedString)

enum UnifiedSearchHighlighter {
    static let brandHighlight = Color(red: 67/255, green: 88/255, blue: 214/255)      // #4358D6
    static let brandHighlightBg = Color(red: 238/255, green: 242/255, blue: 255/255)  // #EEF2FF

    /// Finds all non-overlapping case/diacritic-insensitive occurrences of `keyword` in `text`.
    static func matchRanges(in text: String, keyword: String) -> [Range<String.Index>] {
        let needle = keyword.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !needle.isEmpty, !text.isEmpty else { return [] }
        var ranges: [Range<String.Index>] = []
        var searchStart = text.startIndex
        while searchStart < text.endIndex,
              let found = text.range(
                of: needle,
                options: [.caseInsensitive, .diacriticInsensitive],
                range: searchStart..<text.endIndex
              ) {
            ranges.append(found)
            if found.upperBound <= searchStart { break }
            searchStart = found.upperBound
        }
        return ranges
    }

    /// Extracts a compact centered snippet around the first keyword hit.
    static func excerpt(from text: String, keyword: String, radiusBefore: Int = 18, maxLength: Int = 96) -> String {
        let compacted = text.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !compacted.isEmpty else { return "" }
        let needle = keyword.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !needle.isEmpty,
              let hit = compacted.range(of: needle, options: [.caseInsensitive, .diacriticInsensitive]) else {
            return compacted.count > maxLength ? String(compacted.prefix(maxLength)) + "…" : compacted
        }
        let start = compacted.index(hit.lowerBound, offsetBy: -radiusBefore, limitedBy: compacted.startIndex) ?? compacted.startIndex
        let prefixEllipsis = start == compacted.startIndex ? "" : "…"
        let remaining = String(compacted[start...])
        if remaining.count > maxLength {
            return prefixEllipsis + String(remaining.prefix(maxLength)) + "…"
        }
        return prefixEllipsis + remaining
    }

    /// Builds an AttributedString with highlighted keyword matches.
    static func attributed(
        _ text: String,
        keyword: String,
        baseColor: Color = Color(red: 15/255, green: 23/255, blue: 42/255)
    ) -> AttributedString {
        var attributed = AttributedString(text)
        attributed.foregroundColor = baseColor
        let ranges = matchRanges(in: text, keyword: keyword)
        guard !ranges.isEmpty else { return attributed }

        for range in ranges {
            guard let lower = AttributedString.Index(range.lowerBound, within: attributed),
                  let upper = AttributedString.Index(range.upperBound, within: attributed) else {
                continue
            }
            attributed[lower..<upper].foregroundColor = brandHighlight
            attributed[lower..<upper].backgroundColor = brandHighlightBg
            attributed[lower..<upper].inlinePresentationIntent = .stronglyEmphasized
        }
        return attributed
    }
}

// MARK: - Search History Persistence (UserDefaults)

final class UnifiedSearchHistoryStore {
    static let defaultKey = "wao.ios.unifiedSearch.history.v1"
    static let maxEntries = 10

    private let defaults: UserDefaults
    private let key: String

    init(defaults: UserDefaults = .standard, key: String = UnifiedSearchHistoryStore.defaultKey) {
        self.defaults = defaults
        self.key = key
    }

    func load() -> [String] {
        (defaults.stringArray(forKey: key) ?? [])
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
    }

    @discardableResult
    func add(_ query: String) -> [String] {
        let cleaned = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty else { return load() }
        var list = load().filter { $0.caseInsensitiveCompare(cleaned) != .orderedSame }
        list.insert(cleaned, at: 0)
        if list.count > Self.maxEntries {
            list = Array(list.prefix(Self.maxEntries))
        }
        defaults.set(list, forKey: key)
        return list
    }

    @discardableResult
    func remove(_ query: String) -> [String] {
        let cleaned = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let list = load().filter { $0.caseInsensitiveCompare(cleaned) != .orderedSame }
        defaults.set(list, forKey: key)
        return list
    }

    func clear() {
        defaults.removeObject(forKey: key)
    }
}

// MARK: - Unified Search Engine (Pure, Reusable, 100% Unit-Testable)

struct UnifiedSearchCorpus {
    struct RoomEntry {
        let id: String
        let title: String
        let direct: Bool
        let preview: String
        let updatedAt: String?
    }

    struct TodoEntry {
        let id: String
        let title: String
        let desc: String
        let projectName: String
        let status: String
        let updatedAt: String?
    }

    struct NoteEntry {
        let id: String
        let title: String
        let body: String
        let tags: [String]
        let updatedAt: String?
    }

    struct KBDocEntry {
        let docId: String
        let kbId: String
        let kbName: String
        let folderName: String?
        let title: String
        let body: String
        let tags: [String]
        let updatedAt: String?
    }

    struct VoiceEntry {
        let id: String
        let title: String
        let excerpt: String
        let recordedLabel: String
        let updatedAt: String?
    }

    struct WeReadEntry {
        let bookId: String
        let title: String
        let author: String
        let noteSummary: String
        let noteCount: Int
        let updatedAt: String?
    }

    var rooms: [RoomEntry] = []
    var todos: [TodoEntry] = []
    var notes: [NoteEntry] = []
    var kbDocs: [KBDocEntry] = []
    var voiceRecordings: [VoiceEntry] = []
    var wereadBooks: [WeReadEntry] = []
}

enum UnifiedSearchEngine {
    static func search(query: String, corpus: UnifiedSearchCorpus) -> [UnifiedSearchItem] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        var results: [UnifiedSearchItem] = []

        // 1. 消息
        for room in corpus.rooms {
            let haystack = "\(room.title) \(room.preview)"
            if needle.isEmpty || matches(haystack, needle: needle) {
                let snippet = UnifiedSearchHighlighter.excerpt(
                    from: room.preview.isEmpty ? "会话 · \(room.title)" : room.preview,
                    keyword: needle
                )
                results.append(UnifiedSearchItem(
                    id: "msg:\(room.id)",
                    category: .messages,
                    title: room.title,
                    snippet: snippet,
                    locationBadge: room.direct ? "私聊" : "群聊",
                    updatedAt: room.updatedAt,
                    destination: .chat(roomId: room.id, roomTitle: room.title, direct: room.direct)
                ))
            }
        }

        // 2. 待办
        for todo in corpus.todos {
            let haystack = "\(todo.title) \(todo.desc) \(todo.projectName)"
            if needle.isEmpty || matches(haystack, needle: needle) {
                let bodyText = todo.desc.isEmpty ? "\(todo.projectName) · \(todo.status)" : todo.desc
                results.append(UnifiedSearchItem(
                    id: "todo:\(todo.id)",
                    category: .todos,
                    title: todo.title,
                    snippet: UnifiedSearchHighlighter.excerpt(from: bodyText, keyword: needle),
                    locationBadge: todo.projectName,
                    updatedAt: todo.updatedAt,
                    destination: .todo(todoId: todo.id)
                ))
            }
        }

        // 3. 小记
        for note in corpus.notes {
            let tagText = note.tags.joined(separator: " ")
            let haystack = "\(note.title) \(note.body) \(tagText)"
            if needle.isEmpty || matches(haystack, needle: needle) {
                let snippetSource = note.body.isEmpty ? tagText : note.body
                results.append(UnifiedSearchItem(
                    id: "note:\(note.id)",
                    category: .notes,
                    title: note.title,
                    snippet: UnifiedSearchHighlighter.excerpt(from: snippetSource, keyword: needle),
                    locationBadge: note.tags.first.map { "#\($0)" } ?? "小记",
                    updatedAt: note.updatedAt,
                    destination: .note(noteId: note.id)
                ))
            }
        }

        // 4. 知识库
        for doc in corpus.kbDocs {
            let tagText = doc.tags.joined(separator: " ")
            let haystack = "\(doc.title) \(doc.body) \(doc.kbName) \(doc.folderName ?? "") \(tagText)"
            if needle.isEmpty || matches(haystack, needle: needle) {
                let location = doc.folderName.map { "\(doc.kbName) › \($0)" } ?? doc.kbName
                let snippetSource = doc.body.isEmpty ? location : doc.body
                results.append(UnifiedSearchItem(
                    id: "kb:\(doc.docId)",
                    category: .kb,
                    title: doc.title,
                    snippet: UnifiedSearchHighlighter.excerpt(from: snippetSource, keyword: needle),
                    locationBadge: location,
                    updatedAt: doc.updatedAt,
                    destination: .kbDoc(kbId: doc.kbId, kbName: doc.kbName, docId: doc.docId, docTitle: doc.title)
                ))
            }
        }

        // 5. 录音纪要
        for rec in corpus.voiceRecordings {
            let haystack = "\(rec.title) \(rec.excerpt)"
            if needle.isEmpty || matches(haystack, needle: needle) {
                results.append(UnifiedSearchItem(
                    id: "voice:\(rec.id)",
                    category: .voice,
                    title: rec.title,
                    snippet: UnifiedSearchHighlighter.excerpt(
                        from: rec.excerpt.isEmpty ? rec.recordedLabel : rec.excerpt,
                        keyword: needle
                    ),
                    locationBadge: "录音纪要",
                    updatedAt: rec.updatedAt,
                    destination: .voiceRecording(recordingId: rec.id, title: rec.title)
                ))
            }
        }

        // 6. 书摘（微信读书）
        for book in corpus.wereadBooks {
            let haystack = "\(book.title) \(book.author) \(book.noteSummary)"
            if needle.isEmpty || matches(haystack, needle: needle) {
                let fallback = book.author.isEmpty ? "微信读书 · \(book.noteCount) 条划线" : "\(book.author) · \(book.noteCount) 条划线"
                let snippetSource = book.noteSummary.isEmpty ? fallback : book.noteSummary
                results.append(UnifiedSearchItem(
                    id: "weread:\(book.bookId)",
                    category: .weread,
                    title: book.title,
                    snippet: UnifiedSearchHighlighter.excerpt(from: snippetSource, keyword: needle),
                    locationBadge: book.noteCount > 0 ? "\(book.noteCount) 条书摘" : "书房",
                    updatedAt: book.updatedAt,
                    destination: .wereadBook(bookId: book.bookId, title: book.title)
                ))
            }
        }

        return results
    }

    static func counts(for items: [UnifiedSearchItem]) -> [UnifiedSearchCategory: Int] {
        var map: [UnifiedSearchCategory: Int] = [.all: items.count]
        for category in UnifiedSearchCategory.contentCategories {
            map[category] = 0
        }
        for item in items {
            map[item.category, default: 0] += 1
        }
        return map
    }

    static func filter(_ items: [UnifiedSearchItem], by category: UnifiedSearchCategory) -> [UnifiedSearchItem] {
        guard category != .all else { return items }
        return items.filter { $0.category == category }
    }

    private static func matches(_ text: String, needle: String) -> Bool {
        text.range(of: needle, options: [.caseInsensitive, .diacriticInsensitive]) != nil
    }
}
