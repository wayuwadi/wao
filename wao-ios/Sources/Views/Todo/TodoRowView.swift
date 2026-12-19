import SwiftUI

struct TodoRowView: View {
    let task: PhoneTodo
    let projectName: String?
    let showProjectBadge: Bool
    let pending: Bool
    let canToggle: Bool
    let canEdit: Bool
    let now: Date
    let onToggle: () -> Void
    let onOpen: () -> Void

    private var dueBadge: TodoDueBadge? {
        TodoPresentation.dueBadge(for: task, now: now)
    }

    private var scheduleText: String? {
        TodoPresentation.scheduleLabel(for: task, now: now)
    }

    private var subProgress: (done: Int, total: Int)? {
        TodoPresentation.subtaskProgress(for: task)
    }

    private var commentBadge: TodoCommentBadge? {
        TodoPresentation.commentBadge(for: task, now: now)
    }

    private var hasMetadata: Bool {
        dueBadge != nil || scheduleText != nil || (showProjectBadge && projectName != nil) || subProgress != nil || commentBadge != nil
    }

    var body: some View {
        HStack(alignment: .top, spacing: 6) {
            TodoCheckbox(
                done: task.done,
                priority: task.priority,
                size: 20,
                disabled: !canToggle,
                action: onToggle
            )
            .padding(.top, -5)

            Button(action: onOpen) {
                VStack(alignment: .leading, spacing: 5) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(task.title)
                            .font(.system(size: 15.5, weight: .regular))
                            .foregroundStyle(task.done ? .secondary : .primary)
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

                    if hasMetadata {
                        metadataStrip
                    }
                }
                .padding(.vertical, 2)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!canEdit)
        }
        .padding(.vertical, 5)
    }

    private var metadataStrip: some View {
        HStack(spacing: 10) {
            if let dueBadge {
                HStack(spacing: 3) {
                    Image(systemName: dueBadge.isOverdue ? "exclamationmark.circle" : "calendar")
                        .font(.system(size: 10.5))
                    Text(dueBadge.text)
                }
                .foregroundStyle(
                    dueBadge.isOverdue ? Color.red : (dueBadge.isToday && !task.done ? Color.wao : Color.secondary)
                )
            }

            if let scheduleText {
                HStack(spacing: 3) {
                    Image(systemName: "clock")
                        .font(.system(size: 10.5))
                    Text(scheduleText)
                }
                .foregroundStyle(.secondary)
            }

            if let subProgress {
                HStack(spacing: 3) {
                    Image(systemName: "checklist")
                        .font(.system(size: 10.5))
                    Text("\(subProgress.done)/\(subProgress.total)")
                }
                .foregroundStyle(subProgress.done == subProgress.total ? .green : .secondary)
            }

            if let commentBadge {
                HStack(spacing: 3) {
                    Image(systemName: "bubble.left")
                        .font(.system(size: 10.5))
                    Text(commentBadge.label)
                }
                .foregroundStyle(commentBadge.hasTodayComment ? Color.wao : Color.secondary)
            }

            if showProjectBadge, let projectName, !projectName.isEmpty {
                Spacer(minLength: 4)
                HStack(spacing: 4) {
                    Circle()
                        .fill(TodoTheme.projectColor(for: task.projectId))
                        .frame(width: 6, height: 6)
                    Text(projectName)
                        .lineLimit(1)
                }
                .foregroundStyle(.secondary)
            }
        }
        .font(.caption)
        .lineLimit(1)
    }
}
