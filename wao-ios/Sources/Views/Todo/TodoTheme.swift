import SwiftUI
#if os(iOS)
import UIKit
#endif

enum TodoTheme {
    static let pageBackground = Color(.systemGroupedBackground)
    static let cardBackground = Color(.secondarySystemGroupedBackground)
    static let chipBackground = Color(.tertiarySystemGroupedBackground)
    static let separator = Color(.separator).opacity(0.45)

    static func priorityColor(_ priority: TodoPriority) -> Color {
        switch priority {
        case .p0: return Color(red: 0.90, green: 0.28, blue: 0.30) // 重要且紧急 = 红
        case .p1: return Color(red: 0.92, green: 0.56, blue: 0.14) // 重要不紧急 = 橙/黄
        case .p2: return Color(red: 0.24, green: 0.52, blue: 0.94) // 不重要紧急 = 蓝
        case .p3: return Color(.systemGray)                       // 默认 / 不重要不紧急 = 柔和灰
        }
    }

    static func quadrantAccent(_ priority: TodoPriority) -> Color {
        switch priority {
        case .p0: return Color(red: 0.90, green: 0.28, blue: 0.30)
        case .p1: return Color(red: 0.92, green: 0.56, blue: 0.14)
        case .p2: return Color(red: 0.24, green: 0.52, blue: 0.94)
        case .p3: return Color(red: 0.22, green: 0.62, blue: 0.52)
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
            .frame(width: 34, height: 34)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled ? 0.45 : 1)
        .accessibilityLabel(done ? "重新打开" : "标为完成")
        .animation(.spring(response: 0.22, dampingFraction: 0.78), value: done)
    }
}
