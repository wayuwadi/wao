import Foundation
#if os(iOS)
import UIKit
#endif

struct ChatEmoji: Decodable, Identifiable {
    let key, label: String
    let daily: Bool?
    let x, y, width, height: Int
    var id: String { key }
    var token: String { "[" + label + "]" }
    private static let tones = [("Mediumlight","中浅"), ("Mediumdark","中深"), ("Medium","中等"), ("Dark","深"), ("Light","浅")]
    private static let standardLabels = Set(items.filter { $0.daily != true }.map(\.label))
    var draftToken: String {
        // Keep plain tokens such as [吃饭] mapped to the original emoji in old drafts.
        if daily == true && Self.standardLabels.contains(label) { return "[\(label)·日常]" }
        guard let tone = Self.tones.first(where: { key.hasPrefix($0.0) }),
              Self.byKey[String(key.dropFirst(tone.0.count))]?.label == label else { return token }
        return "[\(label)·\(tone.1)肤色]"
    }
    var reaction: String { "fs|" + key + "|" + label }

    private final class BundleToken {}
    private struct Manifest: Decodable { let items: [ChatEmoji] }

    static func decodeItems(from data: Data) -> [ChatEmoji] {
        (try? JSONDecoder().decode(Manifest.self, from: data))?.items ?? []
    }

    static let items: [ChatEmoji] = {
        #if SWIFT_PACKAGE
        if let url = Bundle.module.url(forResource: "chat-emoji-index", withExtension: "json"),
           let data = try? Data(contentsOf: url) {
            let decoded = decodeItems(from: data)
            if !decoded.isEmpty { return decoded }
        }
        #endif
        #if os(iOS)
        let candidateBundles = [Bundle.main, Bundle(for: BundleToken.self)]
        for bundle in candidateBundles {
            if let data = NSDataAsset(name: "ChatIndex", bundle: bundle)?.data {
                let decoded = decodeItems(from: data)
                if !decoded.isEmpty { return decoded }
            }
            if let url = bundle.url(forResource: "chat-emoji-index", withExtension: "json"),
               let data = try? Data(contentsOf: url) {
                let decoded = decodeItems(from: data)
                if !decoded.isEmpty { return decoded }
            }
        }
        #endif
        return []
    }()
    static let dailyItems: [ChatEmoji] = items.filter { $0.daily == true }
    static let defaultItems: [ChatEmoji] = items.filter { $0.daily != true }
    static let byKey = Dictionary(uniqueKeysWithValues: items.map { ($0.key, $0) })
    static let byToken = Dictionary(items.map { ($0.draftToken, $0) }, uniquingKeysWith: { first, _ in first })
    static let columns = 7
    private static let defaults = [
        "OK", "THUMBSUP", "BLUSH", "HUSKY", "DULL", "Yes", "WHIMPER",
        "FACEPALM", "LOL", "Get", "WAIL", "FINGERHEART", "FISTBUMP", "JIAYI"
    ]

    static func recent(_ keys: [String]) -> [ChatEmoji] {
        var seen = Set<String>()
        var result: [ChatEmoji] = []
        for key in keys + defaults + items.map(\.key) {
            guard let item = byKey[key], item.daily != true, seen.insert(key).inserted else { continue }
            result.append(item)
            if result.count == columns * 2 { break }
        }
        return result
    }

    private static let pattern = try! NSRegularExpression(pattern: #"\[[^\[\]\r\n]{1,48}\]"#)
    private static let keyPattern = try! NSRegularExpression(pattern: #"data-chat-emoji="([A-Za-z0-9_-]{1,64})""#)

    // Read only known sprite keys. Never render arbitrary HTML received from chat.
    static func parts(_ body: String, rich: String? = nil) -> [(String, ChatEmoji?)] {
        guard body.contains("[") else { return [(body,nil)] }
        let html = rich ?? ""
        let keys = keyPattern.matches(in: html, range: NSRange(html.startIndex..., in: html)).compactMap {
            Range($0.range(at: 1), in: html).flatMap { byKey[String(html[$0])] }
        }
        var cursor = body.startIndex, position = 0
        var result: [(String, ChatEmoji?)] = []
        for match in pattern.matches(in: body, range: NSRange(body.startIndex..., in: body)) {
            guard let range = Range(match.range, in: body) else { continue }
            if TextLinkParser.markdownLink(in: body, startingAt: range.lowerBound) != nil { continue }
            let token = String(body[range])
            guard var item = byToken[token] else { continue }
            if position < keys.count && keys[position].token == token {
                item = keys[position]
                position += 1
            }
            if cursor < range.lowerBound { result.append((String(body[cursor..<range.lowerBound]),nil)) }
            result.append((token, item))
            cursor = range.upperBound
        }
        if cursor < body.endIndex { result.append((String(body[cursor...]),nil)) }
        return result
    }

    static func outgoing(_ body: String) -> (text: String, html: String?) {
        let spans = parts(body)
        guard spans.contains(where: { $0.1 != nil }) else { return (body, nil) }
        func escape(_ value: String) -> String {
            value.replacingOccurrences(of: "&", with: "&amp;")
                .replacingOccurrences(of: "<", with: "&lt;")
                .replacingOccurrences(of: ">", with: "&gt;")
                .replacingOccurrences(of: "\"", with: "&quot;")
                .replacingOccurrences(of: "\n", with: "<br>")
        }
        let plain = spans.map { $0.1?.token ?? $0.0 }.joined()
        let html = "<p>" + spans.map { text, item in
            guard let item else { return escape(text) }
            return "<span data-chat-emoji=\"\(escape(item.key))\" aria-label=\"\(escape(item.label))\">\(escape(item.token))</span>"
        }.joined() + "</p>"
        return (plain, html.utf16.count <= 96000 ? html : nil)
    }
}
