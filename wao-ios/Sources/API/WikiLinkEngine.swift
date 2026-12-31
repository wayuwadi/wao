import Foundation

// MARK: - Bidirectional Wiki Links & Backlink Index (0 Backend, Aligned with PC Wave 6B / PR #444)

enum WikiLinkTargetType: String, Codable, Equatable, Hashable, Sendable {
    case doc
    case note
    case task

    var symbolName: String {
        switch self {
        case .doc: return "doc.text"
        case .note: return "note.text"
        case .task: return "checklist"
        }
    }

    var displayLabel: String {
        switch self {
        case .doc: return "文档"
        case .note: return "小记"
        case .task: return "待办"
        }
    }
}

struct WikiLinkMatch: Equatable, Identifiable, Sendable {
    let id: String
    let type: WikiLinkTargetType
    let targetId: String?
    let label: String
    let rawSyntax: String
    let snippet: String
    let isBracketSyntax: Bool
}

enum WikiLinkSegment: Equatable, Sendable {
    case text(String)
    case link(WikiLinkMatch)
}

struct WikiLinkSourceDocument: Equatable, Sendable {
    let id: String
    let type: WikiLinkTargetType
    let title: String
    let body: String
    let kbId: String?

    init(
        id: String,
        type: WikiLinkTargetType,
        title: String,
        body: String,
        kbId: String? = nil
    ) {
        self.id = id
        self.type = type
        self.title = title
        self.body = body
        self.kbId = kbId
    }

    init(doc: KnowledgeDoc) {
        let isNote = doc.kbId == "kb-notes"
        self.init(
            id: doc.id,
            type: isNote ? .note : .doc,
            title: doc.displayTitle,
            body: doc.markdownText,
            kbId: doc.kbId
        )
    }

    init(note: Note) {
        let trimmedTitle = note.title?.trimmed ?? ""
        let resolvedTitle = trimmedTitle.isEmpty ? note.heading : trimmedTitle
        let body = note.text.trimmed.isEmpty ? note.displayBodyText : note.text
        self.init(
            id: note.id,
            type: .note,
            title: resolvedTitle.isEmpty ? "无标题小记" : resolvedTitle,
            body: body,
            kbId: note.kbId ?? "kb-notes"
        )
    }
}

struct WikiLinkTitleCatalog: Equatable, Sendable {
    struct Entry: Equatable, Sendable {
        let type: WikiLinkTargetType
        let id: String
        let title: String
    }

    private let exactTitleMap: [String: Entry]

    static let empty = WikiLinkTitleCatalog(entries: [])

    init(entries: [Entry]) {
        var map: [String: Entry] = [:]
        for entry in entries {
            let key = entry.title.trimmed
            guard !key.isEmpty, map[key] == nil else { continue }
            map[key] = entry
        }
        self.exactTitleMap = map
    }

    init(docs: [KnowledgeDoc], notes: [Note]) {
        var entries: [Entry] = []
        entries.reserveCapacity(docs.count + notes.count)
        for doc in docs {
            let isNote = doc.kbId == "kb-notes"
            entries.append(Entry(
                type: isNote ? .note : .doc,
                id: doc.id,
                title: doc.displayTitle
            ))
        }
        for note in notes {
            let title = (note.title?.trimmed.isEmpty == false ? note.title!.trimmed : note.heading).trimmed
            if !title.isEmpty {
                entries.append(Entry(type: .note, id: note.id, title: title))
            }
        }
        self.init(entries: entries)
    }

    init(sources: [WikiLinkSourceDocument]) {
        self.init(entries: sources.map { Entry(type: $0.type, id: $0.id, title: $0.title) })
    }

    func resolve(title: String) -> Entry? {
        let key = title.trimmed
        guard !key.isEmpty else { return nil }
        return exactTitleMap[key]
    }
}

struct WikiBacklinkItem: Equatable, Identifiable, Sendable {
    var id: String { "\(sourceType.rawValue):\(sourceId)" }
    let sourceId: String
    let sourceType: WikiLinkTargetType
    let sourceKbId: String?
    let title: String
    let snippet: String
}

