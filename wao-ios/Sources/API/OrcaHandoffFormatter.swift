import Foundation

struct OrcaAggregatedBot: Equatable, Identifiable {
    let bot: OrcaNodeBot
    let preferredNode: OrcaNode
    let hostNodes: [OrcaNode]
    var id: String { bot.id }
}

enum OrcaHandoffFormatter {
    static func platformLabel(_ platform: String) -> String {
        switch platform.trimmed.lowercased() {
        case "windows", "win32":
            return "Windows"
        case "macos", "darwin":
            return "macOS"
        case "linux":
            return "Linux"
        default:
            let clean = platform.trimmed
            return clean.isEmpty ? "未知平台" : clean
        }
    }

    static func nodeOnlinePriority(_ state: OrcaNodeOnlineState) -> Int {
        switch state {
        case .online: return 3
        case .sleepingOrStale: return 2
        case .offline: return 1
        }
    }

    static func aggregateBots(from nodes: [OrcaNode]) -> [OrcaAggregatedBot] {
        struct Candidate {
            let node: OrcaNode
            let bot: OrcaNodeBot
            let order: Int
        }

        func isBetter(_ lhs: Candidate, _ rhs: Candidate) -> Bool {
            if lhs.bot.paused != rhs.bot.paused {
                return !lhs.bot.paused
            }
            let lhsRank = nodeOnlinePriority(lhs.node.onlineState)
            let rhsRank = nodeOnlinePriority(rhs.node.onlineState)
            if lhsRank != rhsRank {
                return lhsRank > rhsRank
            }
            if lhs.node.lastSeenAt != rhs.node.lastSeenAt {
                return lhs.node.lastSeenAt > rhs.node.lastSeenAt
            }
            return lhs.order < rhs.order
        }

        var grouped: [String: (firstOrder: Int, candidates: [Candidate])] = [:]
        var seq = 0
        for node in nodes {
            for bot in node.bots {
                let cleanId = bot.id.trimmed
                guard !cleanId.isEmpty else { continue }
                let item = Candidate(node: node, bot: bot, order: seq)
                seq += 1
                if var existing = grouped[cleanId] {
                    if !existing.candidates.contains(where: { $0.node.deviceId == node.deviceId }) {
                        existing.candidates.append(item)
                        grouped[cleanId] = existing
                    }
                } else {
                    grouped[cleanId] = (firstOrder: item.order, candidates: [item])
                }
            }
        }

        var result: [(entry: OrcaAggregatedBot, order: Int)] = []
        for group in grouped.values {
            let sorted = group.candidates.sorted(by: isBetter)
            guard let best = sorted.first else { continue }
            result.append((
                entry: OrcaAggregatedBot(
                    bot: best.bot,
                    preferredNode: best.node,
                    hostNodes: sorted.map(\.node)
                ),
                order: group.firstOrder
            ))
        }

        result.sort { lhs, rhs in
            isBetter(
                Candidate(node: lhs.entry.preferredNode, bot: lhs.entry.bot, order: lhs.order),
                Candidate(node: rhs.entry.preferredNode, bot: rhs.entry.bot, order: rhs.order)
            )
        }
        return result.map(\.entry)
    }

    static func botOptionLabel(_ entry: OrcaAggregatedBot) -> String {
        let host = entry.preferredNode
        if entry.bot.paused {
            return "\(entry.bot.name)（已暂停 · \(host.deviceLabel)）"
        }
        return "\(entry.bot.name)（\(host.deviceLabel) · \(host.onlineState.label)）"
    }

    static func nodeOptionLabel(_ node: OrcaNode) -> String {
        "\(node.deviceLabel) · \(node.platformLabel)（\(node.onlineState.label)）"
    }

    static func botHostSummary(node: OrcaNode, bot: OrcaNodeBot) -> String {
        let base = "将由「\(node.deviceLabel)」（\(node.platformLabel) · \(node.onlineState.label)）执行"
        let specialty = bot.specialty.trimmed
        return specialty.isEmpty ? base : "\(base) · \(specialty)"
    }

    static func formatTimestamp(_ iso: String) -> String {
        let trimmed = iso.trimmed
        guard !trimmed.isEmpty else { return "" }
        return String(trimmed.replacingOccurrences(of: "T", with: " ").prefix(16))
    }

    private static func resolvedRoomTitle(_ roomTitle: String, isDirect: Bool) -> String {
        let clean = roomTitle.trimmed
        return clean.isEmpty ? (isDirect ? "私聊" : "群聊") : clean
    }

