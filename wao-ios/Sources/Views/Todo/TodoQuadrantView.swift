import SwiftUI

struct TodoQuadrantView: View {
    let buckets: [TodoQuadrantBucket]
    let pendingIds: Set<String>
    let draftIds: Set<String>
    let now: Date
    let onToggle: (PhoneTodo) -> Void
    let onOpen: (PhoneTodo) -> Void
    let onQuickAdd: (TodoPriority) -> Void

    private func bucket(for priority: TodoPriority) -> TodoQuadrantBucket {
        buckets.first { $0.priority == priority } ?? TodoQuadrantBucket(priority: priority, tasks: [])
    }

    var body: some View {
        GeometryReader { proxy in
            let horizontalPadding: CGFloat = 12
            let spacing: CGFloat = 10
            let availableHeight = max(440, proxy.size.height - 96)
            let cellHeight = max(210, (availableHeight - spacing - 12) / 2)

            ScrollView {
                VStack(spacing: spacing) {
                    HStack(spacing: spacing) {
                        quadrantCard(bucket(for: .p0), height: cellHeight)
                        quadrantCard(bucket(for: .p1), height: cellHeight)
                    }
                    HStack(spacing: spacing) {
                        quadrantCard(bucket(for: .p2), height: cellHeight)
                        quadrantCard(bucket(for: .p3), height: cellHeight)
                    }
                }
                .padding(.horizontal, horizontalPadding)
                .padding(.top, 8)
                .padding(.bottom, 108)
            }
            .background(TodoTheme.pageBackground)
        }
    }

    private func quadrantCard(_ bucket: TodoQuadrantBucket, height: CGFloat) -> some View {
        let accent = TodoTheme.quadrantAccent(bucket.priority)
        let openCount = bucket.tasks.filter { !$0.done }.count

        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                Text(bucket.priority.quadrantRoman)
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(.white)
                    .frame(width: 18, height: 18)
                    .background(accent, in: RoundedRectangle(cornerRadius: 5, style: .continuous))

                Text(bucket.priority.quadrantTitle)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(accent)
                    .lineLimit(1)

                if openCount > 0 {
                    Text("\(openCount)")
                        .font(.caption2.monospacedDigit().weight(.medium))
                        .foregroundStyle(accent.opacity(0.85))
                }

                Spacer(minLength: 2)

                Button {
                    TodoHaptics.lightTap()
                    onQuickAdd(bucket.priority)
                } label: {
                    Image(systemName: "plus")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundStyle(accent)
                        .frame(width: 24, height: 24)
                        .background(accent.opacity(0.12), in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("在\(bucket.priority.quadrantTitle)添加待办")
                .accessibilityIdentifier("quadrantAdd-\(bucket.priority.rawValue)")
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 9)
            .background(accent.opacity(0.08))

            Divider().opacity(0.4)

            if bucket.tasks.isEmpty {
                VStack(spacing: 4) {
                    Spacer()
                    Text(bucket.priority.emptyHint)
                        .font(.caption)
                        .foregroundStyle(.tertiary)
                    Spacer()
                }
                .frame(maxWidth: .infinity)
            } else {
                ScrollView(.vertical, showsIndicators: false) {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(bucket.tasks) { task in
                            let pending = pendingIds.contains(task.id)
                            let canEdit = task.editVersion != nil || pending
                            let canToggle = canEdit && !draftIds.contains(task.id)
                            quadrantTaskRow(task, canToggle: canToggle, canEdit: canEdit)
                            if task.id != bucket.tasks.last?.id {
                                Divider().padding(.leading, 32).opacity(0.35)
                            }
                        }
                    }
                    .padding(.horizontal, 6)
                    .padding(.vertical, 4)
                }
            }
        }
        .frame(maxWidth: .infinity)
        .frame(height: height)
        .background(TodoTheme.cardBackground, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(accent.opacity(0.18), lineWidth: 0.75)
        )
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func quadrantTaskRow(_ task: PhoneTodo, canToggle: Bool, canEdit: Bool) -> some View {
        let dueBadge = TodoPresentation.dueBadge(for: task, now: now)
        return HStack(alignment: .top, spacing: 4) {
            TodoCheckbox(
                done: task.done,
                priority: task.priority,
                size: 16,
                disabled: !canToggle
            ) {
                onToggle(task)
            }
            .frame(width: 26, height: 26)
            .padding(.top, 1)

            Button {
                onOpen(task)
            } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(task.title)
                        .font(.system(size: 13.5, weight: .regular))
                        .foregroundStyle(task.done ? .secondary : .primary)
                        .strikethrough(task.done, color: .secondary.opacity(0.55))
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)

                    if let dueBadge {
                        Text(dueBadge.text)
                            .font(.system(size: 11))
                            .foregroundStyle(dueBadge.isOverdue ? .red : (dueBadge.isToday ? Color.wao : .secondary))
                    }
                }
                .padding(.vertical, 4)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!canEdit)
        }
        .padding(.vertical, 2)
    }
}
