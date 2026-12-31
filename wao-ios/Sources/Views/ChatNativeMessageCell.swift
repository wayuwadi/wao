import SwiftUI
import UIKit

// MARK: - Native Cell Props & Actions

struct ChatNativeMessageProps {
    let seq: Int
    let mine: Bool
    let author: String
    let senderId: String
    let isBot: Bool
    let botVersion: Int?
    let avatarSource: String
    let avatarVersion: Int?
    let avatarBotRoom: String?
    let avatarKey: String
    let body: String
    let richBody: String?
    let shortTime: String
    let revision: Int
    let quotePreview: String?
    let isQuoteDeleted: Bool
    let receiptLabel: String?
    let receiptUnread: Int
    let selecting: Bool
    let isSelected: Bool
    let isActionHighlighted: Bool
    let isJumpHighlighted: Bool
    let fingerprint: Int
}

struct ChatNativeMessageCallbacks {
    let onOpenMenu: () -> Void
    let onShowReactions: () -> Void
    let onToggleSelect: () -> Void
    let onDeletedQuoteTap: () -> Void
}

// MARK: - Deterministic Pre-Computed Layout & Bounded LRU Cache

struct ChatNativeLayoutCacheKey: Hashable, Sendable {
    let seq: Int
    let revision: Int
    let mine: Bool
    let bodyHash: Int
    let richBodyHash: Int
    let quoteHash: Int
    let isQuoteDeleted: Bool
    let selecting: Bool
    let isJumpHighlighted: Bool
    let widthBucket: Int
    let contentSizeCategory: String

    init(props: ChatNativeMessageProps, containerWidth: Double, contentSizeCategory: String) {
        self.seq = props.seq
        self.revision = props.revision
        self.mine = props.mine
        self.bodyHash = props.body.hashValue
        self.richBodyHash = props.richBody?.hashValue ?? 0
        self.quoteHash = props.quotePreview?.hashValue ?? 0
        self.isQuoteDeleted = props.isQuoteDeleted
        self.selecting = props.selecting
        self.isJumpHighlighted = props.isJumpHighlighted
        self.widthBucket = Int((containerWidth / 2.0).rounded()) * 2
        self.contentSizeCategory = contentSizeCategory
    }
}

final class ChatNativeComputedLayout: @unchecked Sendable {
    let bodyAttributed: NSAttributedString
    let quoteAttributed: NSAttributedString?
    let maxBubbleWidth: CGFloat
    let quoteHeight: CGFloat
    let quoteWidth: CGFloat
    let bodySize: CGSize
    let bubbleSize: CGSize
    let headerHeight: CGFloat
    let totalHeight: CGFloat

    init(
        bodyAttributed: NSAttributedString,
        quoteAttributed: NSAttributedString?,
        maxBubbleWidth: CGFloat,
        quoteHeight: CGFloat,
        quoteWidth: CGFloat,
        bodySize: CGSize,
        bubbleSize: CGSize,
        headerHeight: CGFloat,
        totalHeight: CGFloat
    ) {
        self.bodyAttributed = bodyAttributed
        self.quoteAttributed = quoteAttributed
        self.maxBubbleWidth = maxBubbleWidth
        self.quoteHeight = quoteHeight
        self.quoteWidth = quoteWidth
        self.bodySize = bodySize
        self.bubbleSize = bubbleSize
        self.headerHeight = headerHeight
        self.totalHeight = totalHeight
    }
}

final class ChatNativeTextLayoutEngine: @unchecked Sendable {
    static let shared = ChatNativeTextLayoutEngine(capacity: 600)

    private let cache: BoundedLRUCache<ChatNativeLayoutCacheKey, ChatNativeComputedLayout>

    static let waoUIColor = UIColor(red: 67/255, green: 88/255, blue: 214/255, alpha: 1)
    static let bodyInk = UIColor(red: 31/255, green: 35/255, blue: 41/255, alpha: 1)
    static let quoteInkOutgoing = UIColor(red: 68/255, green: 75/255, blue: 102/255, alpha: 1)
    static let quoteInkIncoming = UIColor(red: 82/255, green: 88/255, blue: 102/255, alpha: 1)
    static let markdownQuoteInk = UIColor(red: 78/255, green: 89/255, blue: 105/255, alpha: 1)
    static let markerInk = UIColor(red: 87/255, green: 96/255, blue: 106/255, alpha: 1)
    static let incomingBorder = UIColor(red: 235/255, green: 237/255, blue: 240/255, alpha: 1)
    static let codeBgIncoming = UIColor(red: 245/255, green: 246/255, blue: 248/255, alpha: 1)
    static let inlineCodeBgIncoming = UIColor(red: 238/255, green: 241/255, blue: 246/255, alpha: 1)

    init(capacity: Int = 600) {
        self.cache = BoundedLRUCache(capacity: capacity)
    }

    var cachedCount: Int { cache.count }

    func clear() {
        cache.removeAll()
    }

    func cachedLayout(
        for props: ChatNativeMessageProps,
        containerWidth: Double,
        contentSizeCategory: String
    ) -> ChatNativeComputedLayout? {
        let key = ChatNativeLayoutCacheKey(
            props: props,
            containerWidth: containerWidth,
            contentSizeCategory: contentSizeCategory
        )
        return cache.get(key)
    }

    func layout(
        for props: ChatNativeMessageProps,
        containerWidth: Double,
        contentSizeCategory: String,
        bodyPointSize: CGFloat = UIFont.preferredFont(forTextStyle: .body).pointSize
    ) -> ChatNativeComputedLayout {
        let safeWidth = max(240, containerWidth)
        let key = ChatNativeLayoutCacheKey(
            props: props,
            containerWidth: safeWidth,
            contentSizeCategory: contentSizeCategory
        )
        if let hit = cache.get(key) {
            return hit
        }

        let computed = computeLayout(props: props, containerWidth: CGFloat(safeWidth), bodyPointSize: bodyPointSize)
        cache.set(computed, for: key)
        return computed
    }