    static func collectAttachments(
        for messages: [Message],
        attachments: [Attachment],
        quotedMessages: [Int: Message] = [:],
        includeQuotes: Bool = true
    ) -> [Attachment] {
        var all: [Attachment] = []
        var seen = Set<String>()

        func appendUnique(_ att: Attachment) {
            let name = att.fileName.trimmed
            guard !name.isEmpty else { return }
            let key = "\(att.seq):\(att.idx)"
            guard seen.insert(key).inserted else { return }
            all.append(Attachment(seq: att.seq, idx: att.idx, fileName: name, mediaType: att.mediaType))
        }

        let activeMessages = messages.filter { !$0.recalled && $0.seq > 0 }
        let activeSeqs = Set(activeMessages.map(\.seq))
        let quoteSeqs: Set<Int> = includeQuotes
            ? Set(activeMessages.compactMap(\.replySeq).filter { $0 > 0 && !activeSeqs.contains($0) })
            : []

        for msg in activeMessages {
            if let fileName = msg.fileName?.trimmed, !fileName.isEmpty {
                appendUnique(Attachment(seq: msg.seq, idx: 0, fileName: fileName, mediaType: msg.mediaType))
            }
        }
        if includeQuotes {
            for seq in quoteSeqs.sorted() {
                guard let qMsg = quotedMessages[seq], !qMsg.recalled,
                      let fileName = qMsg.fileName?.trimmed, !fileName.isEmpty else { continue }
                appendUnique(Attachment(seq: qMsg.seq, idx: 0, fileName: fileName, mediaType: qMsg.mediaType))
            }
        }
        for att in attachments {
            if activeSeqs.contains(att.seq) || (includeQuotes && quoteSeqs.contains(att.seq)) {
                appendUnique(att)
            }
        }
        return all.sorted { ($0.seq, $0.idx) < ($1.seq, $1.idx) }
    }

    static func buildSubject(
        roomTitle: String,
        isDirect: Bool,
        messages: [Message],
        attachments: [Attachment]
    ) -> String {
        let valid = normalizeMessages(messages)
        for msg in valid {
            let firstLine = ChatRichMedia.cleanTitleLine(for: msg)
            if !firstLine.isEmpty {
                return String(firstLine.prefix(48))
            }
        }
        let title = resolvedRoomTitle(roomTitle, isDirect: isDirect)
        let activeSeqs = Set(valid.map(\.seq))
        let collected = collectAttachments(for: valid, attachments: attachments, includeQuotes: false)
        let hasImage = collected.contains { activeSeqs.contains($0.seq) && $0.isImage && $0.orcaSelectable }
        return hasImage ? "WAO 聊天截图需求（\(title)）" : "WAO 聊天需求（\(title)）"
    }

