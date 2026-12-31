import SwiftUI

enum DirectCallBubblePalette {
    static let primaryInk = Color(
        red: Double(DirectCallColorTokens.primaryInk.r) / 255.0,
        green: Double(DirectCallColorTokens.primaryInk.g) / 255.0,
        blue: Double(DirectCallColorTokens.primaryInk.b) / 255.0
    )
    static let canceledInk = Color(
        red: Double(DirectCallColorTokens.canceledInk.r) / 255.0,
        green: Double(DirectCallColorTokens.canceledInk.g) / 255.0,
        blue: Double(DirectCallColorTokens.canceledInk.b) / 255.0
    )
    static let captionInk = Color(
        red: Double(DirectCallColorTokens.captionInk.r) / 255.0,
        green: Double(DirectCallColorTokens.captionInk.g) / 255.0,
        blue: Double(DirectCallColorTokens.captionInk.b) / 255.0
    )
    static let activePreviewInk = Color(
        red: Double(DirectCallColorTokens.activePreviewInk.r) / 255.0,
        green: Double(DirectCallColorTokens.activePreviewInk.g) / 255.0,
        blue: Double(DirectCallColorTokens.activePreviewInk.b) / 255.0
    )
    static let liveDotGreen = Color(
        red: Double(DirectCallColorTokens.liveDotGreen.r) / 255.0,
        green: Double(DirectCallColorTokens.liveDotGreen.g) / 255.0,
        blue: Double(DirectCallColorTokens.liveDotGreen.b) / 255.0
    )
    static let incomingBorder = Color(red: 235/255, green: 237/255, blue: 240/255)
}

/// Restrained live indicator dot: static under Reduce Motion or frozen test clock,
/// soft gentle breathing halo during live active calls.
private struct DirectCallLiveDot: View {
    let animate: Bool
    var onTintedBubble: Bool = false
    @State private var pulse = false

    var body: some View {
        ZStack {
            Circle()
                .fill(
                    DirectCallBubblePalette.liveDotGreen.opacity(
                        animate
                            ? (pulse ? 0.08 : (onTintedBubble ? 0.14 : 0.20))
                            : (onTintedBubble ? 0.13 : 0.16)
                    )
                )
                .frame(width: 12, height: 12)
                .scaleEffect(animate && pulse ? 1.18 : 1.0)
            Circle()
                .fill(DirectCallBubblePalette.liveDotGreen)
                .frame(width: 6.5, height: 6.5)
                .overlay {
                    if onTintedBubble {
                        Circle()
                            .strokeBorder(Color.white.opacity(0.68), lineWidth: 0.75)
                    }
                }
        }
        .frame(width: 12, height: 12)
        .onAppear {
            guard animate else { return }
            withAnimation(.easeInOut(duration: 1.8).repeatForever(autoreverses: true)) {
                pulse = true
            }
        }
        .accessibilityHidden(true)
    }
}

/// Minimalist WeChat-inspired direct call record bubble (393pt light-mode locked).
/// Monochrome wireframe SF Symbols (`video` / `phone` / `display`), monospaced digits,
/// WCAG AA >= 4.5:1 contrast on both incoming white and outgoing tinted bubbles.
struct DirectCallBubbleView: View {
    let seq: Int
    let record: DirectCallRecord
    let mine: Bool
    var isHighlighted: Bool = false
    var referenceDate: Date? = nil
    var onTapActive: (() -> Void)? = nil

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var foregroundColor: Color {
        record.status == .canceled
            ? DirectCallBubblePalette.canceledInk
            : DirectCallBubblePalette.primaryInk
    }

    private var bubbleShape: RoundedRectangle {
        RoundedRectangle(cornerRadius: 16, style: .continuous)
    }

    var body: some View {
        Group {
            if record.status == .active && referenceDate == nil && !DirectCallClock.isFrozen {
                TimelineView(.periodic(from: .now, by: 1.0)) { context in
                    bubbleContent(now: context.date, animateLiveDot: !reduceMotion)
                }
            } else {
                bubbleContent(
                    now: referenceDate ?? DirectCallClock.now(),
                    animateLiveDot: false
                )
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, 13)
        .padding(.vertical, 10)
        .background(
            mine ? Color.wao.opacity(0.13) : Color.white,
            in: bubbleShape
        )
        .overlay {
            if isHighlighted {
                bubbleShape.stroke(Color.wao, lineWidth: 1.5)
            } else if !mine {
                bubbleShape.stroke(DirectCallBubblePalette.incomingBorder, lineWidth: 0.75)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(record.accessibilityLabel(now: referenceDate ?? DirectCallClock.now()))
        .accessibilityIdentifier("directCallBubble-\(seq)")
        .contentShape(bubbleShape)
        .onTapGesture {
            if record.status == .active {
                onTapActive?()
            }
        }
    }

    @ViewBuilder
    private func bubbleContent(now: Date, animateLiveDot: Bool) -> some View {
        if record.status == .active {
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .center, spacing: 0) {
                    DirectCallLiveDot(animate: animateLiveDot, onTintedBubble: mine)
                    Spacer().frame(width: 7)
                    Text(record.bubblePrimaryText(now: now))
                        .font(.callout.weight(.medium))
                        .monospacedDigit()
                        .foregroundStyle(DirectCallBubblePalette.primaryInk)
                        .lineLimit(1)
                        .minimumScaleFactor(0.9)
                    Spacer().frame(width: 9)
                    modeIcon(color: DirectCallBubblePalette.primaryInk)
                }
                if let subtitle = record.bubbleSubtitleText {
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(DirectCallBubblePalette.captionInk)
                        .lineLimit(1)
                }
            }
        } else {
            HStack(alignment: .center, spacing: 8) {
                Text(record.bubblePrimaryText(now: now))
                    .font(.callout)
                    .monospacedDigit()
                    .foregroundStyle(foregroundColor)
                    .lineLimit(1)
                    .minimumScaleFactor(0.9)
                modeIcon(color: foregroundColor)
            }
        }
    }

    private func modeIcon(color: Color) -> some View {
        Image(systemName: record.mode.symbolName)
            .font(.system(size: 16.5, weight: .regular))
            .symbolRenderingMode(.monochrome)
            .foregroundStyle(color)
            .frame(width: 20, height: 18, alignment: .center)
            .offset(y: record.mode == .screen ? -0.5 : 0)
            .accessibilityHidden(true)
    }
}
