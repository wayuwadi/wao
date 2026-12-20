import SwiftUI

struct TodoDetailSheet: View {
    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss

    @State private var draft: TodoDraft
    @State private var latestTask: PhoneTodo?
    @State private var comments: [TodoComment]
    @State private var newSubtaskText = ""
    @State private var newCommentText = ""
    @State private var postingComment = false
    @State private var saving = false
    @State private var deleting = false
    @State private var confirmDelete = false
    @State private var problem: String?
    @State private var hasExecutionRange = false
    @State private var executionStart = Date.now
    @State private var executionEnd = Date.now.addingTimeInterval(3600)
    @State private var loadingDetail = false
    @State private var editingRawDesc = false

    let projects: [TodoProject]
    let onSaved: () -> Void
    let onDeleted: (String) async -> Void

    init(
        draft: TodoDraft,
        task: PhoneTodo?,
        projects: [TodoProject],
        onSaved: @escaping () -> Void,
        onDeleted: @escaping (String) async -> Void
    ) {
        _draft = State(initialValue: draft)
        _latestTask = State(initialValue: task)
        _comments = State(initialValue: task?.comments ?? [])
        self.projects = projects
        self.onSaved = onSaved
        self.onDeleted = onDeleted

        if let startAt = draft.startAt, let startDate = WorkDate.date(startAt) {
            _hasExecutionRange = State(initialValue: true)
            _executionStart = State(initialValue: startDate)
            if let endAt = draft.endAt, let endDate = WorkDate.date(endAt), endDate > startDate {
                _executionEnd = State(initialValue: endDate)
            } else {
                _executionEnd = State(initialValue: startDate.addingTimeInterval(3600))
            }
        }
    }

    private var currentPriority: TodoPriority {
        TodoPriority.from(draft.pr)
    }

    private var currentProjectId: String {
        draft.project ?? ""
    }

    private var currentProjectName: String {
        if currentProjectId.isEmpty { return "收集箱" }
        return projects.first { $0.id == currentProjectId }?.name ?? currentProjectId
    }

    private var currentSubs: [TodoSubtask] {
        draft.subs ?? []
    }

    private var subDoneCount: Int {
        currentSubs.filter(\.done).count
    }

