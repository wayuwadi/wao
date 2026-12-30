import SwiftUI

/// Compact keyboard-hugging 1-second quick-add bar (P0-2) with real-time lightweight NLP highlight (Batch 2).
/// Presented as a bottom overlay over `PhoneTodosView` with a soft scrim above it.
struct TodoQuickAddSheet: View {
    @State private var draft: TodoQuickAddDraft
    let projects: [TodoProject]
    let now: Date
    let onCreate: (TodoDraft) async throws -> Void
    let onDismiss: () -> Void

    @FocusState private var titleFocused: Bool
    @State private var showNote = false
    @State private var showDatePicker = false
    @State private var continuousMode = false
    @State private var addedCount = 0
    @State private var customDate = Date.now
    @State private var submitting = false
    @State private var errorMessage: String?

    // Batch 2: Real-time lightweight NLP state
    @State private var nlpResult = TodoQuickAddNLPResult(dateMatch: nil, priorityMatch: nil)
    @State private var preNLPDatePreset: TodoQuickDatePreset
    @State private var preNLPPriority: TodoPriority
    @State private var isDateAutoFilled = false
    @State private var isPriorityAutoFilled = false
    @State private var dismissedDateToken: String?
    @State private var dismissedPriorityToken: String?
    @State private var userManuallySetDate = false
    @State private var userManuallySetPriority = false

    init(
        initial: TodoQuickAddDraft,
        projects: [TodoProject],
        now: Date = .now,
        onCreate: @escaping (TodoDraft) async throws -> Void,
        onDismiss: @escaping () -> Void = {}
    ) {
        _draft = State(initialValue: initial)
        _preNLPDatePreset = State(initialValue: initial.datePreset)
        _preNLPPriority = State(initialValue: initial.priority)
        self.projects = projects
        self.now = now
        self.onCreate = onCreate
        self.onDismiss = onDismiss
    }

    private var canSubmit: Bool {
        !draft.title.trimmed.isEmpty && !submitting
    }

    private var selectedProjectName: String {
        if draft.projectId.isEmpty { return "收集箱" }
        return projects.first { $0.id == draft.projectId }?.name ?? "项目"
    }

    private var highlightedTitlePreview: AttributedString {
        var attributed = AttributedString(draft.title)
        attributed.foregroundColor = TodoTheme.l2TitleInk

        if let dateMatch = nlpResult.dateMatch,
           let lower = AttributedString.Index(dateMatch.range.lowerBound, within: attributed),
           let upper = AttributedString.Index(dateMatch.range.upperBound, within: attributed) {
            let isActive = isDateAutoFilled && dismissedDateToken != dateMatch.token
            attributed[lower..<upper].foregroundColor = isActive ? Color.wao : TodoTheme.hintInk
            attributed[lower..<upper].backgroundColor = isActive ? Color.wao.opacity(0.14) : TodoTheme.chipBackground
            if !isActive {
                attributed[lower..<upper].strikethroughStyle = .single
            }
        }

        if let prioMatch = nlpResult.priorityMatch,
           let lower = AttributedString.Index(prioMatch.range.lowerBound, within: attributed),
           let upper = AttributedString.Index(prioMatch.range.upperBound, within: attributed) {
            let isActive = isPriorityAutoFilled && dismissedPriorityToken != prioMatch.token
            let tint = TodoTheme.priorityColor(prioMatch.value)
            attributed[lower..<upper].foregroundColor = isActive ? tint : TodoTheme.hintInk
            attributed[lower..<upper].backgroundColor = isActive ? tint.opacity(0.14) : TodoTheme.chipBackground
            if !isActive {
                attributed[lower..<upper].strikethroughStyle = .single
            }
        }

        return attributed
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            Color.black.opacity(0.28)
                .ignoresSafeArea()
                .onTapGesture {
                    titleFocused = false
                    onDismiss()
                }
                .accessibilityLabel("收起快添栏")
                .accessibilityIdentifier("quickAddScrim")

            VStack(alignment: .leading, spacing: 0) {
                if let errorMessage {
                    ErrorBanner(message: errorMessage)
                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .padding(.horizontal, 14)
                        .padding(.top, 10)
                }

                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .center, spacing: 8) {
                        TextField(
                            "",
                            text: $draft.title,
                            prompt: Text("准备做些什么？试试“明天 高优”").foregroundStyle(TodoTheme.placeholderInk)
                        )
                        .font(.system(size: 16.5, weight: .medium))
                        .foregroundStyle(.primary)
                        .focused($titleFocused)
                        .submitLabel(.done)
                        .onSubmit { submit() }
                        .onChange(of: draft.title) { _, newValue in
                            applyRealtimeNLP(for: newValue)
                        }
                        .accessibilityIdentifier("todoTitle")

                        if continuousMode && addedCount > 0 {
                            Text("已添 \(addedCount)")
                                .font(.caption2.monospacedDigit().weight(.semibold))
                                .foregroundStyle(Color.wao)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3)
                                .background(Color.wao.opacity(0.12), in: Capsule())
                        }
                    }

