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
        let recent = displayedRecent ?? space.recentEmoji
        VStack(spacing: 4) {
            HStack(spacing: 2) {
                LazyVGrid(columns: dailyColumns, spacing: 2) {
                    ForEach(ChatEmoji.items.filter { $0.daily == true }) { emoji in tile(emoji) }
                }.frame(maxWidth: .infinity)
                if let backspace {
                    Button(action: backspace) { Image(systemName: "delete.left").frame(width: 44, height: 44) }
                        .accessibilityLabel("删除末尾字符")
                }
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 4) {
                    Text("最近使用").font(.footnote).foregroundStyle(.secondary)
                    LazyVGrid(columns: columns, spacing: 2) {
                        ForEach(recent) { emoji in tile(emoji, recent: true) }
                    }
                    Text("默认表情").font(.footnote).foregroundStyle(.secondary)
                    LazyVGrid(columns: columns, spacing: 2) {
                        ForEach(ChatEmoji.items.filter { $0.daily != true }) { emoji in tile(emoji) }
                    }
                }
            }
        }
        .onAppear {
            displayedRecent = space.recentEmoji
        }
    }

    private func tile(_ emoji: ChatEmoji, recent: Bool = false) -> some View {
        let value = responding ? emoji.reaction : emoji.draftToken
        return Button {
            if displayedRecent == nil { displayedRecent = space.recentEmoji }
            space.rememberEmoji(emoji)
            choose(value)
        } label: {
            Group {
                if let image = emoji.image {
                    Image(uiImage: image).resizable().scaledToFit().frame(width: 30, height: 30)
                } else { Text(emoji.label).font(.caption) }
            }.frame(minWidth: 40, maxWidth: .infinity, minHeight: 44)
             .contentShape(Rectangle())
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