struct WikiBacklinkIndex: Equatable, Sendable {
    private let byDocOrNoteId: [String: [WikiBacklinkItem]]
    private let byTaskId: [String: [WikiBacklinkItem]]

    static let empty = WikiBacklinkIndex(byDocOrNoteId: [:], byTaskId: [:])

    init(
        byDocOrNoteId: [String: [WikiBacklinkItem]],
        byTaskId: [String: [WikiBacklinkItem]]
    ) {
        self.byDocOrNoteId = byDocOrNoteId
        self.byTaskId = byTaskId
    }

    func backlinks(for targetType: WikiLinkTargetType, targetId: String) -> [WikiBacklinkItem] {
        let key = targetId.trimmed
        guard !key.isEmpty else { return [] }
        switch targetType {
        case .task:
            return byTaskId[key] ?? []
        case .doc, .note:
            return byDocOrNoteId[key] ?? []
        }
    }
}

enum WikiLinkEngine {
    private static let combinedRegex: NSRegularExpression = {
        // Matches either [label](wao://doc|note|task/<id>) or [[title]]
        let pattern = #"\[([^\[\]\r\n]+)\]\((wao://(?:doc|note|task)/[A-Za-z0-9._-]+)\)|\[\[([^\[\]\r\n]+)\]\]"#
        return try! NSRegularExpression(pattern: pattern, options: [.caseInsensitive])
    }()

    private static let waoURLRegex: NSRegularExpression = {
        let pattern = #"^wao://(doc|note|task)/([A-Za-z0-9._-]+)$"#
        return try! NSRegularExpression(pattern: pattern, options: [.caseInsensitive])
    }()

    /// Fast path: skips regex scanning completely when text contains neither `wao://` nor `[[`.
    static func containsPotentialWikiLinks(_ text: String) -> Bool {
        guard !text.isEmpty else { return false }
        return text.range(of: "wao://", options: .caseInsensitive) != nil || text.contains("[[")
    }

    /// Parses exact PC Wave 6B internal URI scheme: `wao://doc|note|task/<id>`.
    static func parseWaoURL(_ rawURL: String) -> (type: WikiLinkTargetType, id: String)? {
        let cleaned = rawURL.trimmed
        guard !cleaned.isEmpty else { return nil }
        let ns = cleaned as NSString
        let range = NSRange(location: 0, length: ns.length)
        guard let match = waoURLRegex.firstMatch(in: cleaned, options: [], range: range),
              match.numberOfRanges == 3 else {
            return nil
        }
        let typeRaw = ns.substring(with: match.range(at: 1)).lowercased()
        let id = ns.substring(with: match.range(at: 2))
        guard let type = WikiLinkTargetType(rawValue: typeRaw), !id.isEmpty else {
            return nil
        }
        return (type, id)
    }

    /// Extracts all `[Title](wao://doc|note|task/<id>)` and `[[Title]]` links in source order.
    static func extractLinks(
        from text: String,
        catalog: WikiLinkTitleCatalog = .empty
    ) -> [WikiLinkMatch] {
        guard containsPotentialWikiLinks(text) else { return [] }
        var results: [WikiLinkMatch] = []
        let lines = text.components(separatedBy: .newlines)
        var counter = 0

        for line in lines {
            guard containsPotentialWikiLinks(line) else { continue }
            let nsLine = line as NSString
            let fullRange = NSRange(location: 0, length: nsLine.length)
            let matches = combinedRegex.matches(in: line, options: [], range: fullRange)
            guard !matches.isEmpty else { continue }
            let snippet = compactSnippet(line)

            for match in matches {
                let rawSyntax = nsLine.substring(with: match.range)
                if match.range(at: 2).location != NSNotFound {
                    let rawLabel = nsLine.substring(with: match.range(at: 1)).trimmed
                    let rawURL = nsLine.substring(with: match.range(at: 2))
                    guard let parsed = parseWaoURL(rawURL) else { continue }
                    let label = rawLabel.isEmpty ? parsed.id : rawLabel
                    counter += 1
                    results.append(WikiLinkMatch(
                        id: "\(parsed.type.rawValue):\(parsed.id):\(counter)",
                        type: parsed.type,
                        targetId: parsed.id,
                        label: label,
                        rawSyntax: rawSyntax,
                        snippet: snippet,
                        isBracketSyntax: false
                    ))
                } else if match.range(at: 3).location != NSNotFound {
                    let rawTitle = nsLine.substring(with: match.range(at: 3)).trimmed
                    guard !rawTitle.isEmpty else { continue }
                    let resolved = catalog.resolve(title: rawTitle)
                    counter += 1
                    results.append(WikiLinkMatch(
                        id: "bracket:\(resolved?.id ?? rawTitle):\(counter)",
                        type: resolved?.type ?? .doc,
                        targetId: resolved?.id,
                        label: rawTitle,
                        rawSyntax: rawSyntax,
                        snippet: snippet,
                        isBracketSyntax: true
                    ))
                }
            }
        }
        return results
    }

