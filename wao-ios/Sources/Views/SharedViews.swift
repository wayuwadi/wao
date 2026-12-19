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
    let conversion: MessageConversion
    let seq: Int

    var body: some View {
        if !conversion.isEmpty {
            HStack(spacing: 6) {
                if conversion.hasTodo {
                    Label("已转待办", systemImage: "checkmark.circle.fill")
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(Color.green)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Color.green.opacity(0.12), in: Capsule())
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("converted-todo-\(seq)")
                }
                if conversion.hasNote {
                    Label("已转小记", systemImage: "note.text")
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(Color.orange)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Color.orange.opacity(0.12), in: Capsule())
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("converted-note-\(seq)")
                }
            }
        }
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