    private func computeLayout(
        props: ChatNativeMessageProps,
        containerWidth: CGFloat,
        bodyPointSize: CGFloat
    ) -> ChatNativeComputedLayout {
        let horizontalRowInset: CGFloat = 16 + (props.isJumpHighlighted ? 6 : 0)
        let verticalRowInset: CGFloat = 8 + (props.isJumpHighlighted ? 4 : 0)
        let selectionWidth: CGFloat = props.selecting ? 32 : 0
        let avatarWidth: CGFloat = 34
        let avatarSpacing: CGFloat = 8
        let oppositeMinSpacer: CGFloat = 12
        let maxBubbleWidth = max(
            140,
            containerWidth - horizontalRowInset * 2 - selectionWidth - avatarWidth - avatarSpacing - oppositeMinSpacer
        )
        let innerMaxWidth = max(80, maxBubbleWidth - 26) // 13pt horizontal bubble padding each side

        let tone: LinkTextTone = props.mine ? .outgoingBubble : .standard
        let bodyAttributed = buildBodyAttributedString(
            body: props.body,
            richBody: props.richBody,
            tone: tone,
            linksEnabled: !props.selecting,
            basePointSize: bodyPointSize > 0 ? bodyPointSize : 17
        )

        let quoteAttributed: NSAttributedString?
        var quoteWidth: CGFloat = 0
        var quoteHeight: CGFloat = 0

        if props.isQuoteDeleted {
            let font = UIFont.italicSystemFont(ofSize: max(12, bodyPointSize * 0.78))
            let attr = NSAttributedString(
                string: "原消息已删除",
                attributes: [.font: font, .foregroundColor: UIColor.secondaryLabel]
            )
            quoteAttributed = attr
            let rect = attr.boundingRect(
                with: CGSize(width: max(60, innerMaxWidth - 11), height: font.lineHeight * 1.4),
                options: [.usesLineFragmentOrigin, .usesFontLeading],
                context: nil
            )
            quoteWidth = ceil(rect.width) + 11
            quoteHeight = ceil(rect.height)
        } else if let quote = props.quotePreview, !quote.isEmpty {
            let font = UIFont.systemFont(ofSize: max(12, bodyPointSize * 0.78))
            let para = NSMutableParagraphStyle()
            para.lineBreakMode = .byWordWrapping
            let attr = NSAttributedString(
                string: quote,
                attributes: [
                    .font: font,
                    .foregroundColor: props.mine ? Self.quoteInkOutgoing : Self.quoteInkIncoming,
                    .paragraphStyle: para
                ]
            )
            quoteAttributed = attr
            let maxQuoteHeight = ceil(font.lineHeight * 3.15)
            let rect = attr.boundingRect(
                with: CGSize(width: max(60, innerMaxWidth - 11), height: maxQuoteHeight),
                options: [.usesLineFragmentOrigin, .usesFontLeading, .truncatesLastVisibleLine],
                context: nil
            )
            quoteWidth = min(innerMaxWidth, ceil(rect.width) + 11)
            quoteHeight = min(maxQuoteHeight, ceil(rect.height))
        } else {
            quoteAttributed = nil
        }

        let bodyRect = bodyAttributed.boundingRect(
            with: CGSize(width: innerMaxWidth, height: .greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading],
            context: nil
        )
        let bodySize = CGSize(
            width: min(innerMaxWidth, max(12, ceil(bodyRect.width) + 2)),
            height: max(ceil(bodyPointSize * 1.25), ceil(bodyRect.height) + 2)
        )

        let quoteSpacing: CGFloat = quoteHeight > 0 ? 8 : 0
        let contentWidth = max(bodySize.width, quoteWidth)
        let contentHeight = quoteHeight + quoteSpacing + bodySize.height
        let bubbleSize = CGSize(
            width: min(maxBubbleWidth, ceil(contentWidth) + 26),
            height: ceil(contentHeight) + 20
        )

        let headerHeight: CGFloat = 20
        let headerToBubbleSpacing: CGFloat = 5
        let columnHeight = headerHeight + headerToBubbleSpacing + bubbleSize.height
        let contentRowHeight = max(avatarWidth, columnHeight)
        let totalHeight = ceil(contentRowHeight + verticalRowInset * 2)

        return ChatNativeComputedLayout(
            bodyAttributed: bodyAttributed,
            quoteAttributed: quoteAttributed,
            maxBubbleWidth: maxBubbleWidth,
            quoteHeight: quoteHeight,
            quoteWidth: quoteWidth,
            bodySize: bodySize,
            bubbleSize: bubbleSize,
            headerHeight: headerHeight,
            totalHeight: totalHeight
        )
    }

    // MARK: - Attributed String Builder (Plain + Emojis + Links + Mentions + Markdown)

    private func buildBodyAttributedString(
        body: String,
        richBody: String?,
        tone: LinkTextTone,
        linksEnabled: Bool,
        basePointSize: CGFloat
    ) -> NSAttributedString {
        let document = ChatRichTextMarkdown.parseDocument(body: body, richBody: richBody)
        if document.kind != .plain && !document.blocks.isEmpty {
            return buildFormattedDocumentAttributed(
                document: document,
                tone: tone,
                linksEnabled: linksEnabled,
                basePointSize: basePointSize
            )
        }
        return buildPlainAttributed(
            body: body,
            richBody: richBody,
            tone: tone,
            linksEnabled: linksEnabled,
            basePointSize: basePointSize
        )
    }

