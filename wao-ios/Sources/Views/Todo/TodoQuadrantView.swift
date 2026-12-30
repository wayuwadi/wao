import SwiftUI

struct TodoQuadrantView: View {
    let buckets: [TodoQuadrantBucket]
    let pendingIds: Set<String>
    let draftIds: Set<String>
    let now: Date
    var previewDragTarget: TodoPriority? = nil
    var previewDraggedTaskId: String? = nil
    let onToggle: (PhoneTodo) -> Void
    let onOpen: (PhoneTodo) -> Void
    let onQuickAdd: (TodoPriority) -> Void
    let onMovePriority: (PhoneTodo, TodoPriority) -> Void

    @State private var targetedPriority: TodoPriority?

    private var allTasksById: [String: PhoneTodo] {
        var map: [String: PhoneTodo] = [:]
        for bucket in buckets {
            for task in bucket.tasks {
                map[task.id] = task
            }
        }
        return map
    }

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
        .preferredColorScheme(.light)
    }

    private func quadrantCard(_ bucket: TodoQuadrantBucket, height: CGFloat) -> some View {
        let accent = TodoTheme.quadrantAccent(bucket.priority)
        let openCount = bucket.tasks.filter { !$0.done }.count
        let isDropTargeted = (targetedPriority == bucket.priority) || (previewDragTarget == bucket.priority)

        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 5) {
                Text(bucket.priority.quadrantRoman)
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(.white)
                    .frame(width: 18, height: 18)
                    .background(isDropTargeted ? Color.wao : accent, in: RoundedRectangle(cornerRadius: 5, style: .continuous))

                Text(bucket.priority.quadrantTitle)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(isDropTargeted ? Color.wao : accent)
                    .lineLimit(1)

                if openCount > 0 && !isDropTargeted {
                    Text("\(openCount)")
                        .font(.caption2.monospacedDigit().weight(.medium))
                        .foregroundStyle(accent.opacity(0.85))
                }

                Spacer(minLength: 2)

                if isDropTargeted {
                    Text("松手移入")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 6.5)
                        .padding(.vertical, 2.5)
                        .background(Color.wao, in: Capsule())
                        .accessibilityIdentifier("quadrantDropHint-\(bucket.priority.rawValue)")
                } else {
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
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 9)
            .background(isDropTargeted ? Color.wao.opacity(0.12) : accent.opacity(0.08))

            Divider().opacity(0.4)

            if bucket.tasks.isEmpty {
                VStack(spacing: 4) {
                    Spacer()
                    Text(isDropTargeted ? "松手调整为\(bucket.priority.rawValue)" : bucket.priority.emptyHint)
                        .font(.caption)
                        .foregroundStyle(isDropTargeted ? Color.wao : TodoTheme.hintInk)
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
                            let isPreviewDragged = (previewDraggedTaskId == task.id)
                            quadrantTaskRow(
                                task,
                                canToggle: canToggle,
                                canEdit: canEdit,
                                isPreviewDragged: isPreviewDragged
                            )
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
                .fill(isDropTargeted ? Color.wao.opacity(0.05) : Color.clear)
                .allowsHitTesting(false)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(
                    isDropTargeted ? Color.wao : accent.opacity(0.18),
                    lineWidth: isDropTargeted ? 2.2 : 0.75
                )
        )
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .shadow(
            color: isDropTargeted ? Color.wao.opacity(0.16) : Color.clear,
            radius: isDropTargeted ? 8 : 0,
            y: isDropTargeted ? 2 : 0
        )
        .animation(.easeInOut(duration: 0.16), value: isDropTargeted)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("quadrantCard-\(bucket.priority.rawValue)")
        .dropDestination(for: String.self) { items, _ in
            targetedPriority = nil
            guard let taskId = items.first,
                  let task = allTasksById[taskId],
                  task.priority != bucket.priority else {
                return false
            }
            TodoHaptics.selection()
            onMovePriority(task, bucket.priority)
            return true
        } isTargeted: { targeted in
            if targeted {
                if targetedPriority != bucket.priority {
                    targetedPriority = bucket.priority
                    TodoHaptics.selection()
                }
            } else if targetedPriority == bucket.priority {
                targetedPriority = nil
            }
        }
    }

    @ViewBuilder
    private func quadrantTaskRow(
        _ task: PhoneTodo,
        canToggle: Bool,
        canEdit: Bool,
        isPreviewDragged: Bool
    ) -> some View {
        let dueBadge = TodoPresentation.dueBadge(for: task, now: now)
        let rowContent = HStack(alignment: .top, spacing: 4) {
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
                            .foregroundStyle(dueBadge.isOverdue ? TodoTheme.overdueText : (dueBadge.isToday ? Color.wao : .secondary))
                    }
                }
                .padding(.vertical, 4)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!canEdit)
        }
        .padding(.horizontal, 4)
        .padding(.vertical, 2)
        .background(
            isPreviewDragged
                ? RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(Color.wao.opacity(0.10))
                    .overlay(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .strokeBorder(Color.wao.opacity(0.55), style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
                    )
                : nil
        )
        .accessibilityIdentifier("quadrantTask-\(task.id)")

        if canEdit {
            rowContent
                .draggable(task.id) {
                    HStack(spacing: 6) {
                        Circle()
                            .fill(Color.wao)
                            .frame(width: 8, height: 8)
                        Text(task.title)
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(Color.white, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(Color.wao.opacity(0.6), lineWidth: 1.2)
                    )
                    .shadow(color: Color.black.opacity(0.14), radius: 8, y: 3)
                    .preferredColorScheme(.light)
                }
        } else {
            rowContent
        }
    }
}
