import SwiftUI

struct TodoRowView: View {
    let task: PhoneTodo
    let projectName: String?
    let showProjectBadge: Bool
    let pending: Bool
    let canToggle: Bool
    let canEdit: Bool
    let now: Date
    var depth: Int = 0
    var orphanParentTitle: String? = nil
    var childDone: Int = 0
    var childTotal: Int = 0
    var isExpanded: Bool = false
    var isLastSibling: Bool = true
    var ancestorLines: [Bool] = []
    var isBatchMode: Bool = false
    var isSelected: Bool = false
    var showManualDragHandle: Bool = false
    let onToggle: () -> Void
    let onOpen: () -> Void
    var onToggleExpand: (() -> Void)? = nil
    var onToggleSelect: (() -> Void)? = nil

    private var metrics: TodoHierarchyMetrics {
        TodoHierarchyMetrics.forDepth(depth)
    }

    private var dueBadge: TodoDueBadge? {
        TodoPresentation.dueBadge(for: task, now: now)
    }

    private var scheduleText: String? {
        TodoPresentation.scheduleLabel(for: task, now: now)
    }

    private var commentBadge: TodoCommentBadge? {
        TodoPresentation.commentBadge(for: task, now: now)
    }

    private var hasMetadata: Bool {
        dueBadge != nil
            || scheduleText != nil
            || (showProjectBadge && projectName != nil && depth == 0)
            || childTotal > 0
            || commentBadge != nil
    }

    var body: some View {
        HStack(alignment: .top, spacing: 6) {
            if isBatchMode && depth == 0 {
                Button {
                    TodoHaptics.selection()
                    onToggleSelect?()
                } label: {
                    Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                        .font(.system(size: 21, weight: .medium))
                        .foregroundStyle(isSelected ? Color.wao : TodoTheme.hintInk)
                        .frame(width: 28, height: 28)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.top, orphanParentTitle == nil ? -2 : 13)
                .accessibilityLabel(isSelected ? "取消选中" : "选中待办")
                .accessibilityIdentifier("batchSelect-\(task.id)")
            } else {
                TodoCheckbox(
                    done: task.done,
                    priority: task.priority,
                    size: CGFloat(metrics.checkboxSize),
                    hitSize: depth == 0 ? 28 : 24,
                    disabled: !canToggle,
                    action: onToggle
                )
                .padding(.top, depth == 0 ? (orphanParentTitle == nil ? -2 : 13) : -1)
            }

            VStack(alignment: .leading, spacing: depth == 0 ? 4 : 3) {
                if let orphanParentTitle, !orphanParentTitle.isEmpty {
                    Text("↳ 隶属：\(orphanParentTitle)")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }

                Button(action: {
                    if isBatchMode && depth == 0 {
                        TodoHaptics.selection()
                        onToggleSelect?()
                    } else {
                        onOpen()
                    }
                }) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(task.title)
                            .font(.system(
                                size: CGFloat(metrics.titleFontSize),
                                weight: metrics.usesMediumWeight ? .medium : .regular
                            ))
                            .foregroundStyle(
                                TodoTheme.listTitleColor(forDepth: depth, done: task.done)
                            )
                            .strikethrough(task.done, color: .secondary.opacity(0.55))
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)

                        if pending {
                            Text("待同步")
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(.orange)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Color.orange.opacity(0.14), in: Capsule())
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!isBatchMode && !canEdit)

                if hasMetadata {
                    metadataStrip
                }
            }
            .padding(.vertical, depth == 0 ? 1 : 0)
            .frame(maxWidth: .infinity, alignment: .leading)

