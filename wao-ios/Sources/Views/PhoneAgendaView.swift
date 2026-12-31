import SwiftUI

extension AgendaDraft: PlanningDraft {}

private struct EditingAgendaContext: Identifiable, Equatable {
    let draft: AgendaDraft
    let isNew: Bool
    var id: String { "\(isNew ? "new" : "edit"):\(draft.id)" }
}

private struct EditingAnchorSheetContext: Identifiable, Equatable {
    let anchor: CalendarTimeAnchor?
    let id: String

    init(anchor: CalendarTimeAnchor?) {
        self.anchor = anchor
        self.id = anchor?.id ?? "new-\(UUID().uuidString)"
    }
}

struct PhoneAgendaView: View {
    @EnvironmentObject private var space: Workspace

    var body: some View {
        PhoneAgendaContent(anchorStore: space.timeAnchors)
    }
}

private struct PhoneAgendaContent: View {
    @EnvironmentObject private var space: Workspace
    @ObservedObject var anchorStore: CalendarTimeAnchorStore
    @Environment(\.scenePhase) private var phase
    @StateObject private var deviceCalendar = DeviceCalendarManager()

    @State private var selectedDate = CalendarClock.now
    @State private var viewMode: CalendarViewMode = .timeline
    @State private var monthExpanded = false
    @State private var allDayExpanded = false
    @State private var filters = AgendaFilterPreferences.load()
    @State private var scrollTrigger = 0

    @State private var personalByDay: [String: [AgendaItem]] = [:]
    @State private var externalFeeds: [ExternalCalendarFeed] = []
    @State private var agendaDrafts: [AgendaDraft] = []
    @State private var todoDraftIDs: Set<String> = []

    @State private var editingAgenda: EditingAgendaContext?
    @State private var viewingExternal: ExternalEventDetailPayload?
    @State private var editingTodo: TodoDraft?
    @State private var editingAnchor: EditingAnchorSheetContext?
    @State private var showingFilters = false
    @State private var loading = false
    @State private var requestID = UUID()

    private var selectedDay: String { WorkDate.day(selectedDate) }
    private var todayKey: String { WorkDate.day(CalendarClock.now) }

    private var isViewingOtherMember: Bool {
        #if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
        return ProcessInfo.processInfo.arguments.contains("-viewingOtherCalendar")
        #else
        return false
        #endif
    }

    private var visibleDates: [Date] {
        monthExpanded
            ? ChineseLunar.monthGridDays(containing: selectedDate)
            : ChineseLunar.weekDays(containing: selectedDate)
    }

    private var visibleDayKeys: [String] {
        visibleDates.map { WorkDate.day($0) }
    }

    private var rangeKey: String {
        guard let first = visibleDayKeys.first, let last = visibleDayKeys.last else { return selectedDay }
        return "\(first):\(last)"
    }

    private var pendingIDs: Set<String> {
        Set(space.pendingSyncOps.filter(\.isOverlayActive).map(\.entityID))
    }

    private var daySnapshot: AgendaDaySnapshot {
        AgendaDayAggregator.build(
            day: selectedDay,
            personalItems: personalByDay[selectedDay] ?? [],
            todos: space.todos,
            externalFeeds: externalFeeds,
            deviceEvents: deviceCalendar.events,
            filters: filters,
            pendingIDs: pendingIDs
        )
    }

    private var activeDays: Set<String> {
        AgendaDayAggregator.daysWithActivity(
            days: visibleDayKeys,
            personalByDay: personalByDay,
            todos: space.todos,
            externalFeeds: externalFeeds,
            deviceEvents: deviceCalendar.events,
            filters: filters
        )
    }

