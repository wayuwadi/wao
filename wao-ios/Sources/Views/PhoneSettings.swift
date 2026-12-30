import SwiftUI

struct PhoneSettings: View {
    let member: Member
    @EnvironmentObject private var session: SessionStore
    @EnvironmentObject private var updates: PhoneUpdates
    @AppStorage("messageBanners") private var banners = true
    @AppStorage("directBannersOnly") private var directOnly = false
    @EnvironmentObject private var space: Workspace
    @State private var confirmLogout = false

    var body: some View {
        Form {
            Section {
                HStack(spacing: 12) {
                    Avatar(name: member.name, size: 48, source: member.id,
                           version: space.inbox.people.first { $0.memberId == member.id }?.avatarVersion)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(member.name).font(.headline)
                        Text("当前账号").font(.subheadline).foregroundStyle(.secondary)
                    }
                }
            }
            AppIconPickerSection()
            Section {
                NavigationLink { PhoneVaultView() } label: { Label("密码本", systemImage: "key") }
                    .accessibilityIdentifier("phoneVault")
                NavigationLink { AiLookupView() } label: { Label("AI 解释与单词本", systemImage: "lightbulb") }
                    .accessibilityIdentifier("aiLookupAndWordbook")
                NavigationLink {
                    WeReadSettingsView()
                } label: {
                    LabeledContent {
                        Text(space.isWeReadBound ? "已连接" : "未连接")
                            .foregroundStyle(space.isWeReadBound ? WeReadPalette.upText : WeReadPalette.mutedInk)
                    } label: {
                        Label("微信读书", systemImage: "book.closed")
                    }
                }
                .accessibilityIdentifier("weReadSettings")
                NavigationLink {
                    AutoEvolveConsoleView()
                } label: {
                    LabeledContent {
                        AutoEvolveCompactStatusBadge(badge: space.autoEvolveCompactBadge)
                    } label: {
                        Label("✨ 自进化控制台", systemImage: "cpu")
                    }
                }
                .accessibilityIdentifier("autoEvolveConsoleEntry")
                NavigationLink("通用") { GeneralSettings() }
                    .accessibilityIdentifier("generalSettings")
                NavigationLink {
                    MessageNotificationSettings()
                } label: {
                    LabeledContent("通知", value: banners ? (directOnly ? "仅私聊横幅" : "全部横幅") : "横幅已关闭")
                }.accessibilityIdentifier("messageSettings")
            }
            Section {
                NavigationLink {
                    LocalSyncSettings()
                } label: {
                    LabeledContent("存储与同步") {
                        if !space.pendingSyncOps.isEmpty {
                            Text("\(space.pendingSyncOps.count) 项待同步").foregroundStyle(Color.orange)
                        } else if !space.network.isOnline {
                            Text("离线").foregroundStyle(.secondary)
                        } else {
                            Text("已同步").foregroundStyle(.secondary)
                        }
                    }
                }.accessibilityIdentifier("storageAndSync")
                NavigationLink {
                    PhoneUpdateSettings()
                } label: {
                    LabeledContent("版本与更新") {
                        if let next = updates.offered {
                            Text("发现新版 " + next.label)
                                .foregroundStyle(Color.wao)
                                .monospacedDigit()
                                .lineLimit(1)
                                .minimumScaleFactor(0.85)
                        } else {
                            Text(updates.currentVersionLabel)
                                .monospacedDigit()
                                .lineLimit(1)
                                .minimumScaleFactor(0.85)
                        }
                    }
                }.accessibilityIdentifier("showUpdates")
            }
            Section {
                Button(role: .destructive) { confirmLogout = true } label: {
                    Text("退出登录").frame(maxWidth: .infinity)
                }
                .alert("退出登录？", isPresented: $confirmLogout) {
                    Button("退出登录", role: .destructive) { Task { await session.logout() } }
                    Button("取消", role: .cancel) {}
                } message: {
                    Text("草稿将保留在本机，重新登录此账号后可继续编辑。")
                }
            }
        }
        .environment(\.defaultMinListRowHeight, 50)
        .listSectionSpacing(18)
        .contentMargins(.top, 16, for: .scrollContent)
        .navigationTitle("设置").navigationBarTitleDisplayMode(.inline)
        .task {
            await space.refreshWeReadBinding()
            await space.refreshAutoEvolveStatusQuietly()
        }
    }
}

enum PhoneAppearance: String, CaseIterable {
    case system = "跟随系统", light = "浅色", dark = "深色"

    var scheme: ColorScheme {
        .light
    }
}

private struct GeneralSettings: View {
    @AppStorage("showInboxPreview") private var showPreview = true

    var body: some View {
        Form {
            Section("外观") {
                LabeledContent("界面外观", value: "始终浅色")
            }
            Section {
                Toggle("会话列表显示消息预览", isOn: $showPreview)
            } footer: {
                Text("关闭后，消息列表会隐藏最近一条消息的内容，未读数仍会显示。")
            }
        }
        .navigationTitle("通用").navigationBarTitleDisplayMode(.inline)
    }
}

private struct MessageNotificationSettings: View {
    @EnvironmentObject private var notifications: PhoneNotifications
    @EnvironmentObject private var session: SessionStore
    @Environment(\.openURL) private var openURL
    @AppStorage("messageBanners") private var banners = true
    @AppStorage("directBannersOnly") private var directOnly = false
    @AppStorage("showBannerPreview") private var preview = false
    @AppStorage("bannerHaptics") private var haptics = true

