import SwiftUI
#if os(iOS)
import UIKit
#endif

enum TodoTheme {
    static let pageBackground = Color(.systemGroupedBackground)
    static let cardBackground = Color(.secondarySystemGroupedBackground)
    static let chipBackground = Color(.tertiarySystemGroupedBackground)
    static let separator = Color(.separator).opacity(0.45)

    static let l2TitleInk = Color(
        red: Double(TodoColorTokens.l2TitleInk.r) / 255.0,
        green: Double(TodoColorTokens.l2TitleInk.g) / 255.0,
        blue: Double(TodoColorTokens.l2TitleInk.b) / 255.0
    )
    static let l3TitleInk = Color(
        red: Double(TodoColorTokens.l3TitleInk.r) / 255.0,
        green: Double(TodoColorTokens.l3TitleInk.g) / 255.0,
        blue: Double(TodoColorTokens.l3TitleInk.b) / 255.0
    )
    static let hintInk = Color(
        red: Double(TodoColorTokens.hintInk.r) / 255.0,
        green: Double(TodoColorTokens.hintInk.g) / 255.0,
        blue: Double(TodoColorTokens.hintInk.b) / 255.0
    )
    static let placeholderInk = Color(
        red: Double(TodoColorTokens.placeholderInk.r) / 255.0,
        green: Double(TodoColorTokens.placeholderInk.g) / 255.0,
        blue: Double(TodoColorTokens.placeholderInk.b) / 255.0
    )
    static let quickAddDisabledBackground = Color(
        red: Double(TodoColorTokens.quickAddDisabledBackground.r) / 255.0,
        green: Double(TodoColorTokens.quickAddDisabledBackground.g) / 255.0,
        blue: Double(TodoColorTokens.quickAddDisabledBackground.b) / 255.0
    )
    static let quickAddDisabledIcon = Color(
        red: Double(TodoColorTokens.quickAddDisabledIcon.r) / 255.0,
        green: Double(TodoColorTokens.quickAddDisabledIcon.g) / 255.0,
        blue: Double(TodoColorTokens.quickAddDisabledIcon.b) / 255.0
    )
    static let swipePriorityAmber = Color(
        red: Double(TodoColorTokens.swipePriorityAmber.r) / 255.0,
        green: Double(TodoColorTokens.swipePriorityAmber.g) / 255.0,
        blue: Double(TodoColorTokens.swipePriorityAmber.b) / 255.0
    )

    /// List hierarchy title color: depth 0 (L1) = primary, depth 1 (L2) = #595959, depth >= 2 (L3) = #6B7280.
    static func listTitleColor(forDepth depth: Int, done: Bool) -> Color {
        if done { return .secondary }
        switch max(0, depth) {
        case 0: return .primary
        case 1: return l2TitleInk
        default: return l3TitleInk
        }
    }

    /// Detail sheet subtask title color: visualDepth 0 (L2) = #595959, visualDepth >= 1 (L3) = #6B7280.
    static func detailSubtaskTitleColor(forVisualDepth visualDepth: Int, done: Bool) -> Color {
        if done { return .secondary }
        return visualDepth == 0 ? l2TitleInk : l3TitleInk
    }

    /// WCAG AA (>= 4.5:1) semantic text colors on light & tinted surfaces.
    static let overdueText = Color(red: 185/255, green: 28/255, blue: 28/255)        // #B91C1C
    static let batchCompleteGreen = Color(red: 21/255, green: 128/255, blue: 61/255) // #15803D

    static func priorityColor(_ priority: TodoPriority) -> Color {
        switch priority {
        case .p0: return Color(red: 200/255, green: 30/255, blue: 30/255)  // #C81E1E 重要且紧急
        case .p1: return Color(red: 180/255, green: 83/255, blue: 9/255)   // #B45309 重要不紧急
        case .p2: return Color(red: 29/255, green: 78/255, blue: 216/255)  // #1D4ED8 不重要紧急
        case .p3: return Color(red: 71/255, green: 85/255, blue: 105/255)  // #475569 默认 / 柔和灰
        }
    }

    static func quadrantAccent(_ priority: TodoPriority) -> Color {
        switch priority {
        case .p0: return Color(red: 200/255, green: 30/255, blue: 30/255)  // #C81E1E 象限 I
        case .p1: return Color(red: 180/255, green: 83/255, blue: 9/255)   // #B45309 象限 II
        case .p2: return Color(red: 29/255, green: 78/255, blue: 216/255)  // #1D4ED8 象限 III
        case .p3: return Color(red: 15/255, green: 118/255, blue: 110/255) // #0F766E 象限 IV
        }
    }

    static func smartListColor(_ list: TodoSmartList) -> Color {
        switch list {
        case .today: return .wao
        case .tomorrow: return .orange
        case .next7Days: return .indigo
        case .inbox: return .teal
        case .quadrant: return Color(red: 0.90, green: 0.28, blue: 0.30)
        case .all: return .purple
        case .completed: return .green
        }
    }

