import SwiftUI
#if os(iOS)

/// 群聊数字分身轻量查看与管理 Sheet（YAGNI 克制版，保持浅色锁定）。
struct GroupTwinsSheet: View {
    let roomId: String
    let roomTitle: String
    let initialBots: [ChatBotProfile]
    let people: [Inbox.Person]
    let onChanged: ([ChatBotProfile]) -> Void

    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss

    @State private var bots: [ChatBotProfile]
    @State private var loading = false
    @State private var error: String?
    @State private var editingBot: ChatBotProfile?
    @State private var showingAdd = false

    init(
        roomId: String,
        roomTitle: String,
        initialBots: [ChatBotProfile],
        people: [Inbox.Person],
        onChanged: @escaping ([ChatBotProfile]) -> Void
    ) {
        self.roomId = roomId
        self.roomTitle = roomTitle
        self.initialBots = initialBots
        self.people = people
        self.onChanged = onChanged
        _bots = State(initialValue: initialBots)
    }

    private var twins: [ChatBotProfile] {
        bots.filter(\.isOrcaTwin)
    }

    var body: some View {
        NavigationStack {
            List {
                if let error {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(.red)
                }

                Section {
                    Button {
                        showingAdd = true
                    } label: {
                        Label("添加我的 Orca 分身", systemImage: "plus.circle.fill")
                            .foregroundStyle(Color.wao)
                    }
                    .accessibilityIdentifier("groupTwinAddButton")
                }

                Section("本群数字分身（\(twins.count)）") {
                    if loading && twins.isEmpty {
                        ProgressView()
                    } else if twins.isEmpty {
                        Text("尚未添加数字分身。添加后可在群聊输入 @ 直接召唤。")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(twins) { bot in
                            Button {
                                editingBot = bot
                            } label: {
                                twinRow(bot)
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("groupTwinRow-\(bot.id)")
                        }
                    }
                }
            }
            .navigationTitle("群数字分身")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("完成") { dismiss() }
                }
            }
            .task { await reload() }
            .sheet(isPresented: $showingAdd) {
                AddGroupTwinSheet(
                    roomId: roomId,
                    existingOwnOrcaBotIds: Set(
                        twins.filter { $0.isOwned(by: space.me) }.compactMap(\.orcaBotId)
                    )
                ) {
                    Task { await reload() }
                }
                .preferredColorScheme(.light)
            }
            .sheet(item: $editingBot) { bot in
                GroupTwinDetailSheet(
                    roomId: roomId,
                    bot: bot,
                    people: people,
                    canManageGroup: space.canManageGroup(roomId)
                ) {
                    Task { await reload() }
                }
                .preferredColorScheme(.light)
            }
        }
        .presentationDetents([.medium, .large])
        .preferredColorScheme(.light)
    }

    private func twinRow(_ bot: ChatBotProfile) -> some View {
        let isOnline = !bot.paused && bot.online
        let tint: Color = bot.paused ? OrcaTwinPalette.offlineGray : Color.wao
        return HStack(spacing: 12) {
            ZStack {
                if bot.avatarVersion > 0 {
                    Avatar(name: bot.name, size: 36, source: bot.id, version: bot.avatarVersion, botRoom: roomId)
                        .saturation(bot.paused ? 0 : 1)
                } else {
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(tint.opacity(bot.paused ? 0.14 : 0.13))
                    Image(systemName: "sparkles")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(tint)
                }
            }
            .frame(width: 36, height: 36)
            .overlay(alignment: .bottomTrailing) {
                Circle()
                    .fill(isOnline ? OrcaTwinPalette.onlineGreen : OrcaTwinPalette.offlineGray)
                    .frame(width: 9, height: 9)
                    .overlay(Circle().stroke(Color.white, lineWidth: 1.5))
                    .offset(x: 2, y: 2)
            }

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(bot.name)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(OrcaTwinPalette.ink)
                        .lineLimit(1)
                    Text("分身")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(bot.paused ? OrcaTwinPalette.mutedInk : Color.wao)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .background(bot.paused ? OrcaTwinPalette.noticeBg : Color.wao.opacity(0.11), in: Capsule())
                    Text(bot.statusLabel)
                        .font(.caption2)
                        .foregroundStyle(
                            isOnline
                                ? Color(red: 22/255, green: 138/255, blue: 68/255)
                                : OrcaTwinPalette.mutedInk
                        )
                }
                Text("主人：\(bot.ownerName ?? bot.ownerMemberId ?? "成员") · \(bot.invokePolicy.label)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }

            Spacer()
            Image(systemName: "chevron.right")
                .font(.caption)
                .foregroundStyle(.tertiary)
        }
        .padding(.vertical, 2)
    }

    private func reload() async {
        guard space.network.isOnline else { return }
        loading = true
        defer { loading = false }
        do {
            let fetched = try await space.api.groupBots(roomId)
            bots = fetched
            space.storeBots(fetched, in: roomId)
            onChanged(fetched)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }
}

