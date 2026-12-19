import SwiftUI

struct PhoneTodosView: View {
    @EnvironmentObject private var space: Workspace
    @Environment(\.scenePhase) private var phase
    @State private var drafts: [TodoDraft] = []
    @State private var editing: TodoDraft?
    @State private var review: NoteDraft?
    @State private var scope = PhoneTodo.Scope.today
    @State private var query = ""
    @State private var now = Date.now
    @State private var problem: String?
    @State private var loading = false
    @State private var request = UUID()

    private var tasks: [PhoneTodo] { space.todos }
    private var loaded: Bool { space.loadedTodos }

    private var unfinishedReview: NoteDraft? {
        let today = WorkDate.day(now)
        return space.localNotes.first { $0.reviewDay == today && $0.revision == nil }
    }

    private var rows: [PhoneTodo] {
        tasks.filter {
            $0.matches(scope, now: now) && (query.trimmed.isEmpty || $0.title.localizedCaseInsensitiveContains(query.trimmed)
                || $0.desc?.localizedCaseInsensitiveContains(query.trimmed) == true)
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            SyncStatusBar()
            Picker("待办范围", selection: $scope) {
                ForEach(PhoneTodo.Scope.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }.pickerStyle(.segmented).padding(.horizontal).padding(.vertical, 8)
            List {
                if let problem, (space.network.isOnline || tasks.isEmpty) {
                    LoadProblem(message: problem, retry: load)
                }
                Button {
                    editing = TodoDraft(due: scope.due(.now))
                } label: {
                    Label(scope == .tomorrow ? "添加明天的待办" : "添加待办", systemImage: "plus.circle")
                }.accessibilityIdentifier("addTodo")
                if !drafts.isEmpty {
                    Section("本机草稿") {
                        ForEach(drafts) { draft in
                            Button(draft.title.trimmed.isEmpty ? "未命名待办" : draft.title) { editing = draft }
                        }
                    }
                }
                if loading && tasks.isEmpty { ProgressView() }
                if scope == .today && (unfinishedReview != nil || (loaded && problem == nil && (!loading || !tasks.isEmpty))) {
                    Button {
                        review = unfinishedReview ?? PhoneTodo.review(tasks, now: now)
                    } label: {
                        Label(unfinishedReview == nil ? "写今日总结" : "继续写今日总结", systemImage: "square.and.pencil")
                    }.accessibilityIdentifier("todayReview")
                }
                if rows.isEmpty && !loading && problem == nil {
                    ContentUnavailableView(query.trimmed.isEmpty ? "暂无待办" : "没有匹配的待办", systemImage: "checklist")
                }
                taskSection(rows.filter { !$0.done }, title: "待完成")
                taskSection(rows.filter(\.done), title: scope == .today ? "今日完成" : "已完成")
            }.listStyle(.plain).refreshable { await load() }
        }
        .navigationTitle("待办").navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: "搜索待办")
        .sheet(item: $editing, onDismiss: { Task { await load() } }) { draft in
            PlannerEditor(title: draft.version == nil ? "新建待办" : "编辑待办", draft: draft) { value in
                TodoFields(draft: value, latest: tasks.first { $0.id == draft.id })
            } save: { value in
                _ = try await space.saveTodoLocalFirst(value)
            }
        }
        .sheet(item: $review, onDismiss: space.refreshDrafts) { value in NoteEditor(draft: value) {} }
        .task(id: "\(phase == .active)-\(space.network.isOnline)") {
            drafts = (try? space.drafts.planning(TodoDraft.self)) ?? []
            if phase == .active && space.network.isOnline { await load() }
        }
        .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged)) { _ in now = .now }
    }

    @ViewBuilder private func taskSection(_ values: [PhoneTodo], title: String) -> some View {
        if !values.isEmpty {
            Section("\(title) · \(values.count)") {
                ForEach(values) { row in
                    let pending = space.hasPendingSync(id: row.id)
                    let canEdit = row.editVersion != nil || pending
                    HStack(spacing: 8) {
                        Button { Task { await toggle(row) } } label: {
                            Image(systemName: row.done ? "checkmark.circle.fill" : "circle")
                                .font(.title2).foregroundStyle(row.done ? Color.green : Color.secondary)
                                .frame(width: 40, height: 44)
                        }.accessibilityLabel(row.done ? "重新打开" : "标为完成")
                         .disabled(drafts.contains { $0.id == row.id } || !canEdit)
                        Button {
                            editing = drafts.first { $0.id == row.id } ?? space.pendingTodoDraft(id: row.id) ?? TodoDraft(row)
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 6) {
                                    Text(row.title).strikethrough(row.done).foregroundStyle(.primary)
                                    if pending {
                                        Text("待同步")
                                            .font(.caption2.weight(.medium))
                                            .foregroundStyle(Color.orange)
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 2)
                                            .background(Color.orange.opacity(0.12), in: Capsule())
                                    }
                                }
                                if !row.deadline.isEmpty {
                                    Text("截止 " + row.deadline).font(.caption)
                                        .foregroundStyle(!row.done && row.deadline < WorkDate.day(now) ? Color.red : Color.secondary)
                                } else if !row.schedule.isEmpty {
                                    Text("执行 " + row.schedule).font(.caption).foregroundStyle(.secondary)
                                }
                            }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                        }.disabled(!canEdit)
                    }.buttonStyle(.borderless)
                }
            }
        }
    }

    private func load() async {
        let key = UUID()
        request = key
        now = .now
        drafts = (try? space.drafts.planning(TodoDraft.self)) ?? []
        guard space.network.isOnline else {
            problem = nil
            return
        }
        loading = true
        defer { if key == request { loading = false } }
        let error = await space.refreshTodos()
        guard key == request, !Task.isCancelled else { return }
        problem = error?.localizedDescription
    }

    private func toggle(_ row: PhoneTodo) async {
        guard row.editVersion != nil || space.hasPendingSync(id: row.id) else { return }
        if let message = await space.toggleTodo(row) {
            problem = message
        } else {
            problem = nil
        }
    }
}