    var body: some View {
        Form {
            Section {
                ChoiceRow(title: "全部新消息", selected: banners && !directOnly) {
                    directOnly = false
                    banners = true
                }
                ChoiceRow(title: "仅私聊消息", selected: banners && directOnly) {
                    directOnly = true
                    banners = true
                }
                ChoiceRow(title: "不显示横幅", selected: !banners) { banners = false }
            } header: {
                Text("WAO 打开时，以下消息显示横幅")
            } footer: {
                Text("正在查看的对话和已静音的会话不会弹出横幅。")
            }
            Section {
                Toggle("横幅显示内容预览", isOn: $preview).accessibilityIdentifier("bannerPreview")
                Toggle("收到横幅时振动", isOn: $haptics)
            } footer: {
                if banners {
                    HStack(spacing: 8) {
                        Image("Mark").resizable().frame(width: 20, height: 20).accessibilityHidden(true)
                        Text(preview ? "小雨：明天见" : "小雨：收到新消息").lineLimit(2)
                    }.accessibilityLabel(preview ? "横幅示例，小雨，明天见" : "横幅示例，小雨，收到新消息")
                }
            }.disabled(!banners)
            Section {
                Text(notifications.status).foregroundStyle(.secondary)
                if !notifications.denied {
                    Button("重新注册") {
                        if case .signedIn(let profile) = session.state {
                            Task { await notifications.connect(session.api, profile: profile) }
                        }
                    }
                }
                Button("打开系统通知设置") {
                    if let url = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(url) }
                }
            } header: { Text("锁屏与后台") }
              footer: { Text("锁屏通知不显示消息正文。声音、角标和锁屏提醒由 iPhone 系统设置控制。") }
        }
        .navigationTitle("通知").navigationBarTitleDisplayMode(.inline)
    }
}

private struct ChoiceRow: View {
    let title: String
    let selected: Bool
    let select: () -> Void

    var body: some View {
        Button(action: select) {
            HStack(spacing: 12) {
                Image(systemName: selected ? "largecircle.fill.circle" : "circle")
                    .font(.title3).foregroundStyle(selected ? Color.wao : .secondary)
                    .accessibilityHidden(true)
                Text(title).foregroundStyle(.primary)
                Spacer()
            }.frame(minHeight: 32).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct LocalSyncSettings: View {
    @EnvironmentObject private var space: Workspace
    @State private var cacheBytes: Int64 = 0
    @State private var clearing = false
    @State private var syncing = false
    @State private var notice: String?

    private var formattedCacheSize: String {
        ByteCountFormatter.string(fromByteCount: cacheBytes, countStyle: .file)
    }

    var body: some View {
        Form {
            Section("连接与同步") {
                LabeledContent("网络状态", value: space.network.isOnline ? "在线" : "离线")
                LabeledContent("待同步修改", value: "\(space.pendingSyncOps.count) 项")
                if let last = space.lastSyncedAt {
                    LabeledContent("最近同步") {
                        Text(last, style: .relative)
                    }
                }
                Button {
                    Task { await syncNow() }
                } label: {
                    HStack {
                        Text("立即同步全部")
                        Spacer()
                        if syncing || space.syncingLocal { ProgressView() }
                    }
                }
                .disabled(syncing || space.syncingLocal || !space.network.isOnline)
                .accessibilityIdentifier("syncAllNow")
            }

            if !space.pendingSyncOps.isEmpty {
                Section("待同步队列") {
                    ForEach(space.pendingSyncOps) { op in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack {
                                Text(op.displayKind)
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(Color.wao)
                                Text(op.displayTitle).lineLimit(1)
                                Spacer()
                                statusLabel(op.status)
                            }
                            if let msg = op.status.message, !msg.isEmpty {
                                Text(msg).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        .swipeActions {
                            Button("放弃", role: .destructive) {
                                space.discardPendingSyncOp(id: op.id)
                            }
                        }
                    }
                }
            }

            Section {
                LabeledContent("本机媒体缓存", value: formattedCacheSize)
                Button(role: .destructive) {
                    Task { await clearCache() }
                } label: {
                    HStack {
                        Text("清理媒体缓存")
                        Spacer()
                        if clearing { ProgressView() }
                    }
                }
                .disabled(clearing)
                .accessibilityIdentifier("clearMediaCache")
            } footer: {
                Text("缓存包含头像、聊天图片、小记配图与已播放语音（上限 120 MB）。清理不会删除草稿、待同步修改或消息转存标识。")
            }

            if let notice {
                Section {
                    Text(notice).font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
        .navigationTitle("存储与同步")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            cacheBytes = await space.mediaCache.totalBytes()
        }
    }

    @ViewBuilder private func statusLabel(_ status: PendingSyncOp.Status) -> some View {
        switch status {
        case .pending:
            Text("待上传").font(.caption2).foregroundStyle(.secondary)
        case .syncing:
            Text("同步中").font(.caption2).foregroundStyle(Color.wao)
        case .failed:
            Text("失败").font(.caption2).foregroundStyle(.red)
        case .conflict:
            Text("冲突").font(.caption2).foregroundStyle(.orange)
        }
    }

    private func syncNow() async {
        syncing = true
        defer { syncing = false }
        await space.syncAllNow()
        cacheBytes = await space.mediaCache.totalBytes()
        notice = space.pendingSyncOps.isEmpty ? "已全部同步" : "仍有 \(space.pendingSyncOps.count) 项待处理"
    }

    private func clearCache() async {
        clearing = true
        defer { clearing = false }
        do {
            try await space.clearMediaCache()
            cacheBytes = await space.mediaCache.totalBytes()
            notice = "媒体缓存已清理"
        } catch {
            notice = "清理失败，请稍后重试"
        }
    }
}
