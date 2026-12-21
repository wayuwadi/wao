import SwiftUI
import UIKit

struct OrcaDispatchSheet: View {
    let roomId: String
    let roomTitle: String
    let isDirect: Bool
    let messages: [Message]
    let attachments: [Attachment]
    var quotedMessages: [Int: Message] = [:]
    let existingConversions: [MessageConversionItem]
    let onDispatched: (CreateOrcaDispatchResponse) -> Void
    var onTopicCreated: ((TopicDetailResponse) -> Void)? = nil

    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss

    @State private var loading = true
    @State private var loadError: String?
    @State private var loadErrorIsNotFound = false
    @State private var submitError: String?
    @State private var sending = false
    @State private var nodes: [OrcaNode] = []
    @State private var selectedNodeId = ""
    @State private var selectedBotId = ""
    @State private var suppressBotAutoNodeForBotId: String? = nil
    @State private var createTrackingTopic = true
    @State private var topicTitle = ""
    @State private var topicVisibility: TopicVisibility = .shared
    @State private var triggerPolicy: TopicOrcaTriggerPolicy = .ownerOnly
    @State private var mode: OrcaSendMode = .home
    @State private var instruction = ""
    @State private var includeQuotes = true
    @State private var selectedAttachmentKeys: Set<String> = []
    @State private var clientRequestId = "ios_" + String.requestID
    @State private var initialized = false
    @State private var orcaAppInstalled = false
    @State private var copiedRecently = false
    @State private var localFeedback: String?
    @State private var localBusy = false
    @State private var shareSession: ShareSession?
    @State private var thumbnailsByKey: [String: UIImage] = [:]

    private var sortedMessages: [Message] {
        var bySeq: [Int: Message] = [:]
        for msg in messages where !msg.recalled && msg.seq > 0 {
            if let existing = bySeq[msg.seq] {
                if msg.revision >= existing.revision { bySeq[msg.seq] = msg }
            } else {
                bySeq[msg.seq] = msg
            }
        }
        return bySeq.values.sorted { $0.seq < $1.seq }
    }

    private var hasQuotes: Bool {
        sortedMessages.contains { ($0.replySeq ?? 0) > 0 }
    }

    private var activeAttachments: [Attachment] {
        OrcaHandoffFormatter.collectAttachments(
            for: sortedMessages,
            attachments: attachments,
            quotedMessages: quotedMessages,
            includeQuotes: includeQuotes
        )
    }

    private var selectedImageAttachments: [Attachment] {
        activeAttachments.filter { $0.isImage && $0.orcaSelectable && selectedAttachmentKeys.contains($0.orcaKey) }
    }

    private var aggregatedBots: [OrcaAggregatedBot] {
        OrcaHandoffFormatter.aggregateBots(from: nodes)
    }

    private var selectedNode: OrcaNode? {
        nodes.first { $0.deviceId == selectedNodeId }
    }

    private var selectedAggregatedBot: OrcaAggregatedBot? {
        aggregatedBots.first { $0.id == selectedBotId }
    }

    private var selectedBot: OrcaNodeBot? {
        if let onNode = selectedNode?.bots.first(where: { $0.id == selectedBotId }) {
            return onNode
        }
        return selectedAggregatedBot?.bot
    }

    private var relayState: OrcaRelayState {
        let hostedBot = selectedNode?.bots.first(where: { $0.id == selectedBotId })
        return OrcaRelayState.evaluate(
            isOnline: space.network.isOnline,
            loading: loading,
            nodes: nodes,
            selectedNode: selectedNode,
            selectedBot: hostedBot,
            loadError: loadError,
            isNotFoundError: loadErrorIsNotFound
        )
    }

    private var sharedOrcaItems: [MessageConversionItem] {
        existingConversions.filter { $0.kind == .orca && $0.status != "revoked" }
    }

    private var canSubmit: Bool {
        guard relayState.canSubmitRemote, !sending, !sortedMessages.isEmpty else { return false }
        return instruction.trimmed.count <= 2000
    }

