import SwiftUI

enum TypingPalette {
    static let accent = Color.wao
    static let headerText = Color(red: 58/255, green: 78/255, blue: 194/255)       // #3A4EC2 (>= 6.1:1 on #EEF2FF)
    static let headerPillFill = Color(red: 238/255, green: 242/255, blue: 255/255) // #EEF2FF
    static let headerPillBorder = Color(red: 199/255, green: 210/255, blue: 254/255) // #C7D2FE
    static let dotColor = Color.wao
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