private struct GroupTwinDetailSheet: View {
    let roomId: String
    let bot: ChatBotProfile
    let people: [Inbox.Person]
    let canManageGroup: Bool
    let onSaved: () -> Void

    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss

    @State private var name: String
    @State private var paused: Bool
    @State private var policy: GroupBotInvokePolicy
    @State private var allowedIds: Set<String>
    @State private var busy = false
    @State private var error: String?
    @State private var confirmingAllMembers = false
    @State private var confirmingRemove = false

    private var isOwner: Bool { bot.isOwned(by: space.me) }
    private var canRemove: Bool { isOwner || canManageGroup }
    private var otherMembers: [Inbox.Person] {
        people.filter { $0.memberId != space.me }
    }

    init(
        roomId: String,
        bot: ChatBotProfile,
        people: [Inbox.Person],
        canManageGroup: Bool,
        onSaved: @escaping () -> Void
    ) {
        self.roomId = roomId
        self.bot = bot
        self.people = people
        self.canManageGroup = canManageGroup
        self.onSaved = onSaved
        _name = State(initialValue: bot.name)
        _paused = State(initialValue: bot.paused)
        _policy = State(initialValue: bot.invokePolicy)
        _allowedIds = State(initialValue: Set(bot.allowedMemberIds ?? []))
    }

    var body: some View {
        NavigationStack {
            Form {
                if let error {
                    Section {
                        Text(error).font(.footnote).foregroundStyle(.red)
                    }
                }

                if isOwner {
                    Section("基础设置") {
                        TextField("群内显示名称", text: $name)
                        Toggle("暂停本群响应", isOn: $paused)
                    }

                    Section("谁可以在本群 @ 唤醒") {
                        Picker("唤醒策略", selection: $policy) {
                            ForEach(GroupBotInvokePolicy.allCases, id: \.self) { option in
                                Text(option.shortLabel).tag(option)
                            }
                        }
                        Text(policy.description)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }

                    if policy == .whitelist {
                        Section("授权群友（主人默认可唤醒）") {
                            if otherMembers.isEmpty {
                                Text("本群暂无其他成员可勾选")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            } else {
                                ForEach(otherMembers, id: \.memberId) { person in
                                    Button {
                                        if allowedIds.contains(person.memberId) {
                                            allowedIds.remove(person.memberId)
                                        } else {
                                            allowedIds.insert(person.memberId)
                                        }
                                    } label: {
                                        HStack {
                                            Text(person.name).foregroundStyle(.primary)
                                            Spacer()
                                            Image(systemName: allowedIds.contains(person.memberId) ? "checkmark.circle.fill" : "circle")
                                                .foregroundStyle(allowedIds.contains(person.memberId) ? Color.wao : .secondary)
                                        }
                                    }
                                }
                            }
                        }
                    }
                } else {
                    Section("分身信息") {
                        LabeledContent("名称", value: bot.name)
                        LabeledContent("所属主人", value: bot.ownerName ?? bot.ownerMemberId ?? "群成员")
                        LabeledContent("状态", value: bot.statusLabel)
                        LabeledContent("唤醒策略", value: bot.invokePolicy.label)
                        Text("为保护主人本机节点与隐私安全，仅分身主人本人可修改白名单或暂停状态。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }

                if canRemove {
                    Section {
                        Button("从本群移出", role: .destructive) {
                            confirmingRemove = true
                        }
                        .disabled(busy)
                    }
                }
            }
            .navigationTitle(isOwner ? "管理我的分身" : "分身详情")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(isOwner ? "取消" : "关闭") { dismiss() }
                        .disabled(busy)
                }
                if isOwner {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("保存") {
                            if policy == .allMembers && bot.invokePolicy != .allMembers {
                                confirmingAllMembers = true
                            } else {
                                Task { await save() }
                            }
                        }
                        .disabled(busy || name.trimmed.isEmpty)
                    }
                }
            }
            .alert("确认对全群开放唤醒", isPresented: $confirmingAllMembers) {
                Button("确认开放") { Task { await save() } }
                Button("取消", role: .cancel) {}
            } message: {
                Text("开启后群内任意成员都可 @ 该分身并发起任务（回复仍受脱敏护栏保护）。")
            }
            .alert("移出数字分身", isPresented: $confirmingRemove) {
                Button("移出", role: .destructive) { Task { await remove() } }
                Button("取消", role: .cancel) {}
            } message: {
                Text("移出「\(bot.name)」后，群内将无法继续 @ 该分身，未完成的排队任务也会终止。")
            }
        }
        .preferredColorScheme(.light)
    }

