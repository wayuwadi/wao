import SwiftUI

struct TodoQuickAddSheet: View {
    @State private var draft: TodoQuickAddDraft
    let projects: [TodoProject]
    let now: Date
    let onCreate: (TodoDraft) async throws -> Void

    @Environment(\.dismiss) private var dismiss
    @FocusState private var titleFocused: Bool
    @State private var showNote = false
    @State private var showDatePicker = false
    @State private var customDate = Date.now
    @State private var submitting = false
    @State private var errorMessage: String?

    init(
        initial: TodoQuickAddDraft,
        projects: [TodoProject],
        now: Date = .now,
        onCreate: @escaping (TodoDraft) async throws -> Void
    ) {
        _draft = State(initialValue: initial)
        self.projects = projects
        self.now = now
        self.onCreate = onCreate
    }

    private var canSubmit: Bool {
        !draft.title.trimmed.isEmpty && !submitting
    }

    private var selectedProjectName: String {
        if draft.projectId.isEmpty { return "收集箱" }
        return projects.first { $0.id == draft.projectId }?.name ?? "项目"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let errorMessage {
                ErrorBanner(message: errorMessage)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            }

            VStack(alignment: .leading, spacing: 8) {
                TextField("准备做些什么？", text: $draft.title)
                    .font(.system(size: 17, weight: .medium))
                    .foregroundStyle(.primary)
                    .focused($titleFocused)
                    .submitLabel(.done)
                    .onSubmit { submit() }
                    .accessibilityIdentifier("todoTitle")

                if showNote || !draft.desc.isEmpty {
                    TextField("添加备注…", text: $draft.desc, axis: .vertical)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(1...4)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 16)

            if showDatePicker {
                DatePicker(
                    "选择日期",
                    selection: $customDate,
                    displayedComponents: .date
                )
                .datePickerStyle(.graphical)
                .environment(\.timeZone, WorkDate.zone)
                .padding(.horizontal, 12)
                .onChange(of: customDate) { _, value in
                    draft.datePreset = .custom(WorkDate.day(value))
                    withAnimation(.easeInOut(duration: 0.2)) {
                        showDatePicker = false
                    }
                }
            }

            Spacer(minLength: 0)

            Divider()

            HStack(spacing: 10) {
                dateMenu
                priorityMenu
                projectMenu

                if !showNote && draft.desc.isEmpty {
                    Button {
                        withAnimation(.easeInOut(duration: 0.18)) {
                            showNote = true
                        }
                    } label: {
                        Image(systemName: "text.alignleft")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(.secondary)
                            .frame(width: 32, height: 32)
                            .background(TodoTheme.chipBackground, in: Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("添加备注")
                }

                Spacer(minLength: 4)

                Button(action: submit) {
                    Group {
                        if submitting {
                            ProgressView()
                                .tint(.white)
                                .controlSize(.small)
                        } else {
                            Image(systemName: "arrow.up")
                                .font(.system(size: 15, weight: .bold))
                                .foregroundStyle(.white)
                        }
                    }
                    .frame(width: 34, height: 34)
                    .background(
                        Circle().fill(canSubmit ? Color.wao : Color(.systemGray4))
                    )
                }
                .buttonStyle(.plain)
                .disabled(!canSubmit)
                .accessibilityLabel("创建待办")
                .accessibilityIdentifier("savePlan")
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 12)
        }
        .background(TodoTheme.cardBackground)
        .presentationDetents(showDatePicker ? [.large] : [.height(showNote ? 236 : 196), .medium])
        .presentationDragIndicator(.visible)
        .presentationCornerRadius(22)
        .onAppear {
            if let existing = WorkDate.date(draft.datePreset.resolvedDay(now: now)) {
                customDate = existing
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) {
                titleFocused = true
            }
        }
    }

    private var dateMenu: some View {
        Menu {
            Button {
                draft.datePreset = .today
                showDatePicker = false
            } label: {
                Label("今天", systemImage: "sun.max")
            }
            Button {
                draft.datePreset = .tomorrow
                showDatePicker = false
            } label: {
                Label("明天", systemImage: "sunrise")
            }
            Button {
                draft.datePreset = .nextWeek
                showDatePicker = false
            } label: {
                Label("下周 (\(WorkDate.monthDay(WorkDate.day(now, offset: 7))))", systemImage: "calendar.badge.plus")
            }
            Button {
                titleFocused = false
                withAnimation(.easeInOut(duration: 0.2)) {
                    showDatePicker.toggle()
                }
            } label: {
                Label("选择日期…", systemImage: "calendar")
            }
            Divider()
            Button(role: .destructive) {
                draft.datePreset = .none
                showDatePicker = false
            } label: {
                Label("无日期", systemImage: "xmark.circle")
            }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: "calendar")
                    .font(.caption.weight(.semibold))
                Text(draft.datePreset.label(now: now))
                    .font(.caption.weight(.medium))
            }
            .foregroundStyle(draft.datePreset.hasDate ? Color.wao : .secondary)
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(
                (draft.datePreset.hasDate ? Color.wao.opacity(0.12) : TodoTheme.chipBackground),
                in: Capsule()
            )
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("quickDate")
    }

    private var priorityMenu: some View {
        Menu {
            ForEach(TodoPriority.allCases) { item in
                Button {
                    draft.priority = item
                    TodoHaptics.selection()
                } label: {
                    HStack {
                        Text(item.shortLabel)
                        if draft.priority == item {
                            Image(systemName: "checkmark")
                        }
                    }
                }
            }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: draft.priority == .p3 ? "flag" : "flag.fill")
                    .font(.caption.weight(.semibold))
                if draft.priority != .p3 {
                    Text(draft.priority.rawValue)
                        .font(.caption2.weight(.bold))
                }
            }
            .foregroundStyle(TodoTheme.priorityColor(draft.priority))
            .padding(.horizontal, draft.priority == .p3 ? 9 : 10)
            .padding(.vertical, 7)
            .background(
                (draft.priority == .p3 ? TodoTheme.chipBackground : TodoTheme.priorityColor(draft.priority).opacity(0.13)),
                in: Capsule()
            )
        }
        .buttonStyle(.plain)
        .accessibilityLabel("优先级")
        .accessibilityIdentifier("quickPriority")
    }

    private var projectMenu: some View {
        Menu {
            Button {
                draft.projectId = ""
            } label: {
                HStack {
                    Label("收集箱", systemImage: "tray")
                    if draft.projectId.isEmpty { Image(systemName: "checkmark") }
                }
            }
            if !projects.isEmpty {
                Divider()
                ForEach(projects) { project in
                    Button {
                        draft.projectId = project.id
                    } label: {
                        HStack {
                            Text(project.name)
                            if draft.projectId == project.id { Image(systemName: "checkmark") }
                        }
                    }
                }
            }
        } label: {
            HStack(spacing: 5) {
                if draft.projectId.isEmpty {
                    Image(systemName: "tray")
                        .font(.caption.weight(.medium))
                } else {
                    Circle()
                        .fill(TodoTheme.projectColor(for: draft.projectId))
                        .frame(width: 7, height: 7)
                }
                Text(selectedProjectName)
                    .font(.caption.weight(.medium))
                    .lineLimit(1)
            }
            .foregroundStyle(draft.projectId.isEmpty ? .secondary : .primary)
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(TodoTheme.chipBackground, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("quickProject")
    }

    private func submit() {
        let trimmed = draft.title.trimmed
        guard !trimmed.isEmpty, !submitting else { return }
        submitting = true
        errorMessage = nil
        let parsed = TodoQuickAddDraft.parse(trimmed, base: draft, projects: projects, now: now)
        let todoDraft = parsed.toTodoDraft(now: now)
        Task {
            do {
                try await onCreate(todoDraft)
                TodoHaptics.success()
                dismiss()
            } catch {
                errorMessage = error.localizedDescription
                submitting = false
            }
        }
    }
}