    private var isSyncedTask: Bool {
        draft.version != nil && !space.hasPendingSync(id: draft.id)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let problem {
                        ErrorBanner(message: problem)
                            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }

                    if let latest = latestTask ?? space.todos.first(where: { $0.id == draft.id }),
                       let rebased = draft.rebased(on: latest) {
                        conflictCard(latest: latest, rebased: rebased)
                    }

                    topControlCard
                    contentCard
                    scheduleCard
                    subtasksCard
                    commentsCard

                    if draft.version != nil || space.todos.contains(where: { $0.id == draft.id }) {
                        Button(role: .destructive) {
                            confirmDelete = true
                        } label: {
                            HStack {
                                Spacer()
                                Label(deleting ? "正在删除…" : "删除待办", systemImage: "trash")
                                    .font(.subheadline.weight(.medium))
                                Spacer()
                            }
                            .padding(.vertical, 13)
                            .background(TodoTheme.cardBackground, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(.red)
                        .disabled(saving || deleting)
                        .accessibilityIdentifier("deleteTodo")
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .padding(.bottom, 32)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(TodoTheme.pageBackground)
            .navigationTitle(draft.version == nil ? "新建待办" : "待办详情")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                        .disabled(saving || deleting)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "保存中" : "保存") {
                        Task { await saveChanges() }
                    }
                    .fontWeight(.semibold)
                    .disabled(saving || deleting || draft.title.trimmed.isEmpty)
                    .accessibilityIdentifier("savePlan")
                }
            }
            .confirmationDialog("确定删除这条待办？删除后无法恢复。", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("删除待办", role: .destructive) {
                    Task { await deleteTask() }
                }
            }
        }
        .environment(\.timeZone, WorkDate.zone)
        .task {
            await loadFreshDetailIfNeeded()
        }
    }

    private func conflictCard(latest: PhoneTodo, rebased: TodoDraft) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Label("其他设备已保存新版本", systemImage: "exclamationmark.triangle.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.orange)
            LinkableText(latest.title)
                .font(.subheadline)
                .foregroundStyle(.primary)
                .textSelection(.enabled)
            if let desc = latest.desc, !desc.isEmpty {
                let conflictSummary = NoteBody(desc).summary
                LinkableText(conflictSummary.isEmpty ? desc : conflictSummary)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
            }
            HStack(spacing: 12) {
                Text("截止：\(latest.deadline.isEmpty ? "无" : latest.deadline)")
                Text("状态：\(latest.status)")
            }
            .font(.caption)
            .foregroundStyle(.secondary)
            Button("保留草稿，基于新版编辑") {
                draft = rebased
                problem = nil
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Color.wao)
            .buttonStyle(.plain)
            .padding(.top, 2)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.orange.opacity(0.10), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private var topControlCard: some View {
        HStack(spacing: 10) {
            TodoCheckbox(done: draft.status == "已完成", priority: currentPriority, size: 22) {
                draft.status = draft.status == "已完成" ? "待办" : "已完成"
                bumpOperation()
            }

            Menu {
                Button {
                    draft.project = ""
                    bumpOperation()
                } label: {
                    HStack {
                        Label("收集箱", systemImage: "tray")
                        if currentProjectId.isEmpty { Image(systemName: "checkmark") }
                    }
                }
                if !projects.isEmpty {
                    Divider()
                    ForEach(projects) { project in
                        Button {
                            draft.project = project.id
                            bumpOperation()
                        } label: {
                            HStack {
                                Text(project.name)
                                if currentProjectId == project.id { Image(systemName: "checkmark") }
                            }
                        }
                    }
                }
            } label: {
                HStack(spacing: 6) {
                    if currentProjectId.isEmpty {
                        Image(systemName: "tray")
                            .font(.caption)
                    } else {
                        Circle()
                            .fill(TodoTheme.projectColor(for: currentProjectId))
                            .frame(width: 8, height: 8)
                    }
                    Text(currentProjectName)
                        .font(.subheadline.weight(.medium))
                        .lineLimit(1)
                    Image(systemName: "chevron.down")
                        .font(.caption2)
                        .foregroundStyle(.tertiary)
                }
                .foregroundStyle(.primary)
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(TodoTheme.chipBackground, in: Capsule())
            }
            .buttonStyle(.plain)

            Spacer(minLength: 4)

            Menu {
                ForEach(TodoPriority.allCases) { item in
                    Button {
                        draft.pr = item.rawValue
                        bumpOperation()
                        TodoHaptics.selection()
                    } label: {
                        HStack {
                            Text(item.shortLabel)
                            if currentPriority == item { Image(systemName: "checkmark") }
                        }
                    }
                }
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: currentPriority == .p3 ? "flag" : "flag.fill")
                        .font(.caption.weight(.semibold))
                    Text(currentPriority.quadrantTitle)
                        .font(.caption.weight(.semibold))
                        .lineLimit(1)
                }
                .foregroundStyle(TodoTheme.priorityColor(currentPriority))
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(
                    (currentPriority == .p3 ? TodoTheme.chipBackground : TodoTheme.priorityColor(currentPriority).opacity(0.13)),
                    in: Capsule()
                )
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(TodoTheme.cardBackground, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private var contentCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            TextField("待办标题", text: $draft.title, axis: .vertical)
                .font(.system(size: 17.5, weight: .semibold))
                .foregroundStyle(draft.status == "已完成" ? .secondary : .primary)
                .strikethrough(draft.status == "已完成")
                .multilineTextAlignment(.leading)
                .onChange(of: draft.title) { _, _ in bumpOperation() }
                .accessibilityIdentifier("todoTitle")

            Divider().opacity(0.5)

            let descBody = NoteBody(draft.desc)
            if !descBody.images.isEmpty && !editingRawDesc {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(descBody.parts.indices, id: \.self) { index in
                        switch descBody.parts[index] {
                        case .text(let text):
                            LinkableText(text)
                                .font(.subheadline)
                                .foregroundStyle(.primary)
                                .textSelection(.enabled)
                        case .image(let position):
                            NoteImageButton(images: descBody.images, index: position)
                        }
                    }
                    HStack {
                        Spacer()
                        Button("编辑备注") { editingRawDesc = true }
                            .font(.caption.weight(.medium))
                            .foregroundStyle(Color.wao)
                            .buttonStyle(.plain)
                    }
                }
            } else {
                TextField("添加备注或详细说明…", text: $draft.desc, axis: .vertical)
                    .font(.subheadline)
                    .foregroundStyle(.primary)
                    .lineLimit(3...12)
                    .multilineTextAlignment(.leading)
                    .onChange(of: draft.desc) { _, _ in bumpOperation() }

                if !descBody.images.isEmpty {
                    NoteImageStrip(images: descBody.images)
                    HStack {
                        Spacer()
                        Button("完成预览") { editingRawDesc = false }
                            .font(.caption.weight(.medium))
                            .foregroundStyle(Color.wao)
                            .buttonStyle(.plain)
                    }
                }
            }

            DetectedLinksStrip(texts: [draft.title, descBody.images.isEmpty ? draft.desc : descBody.summary])
        }
        .padding(14)
        .background(TodoTheme.cardBackground, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private var scheduleCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("截止日期", systemImage: "calendar")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.primary)
                Spacer()
                if !draft.due.isEmpty {
                    Button("清除") {
                        draft.due = ""
                        bumpOperation()
                    }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                    .buttonStyle(.plain)
                }
            }

            HStack(spacing: 8) {
                quickDueChip("今天", day: WorkDate.day())
                quickDueChip("明天", day: WorkDate.day(offset: 1))
                quickDueChip("下周", day: WorkDate.day(offset: 7))
                Spacer()
            }

            DatePicker(
                draft.due.isEmpty ? "选择截止日期" : "已设截止日",
                selection: Binding(
                    get: { WorkDate.date(draft.due) ?? .now },
                    set: {
                        draft.due = WorkDate.day($0)
                        bumpOperation()
                    }
                ),
                displayedComponents: .date
            )
            .font(.subheadline)
            .tint(Color.wao)

            Divider().opacity(0.5)

            Toggle(isOn: Binding(
                get: { hasExecutionRange },
                set: { enabled in
                    hasExecutionRange = enabled
                    draft.scheduleModified = true
                    if enabled {
                        let baseDay = WorkDate.date(draft.due) ?? .now
                        var comps = WorkDate.calendar.dateComponents([.year, .month, .day], from: baseDay)
                        let nowHour = WorkDate.calendar.component(.hour, from: .now)
                        comps.hour = min(22, max(9, nowHour + 1))
                        comps.minute = 0
                        let start = WorkDate.calendar.date(from: comps) ?? baseDay
                        executionStart = start
                        executionEnd = start.addingTimeInterval(3600)
                        syncExecutionToDraft()
                    } else {
                        draft.start = ""
                        draft.startAt = nil
                        draft.endAt = nil
                        bumpOperation()
                    }
                }
            )) {
                Label("执行时间段", systemImage: "clock")
                    .font(.subheadline.weight(.medium))
            }
            .tint(Color.wao)

            if hasExecutionRange {
                DatePicker("开始时间", selection: $executionStart, displayedComponents: [.date, .hourAndMinute])
                    .font(.subheadline)
                    .onChange(of: executionStart) { _, newStart in
                        if executionEnd < newStart.addingTimeInterval(300) {
                            executionEnd = newStart.addingTimeInterval(3600)
                        }
                        syncExecutionToDraft()
                    }

                DatePicker("结束时间", selection: $executionEnd, in: executionStart.addingTimeInterval(300)..., displayedComponents: [.date, .hourAndMinute])
                    .font(.subheadline)
                    .onChange(of: executionEnd) { _, _ in
                        syncExecutionToDraft()
                    }
            }
        }
        .padding(14)
        .background(TodoTheme.cardBackground, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func quickDueChip(_ label: String, day: String) -> some View {
        let selected = draft.due == day
        return Button {
            draft.due = day
            bumpOperation()
            TodoHaptics.selection()
        } label: {
            Text(label)
                .font(.caption.weight(.medium))
                .foregroundStyle(selected ? Color.wao : .secondary)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(
                    (selected ? Color.wao.opacity(0.14) : TodoTheme.chipBackground),
                    in: Capsule()
                )
        }
        .buttonStyle(.plain)
    }

    private var subtasksCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("子任务", systemImage: "checklist")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.primary)
                if !currentSubs.isEmpty {
                    Text("\(subDoneCount)/\(currentSubs.count)")
                        .font(.caption.monospacedDigit().weight(.medium))
                        .foregroundStyle(subDoneCount == currentSubs.count ? .green : .secondary)
                }
                Spacer()
            }

            if !currentSubs.isEmpty {
                VStack(spacing: 0) {
                    ForEach(Array(currentSubs.enumerated()), id: \.element.id) { index, sub in
                        HStack(spacing: 8) {
                            TodoCheckbox(done: sub.done, priority: TodoPriority.from(sub.pr), size: 17) {
                                toggleSubtask(at: index)
                            }
                            .frame(width: 28, height: 28)

                            LinkableText(sub.text)
                                .font(.subheadline)
                                .foregroundStyle(sub.done ? .secondary : .primary)
                                .strikethrough(sub.done)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .multilineTextAlignment(.leading)

                            Button {
                                removeSubtask(at: index)
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .font(.subheadline)
                                    .foregroundStyle(.tertiary)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("移除子任务")
                        }
                        .padding(.vertical, 6)
                        if index < currentSubs.count - 1 {
                            Divider().padding(.leading, 36).opacity(0.4)
                        }
                    }
                }
            }

            HStack(spacing: 8) {
                Image(systemName: "plus.circle")
                    .font(.subheadline)
                    .foregroundStyle(Color.wao)
                TextField("添加子任务…", text: $newSubtaskText)
                    .font(.subheadline)
                    .submitLabel(.done)
                    .onSubmit { appendSubtask() }
                if !newSubtaskText.trimmed.isEmpty {
                    Button("添加") { appendSubtask() }
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Color.wao)
                        .buttonStyle(.plain)
                }
            }
            .padding(.top, 2)
        }
        .padding(14)
        .background(TodoTheme.cardBackground, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private var commentsCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("评论", systemImage: "bubble.left")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.primary)
                if !comments.isEmpty {
                    Text("\(comments.count)")
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
                Spacer()
                if loadingDetail {
                    ProgressView().controlSize(.mini)
                }
            }

            if !comments.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(comments) { comment in
                        VStack(alignment: .leading, spacing: 3) {
                            HStack {
                                Text(authorName(comment.who))
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.primary)
                                Spacer()
                                Text(WorkDate.commentTimeLabel(comment.time))
                                    .font(.caption2)
                                    .foregroundStyle(.tertiary)
                            }
                            LinkableText(comment.text)
                                .font(.subheadline)
                                .foregroundStyle(.primary)
                                .multilineTextAlignment(.leading)
                                .textSelection(.enabled)
                        }
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(TodoTheme.chipBackground, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                }
            }

            if isSyncedTask {
                HStack(spacing: 8) {
                    TextField(space.network.isOnline ? "写一条评论…" : "联网后可发表评论", text: $newCommentText, axis: .vertical)
                        .font(.subheadline)
                        .lineLimit(1...4)
                        .disabled(!space.network.isOnline || postingComment)
                    Button {
                        Task { await submitComment() }
                    } label: {
                        if postingComment {
                            ProgressView().controlSize(.small)
                        } else {
                            Image(systemName: "paperplane.fill")
                                .font(.subheadline)
                                .foregroundStyle(
                                    (!newCommentText.trimmed.isEmpty && space.network.isOnline) ? Color.wao : Color(.systemGray3)
                                )
                        }
                    }
                    .buttonStyle(.plain)
                    .disabled(newCommentText.trimmed.isEmpty || !space.network.isOnline || postingComment)
                    .accessibilityLabel("发表评论")
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(TodoTheme.chipBackground, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
            } else {
                Text("待办同步到服务端后即可发表评论")
                    .font(.caption)
                    .foregroundStyle(.tertiary)
            }
        }
        .padding(14)
        .background(TodoTheme.cardBackground, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func authorName(_ memberId: String?) -> String {
        guard let id = memberId, !id.isEmpty else { return "成员" }
        if id == space.me { return "我" }
        return space.contacts.first { $0.id == id }?.name ?? id
    }

    private func bumpOperation() {
        draft.operation = UUID().uuidString.lowercased()
        problem = nil
    }

    private func syncExecutionToDraft() {
        draft.scheduleModified = true
        draft.start = WorkDate.day(executionStart)
        draft.startAt = WorkDate.time(executionStart)
        draft.endAt = WorkDate.time(executionEnd)
        bumpOperation()
    }

    private func toggleSubtask(at index: Int) {
        var list = currentSubs
        guard list.indices.contains(index) else { return }
        list[index].done.toggle()
        draft.subs = list
        draft.subsModified = true
        bumpOperation()
    }

    private func removeSubtask(at index: Int) {
        var list = currentSubs
        guard list.indices.contains(index) else { return }
        list.remove(at: index)
        draft.subs = list
        draft.subsModified = true
        bumpOperation()
    }

    private func appendSubtask() {
        let text = newSubtaskText.trimmed
        guard !text.isEmpty else { return }
        var list = currentSubs
        list.append(TodoSubtask(text: text, done: false, pr: "P2"))
        draft.subs = list
        draft.subsModified = true
        newSubtaskText = ""
        bumpOperation()
        TodoHaptics.lightTap()
    }

    private func loadFreshDetailIfNeeded() async {
        guard isSyncedTask, space.network.isOnline else { return }
        loadingDetail = true
        defer { loadingDetail = false }
        if let detail = try? await space.api.todoDetail(draft.id) {
            latestTask = detail
            comments = detail.comments ?? []
            if !draft.subsModified, let remoteSubs = detail.subs {
                draft.subs = remoteSubs
            }
        }
    }

    private func submitComment() async {
        let text = newCommentText.trimmed
        guard !text.isEmpty, !postingComment else { return }
        postingComment = true
        problem = nil
        defer { postingComment = false }
        do {
            let created = try await space.api.addTodoComment(draft.id, text: text)
            comments.append(created)
            newCommentText = ""
            TodoHaptics.success()
            // Adding a comment updates server editVersion; refresh detail so subsequent save stays in sync.
            if let fresh = try? await space.api.todoDetail(draft.id) {
                latestTask = fresh
                comments = fresh.comments ?? comments
                if let nextVersion = fresh.editVersion {
                    draft.version = nextVersion
                }
            }
            await space.refreshTodos()
        } catch {
            problem = error.localizedDescription
        }
    }

    private func saveChanges() async {
        guard !saving, !draft.title.trimmed.isEmpty else { return }
        saving = true
        problem = nil
        defer { saving = false }
        do {
            _ = try await space.saveTodoLocalFirst(draft)
            try? space.drafts.keep(draft, discard: true)
            TodoHaptics.success()
            onSaved()
            dismiss()
        } catch {
            try? space.drafts.keep(draft)
            problem = error.localizedDescription
        }
    }

    private func deleteTask() async {
        guard !deleting else { return }
        deleting = true
        problem = nil
        defer { deleting = false }
        await onDeleted(draft.id)
        try? space.drafts.keep(draft, discard: true)
        dismiss()
    }
}
