import SwiftUI
#if os(iOS)
import UIKit
#endif

// MARK: - Calendar Source Filter Sheet

struct CalendarFilterSheet: View {
    @Binding var filters: AgendaFilterPreferences
    let externalFeeds: [ExternalCalendarFeed]
    @ObservedObject var deviceCalendar: DeviceCalendarManager
    let visibleRange: (start: Date, end: Date)

    @Environment(\.dismiss) private var dismiss
    @State private var requestingPermission = false

    private var accountGroups: [ExternalFeedAccountGroup] {
        ExternalFeedAccountGroup.group(externalFeeds)
    }

    private var groupedDeviceCalendars: [(source: String, calendars: [DeviceCalendarInfo])] {
        let grouped = Dictionary(grouping: deviceCalendar.calendars, by: \.sourceTitle)
        return grouped.keys.sorted().map { ($0, grouped[$0] ?? []) }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("我的日历") {
                    filterToggle(title: "我的日程", colorHex: AgendaDayAggregator.personalColorHex, isOn: $filters.showPersonal)
                    filterToggle(title: "待办执行", colorHex: AgendaDayAggregator.taskExecutionColorHex, isOn: $filters.showTaskExecution)
                    filterToggle(title: "任务截止", colorHex: AgendaDayAggregator.taskDeadlineColorHex, isOn: $filters.showTaskDeadline)
                    Toggle(isOn: $filters.showCompletedTasks) {
                        HStack(spacing: 10) {
                            Image(systemName: "checkmark.circle")
                                .foregroundStyle(.secondary)
                                .frame(width: 14)
                            Text("显示已完成任务")
                        }
                    }
                    .tint(Color.wao)
                }

                Section {
                    if accountGroups.isEmpty {
                        Text("在网页或 Mac 端接入飞书、企业微信或邮箱日历后，将自动同步到这里。")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(accountGroups) { group in
                            Toggle(isOn: Binding(
                                get: { filters.isGroupVisible(group) },
                                set: { filters.setGroupVisible(group, visible: $0) }
                            )) {
                                HStack(spacing: 10) {
                                    Circle()
                                        .fill(CalendarPalette.color(hex: group.colorHex))
                                        .frame(width: 10, height: 10)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(group.label)
                                            .font(.body)
                                        if group.subNames.count > 1 || group.subNames.first != group.label {
                                            Text(group.subtitle)
                                                .font(.caption)
                                                .foregroundStyle(.secondary)
                                                .lineLimit(1)
                                        }
                                    }
                                }
                            }
                            .tint(Color.wao)
                        }
                    }
                } header: {
                    Text("外部日历（WAO 同步）")
                }

                Section {
                    Toggle(isOn: Binding(
                        get: { filters.deviceCalendarEnabled },
                        set: { newValue in
                            handleDeviceCalendarToggle(newValue)
                        }
                    )) {
                        HStack(spacing: 10) {
                            Image(systemName: "iphone")
                                .foregroundStyle(Color.wao)
                                .frame(width: 14)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("同步本机 iPhone 日历")
                                Text("聚合系统日历（飞书 / Exchange / iCloud）")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                    .disabled(requestingPermission)
                    .tint(Color.wao)

                    if filters.deviceCalendarEnabled {
                        switch deviceCalendar.authState {
                        case .authorized:
                            if deviceCalendar.calendars.isEmpty {
                                Text("未在本机找到可用日历")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            } else {
                                ForEach(groupedDeviceCalendars, id: \.source) { group in
                                    ForEach(group.calendars) { cal in
                                        Toggle(isOn: Binding(
                                            get: { filters.isDeviceCalendarVisible(cal.id) },
                                            set: { filters.setDeviceCalendarVisible(cal.id, visible: $0) }
                                        )) {
                                            HStack(spacing: 10) {
                                                Circle()
                                                    .fill(CalendarPalette.color(hex: cal.colorHex))
                                                    .frame(width: 10, height: 10)
                                                VStack(alignment: .leading, spacing: 1) {
                                                    Text(cal.title)
                                                    Text(group.source)
                                                        .font(.caption2)
                                                        .foregroundStyle(.secondary)
                                                }
                                            }
                                        }
                                        .tint(Color.wao)
                                    }
                                }
                            }
                        case .denied, .restricted:
                            VStack(alignment: .leading, spacing: 8) {
                                Text("尚未授予 WAO 日历只读权限，请在系统设置中开启。")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                                #if os(iOS)
                                Button("前往系统设置") {
                                    if let url = URL(string: UIApplication.openSettingsURLString) {
                                        UIApplication.shared.open(url)
                                    }
                                }
                                .font(.footnote.weight(.semibold))
                                #endif
                            }
                        case .notDetermined:
                            if requestingPermission {
                                HStack(spacing: 8) {
                                    ProgressView()
                                    Text("正在请求日历权限…")
                                        .font(.footnote)
                                        .foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                } header: {
                    Text("本机 iPhone 日历（只读）")
                } footer: {
                    Text("严格只读标题、时间与地点，不读取会议正文和参会人，也不会修改系统日历。")
                }
            }
            .navigationTitle("日历来源")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("完成") { dismiss() }
                }
            }
        }
    }

    private func filterToggle(title: String, colorHex: String, isOn: Binding<Bool>) -> some View {
        Toggle(isOn: isOn) {
            HStack(spacing: 10) {
                Circle()
                    .fill(CalendarPalette.color(hex: colorHex))
                    .frame(width: 10, height: 10)
                Text(title)
            }
        }
        .tint(Color.wao)
    }

    private func handleDeviceCalendarToggle(_ enabled: Bool) {
        if !enabled {
            filters.deviceCalendarEnabled = false
            deviceCalendar.clear()
            return
        }
        requestingPermission = true
        filters.deviceCalendarEnabled = true
        Task {
            let granted = await deviceCalendar.requestAccessAndLoad(from: visibleRange.start, to: visibleRange.end)
            requestingPermission = false
            if !granted && deviceCalendar.authState == .notDetermined {
                filters.deviceCalendarEnabled = false
            }
        }
    }
}

// MARK: - Personal Agenda Editor Fields (shared for Create & Inline Edit)

struct AgendaFormFields: View {
    @Binding var draft: AgendaDraft

