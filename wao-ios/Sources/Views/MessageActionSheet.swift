import SwiftUI

enum FeishuSheetPalette {
    static let background = Color(red: 245/255, green: 246/255, blue: 247/255)
    static let card = Color.white
    static let ink = Color(red: 31/255, green: 35/255, blue: 41/255)
    static let mutedInk = Color(red: 143/255, green: 149/255, blue: 158/255)
    /// WCAG AA (4.83:1 on white) micro-label ink for quick-reaction "常用" (#6B7280)
    static let quickLabelInk = Color(red: 107/255, green: 114/255, blue: 128/255)
    static let divider = Color(red: 235/255, green: 237/255, blue: 240/255)
    static let pillFill = Color(red: 232/255, green: 234/255, blue: 237/255)
    static let destructive = Color(red: 217/255, green: 48/255, blue: 37/255)
}

struct MessageActionSheet: View {
    let message: Message
    let mine: Bool
    let files: [Attachment]
    let reactions: [Reaction]
    let me: String
    let quickReactions: [ChatEmoji]
    let hasOwnTodo: Bool
    let hasOwnNote: Bool
    var allowBranchReply: Bool = true
    let onQuickReact: (ChatEmoji) -> Void
    let onMoreEmoji: () -> Void
    let onSelectAction: (ChatMessageMenuItem) -> Void
    let onDismiss: () -> Void

    private var quickEmojis: [ChatEmoji] {
        let source = quickReactions.isEmpty
            ? QuickReactionEngine.resolve(state: .empty)
            : quickReactions
        return Array(source.prefix(QuickReactionEngine.maxQuickReactions))
    }

    private var myReactionValues: Set<String> {
        Set(reactions.filter { $0.memberId == me }.map(\.emoji))
    }

    private var menuLayout: ChatMessageMenuLayout {
        ChatMessageMenuModel.layout(
            for: message,
            mine: mine,
            files: files,
            hasOwnTodo: hasOwnTodo,
            hasOwnNote: hasOwnNote,
            selecting: false,
            allowBranchReply: allowBranchReply
        )
    }

    private var hasDualCopy: Bool {
        menuLayout.allItems.contains { $0.kind == .copyMarkdown }
    }

    private var detents: Set<PresentationDetent> {
        if message.recalled {
            return [.height(140), .medium]
        }
        return hasDualCopy ? [.fraction(0.68), .large] : [.fraction(0.62), .large]
    }