    /// Deduplicates extracted links by `(type, targetId ?? label)` while preserving first appearance order.
    static func uniqueLinks(
        from text: String,
        catalog: WikiLinkTitleCatalog = .empty
    ) -> [WikiLinkMatch] {
        let all = extractLinks(from: text, catalog: catalog)
        guard all.count > 1 else { return all }
        var seen = Set<String>()
        var deduped: [WikiLinkMatch] = []
        for link in all {
            let key = "\(link.type.rawValue):\(link.targetId ?? link.label)"
            if seen.insert(key).inserted {
                deduped.append(link)
            }
        }
        return deduped
    }

    /// Replaces raw wiki link syntax with clean readable titles for prose rendering alongside capsules.
    static func plainDisplayText(_ text: String) -> String {
        guard containsPotentialWikiLinks(text) else { return text }
        let ns = text as NSString
        let matches = combinedRegex.matches(in: text, options: [], range: NSRange(location: 0, length: ns.length))
        guard !matches.isEmpty else { return text }
        var output = ""
        var cursor = 0
        for match in matches {
            if match.range.location > cursor {
                output += ns.substring(with: NSRange(location: cursor, length: match.range.location - cursor))
            }
            if match.range(at: 1).location != NSNotFound {
                output += ns.substring(with: match.range(at: 1)).trimmed
            } else if match.range(at: 3).location != NSNotFound {
                output += ns.substring(with: match.range(at: 3)).trimmed
            }
            cursor = match.range.location + match.range.length
        }
        if cursor < ns.length {
            output += ns.substring(with: NSRange(location: cursor, length: ns.length - cursor))
        }
        return output
    }

    /// Splits a string into interleaved `.text` and `.link` segments.
    static func splitSegments(
        in text: String,
        catalog: WikiLinkTitleCatalog = .empty
    ) -> [WikiLinkSegment] {
        guard containsPotentialWikiLinks(text) else {
            return text.isEmpty ? [] : [.text(text)]
        }
        let ns = text as NSString
        let matches = combinedRegex.matches(in: text, options: [], range: NSRange(location: 0, length: ns.length))
        guard !matches.isEmpty else {
            return [.text(text)]
        }

        var segments: [WikiLinkSegment] = []
        var cursor = 0
        var counter = 0
        let snippet = compactSnippet(text)

        for match in matches {
            if match.range.location > cursor {
                let prefix = ns.substring(with: NSRange(location: cursor, length: match.range.location - cursor))
                if !prefix.isEmpty {
                    segments.append(.text(prefix))
                }
            }

            let rawSyntax = ns.substring(with: match.range)
            if match.range(at: 2).location != NSNotFound {
                let rawLabel = ns.substring(with: match.range(at: 1)).trimmed
                let rawURL = ns.substring(with: match.range(at: 2))
                if let parsed = parseWaoURL(rawURL) {
                    counter += 1
                    segments.append(.link(WikiLinkMatch(
                        id: "\(parsed.type.rawValue):\(parsed.id):\(counter)",
                        type: parsed.type,
                        targetId: parsed.id,
                        label: rawLabel.isEmpty ? parsed.id : rawLabel,
                        rawSyntax: rawSyntax,
                        snippet: snippet,
                        isBracketSyntax: false
                    )))
                } else {
                    segments.append(.text(rawSyntax))
                }
            } else if match.range(at: 3).location != NSNotFound {
                let rawTitle = ns.substring(with: match.range(at: 3)).trimmed
                if !rawTitle.isEmpty {
                    let resolved = catalog.resolve(title: rawTitle)
                    counter += 1
                    segments.append(.link(WikiLinkMatch(
                        id: "bracket:\(resolved?.id ?? rawTitle):\(counter)",
                        type: resolved?.type ?? .doc,
                        targetId: resolved?.id,
                        label: rawTitle,
                        rawSyntax: rawSyntax,
                        snippet: snippet,
                        isBracketSyntax: true
                    )))
                } else {
                    segments.append(.text(rawSyntax))
                }
            }

            cursor = match.range.location + match.range.length
        }

        if cursor < ns.length {
            let tail = ns.substring(with: NSRange(location: cursor, length: ns.length - cursor))
            if !tail.isEmpty {
                segments.append(.text(tail))
            }
        }
        return segments
    }

