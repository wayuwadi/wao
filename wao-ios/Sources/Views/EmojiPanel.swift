import SwiftUI

struct EmojiPanel: View {
    @EnvironmentObject var space: Workspace
    var selected: Set<String> = []
    var responding = false
    var backspace: (() -> Void)?
    let choose: (String) -> Void
    @State private var displayedRecent: [ChatEmoji]?
    private let columns = Array(repeating: GridItem(.flexible(), spacing: 2), count: ChatEmoji.columns)
    private let dailyColumns = Array(repeating: GridItem(.flexible(minimum: 40), spacing: 2), count: 6)

    var body: some View {
        let recent = (displayedRecent?.isEmpty == false ? displayedRecent : nil) ?? space.recentEmoji
        VStack(spacing: 6) {
            HStack(alignment: .center, spacing: 4) {
                if !ChatEmoji.dailyItems.isEmpty {
                    LazyVGrid(columns: dailyColumns, spacing: 2) {
                        ForEach(ChatEmoji.dailyItems) { emoji in tile(emoji) }
                    }
                    .frame(maxWidth: .infinity)
                    .fixedSize(horizontal: false, vertical: true)
                } else {
                    Spacer(minLength: 0)
                }
                if let backspace {
                    Button(action: backspace) {
                        Image(systemName: "delete.left")
                            .font(.system(size: 18, weight: .medium))
                            .foregroundStyle(.primary)
                            .frame(width: 44, height: 44)
                            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("删除末尾字符")
                }
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 6) {
                    if !recent.isEmpty {
                        Text("最近使用")
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(.secondary)
                            .padding(.top, 2)
                        LazyVGrid(columns: columns, spacing: 2) {
                            ForEach(recent) { emoji in tile(emoji, recent: true) }
                        }
                    }
                    Text("默认表情")
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.secondary)
                        .padding(.top, 4)
                    LazyVGrid(columns: columns, spacing: 2) {
                        ForEach(ChatEmoji.defaultItems) { emoji in tile(emoji) }
                    }
                }
                .padding(.bottom, 8)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Color(.systemBackground))
        .onAppear {
            displayedRecent = space.recentEmoji
        }
        .onChange(of: space.recentEmoji.isEmpty) {
            if displayedRecent?.isEmpty != false {
                displayedRecent = space.recentEmoji
            }
        }
    }

    private func tile(_ emoji: ChatEmoji, recent: Bool = false) -> some View {
        let value = responding ? emoji.reaction : emoji.draftToken
        return Button {
            if displayedRecent == nil { displayedRecent = space.recentEmoji }
            if responding {
                space.rememberQuickReaction(emoji)
            } else {
                space.rememberEmoji(emoji)
            }
            choose(value)
        } label: {
            Group {
                if let image = emoji.image {
                    Image(uiImage: image).resizable().scaledToFit().frame(width: 30, height: 30)
                } else {
                    Text(emoji.label)
                        .font(.caption)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                }
            }.frame(minWidth: 40, maxWidth: .infinity, minHeight: 44)
             .contentShape(Rectangle())
             .background(selected.contains(value) ? Color.wao.opacity(0.12) : Color.clear, in: RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(emoji.label)
        .accessibilityIdentifier((recent ? "recent-" : "emoji-") + emoji.key)
    }
}

extension ChatEmoji {
    private static let dailyAtlas = UIImage(named: "ChatDaily")?.cgImage
    private static let atlas = UIImage(named: "ChatAtlas")?.cgImage
    private static let cache = NSCache<NSString, UIImage>()
    var image: UIImage? {
        if let cached = Self.cache.object(forKey: key as NSString) { return cached }
        let source = daily == true ? Self.dailyAtlas : Self.atlas
        guard let crop = source?.cropping(to: CGRect(x: x, y: y, width: width, height: height)) else { return nil }
        let result = UIImage(cgImage: crop, scale: CGFloat(max(width, height)) / 22, orientation: .up)
        Self.cache.setObject(result, forKey: key as NSString)
        return result
    }

    static func message(
        _ body: String,
        rich: String?,
        linksEnabled: Bool = true,
        tone: LinkTextTone = .standard
    ) -> Text {
        let anchors = TextLinkParser.extractRichAnchors(from: rich)
        let spans = parts(body, rich: rich)
        var anchorIndex = 0
        if spans.count == 1, spans[0].1 == nil {
            let segments = TextLinkParser.segments(
                from: spans[0].0,
                richAnchors: anchors,
                anchorIndex: &anchorIndex
            )
            return Text(TextLinkParser.styledAttributedString(
                from: segments,
                linksEnabled: linksEnabled,
                tone: tone
            ))
        }
        var combined: Text?
        for part in spans {
            let piece: Text
            if let image = part.1?.image {
                piece = Text(Image(uiImage: image)).baselineOffset(-4)
            } else {
                let segments = TextLinkParser.segments(
                    from: part.0,
                    richAnchors: anchors,
                    anchorIndex: &anchorIndex
                )
                piece = Text(TextLinkParser.styledAttributedString(
                    from: segments,
                    linksEnabled: linksEnabled,
                    tone: tone
                ))
            }
            if let existing = combined {
                combined = existing + piece
            } else {
                combined = piece
            }
        }
        return combined ?? Text("")
    }
}