    static func buildMarkdown(
        roomId: String,
        roomTitle: String,
        isDirect: Bool,
        messages: [Message],
        attachments: [Attachment],
        quotedMessages: [Int: Message] = [:],
        includeQuotes: Bool = true,
        selectedAttachmentKeys: Set<String>? = nil,
        instruction: String? = nil
    ) -> String {
        let valid = normalizeMessages(messages)
        guard !valid.isEmpty else { return "" }

        let activeSeqs = Set(valid.map(\.seq))
        let title = resolvedRoomTitle(roomTitle, isDirect: isDirect)
        let allAttachments = collectAttachments(
            for: valid,
            attachments: attachments,
            quotedMessages: quotedMessages,
            includeQuotes: includeQuotes
        )

        var imageCounter = 0
        var fileCounter = 0
        var markerByKey: [String: String] = [:]
        var imageMarkersBySeq: [Int: [String]] = [:]
        var fileMarkersBySeq: [Int: [String]] = [:]
        var activeAttachmentsBySeq: [Int: [Attachment]] = [:]

        for att in allAttachments {
            let isQuote = !activeSeqs.contains(att.seq)
            if isQuote { continue }
            activeAttachmentsBySeq[att.seq, default: []].append(att)
            if let selectedAttachmentKeys, !selectedAttachmentKeys.contains(att.orcaKey) { continue }
            guard att.orcaSelectable else { continue }
            if att.isImage {
                imageCounter += 1
                let marker = "[图\(imageCounter)]"
                markerByKey[att.orcaKey] = marker
                imageMarkersBySeq[att.seq, default: []].append(marker)
            } else {
                fileCounter += 1
                let marker = "[文件\(fileCounter)] \(att.fileName)"
                markerByKey[att.orcaKey] = marker
                fileMarkersBySeq[att.seq, default: []].append(marker)
            }
        }

        let seqText = valid.map { String($0.seq) }.joined(separator: ", ")
        var lines: [String] = [
            "【来自 WAO 聊天需求转交】",
            "- 会话：\(title)（\(isDirect ? "私聊" : "群聊")，roomId: \(roomId)，seq: \(seqText)）"
        ]
        if valid.count == 1, let single = valid.first {
            let time = formatTimestamp(single.createdAt)
            let suffix = time.isEmpty ? "" : " · \(time)"
            lines.append("- 发送人：\(single.author)\(suffix)")
        }
        let trimmedInstruction = (instruction ?? "").trimmed
        if !trimmedInstruction.isEmpty {
            lines.append("- 补充指令：\(trimmedInstruction)")
        }

        lines.append("")
        lines.append("### 聊天原文")
        if valid.count == 1, let single = valid.first {
            let content = renderMessageBody(
                single,
                msgAttachments: activeAttachmentsBySeq[single.seq] ?? [],
                markerByKey: markerByKey,
                imageMarkers: imageMarkersBySeq[single.seq] ?? [],
                fileMarkers: fileMarkersBySeq[single.seq] ?? []
            )
            lines.append(content.isEmpty ? "（仅附件消息，请结合下方截图查看）" : content)
        } else {
            for msg in valid {
                let time = formatTimestamp(msg.createdAt)
                let suffix = time.isEmpty ? "" : " · \(time)"
                lines.append("[\(msg.seq)] \(msg.author)\(suffix)")
                let content = renderMessageBody(
                    msg,
                    msgAttachments: activeAttachmentsBySeq[msg.seq] ?? [],
                    markerByKey: markerByKey,
                    imageMarkers: imageMarkersBySeq[msg.seq] ?? [],
                    fileMarkers: fileMarkersBySeq[msg.seq] ?? []
                )
                lines.append(content.isEmpty ? "（仅附件消息）" : content)
                lines.append("")
            }
            if lines.last == "" {
                lines.removeLast()
            }
        }

        if includeQuotes {
            var quoteLines: [String] = []
            for msg in valid {
                guard let replySeq = msg.replySeq, replySeq > 0 else { continue }
                let quotedRow = quotedMessages[replySeq].flatMap { $0.recalled ? nil : $0 }
                let quotedAtts = quotedRow.map { q in
                    collectAttachments(for: [q], attachments: attachments, includeQuotes: false)
                } ?? attachments.filter { $0.seq == replySeq }
                let quoteFileName = quotedAtts.first?.fileName ?? msg.quoteFileName?.trimmed ?? ""
                let quoteHasImage = quotedAtts.contains(where: \.isImage) || isImageFileName(quoteFileName)
                let rawAuthor = (quotedRow?.author.trimmed).flatMap { $0.isEmpty ? nil : $0 }
                    ?? (msg.quoteAuthor?.trimmed).flatMap { $0.isEmpty ? nil : $0 }
                    ?? "原发送人"
                let quotedBody = quotedRow.map { row in
                    row.hasInlineAttachments ? ChatRichMedia.stripImagePlaceholders(row.body) : row.body.trimmed
                }
                let rawText = quotedBody.flatMap { $0.isEmpty ? nil : $0 }
                    ?? (msg.quote?.trimmed).flatMap { $0.isEmpty ? nil : $0 }
                    ?? (quoteHasImage ? "[引用图片]" : (quoteFileName.isEmpty ? "原消息" : quoteFileName))
                let imageSuffix = (quoteHasImage && rawText != "[引用图片]") ? " [引用图]" : ""
                quoteLines.append("> \(rawAuthor)：\(rawText)\(imageSuffix)")
            }
            if !quoteLines.isEmpty {
                lines.append("")
                lines.append("### 引用上下文")
                lines.append(contentsOf: quoteLines)
            }
        }

        return lines.joined(separator: "\n")
    }

    private static func normalizeMessages(_ messages: [Message]) -> [Message] {
        var bySeq: [Int: Message] = [:]
        for msg in messages where !msg.recalled && msg.seq > 0 {
            if let existing = bySeq[msg.seq] {
                if msg.revision >= existing.revision {
                    bySeq[msg.seq] = msg
                }
            } else {
                bySeq[msg.seq] = msg
            }
        }
        return bySeq.values.sorted { $0.seq < $1.seq }
    }

