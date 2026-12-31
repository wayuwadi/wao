import SwiftUI
#if os(iOS)
import UIKit
#endif

// MARK: - Calendar Source Filter Sheet

private struct EditingAnchorContext: Identifiable, Equatable {
    let anchor: CalendarTimeAnchor?
    let id: String

    init(anchor: CalendarTimeAnchor?) {
        self.anchor = anchor
        self.id = anchor?.id ?? "new-\(UUID().uuidString)"
    }
}

struct CalendarFilterSheet: View {
    @Binding var filters: AgendaFilterPreferences
    let externalFeeds: [ExternalCalendarFeed]
    @ObservedObject var deviceCalendar: DeviceCalendarManager
    let visibleRange: (start: Date, end: Date)
    @ObservedObject var anchorStore: CalendarTimeAnchorStore
    let todayKey: String

    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @State private var requestingPermission = false
    @State private var editingAnchor: EditingAnchorContext?

    private var accountGroups: [ExternalFeedAccountGroup] {
        ExternalFeedAccountGroup.group(externalFeeds)
    }

    private var groupedDeviceCalendars: [(source: String, calendars: [DeviceCalendarInfo])] {
        let grouped = Dictionary(grouping: deviceCalendar.calendars, by: \.sourceTitle)
        return grouped.keys.sorted().map { ($0, grouped[$0] ?? []) }
    }