    static func projectColor(for id: String) -> Color {
        let palette: [Color] = [
            .wao, .teal, .orange, .indigo, .pink, .green, .blue, .mint, .purple
        ]
        guard !id.isEmpty else { return .secondary }
        let hash = id.utf8.reduce(0) { ($0 &* 31 &+ Int($1)) & 0x7fffffff }
        return palette[hash % palette.count]
    }
}

enum TodoHaptics {
    static func lightTap() {
        #if os(iOS)
        let generator = UIImpactFeedbackGenerator(style: .light)
        generator.impactOccurred()
        #endif
    }

    static func selection() {
        #if os(iOS)
        let generator = UISelectionFeedbackGenerator()
        generator.selectionChanged()
        #endif
    }

    static func success() {
        #if os(iOS)
        let generator = UINotificationFeedbackGenerator()
        generator.notificationOccurred(.success)
        #endif
    }
}

struct TodoCheckbox: View {
    let done: Bool
    let priority: TodoPriority
    var size: CGFloat = 20
    var hitSize: CGFloat = 34
    var disabled: Bool = false
    let action: () -> Void

    private var strokeColor: Color {
        done ? Color(.systemGray3) : TodoTheme.priorityColor(priority)
    }

    private var fillColor: Color {
        if done { return Color(.systemGray3) }
        return priority == .p3 ? Color.clear : TodoTheme.priorityColor(priority).opacity(0.09)
    }

    var body: some View {
        Button {
            TodoHaptics.lightTap()
            action()
        } label: {
            ZStack {
                RoundedRectangle(cornerRadius: size * 0.30, style: .continuous)
                    .fill(fillColor)
                    .frame(width: size, height: size)
                RoundedRectangle(cornerRadius: size * 0.30, style: .continuous)
                    .strokeBorder(strokeColor, lineWidth: done ? 1.5 : 1.9)
                    .frame(width: size, height: size)
                if done {
                    Image(systemName: "checkmark")
                        .font(.system(size: size * 0.54, weight: .bold))
                        .foregroundStyle(.white)
                        .transition(.scale.combined(with: .opacity))
                }
            }
            .frame(width: hitSize, height: hitSize)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled ? 0.45 : 1)
        .accessibilityLabel(done ? "重新打开" : "标为完成")
        .animation(.spring(response: 0.22, dampingFraction: 0.78), value: done)
    }
}

/// Renders soft 1.5pt vertical tree guide lines aligned to parent checkbox axes plus a short horizontal branch connector.
struct TodoTreeGuideLines: View {
    let depth: Int
    let isLastSibling: Bool
    let ancestorLines: [Bool]
    var branchY: CGFloat = 18
    var lineColor: Color = Color.wao.opacity(0.24)

    static func guideX(forParentDepth parentDepth: Int) -> CGFloat {
        switch max(0, parentDepth) {
        case 0: return 14
        case 1: return 33
        default: return 48
        }
    }

    var body: some View {
        let indent = CGFloat(TodoHierarchyMetrics.forDepth(depth).indent)
        if depth > 0 {
            Canvas { context, size in
                let lineWidth: CGFloat = 1.5
                let topOverflow: CGFloat = -8
                let bottomOverflow: CGFloat = size.height + 8
                // Continuous vertical lines for open ancestor levels
                let maxAncestor = min(depth - 1, ancestorLines.count)
                for level in 0..<maxAncestor where ancestorLines[level] {
                    let x = Self.guideX(forParentDepth: level)
                    var path = Path()
                    path.move(to: CGPoint(x: x, y: topOverflow))
                    path.addLine(to: CGPoint(x: x, y: bottomOverflow))
                    context.stroke(path, with: .color(lineColor), lineWidth: lineWidth)
                }

                // Immediate parent vertical + short horizontal L-connector
                let parentLevel = min(depth - 1, 2)
                let x = Self.guideX(forParentDepth: parentLevel)
                let y = min(branchY, size.height * 0.5)
                var branch = Path()
                branch.move(to: CGPoint(x: x, y: topOverflow))
                if isLastSibling {
                    branch.addLine(to: CGPoint(x: x, y: max(0, y - 4)))
                    branch.addQuadCurve(
                        to: CGPoint(x: min(indent - 2, x + 4), y: y),
                        control: CGPoint(x: x, y: y)
                    )
                    branch.addLine(to: CGPoint(x: indent - 2, y: y))
                } else {
                    branch.addLine(to: CGPoint(x: x, y: bottomOverflow))
                    branch.move(to: CGPoint(x: x, y: y))
                    branch.addLine(to: CGPoint(x: indent - 2, y: y))
                }
                context.stroke(
                    branch,
                    with: .color(lineColor),
                    style: StrokeStyle(lineWidth: lineWidth, lineCap: .round, lineJoin: .round)
                )
            }
            .frame(width: indent)
            .allowsHitTesting(false)
        }
    }
}