    private static func renderMessageBody(
        _ message: Message,
        msgAttachments: [Attachment],
        markerByKey: [String: String],
        imageMarkers: [String],
        fileMarkers: [String]
    ) -> String {
        if message.hasInlineAttachments {
            let segments = ChatRichMedia.buildExportSegments(message: message, files: msgAttachments)
            var parts: [String] = []
            for seg in segments {
                switch seg {
                case .text(let text):
                    let clean = text.trimmed
                    if !clean.isEmpty { parts.append(clean) }
                case .images(let items):
                    let markers = items.compactMap { markerByKey[$0.orcaKey] }
                    if !markers.isEmpty { parts.append(markers.joined(separator: " ")) }
                case .file(let att):
                    if let marker = markerByKey[att.orcaKey] {
                        parts.append(marker)
                    }
                }
            }
            return parts.joined(separator: "\n").trimmed
        }
        var parts: [String] = []
        let body = message.body.trimmed
        if !body.isEmpty {
            parts.append(body)
        }
        if !imageMarkers.isEmpty {
            parts.append(imageMarkers.joined(separator: " "))
        }
        for fileLine in fileMarkers {
            parts.append(fileLine)
        }
        return parts.joined(separator: "\n").trimmed
    }

    private static func isImageFileName(_ fileName: String) -> Bool {
        let ext = (fileName as NSString).pathExtension.lowercased()
        return ["png", "jpg", "jpeg", "gif", "webp"].contains(ext)
    }
}

enum OrcaRelayState: Equatable {
    case loading
    case serverUnsupported
    case offline
    case noNodes
    case loadFailed(String)
    case noAvailableBots(nodeLabel: String)
    case remoteQueued(node: OrcaNode)
    case remoteReady(node: OrcaNode)

    static func evaluate(
        isOnline: Bool,
        loading: Bool,
        nodes: [OrcaNode],
        selectedNode: OrcaNode?,
        selectedBot: OrcaNodeBot?,
        loadError: String?,
        isNotFoundError: Bool
    ) -> OrcaRelayState {
        if loading { return .loading }
        if !isOnline { return .offline }
        if isNotFoundError { return .serverUnsupported }
        if nodes.isEmpty {
            if let err = loadError?.trimmed, !err.isEmpty {
                return .loadFailed(err)
            }
            return .noNodes
        }
        guard let node = selectedNode, let bot = selectedBot, !bot.paused else {
            return .noAvailableBots(nodeLabel: selectedNode?.deviceLabel ?? "执行节点")
        }
        if node.onlineState == .online {
            return .remoteReady(node: node)
        }
        return .remoteQueued(node: node)
    }

    var canSubmitRemote: Bool {
        switch self {
        case .remoteReady, .remoteQueued: return true
        default: return false
        }
    }

    var isLocalFallbackPrimary: Bool {
        !canSubmitRemote
    }

    var canRetryDetect: Bool {
        switch self {
        case .serverUnsupported, .noNodes, .loadFailed, .noAvailableBots:
            return true
        default:
            return false
        }
    }

    var bannerTitle: String {
        switch self {
        case .loading:
            return "正在检测执行节点…"
        case .serverUnsupported:
            return "远程接力暂未在服务端启用"
        case .offline:
            return "当前离线，无法连接执行节点"
        case .noNodes:
            return "未检测到已注册的执行节点"
        case .loadFailed:
            return "读取执行节点失败"
        case .noAvailableBots(let nodeLabel):
            return "\(nodeLabel) 暂无可用 Bot"
        case .remoteQueued(let node):
            return node.onlineState == .sleepingOrStale
                ? "\(node.deviceLabel)（\(node.platformLabel)）· 可能休眠"
                : "\(node.deviceLabel)（\(node.platformLabel)）· 离线"
        case .remoteReady(let node):
            return "\(node.deviceLabel)（\(node.platformLabel)）· 在线"
        }
    }

    var bannerDetail: String {
        switch self {
        case .loading:
            return "无需等待，下方内容已可先编辑指令并一键复制到手机 Orca。"
        case .serverUnsupported:
            return "可直接一键复制打包内容，切换到手机 Orca 粘贴发送（图片可先存相册再到 Orca 选图）。"
        case .offline:
            return "联网后可远程派发到执行节点；现在也可直接复制打包内容或使用系统分享。"
        case .noNodes:
            return "请先在目标电脑打开 WAO 桌面端或运行 wao relay start；现在也可直接复制到手机 Orca。"
        case .loadFailed(let message):
            return "\(message)。可重试检测，或直接复制到手机 Orca。"
        case .noAvailableBots:
            return "请先在执行节点开启或恢复 Orca Bot；现在也可直接复制到手机 Orca。"
        case .remoteQueued(let node):
            return node.onlineState == .sleepingOrStale
                ? "提交后排队等待认领（12h 内有效），也可直接复制到手机 Orca。"
                : "提交后排队等待上线（12h 内有效），也可直接复制到手机 Orca。"
        case .remoteReady:
            return "预计数秒内自动启动。"
        }
    }

    static func localPrimaryActionTitle(orcaAppInstalled: Bool) -> String {
        orcaAppInstalled ? "复制并打开 Orca" : "一键复制打包内容"
    }
}