    private var dismissedTodayCount: Int {
        anchorStore.config.anchors.filter { $0.enabled && anchorStore.config.dismissed[$0.id] == todayKey }.count
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("我的日历") {
                    filterToggle(title: "我的日程", colorHex: AgendaDayAggregator.personalColorHex, isOn: $filters.showPersonal)
                    filterToggle(title: "待办执行", colorHex: AgendaDayAggregator.taskExecutionColorHex, isOn: $filters.showTaskExecution)
                    filterToggle(title: "任务截止", colorHex: AgendaDayAggregator.taskDeadlineColorHex, isOn: $filters.showTaskDeadline)
                    Toggle(isOn: $filters.showAllDaySection) {
                        HStack(spacing: 10) {
                            Image(systemName: "sun.horizon")
                                .foregroundStyle(.secondary)
                                .frame(width: 14)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("显示全天与节日")
                                Text("默认隐藏，开启后展示全天事件、节日与未定时间待办")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                    .tint(Color.wao)
                    .accessibilityIdentifier("calendarShowAllDayToggle")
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

                timeAnchorsSection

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
            .sheet(item: $editingAnchor) { ctx in
                CalendarTimeAnchorEditorSheet(
                    anchorStore: anchorStore,
                    editing: ctx.anchor,
                    todayKey: todayKey
                )
                .preferredColorScheme(.light)
            }
        }
    }

    private var timeAnchorsSection: some View {
        Section {
            if let conflict = anchorStore.conflict {
                VStack(alignment: .leading, spacing: 8) {
                    Text(conflict.message)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.orange)
                    HStack(spacing: 8) {
                        Button("保留我的修改并覆盖") {
                            Task { await anchorStore.resolveConflictKeepLocal(today: todayKey) }
                        }
                        .font(.caption.weight(.semibold))
                        .buttonStyle(.borderedProminent)
                        .tint(Color.wao)
                        .accessibilityIdentifier("anchorConflictKeepLocal")

                        Button("使用云端最新配置") {
                            anchorStore.resolveConflictUseRemote()
                        }
                        .font(.caption.weight(.medium))
                        .buttonStyle(.bordered)
                        .accessibilityIdentifier("anchorConflictUseRemote")
                    }
                }
                .padding(.vertical, 2)
            } else if let statusMessage = anchorStore.saveError ?? anchorStore.loadError {
                HStack(spacing: 8) {
                    Text(statusMessage)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button("重试") {
                        Task {
                            if anchorStore.hasUnsyncedDraft {
                                _ = await anchorStore.save(anchorStore.config, today: todayKey)
                            } else {
                                await anchorStore.load(force: true)
                            }
                        }
                    }
                    .font(.footnote.weight(.semibold))
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier("anchorRetryLoadButton")
                }
            }

            Toggle(isOn: Binding(
                get: { anchorStore.config.enabled },
                set: { newValue in
                    Task { await anchorStore.setMasterEnabled(newValue, today: todayKey) }
                }
            )) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("启用时间锚点")
                    Text("跨设备同步 · 默认关闭")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .tint(Color.wao)
            .accessibilityIdentifier("anchorMasterToggle")

            Toggle(isOn: Binding(
                get: { anchorStore.localVisible },
                set: { anchorStore.setLocalVisible($0) }
            )) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("本机显示时间锚点")
                    Text("仅控制当前手机显隐，不修改配置")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .tint(Color.wao)
            .accessibilityIdentifier("anchorLocalVisibilityToggle")

            if anchorStore.config.anchors.isEmpty {
                let indigoPalette = CalendarPalette.anchorPalette(tone: .indigo, scheme: scheme)
                VStack(alignment: .leading, spacing: 10) {
                    Text("一键推荐模板")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .padding(.top, 2)

                    ForEach(CalendarTimeAnchor.recommendedTemplates) { template in
                        let palette = CalendarPalette.anchorPalette(tone: template.tone, scheme: scheme)
                        Button {
                            Task { await anchorStore.applyTemplate(template, today: todayKey) }
                        } label: {
                            HStack(spacing: 10) {
                                Circle()
                                    .fill(palette.active)
                                    .frame(width: 9, height: 9)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(template.title)
                                        .font(.subheadline.weight(.medium))
                                        .foregroundStyle(.primary)
                                    Text("\(template.time) · \(template.kind.shortLabel) · \(template.scheduleSummary)")
                                        .font(.caption)
                                        .monospacedDigit()
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                Text("启用")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(palette.text)
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 4)
                                    .background(palette.pillBackground, in: Capsule())
                            }
                            .padding(.vertical, 2)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("anchorTemplate-\(template.id)")
                    }

                    Button {
                        Task { await anchorStore.applyRecommendedTemplates(today: todayKey) }
                    } label: {
                        Text("一键启用全部 2 条推荐")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(indigoPalette.text)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 9)
                            .background(indigoPalette.active.opacity(0.12), in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .padding(.top, 2)
                    .accessibilityIdentifier("anchorApplyBothTemplates")
                }
                .padding(.vertical, 6)

                Button {
                    editingAnchor = EditingAnchorContext(anchor: nil)
                } label: {
                    Label("自定义新增锚点", systemImage: "plus.circle")
                        .font(.subheadline)
                        .foregroundStyle(Color.wao)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 2)
                }
                .accessibilityIdentifier("anchorAddButton")
            } else {
                ForEach(anchorStore.config.anchors) { anchor in
                    anchorRow(anchor)
                        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                            Button(role: .destructive) {
                                Task { await anchorStore.deleteAnchor(id: anchor.id, today: todayKey) }
                            } label: {
                                Label("删除", systemImage: "trash")
                            }
                        }
                }

                if anchorStore.config.anchors.count < CalendarTimeAnchorConfig.maxAnchors {
                    Button {
                        editingAnchor = EditingAnchorContext(anchor: nil)
                    } label: {
                        Label("新增时间锚点（\(anchorStore.config.anchors.count)/\(CalendarTimeAnchorConfig.maxAnchors)）", systemImage: "plus.circle")
                            .font(.subheadline)
                            .foregroundStyle(Color.wao)
                    }
                    .accessibilityIdentifier("anchorAddButton")
                } else {
                    Text("最多设置 5 个时间锚点，保持时间轴清爽")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("anchorLimitNotice")
                }
            }

            Toggle(isOn: Binding(
                get: { anchorStore.config.respectHolidayAndWorkWeek },
                set: { newValue in
                    Task { await anchorStore.setRespectHolidayAndWorkWeek(newValue, today: todayKey) }
                }
            )) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("联动法定节假日与大小周")
                    Text("放假自动隐藏，补班及大周周日自动生效")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .tint(Color.wao)
            .accessibilityIdentifier("anchorHolidayToggle")

            Toggle(isOn: Binding(
                get: { anchorStore.config.silenceOnLeave },
                set: { newValue in
                    Task { await anchorStore.setSilenceOnLeave(newValue, today: todayKey) }
                }
            )) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Moka 请假当日自动静默")
                    Text("仅作用于工作日锚点，无考勤数据时静默生效")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .tint(Color.wao)
            .accessibilityIdentifier("anchorLeaveToggle")

            if dismissedTodayCount > 0 {
                HStack(spacing: 8) {
                    Image(systemName: "eye.slash")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    Text("今天已忽略 \(dismissedTodayCount) 项锚点")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button("恢复显示") {
                        Task { await anchorStore.restoreDismissed(today: todayKey) }
                    }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Color.wao)
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier("anchorRestoreDismissedButton")
                }
            }
        } header: {
            Text("个人时间锚点")
        } footer: {
            Text("弱感知时间标尺，不占日程格子、不触发会议冲突、不发送弹窗或推送，月视图与查看他人日程时自动隐藏。")
        }
    }

    private func anchorRow(_ anchor: CalendarTimeAnchor) -> some View {
        let palette = CalendarPalette.anchorPalette(tone: anchor.tone, scheme: scheme)
        let isDismissedToday = anchorStore.config.dismissed[anchor.id] == todayKey

        return HStack(spacing: 10) {
            Button {
                editingAnchor = EditingAnchorContext(anchor: anchor)
            } label: {
                HStack(spacing: 10) {
                    Circle()
                        .fill(anchor.enabled ? palette.active : Color.secondary.opacity(0.35))
                        .frame(width: 9, height: 9)

                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(anchor.title)
                                .font(.body.weight(.medium))
                                .foregroundStyle(anchor.enabled ? .primary : .secondary)
                                .lineLimit(1)
                                .truncationMode(.tail)
                                .layoutPriority(1)
                            Text(anchor.kind.shortLabel)
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(palette.text)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 1.5)
                                .background(palette.pillBackground, in: Capsule())
                                .fixedSize(horizontal: true, vertical: false)
                        }
                        HStack(spacing: 5) {
                            Text(anchor.time)
                                .font(.caption.weight(.semibold))
                                .monospacedDigit()
                                .foregroundStyle(.secondary)
                                .fixedSize(horizontal: true, vertical: false)
                            Text("·")
                                .font(.caption)
                                .foregroundStyle(.tertiary)
                            Text(anchor.scheduleSummary)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                            if isDismissedToday {
                                Text("·")
                                    .font(.caption)
                                    .foregroundStyle(.tertiary)
                                Text("今日已忽略")
                                    .font(.caption2.weight(.medium))
                                    .foregroundStyle(.secondary)
                                    .fixedSize(horizontal: true, vertical: false)
                            }
                        }
                    }
                    Spacer(minLength: 4)
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary.opacity(0.65))
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("anchorRow-\(anchor.id)")

            Toggle("", isOn: Binding(
                get: { anchor.enabled },
                set: { enabled in
                    Task { await anchorStore.toggleAnchor(id: anchor.id, enabled: enabled, today: todayKey) }
                }
            ))
            .labelsHidden()
            .tint(Color.wao)
            .accessibilityLabel("开关 \(anchor.title)")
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

