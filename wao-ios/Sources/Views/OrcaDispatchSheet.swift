import SwiftUI

struct OrcaDispatchSheet: View {
    let roomId: String
    let messages: [Message]
    let attachments: [Attachment]
    let existingConversions: [MessageConversionItem]
    let onDispatched: (CreateOrcaDispatchResponse) -> Void

    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss

    @State private var loading = true
    @State private var loadError: String?
    @State private var submitError: String?
    @State private var sending = false
    @State private var nodes: [OrcaNode] = []
    @State private var selectedNodeId = ""
    @State private var selectedBotId = ""
    @State private var mode: OrcaSendMode = .home
    @State private var instruction = ""
    @State private var includeQuotes = true
    @State private var selectedAttachmentKeys: Set<String> = []
    @State private var clientRequestId = "ios_" + String.requestID
    @State private var initialized = false

    private var sortedMessages: [Message] {
        messages.filter { !$0.recalled && $0.seq > 0 }.sorted { $0.seq < $1.seq }
    }

    private var hasQuotes: Bool {
        sortedMessages.contains { ($0.replySeq ?? 0) > 0 }
    }

    private var activeAttachments: [Attachment] {
        let activeSeqs = Set(sortedMessages.map(\.seq))
        let quoteSeqs = Set(sortedMessages.compactMap(\.replySeq).filter { $0 > 0 })
        return attachments
            .filter { activeSeqs.contains($0.seq) || (includeQuotes && quoteSeqs.contains($0.seq)) }
            .sorted { ($0.seq, $0.idx) < ($1.seq, $1.idx) }
    }

    private var selectedNode: OrcaNode? {
        nodes.first { $0.deviceId == selectedNodeId }
    }

    private var bots: [OrcaNodeBot] {
        selectedNode?.bots ?? []
    }

    private var selectedBot: OrcaNodeBot? {
        bots.first { $0.id == selectedBotId }
    }

    private var sharedOrcaItems: [MessageConversionItem] {
        existingConversions.filter { $0.kind == .orca && $0.status != "revoked" }
    }

    private var canSubmit: Bool {
        guard space.network.isOnline, !loading, !sending, !sortedMessages.isEmpty else { return false }
        guard selectedNode != nil, let bot = selectedBot, !bot.paused else { return false }
        return instruction.trimmed.count <= 2000
    }

    private func resetRequestId() {
        clientRequestId = "ios_" + String.requestID
    }

    private func pickDefaultNode(from list: [OrcaNode]) -> OrcaNode? {
        list.first { $0.onlineState == .online && $0.bots.contains(where: { !$0.paused }) }
            ?? list.first { $0.onlineState == .online }
            ?? list.first { $0.onlineState == .sleepingOrStale }
            ?? list.first { $0.onlineState == .offline }
            ?? list.first
    }

    private func syncDefaultBot(for node: OrcaNode?) {
        let list = node?.bots ?? []
        let prefs = space.orcaPrefs()
        if let kept = list.first(where: { $0.id == selectedBotId && !$0.paused }) {
            selectedBotId = kept.id
        } else if let remembered = list.first(where: { $0.id == prefs.botId && !$0.paused }) {
            selectedBotId = remembered.id
        } else {
            selectedBotId = list.first(where: { !$0.paused })?.id ?? ""
        }
    }

    private func statusTint(_ state: OrcaNodeOnlineState) -> Color {
        switch state {
        case .online: return .green
        case .sleepingOrStale: return .orange
        case .offline: return .secondary
        }
    }

    private func statusBannerText(_ node: OrcaNode) -> String {
        switch node.onlineState {
        case .online:
            return "\(node.deviceLabel) · 在线（预计数秒内启动）"
        case .sleepingOrStale:
            return "\(node.deviceLabel) · 可能休眠（排队等待认领，12h 内有效）"
        case .offline:
            return "\(node.deviceLabel) · 离线（提交后排队等待上线，12h 内有效）"
        }
    }