    var body: some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(spacing: 10) {
                if !message.recalled {
                    quickReactionRow
                        .padding(.top, 16)
                        .padding(.bottom, 4)
                }

                if !menuLayout.quickCards.isEmpty {
                    quickCardGrid
                }

                ForEach(menuLayout.sections) { section in
                    groupedCard(section)
                }
            }
            .padding(.top, message.recalled ? 20 : 0)
            .padding(.horizontal, 14)
            .padding(.bottom, 24)
        }
        .background(FeishuSheetPalette.background.ignoresSafeArea())
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("messageActionSheet")
        .presentationDetents(detents)
        .presentationDragIndicator(.visible)
        .presentationCornerRadius(20)
        .presentationBackground(FeishuSheetPalette.background)
        .preferredColorScheme(.light)
    }

    private var quickReactionRow: some View {
        HStack(spacing: 8) {
            Text("常用")
                .font(.caption.weight(.medium))
                .foregroundStyle(FeishuSheetPalette.quickLabelInk)
                .padding(.leading, 4)

            ForEach(quickEmojis) { emoji in
                let active = myReactionValues.contains(emoji.reaction)
                Button {
                    #if os(iOS)
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    #endif
                    onQuickReact(emoji)
                } label: {
                    Group {
                        if let image = emoji.image {
                            Image(uiImage: image)
                                .resizable()
                                .scaledToFit()
                                .frame(width: 30, height: 30)
                        } else {
                            Text(emoji.label)
                                .font(.caption)
                                .foregroundStyle(FeishuSheetPalette.ink)
                                .lineLimit(1)
                        }
                    }
                    .frame(maxWidth: .infinity, minHeight: 46)
                    .background(
                        active ? Color.wao.opacity(0.14) : FeishuSheetPalette.background.opacity(0.65),
                        in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                    )
                    .overlay {
                        if active {
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .stroke(Color.wao.opacity(0.45), lineWidth: 1)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(emoji.label)
                .accessibilityIdentifier("quickEmoji-\(emoji.key)")
            }

            Button(action: onMoreEmoji) {
                Image(systemName: "ellipsis")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(FeishuSheetPalette.ink)
                    .frame(width: 44, height: 46)
                    .background(FeishuSheetPalette.pillFill.opacity(0.8), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("更多表情")
            .accessibilityIdentifier("messageAction-moreEmoji")
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(FeishuSheetPalette.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("quickReactionRow")
    }

    private var quickCardGrid: some View {
        HStack(spacing: 8) {
            ForEach(menuLayout.quickCards) { item in
                quickCardTile(item)
            }
        }
    }

    private func quickCardTile(_ item: ChatMessageMenuItem) -> some View {
        let fg: Color = item.isDestructive
            ? FeishuSheetPalette.destructive
            : (item.isDisabled ? FeishuSheetPalette.mutedInk : (item.isActive ? Color.wao : FeishuSheetPalette.ink))
        let fill: Color = item.isActive ? Color.wao.opacity(0.08) : FeishuSheetPalette.card
        return Button {
            #if os(iOS)
            if item.isActive {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
            }
            #endif
            onSelectAction(item)
        } label: {
            VStack(spacing: 7) {
                Image(systemName: item.systemImage)
                    .font(.system(size: 20, weight: item.isActive ? .medium : .regular))
                    .foregroundStyle(fg)
                    .frame(height: 24)
                Text(item.shortTitle)
                    .font(.system(size: 12.5, weight: item.isActive ? .medium : .regular))
                    .foregroundStyle(fg)
                    .lineLimit(1)
                    .minimumScaleFactor(0.84)
            }
            .frame(maxWidth: .infinity, minHeight: 74)
            .padding(.horizontal, 4)
            .background(fill, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay {
                if item.isActive {
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .stroke(Color.wao.opacity(0.28), lineWidth: 1)
                }
            }
            .opacity(item.isDisabled ? 0.55 : 1)
            .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(item.isDisabled)
        .accessibilityLabel(item.title)
        .accessibilityIdentifier("messageAction-\(item.kind.rawValue)")
    }

    private func groupedCard(_ section: ChatMessageMenuSection) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(section.items.enumerated()), id: \.element.id) { index, item in
                listRow(item)
                if index < section.items.count - 1 {
                    Rectangle()
                        .fill(FeishuSheetPalette.divider)
                        .frame(height: 0.5)
                        .padding(.leading, 52)
                }
            }
        }
        .background(FeishuSheetPalette.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func listRow(_ item: ChatMessageMenuItem) -> some View {
        let fg: Color = item.isDestructive
            ? FeishuSheetPalette.destructive
            : (item.isDisabled ? FeishuSheetPalette.mutedInk : FeishuSheetPalette.ink)
        return Button {
            onSelectAction(item)
        } label: {
            HStack(spacing: 14) {
                Image(systemName: item.systemImage)
                    .font(.system(size: 18, weight: .regular))
                    .foregroundStyle(fg)
                    .frame(width: 24, alignment: .center)
                Text(item.title)
                    .font(.system(size: 16, weight: .regular))
                    .foregroundStyle(fg)
                    .lineLimit(1)
                Spacer(minLength: 8)
                if item.isDisabled {
                    Text("已完成")
                        .font(.caption)
                        .foregroundStyle(FeishuSheetPalette.mutedInk)
                }
            }
            .padding(.horizontal, 16)
            .frame(minHeight: 52)
            .contentShape(Rectangle())
            .opacity(item.isDisabled ? 0.72 : 1)
        }
        .buttonStyle(.plain)
        .disabled(item.isDisabled)
        .accessibilityLabel(item.title)
        .accessibilityIdentifier("messageAction-\(item.kind.rawValue)")
    }
}
