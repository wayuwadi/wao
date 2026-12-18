import SwiftUI

extension AgendaDraft: PlanningDraft {}

struct PhoneAgendaView: View {
    @EnvironmentObject private var space: Workspace
    @Environment(\.scenePhase) private var phase
    @State private var date = Date.now
    @State private var source: CalendarSource?
    @State private var items: [AgendaItem] = []
    @State private var tasks: [PhoneTodo] = []
    @State private var drafts: [AgendaDraft] = []
    @State private var editing: AgendaDraft?
    @State private var deleting: AgendaDraft?
    @State private var problem: String?
    @State private var taskProblem: String?
    @State private var loading = false
    @State private var request = UUID()
    private var day: String { WorkDate.day(date) }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button { move(-1) } label: { Image(systemName: "chevron.left").frame(width: 44, height: 44) }
                    .accessibilityLabel("前一天")
                Spacer()
                DatePicker("日程日期", selection: $date, displayedComponents: .date).labelsHidden()
                Spacer()
                Button { move(1) } label: { Image(systemName: "chevron.right").frame(width: 44, height: 44) }
                    .accessibilityLabel("后一天")
            }.padding(.horizontal, 8)
            List {
                if let problem { LoadProblem(message: problem, retry: load) }
                if let taskProblem { LoadProblem(message: taskProblem, retry: load) }
                if !drafts.isEmpty {
                    Section("本机草稿") {
                        ForEach(drafts) { draft in
                            Button(WorkDate.day(draft.start) + "  " + (draft.title.isEmpty ? "未命名日程" : draft.title)) {
                                editing = draft
                            }
                        }
                    }
                }
                Section("个人日程 · 北京时间") {
                    if loading && items.isEmpty { ProgressView() }
                    else if items.isEmpty && problem == nil { Text("当天暂无日程").foregroundStyle(.secondary) }
                    ForEach(items, id: \.key) { item in event(item) }
                    Button { editing = AgendaDraft(day: date) } label: {
                        Label("添加日程", systemImage: "plus.circle")
                    }.accessibilityIdentifier("addAgenda")
                }
                if let source { SubscribedDay(source: source, day: day).id(source.rawValue + day + request.uuidString) }
                if !tasks.isEmpty {
                    Section("我的待办") {
                        ForEach(tasks) { row in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(row.title).strikethrough(row.done)
                                Text(row.deadline == day ? "当天截止" : "执行安排")
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }.listStyle(.plain).refreshable { await load() }
        }
        .environment(\.timeZone, WorkDate.zone)
        .navigationTitle("日程").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            Button("今天") { date = .now }
            Menu {
                Picker("订阅日程", selection: $source) {
                    Text("隐藏订阅日程").tag(CalendarSource?.none)
                    ForEach(CalendarSource.allCases, id: \.self) { Text($0.label).tag(Optional($0)) }
                }
            } label: { Label("订阅日程", systemImage: "calendar.badge.clock") }
        }
        .task(id: phase == .active ? day : "") { if phase == .active { await load() } }
        .sheet(item: $editing, onDismiss: { Task { await load() } }) { draft in
            PlannerEditor(title: draft.revision == 0 ? "新建日程" : "编辑本次日程", draft: draft) { value in
                AgendaFields(draft: value)
            } save: { value in
                try await space.api.saveAgenda(value)
                date = value.start
            }
        }
        .confirmationDialog("取消这一次日程？其他日期的安排会保留。", isPresented: Binding(
            get: { deleting != nil }, set: { if !$0 { deleting = nil } }
        ), titleVisibility: .visible, presenting: deleting) { draft in
            Button("取消本次日程", role: .destructive) { Task { await remove(draft) } }
        }
    }

    private func move(_ offset: Int) {
        date = WorkDate.calendar.date(byAdding: .day, value: offset, to: date) ?? date
    }

    private func event(_ item: AgendaItem) -> some View {
        Button {
            do { editing = try drafts.first { $0.id == item.key } ?? AgendaDraft(item) }
            catch { problem = error.localizedDescription }
        } label: {
            VStack(alignment: .leading, spacing: 5) {
                Text(item.entry.timeLabel).font(.subheadline.weight(.medium)).foregroundStyle(Color.wao)
                Text(item.entry.title).font(.headline)
                if let place = item.entry.location, !place.isEmpty {
                    Label(place, systemImage: "mappin").font(.footnote).foregroundStyle(.secondary)
                }
            }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
        }.buttonStyle(.plain)
        .swipeActions(allowsFullSwipe: false) {
            if !drafts.contains(where: { $0.id == item.key }) {
                Button("取消日程", role: .destructive) {
                    do { deleting = try AgendaDraft(item) } catch { problem = error.localizedDescription }
                }
            }
        }
    }

    private func remove(_ draft: AgendaDraft) async {
        do { try await space.api.saveAgenda(draft, delete: true); await load() }
        catch { problem = error.localizedDescription }
    }

    private func load() async {
        let key = UUID(), selected = day
        request = key
        loading = true
        problem = nil; taskProblem = nil
        if let cached = space.cachedAgenda(selected) {
            items = cached
        } else {
            items = []
        }
        if space.loadedTodos {
            tasks = space.todos.filter { $0.schedule == selected || $0.deadline == selected }
        } else {
            tasks = []
        }
        defer { if key == request { loading = false } }
        drafts = (try? space.drafts.planning(AgendaDraft.self)) ?? []
        let api = space.api
        let me = space.me
        async let agendaFetch: Result<[AgendaItem], Error> = {
            do { return .success(try await api.agenda(selected)) }
            catch { return .failure(error) }
        }()
        async let todosFetch: Result<[PhoneTodo], Error> = {
            do { return .success(try await api.myTodos(me)) }
            catch { return .failure(error) }
        }()
        let agendaResult = await agendaFetch
        guard key == request, selected == day, !Task.isCancelled else { return }
        switch agendaResult {
        case .success(let result):
            items = result
            space.storeAgenda(result, for: selected)
        case .failure(let error):
            problem = error.localizedDescription
        }
        loading = false
        let todosResult = await todosFetch
        guard key == request, selected == day, !Task.isCancelled else { return }
        switch todosResult {
        case .success(let rows):
            space.todos = rows
            space.loadedTodos = true
            tasks = rows.filter { $0.schedule == selected || $0.deadline == selected }
        case .failure:
            taskProblem = "待办读取失败"
        }
    }
}

