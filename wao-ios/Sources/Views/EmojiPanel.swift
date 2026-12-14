import SwiftUI

struct EmojiPanel: View {
    @EnvironmentObject var space: Workspace
    @State private var search = ""
    var selected: Set<String> = []
    var responding = false
    var backspace: (() -> Void)?
    let choose: (String) -> Void
    private let columns = [GridItem(.adaptive(minimum: 42), spacing: 4)]
    private var matches: [ChatEmoji] {
        guard !search.trimmed.isEmpty else { return ChatEmoji.items.filter { $0.daily != true } }
        return ChatEmoji.items.filter {
            $0.label.localizedCaseInsensitiveContains(search.trimmed) || $0.key.localizedCaseInsensitiveContains(search.trimmed)
        }
    }

    var body: some View {
        VStack(spacing: 6) {
            HStack(spacing: 8) {
                HStack {
                    Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                    TextField("搜索表情", text: $search).autocorrectionDisabled()
                        .textInputAutocapitalization(.never).submitLabel(.search)
                    if !search.isEmpty {
                        Button { search = "" } label: { Image(systemName: "xmark.circle.fill") }
                            .accessibilityLabel("清除搜索")
                    }
                }.font(.subheadline).padding(.horizontal, 12).frame(height: 34)
                 .background(Color(.secondarySystemBackground), in: Capsule())
                if let backspace {
                    Button(action: backspace) { Image(systemName: "delete.left").frame(width: 38, height: 38) }
                        .accessibilityLabel("删除末尾字符")
                }
            }.padding(.horizontal, 6)
            ScrollView {
                if search.trimmed.isEmpty {
                    HStack {
                        ForEach(ChatEmoji.items.filter { $0.daily == true }) { emoji in tile(emoji) }
                        Spacer(minLength: 0)
                    }.padding(.horizontal, 6)
                }
                if !space.recentEmoji.isEmpty && search.trimmed.isEmpty {
                    HStack {
                        ForEach(space.recentEmoji) { emoji in tile(emoji, recent: true) }
                        Spacer(minLength: 0)
                    }.padding(.horizontal, 6)
                    Divider()
                }
                LazyVGrid(columns: columns, spacing: 5) {
                    ForEach(matches) { emoji in tile(emoji) }
                }.padding(.horizontal, 6)
                if matches.isEmpty { Text("没有匹配的表情").font(.footnote).foregroundStyle(.secondary) }
            }.scrollDismissesKeyboard(.interactively)
        }
    }

    private func tile(_ emoji: ChatEmoji, recent: Bool = false) -> some View {
        let value = responding ? emoji.reaction : emoji.draftToken
        return Button {
            if emoji.daily != true {
                space.recentEmoji.removeAll { $0.id == emoji.id }
                space.recentEmoji = [emoji] + space.recentEmoji.prefix(5)
            }
            choose(value)
        } label: {
            Group {
                if let image = emoji.image {
                    Image(uiImage: image).resizable().scaledToFit().frame(width: 30, height: 30)
                } else { Text(emoji.label).font(.caption) }
            }.frame(minWidth: 40, maxWidth: .infinity, minHeight: 44)
             .background(selected.contains(value) ? Color.wao.opacity(0.12) : Color.clear, in: RoundedRectangle(cornerRadius: 10))
        }.accessibilityLabel(emoji.label).accessibilityIdentifier((recent ? "recent-" : "emoji-") + emoji.key)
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

    static func message(_ body: String, rich: String?) -> Text {
        parts(body, rich: rich).reduce(Text("")) { line, part in
            guard let image = part.1?.image else { return line + Text(verbatim: part.0) }
            return line + Text(Image(uiImage: image)).baselineOffset(-4)
        }
    }
}
