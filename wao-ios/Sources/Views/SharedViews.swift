import SwiftUI

struct ErrorBanner: View {
    let message: String

    var body: some View {
        Label(message, systemImage: "exclamationmark.triangle.fill")
            .font(.caption)
            .foregroundStyle(.red)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.regularMaterial)
    }
}

struct SyncStatusBar: View {
    @EnvironmentObject private var space: Workspace

    private var conflictCount: Int {
        space.pendingSyncOps.filter { $0.status.isConflict }.count
    }
    private var failedCount: Int {
        space.pendingSyncOps.filter { if case .failed = $0.status { return true }; return false }.count
    }
    private var pendingCount: Int {
        space.pendingSyncOps.count
    }

    var body: some View {
        if !space.network.isOnline || pendingCount > 0 {
            HStack(spacing: 8) {
                if !space.network.isOnline {
                    Image(systemName: "wifi.slash").foregroundStyle(.orange)
                    Text(pendingCount > 0 ? "离线模式 · \(pendingCount) 项修改待同步" : "当前离线，已展示本机缓存")
                        .foregroundStyle(.secondary)
                } else if conflictCount > 0 {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                    Text("\(conflictCount) 项修改存在冲突，请在草稿或设置中处理")
                        .foregroundStyle(.orange)
                } else if space.syncingLocal {
                    ProgressView().controlSize(.small)
                    Text("正在同步 \(pendingCount) 项修改…").foregroundStyle(.secondary)
                } else if failedCount > 0 {
                    Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red)
                    Text("\(failedCount) 项修改同步失败").foregroundStyle(.red)
                } else {
                    Image(systemName: "arrow.triangle.2.circlepath").foregroundStyle(Color.wao)
                    Text("\(pendingCount) 项修改待同步").foregroundStyle(.secondary)
                }
                Spacer(minLength: 4)
                if space.network.isOnline && !space.syncingLocal && pendingCount > 0 && conflictCount < pendingCount {
                    Button("同步") {
                        Task { await space.syncPendingOps(forceRetryFailed: true) }
                    }
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Color.wao)
                }
            }
            .font(.caption)
            .padding(.horizontal, 14)
            .padding(.vertical, 7)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color(.secondarySystemBackground))
            .accessibilityIdentifier("syncStatusBar")
        }
    }
}

struct MessageConversionBadges: View {
    let items: [MessageConversionItem]
    let seq: Int
    var onSelect: (([MessageConversionItem]) -> Void)? = nil
    @EnvironmentObject private var space: Workspace

    private struct Group: Identifiable {
        let kind: ConversionKind
        let items: [MessageConversionItem]
        var id: String { kind.rawValue }
        var failed: Bool { kind == .orca && items.last?.status == "failed" }
        var icon: String {
            if failed { return "exclamationmark.triangle.fill" }
            switch kind {
            case .todo: return "checkmark.circle.fill"
            case .task: return "checklist"
            case .note: return "note.text"
            case .topic: return "number.circle.fill"
            case .orca: return "sparkles"
            case .unknown: return "circle"
            }
        }
        var label: String {
            let base: String
            switch kind {
            case .todo: base = "已转待办"
            case .task: base = "已转任务"
            case .note: base = "已转小记"
            case .topic: base = "话题"
            case .orca: base = failed ? "Orca 失败" : "Orca"
            case .unknown: base = ""
            }
            return items.count > 1 ? "\(base) ×\(items.count)" : base
        }
        var tint: Color {
            if failed { return .red }
            switch kind {
            case .todo: return .green
            case .task: return .wao
            case .note: return .orange
            case .topic: return .wao
            case .orca: return .teal
            case .unknown: return .secondary
            }
        }
    }

    private var topicItems: [MessageConversionItem] {
        items.filter { $0.isVisible && $0.kind == .topic }
    }

    private var badgeGroups: [Group] {
        let visible = items.filter { $0.isVisible && $0.kind != .topic }
        let order: [ConversionKind] = [.todo, .task, .note, .orca]
        return order.compactMap { kind in
            let list = visible.filter { $0.kind == kind }
            return list.isEmpty ? nil : Group(kind: kind, items: list)
        }
    }

