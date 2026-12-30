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
    @State private var expandedTaskIds: Set<String> = []

    @State private var showDrawer = false
    @State private var showSearchBar = false
    @State private var query = ""
    @FocusState private var searchFocused: Bool

    @State private var projects: [TodoProject] = []
    @State private var drafts: [TodoDraft] = []
    @State private var quickAddTarget: QuickAddTarget?
    @State private var detailTarget: DetailTarget?
    @State private var prioritySheetTask: PhoneTodo?
    @State private var moveProjectTask: PhoneTodo?
    @State private var rescheduleTask: PhoneTodo?
    @State private var rescheduleDate = Date.now
    @State private var deleteCandidate: PhoneTodo?
    @State private var review: NoteDraft?

    @State private var undoBanner: TodoUndoBanner?
    @State private var undoProgress: CGFloat = 1.0
    @State private var undoTask: Task<Void, Never>?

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

                quickSwitchStrip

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
                            presentQuickAdd(TodoQuickAddDraft.make(for: destination, priority: priority, now: now))
                        }
                    )
                } else {
                    taskListView
                }
            }
            .background(TodoTheme.pageBackground)

            // Left-edge swipe right gesture to open project drawer smoothly.
            if !showDrawer && quickAddTarget == nil {
                HStack {
                    Color.clear
                        .frame(width: 22)
                        .contentShape(Rectangle())
                        .gesture(
                            DragGesture(minimumDistance: 16)
                                .onEnded { value in
                                    if value.translation.width > 44 && abs(value.translation.height) < 60 {
                                        TodoHaptics.lightTap()
                                        withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
                                            showDrawer = true
                                        }
                                    }
                                }
                        )
                    Spacer()
                }
            }

            if !showDrawer && quickAddTarget == nil {
                floatingAddButton
            }

            if let banner = undoBanner, !showDrawer && quickAddTarget == nil {
                undoCapsuleOverlay(banner)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .zIndex(12)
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
                .zIndex(15)
            }

            if let target = quickAddTarget {
                TodoQuickAddSheet(
                    initial: target.initial,
                    projects: resolvedProjects,
                    now: now,
                    onCreate: { todoDraft in
                        let synced = try await space.saveTodoLocalFirst(todoDraft)
                        showToast(synced ? "已添加到\(projectDisplayName(todoDraft.project))" : "已存本机，联网后自动同步")
                    },
                    onDismiss: {
                        withAnimation(.easeOut(duration: 0.18)) {
                            quickAddTarget = nil
                        }
                    }
                )
                .transition(.opacity)
                .zIndex(25)
            }

            if showDrawer {
                TodoDrawerView(
                    selected: destination,
                    smartCounts: smartCounts,
                    projects: resolvedProjects,
                    projectCounts: projectCounts,
                    onSelect: { next in
                        selectDestination(next)
                        withAnimation(.spring(response: 0.26, dampingFraction: 0.88)) {
                            showDrawer = false
                        }
                    },
                    onClose: {
                        withAnimation(.spring(response: 0.26, dampingFraction: 0.88)) {
                            showDrawer = false
                        }
                    }
                )
                .preferredColorScheme(.light)
                .transition(.opacity)
                .zIndex(20)
            }
        }
        .preferredColorScheme(.light)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button {
                    TodoHaptics.lightTap()
                    withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
                        showDrawer.toggle()
                    }
                } label: {
                    Image(systemName: "line.3.horizontal")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(.primary)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("切换待办清单")
                .accessibilityIdentifier("todoDrawerToggle")
            }

            ToolbarItem(placement: .principal) {
                HStack(spacing: 6) {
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
        .sheet(item: $rescheduleTask) { target in
            reschedulePickerSheet(for: target)
                .preferredColorScheme(.light)
        }
        .confirmationDialog(
            "移动到清单",
            isPresented: Binding(
                get: { moveProjectTask != nil },
                set: { if !$0 { moveProjectTask = nil } }
            ),
            titleVisibility: .visible
        ) {
            if let target = moveProjectTask {
                Button("收集箱") {
                    Task { await moveProject(target, to: "") }
                }
                ForEach(resolvedProjects) { project in
                    Button(project.name) {
                        Task { await moveProject(target, to: project.id) }
                    }
                }
            }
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
            applyReviewLaunchArgsIfNeeded()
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

    // MARK: - 34pt Quick-Switch Capsule Strip

    private var quickSwitchStrip: some View {
        let smartPills: [(TodoSmartList, String)] = [
            (.today, "今天"),
            (.next7Days, "最近 7 天"),
            (.inbox, "收集箱"),
            (.quadrant, "四象限"),
            (.all, "全部")
        ]
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 7) {
                ForEach(smartPills, id: \.0) { item, label in
                    let isSelected = destination == .smart(item)
                    Button {
                        TodoHaptics.selection()
                        selectDestination(.smart(item))
                    } label: {
                        Text(label)
                            .font(.system(size: 13, weight: isSelected ? .semibold : .medium))
                            .foregroundStyle(isSelected ? .white : .secondary)
                            .padding(.horizontal, 12)
                            .frame(height: 28)
                            .background(
                                Capsule().fill(isSelected ? Color.wao : TodoTheme.cardBackground)
                            )
                            .overlay(
                                Capsule().strokeBorder(
                                    isSelected ? Color.clear : Color(.separator).opacity(0.32),
                                    lineWidth: 0.6
                                )
                            )
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("quickPill-\(item.rawValue)")
                }

                Menu {
                    if resolvedProjects.isEmpty {
                        Text("暂无项目清单")
                    } else {
                        ForEach(resolvedProjects) { project in
                            let dest = TodoListDestination.project(id: project.id, name: project.name)
                            Button {
                                TodoHaptics.selection()
                                selectDestination(dest)
                            } label: {
                                HStack {
                                    Text(project.name)
                                    if destination == dest { Image(systemName: "checkmark") }
                                }
                            }
                        }
                    }
                    Divider()
                    Button {
                        withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
                            showDrawer = true
                        }
                    } label: {
                        Label("打开全部清单抽屉", systemImage: "sidebar.left")
                    }
                } label: {
                    let isProjectSelected: Bool = {
                        if case .project = destination { return true }
                        return false
                    }()
                    HStack(spacing: 3) {
                        Text(isProjectSelected ? destination.title : "项目")
                            .lineLimit(1)
                        Image(systemName: "chevron.down")
                            .font(.system(size: 9.5, weight: .bold))
                    }
                    .font(.system(size: 13, weight: isProjectSelected ? .semibold : .medium))
                    .foregroundStyle(isProjectSelected ? .white : .secondary)
                    .padding(.horizontal, 11)
                    .frame(height: 28)
                    .background(
                        Capsule().fill(isProjectSelected ? Color.wao : TodoTheme.cardBackground)
                    )
                    .overlay(
                        Capsule().strokeBorder(
                            isProjectSelected ? Color.clear : Color(.separator).opacity(0.32),
                            lineWidth: 0.6
                        )
                    )
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("quickPill-项目")
            }
            .padding(.horizontal, 16)
        }
        .frame(height: 34)
        .padding(.top, 4)
        .padding(.bottom, 2)
        .background(TodoTheme.pageBackground)
    }

    private func selectDestination(_ next: TodoListDestination) {
        withAnimation(.spring(response: 0.26, dampingFraction: 0.86)) {
            destination = next
            if next.isQuadrantSmartList {
                displayMode = .quadrant
            } else if displayMode == .quadrant {
                displayMode = .list
            }
        }
    }

    private func presentQuickAdd(_ initial: TodoQuickAddDraft) {
        withAnimation(.spring(response: 0.24, dampingFraction: 0.88)) {
            quickAddTarget = QuickAddTarget(initial: initial)
        }
    }

    // MARK: - 4-Second Undo Capsule

    private func undoCapsuleOverlay(_ banner: TodoUndoBanner) -> some View {
        VStack {
            Spacer()
            HStack(spacing: 0) {
                VStack(spacing: 0) {
                    HStack(spacing: 10) {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(Color(red: 0.36, green: 0.84, blue: 0.56))

                        Text("已完成《\(banner.title)》")
                            .font(.system(size: 13.5, weight: .medium))
                            .foregroundStyle(.white)
                            .lineLimit(1)
                            .truncationMode(.tail)
                            .frame(maxWidth: .infinity, alignment: .leading)

                        Rectangle()
                            .fill(Color.white.opacity(0.22))
                            .frame(width: 1, height: 14)

                        Button {
                            Task { await performUndo(banner) }
                        } label: {
                            Text("撤回")
                                .font(.system(size: 13.5, weight: .bold))
                                .foregroundStyle(Color(red: 0.62, green: 0.69, blue: 1.0))
                                .padding(.horizontal, 4)
                                .padding(.vertical, 2)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("todoUndoButton")
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 11)

                    GeometryReader { geo in
                        Rectangle()
                            .fill(Color.wao.opacity(0.85))
                            .frame(width: max(0, geo.size.width * undoProgress), height: 2.5)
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
                .accessibilityIdentifier("todoUndoCapsule")

                Spacer().frame(width: 68) // 54pt '+' FAB + 14pt (>= 12pt) clean clearance
            }
            .padding(.leading, 16)
            .padding(.trailing, 20)
            .padding(.bottom, 22)
        }
    }

    private func triggerUndoBanner(for task: PhoneTodo, previousStatus: String) {
        undoTask?.cancel()
        let banner = TodoUndoBanner(taskId: task.id, title: task.title, previousStatus: previousStatus)
        withAnimation(.spring(response: 0.28, dampingFraction: 0.84)) {
            undoBanner = banner
            undoProgress = 1.0
        }
        withAnimation(.linear(duration: banner.duration)) {
            undoProgress = 0.0
        }
        undoTask = Task { @MainActor in
            try? await Task.sleep(for: .seconds(banner.duration))
            guard !Task.isCancelled, undoBanner?.id == banner.id else { return }
            withAnimation(.easeOut(duration: 0.22)) {
                undoBanner = nil
            }
        }
    }

    private func performUndo(_ banner: TodoUndoBanner) async {
        undoTask?.cancel()
        undoTask = nil
        withAnimation(.easeOut(duration: 0.18)) {
            undoBanner = nil
        }
        guard let current = space.todos.first(where: { $0.id == banner.taskId }) else { return }
        let restoreDraft = TodoPresentation.undoRestoreDraft(
            for: current,
            pendingLookup: { space.pendingTodoDraft(id: $0) },
            previousStatus: banner.previousStatus
        )
        do {
            _ = try await space.saveTodoLocalFirst(restoreDraft)
            TodoHaptics.lightTap()
        } catch {
            problem = error.localizedDescription
        }
    }

    // MARK: - Reschedule Sheet (for Right Swipe "改期")

    private func reschedulePickerSheet(for target: PhoneTodo) -> some View {
        NavigationStack {
            VStack(spacing: 16) {
                HStack(spacing: 10) {
                    reschedulePresetButton("今天", day: WorkDate.day(now), target: target)
                    reschedulePresetButton("明天", day: WorkDate.day(now, offset: 1), target: target)
                    reschedulePresetButton("下周", day: WorkDate.day(now, offset: 7), target: target)
                }
                .padding(.horizontal, 16)

                DatePicker(
                    "选择截止日期",
                    selection: $rescheduleDate,
                    displayedComponents: .date
                )
                .datePickerStyle(.graphical)
                .environment(\.timeZone, WorkDate.zone)
                .tint(Color.wao)
                .padding(.horizontal, 12)

                Spacer()
            }
            .padding(.top, 12)
            .background(TodoTheme.pageBackground)
            .navigationTitle("调整截止日期")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { rescheduleTask = nil }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("确定") {
                        let chosen = WorkDate.day(rescheduleDate)
                        rescheduleTask = nil
                        Task { await reschedule(target, to: chosen) }
                    }
                    .fontWeight(.semibold)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func reschedulePresetButton(_ label: String, day: String, target: PhoneTodo) -> some View {
        Button {
            rescheduleTask = nil
            Task { await reschedule(target, to: day) }
        } label: {
            Text(label)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Color.wao)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 9)
                .background(Color.wao.opacity(0.11), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    // MARK: - More Menu & Search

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

    // MARK: - Task List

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

            // "写今日总结" converged into top-right '⋯' menu; only show a subtle bottom tip when an unfinished local draft exists.
            if destination == .smart(.today), let draftReview = unfinishedReview {
                Section {
                    Button {
                        review = draftReview
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: "doc.badge.clock")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(Color.wao)
                            Text("有未完成的今日总结草稿，点击继续")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(.secondary)
                            Spacer()
                            Image(systemName: "chevron.right")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(.tertiary)
                        }
                        .padding(.vertical, 2)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("todayReview")
                }
                .listRowBackground(TodoTheme.cardBackground)
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(10)
        .environment(\.defaultMinListRowHeight, 34)
        .scrollContentBackground(.hidden)
        .background(TodoTheme.pageBackground)
        .contentMargins(.top, 6, for: .scrollContent)
        .contentMargins(.bottom, 108, for: .scrollContent)
        .refreshable { await load() }
    }

    @ViewBuilder
    private func sectionCard(_ section: TodoSection) -> some View {
        let collapsed = isCollapsed(section)
        let treeNodes = collapsed
            ? []
            : TodoHierarchy.buildSectionTree(
                sectionTasks: section.tasks,
                allTasks: tasks,
                expandedTaskIds: expandedTaskIds
            )

        Section {
            sectionHeaderRow(section, collapsed: collapsed)
                .listRowInsets(EdgeInsets(top: 9, leading: 14, bottom: 9, trailing: 14))
                .listRowBackground(TodoTheme.cardBackground)

            if !collapsed {
                ForEach(Array(treeNodes.enumerated()), id: \.element.id) { index, node in
                    let followedByRootTask = index + 1 < treeNodes.count && treeNodes[index + 1].depth == 0
                    switch node {
                    case .task(let row, let depth, let orphanParentTitle, let childDone, let childTotal, let isExpanded, let isLastSibling, let ancestorLines):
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
                            depth: depth,
                            orphanParentTitle: orphanParentTitle,
                            childDone: childDone,
                            childTotal: childTotal,
                            isExpanded: isExpanded,
                            isLastSibling: isLastSibling,
                            ancestorLines: ancestorLines,
                            onToggle: { Task { await toggle(row) } },
                            onOpen: { openDetail(row) },
                            onToggleExpand: {
                                withAnimation(.spring(response: 0.26, dampingFraction: 0.86)) {
                                    if expandedTaskIds.contains(row.id) {
                                        expandedTaskIds.remove(row.id)
                                    } else {
                                        expandedTaskIds.insert(row.id)
                                    }
                                }
                            }
                        )
                        .listRowInsets(EdgeInsets(top: 1, leading: 10, bottom: 1, trailing: 14))
                        .listRowBackground(TodoTheme.cardBackground)
                        .listRowSeparator(depth == 0 ? .visible : .hidden, edges: .top)
                        .listRowSeparator(
                            (depth == 0 && !isExpanded) || (depth > 0 && followedByRootTask) ? .visible : .hidden,
                            edges: .bottom
                        )
                        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                            Button(role: .destructive) {
                                deleteCandidate = row
                            } label: {
                                Label("删除", systemImage: "trash")
                            }
                            .tint(.red)

                            if canEdit {
                                Button {
                                    prioritySheetTask = row
                                } label: {
                                    Label("优先级", systemImage: "flag.fill")
                                }
                                .tint(TodoTheme.swipePriorityAmber)

                                Button {
                                    moveProjectTask = row
                                } label: {
                                    Label("移清单", systemImage: "folder")
                                }
                                .tint(Color.wao)
                            }
                        }
                        .swipeActions(edge: .leading, allowsFullSwipe: false) {
                            if canEdit && !row.done {
                                let todayStr = WorkDate.day(now)
                                let tomorrowStr = WorkDate.day(now, offset: 1)

                                Button {
                                    Task { await reschedule(row, to: todayStr) }
                                } label: {
                                    Label("今天", systemImage: "sun.max.fill")
                                }
                                .tint(Color.wao)

                                Button {
                                    Task { await reschedule(row, to: tomorrowStr) }
                                } label: {
                                    Label("明天", systemImage: "sunrise.fill")
                                }
                                .tint(.orange)

                                Button {
                                    rescheduleDate = WorkDate.date(row.deadline) ?? now
                                    rescheduleTask = row
                                } label: {
                                    Label("改期", systemImage: "calendar")
                                }
                                .tint(.indigo)
                            }
                        }

                    case .subtask(let parentTask, let subtask, let depth, let isLastSibling, let ancestorLines):
                        let pending = pendingIds.contains(parentTask.id)
                        let canEdit = parentTask.editVersion != nil || pending
                        let canToggle = canEdit && !draftIds.contains(parentTask.id)

                        TodoInlineSubtaskRowView(
                            subtask: subtask,
                            depth: depth,
                            isLastSibling: isLastSibling,
                            ancestorLines: ancestorLines,
                            canToggle: canToggle,
                            onToggle: {
                                Task { await toggleSubtask(parent: parentTask, subtaskId: subtask.id) }
                            },
                            onOpenParent: {
                                openDetail(parentTask)
                            }
                        )
                        .listRowInsets(EdgeInsets(top: 0, leading: 10, bottom: 0, trailing: 14))
                        .listRowBackground(TodoTheme.cardBackground)
                        .listRowSeparator(.hidden, edges: .top)
                        .listRowSeparator(followedByRootTask ? .visible : .hidden, edges: .bottom)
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
                    presentQuickAdd(TodoQuickAddDraft.make(for: destination, now: now))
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
        let wasDone = row.done
        let previousStatus = row.status
        withAnimation(.easeInOut(duration: 0.24)) {
            if !wasDone {
                TodoHaptics.success()
            }
        }
        if let message = await space.toggleTodo(row) {
            problem = message
        } else {
            problem = nil
            if !wasDone {
                triggerUndoBanner(for: row, previousStatus: previousStatus)
            }
        }
    }

    private func toggleSubtask(parent: PhoneTodo, subtaskId: String) async {
        guard parent.editVersion != nil || space.hasPendingSync(id: parent.id) else { return }
        if let message = await space.toggleSubtaskLocalFirst(parentTask: parent, subtaskId: subtaskId) {
            problem = message
        } else {
            problem = nil
            TodoHaptics.lightTap()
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

    private func moveProject(_ row: PhoneTodo, to projectId: String) async {
        var draft = space.pendingTodoDraft(id: row.id) ?? TodoDraft(row)
        draft.project = projectId
        draft.operation = UUID().uuidString.lowercased()
        do {
            _ = try await space.saveTodoLocalFirst(draft)
            TodoHaptics.success()
            showToast("已移至\(projectDisplayName(projectId))")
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

    private func applyReviewLaunchArgsIfNeeded() {
        #if DEBUG && targetEnvironment(simulator)
        let args = ProcessInfo.processInfo.arguments
        if args.contains("-todoExpandAll"), expandedTaskIds.isEmpty {
            let parentIds = tasks.filter { task in
                !task.activeSubs.isEmpty || tasks.contains(where: { $0.parentTaskId == task.id })
            }.map(\.id)
            expandedTaskIds = Set(parentIds)
        }
        if args.contains("-todoPreviewUndo"), undoBanner == nil {
            undoBanner = TodoUndoBanner(taskId: "t-done-preview", title: "确认 iOS 待办视觉走查清单", previousStatus: "待办", duration: 60)
            undoProgress = 0.65
        }
        if args.contains("-todoOpenQuickAdd"), quickAddTarget == nil {
            quickAddTarget = QuickAddTarget(initial: TodoQuickAddDraft.make(for: destination, now: now))
        }
        if args.contains("-todoOpenDetail"), detailTarget == nil, let first = tasks.first(where: { !$0.activeSubs.isEmpty }) ?? tasks.first {
            openDetail(first)
        }
        #endif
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
