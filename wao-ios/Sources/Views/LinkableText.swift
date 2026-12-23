import SwiftUI
#if os(iOS)
import UIKit
#endif

enum LinkTextTone: Equatable {
    case standard
    case outgoingBubble

    #if os(iOS)
    var uiColor: UIColor {
        switch self {
        case .standard:
            return UIColor { traits in
                traits.userInterfaceStyle == .dark
                    ? UIColor(red: 138/255, green: 162/255, blue: 1, alpha: 1)
                    : UIColor(red: 43/255, green: 68/255, blue: 204/255, alpha: 1)
            }
        case .outgoingBubble:
            return UIColor { traits in
                traits.userInterfaceStyle == .dark
                    ? UIColor(red: 158/255, green: 180/255, blue: 1, alpha: 1)
                    : UIColor(red: 31/255, green: 52/255, blue: 184/255, alpha: 1)
            }
        }
    }

    var badgeBackgroundColor: UIColor {
        switch self {
        case .standard:
            return UIColor(red: 67/255, green: 88/255, blue: 214/255, alpha: 0.10)
        case .outgoingBubble:
            return UIColor(white: 1, alpha: 0.90)
        }
    }

    var badgeBorderColor: UIColor {
        switch self {
        case .standard:
            return UIColor(red: 67/255, green: 88/255, blue: 214/255, alpha: 0.28)
        case .outgoingBubble:
            return UIColor(red: 67/255, green: 88/255, blue: 214/255, alpha: 0.34)
        }
    }

    var badgeForegroundColor: UIColor {
        switch self {
        case .standard:
            return UIColor(red: 43/255, green: 68/255, blue: 204/255, alpha: 1)
        case .outgoingBubble:
            return UIColor(red: 31/255, green: 52/255, blue: 184/255, alpha: 1)
        }
    }

    var cacheKey: String {
        switch self {
        case .standard: return "std"
        case .outgoingBubble: return "out"
        }
    }
    #endif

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
                var run = AttributedString(value)
                let mentions = ChatRichMedia.mentionRanges(in: value)
                for range in mentions {
                    if let attrRange = Range(range, in: run) {
                        run[attrRange].foregroundColor = tone.color
                        run[attrRange].font = .body.weight(.medium)
                    }
                }
                result.append(run)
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

#if os(iOS)
private extension NSAttributedString.Key {
    static let waoChatAttachmentIdx = NSAttributedString.Key("cn.wayuwa.wao.chatAttachmentIdx")
    static let waoChatAttachmentNumber = NSAttributedString.Key("cn.wayuwa.wao.chatAttachmentNumber")
    static let waoChatAttachmentLabel = NSAttributedString.Key("cn.wayuwa.wao.chatAttachmentLabel")
    static let waoChatLinkURL = NSAttributedString.Key("cn.wayuwa.wao.chatLinkURL")
}

private enum ChatInlineBadgeRenderer {
    private static let cache = NSCache<NSString, UIImage>()