            if showManualDragHandle && depth == 0 && !isBatchMode {
                Image(systemName: "line.3.horizontal")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(TodoTheme.hintInk)
                    .frame(width: 32, height: 32)
                    .contentShape(Rectangle())
                    .accessibilityLabel("长按拖拽排序")
                    .accessibilityIdentifier("manualSortHandle-\(task.id)")
            }
        }
        .padding(.leading, CGFloat(metrics.indent))
        .padding(.vertical, depth == 0 ? 5 : 4)
        .overlay(alignment: .leading) {
            TodoTreeGuideLines(
                depth: depth,
                isLastSibling: isLastSibling,
                ancestorLines: ancestorLines,
                branchY: 16
            )
        }
    }

    private var metadataStrip: some View {
        let denseRow = (dueBadge != nil && scheduleText != nil && childTotal > 0 && commentBadge != nil)
        return HStack(spacing: denseRow ? 6 : 8) {
            if let dueBadge {
                HStack(spacing: 3) {
                    Image(systemName: dueBadge.isOverdue ? "exclamationmark.circle" : "calendar")
                        .font(.system(size: 10.5))
                    Text(dueBadge.text)
                }
                .foregroundStyle(
                    dueBadge.isOverdue ? TodoTheme.overdueText : (dueBadge.isToday && !task.done ? Color.wao : Color.secondary)
                )
                .fixedSize(horizontal: true, vertical: false)
            }

            if let scheduleText {
                HStack(spacing: 3) {
                    Image(systemName: "clock")
                        .font(.system(size: 10.5))
                    Text(scheduleText)
                }
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: true, vertical: false)
            }

            if childTotal > 0 {
                Button {
                    TodoHaptics.selection()
                    onToggleExpand?()
                } label: {
                    HStack(spacing: 3) {
                        Image(systemName: childDone == childTotal ? "checkmark.square.fill" : "checkmark.square")
                            .font(.system(size: 10.5, weight: .semibold))
                        Text("\(childDone)/\(childTotal)")
                            .monospacedDigit()
                        Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                            .font(.system(size: 9, weight: .bold))
                    }
                    .foregroundStyle(
                        childDone == childTotal
                            ? TodoTheme.batchCompleteGreen
                            : (isExpanded ? Color.wao : Color.secondary)
                    )
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2.5)
                    .background(
                        (isExpanded ? Color.wao.opacity(0.11) : TodoTheme.chipBackground),
                        in: Capsule()
                    )
                }
                .buttonStyle(.plain)
                .fixedSize(horizontal: true, vertical: false)
                .accessibilityLabel(isExpanded ? "折叠子任务" : "展开子任务")
                .accessibilityIdentifier("expandSubtasks-\(task.id)")
            }

            if let commentBadge {
                HStack(spacing: 3) {
                    Image(systemName: "bubble.left")
                        .font(.system(size: 10.5))
                    Text(denseRow ? "\(commentBadge.count)" : commentBadge.label)
                }
                .foregroundStyle(commentBadge.hasTodayComment ? Color.wao : Color.secondary)
                .fixedSize(horizontal: true, vertical: false)
            }

            if showProjectBadge, depth == 0, let projectName, !projectName.isEmpty {
                Spacer(minLength: 2)
                HStack(spacing: 4) {
                    Circle()
                        .fill(TodoTheme.projectColor(for: task.projectId))
                        .frame(width: 6, height: 6)
                    Text(projectName)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .foregroundStyle(.secondary)
                .layoutPriority(0.5)
            }
        }
        .font(.caption)
        .lineLimit(1)
    }
}

/// Inline embedded subtask row displayed beneath an expanded parent task in `PhoneTodosView`.
struct TodoInlineSubtaskRowView: View {
    let subtask: TodoSubtask
    let depth: Int
    let isLastSibling: Bool
    let ancestorLines: [Bool]
    let canToggle: Bool
    let onToggle: () -> Void
    let onOpenParent: () -> Void

    private var metrics: TodoHierarchyMetrics {
        TodoHierarchyMetrics.forDepth(depth)
    }

    var body: some View {
        HStack(alignment: .center, spacing: 6) {
            TodoCheckbox(
                done: subtask.done,
                priority: TodoPriority.from(subtask.pr),
                size: CGFloat(metrics.checkboxSize),
                hitSize: 24,
                disabled: !canToggle,
                action: onToggle
            )

            Button(action: onOpenParent) {
                HStack(spacing: 6) {
                    Text(subtask.text)
                        .font(.system(size: CGFloat(metrics.titleFontSize), weight: .regular))
                        .foregroundStyle(
                            TodoTheme.listTitleColor(forDepth: depth, done: subtask.done)
                        )
                        .strikethrough(subtask.done, color: .secondary.opacity(0.55))
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)

                    if let due = subtask.due, !due.trimmed.isEmpty {
                        Text(WorkDate.monthDay(due))
                            .font(.caption2)
                            .foregroundStyle(.tertiary)
                            .fixedSize(horizontal: true, vertical: false)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
        .padding(.leading, CGFloat(metrics.indent))
        .padding(.vertical, 4)
        .overlay(alignment: .leading) {
            TodoTreeGuideLines(
                depth: depth,
                isLastSibling: isLastSibling,
                ancestorLines: ancestorLines,
                branchY: 16
            )
        }
    }
}