    var body: some View {
        let topics = topicItems
        let groups = badgeGroups
        if !topics.isEmpty || !groups.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(topics) { item in
                    let cachedRoom = item.targetId.flatMap { space.room(id: $0) }
                    let summary = TopicInlineCardSummary(item: item, room: cachedRoom)
                    if let onSelect, item.accessible {
                        Button { onSelect([item]) } label: {
                            TopicInlineCard(summary: summary)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("converted-topic-\(seq)")
                    } else {
                        TopicInlineCard(summary: summary)
                            .accessibilityElement(children: .combine)
                            .accessibilityIdentifier("converted-topic-\(seq)")
                    }
                }
                if !groups.isEmpty {
                    HStack(spacing: 6) {
                        ForEach(groups) { group in
                            if let onSelect {
                                Button { onSelect(group.items) } label: {
                                    badgeLabel(group)
                                }
                                .buttonStyle(.plain)
                                .accessibilityIdentifier("converted-\(group.kind.rawValue)-\(seq)")
                            } else {
                                badgeLabel(group)
                                    .accessibilityElement(children: .combine)
                                    .accessibilityIdentifier("converted-\(group.kind.rawValue)-\(seq)")
                            }
                        }
                    }
                }
            }
        }
    }

    private func badgeLabel(_ group: Group) -> some View {
        Label(group.label, systemImage: group.icon)
            .font(.caption2.weight(.medium))
            .foregroundStyle(group.tint)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(group.tint.opacity(0.12), in: Capsule())
    }
}

struct TopicInlineCard: View {
    let summary: TopicInlineCardSummary

    private var statusTint: Color {
        switch summary.status {
        case .open: return .wao
        case .needsUser: return .orange
        case .resolved: return .green
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                ZStack {
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .fill(Color.wao.opacity(0.12))
                    Image(systemName: "text.bubble.fill")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(Color.wao)
                }
                .frame(width: 22, height: 22)

                Text(summary.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(FeishuSheetPalette.ink)
                    .lineLimit(1)

                if let bot = summary.botName {
                    HStack(spacing: 2) {
                        Image(systemName: "sparkles")
                            .font(.system(size: 9, weight: .semibold))
                        Text(bot)
                            .font(.caption2.weight(.medium))
                            .lineLimit(1)
                    }
                    .foregroundStyle(.teal)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Color.teal.opacity(0.10), in: Capsule())
                }

                Spacer(minLength: 4)

                if summary.showsStatusBadge {
                    Text(summary.status.label)
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(statusTint)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(statusTint.opacity(0.10), in: Capsule())
                }

                if summary.unread > 0 {
                    Text(summary.unread > 99 ? "99+" : "\(summary.unread)")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 5)
                        .frame(minWidth: 16, minHeight: 16)
                        .background(Color.wao, in: Capsule())
                }
            }

            if summary.accessible, let preview = summary.latestReplyPreview {
                Text(preview)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }

            HStack(spacing: 6) {
                Text(summary.replyCountText)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer(minLength: 4)
                if summary.accessible {
                    HStack(spacing: 2) {
                        Text("查看话题")
                        Image(systemName: "chevron.right")
                            .font(.system(size: 10, weight: .semibold))
                    }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(Color.wao)
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: 278, alignment: .leading)
        .background(Color.white, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(Color(red: 229/255, green: 230/255, blue: 235/255), lineWidth: 1)
        }
        .shadow(color: Color.black.opacity(0.035), radius: 4, y: 1)
    }
}

struct ConversionDetailSheet: View {
    let items: [MessageConversionItem]
    let onOpenNote: (String) -> Void
    let onOpenTask: (String) -> Void
    var onOpenTopic: ((String, String?) -> Void)? = nil
    var roomId: String? = nil
    var onCancelled: (() -> Void)? = nil
    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss
    @State private var dispatches: [OrcaDispatch] = []
    @State private var cancellingId: String?
    @State private var actionError: String?

    private func matchingDispatch(for item: MessageConversionItem) -> OrcaDispatch? {
        guard item.kind == .orca, item.mine else { return nil }
        let label = item.meta?["label"] ?? ""
        return dispatches.first { d in
            d.seqs.contains(item.seq) &&
                (item.status == "queued"
                    ? d.status == "queued"
                    : item.status == "failed"
                        ? (d.status == "failed" || d.status == "expired")
                        : d.status == item.status) &&
                (label.isEmpty || d.botName.contains(label) || label.contains(String(d.botName.prefix(8))))
        }
    }

    private func cancel(_ dispatch: OrcaDispatch) async {
        guard let roomId, cancellingId == nil else { return }
        cancellingId = dispatch.id
        actionError = nil
        defer { cancellingId = nil }
        do {
            _ = try await space.cancelOrcaDispatch(id: dispatch.id, in: roomId)
            onCancelled?()
            dismiss()
        } catch {
            actionError = error.localizedDescription
        }
    }

