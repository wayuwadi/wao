import SwiftUI
import UniformTypeIdentifiers

struct TodoDetailSheet: View {
    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss

    @State private var draft: TodoDraft
    @State private var latestTask: PhoneTodo?
    @State private var comments: [TodoComment]
    @State private var sourceMessage: TaskSourceMessage?
    @State private var newSubtaskText = ""
    @State private var newCommentText = ""
    @State private var postingComment = false
    @State private var saving = false
    @State private var deleting = false
    @State private var confirmDelete = false
    @State private var problem: String?
    @State private var scheduleExpanded = false
    @State private var hasExecutionRange = false
    @State private var executionStart = Date.now
    @State private var executionEnd = Date.now.addingTimeInterval(3600)
    @State private var loadingDetail = false
    @State private var editingRawDesc = false

    // Auto-save debounce state (0.6s debounce + flush on close)
    @State private var hasUnsavedChanges = false
    @State private var autoSaveStatus: AutoSaveStatus = .idle
    @State private var debounceTask: Task<Void, Never>?

    // Drag-and-drop state for sibling subtasks & independent child tasks
    @State private var draggingSubId: String?
    @State private var draggingChildTaskId: String?
    @State private var swipedSubtaskId: String?
    @State private var localNotice: String?

    // 4-second undo capsule for swipe-deleted subtasks (PR #414 P1-2)
    @State private var subtaskUndoBanner: TodoSubtaskUndoBanner?
    @State private var subtaskUndoProgress: CGFloat = 1.0
    @State private var subtaskUndoTask: Task<Void, Never>?

