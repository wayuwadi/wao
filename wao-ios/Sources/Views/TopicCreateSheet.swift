import SwiftUI

struct TopicCreateSheet: View {
    let parentRoomId: String?
    let parentRoomTitle: String?
    let sourceMessages: [Message]
    let attachments: [Attachment]
    let onCreated: (TopicDetailResponse) -> Void

    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss

    @State private var title = ""
    @State private var initialMessage = ""
    @State private var visibility: TopicVisibility
    @State private var bindOrca = false
    @State private var nodes: [OrcaNode] = []
    @State private var loadingNodes = false
    @State private var selectedNodeId = ""
    @State private var selectedBotId = ""
    @State private var manualBotName = ""
    @State private var triggerPolicy: TopicOrcaTriggerPolicy = .ownerOnly
    @State private var includeQuotes = true
    @State private var nonce = "ios_topic_" + String.requestID
    @State private var submitting = false
    @State private var error: String?

    init(
        parentRoomId: String? = nil,
        parentRoomTitle: String? = nil,
        sourceMessages: [Message] = [],
        attachments: [Attachment] = [],
        onCreated: @escaping (TopicDetailResponse) -> Void
    ) {
        self.parentRoomId = parentRoomId
        self.parentRoomTitle = parentRoomTitle
        self.sourceMessages = sourceMessages
        self.attachments = attachments
        self.onCreated = onCreated
        _visibility = State(initialValue: TopicVisibility.defaultVisibility(parentRoomId: parentRoomId))
    }

    private var sortedMessages: [Message] {
        var bySeq: [Int: Message] = [:]
        for msg in sourceMessages where !msg.recalled && msg.seq > 0 {
            bySeq[msg.seq] = msg
        }
        return bySeq.values.sorted { $0.seq < $1.seq }
    }

    private var autoTitleHint: String {
        for msg in sortedMessages {
            if let first = msg.body
                .split(whereSeparator: \.isNewline)
                .map({ String($0).trimmed })
                .first(where: { !$0.isEmpty }) {
                return String(first.prefix(36))
            }
        }
        return "留空则自动生成标题"
    }

    private var selectedNode: OrcaNode? {
        nodes.first { $0.deviceId == selectedNodeId }
    }

    private var availableBots: [OrcaNodeBot] {
        (selectedNode?.bots ?? []).filter { !$0.paused }
    }

    private var selectedBot: OrcaNodeBot? {
        availableBots.first { $0.id == selectedBotId }
    }

    private var hasParent: Bool {
        !(parentRoomId?.trimmed.isEmpty ?? true)
    }

