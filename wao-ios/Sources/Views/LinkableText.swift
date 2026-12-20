import SwiftUI
#if os(iOS)
import UIKit
#endif

enum LinkTextTone {
    case standard
    case outgoingBubble

    var color: Color {
        #if os(iOS)
        switch self {
        case .standard:
            return Color(uiColor: UIColor { traits in
                traits.userInterfaceStyle == .dark
                    ? UIColor(red: 138/255, green: 162/255, blue: 1, alpha: 1)     // #8AA2FF
                    : UIColor(red: 43/255, green: 68/255, blue: 204/255, alpha: 1) // #2B44CC
            })
        case .outgoingBubble:
            return Color(uiColor: UIColor { traits in
                traits.userInterfaceStyle == .dark
                    ? UIColor(red: 158/255, green: 180/255, blue: 1, alpha: 1)     // #9EB4FF
                    : UIColor(red: 31/255, green: 52/255, blue: 184/255, alpha: 1) // #1F34B8
            })
        }
        #else
        switch self {
        case .standard:
            return Color(red: 43/255, green: 68/255, blue: 204/255)
        case .outgoingBubble:
            return Color(red: 31/255, green: 52/255, blue: 184/255)
        }
        #endif
    }
}

extension TextLinkParser {
    static func styledAttributedString(
        from segments: [TextLinkSegment],
        linksEnabled: Bool,
        tone: LinkTextTone
    ) -> AttributedString {
        var result = AttributedString()
        for segment in segments {
            switch segment {
            case .text(let value):
                result.append(AttributedString(value))
            case .link(let display, let url):
                var run = AttributedString(display)
                run.foregroundColor = tone.color
                run.underlineStyle = .single
                if linksEnabled {
                    run.link = url
                }
                result.append(run)
            }
        }
        return result
    }
}

struct LinkableText: View {
    private let text: String
    private let richBody: String?
    private let parseMarkdown: Bool
    private let allowMailto: Bool
    private let linksEnabled: Bool
    private let tone: LinkTextTone

    init(
        _ text: String,
        richBody: String? = nil,
        parseMarkdown: Bool = true,
        allowMailto: Bool = true,
        linksEnabled: Bool = true,
        tone: LinkTextTone = .standard
    ) {
        self.text = text
        self.richBody = richBody
        self.parseMarkdown = parseMarkdown
        self.allowMailto = allowMailto
        self.linksEnabled = linksEnabled
        self.tone = tone
    }

    var body: some View {
        let segments = TextLinkParser.segments(
            from: text,
            richBody: richBody,
            parseMarkdown: parseMarkdown,
            allowMailto: allowMailto
        )
        let styled = TextLinkParser.styledAttributedString(
            from: segments,
            linksEnabled: linksEnabled,
            tone: tone
        )
        Text(styled)
            .tint(tone.color)
            .environment(\.openURL, OpenURLAction { url in
                guard linksEnabled, TextLinkParser.isSafeOpenableURL(url, allowMailto: allowMailto) else {
                    return .discarded
                }
                return .systemAction
            })
    }
}

struct LinkableMessageText: View {
    let bodyText: String
    let richBody: String?
    let linksEnabled: Bool
    let tone: LinkTextTone

    init(
        body: String,
        richBody: String? = nil,
        linksEnabled: Bool = true,
        tone: LinkTextTone = .standard
    ) {
        self.bodyText = body
        self.richBody = richBody
        self.linksEnabled = linksEnabled
        self.tone = tone
    }

    var body: some View {
        let hasEmoji = ChatEmoji.parts(bodyText, rich: richBody).contains { $0.1?.image != nil }
        let base = ChatEmoji.message(bodyText, rich: richBody, linksEnabled: linksEnabled, tone: tone)
            .tint(tone.color)
            .environment(\.openURL, OpenURLAction { url in
                guard linksEnabled, TextLinkParser.isSafeOpenableURL(url, allowMailto: true) else {
                    return .discarded
                }
                return .systemAction
            })
        if hasEmoji {
            base.accessibilityLabel(bodyText)
        } else {
            base
        }
    }
}

struct DetectedLinksStrip: View {
    let texts: [String]

    var body: some View {
        let links = TextLinkParser.extractLinks(from: texts)
        if !links.isEmpty {
            Divider().opacity(0.45)
            VStack(alignment: .leading, spacing: 6) {
                ForEach(links) { item in
                    Link(destination: item.url) {
                        HStack(spacing: 6) {
                            Image(systemName: "link")
                            Text(item.compactLabel)
                                .lineLimit(1)
                            Image(systemName: "arrow.up.right")
                                .font(.caption2)
                        }
                        .font(.caption.weight(.medium))
                        .foregroundStyle(LinkTextTone.standard.color)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(LinkTextTone.standard.color.opacity(0.09), in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
            .environment(\.openURL, OpenURLAction { url in
                TextLinkParser.isSafeOpenableURL(url, allowMailto: true) ? .systemAction : .discarded
            })
        }
    }
}

struct DetectedLinksFormRows: View {
    let texts: [String]

    var body: some View {
        let links = TextLinkParser.extractLinks(from: texts)
        ForEach(links) { item in
            Link(destination: item.url) {
                HStack(spacing: 8) {
                    Image(systemName: "link")
                    Text(item.compactLabel)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Image(systemName: "arrow.up.right")
                        .font(.caption2)
                }
                .foregroundStyle(LinkTextTone.standard.color)
            }
            .environment(\.openURL, OpenURLAction { url in
                TextLinkParser.isSafeOpenableURL(url, allowMailto: true) ? .systemAction : .discarded
            })
        }
    }
}
