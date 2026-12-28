import SwiftUI
import UIKit

struct PhoneTodosView: View {
    @EnvironmentObject private var space: Workspace
    @Environment(\.scenePhase) private var phase

    @State private var destination: TodoListDestination = .smart(.today)
    @State private var displayMode: TodoDisplayMode = .list
    @State private var sortOrder: TodoSortOrder = .defaultOrder
    @State private var showCompleted = true
    @State private var showCompletedInQuadrant = false
    @State private var collapsedOverrides: [String: Bool] = [:]

    @State private var showDrawer = false
    @State private var showSearchBar = false
    @State private var query = ""
    @FocusState private var searchFocused: Bool

    @State private var projects: [TodoProject] = []
    @State private var drafts: [TodoDraft] = []
    @State private var quickAddTarget: QuickAddTarget?
    @State private var detailTarget: DetailTarget?
    @State private var prioritySheetTask: PhoneTodo?
    @State private var deleteCandidate: PhoneTodo?
    @State private var review: NoteDraft?

    @State private var now = Date.now
    @State private var problem: String?
    @State private var toast: String?
    @State private var loading = false
    @State private var postponing = false
    @State private var request = UUID()

    private struct QuickAddTarget: Identifiable {
        let id = UUID()
        let initial: TodoQuickAddDraft
    }

    private struct DetailTarget: Identifiable {
        let id: String
        let draft: TodoDraft
        let task: PhoneTodo?
    }

    private var tasks: [PhoneTodo] { space.todos }
    private var loaded: Bool { space.loadedTodos }

    private var resolvedProjects: [TodoProject] {
        TodoPresentation.resolvedProjects(serverProjects: projects, tasks: tasks)
    }

    private var projectNamesById: [String: String] {
        Dictionary(uniqueKeysWithValues: resolvedProjects.map { ($0.id, $0.name) })
    }

    private var effectiveDisplayMode: TodoDisplayMode {
        if destination.isCompletedList { return .list }
        if destination.isQuadrantSmartList { return .quadrant }
        return displayMode
    }

    private var smartCounts: [TodoSmartList: Int] {
        TodoPresentation.smartListCounts(tasks: tasks, now: now)
    }

    private var projectCounts: [String: Int] {
        TodoPresentation.projectCounts(tasks: tasks)
    }

    private var openCount: Int {
        TodoPresentation.openCount(tasks: tasks, destination: destination, now: now)
    }

    private var sections: [TodoSection] {
        TodoPresentation.sections(
            tasks: tasks,
            destination: destination,
            sortOrder: sortOrder,
            showCompleted: showCompleted,
            query: query,
            now: now
        )
    }

    private var quadrantBuckets: [TodoQuadrantBucket] {
        TodoPresentation.quadrantBuckets(
            tasks: tasks,
            destination: destination,
            sortOrder: sortOrder,
            showCompleted: showCompletedInQuadrant,
            query: query,
            now: now
        )
    }

    private var pendingIds: Set<String> {
        Set(space.pendingSyncOps.filter(\.isOverlayActive).map(\.entityID))
    }

    private var draftIds: Set<String> {
        Set(drafts.map(\.id))
    }

    private var showProjectBadgeOnRows: Bool {
        if case .project = destination { return false }
        if destination == .smart(.inbox) { return false }
        return true
    }

    private var unfinishedReview: NoteDraft? {
        let today = WorkDate.day(now)
        return space.localNotes.first { $0.reviewDay == today && $0.revision == nil }
    }

    private func isCollapsed(_ section: TodoSection) -> Bool {
        collapsedOverrides[section.id] ?? section.defaultCollapsed
    }