    var body: some View {
        VStack(spacing: 0) {
            SyncStatusBar()

            CalendarHeaderSection(
                selectedDate: $selectedDate,
                viewMode: $viewMode,
                monthExpanded: $monthExpanded,
                activeDays: activeDays,
                hasActiveFilters: filters.hasActiveFilters,
                deviceCalendarActive: filters.deviceCalendarEnabled && deviceCalendar.authState == .authorized,
                onToday: jumpToToday,
                onOpenFilters: { showingFilters = true },
                onAddAgenda: { openNewAgenda(hour: nil) }
            )

            if isViewingOtherMember {
                HStack(spacing: 6) {
                    Image(systemName: "person.2")
                        .font(.caption2)
                    Text("他人日程 · 只读视角")
                        .font(.caption.weight(.medium))
                }
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 5)
                .background(Color(.secondarySystemBackground))
                .accessibilityIdentifier("viewingOtherCalendarBanner")
            }

            if !agendaDrafts.isEmpty && viewMode == .timeline {
                localDraftsStrip
            }

            if viewMode == .timeline {
                if filters.showAllDaySection {
                    CalendarAllDaySection(
                        items: daySnapshot.allDayItems,
                        expanded: $allDayExpanded,
                        draftTodoIDs: todoDraftIDs,
                        onToggleTodo: { todo in Task { await toggleTodo(todo) } },
                        onTapEntry: handleTapAllDay
                    )
                }

                CalendarTimelineView(
                    snapshot: daySnapshot,
                    day: selectedDay,
                    isToday: selectedDay == todayKey,
                    scrollTrigger: scrollTrigger,
                    draftTodoIDs: todoDraftIDs,
                    anchorConfig: anchorStore.config,
                    anchorsLocalVisible: anchorStore.localVisible,
                    exemptionContext: anchorStore.context,
                    isViewingOtherMember: isViewingOtherMember,
                    onTapTimed: handleTapTimed,
                    onToggleTodo: { todo in Task { await toggleTodo(todo) } },
                    onTapEmptyHour: { hour in openNewAgenda(hour: hour) },
                    onDismissAnchorToday: { anchor in
                        Task { await anchorStore.dismissToday(anchorID: anchor.id, today: selectedDay) }
                    },
                    onEditAnchor: { anchor in
                        editingAnchor = EditingAnchorSheetContext(anchor: anchor)
                    },
                    onManageAnchors: {
                        showingFilters = true
                    }
                )
                .simultaneousGesture(daySwipeGesture)
            } else {
                let listEvaluation = CalendarTimeAnchorEngine.evaluateDay(
                    config: anchorStore.config,
                    localVisible: anchorStore.localVisible,
                    day: selectedDay,
                    now: CalendarClock.now,
                    context: anchorStore.context,
                    isViewingOtherMember: isViewingOtherMember
                )
                CalendarDayListView(
                    snapshot: daySnapshot,
                    drafts: agendaDrafts,
                    draftTodoIDs: todoDraftIDs,
                    anchorEvaluation: listEvaluation,
                    onTapAllDay: handleTapAllDay,
                    onTapTimed: handleTapTimed,
                    onToggleTodo: { todo in Task { await toggleTodo(todo) } },
                    onTapDraft: { draft in
                        editingAgenda = EditingAgendaContext(draft: draft, isNew: draft.revision == 0)
                    },
                    onAddAgenda: { openNewAgenda(hour: nil) },
                    onDismissAnchorToday: { anchor in
                        Task { await anchorStore.dismissToday(anchorID: anchor.id, today: selectedDay) }
                    },
                    onEditAnchor: { anchor in
                        editingAnchor = EditingAnchorSheetContext(anchor: anchor)
                    },
                    onManageAnchors: {
                        showingFilters = true
                    },
                    onRefresh: { await loadRange() }
                )
                .simultaneousGesture(daySwipeGesture)
            }
        }
        .background(Color(.systemBackground))
        .environment(\.timeZone, WorkDate.zone)
        .toolbar(.hidden, for: .navigationBar)
        .task(id: phase == .active ? "\(rangeKey)-\(space.network.isOnline)" : "") {
            if phase == .active {
                await loadRange()
            }
        }
        .onChange(of: selectedDay) {
            allDayExpanded = false
            hydrateFromCache()
        }
        .onChange(of: space.agendaRevision) {
            personalByDay = space.cachedAgendaDays(visibleDayKeys)
        }
        .onChange(of: space.externalFeedsRevision) {
            if let from = visibleDayKeys.first, let to = visibleDayKeys.last {
                externalFeeds = space.cachedExternalFeeds(from: from, to: to)
            }
        }
        .onChange(of: filters) {
            if !filters.showAllDaySection {
                allDayExpanded = false
            }
            filters.save()
            if filters.deviceCalendarEnabled && deviceCalendar.authState == .authorized {
                reloadDeviceCalendar()
            }
        }
        .sheet(item: $editingAgenda, onDismiss: { Task { await loadRange() } }) { ctx in
            AgendaEventDetailSheet(
                draft: ctx.draft,
                isNew: ctx.isNew,
                onSaved: { savedDate in
                    selectedDate = savedDate
                },
                onDelete: ctx.isNew ? nil : { draft in
                    _ = try await space.saveAgendaLocalFirst(draft, delete: true)
                }
            )
            .preferredColorScheme(.light)
        }
        .sheet(item: $viewingExternal) { payload in
            ExternalEventDetailSheet(payload: payload)
                .preferredColorScheme(.light)
        }
        .sheet(item: $editingTodo, onDismiss: { Task { await loadRange() } }) { draft in
            PlannerEditor(title: draft.version == nil ? "新建待办" : "待办详情", draft: draft) { value in
                AgendaTodoFields(draft: value, latest: space.todos.first { $0.id == draft.id })
            } save: { value in
                _ = try await space.saveTodoLocalFirst(value)
            }
            .preferredColorScheme(.light)
        }
        .sheet(isPresented: $showingFilters) {
            CalendarFilterSheet(
                filters: $filters,
                externalFeeds: externalFeeds,
                deviceCalendar: deviceCalendar,
                visibleRange: (visibleDates.first ?? selectedDate, visibleDates.last ?? selectedDate),
                anchorStore: anchorStore,
                todayKey: todayKey
            )
            .preferredColorScheme(.light)
        }
        .sheet(item: $editingAnchor) { ctx in
            CalendarTimeAnchorEditorSheet(
                anchorStore: anchorStore,
                editing: ctx.anchor,
                todayKey: todayKey
            )
            .preferredColorScheme(.light)
        }
    }

    // MARK: - Subviews

    private var localDraftsStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(agendaDrafts) { draft in
                    Button {
                        editingAgenda = EditingAgendaContext(draft: draft, isNew: draft.revision == 0)
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "doc.text")
                                .font(.caption2)
                            Text("草稿：\(draft.title.trimmed.isEmpty ? "未命名日程" : draft.title)")
                                .font(.caption.weight(.medium))
                                .lineLimit(1)
                        }
                        .foregroundStyle(Color.wao)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Color.wao.opacity(0.12), in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
        }
        .background(Color(.secondarySystemBackground).opacity(0.45))
        .overlay(alignment: .bottom) { Divider().opacity(0.35) }
    }

    private var daySwipeGesture: some Gesture {
        DragGesture(minimumDistance: 36, coordinateSpace: .local)
            .onEnded { value in
                let dx = value.translation.width
                let dy = value.translation.height
                guard abs(dx) > 54, abs(dx) > abs(dy) * 1.65 else { return }
                let offset = dx < 0 ? 1 : -1
                if let next = WorkDate.calendar.date(byAdding: .day, value: offset, to: selectedDate) {
                    withAnimation(.snappy(duration: 0.2)) {
                        selectedDate = next
                    }
                }
            }
    }

    // MARK: - Actions

    private func jumpToToday() {
        withAnimation(.snappy(duration: 0.22)) {
            selectedDate = CalendarClock.now
            monthExpanded = false
        }
        scrollTrigger += 1
    }

    private func openNewAgenda(hour: Int?) {
        let draft = AgendaDraft(day: selectedDate, hour: hour)
        editingAgenda = EditingAgendaContext(draft: draft, isNew: true)
    }

    private func handleTapAllDay(_ entry: AgendaAllDayEntry) {
        switch entry.kind {
        case .personal(let item, _):
            openPersonalEditor(item)
        case .external(let feed, let event):
            viewingExternal = ExternalEventDetailPayload(
                id: entry.id,
                title: feed.displayTitle(for: event),
                sourceLabel: feed.accountLabel,
                colorHex: feed.effectiveColorHex,
                timeLabel: event.allDay ? "全天" : event.timeLabel,
                dateLabel: selectedDay,
                location: feed.displayLocation(for: event),
                url: feed.displayURL(for: event),
                isDeviceCalendar: false
            )
        case .device(let event):
            viewingExternal = ExternalEventDetailPayload(
                id: entry.id,
                title: event.title,
                sourceLabel: "\(event.sourceTitle) · \(event.calendarTitle)",
                colorHex: event.colorHex,
                timeLabel: event.allDay ? "全天" : event.timeLabel,
                dateLabel: selectedDay,
                location: event.location,
                url: event.url,
                isDeviceCalendar: true
            )
        case .todo(let todo, _, let pending):
            openTodoEditor(todo, pending: pending)
        }
    }

    private func handleTapTimed(_ entry: AgendaTimedEntry) {
        switch entry.kind {
        case .personal(let item, _):
            openPersonalEditor(item)
        case .external(let feed, let event):
            viewingExternal = ExternalEventDetailPayload(
                id: entry.id,
                title: feed.displayTitle(for: event),
                sourceLabel: feed.accountLabel,
                colorHex: feed.effectiveColorHex,
                timeLabel: event.timeLabel,
                dateLabel: selectedDay,
                location: feed.displayLocation(for: event),
                url: feed.displayURL(for: event),
                isDeviceCalendar: false
            )
        case .device(let event):
            viewingExternal = ExternalEventDetailPayload(
                id: entry.id,
                title: event.title,
                sourceLabel: "\(event.sourceTitle) · \(event.calendarTitle)",
                colorHex: event.colorHex,
                timeLabel: event.timeLabel,
                dateLabel: selectedDay,
                location: event.location,
                url: event.url,
                isDeviceCalendar: true
            )
        case .todo(let todo, let pending):
            openTodoEditor(todo, pending: pending)
        }
    }

    private func openPersonalEditor(_ item: AgendaItem) {
        if let local = agendaDrafts.first(where: { $0.id == item.key }) {
            editingAgenda = EditingAgendaContext(draft: local, isNew: local.revision == 0)
            return
        }
        if let pending = space.pendingAgendaDraft(id: item.key) {
            editingAgenda = EditingAgendaContext(draft: pending, isNew: pending.revision == 0)
            return
        }
        if let draft = try? AgendaDraft(item) {
            editingAgenda = EditingAgendaContext(draft: draft, isNew: false)
        }
    }

    private func openTodoEditor(_ todo: PhoneTodo, pending: Bool) {
        guard todo.editVersion != nil || pending else { return }
        let localDrafts = (try? space.drafts.planning(TodoDraft.self)) ?? []
        let draft = localDrafts.first { $0.id == todo.id }
            ?? space.pendingTodoDraft(id: todo.id)
            ?? TodoDraft(todo)
        editingTodo = draft
    }

    private func toggleTodo(_ todo: PhoneTodo) async {
        guard todo.editVersion != nil || space.hasPendingSync(id: todo.id) else { return }
        _ = await space.toggleTodo(todo)
    }

    // MARK: - Data Loading

    private func hydrateFromCache() {
        let days = visibleDayKeys
        personalByDay = space.cachedAgendaDays(days)
        if let from = days.first, let to = days.last {
            externalFeeds = space.cachedExternalFeeds(from: from, to: to)
        }
        agendaDrafts = (try? space.drafts.planning(AgendaDraft.self)) ?? []
        todoDraftIDs = Set(((try? space.drafts.planning(TodoDraft.self)) ?? []).map(\.id))
        if filters.deviceCalendarEnabled {
            reloadDeviceCalendar()
        }
    }

    private func reloadDeviceCalendar() {
        guard let start = visibleDates.first, let end = visibleDates.last else { return }
        deviceCalendar.reloadCalendarsAndEvents(from: start, to: end)
    }

    private func loadRange() async {
        let token = UUID()
        let days = visibleDayKeys
        guard let from = days.first, let to = days.last else { return }
        requestID = token
        hydrateFromCache()

        guard space.network.isOnline else {
            loading = false
            return
        }

        loading = true
        defer { if token == requestID { loading = false } }

        async let agendaFetch: Error? = space.refreshAgendaRange(days: days)
        async let feedsFetch: Error? = space.refreshExternalFeeds(from: from, to: to)
        async let todosFetch: Error? = space.refreshTodos()
        async let anchorsFetch: Void = anchorStore.load()
        async let contextFetch: Void = anchorStore.refreshCalendarContext(from: from, to: to)

        _ = await (agendaFetch, feedsFetch, todosFetch, anchorsFetch, contextFetch)
        guard token == requestID, !Task.isCancelled else { return }
        personalByDay = space.cachedAgendaDays(visibleDayKeys)
        if let f = visibleDayKeys.first, let t = visibleDayKeys.last {
            externalFeeds = space.cachedExternalFeeds(from: f, to: t)
        }
        agendaDrafts = (try? space.drafts.planning(AgendaDraft.self)) ?? []
        todoDraftIDs = Set(((try? space.drafts.planning(TodoDraft.self)) ?? []).map(\.id))
    }
}
