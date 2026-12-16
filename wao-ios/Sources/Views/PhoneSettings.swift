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
            Section {
                NavigationLink { PhoneVaultView() } label: { Label("密码本", systemImage: "key") }
                    .accessibilityIdentifier("phoneVault")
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
                    PhoneUpdateSettings()
                } label: {
                    LabeledContent("版本与更新") {
                        if let next = updates.offered {
                            Text("发现新版 " + next.version).foregroundStyle(Color.wao)
                        } else {
                            Text(updates.current?.version ?? "未知")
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
    }
}

enum PhoneAppearance: String, CaseIterable {
    case system = "跟随系统", light = "浅色", dark = "深色"

    var scheme: ColorScheme? {
        switch self {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }
}

private struct GeneralSettings: View {
    @AppStorage("phoneAppearance") private var appearance = PhoneAppearance.system
    @AppStorage("showInboxPreview") private var showPreview = true

    var body: some View {
        Form {
            Section("外观") {
                ForEach(PhoneAppearance.allCases, id: \.self) { option in
                    ChoiceRow(title: option.rawValue, selected: appearance == option) { appearance = option }
                }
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