    var body: some View {
        Section {
            TextField("日程标题", text: $draft.title)
                .accessibilityIdentifier("agendaTitle")
            TextField("地点", text: $draft.location)
            TextField("备注", text: $draft.notes, axis: .vertical)
                .lineLimit(2...8)
            DetectedLinksFormRows(texts: [draft.title, draft.location, draft.notes])
        }
        Section("北京时间") {
            Toggle("全天", isOn: $draft.allDay)
                .onChange(of: draft.allDay) {
                    if draft.allDay {
                        draft.start = WorkDate.calendar.startOfDay(for: draft.start)
                        draft.end = max(draft.start.addingTimeInterval(86400), WorkDate.calendar.startOfDay(for: draft.end))
                    } else if draft.end.timeIntervalSince(draft.start) >= 86400 {
                        draft.start = WorkDate.calendar.startOfDay(for: draft.start).addingTimeInterval(9 * 3600)
                        draft.end = draft.start.addingTimeInterval(3600)
                    }
                }
            DatePicker("开始", selection: Binding(get: { draft.start }, set: { value in
                let duration = max(900, draft.end.timeIntervalSince(draft.start))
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

// MARK: - Personal Agenda Detail & Inline Edit Sheet

struct AgendaEventDetailSheet: View {
    @State var draft: AgendaDraft
    let isNew: Bool
    let onSaved: (Date) -> Void
    let onDelete: ((AgendaDraft) async throws -> Void)?

    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var space: Workspace
    @State private var saving = false
    @State private var stored = false
    @State private var storageFailure = false
    @State private var problem: String?
    @State private var confirmDelete = false
    @State private var confirmDiscard = false

    var body: some View {
        NavigationStack {
            Form {
                AgendaFormFields(draft: Binding(get: { draft }, set: { value in
                    guard value != draft else { return }
                    draft = value
                    draft.operation = UUID().uuidString.lowercased()
                    problem = nil
                    persist()
                }))

                if let problem {
                    Section { ErrorBanner(message: problem) }
                }
                if storageFailure {
                    Section { ErrorBanner(message: "无法保存本机草稿，请保留输入并重试。") }
                }
                if stored {
                    Section {
                        Label("草稿已存本机", systemImage: "checkmark")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                        Button("舍弃本机草稿", role: .destructive) { confirmDiscard = true }
                    }
                }

                if !isNew, onDelete != nil {
                    Section {
                        Button(role: .destructive) {
                            confirmDelete = true
                        } label: {
                            HStack {
                                Spacer()
                                Text("删除本次日程")
                                Spacer()
                            }
                        }
                    }
                }
            }
            .disabled(saving)
            .navigationTitle(isNew ? "新建日程" : "日程详情")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") {
                        if storageFailure { persist() }
                        if !storageFailure { dismiss() }
                    }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "保存中" : "保存") {
                        Task { await submit() }
                    }
                    .disabled(saving || draft.title.trimmed.isEmpty)
                    .accessibilityIdentifier("savePlan")
                }
            }
            .interactiveDismissDisabled(saving || storageFailure)
            .confirmationDialog("删除这一次日程？其他重复日期的安排会保留。", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("删除本次日程", role: .destructive) {
                    Task { await deleteNow() }
                }
            }
            .confirmationDialog("舍弃这份本机草稿？已同步的内容不会被删除。", isPresented: $confirmDiscard, titleVisibility: .visible) {
                Button("舍弃草稿", role: .destructive) { clearDraftAndDismiss() }
            }
        }
        .environment(\.timeZone, WorkDate.zone)
    }

    private func persist() {
        do { try space.drafts.keep(draft); stored = true; storageFailure = false }
        catch { storageFailure = true; stored = false }
    }

    private func clearDraftAndDismiss() {
        do { try space.drafts.keep(draft, discard: true); dismiss() }
        catch { problem = "本机草稿未清除，请重试" }
    }

    private func submit() async {
        guard !saving else { return }
        persist()
        guard stored else { return }
        saving = true
        defer { saving = false }
        do {
            _ = try await space.saveAgendaLocalFirst(draft)
            try? space.drafts.keep(draft, discard: true)
            onSaved(draft.start)
            dismiss()
        } catch {
            problem = error.localizedDescription
        }
    }

    private func deleteNow() async {
        guard !saving, let onDelete else { return }
        saving = true
        defer { saving = false }
        do {
            try await onDelete(draft)
            try? space.drafts.keep(draft, discard: true)
            dismiss()
        } catch {
            problem = error.localizedDescription
        }
    }
}

// MARK: - Read-Only External / Device Event Detail Sheet

struct ExternalEventDetailPayload: Identifiable, Equatable {
    let id: String
    let title: String
    let sourceLabel: String
    let colorHex: String
    let timeLabel: String
    let dateLabel: String
    let location: String?
    let url: String?
    let isDeviceCalendar: Bool
}

struct ExternalEventDetailSheet: View {
    let payload: ExternalEventDetailPayload
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack(alignment: .top, spacing: 12) {
                        Capsule()
                            .fill(CalendarPalette.color(hex: payload.colorHex))
                            .frame(width: 4, height: 42)
                        VStack(alignment: .leading, spacing: 6) {
                            LinkableText(payload.title)
                                .font(.title3.weight(.semibold))
                            HStack(spacing: 6) {
                                Text(payload.sourceLabel)
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(CalendarPalette.color(hex: payload.colorHex))
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 3)
                                    .background(CalendarPalette.color(hex: payload.colorHex).opacity(0.14), in: Capsule())
                                Text("只读")
                                    .font(.caption2.weight(.medium))
                                    .foregroundStyle(.secondary)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(Color(.tertiarySystemFill), in: Capsule())
                            }
                        }
                    }
                    .padding(.vertical, 4)
                }