    static func image(
        number: Int,
        tone: LinkTextTone,
        bodyFont: UIFont,
        scale: CGFloat,
        trailingTight: Bool = false
    ) -> UIImage {
        let roundedPoint = Int((bodyFont.pointSize * 10).rounded())
        let roundedScale = Int((max(scale, 2) * 10).rounded())
        let tightKey = trailingTight ? "t" : "n"
        let key = "\(number)-\(tone.cacheKey)-\(roundedPoint)-\(roundedScale)-\(tightKey)" as NSString
        if let cached = cache.object(forKey: key) {
            return cached
        }

        let fontSize = max(11, (bodyFont.pointSize * 0.72).rounded())
        let badgeFont = UIFont.monospacedDigitSystemFont(ofSize: fontSize, weight: .semibold)
        let labelText = "#\(number)"
        let textAttrs: [NSAttributedString.Key: Any] = [
            .font: badgeFont,
            .foregroundColor: tone.badgeForegroundColor
        ]
        let textSize = (labelText as NSString).size(withAttributes: textAttrs)

        let symbolConfig = UIImage.SymbolConfiguration(pointSize: max(9.5, (bodyFont.pointSize * 0.62).rounded()), weight: .semibold)
        let iconImage = UIImage(systemName: "photo", withConfiguration: symbolConfig)?
            .withTintColor(tone.badgeForegroundColor, renderingMode: .alwaysOriginal)
        let iconSize = iconImage?.size ?? .zero

        let horizontalPad: CGFloat = 5
        let iconTextGap: CGFloat = iconImage == nil ? 0 : 2
        let leftMargin: CGFloat = 1
        let rightMargin: CGFloat = trailingTight ? 0 : 1
        let pillHeight = max(18, ceil(bodyFont.pointSize * 1.15))
        let pillWidth = ceil(horizontalPad + iconSize.width + iconTextGap + textSize.width + horizontalPad)
        let canvasSize = CGSize(width: pillWidth + leftMargin + rightMargin, height: pillHeight)

        let format = UIGraphicsImageRendererFormat()
        format.scale = max(scale, 2)
        format.opaque = false

        let rendered = UIGraphicsImageRenderer(size: canvasSize, format: format).image { ctx in
            let borderWidth: CGFloat = 0.75
            let pillRect = CGRect(
                x: leftMargin + borderWidth / 2,
                y: borderWidth / 2,
                width: pillWidth - borderWidth,
                height: pillHeight - borderWidth
            )
            let path = UIBezierPath(roundedRect: pillRect, cornerRadius: pillRect.height / 2)
            tone.badgeBackgroundColor.setFill()
            path.fill()
            tone.badgeBorderColor.setStroke()
            path.lineWidth = borderWidth
            path.stroke()

            let contentX = leftMargin + horizontalPad
            if let iconImage {
                let iconY = (pillHeight - iconSize.height) / 2
                iconImage.draw(in: CGRect(origin: CGPoint(x: contentX, y: iconY), size: iconSize))
            }
            let textOrigin = CGPoint(
                x: contentX + iconSize.width + iconTextGap,
                y: (pillHeight - textSize.height) / 2
            )
            (labelText as NSString).draw(at: textOrigin, withAttributes: textAttrs)
        }
        cache.setObject(rendered, forKey: key)
        return rendered
    }
}

struct ChatRichParagraphSegmentView: View {
    let seq: Int
    let tokens: [ChatRichInlineToken]
    let linksEnabled: Bool
    let tone: LinkTextTone
    var selectable: Bool = false
    let onOpenAttachment: (Int) -> Void
    @Environment(\.openURL) private var openURL

    var body: some View {
        ChatRichParagraphTextView(
            seq: seq,
            tokens: tokens,
            linksEnabled: linksEnabled,
            tone: tone,
            selectable: selectable,
            onOpenAttachment: onOpenAttachment,
            onOpenURL: { url in
                guard linksEnabled, TextLinkParser.isSafeOpenableURL(url, allowMailto: true) else { return }
                openURL(url)
            }
        )
    }
}

struct ChatRichParagraphTextView: UIViewRepresentable {
    let seq: Int
    let tokens: [ChatRichInlineToken]
    let linksEnabled: Bool
    let tone: LinkTextTone
    var selectable: Bool = false
    let onOpenAttachment: (Int) -> Void
    let onOpenURL: (URL) -> Void

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.displayScale) private var displayScale

    struct RenderSignature: Equatable {
        let seq: Int
        let tone: LinkTextTone
        let dynamicTypeSize: DynamicTypeSize
        let scaleTenX: Int
        let tokens: [ChatRichInlineToken]
    }

    final class Coordinator {
        var lastSignature: RenderSignature?
    }

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIView(context: Context) -> RichParagraphContainerView {
        RichParagraphContainerView()
    }

