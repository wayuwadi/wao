import Foundation

struct NoteImage: Equatable {
    let key: String
    let alt: String

    // Only accept WAO image identifiers. Never use note text as a request URL.
    private static let source = try! NSRegularExpression(
        pattern: #"\A(?:https://wao\.wayuwa\.cn)?/api/images/([A-Za-z0-9_-]{1,64})/(?:raw|preview)(?:\?[^\s#]*)?\z"#)

    init?(source: String, alt: String?) {
        guard let match = Self.source.firstMatch(in: source, range: NSRange(source.startIndex..., in: source)),
              let range = Range(match.range(at: 1), in: source) else { return nil }
        key = String(source[range])
        self.alt = alt?.trimmed ?? ""
    }
}

struct NoteBody {
    enum Part: Equatable {
        case text(String)
        case image(Int)
    }
    private(set) var parts: [Part] = []
    private(set) var images: [NoteImage] = []
    var summary: String {
        parts.compactMap { if case let .text(text) = $0 { return text }; return nil }.joined(separator: "\n")
    }

    // WAO stores display size and alignment in the optional Markdown title.
    private static let pattern = try! NSRegularExpression(
        pattern: #"(?<!\\)!\[([^\]\r\n]*)\]\(\s*<?([^\s)>]+)>?(?:\s+(?:"[^"\r\n]*"|'[^'\r\n]*'))?\s*\)"#)

    init(_ source: String, document: Note.Content.Node? = nil) {
        var start = source.startIndex
        for match in Self.pattern.matches(in: source, range: NSRange(start..., in: source)) {
            guard let range = Range(match.range, in: source),
                  let alt = Range(match.range(at: 1), in: source),
                  let url = Range(match.range(at: 2), in: source),
                  let image = NoteImage(source: String(source[url]), alt: String(source[alt])) else { continue }
            appendText(source[start..<range.lowerBound])
            appendImage(image)
            start = range.upperBound
        }
        appendText(source[start...])
        // Some older rich documents only have a text projection in Markdown.
        if images.isEmpty, let document {
            for image in document.images { appendImage(image) }
        }
    }

    private mutating func appendText(_ value: Substring) {
        let text = value.trimmingCharacters(in: .newlines)
        if !text.trimmed.isEmpty { parts.append(.text(text)) }
    }

    private mutating func appendImage(_ image: NoteImage) {
        parts.append(.image(images.count))
        images.append(image)
    }
}

extension Note.Content.Node {
    fileprivate var images: [NoteImage] {
        if type == "image", let src = attrs?.src, let image = NoteImage(source: src, alt: attrs?.alt) {
            return [image]
        }
        return content?.flatMap(\.images) ?? []
    }
}

extension Note {
    var renderedBody: NoteBody { NoteBody(text, document: content?.document) }
}
