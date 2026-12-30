import Foundation

// MARK: - Knowledge Base Models (Matches wao-server KbDto / FolderDto / DocDto)

struct KnowledgeFolder: Codable, Equatable, Hashable, Identifiable {
    let id: String
    let name: String
    let docs: [String]

    init(id: String, name: String, docs: [String] = []) {
        self.id = id
        self.name = name
        self.docs = docs
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = (try? c.decode(String.self, forKey: .name)) ?? "未命名文件夹"
        docs = (try? c.decode([String].self, forKey: .docs)) ?? []
    }
}

struct KnowledgeBase: Codable, Equatable, Hashable, Identifiable {
    let id: String
    let name: String
    let icon: String?
    let color: String?
    let desc: String?
    let folders: [KnowledgeFolder]
    let group: String?
    let notes: Bool?
    let directoryOrder: [String]?
    let canCreateDoc: Bool?

    var isNotesKb: Bool {
        notes == true || id == "kb-notes"
    }

    init(
        id: String,
        name: String,
        icon: String? = nil,
        color: String? = nil,
        desc: String? = nil,
        folders: [KnowledgeFolder] = [],
        group: String? = nil,
        notes: Bool? = nil,
        directoryOrder: [String]? = nil,
        canCreateDoc: Bool? = nil
    ) {
        self.id = id
        self.name = name
        self.icon = icon
        self.color = color
        self.desc = desc
        self.folders = folders
        self.group = group
        self.notes = notes
        self.directoryOrder = directoryOrder
        self.canCreateDoc = canCreateDoc
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = (try? c.decode(String.self, forKey: .name)) ?? "未命名知识库"
        icon = try? c.decodeIfPresent(String.self, forKey: .icon)
        color = try? c.decodeIfPresent(String.self, forKey: .color)
        desc = try? c.decodeIfPresent(String.self, forKey: .desc)
        folders = (try? c.decode([KnowledgeFolder].self, forKey: .folders)) ?? []
        group = try? c.decodeIfPresent(String.self, forKey: .group)
        notes = try? c.decodeIfPresent(Bool.self, forKey: .notes)
        directoryOrder = try? c.decodeIfPresent([String].self, forKey: .directoryOrder)
        canCreateDoc = try? c.decodeIfPresent(Bool.self, forKey: .canCreateDoc)
    }
}

struct KnowledgeDoc: Codable, Equatable, Identifiable {
    let id: String
    let title: String?
    let author: String?
    let created: String?
    let updated: String?
    let kbId: String?
    let folderId: String?
    let rev: Int?
    let tags: [String]?
    let bodyLoaded: Bool?
    let blocks: [Note.Block]?
    let content: Note.Content?
    let pageType: String?

    init(
        id: String,
        title: String? = nil,
        author: String? = nil,
        created: String? = nil,
        updated: String? = nil,
        kbId: String? = nil,
        folderId: String? = nil,
        rev: Int? = nil,
        tags: [String]? = nil,
        bodyLoaded: Bool? = true,
        blocks: [Note.Block]? = nil,
        content: Note.Content? = nil,
        pageType: String? = nil
    ) {
        self.id = id
        self.title = title
        self.author = author
        self.created = created
        self.updated = updated
        self.kbId = kbId
        self.folderId = folderId
        self.rev = rev
        self.tags = tags
        self.bodyLoaded = bodyLoaded
        self.blocks = blocks
        self.content = content
        self.pageType = pageType
    }

    var displayTitle: String {
        if let t = title?.trimmed, !t.isEmpty { return t }
        let excerpt = plainExcerpt
        if !excerpt.isEmpty { return String(excerpt.prefix(32)) }
        return "未命名文档"
    }

    var markdownText: String {
        if let md = content?.markdown?.trimmed, !md.isEmpty {
            return md
        }
        guard let blocks, !blocks.isEmpty else { return "" }
        var lines: [String] = []
        for block in blocks {
            if let h = block.h?.trimmed, !h.isEmpty {
                lines.append("## \(h)")
            }
            if let p = block.p?.trimmed, !p.isEmpty {
                lines.append(p)
            }
            if let call = block.call?.trimmed, !call.isEmpty {
                lines.append("> \(call)")
            }
            if let ul = block.ul, !ul.isEmpty {
                for item in ul where !item.trimmed.isEmpty {
                    lines.append("- \(item.trimmed)")
                }
            }
            if let q = block.q, !q.isEmpty {
                for item in q where !item.trimmed.isEmpty {
                    lines.append("> \(item.trimmed)")
                }
            }
        }
        return lines.joined(separator: "\n\n")
    }