    func updateUIView(_ uiView: RichParagraphContainerView, context: Context) {
        uiView.seq = seq
        uiView.linksEnabled = linksEnabled
        uiView.textView.isSelectable = selectable
        uiView.textView.isUserInteractionEnabled = selectable
        uiView.onOpenAttachment = onOpenAttachment
        uiView.onOpenURL = onOpenURL

        let traits = uiView.traitCollection
        let bodyFont = UIFont.preferredFont(forTextStyle: .body, compatibleWith: traits)
        let scale = max(displayScale, traits.displayScale, 2)
        let signature = RenderSignature(
            seq: seq,
            tone: tone,
            dynamicTypeSize: dynamicTypeSize,
            scaleTenX: Int((scale * 10).rounded()),
            tokens: tokens
        )
        if context.coordinator.lastSignature != signature {
            context.coordinator.lastSignature = signature
            uiView.apply(attributedText: buildAttributedString(bodyFont: bodyFont, scale: scale))
        } else {
            uiView.syncOverlayInteractivity()
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: RichParagraphContainerView, context: Context) -> CGSize? {
        let targetWidth: CGFloat
        if let proposed = proposal.width, proposed.isFinite {
            targetWidth = proposed <= 0 ? 1 : proposed
        } else {
            targetWidth = 10_000
        }
        return uiView.measureSize(maxWidth: targetWidth)
    }

    private func buildAttributedString(bodyFont: UIFont, scale: CGFloat) -> NSAttributedString {
        let paragraphStyle = NSMutableParagraphStyle()
        paragraphStyle.lineSpacing = 3
        paragraphStyle.lineBreakMode = .byWordWrapping

        let baseAttrs: [NSAttributedString.Key: Any] = [
            .font: bodyFont,
            .foregroundColor: UIColor.label,
            .paragraphStyle: paragraphStyle
        ]
        let mediumFont = UIFont.systemFont(ofSize: bodyFont.pointSize, weight: .medium)
        let result = NSMutableAttributedString()

        func appendPlainTextWithMentions(_ text: String) {
            guard !text.isEmpty else { return }
            let chunk = NSMutableAttributedString(string: text, attributes: baseAttrs)
            for range in ChatRichMedia.mentionRanges(in: text) {
                let nsRange = NSRange(range, in: text)
                chunk.addAttributes([
                    .foregroundColor: tone.uiColor,
                    .font: mediumFont
                ], range: nsRange)
            }
            result.append(chunk)
        }

        func appendEmoji(key: String, fallback: String) {
            if let emoji = ChatEmoji.byKey[key], let image = emoji.image {
                let attachment = NSTextAttachment()
                attachment.image = image
                let side = min(22, bodyFont.pointSize + 3)
                attachment.bounds = CGRect(x: 0, y: (bodyFont.capHeight - side) / 2, width: side, height: side)
                let attr = NSMutableAttributedString(attachment: attachment)
                attr.addAttributes(baseAttrs, range: NSRange(location: 0, length: attr.length))
                result.append(attr)
            } else {
                appendPlainTextWithMentions(fallback)
            }
        }

        func appendLink(display: String, url: URL) {
            let linkAttrs: [NSAttributedString.Key: Any] = [
                .font: bodyFont,
                .foregroundColor: tone.uiColor,
                .underlineStyle: NSUnderlineStyle.single.rawValue,
                .paragraphStyle: paragraphStyle,
                .waoChatLinkURL: url
            ]
            result.append(NSAttributedString(string: display, attributes: linkAttrs))
        }

        for index in tokens.indices {
            let token = tokens[index]
            switch token {
            case .text(let value):
                let linkSegments = TextLinkParser.segments(from: value, parseMarkdown: false, allowMailto: true)
                for seg in linkSegments {
                    switch seg {
                    case .text(let plain):
                        let emojiParts = ChatEmoji.parts(plain)
                        for part in emojiParts {
                            if let emoji = part.1 {
                                appendEmoji(key: emoji.key, fallback: part.0)
                            } else {
                                appendPlainTextWithMentions(part.0)
                            }
                        }
                    case .link(let display, let url):
                        appendLink(display: display, url: url)
                    }
                }
            case .emoji(let key, _, let fallback):
                appendEmoji(key: key, fallback: fallback)
            case .link(let display, let url):
                appendLink(display: display, url: url)
            case .imageBadge(let idx, let number, let fileName):
                let followedByCJKPunct: Bool = {
                    guard index + 1 < tokens.count,
                          case .text(let next) = tokens[index + 1],
                          let first = next.first else {
                        return false
                    }
                    return ChatRichMedia.cjkClosingPunctuation.contains(first)
                }()
                let badgeImage = ChatInlineBadgeRenderer.image(
                    number: number,
                    tone: tone,
                    bodyFont: bodyFont,
                    scale: scale,
                    trailingTight: followedByCJKPunct
                )
                let attachment = NSTextAttachment()
                attachment.image = badgeImage
                let yOffset = (bodyFont.capHeight - badgeImage.size.height) / 2
                attachment.bounds = CGRect(origin: CGPoint(x: 0, y: yOffset), size: badgeImage.size)
                let attr = NSMutableAttributedString(attachment: attachment)
                var badgeAttrs: [NSAttributedString.Key: Any] = [
                    .font: bodyFont,
                    .paragraphStyle: paragraphStyle,
                    .waoChatAttachmentIdx: idx,
                    .waoChatAttachmentNumber: number,
                    .waoChatAttachmentLabel: fileName
                ]
                if followedByCJKPunct {
                    badgeAttrs[.kern] = -2.0
                }
                attr.addAttributes(badgeAttrs, range: NSRange(location: 0, length: attr.length))
                result.append(attr)
            }
        }
        return result
    }
}

final class RichParagraphTextView: UITextView {
    override init(frame: CGRect, textContainer: NSTextContainer?) {
        super.init(frame: frame, textContainer: textContainer)
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
    }

