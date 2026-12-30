import Foundation
import NaturalLanguage

enum LookupLanguage: String, Codable, CaseIterable, Equatable {
    case en = "EN"
    case zh = "ZH"

    var label: String {
        switch self {
        case .en: return "英语"
        case .zh: return "中文"
        }
    }

    static func defaultTarget(for text: String) -> LookupLanguage {
        text.unicodeScalars.contains { scalar in
            (0x3400...0x9FFF).contains(scalar.value)
        } ? .en : .zh
    }
}

enum LookupMode: String, Codable, CaseIterable, Equatable {
    case explain
    case translate

    var title: String {
        switch self {
        case .explain: return "AI 解释"
        case .translate: return "翻译与查词"
        }
    }

    var badge: String {
        switch self {
        case .explain: return "解释"
        case .translate: return "查词"
        }
    }

    static let explainPrompt = "请用中文解释所选内容的含义、用法和语气，附一个简短例子。"
    static let exampleFollowUpPrompt = "请再给 2 个日常或工作中的自然例句，并附中文翻译。"
}

struct LookupQuery: Encodable, Equatable {
    let requestId: String
    let text: String
    let target: LookupLanguage
    let translateOnly: Bool
    let question: String?
    let context: String?
    let refresh: Bool?

    static let maxTextLength = 4000
    static let maxQuestionLength = 500
    static let maxContextLength = 1000

    init(
        requestId: String = UUID().uuidString.lowercased(),
        text: String,
        target: LookupLanguage,
        translateOnly: Bool,
        question: String? = nil,
        context: String? = nil,
        refresh: Bool? = nil
    ) {
        self.requestId = requestId
        self.text = text.trimmed
        self.target = target
        self.translateOnly = translateOnly
        if let q = question?.trimmed, !q.isEmpty {
            self.question = String(q.prefix(Self.maxQuestionLength))
        } else {
            self.question = nil
        }
        if let ctx = context?.trimmed, !ctx.isEmpty {
            self.context = String(ctx.prefix(Self.maxContextLength))
        } else {
            self.context = nil
        }
        self.refresh = refresh
    }

    static func explain(
        text: String,
        context: String? = nil,
        requestId: String = UUID().uuidString.lowercased(),
        refresh: Bool? = nil
    ) -> LookupQuery {
        LookupQuery(
            requestId: requestId,
            text: text,
            target: .defaultTarget(for: text),
            translateOnly: true,
            question: LookupMode.explainPrompt,
            context: context,
            refresh: refresh
        )
    }

    static func translate(
        text: String,
        target: LookupLanguage? = nil,
        translateOnly: Bool = false,
        requestId: String = UUID().uuidString.lowercased(),
        refresh: Bool? = nil
    ) -> LookupQuery {
        LookupQuery(
            requestId: requestId,
            text: text,
            target: target ?? .defaultTarget(for: text),
            translateOnly: translateOnly,
            question: nil,
            context: nil,
            refresh: refresh
        )
    }

    static func followUp(
        text: String,
        question: String,
        context: String? = nil,
        target: LookupLanguage? = nil,
        requestId: String = UUID().uuidString.lowercased()
    ) -> LookupQuery {
        LookupQuery(
            requestId: requestId,
            text: text,
            target: target ?? .defaultTarget(for: text),
            translateOnly: true,
            question: question,
            context: context,
            refresh: nil
        )
    }
}

struct WordbookEntry: Codable, Equatable, Identifiable {
    let id: String
    let term: String
    let meaning: String
    let hits: Int
    let revision: Int64
    let mastered: Bool
    let firstSeen: String?
    let lastSeen: String?

    init(
        id: String,
        term: String,
        meaning: String,
        hits: Int,
        revision: Int64,
        mastered: Bool,
        firstSeen: String? = nil,
        lastSeen: String? = nil
    ) {
        self.id = id
        self.term = term
        self.meaning = meaning
        self.hits = hits
        self.revision = revision
        self.mastered = mastered
        self.firstSeen = firstSeen
        self.lastSeen = lastSeen
    }
}

struct LookupResult: Codable, Equatable {
    let answer: String
    let word: WordbookEntry?
    let pending: Bool
    let ipa: String?

    init(answer: String, word: WordbookEntry? = nil, pending: Bool = false, ipa: String? = nil) {
        self.answer = answer
        self.word = word
        self.pending = pending
        self.ipa = ipa
    }
}

struct ParsedLookupDefinition: Equatable {
    let ipa: String?
    let partOfSpeech: String?
    let meaning: String
    let explain: String
    let example: String