    private func save() async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            let input = GroupBotUpsertRequest(
                name: name.trimmed,
                description: bot.description.isEmpty ? "Orca 数字分身 · 群内 @ 召唤" : bot.description,
                avatarColor: bot.avatarColor,
                botKind: .orcaTwin,
                orcaBotId: bot.orcaBotId,
                preferredNodeId: bot.preferredNodeId,
                invokePolicy: policy,
                allowedMemberIds: policy == .whitelist ? Array(allowedIds).sorted() : [],
                paused: paused
            )
            _ = try await space.api.updateGroupBot(roomId, botId: bot.id, input: input)
            onSaved()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func remove() async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            try await space.api.removeGroupBot(roomId, botId: bot.id)
            onSaved()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

private struct AddGroupTwinSheet: View {
    let roomId: String
    let existingOwnOrcaBotIds: Set<String>
    let onAdded: () -> Void

    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss

    @State private var loading = true
    @State private var loadError: String?
    @State private var aggregated: [OrcaAggregatedBot] = []
    @State private var selectedBotId = ""
    @State private var displayName = ""
    @State private var policy: GroupBotInvokePolicy = .ownerOnly
    @State private var busy = false
    @State private var submitError: String?
    @State private var confirmingAllMembers = false

    private var selectedEntry: OrcaAggregatedBot? {
        aggregated.first { $0.id == selectedBotId }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("选择本人已连接的 Orca 分身") {
                    if loading {
                        ProgressView("正在读取可用分身…")
                    } else if let loadError {
                        Text(loadError).font(.footnote).foregroundStyle(.red)
                    } else if aggregated.isEmpty {
                        Text("暂未检测到本人已连接的 Orca 分身，请先在 Mac 桌面端或运行 wao relay start 连接节点。")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(aggregated) { entry in
                            let alreadyAdded = existingOwnOrcaBotIds.contains(entry.id)
                            Button {
                                guard !alreadyAdded else { return }
                                selectedBotId = entry.id
                                displayName = entry.bot.name
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(entry.bot.name)
                                            .foregroundStyle(alreadyAdded ? .secondary : .primary)
                                        Text("节点：\(entry.preferredNode.deviceLabel) · \(alreadyAdded ? "已在本群" : entry.preferredNode.onlineState.label)")
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    if !alreadyAdded && selectedBotId == entry.id {
                                        Image(systemName: "checkmark.circle.fill")
                                            .foregroundStyle(Color.wao)
                                    }
                                }
                            }
                            .buttonStyle(.plain)
                            .disabled(alreadyAdded)
                        }
                    }
                }

                if !selectedBotId.isEmpty {
                    Section("群内配置") {
                        TextField("群内显示名称（@ 召唤名）", text: $displayName)
                        Picker("默认唤醒权限", selection: $policy) {
                            ForEach([GroupBotInvokePolicy.ownerOnly, .allMembers], id: \.self) { option in
                                Text(option.shortLabel).tag(option)
                            }
                        }
                        Text(policy.description)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }

                if let submitError {
                    Section {
                        Text(submitError).font(.footnote).foregroundStyle(.red)
                    }
                }
            }
            .navigationTitle("添加我的分身")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                        .disabled(busy)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("添加进群") {
                        if policy == .allMembers {
                            confirmingAllMembers = true
                        } else {
                            Task { await submit() }
                        }
                    }
                    .disabled(busy || selectedBotId.isEmpty || displayName.trimmed.isEmpty)
                }
            }
            .alert("确认对全群开放唤醒", isPresented: $confirmingAllMembers) {
                Button("确认开放并添加") { Task { await submit() } }
                Button("取消", role: .cancel) {}
            } message: {
                Text("开启后群内任意成员都可 @ 该分身并发起任务（回复仍受脱敏护栏保护）。")
            }
            .task { await loadNodes() }
        }
        .preferredColorScheme(.light)
    }

    private func loadNodes() async {
        loading = true
        defer { loading = false }
        do {
            let res = try await space.loadOrcaNodes()
            aggregated = OrcaHandoffFormatter.aggregateBots(from: res.nodes)
            if selectedBotId.isEmpty,
               let first = aggregated.first(where: { !existingOwnOrcaBotIds.contains($0.id) }) {
                selectedBotId = first.id
                displayName = first.bot.name
            }
            loadError = nil
        } catch {
            loadError = error.localizedDescription
        }
    }

    private func submit() async {
        guard let entry = selectedEntry else { return }
        busy = true
        submitError = nil
        defer { busy = false }
        do {
            let req = GroupBotUpsertRequest(
                name: displayName.trimmed,
                description: "Orca 数字分身 · 群内 @ 召唤",
                avatarColor: "#4358d6",
                botKind: .orcaTwin,
                orcaBotId: entry.id,
                preferredNodeId: entry.preferredNode.deviceId,
                invokePolicy: policy,
                allowedMemberIds: [],
                paused: false
            )
            _ = try await space.api.addGroupBot(roomId, input: req)
            onAdded()
            dismiss()
        } catch {
            submitError = error.localizedDescription
        }
    }
}
#endif