    static func makeTextKit1() -> RichParagraphTextView {
        let textStorage = NSTextStorage()
        let layoutManager = NSLayoutManager()
        textStorage.addLayoutManager(layoutManager)
        let textContainer = NSTextContainer(size: .zero)
        textContainer.lineFragmentPadding = 0
        layoutManager.addTextContainer(textContainer)
        return RichParagraphTextView(frame: .zero, textContainer: textContainer)
    }
}

/// Hosts a non-scrolling TextKit 1 UITextView alongside real transparent UIButton overlays
/// for inline [#N] badges and URL links so touch, VoiceOver, and XCUITest all work natively
/// without fighting UITextView's private accessibility bridge or BubbleLongPressTrigger.
final class RichParagraphContainerView: UIView {
    let textView: RichParagraphTextView
    var seq: Int = 0
    var linksEnabled: Bool = true
    var contentRevision: Int = 0
    var onOpenAttachment: ((Int) -> Void)?
    var onOpenURL: ((URL) -> Void)?

    private var overlayButtons: [UIButton] = []
    private var lastLayoutSize: CGSize = .zero
    private var lastLayoutRevision: Int = -1

    override init(frame: CGRect) {
        textView = RichParagraphTextView.makeTextKit1()
        super.init(frame: frame)
        backgroundColor = .clear
        textView.backgroundColor = .clear
        textView.isEditable = false
        textView.isScrollEnabled = false
        textView.isSelectable = false
        textView.isUserInteractionEnabled = false
        textView.textContainerInset = .zero
        textView.textContainer.lineFragmentPadding = 0
        textView.textContainer.lineBreakMode = .byWordWrapping
        textView.isAccessibilityElement = true
        textView.accessibilityTraits = .staticText
        addSubview(textView)
        isAccessibilityElement = false
        setContentHuggingPriority(.required, for: .horizontal)
        setContentCompressionResistancePriority(.required, for: .vertical)
    }

    required init?(coder: NSCoder) {
        textView = RichParagraphTextView.makeTextKit1()
        super.init(coder: coder)
    }

    func apply(attributedText: NSAttributedString) {
        textView.attributedText = attributedText
        textView.accessibilityLabel = readableSummary(for: attributedText)
        contentRevision &+= 1
        invalidateIntrinsicContentSize()
        setNeedsLayout()
    }

    func syncOverlayInteractivity() {
        for button in overlayButtons {
            button.isEnabled = linksEnabled
            button.isUserInteractionEnabled = linksEnabled
        }
    }

    func measureSize(maxWidth: CGFloat) -> CGSize {
        guard let attributed = textView.attributedText, attributed.length > 0 else { return .zero }
        let targetWidth = max(maxWidth, 1)
        textView.textContainer.size = CGSize(width: targetWidth, height: .greatestFiniteMagnitude)
        textView.layoutManager.ensureLayout(for: textView.textContainer)
        let used = textView.layoutManager.usedRect(for: textView.textContainer)
        let measuredWidth: CGFloat
        if maxWidth >= 10_000 || maxWidth <= 1 {
            measuredWidth = ceil(used.width) + 1
        } else {
            measuredWidth = min(ceil(used.width) + 1, maxWidth)
        }
        let measuredHeight = ceil(used.height) + 1
        if bounds.width > 0 {
            textView.textContainer.size = CGSize(width: bounds.width, height: .greatestFiniteMagnitude)
            textView.layoutManager.ensureLayout(for: textView.textContainer)
        }
        return CGSize(width: measuredWidth, height: measuredHeight)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        textView.frame = bounds
        guard bounds.width > 0, bounds.height > 0 else { return }
        guard bounds.size != lastLayoutSize || contentRevision != lastLayoutRevision else {
            syncOverlayInteractivity()
            return
        }
        lastLayoutSize = bounds.size
        lastLayoutRevision = contentRevision
        rebuildOverlays()
    }