// MARK: - Personal Time Anchor Editor Sheet (inline validation, zero alerts/toasts)

struct CalendarTimeAnchorEditorSheet: View {
    @ObservedObject var anchorStore: CalendarTimeAnchorStore
    let editing: CalendarTimeAnchor?
    let todayKey: String

    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme

    @State private var anchorID: String
    @State private var title: String
    @State private var timeDate: Date
    @State private var kind: CalendarTimeAnchorKind
    @State private var tone: CalendarTimeAnchorTone
    @State private var schedule: CalendarTimeAnchorSchedule
    @State private var customDays: Set<Int>
    @State private var enabled: Bool
    @State private var validationError: String?
    @State private var saving = false

    private static let quickTimes = ["09:30", "13:30", "18:30", "22:00", "23:00"]
    private static let isoWeekdayItems: [(day: Int, label: String)] = [
        (1, "一"), (2, "二"), (3, "三"), (4, "四"), (5, "五"), (6, "六"), (7, "日")
    ]

    init(anchorStore: CalendarTimeAnchorStore, editing: CalendarTimeAnchor?, todayKey: String) {
        self.anchorStore = anchorStore
        self.editing = editing
        self.todayKey = todayKey

        let base = editing ?? CalendarTimeAnchor(
            title: "",
            time: "18:30",
            kind: .node,
            tone: .indigo,
            schedule: .workday,
            customDays: CalendarTimeAnchor.defaultWorkdays,
            enabled: true
        )
        _anchorID = State(initialValue: base.id)
        _title = State(initialValue: base.title)
        let refDay = WorkDate.date(todayKey) ?? CalendarClock.now
        let dayStart = WorkDate.calendar.startOfDay(for: refDay)
        _timeDate = State(initialValue: dayStart.addingTimeInterval(TimeInterval(base.minuteOfDay * 60)))
        _kind = State(initialValue: base.kind)
        _tone = State(initialValue: base.tone)
        _schedule = State(initialValue: base.schedule)
        _customDays = State(initialValue: Set(base.customDays))
        _enabled = State(initialValue: base.enabled)
    }