    var hasStructuredFields: Bool {
        ipa != nil || partOfSpeech != nil || !explain.isEmpty || !example.isEmpty
    }
}

enum LookupDefinitionParser {
    private static let ipaAlphaPattern = try! NSRegularExpression(
        pattern: #"[a-zA-Zɑ-ʒˈˌːɪʊəɛæʌɔʃθðŋɹɫɝɚ]"#
    )
    private static let ipaLinePattern = try! NSRegularExpression(
        pattern: #"^音标[：:]\s*(.+)$"#,
        options: [.caseInsensitive]
    )
    private static let explainLinePattern = try! NSRegularExpression(
        pattern: #"^(?:解释|说明)[：:]\s*(.+)$"#
    )
    private static let exampleLinePattern = try! NSRegularExpression(
        pattern: #"^(?:常用)?搭配[：:].+$"#
    )
    private static let partOfSpeechPattern = try! NSRegularExpression(
        pattern: #"^(?:adj|adv|n|v|vt|vi|prep|conj|pron|det|interj|num|phr)\.(?=\s|[\u3400-\u9fff])"#,
        options: [.caseInsensitive]
    )
    private static let inlineExamplePattern = try! NSRegularExpression(
        pattern: #"(?:常用)?搭配[：:]"#
    )
    private static let shortEnglishPattern = try! NSRegularExpression(
        pattern: #"^[a-zA-Z]+(?:[-’' \t]+[a-zA-Z]+)*$"#
    )

    static func normalizeIpa(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let stripped = raw.trimmed.trimmingCharacters(in: CharacterSet(charactersIn: "/[]")).trimmed
        guard !stripped.isEmpty, stripped.count <= 160 else { return nil }
        let range = NSRange(stripped.startIndex..., in: stripped)
        guard ipaAlphaPattern.firstMatch(in: stripped, range: range) != nil else { return nil }
        return "/" + stripped + "/"
    }

    static func isShortEnglish(_ text: String) -> Bool {
        let trimmed = text.trimmed
        guard !trimmed.isEmpty, trimmed.count <= 160 else { return false }
        let range = NSRange(trimmed.startIndex..., in: trimmed)
        guard shortEnglishPattern.firstMatch(in: trimmed, range: range) != nil else { return false }
        return trimmed.split(whereSeparator: \.isWhitespace).count <= 8
    }

    static func parse(_ text: String) -> ParsedLookupDefinition {
        var ipa: String?
        var meaningLines: [String] = []
        var explainLines: [String] = []
        var exampleLines: [String] = []

        let normalized = text.replacingOccurrences(of: "\r\n", with: "\n")
        for rawLine in normalized.components(separatedBy: "\n") {
            let line = rawLine.trimmed
            guard !line.isEmpty else { continue }
            let range = NSRange(line.startIndex..., in: line)

            if let match = ipaLinePattern.firstMatch(in: line, range: range),
               let valueRange = Range(match.range(at: 1), in: line) {
                if let clean = normalizeIpa(String(line[valueRange])) {
                    ipa = clean
                }
                continue
            }

            if let match = explainLinePattern.firstMatch(in: line, range: range),
               let valueRange = Range(match.range(at: 1), in: line) {
                let value = String(line[valueRange]).trimmed
                if !value.isEmpty { explainLines.append(value) }
                continue
            }

            if exampleLinePattern.firstMatch(in: line, range: range) != nil {
                exampleLines.append(line)
                continue
            }

            meaningLines.append(line)
        }

        let combined = meaningLines.joined(separator: "\n").trimmed
        var partOfSpeech: String?
        var body = combined
        if !combined.isEmpty {
            let range = NSRange(combined.startIndex..., in: combined)
            if let match = partOfSpeechPattern.firstMatch(in: combined, range: range),
               let posRange = Range(match.range, in: combined) {
                partOfSpeech = String(combined[posRange])
                body = String(combined[posRange.upperBound...]).trimmingCharacters(in: .whitespaces)
            }
        }

        var meaning = body
        if !body.isEmpty {
            let range = NSRange(body.startIndex..., in: body)
            if let match = inlineExamplePattern.firstMatch(in: body, range: range),
               let exRange = Range(match.range, in: body),
               exRange.lowerBound > body.startIndex {
                meaning = String(body[..<exRange.lowerBound]).trimmed
                exampleLines.insert(String(body[exRange.lowerBound...]).trimmed, at: 0)
            }
        }

        return ParsedLookupDefinition(
            ipa: ipa,
            partOfSpeech: partOfSpeech,
            meaning: meaning,
            explain: explainLines.joined(separator: " ").trimmed,
            example: exampleLines.joined(separator: "\n").trimmed
        )
    }
}