    private func duplicateNoticeText() -> String {
        guard let latest = sharedOrcaItems.last else { return "" }
        let state: String
        switch latest.status {
        case "queued": state = "已排队"
        case "running": state = "执行中"
        case "succeeded": state = "已完成"
        case "failed": state = "执行失败"
        default: state = latest.status
        }
        let label = latest.meta?["label"].map { "「\($0)」" } ?? "Orca"
        if sharedOrcaItems.count == 1 {
            return "\(latest.creatorName) 已转给 \(label)（\(state)），仍可再次发送。"
        }
        return "所选消息已有 \(sharedOrcaItems.count) 条 Orca 记录（最新：\(state)），仍可再次发送。"
    }

    var body: some View {
        NavigationStack {
            Form {
                if !sharedOrcaItems.isEmpty {
                    Section {
                        Label(duplicateNoticeText(), systemImage: "clock.arrow.circlepath")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }

                if !space.network.isOnline {
                    Section {
                        Label("当前离线 · 远程派发需要联网，避免重复提交", systemImage: "wifi.slash")
                            .font(.footnote)
                            .foregroundStyle(.orange)
                    }
                }

                if loading {
                    Section {
                        HStack(spacing: 8) {
                            ProgressView()
                            Text("正在查询家中 Mac 节点…").foregroundStyle(.secondary)
                        }
                    }
                } else if nodes.isEmpty {
                    Section {
                        VStack(alignment: .leading, spacing: 8) {
                            Text(loadError ?? "尚未检测到已登录的家中 Mac 节点，请先在家中 Mac 打开 WAO 并运行 Orca。")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                            Button("重新检测") {
                                Task { await load() }
                            }
                            .disabled(!space.network.isOnline)
                        }
                    }
                } else {
                    if let node = selectedNode {
                        Section {
                            HStack(spacing: 8) {
                                Circle()
                                    .fill(statusTint(node.onlineState))
                                    .frame(width: 8, height: 8)
                                Text(statusBannerText(node))
                                    .font(.footnote)
                                    .foregroundStyle(.primary)
                            }
                            if nodes.count > 1 {
                                Picker("执行节点", selection: $selectedNodeId) {
                                    ForEach(nodes) { item in
                                        Text("\(item.deviceLabel)（\(item.onlineState.label)）").tag(item.deviceId)
                                    }
                                }
                            }
                        }
                    }

                    Section("投递设置") {
                        if bots.isEmpty {
                            Text("该节点暂无可用 Bot").foregroundStyle(.secondary)
                        } else {
                            Picker("目标 Bot", selection: $selectedBotId) {
                                ForEach(bots) { bot in
                                    Text(bot.paused ? "\(bot.name)（已暂停）" : bot.name)
                                        .tag(bot.id)
                                }
                            }
                            if let bot = selectedBot, bot.paused {
                                Text("该 Bot 已暂停，请切换其他可用 Bot")
                                    .font(.caption)
                                    .foregroundStyle(.orange)
                            } else if let specialty = selectedBot?.specialty, !specialty.isEmpty {
                                Text(specialty)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }

                        Picker("投递落点", selection: $mode) {
                            ForEach(OrcaSendMode.allCases, id: \.self) { option in
                                Text(option.label).tag(option)
                            }
                        }
                        .pickerStyle(.segmented)
                    }

                    Section("补充指令（可选）") {
                        TextField("例如：先排查原因出方案，暂不改代码", text: $instruction, axis: .vertical)
                            .lineLimit(2...5)
                        if instruction.trimmed.count > 2000 {
                            Text("补充指令最多 2000 字")
                                .font(.caption)
                                .foregroundStyle(.red)
                        }
                    }

                    Section("打包内容（\(sortedMessages.count) 条消息 · 按时间正序）") {
                        if hasQuotes {
                            Toggle("包含引用上下文", isOn: $includeQuotes)
                        }
                        ForEach(sortedMessages) { msg in
                            VStack(alignment: .leading, spacing: 3) {
                                Text("[#\(msg.seq)] \(msg.author) · \(msg.createdAt.shortTime)")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                if !msg.body.trimmed.isEmpty {
                                    LinkableText(msg.body)
                                        .font(.subheadline)
                                        .lineLimit(3)
                                } else {
                                    Text(msg.fileName ?? "（仅附件消息）")
                                        .font(.subheadline)
                                        .lineLimit(3)
                                }
                            }
                        }
                    }

                    if !activeAttachments.isEmpty {
                        Section("附件（轻点勾选/排除，音视频禁用）") {
                            ForEach(activeAttachments) { att in
                                let checked = selectedAttachmentKeys.contains(att.orcaKey)
                                Button {
                                    guard att.orcaSelectable else { return }
                                    if checked { selectedAttachmentKeys.remove(att.orcaKey) }
                                    else { selectedAttachmentKeys.insert(att.orcaKey) }
                                    resetRequestId()
                                } label: {
                                    HStack {
                                        Image(systemName: att.orcaSelectable ? (checked ? "checkmark.circle.fill" : "circle") : "nosign")
                                            .foregroundStyle(att.orcaSelectable ? (checked ? Color.wao : Color.secondary) : Color.secondary)
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(att.fileName).foregroundStyle(att.orcaSelectable ? .primary : .secondary)
                                            if !att.orcaSelectable {
                                                Text("暂不支持直接附带音视频文件")
                                                    .font(.caption2)
                                                    .foregroundStyle(.secondary)
                                            }
                                        }
                                    }
                                }
                                .disabled(!att.orcaSelectable)
                            }
                        }
                    }
                }

                if let submitError {
                    Section {
                        Text(submitError)
                            .font(.footnote)
                            .foregroundStyle(.red)
                    }
                }
            }
            .navigationTitle("转到 Orca")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                        .disabled(sending)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(sending ? "提交中…" : "发送") {
                        Task { await submit() }
                    }
                    .disabled(!canSubmit)
                    .accessibilityIdentifier("submitOrcaDispatch")
                }
            }
            .onChange(of: selectedNodeId) {
                syncDefaultBot(for: selectedNode)
                resetRequestId()
            }
            .onChange(of: selectedBotId) { resetRequestId() }
            .onChange(of: mode) { resetRequestId() }
            .onChange(of: instruction) { resetRequestId() }
            .onChange(of: includeQuotes) { resetRequestId() }
            .task {
                if !initialized {
                    initialized = true
                    let prefs = space.orcaPrefs()
                    mode = prefs.mode
                    includeQuotes = hasQuotes
                    selectedAttachmentKeys = Set(activeAttachments.filter(\.orcaSelectable).map(\.orcaKey))
                }
                await load()
            }
        }
        .presentationDetents([.large])
    }

    private func load() async {
        guard space.network.isOnline else {
            loading = false
            loadError = "当前离线，联网后可读取家中 Mac 节点。"
            return
        }
        loading = true
        loadError = nil
        defer { loading = false }
        do {
            let response = try await space.loadOrcaNodes()
            nodes = response.nodes
            let target = nodes.first { $0.deviceId == selectedNodeId } ?? pickDefaultNode(from: nodes)
            selectedNodeId = target?.deviceId ?? ""
            syncDefaultBot(for: target)
        } catch {
            nodes = []
            loadError = error.localizedDescription
        }
    }

    private func submit() async {
        guard canSubmit, let bot = selectedBot else { return }
        sending = true
        submitError = nil
        defer { sending = false }
        let selectedKeys = activeAttachments
            .filter { $0.orcaSelectable && selectedAttachmentKeys.contains($0.orcaKey) }
            .map(\.orcaKey)
        let req = CreateOrcaDispatchRequest(
            clientRequestId: clientRequestId,
            targetNodeId: selectedNodeId.isEmpty ? nil : selectedNodeId,
            botId: bot.id,
            botName: bot.name,
            mode: mode.rawValue,
            roomId: roomId,
            seqs: sortedMessages.map(\.seq),
            includeQuotes: includeQuotes,
            selectedAttachments: selectedKeys,
            instruction: instruction.trimmed.isEmpty ? nil : instruction.trimmed
        )
        do {
            space.saveOrcaPrefs(botId: bot.id, mode: mode)
            let response = try await space.dispatchToOrca(req)
            onDispatched(response)
            dismiss()
        } catch {
            submitError = error.localizedDescription
        }
    }
}