private struct AgendaFields: View {
    @Binding var draft: AgendaDraft

    var body: some View {
        Section {
            TextField("日程标题", text: $draft.title).accessibilityIdentifier("agendaTitle")
            TextField("地点", text: $draft.location)
            TextField("备注", text: $draft.notes, axis: .vertical).lineLimit(2...8)
        }
        Section("北京时间") {
            Toggle("全天", isOn: $draft.allDay)
                .onChange(of: draft.allDay) {
                    if draft.allDay {
                        draft.start = WorkDate.calendar.startOfDay(for: draft.start)
                        draft.end = max(draft.start.addingTimeInterval(86400), WorkDate.calendar.startOfDay(for: draft.end))
                    }
                }
            DatePicker("开始", selection: Binding(get: { draft.start }, set: { value in
                let duration = draft.end.timeIntervalSince(draft.start)
                draft.start = value
                draft.end = value.addingTimeInterval(duration)
            }), displayedComponents: draft.allDay ? .date : [.date, .hourAndMinute])
            DatePicker(draft.allDay ? "结束（不含当天）" : "结束", selection: $draft.end,
                       displayedComponents: draft.allDay ? .date : [.date, .hourAndMinute])
            Picker("提醒", selection: $draft.remind) {
                Text("不提醒").tag(Int?.none)
                ForEach(Array(Set([0, 5, 15, 30, 60, 1440, draft.remind ?? 0])).sorted(), id: \.self) { minutes in
                    Text(minutes == 0 ? "开始时" : "提前 \(minutes) 分钟").tag(Optional(minutes))
                }
            }
            if draft.revision == 0 {
                Picker("重复", selection: $draft.frequency) {
                    Text("不重复").tag("NONE")
                    Text("每天").tag("DAILY")
                    Text("工作日").tag("WORKDAY")
                    Text("每周").tag("WEEKLY")
                }.onChange(of: draft.frequency) { if draft.frequency == "NONE" { draft.until = nil } }
                if draft.frequency != "NONE" {
                    Toggle("设置重复截止日期", isOn: Binding(get: { draft.until != nil }, set: {
                        draft.until = $0 ? WorkDate.day(draft.start, offset: 30) : nil
                    }))
                    if let until = draft.until {
                        DatePicker("截止日期", selection: Binding(get: { WorkDate.date(until) ?? draft.start }, set: {
                            draft.until = WorkDate.day($0)
                        }), displayedComponents: .date)
                    }
                }
            } else if draft.frequency != "NONE" {
                Text("修改只应用于本次日程").foregroundStyle(.secondary)
            }
        }
    }
}

private struct SubscribedDay: View {
    let source: CalendarSource
    let day: String
    @EnvironmentObject private var space: Workspace
    @State private var feed: CalendarFeed?
    @State private var loading = true
    @State private var problem: String?

    var body: some View {
        Section(source.label + " · 只读") {
            if loading { ProgressView() }
            else if let problem { LoadProblem(message: problem) { loading = true } }
            else if let feed {
                if feed.events.isEmpty { Text("当天暂无安排").foregroundStyle(.secondary) }
                ForEach(feed.events, id: \.key) { event in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(event.timeLabel).font(.subheadline).foregroundStyle(Color.wao)
                        Text(event.title)
                        if let place = event.location, !place.isEmpty {
                            Text(place).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
            } else { Text("请先在网页或 Mac 的日程中连接此来源").foregroundStyle(.secondary) }
        }
        .task(id: loading) {
            guard loading else { return }
            do {
                let value = try await space.api.agendaFeed(source, day: day)
                try Task.checkCancellation()
                feed = value
                problem = value?.error
            } catch {
                guard !Task.isCancelled else { return }
                problem = "读取订阅日程失败"
            }
            loading = false
        }
    }
}