struct LocalLookupHistoryItem: Codable, Equatable, Identifiable {
    let id: String
    let text: String
    let mode: LookupMode
    let target: LookupLanguage
    let answer: String
    let ipa: String?
    let context: String?
    let createdAt: Date

    init(
        id: String = UUID().uuidString.lowercased(),
        text: String,
        mode: LookupMode,
        target: LookupLanguage,
        answer: String,
        ipa: String? = nil,
        context: String? = nil,
        createdAt: Date = .now
    ) {
        self.id = id
        self.text = text.trimmed
        self.mode = mode
        self.target = target
        self.answer = answer.trimmed
        self.ipa = ipa
        self.context = context?.trimmed
        self.createdAt = createdAt
    }

    static func upsert(
        _ item: LocalLookupHistoryItem,
        into list: [LocalLookupHistoryItem],
        limit: Int = DraftStore.maxLookupHistoryCount
    ) -> [LocalLookupHistoryItem] {
        guard !item.text.isEmpty, !item.answer.isEmpty else { return list }
        let normalizedKey = item.text.lowercased()
        var updated = list.filter {
            !($0.text.lowercased() == normalizedKey && $0.mode == item.mode)
        }
        updated.insert(item, at: 0)
        if updated.count > limit {
            updated = Array(updated.prefix(limit))
        }
        return updated
    }
}

enum LookupCandidateExtractor {
    static let shortMessageThreshold = 40

    private static let urlPattern = try! NSRegularExpression(
        pattern: #"https?://\S+"#,
        options: [.caseInsensitive]
    )
    private static let quotedPattern = try! NSRegularExpression(
        pattern: #"(?:「([^「」\n]{2,18})」|『([^『』\n]{2,18})』|“([^“”\n]{2,18})”|`([^`\n]{2,32})`)"#
    )
    private static let englishPattern = try! NSRegularExpression(
        pattern: #"\b[A-Za-z][A-Za-z0-9_./-]{1,31}\b"#
    )
    private static let cjkOnlyPattern = try! NSRegularExpression(
        pattern: #"^[\u4e00-\u9fff]{2,8}$"#
    )

    private static let englishStopWords: Set<String> = [
        "the", "and", "for", "with", "that", "this", "from", "have", "has", "had",
        "are", "was", "were", "been", "being", "not", "but", "you", "your", "our",
        "they", "them", "their", "its", "can", "will", "would", "should", "could",
        "about", "into", "over", "after", "before", "under", "again", "then", "than",
        "when", "where", "what", "which", "who", "how", "why", "all", "any", "both",
        "each", "more", "most", "other", "some", "such", "only", "own", "same", "too",
        "very", "just", "also", "here", "there", "now", "well", "ok", "yes", "no"
    ]

    private static let chineseStopWords: Set<String> = [
        "我们", "你们", "他们", "她们", "它们", "自己", "大家", "可以", "能够", "应该",
        "需要", "已经", "正在", "就是", "不是", "没有", "因为", "所以", "如果", "但是",
        "然后", "不过", "虽然", "还是", "或者", "以及", "而且", "这个", "那个", "这些",
        "那些", "这里", "那里", "一下", "一个", "一些", "一点", "一起", "一直", "一样",
        "觉得", "感觉", "知道", "认为", "希望", "看看", "今天", "明天", "昨天", "现在",
        "时候", "问题", "事情", "东西", "地方", "方面", "情况", "部分", "可能", "大概"
    ]

    static func isShortSingleLineMessage(_ text: String) -> Bool {
        let trimmed = text.trimmed
        guard !trimmed.isEmpty else { return false }
        return trimmed.count <= shortMessageThreshold && !trimmed.contains(where: \.isNewline)
    }