    private var formattedTime: String {
        let comps = WorkDate.calendar.dateComponents([.hour, .minute], from: timeDate)
        return String(format: "%02d:%02d", comps.hour ?? 0, comps.minute ?? 0)
    }

    private var draftAnchor: CalendarTimeAnchor {
        CalendarTimeAnchor(
            id: anchorID,
            title: title,
            time: formattedTime,
            kind: kind,
            tone: tone,
            schedule: schedule,
            customDays: Array(customDays).sorted(),
            enabled: enabled
        )
    }

    var body: some View {
        NavigationStack {
            Form {
                if let validationError {
                    Section {
                        Label(validationError, systemImage: "exclamationmark.circle")
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(.red)
                            .accessibilityIdentifier("anchorEditorValidationError")
                    }
                }

                Section {
                    HStack {
                        TextField("例如：最晚出门 / 下班 DDL", text: $title)
                            .accessibilityIdentifier("anchorEditorTitle")
                            .onChange(of: title) { validationError = nil }
                        Text("\(title.trimmed.count)/12")
                            .font(.caption)
                            .monospacedDigit()
                            .foregroundStyle(title.trimmed.count > 12 ? .red : .secondary)
                    }
                    if title.trimmed.count > 12 {
                        Text("名称请控制在 12 个字以内")
                            .font(.caption)
                            .foregroundStyle(.red)
                    }
                } header: {
                    Text("名称（1–12 字）")
                }

                Section {
                    DatePicker("触发时刻", selection: $timeDate, displayedComponents: .hourAndMinute)
                        .environment(\.timeZone, WorkDate.zone)
                        .accessibilityIdentifier("anchorEditorTimePicker")
                        .onChange(of: timeDate) { validationError = nil }

                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(Self.quickTimes, id: \.self) { hhmm in
                                let selected = formattedTime == hhmm
                                Button {
                                    applyQuickTime(hhmm)
                                } label: {
                                    Text(hhmm)
                                        .font(.caption.weight(.semibold))
                                        .monospacedDigit()
                                        .foregroundStyle(selected ? .white : .primary)
                                        .padding(.horizontal, 10)
                                        .padding(.vertical, 6)
                                        .background(selected ? Color.wao : Color(.tertiarySystemFill), in: Capsule())
                                }
                                .buttonStyle(.plain)
                                .accessibilityIdentifier("anchorQuickTime-\(hhmm)")
                            }
                        }
                        .padding(.vertical, 2)
                    }
                } header: {
                    Text("时刻（北京时间）")
                }

                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Picker("类型", selection: $kind) {
                            Text("节点型").tag(CalendarTimeAnchorKind.node)
                            Text("底线型").tag(CalendarTimeAnchorKind.deadline)
                        }
                        .pickerStyle(.segmented)
                        .accessibilityIdentifier("anchorEditorKindPicker")
                        .onChange(of: kind) { oldKind, newKind in
                            if tone == oldKind.defaultTone {
                                tone = newKind.defaultTone
                            }
                        }

                        Text(kind.description)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }

                    HStack(spacing: 10) {
                        ForEach(CalendarTimeAnchorTone.allCases, id: \.self) { item in
                            let palette = CalendarPalette.anchorPalette(tone: item, scheme: scheme)
                            let isSelected = tone == item
                            Button {
                                tone = item
                            } label: {
                                VStack(spacing: 4) {
                                    ZStack {
                                        Circle()
                                            .fill(palette.active)
                                            .frame(width: 26, height: 26)
                                        if isSelected {
                                            Image(systemName: "checkmark")
                                                .font(.caption2.weight(.bold))
                                                .foregroundStyle(.white)
                                        }
                                    }
                                    Text(item.label)
                                        .font(.caption2)
                                        .foregroundStyle(isSelected ? .primary : .secondary)
                                }
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 4)
                                .background(
                                    isSelected ? palette.pillBackground : Color.clear,
                                    in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                                )
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("anchorEditorTone-\(item.rawValue)")
                        }
                    }
                } header: {
                    Text("类型与色调")
                }

                Section {
                    Picker("生效日", selection: $schedule) {
                        ForEach(CalendarTimeAnchorSchedule.allCases, id: \.self) { item in
                            Text(item.label).tag(item)
                        }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("anchorEditorSchedulePicker")
                    .onChange(of: schedule) { validationError = nil }

                    if schedule == .custom {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(spacing: 6) {
                                ForEach(Self.isoWeekdayItems, id: \.day) { item in
                                    let active = customDays.contains(item.day)
                                    Button {
                                        if active { customDays.remove(item.day) }
                                        else { customDays.insert(item.day) }
                                        validationError = nil
                                    } label: {
                                        Text(item.label)
                                            .font(.subheadline.weight(.semibold))
                                            .foregroundStyle(active ? .white : .primary)
                                            .frame(maxWidth: .infinity)
                                            .frame(height: 34)
                                            .background(active ? Color.wao : Color(.tertiarySystemFill), in: Circle())
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityIdentifier("anchorEditorDay-\(item.day)")
                                }
                            }
                            Text(customDaysSummary)
                                .font(.caption)
                                .foregroundStyle(customDays.isEmpty ? .red : .secondary)
                        }
                    }

                    Toggle("启用此锚点", isOn: $enabled)
                        .tint(Color.wao)
                } header: {
                    Text("生效规则")
                }

                if let editing {
                    Section {
                        Button(role: .destructive) {
                            Task { await delete(id: editing.id) }
                        } label: {
                            HStack {
                                Spacer()
                                Text("删除此锚点")
                                Spacer()
                            }
                        }
                        .accessibilityIdentifier("anchorEditorDelete")
                    }
                }
            }
            .listSectionSpacing(6)
            .contentMargins(.top, 2, for: .scrollContent)
            .disabled(saving)
            .navigationTitle(editing == nil ? "新增时间锚点" : "编辑时间锚点")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                        .disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "保存中" : "保存") {
                        Task { await saveNow() }
                    }
                    .disabled(saving)
                    .accessibilityIdentifier("anchorEditorSave")
                }
            }
        }
        .environment(\.timeZone, WorkDate.zone)
    }

    private var customDaysSummary: String {
        let sorted = customDays.sorted()
        guard !sorted.isEmpty else { return "请至少选择一天" }
        let labels = sorted.compactMap { day in
            Self.isoWeekdayItems.first(where: { $0.day == day })?.label
        }
        return "已选：周\(labels.joined(separator: "、"))"
    }

    private func applyQuickTime(_ hhmm: String) {
        guard let minute = CalendarTimeAnchorEngine.parseMinute(hhmm: hhmm) else { return }
        let refDay = WorkDate.date(todayKey) ?? CalendarClock.now
        let dayStart = WorkDate.calendar.startOfDay(for: refDay)
        timeDate = dayStart.addingTimeInterval(TimeInterval(minute * 60))
        validationError = nil
    }

    private func saveNow() async {
        guard !saving else { return }
        let candidate = draftAnchor
        if let err = CalendarTimeAnchorEngine.validateAnchor(candidate, against: anchorStore.config.anchors) {
            validationError = err.localizedDescription
            return
        }
        saving = true
        defer { saving = false }
        if let err = await anchorStore.upsertAnchor(candidate, today: todayKey) {
            validationError = err.localizedDescription
            return
        }
        dismiss()
    }

    private func delete(id: String) async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        await anchorStore.deleteAnchor(id: id, today: todayKey)
        dismiss()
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