    private func readableSummary(for attributed: NSAttributedString) -> String {
        let fullRange = NSRange(location: 0, length: attributed.length)
        let nsText = attributed.string as NSString
        var parts: [String] = []
        attributed.enumerateAttributes(in: fullRange) { attrs, range, _ in
            if let num = attrs[.waoChatAttachmentNumber] as? Int {
                parts.append("[#\(num)]")
            } else {
                let slice = nsText.substring(with: range).replacingOccurrences(of: "\u{FFFC}", with: "")
                if !slice.isEmpty { parts.append(slice) }
            }
        }
        return parts.joined()
    }

    private func rebuildOverlays() {
        for button in overlayButtons {
            button.removeFromSuperview()
        }
        overlayButtons.removeAll()

        guard let attributed = textView.attributedText, attributed.length > 0 else {
            accessibilityElements = []
            return
        }

        textView.textContainer.size = CGSize(width: bounds.width, height: .greatestFiniteMagnitude)
        textView.layoutManager.ensureLayout(for: textView.textContainer)

        let fullRange = NSRange(location: 0, length: attributed.length)
        let nsText = attributed.string as NSString
        var axElements: [Any] = [textView]

        let inset = textView.textContainerInset
        let enabled = linksEnabled
        attributed.enumerateAttribute(.waoChatLinkURL, in: fullRange) { value, range, _ in
            guard let url = value as? URL else { return }
            let glyphRange = textView.layoutManager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
            let display = nsText.substring(with: range)
            var lineIndex = 0
            var rects: [CGRect] = []
            textView.layoutManager.enumerateEnclosingRects(
                forGlyphRange: glyphRange,
                withinSelectedGlyphRange: NSRange(location: NSNotFound, length: 0),
                in: textView.textContainer
            ) { rect, _ in
                let adjusted = rect.offsetBy(dx: inset.left, dy: inset.top)
                if !adjusted.isEmpty { rects.append(adjusted) }
            }
            for adjusted in rects {
                let button = UIButton(type: .custom)
                button.frame = adjusted
                button.backgroundColor = .clear
                button.accessibilityLabel = display
                button.accessibilityTraits = .link
                button.isEnabled = enabled
                button.isUserInteractionEnabled = enabled
                button.addAction(UIAction { [weak self] _ in
                    guard let self, self.linksEnabled else { return }
                    self.onOpenURL?(url)
                }, for: .touchUpInside)
                addSubview(button)
                overlayButtons.append(button)
                if lineIndex == 0 {
                    axElements.append(button)
                }
                lineIndex += 1
            }
        }

        // Add [#N] badge buttons last so they always win z-order over nearby wrapped links.
        attributed.enumerateAttribute(.waoChatAttachmentIdx, in: fullRange) { value, range, _ in
            guard let idx = value as? Int else { return }
            let number = (attributed.attribute(.waoChatAttachmentNumber, at: range.location, effectiveRange: nil) as? Int) ?? 1
            let glyphRange = textView.layoutManager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
            let rect = textView.layoutManager.boundingRect(forGlyphRange: glyphRange, in: textView.textContainer)
                .offsetBy(dx: textView.textContainerInset.left, dy: textView.textContainerInset.top)
            guard !rect.isEmpty else { return }

            let hitRect = rect.insetBy(dx: -4, dy: -4)
            let button = UIButton(type: .custom)
            button.frame = hitRect
            button.backgroundColor = .clear
            button.accessibilityIdentifier = "inlineImageBadge-\(seq)-\(idx)"
            button.accessibilityLabel = "查看图片 #\(number)"
            button.accessibilityTraits = .button
            button.isEnabled = linksEnabled
            button.isUserInteractionEnabled = linksEnabled
            button.addAction(UIAction { [weak self] _ in
                guard let self, self.linksEnabled else { return }
                self.onOpenAttachment?(idx)
            }, for: .touchUpInside)
            addSubview(button)
            overlayButtons.append(button)
            axElements.append(button)
        }

        accessibilityElements = axElements
    }
}
#endif