    static func extractCandidates(from rawText: String, maxCount: Int = 12) -> [String] {
        let trimmed = rawText.trimmed
        guard !trimmed.isEmpty, maxCount > 0 else { return [] }

        // Strip URLs before scanning tokens so host/query fragments don't pollute candidates.
        let cleanRange = NSRange(trimmed.startIndex..., in: trimmed)
        let stripped = urlPattern.stringByReplacingMatches(in: trimmed, range: cleanRange, withTemplate: " ")

        var results: [String] = []
        var seen = Set<String>()

        func appendCandidate(_ raw: String) {
            let value = raw.trimmed.trimmingCharacters(in: CharacterSet(charactersIn: ".,;:!?/\\()[]{}"))
            guard value.count >= 2, value.count <= 32 else { return }
            let key = value.lowercased()
            guard !englishStopWords.contains(key), !chineseStopWords.contains(value) else { return }
            guard seen.insert(key).inserted else { return }
            results.append(value)
        }

        let strippedRange = NSRange(stripped.startIndex..., in: stripped)

        // 1. Quoted / backtick-highlighted terms first.
        for match in quotedPattern.matches(in: stripped, range: strippedRange) {
            for group in 1...4 {
                let r = match.range(at: group)
                if r.location != NSNotFound, let swiftRange = Range(r, in: stripped) {
                    appendCandidate(String(stripped[swiftRange]))
                }
            }
        }

        // 2. English words / technical acronyms / compound identifiers.
        for match in englishPattern.matches(in: stripped, range: strippedRange) {
            guard let swiftRange = Range(match.range, in: stripped) else { continue }
            let token = String(stripped[swiftRange])
            if token.allSatisfy(\.isNumber) { continue }
            appendCandidate(token)
        }

        // 3. Chinese multi-char terms via NLTokenizer.
        let tokenizer = NLTokenizer(unit: .word)
        tokenizer.string = stripped
        tokenizer.enumerateTokens(in: stripped.startIndex..<stripped.endIndex) { range, _ in
            if results.count >= maxCount { return false }
            let token = String(stripped[range]).trimmed
            let nsRange = NSRange(token.startIndex..., in: token)
            if cjkOnlyPattern.firstMatch(in: token, range: nsRange) != nil {
                appendCandidate(token)
            }
            return results.count < maxCount
        }

        return Array(results.prefix(maxCount))
    }
}

struct AiLookupInitialInput: Identifiable, Equatable {
    let id: UUID
    let text: String
    let context: String?
    let autoRun: Bool
    let candidates: [String]
    let initialMode: LookupMode

    init(
        id: UUID = UUID(),
        text: String = "",
        context: String? = nil,
        autoRun: Bool = false,
        candidates: [String] = [],
        initialMode: LookupMode = .explain
    ) {
        self.id = id
        self.text = text
        self.context = context
        self.autoRun = autoRun
        self.candidates = candidates
        self.initialMode = initialMode
    }

    static func fromChatMessage(_ body: String) -> AiLookupInitialInput {
        let clean = body.trimmed
        if LookupCandidateExtractor.isShortSingleLineMessage(clean) {
            return AiLookupInitialInput(
                text: clean,
                context: nil,
                autoRun: true,
                candidates: [],
                initialMode: .explain
            )
        }
        let ctx = String(clean.prefix(LookupQuery.maxContextLength))
        let candidates = LookupCandidateExtractor.extractCandidates(from: clean)
        return AiLookupInitialInput(
            text: "",
            context: ctx,
            autoRun: false,
            candidates: candidates,
            initialMode: .explain
        )
    }
}

/// Pure presentation state for the inline lookup card directly beneath the search box.
enum AiLookupInlineCardDisplay: Equatable {
    case hidden
    case loading(term: String)
    case error(message: String)
    case collapsed(term: String, preview: String)
    case expanded(term: String, result: LookupResult)

    static func resolve(
        queryText: String,
        activeTerm: String,
        busy: Bool,
        error: String?,
        result: LookupResult?,
        isCollapsed: Bool
    ) -> AiLookupInlineCardDisplay {
        let cleanQuery = queryText.trimmed
        if cleanQuery.isEmpty && !busy && error == nil && result == nil {
            return .hidden
        }
        let term = activeTerm.trimmed.isEmpty ? cleanQuery : activeTerm.trimmed
        if busy && result == nil {
            return .loading(term: term)
        }
        if let error, !error.trimmed.isEmpty, result == nil {
            return .error(message: error)
        }
        guard let result else {
            return .hidden
        }
        if isCollapsed {
            let parsed = LookupDefinitionParser.parse(result.answer)
            let rawPreview = (parsed.meaning.isEmpty ? result.answer : parsed.meaning)
                .replacingOccurrences(of: "\n", with: " ")
                .trimmed
            let preview = rawPreview.count > 42 ? String(rawPreview.prefix(42)) + "…" : rawPreview
            return .collapsed(term: term, preview: preview)
        }
        return .expanded(term: term, result: result)
    }
}