    var plainExcerpt: String {
        let raw = markdownText
        guard !raw.isEmpty else { return "" }
        let cleaned = raw
            .replacingOccurrences(of: #"```[\s\S]*?```"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"\[!(?:NOTE|TIP|IMPORTANT|WARNING)\]"#, with: "", options: [.regularExpression, .caseInsensitive])
            .replacingOccurrences(of: #"[#>*`_\[\]]+"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmed
        return String(cleaned.prefix(120))
    }

    var hasBody: Bool {
        !markdownText.trimmed.isEmpty
    }
}

// MARK: - Knowledge Base Tree Builder

struct KnowledgeTreeSection: Equatable, Identifiable {
    let id: String
    let folderId: String?
    let title: String
    let docs: [KnowledgeDoc]

    var isRootUnfiled: Bool { folderId == nil }
}

enum KnowledgeTreeBuilder {
    /// Returns only browsable knowledge bases (excluding the dedicated Notes KB).
    static func browsableBases(from all: [KnowledgeBase]) -> [KnowledgeBase] {
        all.filter { !$0.isNotesKb }
    }

    /// Builds ordered folder sections + unfiled root docs for a given Knowledge Base.
    static func buildSections(
        kb: KnowledgeBase,
        allDocs: [KnowledgeDoc],
        query: String = ""
    ) -> [KnowledgeTreeSection] {
        let kbDocs = allDocs.filter { $0.kbId == kb.id }
        let needle = query.trimmed.lowercased()
        let matchesQuery: (KnowledgeDoc) -> Bool = { doc in
            guard !needle.isEmpty else { return true }
            if doc.displayTitle.lowercased().contains(needle) { return true }
            if doc.plainExcerpt.lowercased().contains(needle) { return true }
            if (doc.tags ?? []).contains(where: { $0.lowercased().contains(needle) }) { return true }
            return false
        }

        let docsById = Dictionary(uniqueKeysWithValues: kbDocs.map { ($0.id, $0) })
        var assignedDocIds = Set<String>()
        var sections: [KnowledgeTreeSection] = []

        // Order folders by directoryOrder if provided, then remaining folders in original order.
        let orderedFolders: [KnowledgeFolder] = {
            guard let dirOrder = kb.directoryOrder, !dirOrder.isEmpty else { return kb.folders }
            let byId = Dictionary(uniqueKeysWithValues: kb.folders.map { ($0.id, $0) })
            var result: [KnowledgeFolder] = []
            var seen = Set<String>()
            for token in dirOrder {
                let fid = token.hasPrefix("folder:") ? String(token.dropFirst("folder:".count)) : token
                if let folder = byId[fid], seen.insert(folder.id).inserted {
                    result.append(folder)
                }
            }
            for folder in kb.folders where seen.insert(folder.id).inserted {
                result.append(folder)
            }
            return result
        }()

        for folder in orderedFolders {
            var folderDocs: [KnowledgeDoc] = []
            for docId in folder.docs {
                if let doc = docsById[docId], assignedDocIds.insert(doc.id).inserted {
                    folderDocs.append(doc)
                }
            }
            for doc in kbDocs where doc.folderId == folder.id && assignedDocIds.insert(doc.id).inserted {
                folderDocs.append(doc)
            }
            let filtered = folderDocs.filter(matchesQuery)
            if needle.isEmpty || !filtered.isEmpty || folder.name.lowercased().contains(needle) {
                sections.append(KnowledgeTreeSection(
                    id: "folder-\(folder.id)",
                    folderId: folder.id,
                    title: folder.name,
                    docs: needle.isEmpty || folder.name.lowercased().contains(needle) ? folderDocs : filtered
                ))
            }
        }

        let unfiled = kbDocs
            .filter { !assignedDocIds.contains($0.id) }
            .filter(matchesQuery)
            .sorted { ($0.updated ?? "") > ($1.updated ?? "") }

        if !unfiled.isEmpty {
            sections.append(KnowledgeTreeSection(
                id: "unfiled-\(kb.id)",
                folderId: nil,
                title: orderedFolders.isEmpty ? "全部文档" : "根目录文档",
                docs: unfiled
            ))
        }

        return sections
    }
}

// MARK: - Lightweight Native Markdown Parser (0 Third-Party SDKs)

enum KnowledgeCalloutKind: String, Equatable {
    case note
    case tip
    case important
    case warning

    var label: String {
        switch self {
        case .note: return "说明"
        case .tip: return "提示"
        case .important: return "重要"
        case .warning: return "注意"
        }
    }

    var systemImage: String {
        switch self {
        case .note: return "info.circle.fill"
        case .tip: return "lightbulb.fill"
        case .important: return "exclamationmark.circle.fill"
        case .warning: return "exclamationmark.triangle.fill"
        }
    }
}

struct KnowledgeOrderedItem: Equatable {
    let number: Int
    let text: String
}

enum KnowledgeMarkdownBlock: Equatable {
    case heading(level: Int, text: String)
    case paragraph(text: String)
    case unorderedList(items: [String])
    case orderedList(items: [KnowledgeOrderedItem])
    case codeBlock(language: String?, code: String)
    case blockquote(lines: [String], callout: KnowledgeCalloutKind?)
    case divider
}

enum KnowledgeMarkdownParser {
    static func parse(_ source: String) -> [KnowledgeMarkdownBlock] {
        let normalized = source
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        let lines = normalized.components(separatedBy: "\n")

        var blocks: [KnowledgeMarkdownBlock] = []
        var index = 0

        while index < lines.count {
            let line = lines[index]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            // Skip blank lines
            if trimmed.isEmpty {
                index += 1
                continue
            }

            // Fenced code block ```
            if trimmed.hasPrefix("```") {
                let lang = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                var codeLines: [String] = []
                index += 1
                while index < lines.count {
                    let candidate = lines[index]
                    if candidate.trimmingCharacters(in: .whitespaces).hasPrefix("```") {
                        index += 1
                        break
                    }
                    codeLines.append(candidate)
                    index += 1
                }
                blocks.append(.codeBlock(
                    language: lang.isEmpty ? nil : lang,
                    code: codeLines.joined(separator: "\n")
                ))
                continue
            }

            // Horizontal rule --- / *** / ___
            if isDivider(trimmed) {
                blocks.append(.divider)
                index += 1
                continue
            }

            // Heading # .. ####
            if let heading = parseHeading(trimmed) {
                blocks.append(.heading(level: heading.level, text: heading.text))
                index += 1
                continue
            }

            // Blockquote / Callout > ...
            if trimmed.hasPrefix(">") {
                var quoteLines: [String] = []
                while index < lines.count {
                    let candidate = lines[index].trimmingCharacters(in: .whitespaces)
                    guard candidate.hasPrefix(">") else { break }
                    var content = String(candidate.dropFirst())
                    if content.hasPrefix(" ") { content.removeFirst() }
                    quoteLines.append(content)
                    index += 1
                }
                let (callout, cleanedLines) = extractCallout(from: quoteLines)
                let finalLines = cleanedLines.filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
                if !finalLines.isEmpty {
                    blocks.append(.blockquote(lines: finalLines, callout: callout))
                }
                continue
            }

            // Unordered list - / * / •
            if let firstItem = parseUnorderedItem(trimmed) {
                var items: [String] = [firstItem]
                index += 1
                while index < lines.count {
                    let candidate = lines[index].trimmingCharacters(in: .whitespaces)
                    if let item = parseUnorderedItem(candidate) {
                        items.append(item)
                        index += 1
                    } else {
                        break
                    }
                }
                blocks.append(.unorderedList(items: items))
                continue
            }

            // Ordered list 1. / 2.
            if let firstOrdered = parseOrderedItem(trimmed) {
                var items: [KnowledgeOrderedItem] = [firstOrdered]
                index += 1
                while index < lines.count {
                    let candidate = lines[index].trimmingCharacters(in: .whitespaces)
                    if let item = parseOrderedItem(candidate) {
                        items.append(item)
                        index += 1
                    } else {
                        break
                    }
                }
                blocks.append(.orderedList(items: items))
                continue
            }

            // Paragraph (accumulate consecutive plain lines)
            var paragraphLines: [String] = [trimmed]
            index += 1
            while index < lines.count {
                let next = lines[index].trimmingCharacters(in: .whitespaces)
                if next.isEmpty
                    || next.hasPrefix("```")
                    || next.hasPrefix(">")
                    || isDivider(next)
                    || parseHeading(next) != nil
                    || parseUnorderedItem(next) != nil
                    || parseOrderedItem(next) != nil {
                    break
                }
                paragraphLines.append(next)
                index += 1
            }
            blocks.append(.paragraph(text: paragraphLines.joined(separator: "\n")))
        }

        return blocks
    }

    private static func isDivider(_ line: String) -> Bool {
        let stripped = line.replacingOccurrences(of: " ", with: "")
        guard stripped.count >= 3 else { return false }
        return stripped.allSatisfy { $0 == "-" }
            || stripped.allSatisfy { $0 == "*" }
            || stripped.allSatisfy { $0 == "_" }
    }

    private static func parseHeading(_ line: String) -> (level: Int, text: String)? {
        var hashes = 0
        for ch in line {
            if ch == "#" { hashes += 1 } else { break }
        }
        guard hashes >= 1 && hashes <= 6 else { return nil }
        let rest = line.dropFirst(hashes)
        guard rest.first == " " else { return nil }
        let text = rest.trimmingCharacters(in: .whitespaces)
        guard !text.isEmpty else { return nil }
        return (min(hashes, 4), text)
    }

    private static func parseUnorderedItem(_ line: String) -> String? {
        for prefix in ["- ", "* ", "• ", "+ "] {
            if line.hasPrefix(prefix) {
                let content = String(line.dropFirst(prefix.count)).trimmingCharacters(in: .whitespaces)
                if !content.isEmpty { return content }
            }
        }
        return nil
    }

    private static func parseOrderedItem(_ line: String) -> KnowledgeOrderedItem? {
        var digits = ""
        var idx = line.startIndex
        while idx < line.endIndex, line[idx].isNumber {
            digits.append(line[idx])
            idx = line.index(after: idx)
        }
        guard !digits.isEmpty, let num = Int(digits), idx < line.endIndex, line[idx] == "." else {
            return nil
        }
        let afterDot = line.index(after: idx)
        guard afterDot < line.endIndex, line[afterDot] == " " else { return nil }
        let content = String(line[line.index(after: afterDot)...]).trimmingCharacters(in: .whitespaces)
        guard !content.isEmpty else { return nil }
        return KnowledgeOrderedItem(number: num, text: content)
    }

    private static func extractCallout(from lines: [String]) -> (KnowledgeCalloutKind?, [String]) {
        guard let first = lines.first?.trimmingCharacters(in: .whitespaces) else {
            return (nil, lines)
        }
        let upper = first.uppercased()
        let tagMap: [(String, KnowledgeCalloutKind)] = [
            ("[!NOTE]", .note),
            ("[!TIP]", .tip),
            ("[!IMPORTANT]", .important),
            ("[!WARNING]", .warning)
        ]
        for (tag, kind) in tagMap {
            if upper.hasPrefix(tag) {
                let remainder = String(first.dropFirst(tag.count)).trimmingCharacters(in: .whitespaces)
                var rest = Array(lines.dropFirst())
                if !remainder.isEmpty { rest.insert(remainder, at: 0) }
                return (kind, rest)
            }
        }
        let cnPrefixes: [(String, KnowledgeCalloutKind)] = [
            ("提示：", .tip),
            ("注意：", .warning),
            ("重要：", .important),
            ("说明：", .note)
        ]
        for (prefix, kind) in cnPrefixes {
            if first.hasPrefix(prefix) {
                let remainder = String(first.dropFirst(prefix.count)).trimmingCharacters(in: .whitespaces)
                var rest = Array(lines.dropFirst())
                if !remainder.isEmpty { rest.insert(remainder, at: 0) }
                return (kind, rest)
            }
        }
        return (nil, lines)
    }
}