    var body: some View {
        ZStack {
            VStack(spacing: 0) {
                SyncStatusBar()

                if showSearchBar {
                    searchBar
                        .transition(.move(edge: .top).combined(with: .opacity))
                }

                if effectiveDisplayMode == .quadrant {
                    TodoQuadrantView(
                        buckets: quadrantBuckets,
                        pendingIds: pendingIds,
                        draftIds: draftIds,
                        now: now,
                        onToggle: { row in Task { await toggle(row) } },
                        onOpen: openDetail,
                        onQuickAdd: { priority in
                            quickAddTarget = QuickAddTarget(
                                initial: TodoQuickAddDraft.make(for: destination, priority: priority, now: now)
                            )
                        }
                    )
                } else {
                    taskListView
                }
            }
            .background(TodoTheme.pageBackground)

            if !showDrawer {
                floatingAddButton
            }

            if let toast {
                VStack {
                    Text(toast)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 9)
                        .background(Color.black.opacity(0.78), in: Capsule())
                        .shadow(color: Color.black.opacity(0.16), radius: 8, y: 3)
                        .padding(.top, 8)
                    Spacer()
                }
                .transition(.move(edge: .top).combined(with: .opacity))
                .allowsHitTesting(false)
            }

            if showDrawer {
                TodoDrawerView(
                    selected: destination,
                    smartCounts: smartCounts,
                    projects: resolvedProjects,
                    projectCounts: projectCounts,
                    onSelect: { next in
                        withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
                            destination = next
                            if next.isQuadrantSmartList {
                                displayMode = .quadrant
                            } else if displayMode == .quadrant && next.isCompletedList {
                                displayMode = .list
                            } else if !next.isQuadrantSmartList && displayMode == .quadrant {
                                displayMode = .list
                            }
                            showDrawer = false
                        }
                    },
                    onClose: {
                        withAnimation(.spring(response: 0.26, dampingFraction: 0.88)) {
                            showDrawer = false
                        }
                    }
                )
                .transition(.opacity)
                .zIndex(20)
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button {
                    TodoHaptics.lightTap()
                    withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
                        showDrawer.toggle()
                    }
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "line.3.horizontal")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(.primary)
                        Text(destination.title)
                            .font(.headline.weight(.bold))
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                        if openCount > 0 {
                            Text("\(openCount)")
                                .font(.caption.monospacedDigit().weight(.semibold))
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 2)
                                .background(TodoTheme.chipBackground, in: Capsule())
                        }
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("切换待办清单")
                .accessibilityIdentifier("todoDrawerToggle")
            }

            ToolbarItemGroup(placement: .topBarTrailing) {
                Button {
                    TodoHaptics.lightTap()
                    withAnimation(.easeInOut(duration: 0.2)) {
                        if showSearchBar {
                            query = ""
                            searchFocused = false
                            showSearchBar = false
                        } else {
                            showSearchBar = true
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                                searchFocused = true
                            }
                        }
                    }
                } label: {
                    Image(systemName: showSearchBar || !query.isEmpty ? "magnifyingglass.circle.fill" : "magnifyingglass")
                        .font(.system(size: 16, weight: .medium))
                        .foregroundStyle(showSearchBar || !query.isEmpty ? Color.wao : .primary)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("搜索待办")
                .accessibilityIdentifier("todoSearchToggle")

                moreMenu
            }
        }
        .sheet(item: $quickAddTarget) { target in
            TodoQuickAddSheet(
                initial: target.initial,
                projects: resolvedProjects,
                now: now
            ) { todoDraft in
                let synced = try await space.saveTodoLocalFirst(todoDraft)
                showToast(synced ? "已添加到\(projectDisplayName(todoDraft.project))" : "已存本机，联网后自动同步")
            }
            .preferredColorScheme(.light)
        }
        .sheet(item: $detailTarget, onDismiss: { Task { await load() } }) { target in
            TodoDetailSheet(
                draft: target.draft,
                task: target.task,
                projects: resolvedProjects,
                onSaved: {
                    showToast("待办已保存")
                },
                onDeleted: { id in
                    await performDelete(id: id)
                }
            )
            .preferredColorScheme(.light)
        }
        .sheet(item: $review, onDismiss: space.refreshDrafts) { value in
            NoteEditor(draft: value) {}
                .preferredColorScheme(.light)
        }
        .confirmationDialog(
            "调整优先级",
            isPresented: Binding(
                get: { prioritySheetTask != nil },
                set: { if !$0 { prioritySheetTask = nil } }
            ),
            titleVisibility: .visible
        ) {
            if let target = prioritySheetTask {
                ForEach(TodoPriority.allCases) { item in
                    Button(item.shortLabel) {
                        Task { await updatePriority(target, to: item) }
                    }
                }
            }
        }
        .confirmationDialog(
            "删除这条待办？",
            isPresented: Binding(
                get: { deleteCandidate != nil },
                set: { if !$0 { deleteCandidate = nil } }
            ),
            titleVisibility: .visible
        ) {
            if let target = deleteCandidate {
                Button("删除", role: .destructive) {
                    Task { await performDelete(id: target.id) }
                }
            }
        }
        .task(id: "\(phase == .active)-\(space.network.isOnline)") {
            if phase == .active {
                now = .now
            }
            drafts = (try? space.drafts.planning(TodoDraft.self)) ?? []
            if phase == .active && space.network.isOnline {
                await load()
            }
        }
        .task(id: toast) {
            guard toast != nil else { return }
            try? await Task.sleep(for: .seconds(2))
            withAnimation(.easeOut(duration: 0.2)) {
                toast = nil
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged)) { _ in
            now = .now
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willEnterForegroundNotification)) { _ in
            now = .now
        }
    }

    private var moreMenu: some View {
        Menu {
            Section("排序方式") {
                ForEach(TodoSortOrder.allCases) { option in
                    Button {
                        sortOrder = option
                        TodoHaptics.selection()
                    } label: {
                        HStack {
                            Text(option.rawValue)
                            if sortOrder == option { Image(systemName: "checkmark") }
                        }
                    }
                }
            }

            if !destination.isCompletedList {
                Section("显示选项") {
                    if effectiveDisplayMode == .quadrant {
                        Button {
                            withAnimation(.easeInOut(duration: 0.2)) {
                                showCompletedInQuadrant.toggle()
                            }
                        } label: {
                            Label(
                                showCompletedInQuadrant ? "隐藏已完成" : "显示已完成",
                                systemImage: showCompletedInQuadrant ? "eye.slash" : "eye"
                            )
                        }
                    } else {
                        Button {
                            withAnimation(.easeInOut(duration: 0.2)) {
                                showCompleted.toggle()
                            }
                        } label: {
                            Label(
                                showCompleted ? "隐藏已完成" : "显示已完成",
                                systemImage: showCompleted ? "eye.slash" : "eye"
                            )
                        }
                    }

                    if destination.supportsDisplayModeToggle {
                        Button {
                            withAnimation(.easeInOut(duration: 0.2)) {
                                if destination.isQuadrantSmartList {
                                    destination = .smart(.all)
                                    displayMode = .list
                                } else {
                                    displayMode = (effectiveDisplayMode == .quadrant) ? .list : .quadrant
                                }
                            }
                            TodoHaptics.selection()
                        } label: {
                            Label(
                                effectiveDisplayMode == .quadrant ? "切换为列表视图" : "切换为四象限视图",
                                systemImage: effectiveDisplayMode == .quadrant ? "list.bullet" : "square.grid.2x2"
                            )
                        }
                    }
                }
            }

            if destination == .smart(.today) {
                Section {
                    Button {
                        review = unfinishedReview ?? PhoneTodo.review(tasks, now: now)
                    } label: {
                        Label(
                            unfinishedReview == nil ? "写今日总结" : "继续写今日总结",
                            systemImage: "square.and.pencil"
                        )
                    }
                }
            }
        } label: {
            Image(systemName: "ellipsis.circle")
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(.primary)
        }
        .accessibilityLabel("更多选项")
        .accessibilityIdentifier("todoMoreMenu")
    }

    private var searchBar: some View {
        HStack(spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                TextField("搜索待办标题或备注", text: $query)
                    .font(.subheadline)
                    .focused($searchFocused)
                    .submitLabel(.search)
                if !query.isEmpty {
                    Button {
                        query = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.subheadline)
                            .foregroundStyle(.tertiary)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .background(TodoTheme.cardBackground, in: RoundedRectangle(cornerRadius: 11, style: .continuous))

            Button("取消") {
                withAnimation(.easeInOut(duration: 0.2)) {
                    query = ""
                    searchFocused = false
                    showSearchBar = false
                }
            }
            .font(.subheadline)
            .foregroundStyle(Color.wao)
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(TodoTheme.pageBackground)
    }

    private var taskListView: some View {
        List {
            if let problem, (space.network.isOnline || tasks.isEmpty) {
                Section {
                    LoadProblem(message: problem, retry: load)
                }
                .listRowBackground(TodoTheme.cardBackground)
            }

            if !drafts.isEmpty {
                Section {
                    ForEach(drafts) { draft in
                        Button {
                            detailTarget = DetailTarget(
                                id: draft.id,
                                draft: draft,
                                task: tasks.first { $0.id == draft.id }
                            )
                        } label: {
                            HStack(spacing: 10) {
                                Image(systemName: "doc.text")
                                    .foregroundStyle(.orange)
                                Text(draft.title.trimmed.isEmpty ? "未命名草稿" : draft.title)
                                    .font(.subheadline)
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                Text("本机草稿")
                                    .font(.caption2.weight(.medium))
                                    .foregroundStyle(.orange)
                            }
                            .padding(.vertical, 4)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
                .listRowBackground(TodoTheme.cardBackground)
            }

            if loading && tasks.isEmpty {
                Section {
                    HStack {
                        Spacer()
                        ProgressView("加载待办…")
                        Spacer()
                    }
                    .padding(.vertical, 20)
                }
                .listRowBackground(Color.clear)
            } else if sections.isEmpty && problem == nil {
                Section {
                    VStack(spacing: 10) {
                        Image(systemName: query.trimmed.isEmpty ? "checkmark.circle" : "magnifyingglass")
                            .font(.system(size: 36, weight: .light))
                            .foregroundStyle(.tertiary)
                        Text(query.trimmed.isEmpty ? emptyStateTitle : "没有匹配的待办")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(.secondary)
                        if query.trimmed.isEmpty && !destination.isCompletedList {
                            Text("点右下角 + 快速记下一件事")
                                .font(.caption)
                                .foregroundStyle(.tertiary)
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 44)
                }
                .listRowBackground(Color.clear)
            } else {
                ForEach(sections) { section in
                    sectionCard(section)
                }
            }

            if destination == .smart(.today)
                && (unfinishedReview != nil || (loaded && problem == nil && (!loading || !tasks.isEmpty))) {
                Section {
                    Button {
                        review = unfinishedReview ?? PhoneTodo.review(tasks, now: now)
                    } label: {
                        HStack(spacing: 10) {
                            Image(systemName: "square.and.pencil")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(Color.wao)
                            Text(unfinishedReview == nil ? "写今日总结" : "继续写今日总结")
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(.primary)
                            Spacer()
                            Image(systemName: "chevron.right")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.tertiary)
                        }
                        .padding(.vertical, 4)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("todayReview")
                }
                .listRowBackground(TodoTheme.cardBackground)
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(12)
        .scrollContentBackground(.hidden)
        .background(TodoTheme.pageBackground)
        .contentMargins(.bottom, 108, for: .scrollContent)
        .refreshable { await load() }
    }

    @ViewBuilder
    private func sectionCard(_ section: TodoSection) -> some View {
        let collapsed = isCollapsed(section)
        Section {
            sectionHeaderRow(section, collapsed: collapsed)
                .listRowInsets(EdgeInsets(top: 10, leading: 14, bottom: 10, trailing: 14))
                .listRowBackground(TodoTheme.cardBackground)

            if !collapsed {
                ForEach(section.tasks) { row in
                    let pending = pendingIds.contains(row.id)
                    let canEdit = row.editVersion != nil || pending
                    let canToggle = canEdit && !draftIds.contains(row.id)
                    let projectLabel = row.projectId.isEmpty ? nil : (projectNamesById[row.projectId] ?? row.projectId)

                    TodoRowView(
                        task: row,
                        projectName: projectLabel,
                        showProjectBadge: showProjectBadgeOnRows,
                        pending: pending,
                        canToggle: canToggle,
                        canEdit: canEdit,
                        now: now,
                        onToggle: { Task { await toggle(row) } },
                        onOpen: { openDetail(row) }
                    )
                    .listRowInsets(EdgeInsets(top: 2, leading: 10, bottom: 2, trailing: 14))
                    .listRowBackground(TodoTheme.cardBackground)
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        Button(role: .destructive) {
                            deleteCandidate = row
                        } label: {
                            Label("删除", systemImage: "trash")
                        }

                        if canEdit {
                            Button {
                                prioritySheetTask = row
                            } label: {
                                Label("优先级", systemImage: "flag.fill")
                            }
                            .tint(.orange)

                            let todayStr = WorkDate.day(now)
                            let isDueToday = row.deadline == todayStr
                            Button {
                                Task {
                                    await reschedule(row, to: isDueToday ? WorkDate.day(now, offset: 1) : todayStr)
                                }
                            } label: {
                                Label(isDueToday ? "明天" : "今天", systemImage: isDueToday ? "sunrise" : "sun.max")
                            }
                            .tint(.indigo)
                        }
                    }
                    .swipeActions(edge: .leading, allowsFullSwipe: true) {
                        if canEdit && !row.done {
                            let todayStr = WorkDate.day(now)
                            let targetDay = row.deadline == todayStr ? WorkDate.day(now, offset: 1) : todayStr
                            Button {
                                Task { await reschedule(row, to: targetDay) }
                            } label: {
                                Label(row.deadline == todayStr ? "顺延明天" : "改到今天",
                                      systemImage: row.deadline == todayStr ? "sunrise.fill" : "sun.max.fill")
                            }
                            .tint(row.deadline == todayStr ? .orange : Color.wao)
                        }
                    }
                }
            }
        }
    }

    private func sectionHeaderRow(_ section: TodoSection, collapsed: Bool) -> some View {
        let isOverdue = section.kind == .overdue
        let isCompleted = section.kind == .completed

        return HStack(spacing: 8) {
            Button {
                TodoHaptics.selection()
                withAnimation(.easeInOut(duration: 0.2)) {
                    collapsedOverrides[section.id] = !collapsed
                }
            } label: {
                HStack(spacing: 7) {
                    if isOverdue {
                        Circle()
                            .fill(Color.red)
                            .frame(width: 7, height: 7)
                    }
                    Text(section.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(isOverdue ? .red : (isCompleted ? .secondary : .primary))
                    Text("\(section.tasks.count)")
                        .font(.caption.monospacedDigit().weight(.medium))
                        .foregroundStyle(isOverdue ? Color.red.opacity(0.85) : .secondary)
                    Image(systemName: collapsed ? "chevron.right" : "chevron.down")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(.tertiary)
                    Spacer(minLength: 4)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("sectionHeader-\(section.id)")

            if section.allowsPostponeToToday {
                Button {
                    Task { await postponeAllOverdue(section.tasks) }
                } label: {
                    HStack(spacing: 4) {
                        if postponing {
                            ProgressView().controlSize(.mini)
                        } else {
                            Image(systemName: "arrow.uturn.right")
                                .font(.caption2.weight(.bold))
                        }
                        Text("顺延到今天")
                            .font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(.red)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Color.red.opacity(0.11), in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(postponing)
                .accessibilityIdentifier("postponeOverdue")
            }
        }
    }

    private var floatingAddButton: some View {
        VStack {
            Spacer()
            HStack {
                Spacer()
                Button {
                    TodoHaptics.lightTap()
                    quickAddTarget = QuickAddTarget(
                        initial: TodoQuickAddDraft.make(for: destination, now: now)
                    )
                } label: {
                    Image(systemName: "plus")
                        .font(.system(size: 22, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(width: 54, height: 54)
                        .background(Color.wao.gradient, in: Circle())
                        .shadow(color: Color.wao.opacity(0.32), radius: 10, x: 0, y: 5)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("添加待办")
                .accessibilityIdentifier("addTodo")
                .padding(.trailing, 20)
                .padding(.bottom, 18)
            }
        }
    }

    private var emptyStateTitle: String {
        switch destination {
        case .smart(.today): return "今天的待办已清空"
        case .smart(.tomorrow): return "明天暂无安排"
        case .smart(.next7Days): return "未来 7 天暂无待办"
        case .smart(.inbox): return "收集箱空空如也"
        case .smart(.completed): return "暂无已完成待办"
        case .smart(.all), .smart(.quadrant): return "暂无待办"
        case .project(_, let name): return "「\(name)」暂无待办"
        }
    }

    private func projectDisplayName(_ projectId: String?) -> String {
        guard let id = projectId, !id.isEmpty else { return "收集箱" }
        return projectNamesById[id] ?? "项目"
    }

    private func openDetail(_ row: PhoneTodo) {
        let draft = drafts.first { $0.id == row.id }
            ?? space.pendingTodoDraft(id: row.id)
            ?? TodoDraft(row)
        detailTarget = DetailTarget(id: row.id, draft: draft, task: row)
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
        async let todosErr = space.refreshTodos()
        async let fetchedProjects: [TodoProject]? = try? await space.api.todoProjects()
        let (error, loadedProjects) = await (todosErr, fetchedProjects)
        guard key == request, !Task.isCancelled else { return }
        if let loadedProjects {
            projects = loadedProjects
        }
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

    private func reschedule(_ row: PhoneTodo, to day: String) async {
        var draft = space.pendingTodoDraft(id: row.id) ?? TodoDraft(row)
        draft.due = day
        draft.operation = UUID().uuidString.lowercased()
        do {
            _ = try await space.saveTodoLocalFirst(draft)
            TodoHaptics.success()
            let label = day == WorkDate.day(now) ? "今天" : (day == WorkDate.day(now, offset: 1) ? "明天" : WorkDate.monthDay(day))
            showToast("已改期到\(label)")
        } catch {
            problem = error.localizedDescription
        }
    }

    private func updatePriority(_ row: PhoneTodo, to priority: TodoPriority) async {
        var draft = space.pendingTodoDraft(id: row.id) ?? TodoDraft(row)
        draft.pr = priority.rawValue
        draft.operation = UUID().uuidString.lowercased()
        do {
            _ = try await space.saveTodoLocalFirst(draft)
            TodoHaptics.success()
            showToast("优先级已调整为 \(priority.quadrantTitle)")
        } catch {
            problem = error.localizedDescription
        }
    }

    private func postponeAllOverdue(_ overdueItems: [PhoneTodo]) async {
        guard !postponing, !overdueItems.isEmpty else { return }
        postponing = true
        defer { postponing = false }
        let draftsToSave = TodoPresentation.postponeDraftsToToday(
            overdueItems,
            pendingLookup: { space.pendingTodoDraft(id: $0) },
            now: now
        )
        var succeeded = 0
        var lastError: String?
        for draft in draftsToSave {
            do {
                _ = try await space.saveTodoLocalFirst(draft)
                succeeded += 1
            } catch {
                lastError = error.localizedDescription
            }
        }
        if let lastError {
            problem = lastError
        }
        if succeeded > 0 {
            TodoHaptics.success()
            showToast("已将 \(succeeded) 项逾期待办顺延到今天")
        }
    }

    private func performDelete(id: String) async {
        let isPendingOnly = space.pendingTodoDraft(id: id)?.version == nil && space.hasPendingSync(id: id)
        if isPendingOnly {
            space.discardPendingSyncOp(id: "todo:" + id)
            TodoHaptics.success()
            showToast("已删除本地待办")
            return
        }
        guard space.network.isOnline else {
            problem = "离线状态下暂不支持删除已同步的待办，请联网后重试"
            return
        }
        do {
            try await space.api.deleteTodo(id)
            space.discardPendingSyncOp(id: "todo:" + id)
            space.todos.removeAll { $0.id == id }
            _ = await space.refreshTodos()
            TodoHaptics.success()
            showToast("已删除待办")
        } catch {
            problem = error.localizedDescription
        }
    }

    private func showToast(_ message: String) {
        withAnimation(.easeInOut(duration: 0.2)) {
            toast = message
        }
    }
}

struct TodoFields: View {
    @Binding var draft: TodoDraft
    let latest: PhoneTodo?
    var body: some View {
        if let latest, let rebased = draft.rebased(on: latest) {
            Section("其他设备已保存的版本") {
                LinkableText(latest.title).textSelection(.enabled)
                if let desc = latest.desc, !desc.isEmpty { LinkableText(desc).textSelection(.enabled) }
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
            let descBody = NoteBody(draft.desc)
            if !descBody.images.isEmpty {
                NoteImageStrip(images: descBody.images)
            }
            DetectedLinksFormRows(texts: [draft.title, descBody.images.isEmpty ? draft.desc : descBody.summary])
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