    private func buildPlainAttributed(
        body: String,
        richBody: String?,
        tone: LinkTextTone,
        linksEnabled: Bool,
        basePointSize: CGFloat
    ) -> NSAttributedString {
        let result = NSMutableAttributedString()
        let baseFont = UIFont.systemFont(ofSize: basePointSize)
        let mentionFont = UIFont.systemFont(ofSize: basePointSize, weight: .medium)
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineSpacing = 3
        paragraph.lineBreakMode = .byWordWrapping

        let baseAttrs: [NSAttributedString.Key: Any] = [
            .font: baseFont,
            .foregroundColor: Self.bodyInk,
            .paragraphStyle: paragraph
        ]

        let parts = ChatEmoji.parts(body, rich: richBody)
        let anchors = TextLinkParser.extractRichAnchors(from: richBody)
        var anchorIndex = 0

        for (text, emoji) in parts {
            if !text.isEmpty {
                let segments = TextLinkParser.segments(
                    from: text,
                    richAnchors: anchors,
                    anchorIndex: &anchorIndex,
                    parseMarkdown: true,
                    allowMailto: true
                )
                for segment in segments {
                    switch segment {
                    case .text(let value):
                        let run = NSMutableAttributedString(string: value, attributes: baseAttrs)
                        let mentions = ChatRichMedia.mentionRanges(in: value)
                        for range in mentions {
                            let nsRange = NSRange(range, in: value)
                            if nsRange.location != NSNotFound && nsRange.location + nsRange.length <= run.length {
                                run.addAttributes([
                                    .foregroundColor: tone.uiColor,
                                    .font: mentionFont
                                ], range: nsRange)
                            }
                        }
                        result.append(run)
                    case .link(let display, let url):
                        var attrs = baseAttrs
                        attrs[.foregroundColor] = tone.uiColor
                        attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
                        if linksEnabled {
                            attrs[.link] = url
                        }
                        result.append(NSAttributedString(string: display, attributes: attrs))
                    }
                }
            }
            if let emoji {
                if let image = emoji.image {
                    let attachment = NSTextAttachment()
                    attachment.image = image
                    let side = round(basePointSize * 1.24)
                    let yOffset = round((baseFont.capHeight - side) / 2.0)
                    attachment.bounds = CGRect(x: 0, y: yOffset, width: side, height: side)
                    result.append(NSAttributedString(attachment: attachment))
                } else {
                    result.append(NSAttributedString(string: emoji.token, attributes: baseAttrs))
                }
            }
        }
        return result
    }

    private func buildFormattedDocumentAttributed(
        document: ChatFormattedDocument,
        tone: LinkTextTone,
        linksEnabled: Bool,
        basePointSize: CGFloat
    ) -> NSAttributedString {
        let output = NSMutableAttributedString()
        let blockCount = document.blocks.count

        for (idx, block) in document.blocks.enumerated() {
            let isLast = idx == blockCount - 1
            let para = NSMutableParagraphStyle()
            para.lineSpacing = 3
            para.paragraphSpacing = isLast ? 0 : 6
            para.lineBreakMode = .byWordWrapping

            switch block {
            case .heading(let level, let inlines):
                let scale: CGFloat = level == 1 ? 1.24 : (level == 2 ? 1.12 : 1.03)
                let weight: UIFont.Weight = level == 1 ? .bold : .semibold
                para.lineSpacing = 2.5
                if idx > 0 { para.paragraphSpacingBefore = 4 }
                appendInlines(
                    inlines,
                    to: output,
                    basePointSize: round(basePointSize * scale),
                    defaultColor: Self.bodyInk,
                    defaultWeight: weight,
                    paragraph: para,
                    tone: tone,
                    linksEnabled: linksEnabled
                )

            case .paragraph(let inlines):
                appendInlines(
                    inlines,
                    to: output,
                    basePointSize: basePointSize,
                    defaultColor: Self.bodyInk,
                    defaultWeight: .regular,
                    paragraph: para,
                    tone: tone,
                    linksEnabled: linksEnabled
                )

            case .unorderedListItem(let inlines, let checked):
                let marker: String
                let markerColor: UIColor
                if let checked {
                    marker = checked ? "☑ " : "☐ "
                    markerColor = checked ? Self.waoUIColor : Self.markerInk
                } else {
                    marker = "• "
                    markerColor = Self.markerInk
                }
                output.append(NSAttributedString(string: marker, attributes: [
                    .font: UIFont.systemFont(ofSize: basePointSize, weight: .semibold),
                    .foregroundColor: markerColor,
                    .paragraphStyle: para
                ]))
                appendInlines(
                    inlines,
                    to: output,
                    basePointSize: basePointSize,
                    defaultColor: Self.bodyInk,
                    defaultWeight: .regular,
                    paragraph: para,
                    tone: tone,
                    linksEnabled: linksEnabled
                )

            case .orderedListItem(let number, let inlines):
                output.append(NSAttributedString(string: "\(number). ", attributes: [
                    .font: UIFont.monospacedDigitSystemFont(ofSize: max(14, round(basePointSize * 0.94)), weight: .medium),
                    .foregroundColor: Self.markerInk,
                    .paragraphStyle: para
                ]))
                appendInlines(
                    inlines,
                    to: output,
                    basePointSize: basePointSize,
                    defaultColor: Self.bodyInk,
                    defaultWeight: .regular,
                    paragraph: para,
                    tone: tone,
                    linksEnabled: linksEnabled
                )

            case .blockquote(let inlines):
                para.headIndent = 10
                para.firstLineHeadIndent = 10
                output.append(NSAttributedString(string: "▎ ", attributes: [
                    .font: UIFont.systemFont(ofSize: basePointSize, weight: .bold),
                    .foregroundColor: Self.waoUIColor.withAlphaComponent(tone == .outgoingBubble ? 0.58 : 0.48),
                    .paragraphStyle: para
                ]))
                appendInlines(
                    inlines,
                    to: output,
                    basePointSize: basePointSize,
                    defaultColor: Self.markdownQuoteInk,
                    defaultWeight: .regular,
                    paragraph: para,
                    tone: tone,
                    linksEnabled: linksEnabled
                )

            case .codeBlock(let language, let code):
                let codePara = NSMutableParagraphStyle()
                codePara.lineSpacing = 2.5
                codePara.paragraphSpacing = isLast ? 0 : 6
                codePara.headIndent = 6
                codePara.firstLineHeadIndent = 6
                let bg = tone == .outgoingBubble ? UIColor.white.withAlphaComponent(0.75) : Self.codeBgIncoming
                if let language, !language.isEmpty {
                    output.append(NSAttributedString(string: language + "\n", attributes: [
                        .font: UIFont.monospacedSystemFont(ofSize: 11, weight: .medium),
                        .foregroundColor: Self.markerInk,
                        .backgroundColor: bg,
                        .paragraphStyle: codePara
                    ]))
                }
                output.append(NSAttributedString(string: code, attributes: [
                    .font: UIFont.monospacedSystemFont(ofSize: 13.5, weight: .regular),
                    .foregroundColor: Self.bodyInk,
                    .backgroundColor: bg,
                    .paragraphStyle: codePara
                ]))

            case .horizontalRule:
                output.append(NSAttributedString(string: "──────────", attributes: [
                    .font: UIFont.systemFont(ofSize: 11),
                    .foregroundColor: UIColor(red: 222/255, green: 226/255, blue: 232/255, alpha: 1),
                    .paragraphStyle: para
                ]))
            }

            if !isLast {
                output.append(NSAttributedString(string: "\n", attributes: [.paragraphStyle: para]))
            }
        }
        return output
    }

