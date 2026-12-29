import SwiftUI

enum TypingPalette {
    static let accent = Color.wao
    static let headerText = Color(red: 58/255, green: 78/255, blue: 194/255)       // #3A4EC2 (>= 6.1:1 on #EEF2FF)
    static let headerPillFill = Color(red: 238/255, green: 242/255, blue: 255/255) // #EEF2FF
    static let headerPillBorder = Color(red: 199/255, green: 210/255, blue: 254/255) // #C7D2FE
    static let bubbleFill = Color.white
    static let bubbleBorder = Color(red: 226/255, green: 231/255, blue: 245/255)
    static let dotColor = Color.wao
    static let groupCaptionInk = PresencePalette.secondaryInk
}

struct TypingDotsView: View {
    var dotSize: CGFloat = 5
    var spacing: CGFloat = 3.5
    var color: Color = TypingPalette.dotColor
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let staticOpacities: [Double] = [0.95, 0.65, 0.42]

    var body: some View {
        if reduceMotion {
            HStack(spacing: spacing) {
                ForEach(0..<3, id: \.self) { index in
                    Circle()
                        .fill(color.opacity(Self.staticOpacities[index]))
                        .frame(width: dotSize, height: dotSize)
                }
            }
            .accessibilityHidden(true)
        } else {
            TimelineView(.animation(minimumInterval: 1.0 / 24.0)) { context in
                let elapsed = context.date.timeIntervalSinceReferenceDate
                let cycle = elapsed.truncatingRemainder(dividingBy: 1.2) / 1.2
                HStack(spacing: spacing) {
                    ForEach(0..<3, id: \.self) { index in
                        let phase = (cycle - Double(index) * 0.18 + 1.0).truncatingRemainder(dividingBy: 1.0)
                        let wave = 0.5 - 0.5 * cos(phase * 2.0 * .pi)
                        Circle()
                            .fill(color)
                            .frame(width: dotSize, height: dotSize)
                            .opacity(0.45 + 0.55 * wave)
                            .scaleEffect(0.82 + 0.24 * wave)
                            .offset(y: 0.4 - 1.8 * wave)
                    }
                }
            }
            .accessibilityHidden(true)
        }
    }
}

struct TypingHeaderPill: View {
    let text: String

    var body: some View {
        HStack(spacing: 4) {
            TypingDotsView(dotSize: 3.5, spacing: 2, color: TypingPalette.headerText)
            Text(text)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(TypingPalette.headerText)
                .lineLimit(1)
                .truncationMode(.tail)
                .accessibilityIdentifier("chatHeaderTyping")
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 2)
        .frame(height: 19)
        .background(TypingPalette.headerPillFill, in: Capsule())
        .overlay(Capsule().stroke(TypingPalette.headerPillBorder, lineWidth: 0.75))
    }
}

struct GroupConversationHeaderTitle: View {
    let title: String
    let typingText: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: 2) {
            Text(title)
                .font(.headline)
                .foregroundStyle(FeishuSheetPalette.ink)
                .lineLimit(1)
            if let typingText, !typingText.isEmpty {
                TypingHeaderPill(text: typingText)
                    .transition(.opacity)
            }
        }
        .frame(maxWidth: 210, minHeight: 44, maxHeight: 44)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.18), value: typingText)
    }
}

struct ChatTypingBubbleRow: View {
    let roomId: String
    let isDirect: Bool
    let typers: [ActiveTyper]
    @EnvironmentObject private var space: Workspace

    private var caption: String? {
        isDirect ? nil : TypingPresentation.bubbleCaption(typers: typers)
    }

    private var accessibilityText: String {
        TypingPresentation.headerText(typers: typers, isDirect: isDirect) ?? "正在输入..."
    }

    @ViewBuilder
    private var avatarCluster: some View {
        if typers.count >= 2 && !isDirect {
            HStack(spacing: -10) {
                ForEach(Array(typers.prefix(2))) { typer in
                    let person = space.person(in: roomId, member: typer.memberId)
                    let displayName = TypingPresentation.displayName(for: typer)
                    Avatar(
                        name: displayName,
                        size: 26,
                        source: typer.memberId,
                        version: person?.avatarVersion
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 26 * 0.36, style: .continuous)
                            .stroke(FeishuSheetPalette.background, lineWidth: 1.5)
                    )
                }
            }
            .frame(minWidth: 34, alignment: .leading)
            .accessibilityHidden(true)
        } else if let first = typers.first {
            let person = space.person(in: roomId, member: first.memberId)
            let displayName = TypingPresentation.displayName(for: first)
            Avatar(
                name: displayName,
                size: 34,
                source: first.memberId,
                version: person?.avatarVersion
            )
            .accessibilityHidden(true)
        }
    }

    var body: some View {
        if !typers.isEmpty {
            HStack(alignment: isDirect ? .center : .bottom, spacing: 8) {
                avatarCluster
                VStack(alignment: .leading, spacing: 4) {
                    if let caption {
                        Text(caption)
                            .font(.caption.weight(.medium))
                            .foregroundStyle(TypingPalette.groupCaptionInk)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                    HStack(spacing: 0) {
                        TypingDotsView(dotSize: 6, spacing: 5, color: TypingPalette.dotColor)
                    }
                    .padding(.horizontal, 14)
                    .frame(minHeight: 34)
                    .background(
                        TypingPalette.bubbleFill,
                        in: RoundedRectangle(cornerRadius: 16, style: .continuous)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 16, style: .continuous)
                            .stroke(TypingPalette.bubbleBorder, lineWidth: 0.75)
                    )
                    .shadow(color: Color.black.opacity(0.035), radius: 3, y: 1)
                }
                Spacer(minLength: 40)
            }
            .padding(.top, 2)
            .accessibilityElement(children: .combine)
            .accessibilityLabel(accessibilityText)
            .accessibilityIdentifier("chatTypingBubble")
        }
    }
}