    private var canSubmit: Bool {
        guard !submitting else { return false }
        if !hasParent && title.trimmed.isEmpty && initialMessage.trimmed.isEmpty {
            return false
        }
        if bindOrca {
            if !availableBots.isEmpty {
                return selectedBot != nil
            }
            return !manualBotName.trimmed.isEmpty
        }
        return true
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("话题信息") {
                    TextField(hasParent ? autoTitleHint : "输入话题标题（可选）", text: $title)
                        .accessibilityIdentifier("topicTitleField")
                    TextField(
                        hasParent ? "补充说明或追问（可选）" : "输入首条内容或讨论说明（可选）",
                        text: $initialMessage,
                        axis: .vertical
                    )
                    .lineLimit(2...5)
                    .accessibilityIdentifier("topicInitialMessageField")
                }

                if hasParent {
                    Section("可见范围") {
                        Picker("可见范围", selection: $visibility) {
                            ForEach(TopicVisibility.allCases, id: \.self) { option in
                                Text(option.label).tag(option)
                            }
                        }
                        .pickerStyle(.segmented)
                        .accessibilityIdentifier("topicVisibilityPicker")
                        Text(visibility == .shared
                             ? "原会话成员均可查看此话题与后续回复。"
                             : "仅你本人可见此话题，不会对原会话其他成员展示。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                } else {
                    Section {
                        HStack {
                            Label("可见范围", systemImage: "lock")
                            Spacer()
                            Text(TopicVisibility.private.label)
                                .foregroundStyle(.secondary)
                        }
                        Text("独立新建的话题默认仅自己可见。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }

                Section("关联 Orca Bot（可选）") {
                    Toggle("绑定 Orca Bot 自动跟进", isOn: $bindOrca)
                        .accessibilityIdentifier("topicBindOrcaToggle")

                    if bindOrca {
                        if loadingNodes {
                            HStack(spacing: 8) {
                                ProgressView().controlSize(.small)
                                Text("正在读取可用 Orca Bot…")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        } else if !availableBots.isEmpty {
                            if nodes.count > 1 {
                                Picker("执行节点", selection: $selectedNodeId) {
                                    ForEach(nodes) { node in
                                        Text("\(node.deviceLabel)（\(node.onlineState.label)）")
                                            .tag(node.deviceId)
                                    }
                                }
                            }
                            Picker("目标 Bot", selection: $selectedBotId) {
                                ForEach(availableBots) { bot in
                                    Text(bot.name).tag(bot.id)
                                }
                            }
                            .accessibilityIdentifier("topicBotPicker")
                        } else {
                            TextField("输入 Bot 名称（例如：WAO负责人）", text: $manualBotName)
                                .accessibilityIdentifier("topicManualBotNameField")
                            Text("未检测到在线 Mac 节点，可先填写 Bot 名称占位绑定。")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }

                        Picker("唤醒策略", selection: $triggerPolicy) {
                            ForEach(TopicOrcaTriggerPolicy.allCases, id: \.self) { policy in
                                Text(policy.label).tag(policy)
                            }
                        }
                        .accessibilityIdentifier("topicTriggerPolicyPicker")

                        Text("默认仅属主本人发言或手动点「同步给 Orca」时唤醒本机 Orca。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }

                if !sortedMessages.isEmpty {
                    Section("来源消息（\(sortedMessages.count) 条\(parentRoomTitle.map { " · \($0)" } ?? "")）") {
                        if sortedMessages.contains(where: { ($0.replySeq ?? 0) > 0 }) {
                            Toggle("包含引用上下文", isOn: $includeQuotes)
                        }
                        ForEach(sortedMessages) { msg in
                            VStack(alignment: .leading, spacing: 3) {
                                Text("[#\(msg.seq)] \(msg.author) · \(msg.createdAt.shortTime)")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                Text(msg.body.trimmed.isEmpty ? (msg.fileName ?? "（附件消息）") : msg.body)
                                    .font(.subheadline)
                                    .lineLimit(3)
                            }
                        }
                    }
                }

                if let error {
                    Section {
                        Text(error)
                            .font(.footnote)
                            .foregroundStyle(.red)
                    }
                }
            }
            .navigationTitle(hasParent ? "开启话题" : "新建话题")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                        .disabled(submitting)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(submitting ? "创建中…" : "创建") {
                        Task { await submit() }
                    }
                    .disabled(!canSubmit)
                    .accessibilityIdentifier("submitCreateTopic")
                }
            }
            .interactiveDismissDisabled(submitting)
            .onChange(of: selectedNodeId) { syncDefaultBot() }
            .task {
                await loadNodes()
            }
        }
        .presentationDetents([.large])
    }

    private func loadNodes() async {
        guard space.network.isOnline else { return }
        loadingNodes = true
        defer { loadingNodes = false }
        if let response = try? await space.loadOrcaNodes() {
            nodes = response.nodes
            let preferred = nodes.first { $0.onlineState == .online && $0.bots.contains(where: { !$0.paused }) }
                ?? nodes.first { !$0.bots.isEmpty }
                ?? nodes.first
            selectedNodeId = preferred?.deviceId ?? ""
            syncDefaultBot()
        }
    }

    private func syncDefaultBot() {
        let bots = availableBots
        let prefs = space.orcaPrefs()
        if let kept = bots.first(where: { $0.id == selectedBotId }) {
            selectedBotId = kept.id
        } else if let remembered = bots.first(where: { $0.id == prefs.botId }) {
            selectedBotId = remembered.id
        } else {
            selectedBotId = bots.first?.id ?? ""
        }
    }

    private func submit() async {
        guard canSubmit else { return }
        submitting = true
        error = nil
        defer { submitting = false }

        let botId: String? = bindOrca ? selectedBot?.id : nil
        let botName: String? = bindOrca ? (selectedBot?.name ?? manualBotName.trimmed) : nil
        let nodeId: String? = (bindOrca && selectedBot != nil && !selectedNodeId.isEmpty) ? selectedNodeId : nil
        let selectedAttKeys = attachments.filter(\.orcaSelectable).map(\.orcaKey)

        let request = TopicRequestBuilder.makeCreateRequest(
            nonce: nonce,
            title: title,
            parentRoomId: parentRoomId,
            sourceSeqs: sortedMessages.isEmpty ? nil : sortedMessages.map(\.seq),
            visibility: hasParent ? visibility : .private,
            initialMessage: initialMessage,
            orcaBotId: botId,
            orcaBotName: botName,
            orcaNodeId: nodeId,
            orcaAutoDispatch: bindOrca ? true : nil,
            orcaTriggerPolicy: bindOrca ? triggerPolicy : nil,
            includeQuotes: sortedMessages.isEmpty ? nil : includeQuotes,
            selectedAttachments: selectedAttKeys.isEmpty ? nil : selectedAttKeys
        )

        do {
            let detail = try await space.createTopic(request)
            onCreated(detail)
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