    /// Builds a deduplicated inverted backlink index (`target -> [source]`) from loaded docs and notes.
    static func buildBacklinkIndex(
        sources: [WikiLinkSourceDocument],
        catalog: WikiLinkTitleCatalog? = nil
    ) -> WikiBacklinkIndex {
        let resolvedCatalog = catalog ?? WikiLinkTitleCatalog(sources: sources)
        var byDocOrNoteId: [String: [WikiBacklinkItem]] = [:]
        var byTaskId: [String: [WikiBacklinkItem]] = [:]

        for source in sources {
            let sourceId = source.id.trimmed
            guard !sourceId.isEmpty, containsPotentialWikiLinks(source.body) else { continue }
            let links = extractLinks(from: source.body, catalog: resolvedCatalog)
            guard !links.isEmpty else { continue }

            var seenDocTargets = Set<String>()
            var seenTaskTargets = Set<String>()

            for link in links {
                guard let targetId = link.targetId?.trimmed, !targetId.isEmpty, targetId != sourceId else {
                    continue
                }
                let item = WikiBacklinkItem(
                    sourceId: sourceId,
                    sourceType: source.type,
                    sourceKbId: source.kbId,
                    title: source.title.trimmed.isEmpty ? "未命名文档" : source.title.trimmed,
                    snippet: link.snippet.isEmpty ? link.label : link.snippet
                )
                if link.type == .task {
                    guard seenTaskTargets.insert(targetId).inserted else { continue }
                    byTaskId[targetId, default: []].append(item)
                } else {
                    guard seenDocTargets.insert(targetId).inserted else { continue }
                    byDocOrNoteId[targetId, default: []].append(item)
                }
            }
        }

        return WikiBacklinkIndex(byDocOrNoteId: byDocOrNoteId, byTaskId: byTaskId)
    }

    static func buildBacklinkIndex(docs: [KnowledgeDoc], notes: [Note]) -> WikiBacklinkIndex {
        var sources: [WikiLinkSourceDocument] = []
        var seenIds = Set<String>()
        for doc in docs where seenIds.insert(doc.id).inserted {
            sources.append(WikiLinkSourceDocument(doc: doc))
        }
        for note in notes where seenIds.insert(note.id).inserted {
            sources.append(WikiLinkSourceDocument(note: note))
        }
        let catalog = WikiLinkTitleCatalog(docs: docs, notes: notes)
        return buildBacklinkIndex(sources: sources, catalog: catalog)
    }

    static func compactSnippet(_ raw: String, maxLength: Int = 84) -> String {
        let stripped = plainDisplayText(raw)
            .replacingOccurrences(of: #"!\[([^\]]*)\]\([^)]+\)"#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #"[#>*`~_]+"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmed
        if stripped.count <= maxLength {
            return stripped
        }
        return String(stripped.prefix(maxLength - 1)).trimmed + "…"
    }
}