    private var localMarkdown: String {
        OrcaHandoffFormatter.buildMarkdown(
            roomId: roomId,
            roomTitle: roomTitle,
            isDirect: isDirect,
            messages: sortedMessages,
            attachments: activeAttachments,
            quotedMessages: quotedMessages,
            includeQuotes: includeQuotes,
            selectedAttachmentKeys: selectedAttachmentKeys,
            instruction: instruction
        )
    }

    private var localPrimaryLabel: String {
        if copiedRecently && !orcaAppInstalled {
            return "已复制打包内容"
        }
        return OrcaRelayState.localPrimaryActionTitle(orcaAppInstalled: orcaAppInstalled)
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

    private func syncBotForSelectedNode(_ node: OrcaNode?) {
        let list = node?.bots ?? []
        if list.contains(where: { $0.id == selectedBotId && !$0.paused }) {
            return
        }
        let prefs = space.orcaPrefs()
        let nextBotId: String
        if let remembered = list.first(where: { $0.id == prefs.botId && !$0.paused }) {
            nextBotId = remembered.id
        } else {
            nextBotId = list.first(where: { !$0.paused })?.id ?? ""
        }
        if nextBotId != selectedBotId {
            suppressBotAutoNodeForBotId = nextBotId
            selectedBotId = nextBotId
        }
    }

    private func statusTint(_ state: OrcaRelayState) -> Color {
        switch state {
        case .remoteReady: return .green
        case .remoteQueued: return .orange
        case .offline: return .orange
        case .serverUnsupported, .noNodes, .noAvailableBots: return .secondary
        case .loadFailed: return .red
        case .loading: return .secondary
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

    private var remoteStatusSection: some View {
        Section {
            switch relayState {
            case .loading:
                HStack(spacing: 10) {
                    ProgressView()
                    VStack(alignment: .leading, spacing: 2) {
                        Text(relayState.bannerTitle)
                            .font(.subheadline.weight(.medium))
                        Text(relayState.bannerDetail)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("orcaRelayStatusBanner")
            case .remoteReady, .remoteQueued:
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 8) {
                        Circle()
                            .fill(statusTint(relayState))
                            .frame(width: 8, height: 8)
                        Text(relayState.bannerTitle)
                            .font(.subheadline.weight(.medium))
                    }
                    Text(relayState.bannerDetail)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("orcaRelayStatusBanner")
            default:
                VStack(alignment: .leading, spacing: 8) {
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: relayState == .offline ? "wifi.slash" : "info.circle.fill")
                            .foregroundStyle(statusTint(relayState))
                            .padding(.top, 2)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(relayState.bannerTitle)
                                .font(.subheadline.weight(.medium))
                            Text(relayState.bannerDetail)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 4)
                        if relayState.canRetryDetect {
                            Button("重新检测") {
                                Task { await load() }
                            }
                            .font(.caption.weight(.semibold))
                            .buttonStyle(.borderless)
                            .disabled(!space.network.isOnline)
                            .accessibilityIdentifier("retryOrcaNodes")
                        }
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("orcaRelayStatusBanner")
            }
        }
    }

    @ViewBuilder
    private var localFallbackButtons: some View {
        Button {
            Task { await copyAndMaybeOpenOrca() }
        } label: {
            Label(localPrimaryLabel, systemImage: orcaAppInstalled ? "arrow.up.forward.app" : "doc.on.doc")
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.borderedProminent)
        .tint(Color.wao)
        .disabled(sortedMessages.isEmpty || localBusy)
        .accessibilityIdentifier("orcaLocalPrimaryAction")

        HStack(spacing: 10) {
            if orcaAppInstalled {
                Button {
                    copyPackagedTextOnly()
                } label: {
                    Label(copiedRecently ? "已复制" : "仅复制内容", systemImage: copiedRecently ? "checkmark" : "doc.on.doc")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .disabled(sortedMessages.isEmpty || localBusy)
                .accessibilityIdentifier("orcaCopyOnlyAction")
            }

            Button {
                Task { await openSystemShare() }
            } label: {
                Label(localBusy ? "准备中…" : "系统分享", systemImage: "square.and.arrow.up")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .disabled(sortedMessages.isEmpty || localBusy)
            .accessibilityIdentifier("orcaSystemShareAction")
        }

        if !selectedImageAttachments.isEmpty {
            Button {
                Task { await saveSelectedImagesToPhotos() }
            } label: {
                Label(
                    "保存图片到相册（\(selectedImageAttachments.count) 张）",
                    systemImage: "square.and.arrow.down"
                )
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .disabled(localBusy)
            .accessibilityIdentifier("orcaSaveImagesAction")
        }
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

                remoteStatusSection

                if relayState.isLocalFallbackPrimary {
                    Section("手机端快捷联动") {
                        VStack(spacing: 10) {
                            localFallbackButtons
                        }
                        .padding(.vertical, 2)
                        if let localFeedback {
                            Text(localFeedback)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .accessibilityIdentifier("orcaLocalFeedback")
                        }
                    }
                }

                if !nodes.isEmpty {
                    Section("投递设置") {
                        if aggregatedBots.isEmpty {
                            Text("当前执行节点暂无可用 Bot").foregroundStyle(.secondary)
                        } else {
                            Picker("目标 Bot", selection: $selectedBotId) {
                                ForEach(aggregatedBots) { entry in
                                    Text(OrcaHandoffFormatter.botOptionLabel(entry))
                                        .tag(entry.id)
                                }
                            }
                            .accessibilityIdentifier("orcaBotPicker")

                            if let bot = selectedBot, bot.paused {
                                Text("该 Bot 已暂停，请切换其他可用 Bot")
                                    .font(.caption)
                                    .foregroundStyle(.orange)
                            } else if let node = selectedNode, let bot = selectedBot {
                                Text(OrcaHandoffFormatter.botHostSummary(node: node, bot: bot))
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }

                        if nodes.count > 1 {
                            Picker("执行节点", selection: $selectedNodeId) {
                                ForEach(nodes) { item in
                                    Text(OrcaHandoffFormatter.nodeOptionLabel(item))
                                        .tag(item.deviceId)
                                }
                            }
                            .accessibilityIdentifier("orcaNodePicker")
                        } else if let onlyNode = selectedNode {
                            HStack(spacing: 8) {
                                Text("执行节点")
                                Spacer(minLength: 8)
                                Text("\(onlyNode.deviceLabel) · \(onlyNode.platformLabel) · \(onlyNode.onlineState.label)")
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                                    .multilineTextAlignment(.trailing)
                            }
                            .accessibilityIdentifier("orcaSingleNodeSummary")
                        }

                        Toggle(isOn: $createTrackingTopic) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("同时建立跟踪话题")
                                    .font(.subheadline.weight(.medium))
                                Text("支持 Bot 自动回写与持续追问")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .accessibilityIdentifier("orcaCreateTrackingTopicToggle")

                        if createTrackingTopic {
                            TextField("话题标题（可选，留空自动提取）", text: $topicTitle)
                                .accessibilityIdentifier("orcaTopicTitleField")
                            if !roomId.trimmed.isEmpty {
                                Picker("可见范围", selection: $topicVisibility) {
                                    ForEach(TopicVisibility.allCases, id: \.self) { option in
                                        Text(option.label).tag(option)
                                    }
                                }
                                .pickerStyle(.segmented)
                                .accessibilityIdentifier("orcaTopicVisibilityPicker")
                            }
                            Picker("唤醒策略", selection: $triggerPolicy) {
                                ForEach(TopicOrcaTriggerPolicy.allCases, id: \.self) { option in
                                    Text(option.label).tag(option)
                                }
                            }
                            .accessibilityIdentifier("orcaTopicTriggerPolicyPicker")
                        } else {
                            Picker("投递落点", selection: $mode) {
                                ForEach(OrcaSendMode.allCases, id: \.self) { option in
                                    Text(option.label).tag(option)
                                }
                            }
                            .pickerStyle(.segmented)
                        }
                    }
                }

                Section("补充指令（可选）") {
                    TextField("例如：先排查原因出方案，暂不改代码", text: $instruction, axis: .vertical)
                        .lineLimit(2...5)
                        .accessibilityIdentifier("orcaInstructionField")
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
                                    .lineLimit(4)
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
                            HStack(spacing: 10) {
                                Button {
                                    guard att.orcaSelectable else { return }
                                    if checked { selectedAttachmentKeys.remove(att.orcaKey) }
                                    else { selectedAttachmentKeys.insert(att.orcaKey) }
                                    resetRequestId()
                                } label: {
                                    HStack(spacing: 10) {
                                        Image(systemName: att.orcaSelectable ? (checked ? "checkmark.circle.fill" : "circle") : "nosign")
                                            .foregroundStyle(att.orcaSelectable ? (checked ? Color.wao : Color.secondary) : Color.secondary)
                                        if att.isImage {
                                            if let thumb = thumbnailsByKey[att.orcaKey] {
                                                Image(uiImage: thumb)
                                                    .resizable()
                                                    .scaledToFill()
                                                    .frame(width: 36, height: 36)
                                                    .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                                            } else {
                                                RoundedRectangle(cornerRadius: 6, style: .continuous)
                                                    .fill(Color.secondary.opacity(0.12))
                                                    .frame(width: 36, height: 36)
                                                    .overlay {
                                                        Image(systemName: "photo")
                                                            .font(.caption)
                                                            .foregroundStyle(.secondary)
                                                    }
                                            }
                                        }
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(att.fileName)
                                                .lineLimit(1)
                                                .foregroundStyle(att.orcaSelectable ? .primary : .secondary)
                                            if !att.orcaSelectable {
                                                Text("暂不支持直接附带音视频文件")
                                                    .font(.caption2)
                                                    .foregroundStyle(.secondary)
                                            }
                                        }
                                    }
                                }
                                .buttonStyle(.plain)
                                .disabled(!att.orcaSelectable)

                                Spacer(minLength: 4)

                                if att.isImage {
                                    Button("拷贝") {
                                        Task { await copySingleImage(att) }
                                    }
                                    .font(.caption.weight(.medium))
                                    .buttonStyle(.bordered)
                                    .controlSize(.small)
                                    .disabled(localBusy)
                                    .accessibilityLabel("拷贝 \(att.fileName)")
                                }
                            }
                        }
                    }
                }

                if relayState.canSubmitRemote {
                    Section("或改用手机本地 Orca") {
                        VStack(spacing: 10) {
                            localFallbackButtons
                        }
                        .padding(.vertical, 2)
                        if let localFeedback {
                            Text(localFeedback)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .accessibilityIdentifier("orcaLocalFeedback")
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
                if relayState.canSubmitRemote {
                    ToolbarItem(placement: .confirmationAction) {
                        let sendTitle = sending ? "提交中…" : (selectedNode?.onlineState == .online ? "发送" : "排队发送")
                        Button(sendTitle) {
                            Task { await submit() }
                        }
                        .disabled(!canSubmit)
                        .accessibilityIdentifier("submitOrcaDispatch")
                    }
                }
            }
            .sheet(item: $shareSession) { session in
                ActivityShareSheet(items: session.items)
                    .preferredColorScheme(.light)
            }
            .onChange(of: selectedNodeId) {
                syncBotForSelectedNode(selectedNode)
                resetRequestId()
            }
            .onChange(of: selectedBotId) {
                if suppressBotAutoNodeForBotId == selectedBotId {
                    suppressBotAutoNodeForBotId = nil
                } else if let entry = aggregatedBots.first(where: { $0.id == selectedBotId }),
                          selectedNodeId != entry.preferredNode.deviceId {
                    selectedNodeId = entry.preferredNode.deviceId
                }
                resetRequestId()
            }
            .onChange(of: createTrackingTopic) { resetRequestId() }
            .onChange(of: topicTitle) { resetRequestId() }
            .onChange(of: topicVisibility) { resetRequestId() }
            .onChange(of: triggerPolicy) { resetRequestId() }
            .onChange(of: mode) { resetRequestId() }
            .onChange(of: instruction) { resetRequestId() }
            .onChange(of: includeQuotes) { resetRequestId() }
            .task(id: copiedRecently) {
                guard copiedRecently else { return }
                do { try await Task.sleep(for: .milliseconds(2200)) } catch { return }
                copiedRecently = false
            }
            .task {
                if !initialized {
                    initialized = true
                    let prefs = space.orcaPrefs()
                    mode = prefs.mode
                    topicVisibility = TopicVisibility.defaultVisibility(parentRoomId: roomId)
                    triggerPolicy = .ownerOnly
                    includeQuotes = hasQuotes
                    orcaAppInstalled = ChatMessageClipboard.isOrcaAppInstalled
                    selectedAttachmentKeys = Set(activeAttachments.filter(\.orcaSelectable).map(\.orcaKey))
                }
                async let loadNodesTask: Void = load()
                async let loadThumbsTask: Void = loadThumbnails()
                _ = await (loadNodesTask, loadThumbsTask)
            }
        }
        .presentationDetents([.large])
    }

    private func loadThumbnails() async {
        let images = activeAttachments.filter(\.isImage)
        for att in images {
            guard !Task.isCancelled else { return }
            let previewKey = "received/\(roomId)/\(att.seq)/\(att.idx)"
            if let cached = space.thumbnails.cached(previewKey) {
                thumbnailsByKey[att.orcaKey] = cached
                continue
            }
            if let loaded = try? await space.thumbnails.load(previewKey, edge: 160, fetch: { [api = space.api, roomId] in
                try await api.file(roomId, attachment: att, preview: true)
            }) {
                thumbnailsByKey[att.orcaKey] = loaded
            }
        }
    }

    private func copyPackagedTextOnly() {
        let text = localMarkdown
        guard !text.isEmpty else { return }
        ChatMessageClipboard.copyText(text)
        copiedRecently = true
        let imgCount = selectedImageAttachments.count
        localFeedback = imgCount > 0
            ? "已复制打包文本。含 \(imgCount) 张图片，可先保存到相册再到 Orca 选图。"
            : "已复制打包内容，可直接粘贴到 Orca 对话框发送。"
    }

    private func copyAndMaybeOpenOrca() async {
        let text = localMarkdown
        guard !text.isEmpty else { return }
        ChatMessageClipboard.copyText(text)
        copiedRecently = true
        let imgCount = selectedImageAttachments.count
        if orcaAppInstalled {
            let opened = await ChatMessageClipboard.openOrcaApp()
            if opened {
                localFeedback = imgCount > 0
                    ? "文字已复制，含 \(imgCount) 张图片可先存相册再到 Orca 选图。"
                    : "已复制打包内容并打开 Orca，请直接粘贴发送。"
            } else {
                localFeedback = "已复制打包内容，但未能唤起 Orca，请手动切到 Orca 粘贴。"
            }
        } else {
            localFeedback = imgCount > 0
                ? "已复制打包文本。含 \(imgCount) 张图片，可先保存到相册或通过系统分享传给 Orca。"
                : "已复制打包内容，可直接粘贴到 Orca 对话框发送。"
        }
    }

    private func copySingleImage(_ att: Attachment) async {
        guard !localBusy else { return }
        localBusy = true
        defer { localBusy = false }
        do {
            let image = try await ChatMessageClipboard.loadOriginalImage(room: roomId, attachment: att, space: space)
            ChatMessageClipboard.copyImage(image)
            localFeedback = "已复制图片「\(att.fileName)」。"
        } catch {
            localFeedback = "复制图片失败：\(error.localizedDescription)"
        }
    }

    private func saveSelectedImagesToPhotos() async {
        let targets = selectedImageAttachments
        guard !targets.isEmpty, !localBusy else { return }
        localBusy = true
        defer { localBusy = false }
        do {
            var dataList: [Data] = []
            for att in targets {
                let data = try await ChatMessageClipboard.loadOriginalImageData(room: roomId, attachment: att, space: space)
                dataList.append(data)
            }
            try await ChatMessageClipboard.saveImageDataToPhotos(dataList)
            localFeedback = "已保存 \(dataList.count) 张图片到相册，可在 Orca 中通过相册选取。"
        } catch {
            localFeedback = "保存图片失败：\(error.localizedDescription)"
        }
    }

    private func openSystemShare() async {
        guard !localBusy else { return }
        localBusy = true
        defer { localBusy = false }
        var items: [Any] = []
        let text = localMarkdown
        if !text.isEmpty {
            items.append(text)
        }
        var failedCount = 0
        for att in selectedImageAttachments {
            if let image = try? await ChatMessageClipboard.loadOriginalImage(room: roomId, attachment: att, space: space) {
                items.append(image)
            } else {
                failedCount += 1
            }
        }
        guard !items.isEmpty else {
            localFeedback = "暂无可分享的内容。"
            return
        }
        if failedCount > 0 {
            localFeedback = "有 \(failedCount) 张图片暂未能读取，已准备其余内容供分享。"
        }
        shareSession = ShareSession(items: items)
    }

    private func load() async {
        guard space.network.isOnline else {
            loading = false
            loadError = "当前离线，联网后可读取执行节点。"
            loadErrorIsNotFound = false
            return
        }
        loading = true
        loadError = nil
        loadErrorIsNotFound = false
        defer { loading = false }
        do {
            let response = try await space.loadOrcaNodes()
            nodes = response.nodes
            let aggregated = OrcaHandoffFormatter.aggregateBots(from: nodes)
            let prefs = space.orcaPrefs()
            let currentNode = nodes.first { $0.deviceId == selectedNodeId }

            let nextBotId: String
            let nextNodeId: String
            if let kept = aggregated.first(where: { $0.id == selectedBotId && !$0.bot.paused }) {
                nextBotId = kept.id
                if let currentNode, currentNode.bots.contains(where: { $0.id == kept.id && !$0.paused }) {
                    nextNodeId = currentNode.deviceId
                } else {
                    nextNodeId = kept.preferredNode.deviceId
                }
            } else if let remembered = aggregated.first(where: { $0.id == prefs.botId && !$0.bot.paused }) {
                nextBotId = remembered.id
                nextNodeId = remembered.preferredNode.deviceId
            } else if let firstActive = aggregated.first(where: { !$0.bot.paused }) {
                nextBotId = firstActive.id
                nextNodeId = firstActive.preferredNode.deviceId
            } else {
                let target = currentNode ?? pickDefaultNode(from: nodes)
                nextNodeId = target?.deviceId ?? ""
                nextBotId = target?.bots.first?.id ?? ""
            }
            if nextBotId != selectedBotId {
                suppressBotAutoNodeForBotId = nextBotId
            }
            selectedNodeId = nextNodeId
            selectedBotId = nextBotId
        } catch {
            nodes = []
            loadErrorIsNotFound = error.isNotFoundError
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
        do {
            space.saveOrcaPrefs(botId: bot.id, mode: mode)
            if createTrackingTopic {
                let topicRequest = TopicRequestBuilder.makeFusedOrcaTopicRequest(
                    nonce: clientRequestId,
                    title: topicTitle,
                    roomId: roomId,
                    seqs: sortedMessages.map(\.seq),
                    visibility: roomId.trimmed.isEmpty ? .private : topicVisibility,
                    instruction: instruction,
                    botId: bot.id,
                    botName: bot.name,
                    targetNodeId: selectedNodeId.isEmpty ? nil : selectedNodeId,
                    triggerPolicy: triggerPolicy,
                    includeQuotes: includeQuotes,
                    selectedAttachments: selectedKeys
                )
                let detail = try await space.createTopic(topicRequest)
                if let onTopicCreated {
                    onTopicCreated(detail)
                } else if let dispatch = detail.dispatch {
                    onDispatched(CreateOrcaDispatchResponse(
                        dispatch: dispatch,
                        conversions: detail.conversions ?? []
                    ))
                }
            } else {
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
                let response = try await space.dispatchToOrca(req)
                onDispatched(response)
            }
            dismiss()
        } catch {
            submitError = error.localizedDescription
        }
    }
}