    private func summary(_ item: MessageConversionItem) -> String {
        switch item.kind {
        case .orca:
            let state: String
            switch item.status {
            case "queued": state = "已排队"
            case "running": state = "执行中"
            case "succeeded": state = "已完成"
            case "failed": state = "执行失败"
            default: state = item.status
            }
            let label = item.meta?["label"].map { " · \($0)" } ?? ""
            let code = (item.status == "failed" ? item.meta?["errorCode"] : nil).map { "（\($0)）" } ?? ""
            return "\(item.creatorName) 已转给 Orca：\(state)\(label)\(code)"
        case .note:
            if !item.accessible { return "由 \(item.creatorName) 转为私密小记 · 仅本人可见" }
            return "\(item.creatorName) 已转为小记\(item.targetTitle.map { "「\($0)」" } ?? "")"
        case .todo:
            if !item.accessible { return "由 \(item.creatorName) 转为个人待办 · 仅本人可见" }
            return "\(item.creatorName) 已转为个人待办\(item.targetTitle.map { "「\($0)」" } ?? "")\(item.targetStatus.map { " · \($0)" } ?? "")"
        case .task:
            if !item.accessible { return "由 \(item.creatorName) 转为项目任务 · 仅本人可见" }
            return "\(item.creatorName) 已转为项目任务\(item.targetTitle.map { "「\($0)」" } ?? "")\(item.targetStatus.map { " · \($0)" } ?? "")"
        case .topic:
            if !item.accessible { return "由 \(item.creatorName) 开启私密话题 · 仅参与者可见" }
            let title = item.targetTitle.map { "「\($0)」" } ?? ""
            let bot = item.meta?["label"].map { " · \($0)" } ?? ""
            let statusText = item.targetStatus.flatMap { TopicStatus(rawValue: $0)?.label }.map { "（\($0)）" } ?? ""
            return "\(item.creatorName) 开启了话题\(title)\(bot)\(statusText)"
        case .unknown:
            return "转存记录"
        }
    }

    var body: some View {
        NavigationStack {
            List {
                if let actionError {
                    Text(actionError)
                        .font(.footnote)
                        .foregroundStyle(.red)
                }
                ForEach(items) { item in
                    if item.kind != .orca, item.accessible, let targetId = item.targetId {
                        Button {
                            dismiss()
                            switch item.kind {
                            case .note: onOpenNote(targetId)
                            case .topic: onOpenTopic?(targetId, item.targetTitle)
                            default: onOpenTask(targetId)
                            }
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(summary(item)).foregroundStyle(.primary)
                                    if let time = item.createdAt?.shortTime {
                                        Text(time).font(.caption).foregroundStyle(.secondary)
                                    }
                                }
                                Spacer()
                                Image(systemName: "chevron.right").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    } else {
                        let matched = matchingDispatch(for: item)
                        VStack(alignment: .leading, spacing: 6) {
                            Text(summary(item)).foregroundStyle(.primary)
                            if let matched,
                               matched.status == "failed" || matched.status == "expired",
                               let detail = matched.errorMessage, !detail.isEmpty {
                                LinkableText(detail).font(.caption).foregroundStyle(.red)
                            }
                            HStack {
                                if let time = (item.kind == .orca ? item.updatedAt : item.createdAt)?.shortTime {
                                    Text(time).font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                if let matched, matched.status == "queued", roomId != nil {
                                    Button(role: .destructive) {
                                        Task { await cancel(matched) }
                                    } label: {
                                        if cancellingId == matched.id {
                                            ProgressView().controlSize(.small)
                                        } else {
                                            Text("取消排队").font(.caption.weight(.semibold))
                                        }
                                    }
                                    .buttonStyle(.bordered)
                                    .controlSize(.small)
                                    .disabled(cancellingId != nil || !space.network.isOnline)
                                    .accessibilityIdentifier("cancelOrcaDispatch-\(matched.id)")
                                }
                            }
                        }
                    }
                }
            }
            .task {
                guard let roomId, space.network.isOnline,
                      items.contains(where: { $0.kind == .orca && $0.mine && ($0.status == "queued" || $0.status == "failed") }) else {
                    return
                }
                if let list = try? await space.api.orcaDispatches(roomId: roomId, limit: 20) {
                    dispatches = list
                }
            }
            .navigationTitle("转存记录")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("关闭") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

struct StatusText: View {
    let value: String

    var body: some View {
        Text(displayValue)
            .font(.caption.bold())
            .foregroundStyle(color)
    }

    private var displayValue: String {
        switch value {
        case "queued": return "排队中"
        case "claimed": return "已领取"
        case "running": return "运行中"
        case "succeeded": return "已成功"
        case "failed": return "失败"
        case "cancelled": return "已取消"
        default: return value
        }
    }

    private var color: Color {
        switch value {
        case "succeeded", "正常": return .green
        case "failed", "待修复": return .red
        case "running", "claimed": return .blue
        default: return .secondary
        }
    }
}