    private func appendInlines(
        _ inlines: [ChatFormattedInline],
        to output: NSMutableAttributedString,
        basePointSize: CGFloat,
        defaultColor: UIColor,
        defaultWeight: UIFont.Weight,
        paragraph: NSParagraphStyle,
        tone: LinkTextTone,
        linksEnabled: Bool
    ) {
        let mentionFont = UIFont.systemFont(ofSize: basePointSize, weight: .medium)
        for item in inlines {
            switch item {
            case .lineBreak:
                output.append(NSAttributedString(string: "\n", attributes: [.paragraphStyle: paragraph]))
            case .emoji(let key, _, let fallback):
                if let image = ChatEmoji.byKey[key]?.image {
                    let attachment = NSTextAttachment()
                    attachment.image = image
                    let side = round(basePointSize * 1.24)
                    let baseFont = UIFont.systemFont(ofSize: basePointSize, weight: defaultWeight)
                    attachment.bounds = CGRect(x: 0, y: round((baseFont.capHeight - side) / 2.0), width: side, height: side)
                    output.append(NSAttributedString(attachment: attachment))
                } else {
                    output.append(NSAttributedString(string: fallback, attributes: [
                        .font: UIFont.systemFont(ofSize: basePointSize, weight: defaultWeight),
                        .foregroundColor: defaultColor,
                        .paragraphStyle: paragraph
                    ]))
                }
            case .imageBadge(_, let number, _):
                output.append(NSAttributedString(string: "[图片 #\(number)]", attributes: [
                    .font: UIFont.systemFont(ofSize: basePointSize, weight: .medium),
                    .foregroundColor: tone.uiColor,
                    .paragraphStyle: paragraph
                ]))
            case .link(let display, let url, let style):
                let font = resolvedFont(style: style, basePointSize: basePointSize, defaultWeight: defaultWeight)
                var attrs: [NSAttributedString.Key: Any] = [
                    .font: font,
                    .foregroundColor: tone.uiColor,
                    .underlineStyle: NSUnderlineStyle.single.rawValue,
                    .paragraphStyle: paragraph
                ]
                if style.strikethrough { attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
                if linksEnabled { attrs[.link] = url }
                output.append(NSAttributedString(string: display, attributes: attrs))
            case .text(let raw, let style):
                if style.code {
                    let bg = tone == .outgoingBubble ? UIColor.white.withAlphaComponent(0.82) : Self.inlineCodeBgIncoming
                    var attrs: [NSAttributedString.Key: Any] = [
                        .font: UIFont.monospacedSystemFont(ofSize: max(12.5, round(basePointSize * 0.86)), weight: style.bold ? .semibold : .regular),
                        .foregroundColor: Self.bodyInk,
                        .backgroundColor: bg,
                        .paragraphStyle: paragraph
                    ]
                    if style.strikethrough { attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
                    output.append(NSAttributedString(string: " \(raw) ", attributes: attrs))
                } else {
                    let font = resolvedFont(style: style, basePointSize: basePointSize, defaultWeight: defaultWeight)
                    let segments = TextLinkParser.segments(from: raw, parseMarkdown: false, allowMailto: true)
                    for seg in segments {
                        switch seg {
                        case .text(let plain):
                            var attrs: [NSAttributedString.Key: Any] = [
                                .font: font,
                                .foregroundColor: defaultColor,
                                .paragraphStyle: paragraph
                            ]
                            if style.strikethrough { attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
                            let run = NSMutableAttributedString(string: plain, attributes: attrs)
                            for range in ChatRichMedia.mentionRanges(in: plain) {
                                let nsRange = NSRange(range, in: plain)
                                if nsRange.location != NSNotFound && nsRange.location + nsRange.length <= run.length {
                                    run.addAttributes([.foregroundColor: tone.uiColor, .font: mentionFont], range: nsRange)
                                }
                            }
                            output.append(run)
                        case .link(let display, let url):
                            var attrs: [NSAttributedString.Key: Any] = [
                                .font: font,
                                .foregroundColor: tone.uiColor,
                                .underlineStyle: NSUnderlineStyle.single.rawValue,
                                .paragraphStyle: paragraph
                            ]
                            if style.strikethrough { attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
                            if linksEnabled { attrs[.link] = url }
                            output.append(NSAttributedString(string: display, attributes: attrs))
                        }
                    }
                }
            }
        }
    }

    private func resolvedFont(style: ChatInlineStyle, basePointSize: CGFloat, defaultWeight: UIFont.Weight) -> UIFont {
        let weight: UIFont.Weight = style.bold ? .semibold : defaultWeight
        let base = UIFont.systemFont(ofSize: basePointSize, weight: weight)
        guard style.italic, let desc = base.fontDescriptor.withSymbolicTraits(
            base.fontDescriptor.symbolicTraits.union(.traitItalic)
        ) else {
            return base
        }
        return UIFont(descriptor: desc, size: basePointSize)
    }
}

// MARK: - Zero-SwiftUI, Zero-AutoLayout Native UIKit Message Cell

final class ChatNativeTextMessageCell: UITableViewCell {
    static let reuseID = "WAOChatNativeTextCell"

    private let jumpHighlightView = UIView()
    private let selectionIconView = UIImageView()

    private let avatarContainer = UIView()
    private let avatarImageView = UIImageView()
    private let avatarInitialLabel = UILabel()
    private let avatarBotIconView = UIImageView()

    private let authorLabel = UILabel()
    private let botBadgeLabel = UILabel()
    private let receiptLabel = UILabel()
    private let editedLabel = UILabel()
    private let timeLabel = UILabel()
    private let reactButton = UIButton(type: .system)

    private let bubbleView = UIView()
    private let quoteBarView = UIView()
    private let quoteLabel = UILabel()
    private let bodyTextView = UITextView()

    private var longPressGesture: UILongPressGestureRecognizer!
    private var bodyTapGesture: UITapGestureRecognizer!
    private var quoteTapGesture: UITapGestureRecognizer!
    private var selectionTapGesture: UITapGestureRecognizer!

    private var currentProps: ChatNativeMessageProps?
    private var currentLayout: ChatNativeComputedLayout?
    private var callbacks: ChatNativeMessageCallbacks?
    private var currentAvatarKey: String?
    private var avatarLoadTask: Task<Void, Never>?

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        selectionStyle = .none
        backgroundColor = .clear
        contentView.backgroundColor = .clear
        setupViews()
        setupGestures()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        avatarLoadTask?.cancel()
        avatarLoadTask = nil
        currentAvatarKey = nil
        avatarImageView.image = nil
        avatarImageView.isHidden = true
    }

    private func setupViews() {
        jumpHighlightView.layer.cornerRadius = 12
        jumpHighlightView.layer.cornerCurve = .continuous
        jumpHighlightView.layer.borderWidth = 1.2
        jumpHighlightView.isHidden = true
        jumpHighlightView.isUserInteractionEnabled = false
        contentView.addSubview(jumpHighlightView)

        selectionIconView.contentMode = .scaleAspectFit
        selectionIconView.isHidden = true
        selectionIconView.isAccessibilityElement = true
        contentView.addSubview(selectionIconView)

        avatarContainer.layer.cornerRadius = 34 * 0.36
        avatarContainer.layer.cornerCurve = .continuous
        avatarContainer.clipsToBounds = true
        avatarContainer.isAccessibilityElement = false
        contentView.addSubview(avatarContainer)

        avatarInitialLabel.textAlignment = .center
        avatarInitialLabel.font = .systemFont(ofSize: 15, weight: .semibold)
        avatarInitialLabel.isAccessibilityElement = false
        avatarContainer.addSubview(avatarInitialLabel)

        avatarBotIconView.contentMode = .scaleAspectFit
        avatarBotIconView.image = UIImage(systemName: "sparkles")
        avatarBotIconView.isHidden = true
        avatarBotIconView.isAccessibilityElement = false
        avatarContainer.addSubview(avatarBotIconView)

        avatarImageView.contentMode = .scaleAspectFill
        avatarImageView.clipsToBounds = true
        avatarImageView.isHidden = true
        avatarImageView.isAccessibilityElement = false
        avatarContainer.addSubview(avatarImageView)

        let captionFont = UIFont.preferredFont(forTextStyle: .caption1)
        authorLabel.font = UIFont.systemFont(ofSize: captionFont.pointSize, weight: .medium)
        authorLabel.textColor = .secondaryLabel
        contentView.addSubview(authorLabel)

        botBadgeLabel.text = "Bot"
        botBadgeLabel.textAlignment = .center
        botBadgeLabel.font = UIFont.systemFont(ofSize: 11, weight: .semibold)
        botBadgeLabel.layer.cornerRadius = 7
        botBadgeLabel.layer.cornerCurve = .continuous
        botBadgeLabel.clipsToBounds = true
        contentView.addSubview(botBadgeLabel)

        receiptLabel.font = captionFont
        contentView.addSubview(receiptLabel)

        editedLabel.text = "已编辑"
        editedLabel.font = captionFont
        editedLabel.textColor = .secondaryLabel
        contentView.addSubview(editedLabel)

        timeLabel.font = captionFont
        timeLabel.textColor = .secondaryLabel
        contentView.addSubview(timeLabel)

        let smileCfg = UIImage.SymbolConfiguration(pointSize: 12, weight: .regular)
        reactButton.setImage(UIImage(systemName: "face.smiling", withConfiguration: smileCfg), for: .normal)
        reactButton.tintColor = .secondaryLabel
        reactButton.accessibilityLabel = "表情回应"
        reactButton.addTarget(self, action: #selector(handleReactTap), for: .touchUpInside)
        contentView.addSubview(reactButton)

        bubbleView.layer.cornerRadius = 16
        bubbleView.layer.cornerCurve = .continuous
        contentView.addSubview(bubbleView)

        quoteBarView.layer.cornerRadius = 1.5
        quoteBarView.isHidden = true
        bubbleView.addSubview(quoteBarView)

        quoteLabel.numberOfLines = 3
        quoteLabel.lineBreakMode = .byTruncatingTail
        quoteLabel.isUserInteractionEnabled = true
        quoteLabel.isHidden = true
        bubbleView.addSubview(quoteLabel)

        bodyTextView.backgroundColor = .clear
        bodyTextView.isEditable = false
        bodyTextView.isSelectable = false
        bodyTextView.isScrollEnabled = false
        bodyTextView.textContainerInset = .zero
        bodyTextView.textContainer.lineFragmentPadding = 0
        bodyTextView.textContainer.lineBreakMode = .byWordWrapping
        bodyTextView.isAccessibilityElement = true
        bodyTextView.accessibilityTraits = .staticText
        bubbleView.addSubview(bodyTextView)
    }

    private func setupGestures() {
        longPressGesture = UILongPressGestureRecognizer(target: self, action: #selector(handleLongPress(_:)))
        longPressGesture.minimumPressDuration = 0.45
        longPressGesture.allowableMovement = 10
        longPressGesture.cancelsTouchesInView = true
        longPressGesture.delegate = self
        bubbleView.addGestureRecognizer(longPressGesture)

        bodyTapGesture = UITapGestureRecognizer(target: self, action: #selector(handleBodyTap(_:)))
        bodyTapGesture.cancelsTouchesInView = false
        bodyTextView.addGestureRecognizer(bodyTapGesture)

        quoteTapGesture = UITapGestureRecognizer(target: self, action: #selector(handleQuoteTap))
        quoteLabel.addGestureRecognizer(quoteTapGesture)

        selectionTapGesture = UITapGestureRecognizer(target: self, action: #selector(handleSelectionTap))
        selectionTapGesture.cancelsTouchesInView = true
        selectionTapGesture.delegate = self
        contentView.addGestureRecognizer(selectionTapGesture)
    }

    func configure(
        props: ChatNativeMessageProps,
        layout: ChatNativeComputedLayout,
        callbacks: ChatNativeMessageCallbacks,
        space: Workspace
    ) {
        self.currentProps = props
        self.currentLayout = layout
        self.callbacks = callbacks

        // Jump highlight
        if props.isJumpHighlighted {
            jumpHighlightView.isHidden = false
            jumpHighlightView.backgroundColor = ChatNativeTextLayoutEngine.waoUIColor.withAlphaComponent(0.14)
            jumpHighlightView.layer.borderColor = ChatNativeTextLayoutEngine.waoUIColor.withAlphaComponent(0.45).cgColor
        } else {
            jumpHighlightView.isHidden = true
        }

        // Selection icon
        if props.selecting {
            selectionIconView.isHidden = false
            let symbolName = props.isSelected ? "checkmark.circle.fill" : "circle"
            let cfg = UIImage.SymbolConfiguration(pointSize: 20, weight: .regular)
            selectionIconView.image = UIImage(systemName: symbolName, withConfiguration: cfg)
            selectionIconView.tintColor = props.isSelected ? ChatNativeTextLayoutEngine.waoUIColor : .secondaryLabel
            selectionIconView.accessibilityLabel = props.isSelected ? "已选" : "未选"
            selectionIconView.accessibilityIdentifier = "select-\(props.seq)"
        } else {
            selectionIconView.isHidden = true
        }

        // Avatar
        configureAvatar(props: props, space: space)

        // Header
        let botColor = Self.botAccentColor(for: props.author)
        authorLabel.isHidden = props.mine
        authorLabel.text = props.author

        botBadgeLabel.isHidden = props.mine || !props.isBot
        if props.isBot && !props.mine {
            botBadgeLabel.textColor = botColor
            botBadgeLabel.backgroundColor = botColor.withAlphaComponent(0.12)
        }

        if let receiptText = props.receiptLabel, props.mine {
            receiptLabel.isHidden = false
            receiptLabel.text = receiptText
            let captionSize = UIFont.preferredFont(forTextStyle: .caption1).pointSize
            receiptLabel.font = UIFont.systemFont(ofSize: captionSize, weight: props.receiptUnread > 0 ? .medium : .regular)
            receiptLabel.textColor = props.receiptUnread > 0 ? ChatNativeTextLayoutEngine.waoUIColor : .secondaryLabel
            receiptLabel.accessibilityIdentifier = "receipt-\(props.seq)"
        } else {
            receiptLabel.isHidden = true
        }

        editedLabel.isHidden = props.revision <= 0
        timeLabel.text = props.shortTime
        reactButton.accessibilityIdentifier = "react-\(props.seq)"
        reactButton.isUserInteractionEnabled = !props.selecting

        // Bubble colors & border
        if props.mine {
            bubbleView.backgroundColor = ChatNativeTextLayoutEngine.waoUIColor.withAlphaComponent(0.13)
        } else if props.isBot {
            bubbleView.backgroundColor = botColor.withAlphaComponent(0.08)
        } else {
            bubbleView.backgroundColor = .white
        }

        if props.isActionHighlighted || (props.selecting && props.isSelected) {
            bubbleView.layer.borderColor = ChatNativeTextLayoutEngine.waoUIColor.cgColor
            bubbleView.layer.borderWidth = 1.5
        } else if props.isBot && !props.mine {
            bubbleView.layer.borderColor = botColor.withAlphaComponent(0.22).cgColor
            bubbleView.layer.borderWidth = 1.0
        } else if !props.mine {
            bubbleView.layer.borderColor = ChatNativeTextLayoutEngine.incomingBorder.cgColor
            bubbleView.layer.borderWidth = 0.75
        } else {
            bubbleView.layer.borderWidth = 0
            bubbleView.layer.borderColor = nil
        }

        // Quote
        if let quoteAttr = layout.quoteAttributed {
            quoteBarView.isHidden = false
            quoteLabel.isHidden = false
            quoteLabel.attributedText = quoteAttr
            quoteBarView.backgroundColor = props.isQuoteDeleted
                ? UIColor.secondaryLabel.withAlphaComponent(0.45)
                : ChatNativeTextLayoutEngine.waoUIColor.withAlphaComponent(props.mine ? 0.62 : 0.5)
            quoteLabel.accessibilityIdentifier = props.isQuoteDeleted ? "deletedQuote-\(props.seq)" : nil
        } else {
            quoteBarView.isHidden = true
            quoteLabel.isHidden = true
        }

        // Body
        bodyTextView.attributedText = layout.bodyAttributed
        bodyTextView.accessibilityLabel = props.body
        bodyTextView.isUserInteractionEnabled = !props.selecting

        setNeedsLayout()
    }

    private func configureAvatar(props: ChatNativeMessageProps, space: Workspace) {
        let isSparkleBot = props.isBot && (props.botVersion == nil || props.botVersion == 0)
        if isSparkleBot {
            avatarLoadTask?.cancel()
            avatarLoadTask = nil
            currentAvatarKey = nil
            let botColor = Self.botAccentColor(for: props.author)
            avatarContainer.backgroundColor = botColor.withAlphaComponent(0.16)
            avatarContainer.layer.borderColor = botColor.withAlphaComponent(0.28).cgColor
            avatarContainer.layer.borderWidth = 1
            avatarBotIconView.tintColor = botColor
            avatarBotIconView.isHidden = false
            avatarInitialLabel.isHidden = true
            avatarImageView.isHidden = true
            return
        }

        avatarContainer.layer.borderWidth = 0
        avatarContainer.layer.borderColor = nil
        avatarBotIconView.isHidden = true

        let tint = Self.avatarTintColor(for: props.author)
        avatarContainer.backgroundColor = tint.withAlphaComponent(0.14)
        avatarInitialLabel.text = String(props.author.prefix(1))
        avatarInitialLabel.textColor = tint

        if let cached = space.avatars.cached(props.avatarKey) {
            avatarLoadTask?.cancel()
            avatarLoadTask = nil
            currentAvatarKey = props.avatarKey
            avatarImageView.image = cached
            avatarImageView.isHidden = false
            avatarInitialLabel.isHidden = true
            return
        }

        avatarImageView.image = nil
        avatarImageView.isHidden = true
        avatarInitialLabel.isHidden = false

        guard let version = props.avatarVersion, version > 0 else {
            avatarLoadTask?.cancel()
            avatarLoadTask = nil
            currentAvatarKey = nil
            return
        }

        if currentAvatarKey == props.avatarKey, avatarLoadTask != nil {
            return
        }

        avatarLoadTask?.cancel()
        currentAvatarKey = props.avatarKey
        let expectedKey = props.avatarKey
        let source = props.avatarSource
        let botRoom = props.avatarBotRoom
        let api = space.api
        let avatars = space.avatars

        avatarLoadTask = Task { @MainActor [weak self] in
            do {
                let image = try await avatars.load(expectedKey, edge: 144) {
                    try await api.avatar(source, group: false, version: version, botRoom: botRoom)
                }
                guard !Task.isCancelled, let self, self.currentAvatarKey == expectedKey else { return }
                self.avatarImageView.image = image
                self.avatarImageView.isHidden = false
                self.avatarInitialLabel.isHidden = true
            } catch {
                // Keep initial fallback silently on network error.
            }
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let props = currentProps, let layout = currentLayout else { return }

        let w = contentView.bounds.width
        let h = contentView.bounds.height
        guard w > 0, h > 0 else { return }

        let outerHInset: CGFloat = 16
        let outerVInset: CGFloat = 8

        if props.isJumpHighlighted {
            jumpHighlightView.frame = CGRect(
                x: outerHInset,
                y: outerVInset,
                width: max(0, w - outerHInset * 2),
                height: max(0, h - outerVInset * 2)
            )
        }

        let insetX: CGFloat = outerHInset + (props.isJumpHighlighted ? 6 : 0)
        let insetY: CGFloat = outerVInset + (props.isJumpHighlighted ? 4 : 0)

        var leadingX = insetX
        if props.selecting {
            selectionIconView.frame = CGRect(x: leadingX, y: insetY + 8, width: 24, height: 24)
            leadingX += 32
        }

        let trailingX = w - insetX
        let avatarSize: CGFloat = 34
        let avatarSpacing: CGFloat = 8

        if props.mine {
            avatarContainer.frame = CGRect(x: trailingX - avatarSize, y: insetY, width: avatarSize, height: avatarSize)
        } else {
            avatarContainer.frame = CGRect(x: leadingX, y: insetY, width: avatarSize, height: avatarSize)
        }
        avatarImageView.frame = avatarContainer.bounds
        avatarInitialLabel.frame = avatarContainer.bounds
        avatarBotIconView.frame = avatarContainer.bounds.insetBy(dx: 8, dy: 8)

        let columnMinX = props.mine ? leadingX + 12 : leadingX + avatarSize + avatarSpacing
        let columnMaxX = props.mine ? trailingX - avatarSize - avatarSpacing : trailingX - 12

        // Header line layout
        let headerY = insetY
        let headerH = layout.headerHeight
        let headerSpacing: CGFloat = 6

        let reactW: CGFloat = 24
        let timeSize = timeLabel.sizeThatFits(CGSize(width: 120, height: headerH))
        let editedSize = editedLabel.isHidden ? .zero : editedLabel.sizeThatFits(CGSize(width: 80, height: headerH))

        if props.mine {
            var cursorX = columnMaxX
            reactButton.frame = CGRect(x: cursorX - reactW, y: headerY, width: reactW, height: headerH)
            cursorX -= (reactW + headerSpacing)

            timeLabel.frame = CGRect(x: cursorX - ceil(timeSize.width), y: headerY, width: ceil(timeSize.width), height: headerH)
            cursorX -= (ceil(timeSize.width) + headerSpacing)

            if !editedLabel.isHidden {
                editedLabel.frame = CGRect(x: cursorX - ceil(editedSize.width), y: headerY, width: ceil(editedSize.width), height: headerH)
                cursorX -= (ceil(editedSize.width) + headerSpacing)
            }
            if !receiptLabel.isHidden {
                let rSize = receiptLabel.sizeThatFits(CGSize(width: 120, height: headerH))
                receiptLabel.frame = CGRect(x: cursorX - ceil(rSize.width), y: headerY, width: ceil(rSize.width), height: headerH)
            }
        } else {
            var cursorX = columnMinX
            let maxAuthorW = max(40, columnMaxX - columnMinX - 120)
            let authorSize = authorLabel.sizeThatFits(CGSize(width: maxAuthorW, height: headerH))
            let clampedAuthorW = min(maxAuthorW, ceil(authorSize.width))
            authorLabel.frame = CGRect(x: cursorX, y: headerY, width: clampedAuthorW, height: headerH)
            cursorX += clampedAuthorW + headerSpacing

            if !botBadgeLabel.isHidden {
                let badgeW: CGFloat = 30
                botBadgeLabel.frame = CGRect(x: cursorX, y: headerY + (headerH - 15) / 2, width: badgeW, height: 15)
                cursorX += badgeW + headerSpacing
            }
            if !editedLabel.isHidden {
                editedLabel.frame = CGRect(x: cursorX, y: headerY, width: ceil(editedSize.width), height: headerH)
                cursorX += ceil(editedSize.width) + headerSpacing
            }
            timeLabel.frame = CGRect(x: cursorX, y: headerY, width: ceil(timeSize.width), height: headerH)
            cursorX += ceil(timeSize.width) + headerSpacing

            reactButton.frame = CGRect(x: cursorX, y: headerY, width: reactW, height: headerH)
        }

        // Bubble frame
        let bubbleY = headerY + headerH + 5
        let bubbleX = props.mine ? (columnMaxX - layout.bubbleSize.width) : columnMinX
        bubbleView.frame = CGRect(x: bubbleX, y: bubbleY, width: layout.bubbleSize.width, height: layout.bubbleSize.height)

        var innerY: CGFloat = 10
        let innerX: CGFloat = 13

        if layout.quoteHeight > 0 {
            quoteBarView.frame = CGRect(x: innerX, y: innerY, width: 3, height: layout.quoteHeight)
            quoteLabel.frame = CGRect(
                x: innerX + 11,
                y: innerY,
                width: max(40, layout.bubbleSize.width - 26 - 11),
                height: layout.quoteHeight
            )
            innerY += layout.quoteHeight + 8
        }

        bodyTextView.frame = CGRect(
            x: innerX,
            y: innerY,
            width: layout.bodySize.width,
            height: layout.bodySize.height
        )
    }

    // MARK: - Actions & Gestures

    @objc private func handleReactTap() {
        guard currentProps?.selecting != true else { return }
        callbacks?.onShowReactions()
    }

    @objc private func handleLongPress(_ gesture: UILongPressGestureRecognizer) {
        guard gesture.state == .began,
              let props = currentProps,
              !props.selecting,
              props.seq > 0 else { return }
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        callbacks?.onOpenMenu()
    }

    @objc private func handleQuoteTap() {
        guard let props = currentProps, !props.selecting, props.isQuoteDeleted else { return }
        callbacks?.onDeletedQuoteTap()
    }

    @objc private func handleSelectionTap() {
        guard currentProps?.selecting == true else { return }
        callbacks?.onToggleSelect()
    }

    @objc private func handleBodyTap(_ gesture: UITapGestureRecognizer) {
        guard let props = currentProps, !props.selecting else { return }
        let point = gesture.location(in: bodyTextView)
        guard let attrText = bodyTextView.attributedText, attrText.length > 0 else { return }
        guard let textPosition = bodyTextView.closestPosition(to: point) else { return }
        let offset = bodyTextView.offset(from: bodyTextView.beginningOfDocument, to: textPosition)
        let candidateIndices = [offset, max(0, offset - 1)].filter { $0 >= 0 && $0 < attrText.length }
        for index in candidateIndices {
            if let url = attrText.attribute(.link, at: index, effectiveRange: nil) as? URL,
               TextLinkParser.isSafeOpenableURL(url, allowMailto: true) {
                UIApplication.shared.open(url)
                return
            }
        }
    }

    override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        if gestureRecognizer === selectionTapGesture {
            return currentProps?.selecting == true
        }
        if gestureRecognizer === longPressGesture {
            return currentProps?.selecting != true && (currentProps?.seq ?? 0) > 0
        }
        return true
    }

    // MARK: - Palette Helpers

    private static func avatarTintColor(for name: String) -> UIColor {
        let palette: [UIColor] = [
            ChatNativeTextLayoutEngine.waoUIColor,
            .systemTeal,
            .systemPurple,
            .systemIndigo,
            .systemBlue,
            .systemOrange
        ]
        return palette[name.utf8.reduce(0) { ($0 + Int($1)) % palette.count }]
    }

    private static func botAccentColor(for author: String) -> UIColor {
        let palette: [UIColor] = [
            .systemTeal,
            .systemIndigo,
            ChatNativeTextLayoutEngine.waoUIColor,
            .systemBlue,
            .systemPurple
        ]
        return palette[author.utf8.reduce(0) { ($0 + Int($1)) % palette.count }]
    }
}
