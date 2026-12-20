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
            case .topic:
                if items.count == 1, let only = items.first {
                    let detail = (only.targetTitle?.trimmed).flatMap { $0.isEmpty ? nil : $0 }
                        ?? (only.meta?["label"]?.trimmed).flatMap { $0.isEmpty ? nil : $0 }
                    if let detail {
                        let clipped = detail.count > 12 ? String(detail.prefix(12)) + "…" : detail
                        return "话题 · \(clipped)"
                    }
                }
                base = "话题"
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
            case .topic:
                switch items.last?.targetStatus {
                case TopicStatus.resolved.rawValue: return .green
                case TopicStatus.needsUser.rawValue: return .orange
                default: return .wao
                }
            case .orca: return .teal
            case .unknown: return .secondary
            }
        }
    }

    private var groups: [Group] {
        let visible = items.filter(\.isVisible)
        let order: [ConversionKind] = [.todo, .task, .note, .topic, .orca]
        return order.compactMap { kind in
            let list = visible.filter { $0.kind == kind }
            return list.isEmpty ? nil : Group(kind: kind, items: list)
        }
    }

    var body: some View {
        let currentGroups = groups
        if !currentGroups.isEmpty {
            HStack(spacing: 6) {
                ForEach(currentGroups) { group in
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

    private func badgeLabel(_ group: Group) -> some View {
        Label(group.label, systemImage: group.icon)
            .font(.caption2.weight(.medium))
            .foregroundStyle(group.tint)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(group.tint.opacity(0.12), in: Capsule())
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