private struct TodoFields: View {
    @Binding var draft: TodoDraft
    let latest: PhoneTodo?
    var body: some View {
        if let latest, let rebased = draft.rebased(on: latest) {
            Section("其他设备已保存的版本") {
                Text(latest.title).textSelection(.enabled)
                if let desc = latest.desc, !desc.isEmpty { Text(desc).textSelection(.enabled) }
                LabeledContent("截止日期", value: latest.deadline.isEmpty ? "无" : latest.deadline)
                LabeledContent("状态", value: latest.status)
                Text("请对照下方草稿。继续编辑会保留新版状态，保存时才替换标题、备注和截止日期。")
                    .font(.footnote).foregroundStyle(.secondary)
                Button("保留草稿，基于新版编辑") { draft = rebased }
            }
        }
        Section {
            TextField("待办标题", text: $draft.title, axis: .vertical).accessibilityIdentifier("todoTitle")
            TextField("备注", text: $draft.desc, axis: .vertical).lineLimit(3...10)
            if draft.version == nil { LabeledContent("清单", value: "个人收集箱") }
        }
        Section {
            HStack {
                Button("今天") { draft.due = WorkDate.day() }
                Spacer()
                Button("明天") { draft.due = WorkDate.day(offset: 1) }
                Spacer()
                Button("无截止日期") { draft.due = "" }
            }.buttonStyle(.borderless)
            DatePicker(draft.due.isEmpty ? "设置截止日期" : "截止日期", selection: Binding(
                get: { WorkDate.date(draft.due) ?? .now }, set: { draft.due = WorkDate.day($0) }
            ), displayedComponents: .date)
            if draft.due.isEmpty { Text("未设置截止日期").font(.footnote).foregroundStyle(.secondary) }
        }
    }
}