    private enum AutoSaveStatus: Equatable {
        case idle
        case saving
        case saved
        case draftLocal
    }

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
        (draft.subs ?? []).filter { $0.status != "已放弃" }
    }

    private var subtaskTree: [TodoSubtaskTreeNode] {
        TodoHierarchy.buildSubtaskTree(currentSubs)
    }

    private var independentChildTasks: [PhoneTodo] {
        space.todos.filter { $0.parentTaskId == draft.id }
    }

    private var subDoneCount: Int {
        currentSubs.filter(\.done).count
    }

    private var isSyncedTask: Bool {
        draft.version != nil && !space.hasPendingSync(id: draft.id)
    }

    private var scheduleSummaryText: String {
        var parts: [String] = []
        if !draft.due.isEmpty {
            let today = WorkDate.day()
            let tomorrow = WorkDate.day(offset: 1)
            if draft.due == today {
                parts.append("今天")
            } else if draft.due == tomorrow {
                parts.append("明天")
            } else {
                parts.append(WorkDate.monthDay(draft.due))
            }
        }
        if hasExecutionRange {
            let startStr = WorkDate.timeOnly(WorkDate.time(executionStart)) ?? ""
            let endStr = WorkDate.timeOnly(WorkDate.time(executionEnd)) ?? ""
            if !startStr.isEmpty && !endStr.isEmpty {
                parts.append("\(startStr)-\(endStr)")
            }
        }
        return parts.isEmpty ? "设置日期与时段" : parts.joined(separator: " · ")
    }

    var body: some View {
        NavigationStack {
            ZStack(alignment: .bottom) {
                ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if let problem {
                        ErrorBanner(message: problem)
                            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }

                    if let localNotice {
                        HStack(spacing: 6) {
                            Image(systemName: "info.circle.fill")
                                .font(.caption)
                                .foregroundStyle(.orange)
                            Text(localNotice)
                                .font(.caption.weight(.medium))
                                .foregroundStyle(.secondary)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.orange.opacity(0.10), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }

                    if let latest = latestTask ?? space.todos.first(where: { $0.id == draft.id }),
                       let rebased = draft.rebased(on: latest) {
                        conflictCard(latest: latest, rebased: rebased)
                    }

                    topControlCard

                    if let sourceMessage {
                        sourceMessageCard(sourceMessage)
                    }

                    scheduleCompactCard
                    contentCard
                    subtasksCard

                    if !independentChildTasks.isEmpty {
                        independentChildrenCard
                    }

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

                if let banner = subtaskUndoBanner {
                    subtaskUndoOverlay(banner)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                        .zIndex(10)
                }
            }
            .navigationTitle(draft.version == nil ? "新建待办" : "待办详情")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    autoSaveIndicator
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("完成") {
                        Task { await flushAndDismiss() }
                    }
                    .fontWeight(.semibold)
                    .disabled(deleting)
                    .accessibilityIdentifier("closeTodoDetail")
                }
            }
            .confirmationDialog("确定删除这条待办？删除后无法恢复。", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("删除待办", role: .destructive) {
                    Task { await deleteTask() }
                }
            }
        }
        .preferredColorScheme(.light)
        .environment(\.timeZone, WorkDate.zone)
        .task {
            await loadFreshDetailIfNeeded()
        }
        .onDisappear {
            debounceTask?.cancel()
            subtaskUndoTask?.cancel()
            if hasUnsavedChanges && !deleting && !draft.title.trimmed.isEmpty {
                let snapshot = draft
                let ws = space
                Task { @MainActor in
                    _ = try? await ws.saveTodoLocalFirst(snapshot)
                }
            }
        }
    }

    @ViewBuilder
    private var autoSaveIndicator: some View {
        switch autoSaveStatus {
        case .saving:
            HStack(spacing: 4) {
                ProgressView().controlSize(.mini)
                Text("保存中")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        case .saved:
            HStack(spacing: 3) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.caption2)
                    .foregroundStyle(.green)
                Text("已保存")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        case .draftLocal:
            Text("草稿已留存")
                .font(.caption.weight(.medium))
                .foregroundStyle(.orange)
        case .idle:
            EmptyView()
        }
    }

    // MARK: - Source Chat Message Card (PR #321)

    @ViewBuilder
    private func sourceMessageCard(_ source: TaskSourceMessage) -> some View {
        if source.accessible, let roomId = source.roomId, let seq = source.seq {
            Button {
                TodoHaptics.lightTap()
                Task {
                    await flushIfNeeded()
                    dismiss()
                    space.requestChatJump(roomId: roomId, seq: seq)
                }
            } label: {
                HStack(alignment: .center, spacing: 10) {
                    Image(systemName: "bubble.left.and.text.bubble.right.fill")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(Color.wao)
                        .frame(width: 30, height: 30)
                        .background(Color.wao.opacity(0.12), in: RoundedRectangle(cornerRadius: 8, style: .continuous))

                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            Text("来自《\(source.roomTitle ?? "原会话")》")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                            Spacer(minLength: 4)
                            HStack(spacing: 2) {
                                Text("查看原消息")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(Color.wao)
                                Image(systemName: "chevron.right")
                                    .font(.system(size: 10, weight: .bold))
                                    .foregroundStyle(Color.wao)
                            }
                            .fixedSize(horizontal: true, vertical: false)
                        }
                        if let snippet = source.snippet?.trimmed, !snippet.isEmpty {
                            Text(snippet)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.tail)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(TodoTheme.cardBackground, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 13, style: .continuous)
                        .strokeBorder(Color.wao.opacity(0.18), lineWidth: 0.7)
                )
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("todoSourceMessageJump")
        } else {
            HStack(spacing: 8) {
                Image(systemName: "lock.slash")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                Text("原聊天消息已撤回或无访问权限")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer()
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(TodoTheme.chipBackground, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .accessibilityIdentifier("todoSourceMessageInaccessible")
        }
    }

    // MARK: - Conflict Card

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
                scheduleAutoSave()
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

    // MARK: - Top Control Card

    private var topControlCard: some View {
        HStack(spacing: 10) {
            TodoCheckbox(done: draft.status == "已完成", priority: currentPriority, size: 22) {
                draft.status = draft.status == "已完成" ? "待办" : "已完成"
                markDirtyAndScheduleSave()
            }

            Menu {
                Button {
                    draft.project = ""
                    markDirtyAndScheduleSave()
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
                            markDirtyAndScheduleSave()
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
                        markDirtyAndScheduleSave()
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
        .padding(.vertical, 9)
        .background(TodoTheme.cardBackground, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    // MARK: - Collapsible Single-Line Date & Execution Schedule Capsule

    private var scheduleCompactCard: some View {
        let hasDate = !draft.due.isEmpty || hasExecutionRange
        return VStack(alignment: .leading, spacing: 10) {
            Button {
                TodoHaptics.selection()
                withAnimation(.spring(response: 0.25, dampingFraction: 0.86)) {
                    scheduleExpanded.toggle()
                }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "calendar")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(hasDate ? Color.wao : .secondary)
                    Text(scheduleSummaryText)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(hasDate ? .primary : .secondary)
                        .lineLimit(1)
                    Spacer()
                    if hasDate && !scheduleExpanded {
                        Text("调整")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(Color.wao)
                    }
                    Image(systemName: scheduleExpanded ? "chevron.up" : "chevron.down")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(.tertiary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("todoScheduleCapsule")

            if scheduleExpanded {
                Divider().opacity(0.45)

                HStack(spacing: 8) {
                    quickDueChip("今天", day: WorkDate.day())
                    quickDueChip("明天", day: WorkDate.day(offset: 1))
                    quickDueChip("下周", day: WorkDate.day(offset: 7))
                    Spacer()
                    if !draft.due.isEmpty {
                        Button("清除") {
                            draft.due = ""
                            markDirtyAndScheduleSave()
                        }
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.secondary)
                        .buttonStyle(.plain)
                    }
                }

                DatePicker(
                    draft.due.isEmpty ? "选择截止日期" : "已设截止日",
                    selection: Binding(
                        get: { WorkDate.date(draft.due) ?? .now },
                        set: {
                            draft.due = WorkDate.day($0)
                            markDirtyAndScheduleSave()
                        }
                    ),
                    displayedComponents: .date
                )
                .font(.subheadline)
                .tint(Color.wao)

                Divider().opacity(0.45)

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
                            markDirtyAndScheduleSave()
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
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .background(TodoTheme.cardBackground, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func quickDueChip(_ label: String, day: String) -> some View {
        let selected = draft.due == day
        return Button {
            draft.due = day
            markDirtyAndScheduleSave()
            TodoHaptics.selection()
        } label: {
            Text(label)
                .font(.caption.weight(.medium))
                .foregroundStyle(selected ? Color.wao : .secondary)
                .padding(.horizontal, 11)
                .padding(.vertical, 5.5)
                .background(
                    (selected ? Color.wao.opacity(0.14) : TodoTheme.chipBackground),
                    in: Capsule()
                )
        }
        .buttonStyle(.plain)
    }

    // MARK: - Title & Description Content Card

    private var contentCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            TextField("待办标题", text: $draft.title, axis: .vertical)
                .font(.system(size: 17.5, weight: .semibold))
                .foregroundStyle(draft.status == "已完成" ? .secondary : .primary)
                .strikethrough(draft.status == "已完成")
                .multilineTextAlignment(.leading)
                .onChange(of: draft.title) { _, _ in markDirtyAndScheduleSave() }
                .accessibilityIdentifier("todoTitle")

            Divider().opacity(0.45)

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
                    .lineLimit(2...10)
                    .multilineTextAlignment(.leading)
                    .onChange(of: draft.desc) { _, _ in markDirtyAndScheduleSave() }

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

    // MARK: - Recursive Subtask Tree with Drag-to-Reorder (PR #333)

    private var subtasksCard: some View {
        let nodes = subtaskTree
        let canDrag = isSyncedTask && space.network.isOnline

        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("子任务", systemImage: "checklist")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.primary)
                if !currentSubs.isEmpty {
                    Text("\(subDoneCount)/\(currentSubs.count)")
                        .font(.caption.monospacedDigit().weight(.medium))
                        .foregroundStyle(subDoneCount == currentSubs.count ? .green : .secondary)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(TodoTheme.chipBackground, in: Capsule())
                }
                Spacer()
                if !currentSubs.isEmpty {
                    Text(canDrag ? "长按右侧手柄可排序" : "离线暂不可拖拽排序")
                        .font(.caption2)
                        .foregroundStyle(TodoTheme.hintInk)
                }
            }

            if !nodes.isEmpty {
                VStack(spacing: 0) {
                    ForEach(nodes) { node in
                        subtaskTreeRow(node, canDrag: canDrag)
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

    private func subtaskTreeRow(_ node: TodoSubtaskTreeNode, canDrag: Bool) -> some View {
        let visualDepth = node.depth
        let metrics = TodoHierarchyMetrics.forDepth(visualDepth)
        let isDragging = draggingSubId == node.id

        let dragHandle = Image(systemName: "line.3.horizontal")
            .font(.system(size: 14, weight: .medium))
            .foregroundStyle(canDrag ? Color(.systemGray2) : Color(.systemGray4))
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
            .onTapGesture {
                if !space.network.isOnline {
                    showLocalNotice("离线状态下暂不支持拖拽排序，请联网后重试")
                }
            }
            .accessibilityLabel("拖拽排序手柄")
            .accessibilityIdentifier("subtaskDragHandle-\(node.id)")

        let rowContent = HStack(alignment: .center, spacing: 6) {
            TodoCheckbox(
                done: node.subtask.done,
                priority: TodoPriority.from(node.subtask.pr),
                size: visualDepth == 0 ? 17 : 15,
                hitSize: 28
            ) {
                toggleSubtask(id: node.id)
            }

            LinkableText(node.subtask.text)
                .font(.system(
                    size: visualDepth == 0 ? 14.5 : (visualDepth == 1 ? 13.5 : 13),
                    weight: visualDepth == 0 ? .medium : .regular
                ))
                .foregroundStyle(
                    TodoTheme.detailSubtaskTitleColor(forVisualDepth: visualDepth, done: node.subtask.done)
                )
                .strikethrough(node.subtask.done)
                .frame(maxWidth: .infinity, alignment: .leading)
                .multilineTextAlignment(.leading)

            if canDrag {
                dragHandle
                    .onDrag {
                        swipedSubtaskId = nil
                        draggingSubId = node.id
                        TodoHaptics.lightTap()
                        return NSItemProvider(object: node.id as NSString)
                    }
            } else {
                dragHandle
            }
        }
        .padding(.leading, CGFloat(metrics.indent))
        .frame(minHeight: 44)
        .background(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(isDragging ? Color.wao.opacity(0.08) : TodoTheme.cardBackground)
        )
        .overlay(alignment: .leading) {
            TodoTreeGuideLines(
                depth: visualDepth,
                isLastSibling: node.isLastSibling,
                ancestorLines: node.ancestorLines,
                branchY: 22
            )
        }

        let swipeableRow = SubtaskSwipeToDeleteRow(
            isOpen: Binding(
                get: { swipedSubtaskId == node.id },
                set: { open in
                    withAnimation(.spring(response: 0.24, dampingFraction: 0.86)) {
                        swipedSubtaskId = open ? node.id : (swipedSubtaskId == node.id ? nil : swipedSubtaskId)
                    }
                }
            ),
            onDelete: {
                removeSubtaskWithUndo(id: node.id)
            }
        ) {
            rowContent
        }
        .accessibilityAction(named: "删除子任务") {
            removeSubtaskWithUndo(id: node.id)
        }

        return Group {
            if canDrag {
                swipeableRow
                    .onDrop(
                        of: [UTType.text],
                        delegate: SubtaskReorderDropDelegate(
                            targetId: node.id,
                            draggingId: $draggingSubId,
                            onReorder: { sourceId, targetId in
                                handleSubtaskReorder(movingId: sourceId, targetId: targetId)
                            }
                        )
                    )
            } else {
                swipeableRow
            }
        }
    }

    private func subtaskUndoOverlay(_ banner: TodoSubtaskUndoBanner) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Image(systemName: "trash.circle.fill")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Color(red: 0.96, green: 0.56, blue: 0.45))

                Text("已删除子任务《\(banner.title)》")
                    .font(.system(size: 13.5, weight: .medium))
                    .foregroundStyle(.white)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(maxWidth: .infinity, alignment: .leading)

                Rectangle()
                    .fill(Color.white.opacity(0.22))
                    .frame(width: 1, height: 14)

                Button {
                    restoreDeletedSubtask(banner)
                } label: {
                    Text("撤回")
                        .font(.system(size: 13.5, weight: .bold))
                        .foregroundStyle(Color(red: 0.62, green: 0.69, blue: 1.0))
                        .padding(.horizontal, 4)
                        .padding(.vertical, 2)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("subtaskUndoButton")
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 11)

            GeometryReader { geo in
                Rectangle()
                    .fill(Color.wao.opacity(0.85))
                    .frame(width: max(0, geo.size.width * subtaskUndoProgress), height: 2.5)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(height: 2.5)
        }
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(Color(red: 0.12, green: 0.13, blue: 0.17).opacity(0.92))
        )
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(Color.white.opacity(0.10), lineWidth: 0.6)
        )
        .shadow(color: Color.black.opacity(0.22), radius: 12, y: 5)
        .padding(.horizontal, 16)
        .padding(.bottom, 16)
        .accessibilityIdentifier("subtaskUndoCapsule")
    }

    // MARK: - Independent Child Tasks Card (PUT /api/tasks/{id}/children/order)

    private var independentChildrenCard: some View {
        let children = independentChildTasks
        let canDrag = isSyncedTask && space.network.isOnline

        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label("关联子任务", systemImage: "arrow.turn.down.right")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.primary)
                Text("\(children.filter(\.done).count)/\(children.count)")
                    .font(.caption.monospacedDigit().weight(.medium))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(TodoTheme.chipBackground, in: Capsule())
                Spacer()
            }

            VStack(spacing: 0) {
                ForEach(children) { child in
                    let row = HStack(spacing: 8) {
                        TodoCheckbox(done: child.done, priority: child.priority, size: 16, hitSize: 26) {
                            Task { _ = await space.toggleTodo(child) }
                        }
                        Text(child.title)
                            .font(.system(size: 14, weight: .regular))
                            .foregroundStyle(child.done ? .secondary : .primary)
                            .strikethrough(child.done)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .lineLimit(2)

                        Image(systemName: "line.3.horizontal")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(canDrag ? Color(.systemGray2) : Color(.systemGray4))
                            .frame(width: 24, height: 26)
                    }
                    .padding(.vertical, 5)

                    if canDrag {
                        row
                            .onDrag {
                                draggingChildTaskId = child.id
                                TodoHaptics.lightTap()
                                return NSItemProvider(object: child.id as NSString)
                            }
                            .onDrop(
                                of: [UTType.text],
                                delegate: SubtaskReorderDropDelegate(
                                    targetId: child.id,
                                    draggingId: $draggingChildTaskId,
                                    onReorder: { sourceId, targetId in
                                        handleChildTaskReorder(movingId: sourceId, targetId: targetId)
                                    }
                                )
                            )
                    } else {
                        row
                    }
                }
            }
        }
        .padding(14)
        .background(TodoTheme.cardBackground, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    // MARK: - Comments Card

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

    // MARK: - Helpers & Auto-Save

    private func authorName(_ memberId: String?) -> String {
        guard let id = memberId, !id.isEmpty else { return "成员" }
        if id == space.me { return "我" }
        return space.contacts.first { $0.id == id }?.name ?? id
    }

    private func markDirtyAndScheduleSave() {
        draft.operation = UUID().uuidString.lowercased()
        problem = nil
        hasUnsavedChanges = true
        scheduleAutoSave()
    }

    private func scheduleAutoSave() {
        debounceTask?.cancel()
        debounceTask = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled else { return }
            await persistAutoSave()
        }
    }

    private func persistAutoSave() async {
        guard hasUnsavedChanges, !saving, !deleting, !draft.title.trimmed.isEmpty else { return }
        saving = true
        autoSaveStatus = .saving
        problem = nil
        let snapshot = draft
        defer { saving = false }
        do {
            let synced = try await space.saveTodoLocalFirst(snapshot)
            if let updated = space.todos.first(where: { $0.id == snapshot.id }),
               let nextVer = updated.editVersion {
                draft.version = nextVer
                latestTask = updated
            }
            try? space.drafts.keep(draft, discard: true)
            if draft.operation == snapshot.operation {
                hasUnsavedChanges = false
            }
            autoSaveStatus = synced ? .saved : .draftLocal
        } catch {
            try? space.drafts.keep(draft)
            autoSaveStatus = .draftLocal
            problem = error.localizedDescription
        }
    }

    private func flushIfNeeded() async {
        debounceTask?.cancel()
        if hasUnsavedChanges && !draft.title.trimmed.isEmpty {
            await persistAutoSave()
        }
    }

    private func flushAndDismiss() async {
        await flushIfNeeded()
        if !hasUnsavedChanges && autoSaveStatus == .saved {
            onSaved()
        }
        dismiss()
    }

    private func syncExecutionToDraft() {
        draft.scheduleModified = true
        draft.start = WorkDate.day(executionStart)
        draft.startAt = WorkDate.time(executionStart)
        draft.endAt = WorkDate.time(executionEnd)
        markDirtyAndScheduleSave()
    }

    private func toggleSubtask(id: String) {
        var list = draft.subs ?? []
        guard let index = list.firstIndex(where: { $0.id == id }) else { return }
        list[index].done.toggle()
        draft.subs = list
        draft.subsModified = true
        markDirtyAndScheduleSave()
    }

    private func removeSubtaskWithUndo(id: String) {
        let previousSubs = draft.subs ?? []
        guard let target = previousSubs.first(where: { $0.id == id }) else { return }
        var list = previousSubs
        list.removeAll { $0.id == id }
        withAnimation(.spring(response: 0.24, dampingFraction: 0.86)) {
            swipedSubtaskId = nil
            draft.subs = list
            draft.subsModified = true
        }
        markDirtyAndScheduleSave()
        TodoHaptics.lightTap()
        triggerSubtaskUndoBanner(deletedId: id, title: target.text, previousSubs: previousSubs)
    }

    private func triggerSubtaskUndoBanner(deletedId: String, title: String, previousSubs: [TodoSubtask]) {
        subtaskUndoTask?.cancel()
        let banner = TodoSubtaskUndoBanner(
            deletedSubtaskId: deletedId,
            title: title,
            previousSubs: previousSubs
        )
        withAnimation(.spring(response: 0.28, dampingFraction: 0.84)) {
            subtaskUndoBanner = banner
            subtaskUndoProgress = 1.0
        }
        withAnimation(.linear(duration: banner.duration)) {
            subtaskUndoProgress = 0.0
        }
        subtaskUndoTask = Task { @MainActor in
            try? await Task.sleep(for: .seconds(banner.duration))
            guard !Task.isCancelled, subtaskUndoBanner?.id == banner.id else { return }
            withAnimation(.easeOut(duration: 0.22)) {
                subtaskUndoBanner = nil
            }
        }
    }

    private func restoreDeletedSubtask(_ banner: TodoSubtaskUndoBanner) {
        subtaskUndoTask?.cancel()
        subtaskUndoTask = nil
        withAnimation(.spring(response: 0.24, dampingFraction: 0.86)) {
            subtaskUndoBanner = nil
            draft.subs = banner.previousSubs
            draft.subsModified = true
        }
        markDirtyAndScheduleSave()
        TodoHaptics.lightTap()
    }

    private func appendSubtask() {
        let text = newSubtaskText.trimmed
        guard !text.isEmpty else { return }
        var list = draft.subs ?? []
        list.append(TodoSubtask(text: text, done: false, pr: "P2"))
        draft.subs = list
        draft.subsModified = true
        newSubtaskText = ""
        markDirtyAndScheduleSave()
        TodoHaptics.lightTap()
    }

    private func handleSubtaskReorder(movingId: String, targetId: String) {
        guard space.network.isOnline else {
            showLocalNotice("离线状态下暂不支持拖拽排序，请联网后重试")
            return
        }
        let previousSubs = draft.subs ?? []
        guard let result = TodoHierarchy.reorderSiblingSubtasks(previousSubs, movingId: movingId, targetId: targetId) else {
            return
        }
        withAnimation(.spring(response: 0.24, dampingFraction: 0.85)) {
            draft.subs = result.reordered
        }
        TodoHaptics.selection()
        Task {
            do {
                let updated = try await space.reorderSubtasks(
                    taskId: draft.id,
                    parentSubId: result.parentSubId,
                    orderedIds: result.orderedIds,
                    optimisticSubs: result.reordered
                )
                latestTask = updated
                if let nextVersion = updated.editVersion {
                    draft.version = nextVersion
                }
                if let serverSubs = updated.subs {
                    draft.subs = serverSubs
                }
                autoSaveStatus = .saved
            } catch {
                withAnimation(.easeInOut(duration: 0.2)) {
                    draft.subs = previousSubs
                }
                problem = error.localizedDescription
            }
        }
    }

    private func handleChildTaskReorder(movingId: String, targetId: String) {
        guard space.network.isOnline else {
            showLocalNotice("离线状态下暂不支持拖拽排序，请联网后重试")
            return
        }
        guard let result = TodoHierarchy.reorderSiblingChildTasks(independentChildTasks, movingId: movingId, targetId: targetId) else {
            return
        }
        TodoHaptics.selection()
        Task {
            do {
                _ = try await space.reorderChildTasks(parentTaskId: draft.id, orderedIds: result.orderedIds)
                autoSaveStatus = .saved
            } catch {
                problem = error.localizedDescription
            }
        }
    }

    private func showLocalNotice(_ text: String) {
        withAnimation(.easeInOut(duration: 0.2)) {
            localNotice = text
        }
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(2.5))
            if localNotice == text {
                withAnimation(.easeOut(duration: 0.2)) {
                    localNotice = nil
                }
            }
        }
    }

    private func loadFreshDetailIfNeeded() async {
        guard isSyncedTask, space.network.isOnline else { return }
        loadingDetail = true
        defer { loadingDetail = false }

        async let detailFetch: PhoneTodo? = try? await space.api.todoDetail(draft.id)
        async let sourceFetch: TaskSourceMessage? = try? await space.api.taskSourceMessage(draft.id)
        let (detail, source) = await (detailFetch, sourceFetch)

        if let detail {
            latestTask = detail
            comments = detail.comments ?? []
            if !draft.subsModified, let remoteSubs = detail.subs {
                draft.subs = remoteSubs
            }
        }
        sourceMessage = source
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

    private func deleteTask() async {
        guard !deleting else { return }
        debounceTask?.cancel()
        hasUnsavedChanges = false
        deleting = true
        problem = nil
        defer { deleting = false }
        await onDeleted(draft.id)
        try? space.drafts.keep(draft, discard: true)
        dismiss()
    }
}

private struct SubtaskSwipeToDeleteRow<Content: View>: View {
    @Binding var isOpen: Bool
    let onDelete: () -> Void
    @ViewBuilder let content: () -> Content

    @State private var dragOffset: CGFloat = 0
    private let actionWidth: CGFloat = 72

    private var effectiveOffset: CGFloat {
        let base: CGFloat = isOpen ? -actionWidth : 0
        return min(0, max(-actionWidth - 24, base + dragOffset))
    }

    var body: some View {
        ZStack(alignment: .trailing) {
            HStack(spacing: 0) {
                Spacer(minLength: 0)
                Button(role: .destructive) {
                    onDelete()
                } label: {
                    Text("删除")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.white)
                        .frame(width: actionWidth, height: 40)
                        .background(Color.red, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("删除子任务")
            }
            .opacity(effectiveOffset < -4 ? 1 : 0)

            content()
                .offset(x: effectiveOffset)
                .highPriorityGesture(
                    DragGesture(minimumDistance: 18, coordinateSpace: .local)
                        .onChanged { value in
                            guard abs(value.translation.width) > abs(value.translation.height) * 1.25 else { return }
                            dragOffset = value.translation.width
                        }
                        .onEnded { value in
                            let dx = value.translation.width
                            let projected = (isOpen ? -actionWidth : 0) + dx
                            dragOffset = 0
                            if projected < -actionWidth * 0.5 {
                                isOpen = true
                            } else {
                                isOpen = false
                            }
                        }
                )
        }
        .clipped()
    }
}

private struct SubtaskReorderDropDelegate: DropDelegate {
    let targetId: String
    @Binding var draggingId: String?
    let onReorder: (String, String) -> Void

    func dropEntered(info: DropInfo) {
        // Keep visual feedback minimal; commit reorder on drop for atomic persistence.
    }

    func dropUpdated(info: DropInfo) -> DropProposal? {
        DropProposal(operation: .move)
    }

    func performDrop(info: DropInfo) -> Bool {
        defer { draggingId = nil }
        guard let sourceId = draggingId, sourceId != targetId else { return false }
        onReorder(sourceId, targetId)
        return true
    }
}