                Section("时间与地点") {
                    LabeledContent("日期", value: payload.dateLabel)
                    LabeledContent("时间", value: payload.timeLabel)
                    if let location = payload.location, !location.isEmpty {
                        LabeledContent("地点") {
                            LinkableText(location)
                                .multilineTextAlignment(.trailing)
                        }
                    }
                    if let rawURL = payload.url, let url = TextLinkParser.sanitizeURL(rawURL, allowMailto: false) {
                        Link(destination: url) {
                            Label("打开会议链接", systemImage: "link")
                        }
                    }
                }

                Section {
                    Text(payload.isDeviceCalendar
                         ? "此日程来自本机 iPhone 系统日历（只读），如需修改或删除请在系统日历中操作。"
                         : "此日程来自外部只读日历来源，为防误删已锁定编辑，请在原日历应用中修改。")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            .navigationTitle("日程详情")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("完成") { dismiss() }
                }
            }
        }
    }
}

// MARK: - Calendar Todo Detail / Edit Fields

struct AgendaTodoFields: View {
    @Binding var draft: TodoDraft
    let latest: PhoneTodo?

    var body: some View {
        if let latest, let rebased = draft.rebased(on: latest) {
            Section("其他设备已保存的版本") {
                LinkableText(latest.title).textSelection(.enabled)
                if let desc = latest.desc, !desc.isEmpty { LinkableText(desc).textSelection(.enabled) }
                LabeledContent("截止日期", value: latest.deadline.isEmpty ? "无" : latest.deadline)
                LabeledContent("状态", value: latest.status)
                Button("保留草稿，基于新版编辑") { draft = rebased }
            }
        }
        Section {
            TextField("待办标题", text: $draft.title, axis: .vertical)
            TextField("备注", text: $draft.desc, axis: .vertical).lineLimit(3...10)
            DetectedLinksFormRows(texts: [draft.title, draft.desc])
            Toggle("已完成", isOn: Binding(
                get: { draft.status == "已完成" },
                set: { draft.status = $0 ? "已完成" : "待办" }
            ))
            .tint(.green)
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
        }
    }
}
