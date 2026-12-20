import SwiftUI

struct MessageActionSheet: View {
    let message: Message
    let mine: Bool
    let files: [Attachment]
    let reactions: [Reaction]
    let me: String
    let recentEmoji: [ChatEmoji]
    let hasOwnTodo: Bool
    let hasOwnNote: Bool
    let onQuickReact: (ChatEmoji) -> Void
    let onMoreEmoji: () -> Void
    let onSelectAction: (ChatMessageMenuItem) -> Void
    let onDismiss: () -> Void

    @State private var dragOffset: CGFloat = 0

    private var quickEmojis: [ChatEmoji] {
        Array(recentEmoji.prefix(6))
    }

    private var myReactionValues: Set<String> {
        Set(reactions.filter { $0.memberId == me }.map(\.emoji))
    }

    private var menuItems: [ChatMessageMenuItem] {
        ChatMessageMenuModel.items(
            for: message,
            mine: mine,
            files: files,
            hasOwnTodo: hasOwnTodo,
            hasOwnNote: hasOwnNote,
            selecting: false
        )
    }

    private var columns: [GridItem] {
        let count = menuItems.count > 8 ? 3 : 4
        return Array(repeating: GridItem(.flexible(), spacing: 8), count: count)
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            Color.black.opacity(0.28)
                .ignoresSafeArea()
                .onTapGesture(perform: onDismiss)
                .accessibilityLabel("关闭操作菜单")

            VStack(spacing: 12) {
                Capsule()
                    .fill(Color.secondary.opacity(0.35))
                    .frame(width: 36, height: 4)
                    .padding(.top, 8)

                HStack(spacing: 8) {
                    Text("\(message.author)：\(message.summary)")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Button(action: onDismiss) {
                        Image(systemName: "xmark.circle.fill")
                            .font(.title3)
                            .foregroundStyle(.secondary)
                            .frame(width: 32, height: 32)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("关闭")
                }

                // Quick reaction strip (6 recent emojis + expand button)
                HStack(spacing: 6) {
                    ForEach(quickEmojis) { emoji in
                        let active = myReactionValues.contains(emoji.reaction)
                        Button {
                            onQuickReact(emoji)
                        } label: {
                            Group {
                                if let image = emoji.image {
                                    Image(uiImage: image)
                                        .resizable()
                                        .scaledToFit()
                                        .frame(width: 28, height: 28)
                                } else {
                                    Text(emoji.label)
                                        .font(.caption2)
                                        .lineLimit(1)
                                }
                            }
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .background(
                                active ? Color.wao.opacity(0.16) : Color(.tertiarySystemGroupedBackground),
                                in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                            )
                            .overlay {
                                if active {
                                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                                        .stroke(Color.wao.opacity(0.45), lineWidth: 1)
                                }
                            }
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(emoji.label)
                        .accessibilityIdentifier("quickEmoji-\(emoji.key)")
                    }

                    Button(action: onMoreEmoji) {
                        Image(systemName: "plus")
                            .font(.body.weight(.semibold))
                            .foregroundStyle(.primary)
                            .frame(width: 44, height: 44)
                            .background(
                                Color(.tertiarySystemGroupedBackground),
                                in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                            )
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("更多表情")
                    .accessibilityIdentifier("messageAction-moreEmoji")
                }

                Divider().opacity(0.45)

                // Compact 2x4 grid: copy sits top-left, destructive recall sits bottom-right
                LazyVGrid(columns: columns, spacing: 8) {
                    ForEach(menuItems) { item in
                        actionTile(item)
                    }
                }
                .padding(.bottom, 6)
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 10)
            .frame(maxWidth: .infinity)
            .background {
                UnevenRoundedRectangle(
                    topLeadingRadius: 20,
                    bottomLeadingRadius: 0,
                    bottomTrailingRadius: 0,
                    topTrailingRadius: 20,
                    style: .continuous
                )
                .fill(Color(.secondarySystemGroupedBackground))
                .ignoresSafeArea(edges: .bottom)
                .shadow(color: Color.black.opacity(0.18), radius: 16, y: -4)
            }
            .offset(y: max(0, dragOffset))
            .gesture(
                DragGesture(minimumDistance: 8)
                    .onChanged { value in
                        if value.translation.height > 0 {
                            dragOffset = value.translation.height
                        }
                    }
                    .onEnded { value in
                        if value.translation.height > 60 || value.predictedEndTranslation.height > 140 {
                            onDismiss()
                        } else {
                            withAnimation(.spring(duration: 0.25)) {
                                dragOffset = 0
                            }
                        }
                    }
            )
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("messageActionSheet")
        }
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }

    private func actionTile(_ item: ChatMessageMenuItem) -> some View {
        let fg: Color = item.isDestructive ? .red : (item.isDisabled ? .secondary : .primary)
        let bg: Color = item.isDestructive
            ? Color.red.opacity(0.10)
            : Color(.tertiarySystemGroupedBackground)
        return Button {
            onSelectAction(item)
        } label: {
            VStack(spacing: 6) {
                Image(systemName: item.systemImage)
                    .font(.title3)
                    .symbolRenderingMode(.hierarchical)
                    .foregroundStyle(fg)
                Text(item.title)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(fg)
                    .lineLimit(1)
                    .minimumScaleFactor(0.82)
            }
            .frame(maxWidth: .infinity, minHeight: 64)
            .padding(.horizontal, 4)
            .background(bg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay {
                if item.isDestructive {
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .stroke(Color.red.opacity(0.22), lineWidth: 1)
                }
            }
            .opacity(item.isDisabled ? 0.58 : 1)
        }
        .buttonStyle(.plain)
        .disabled(item.isDisabled)
        .accessibilityLabel(item.title)
        .accessibilityIdentifier("messageAction-\(item.kind.rawValue)")
    }
}
