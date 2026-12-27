import SwiftUI
#if os(iOS)

/// 原生 `@` 补全候选列表：严格统一普通群成员行与数字分身行的 32pt 头像槽与 54pt 文本左缘对齐。
struct ChatMentionPickerView: View {
    let roomId: String
    var isDirect: Bool = false
    let candidates: [ChatMentionCandidate]
    var showAddTwinGuide: Bool = false
    let onSelect: (ChatMentionCandidate) -> Void
    var onAddTwin: (() -> Void)? = nil

    private static let leadingPad: CGFloat = 12
    private static let avatarSize: CGFloat = 32
    private static let columnGap: CGFloat = 10
    private static let textLeading: CGFloat = leadingPad + avatarSize + columnGap // 54pt

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(isDirect ? "提及对方与数字分身" : "提及群成员与数字分身")
                .font(.caption2.weight(.medium))
                .foregroundStyle(OrcaTwinPalette.mutedInk)
                .padding(.horizontal, Self.leadingPad)
                .padding(.top, 8)
                .padding(.bottom, 5)

            Divider()
                .background(OrcaTwinPalette.bubbleBorder)

            if !candidates.isEmpty {
                if candidates.count > 4 {
                    ScrollView(.vertical, showsIndicators: true) {
                        candidateRows
                    }
                    .frame(maxHeight: 212)
                } else {
                    candidateRows
                }
            }

            if showAddTwinGuide, let onAddTwin {
                if !candidates.isEmpty {
                    Divider()
                        .background(OrcaTwinPalette.bubbleBorder)
                }
                Button(action: onAddTwin) {
                    addTwinGuideRow
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("mentionAddDirectTwinGuide")
            }
        }
        .background(Color.white, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(OrcaTwinPalette.subtleBorder, lineWidth: 1)
        }
        .shadow(color: Color.black.opacity(0.06), radius: 10, y: 3)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("mentionPicker")
    }

    private var candidateRows: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(candidates.enumerated()), id: \.element.id) { index, candidate in
                Button {
                    onSelect(candidate)
                } label: {
                    row(candidate)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("mentionOption-\(candidate.id)")

                if index < candidates.count - 1 {
                    Divider()
                        .background(OrcaTwinPalette.bubbleBorder)
                        .padding(.leading, Self.textLeading)
                }
            }
        }
    }

    private var addTwinGuideRow: some View {
        HStack(alignment: .center, spacing: Self.columnGap) {
            ZStack {
                RoundedRectangle(cornerRadius: Self.avatarSize * 0.34, style: .continuous)
                    .fill(Color.wao.opacity(0.10))
                Image(systemName: "sparkles")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Color.wao)
            }
            .frame(width: Self.avatarSize, height: Self.avatarSize)
            .overlay {
                RoundedRectangle(cornerRadius: Self.avatarSize * 0.34, style: .continuous)
                    .stroke(Color.wao.opacity(0.22), lineWidth: 0.75)
            }

            VStack(alignment: .leading, spacing: 2) {
                Text("+ 接入我的 Orca 数字分身")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Color.wao)
                    .lineLimit(1)
                Text("接入后可在当前会话 @ 召唤，结果双方共享可见")
                    .font(.caption2)
                    .foregroundStyle(OrcaTwinPalette.mutedInk)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            Image(systemName: "chevron.right")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(Color.wao.opacity(0.75))
        }
        .padding(.leading, Self.leadingPad)
        .padding(.trailing, 12)
        .frame(minHeight: 48)
        .contentShape(Rectangle())
    }

    private func row(_ candidate: ChatMentionCandidate) -> some View {
        HStack(alignment: .center, spacing: Self.columnGap) {
            avatarSlot(candidate)
                .frame(width: Self.avatarSize, height: Self.avatarSize)

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(candidate.name)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(candidate.isPaused ? OrcaTwinPalette.mutedInk : OrcaTwinPalette.ink)
                        .lineLimit(1)

                    if candidate.isTwin {
                        Text("分身")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(candidate.isPaused ? OrcaTwinPalette.mutedInk : Color.wao)
                            .padding(.horizontal, 5.5)
                            .padding(.vertical, 1.5)
                            .background(
                                candidate.isPaused
                                    ? OrcaTwinPalette.noticeBg
                                    : Color.wao.opacity(0.11),
                                in: Capsule()
                            )
                    }
                }

                Text(subtitle(for: candidate))
                    .font(.caption2)
                    .foregroundStyle(OrcaTwinPalette.mutedInk)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            if candidate.isTwin {
                HStack(spacing: 4) {
                    Circle()
                        .fill(candidate.isOnline ? OrcaTwinPalette.onlineGreen : OrcaTwinPalette.offlineGray)
                        .frame(width: 6.5, height: 6.5)
                    Text(candidate.statusText)
                        .font(.caption)
                        .foregroundStyle(
                            candidate.isOnline
                                ? Color(red: 22/255, green: 138/255, blue: 68/255)
                                : OrcaTwinPalette.mutedInk
                        )
                        .lineLimit(1)
                }
                .fixedSize()
            }
        }
        .padding(.leading, Self.leadingPad)
        .padding(.trailing, 12)
        .frame(minHeight: 48)
        .contentShape(Rectangle())
        .opacity(candidate.isPaused ? 0.72 : 1.0)
    }

    @ViewBuilder
    private func avatarSlot(_ candidate: ChatMentionCandidate) -> some View {
        if candidate.isTwin {
            let tint: Color = candidate.isPaused ? OrcaTwinPalette.offlineGray : Color.wao
            ZStack {
                if let version = candidate.avatarVersion, version > 0 {
                    Avatar(
                        name: candidate.name,
                        size: Self.avatarSize,
                        source: candidate.sourceId,
                        version: version,
                        botRoom: roomId
                    )
                    .saturation(candidate.isPaused ? 0 : 1)
                } else {
                    RoundedRectangle(cornerRadius: Self.avatarSize * 0.34, style: .continuous)
                        .fill(tint.opacity(candidate.isPaused ? 0.14 : 0.13))
                    Image(systemName: "sparkles")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(tint)
                }
            }
            .frame(width: Self.avatarSize, height: Self.avatarSize)
            .overlay {
                RoundedRectangle(cornerRadius: Self.avatarSize * 0.34, style: .continuous)
                    .stroke(tint.opacity(0.24), lineWidth: 0.75)
            }
            .overlay(alignment: .bottomTrailing) {
                Circle()
                    .fill(candidate.isOnline ? OrcaTwinPalette.onlineGreen : OrcaTwinPalette.offlineGray)
                    .frame(width: 9, height: 9)
                    .overlay(Circle().stroke(Color.white, lineWidth: 1.5))
                    .offset(x: 2, y: 2)
            }
        } else {
            Avatar(
                name: candidate.name,
                size: Self.avatarSize,
                source: candidate.sourceId,
                version: candidate.avatarVersion
            )
            .frame(width: Self.avatarSize, height: Self.avatarSize)
        }
    }

    private func subtitle(for candidate: ChatMentionCandidate) -> String {
        if candidate.isTwin {
            if let owner = candidate.ownerName?.trimmed, !owner.isEmpty {
                return "主人：\(owner)"
            }
            return "Orca 数字分身"
        }
        return isDirect ? "当前会话" : "群成员"
    }
}
#endif