                    if nlpResult.hasAnyMatch {
                        nlpHighlightStrip
                            .transition(.opacity.combined(with: .move(edge: .top)))
                    }

                    if showNote || !draft.desc.isEmpty {
                        TextField("添加备注…", text: $draft.desc, axis: .vertical)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .lineLimit(1...3)
                            .accessibilityIdentifier("quickNoteField")
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 14)
                .padding(.bottom, 10)

                if showDatePicker {
                    VStack(spacing: 6) {
                        Divider().opacity(0.5)
                        HStack {
                            Text("选择截止日期")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.secondary)
                            Spacer()
                            Button("完成") {
                                userManuallySetDate = true
                                isDateAutoFilled = false
                                draft.datePreset = .custom(WorkDate.day(customDate))
                                withAnimation(.easeInOut(duration: 0.18)) {
                                    showDatePicker = false
                                }
                                titleFocused = true
                            }
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Color.wao)
                            .buttonStyle(.plain)
                        }
                        .padding(.horizontal, 16)
                        .padding(.top, 6)

                        DatePicker(
                            "选择日期",
                            selection: $customDate,
                            displayedComponents: .date
                        )
                        .datePickerStyle(.wheel)
                        .labelsHidden()
                        .environment(\.timeZone, WorkDate.zone)
                        .frame(height: 138)
                        .clipped()
                        .onChange(of: customDate) { _, value in
                            userManuallySetDate = true
                            isDateAutoFilled = false
                            draft.datePreset = .custom(WorkDate.day(value))
                        }
                    }
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
                }

                Divider().opacity(0.45)

                // Single-row thumb quick-action bar directly below title input.
                HStack(spacing: 6) {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            dateMenu
                            priorityMenu
                            projectMenu
                            noteToggleButton
                            continuousToggleButton
                        }
                        .padding(.vertical, 2)
                    }

                    Button(action: submit) {
                        Group {
                            if submitting {
                                ProgressView()
                                    .tint(.white)
                                    .controlSize(.small)
                            } else {
                                Image(systemName: "arrow.up")
                                    .font(.system(size: 14.5, weight: .bold))
                                    .foregroundStyle(canSubmit ? .white : TodoTheme.quickAddDisabledIcon)
                            }
                        }
                        .frame(width: 34, height: 34)
                        .background(
                            Circle().fill(canSubmit ? Color.wao : TodoTheme.quickAddDisabledBackground)
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(!canSubmit)
                    .accessibilityLabel("创建待办")
                    .accessibilityIdentifier("savePlan")
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
            }
            .background(
                UnevenRoundedRectangle(
                    topLeadingRadius: 18,
                    bottomLeadingRadius: 0,
                    bottomTrailingRadius: 0,
                    topTrailingRadius: 18,
                    style: .continuous
                )
                .fill(Color.white)
                .shadow(color: Color.black.opacity(0.14), radius: 14, y: -4)
                .ignoresSafeArea(edges: .bottom)
            )
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("todoQuickAddBar")
        }
        .preferredColorScheme(.light)
        .onAppear {
            if let existing = WorkDate.date(draft.datePreset.resolvedDay(now: now)) {
                customDate = existing
            }
            if !draft.title.isEmpty {
                applyRealtimeNLP(for: draft.title)
            }
            // Zero-delay focus for 1-second capture.
            titleFocused = true
        }
    }

    // MARK: - Lightweight NLP Highlight & One-Tap Undo/Restore Strip

    private var nlpHighlightStrip: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 5) {
                Image(systemName: "sparkles")
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(Color.wao)
                Text(highlightedTitlePreview)
                    .font(.system(size: 12.5, weight: .medium))
                    .lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 6)
            .background(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .fill(Color.wao.opacity(0.06))
                    .overlay(
                        RoundedRectangle(cornerRadius: 9, style: .continuous)
                            .strokeBorder(Color.wao.opacity(0.16), lineWidth: 0.7)
                    )
            )

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    if let dateMatch = nlpResult.dateMatch {
                        let isActive = isDateAutoFilled && dismissedDateToken != dateMatch.token
                        Button {
                            toggleDateNLP(dateMatch)
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: isActive ? "calendar.badge.checkmark" : "arrow.uturn.backward")
                                    .font(.system(size: 10.5, weight: .semibold))
                                Text(isActive ? "日期：\(dateMatch.displayLabel)" : "恢复日期（\(dateMatch.token)）")
                                    .font(.caption2.weight(.semibold))
                                if isActive {
                                    Image(systemName: "xmark")
                                        .font(.system(size: 8.5, weight: .bold))
                                }
                            }
                            .foregroundStyle(isActive ? Color.wao : TodoTheme.hintInk)
                            .padding(.horizontal, 8.5)
                            .padding(.vertical, 4.5)
                            .background(
                                Capsule().fill(isActive ? Color.wao.opacity(0.12) : TodoTheme.chipBackground)
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("quickAddNLPDateChip")
                    }

                    if let prioMatch = nlpResult.priorityMatch {
                        let isActive = isPriorityAutoFilled && dismissedPriorityToken != prioMatch.token
                        let tint = TodoTheme.priorityColor(prioMatch.value)
                        Button {
                            togglePriorityNLP(prioMatch)
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: isActive ? "flag.fill" : "arrow.uturn.backward")
                                    .font(.system(size: 10.5, weight: .semibold))
                                Text(isActive ? "优先级：\(prioMatch.displayLabel)" : "恢复优先级（\(prioMatch.token)）")
                                    .font(.caption2.weight(.semibold))
                                if isActive {
                                    Image(systemName: "xmark")
                                        .font(.system(size: 8.5, weight: .bold))
                                }
                            }
                            .foregroundStyle(isActive ? tint : TodoTheme.hintInk)
                            .padding(.horizontal, 8.5)
                            .padding(.vertical, 4.5)
                            .background(
                                Capsule().fill(isActive ? tint.opacity(0.12) : TodoTheme.chipBackground)
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("quickAddNLPPriorityChip")
                    }
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("quickAddNLPBar")
    }

    private func applyRealtimeNLP(for text: String) {
        let parsed = TodoQuickAddNLP.parse(text, now: now)
        nlpResult = parsed

        if let dateMatch = parsed.dateMatch {
            if dismissedDateToken != dateMatch.token && !userManuallySetDate {
                if !isDateAutoFilled {
                    preNLPDatePreset = draft.datePreset
                }
                draft.datePreset = dateMatch.value
                isDateAutoFilled = true
            }
        } else {
            if isDateAutoFilled && !userManuallySetDate {
                draft.datePreset = preNLPDatePreset
                isDateAutoFilled = false
            }
            dismissedDateToken = nil
        }

        if let prioMatch = parsed.priorityMatch {
            if dismissedPriorityToken != prioMatch.token && !userManuallySetPriority {
                if !isPriorityAutoFilled {
                    preNLPPriority = draft.priority
                }
                draft.priority = prioMatch.value
                isPriorityAutoFilled = true
            }
        } else {
            if isPriorityAutoFilled && !userManuallySetPriority {
                draft.priority = preNLPPriority
                isPriorityAutoFilled = false
            }
            dismissedPriorityToken = nil
        }
    }

    private func toggleDateNLP(_ match: TodoNLPMatch<TodoQuickDatePreset>) {
        TodoHaptics.selection()
        if isDateAutoFilled && dismissedDateToken != match.token {
            dismissedDateToken = match.token
            isDateAutoFilled = false
            draft.datePreset = preNLPDatePreset
        } else {
            dismissedDateToken = nil
            userManuallySetDate = false
            preNLPDatePreset = draft.datePreset
            draft.datePreset = match.value
            isDateAutoFilled = true
        }
    }

    private func togglePriorityNLP(_ match: TodoNLPMatch<TodoPriority>) {
        TodoHaptics.selection()
        if isPriorityAutoFilled && dismissedPriorityToken != match.token {
            dismissedPriorityToken = match.token
            isPriorityAutoFilled = false
            draft.priority = preNLPPriority
        } else {
            dismissedPriorityToken = nil
            userManuallySetPriority = false
            preNLPPriority = draft.priority
            draft.priority = match.value
            isPriorityAutoFilled = true
        }
    }

    private var dateMenu: some View {
        Menu {
            Button {
                userManuallySetDate = true
                isDateAutoFilled = false
                draft.datePreset = .today
                showDatePicker = false
                TodoHaptics.selection()
            } label: {
                Label("今天", systemImage: "sun.max")
            }
            Button {
                userManuallySetDate = true
                isDateAutoFilled = false
                draft.datePreset = .tomorrow
                showDatePicker = false
                TodoHaptics.selection()
            } label: {
                Label("明天", systemImage: "sunrise")
            }
            Button {
                userManuallySetDate = true
                isDateAutoFilled = false
                draft.datePreset = .nextWeek
                showDatePicker = false
                TodoHaptics.selection()
            } label: {
                Label("下周 (\(WorkDate.monthDay(WorkDate.day(now, offset: 7))))", systemImage: "calendar.badge.plus")
            }
            Button {
                titleFocused = false
                withAnimation(.easeInOut(duration: 0.18)) {
                    showDatePicker.toggle()
                }
            } label: {
                Label("选日期…", systemImage: "calendar")
            }
            Divider()
            Button(role: .destructive) {
                userManuallySetDate = true
                isDateAutoFilled = false
                draft.datePreset = .none
                showDatePicker = false
            } label: {
                Label("无日期", systemImage: "xmark.circle")
            }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: "calendar")
                    .font(.system(size: 11.5, weight: .semibold))
                Text(draft.datePreset.label(now: now))
                    .font(.caption.weight(.medium))
            }
            .foregroundStyle(draft.datePreset.hasDate ? Color.wao : .secondary)
            .padding(.horizontal, 9)
            .padding(.vertical, 6.5)
            .background(
                (draft.datePreset.hasDate ? Color.wao.opacity(0.12) : TodoTheme.chipBackground),
                in: Capsule()
            )
            .overlay(
                Capsule().strokeBorder(
                    isDateAutoFilled ? Color.wao.opacity(0.45) : Color.clear,
                    lineWidth: 1
                )
            )
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("quickDate")
    }

    private var priorityMenu: some View {
        Menu {
            ForEach(TodoPriority.allCases) { item in
                Button {
                    userManuallySetPriority = true
                    isPriorityAutoFilled = false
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
            HStack(spacing: 3.5) {
                Image(systemName: draft.priority == .p3 ? "flag" : "flag.fill")
                    .font(.system(size: 11.5, weight: .semibold))
                if draft.priority != .p3 {
                    Text(draft.priority.rawValue)
                        .font(.caption2.weight(.bold))
                }
            }
            .foregroundStyle(TodoTheme.priorityColor(draft.priority))
            .padding(.horizontal, draft.priority == .p3 ? 8.5 : 9.5)
            .padding(.vertical, 6.5)
            .background(
                (draft.priority == .p3 ? TodoTheme.chipBackground : TodoTheme.priorityColor(draft.priority).opacity(0.13)),
                in: Capsule()
            )
            .overlay(
                Capsule().strokeBorder(
                    isPriorityAutoFilled ? TodoTheme.priorityColor(draft.priority).opacity(0.5) : Color.clear,
                    lineWidth: 1
                )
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
                TodoHaptics.selection()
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
                        TodoHaptics.selection()
                    } label: {
                        HStack {
                            Text(project.name)
                            if draft.projectId == project.id { Image(systemName: "checkmark") }
                        }
                    }
                }
            }
        } label: {
            HStack(spacing: 4.5) {
                if draft.projectId.isEmpty {
                    Image(systemName: "tray")
                        .font(.system(size: 11.5, weight: .medium))
                } else {
                    Circle()
                        .fill(TodoTheme.projectColor(for: draft.projectId))
                        .frame(width: 6.5, height: 6.5)
                }
                Text(selectedProjectName)
                    .font(.caption.weight(.medium))
                    .lineLimit(1)
            }
            .foregroundStyle(draft.projectId.isEmpty ? .secondary : .primary)
            .padding(.horizontal, 9)
            .padding(.vertical, 6.5)
            .background(TodoTheme.chipBackground, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("quickProject")
    }

    private var noteToggleButton: some View {
        let active = showNote || !draft.desc.isEmpty
        return Button {
            TodoHaptics.lightTap()
            withAnimation(.easeInOut(duration: 0.16)) {
                showNote.toggle()
            }
        } label: {
            Image(systemName: "text.alignleft")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(active ? Color.wao : .secondary)
                .frame(width: 30, height: 28)
                .background(
                    (active ? Color.wao.opacity(0.12) : TodoTheme.chipBackground),
                    in: Capsule()
                )
        }
        .buttonStyle(.plain)
        .accessibilityLabel("添加备注")
        .accessibilityIdentifier("quickNoteToggle")
    }

    private var continuousToggleButton: some View {
        Button {
            TodoHaptics.selection()
            withAnimation(.easeInOut(duration: 0.15)) {
                continuousMode.toggle()
            }
        } label: {
            HStack(spacing: 3) {
                Image(systemName: "repeat")
                    .font(.system(size: 10.5, weight: .semibold))
                Text("连加")
                    .font(.caption2.weight(.semibold))
            }
            .foregroundStyle(continuousMode ? Color.wao : .secondary)
            .padding(.horizontal, 8.5)
            .padding(.vertical, 6.5)
            .background(
                (continuousMode ? Color.wao.opacity(0.13) : TodoTheme.chipBackground),
                in: Capsule()
            )
        }
        .buttonStyle(.plain)
        .accessibilityLabel("连加模式")
        .accessibilityIdentifier("quickContinuousToggle")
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
                if continuousMode {
                    addedCount += 1
                    draft.title = ""
                    draft.desc = ""
                    nlpResult = TodoQuickAddNLPResult(dateMatch: nil, priorityMatch: nil)
                    isDateAutoFilled = false
                    isPriorityAutoFilled = false
                    dismissedDateToken = nil
                    dismissedPriorityToken = nil
                    userManuallySetDate = false
                    userManuallySetPriority = false
                    submitting = false
                    titleFocused = true
                } else {
                    titleFocused = false
                    onDismiss()
                }
            } catch {
                errorMessage = error.localizedDescription
                submitting = false
            }
        }
    }
}
