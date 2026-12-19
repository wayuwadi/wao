import SwiftUI

struct CalendarAllDaySection: View {
    let items: [AgendaAllDayEntry]
    @Binding var expanded: Bool
    let draftTodoIDs: Set<String>
    let onToggleTodo: (PhoneTodo) -> Void
    let onTapEntry: (AgendaAllDayEntry) -> Void

    @Environment(\.colorScheme) private var scheme

    private var partition: AllDayCollapse.Partition<AgendaAllDayEntry> {
        AllDayCollapse.partition(items, expanded: expanded, limit: 2)
    }

    var body: some View {
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Text("全天与待办")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Text("\(items.count)")
                        .font(.caption2.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 1.5)
                        .background(Color(.tertiarySystemFill), in: Capsule())
                    Spacer()
                    if partition.canToggle {
                        Button {
                            withAnimation(.snappy(duration: 0.22)) {
                                expanded.toggle()
                            }
                        } label: {
                            HStack(spacing: 3) {
                                Text(expanded ? "收起" : "还有 \(partition.hiddenCount) 项")
                                Image(systemName: expanded ? "chevron.up" : "chevron.down")
                                    .font(.caption2.weight(.bold))
                            }
                            .font(.caption.weight(.medium))
                            .foregroundStyle(Color.wao)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("allDayCollapseToggle")
                    }
                }
                .padding(.horizontal, 14)

                VStack(spacing: 5) {
                    ForEach(partition.visible) { entry in
                        row(entry)
                    }
                }
                .padding(.horizontal, 12)
            }
            .padding(.vertical, 8)
            .background(Color(.secondarySystemBackground).opacity(scheme == .dark ? 0.45 : 0.72))
            .overlay(alignment: .bottom) {
                Divider().opacity(0.45)
            }
        }
    }

    private func row(_ entry: AgendaAllDayEntry) -> some View {
        let palette = CalendarPalette.cardPalette(hex: entry.colorHex, scheme: scheme)
        return HStack(spacing: 8) {
            Capsule()
                .fill(palette.accentBar)
                .frame(width: 3)
                .padding(.vertical, 4)

            if case .todo(let todo, _, let pending) = entry.kind {
                let canToggle = (todo.editVersion != nil || pending) && !draftTodoIDs.contains(todo.id)
                Button {
                    onToggleTodo(todo)
                } label: {
                    Image(systemName: todo.done ? "checkmark.circle.fill" : "circle")
                        .font(.system(size: 17, weight: .medium))
                        .foregroundStyle(todo.done ? Color.green : palette.accentBar)
                        .frame(width: 24, height: 24)
                }
                .buttonStyle(.plain)
                .disabled(!canToggle)
                .accessibilityLabel(todo.done ? "重新打开待办" : "标为完成")
            }

            Button {
                onTapEntry(entry)
            } label: {
                HStack(spacing: 6) {
                    Text(entry.title)
                        .font(.subheadline.weight(.medium))
                        .strikethrough(entry.isDone)
                        .foregroundStyle(entry.isDone ? palette.title.opacity(0.55) : palette.title)
                        .lineLimit(1)

                    Spacer(minLength: 4)

                    if isPending(entry) {
                        Text("待同步")
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(.orange)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1.5)
                            .background(Color.orange.opacity(0.14), in: Capsule())
                    }

                    if let subtitle = entry.subtitle, !subtitle.isEmpty {
                        Text(subtitle)
                            .font(.caption2)
                            .foregroundStyle(palette.subtitle)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 8)
        .frame(minHeight: 34)
        .background(palette.background, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .stroke(palette.border.opacity(0.5), lineWidth: 0.75)
        )
    }

    private func isPending(_ entry: AgendaAllDayEntry) -> Bool {
        switch entry.kind {
        case .personal(_, let pending), .todo(_, _, let pending):
            return pending
        case .external, .device:
            return false
        }
    }
}
