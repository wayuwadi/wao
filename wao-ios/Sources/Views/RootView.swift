import SwiftUI

struct RootView: View {
    @ObservedObject var session: SessionStore
    let profile: AuthSession
    @StateObject private var workspace: Workspace
    @Environment(\.scenePhase) private var phase
    @State private var tab = 0
    @State private var path: [Conversation] = []
    @State private var alerts = MessageAlerts()
    @StateObject private var updates = PhoneUpdates()
    @AppStorage("autoCheckPhoneBuild") private var automatic = true
    @AppStorage("messageBanners") private var banners = true
    @EnvironmentObject private var notifications: PhoneNotifications
    private var visible: String? { tab == 0 ? path.last?.id : nil }

    private func openRequestedChat() {
        guard !workspace.editingNote, let room = workspace.notificationRoom else { return }
        workspace.notificationRoom = nil
        workspace.banner = nil
        guard let chat = workspace.inbox.destination(room, me: workspace.me) else { return }
        tab = 0
        if path.last?.id != chat.id { path = [chat] }
    }

    private func receivedInbox() {
        guard phase == .active else { return }
        let inbox = workspace.inbox
        notifications.badge(inbox.badge)
        let next = alerts.update(inbox, me: workspace.me, visible: visible)
        if notifications.pending != nil {
            let target = notifications.destination(in: inbox, me: workspace.me)
            notifications.pending = nil
            if let target { workspace.notificationRoom = target.id; return }
        }
        if let banner = workspace.banner, !inbox.rooms.contains(where: {
            $0.id == banner.room && !$0.muted && $0.latestUnreadSeq == banner.seq && $0.unread > 0
        }) { workspace.banner = nil }
        if let next, banners { workspace.banner = next }
    }

    init(session: SessionStore, profile: AuthSession) {
        self.session = session
        self.profile = profile
        _workspace = StateObject(wrappedValue: Workspace(profile: profile, api: session.api))
    }

    var body: some View {
        TabView(selection: $tab) {
            InboxView(path: $path)
                .tabItem { Label("消息", systemImage: "bubble.left.and.bubble.right.fill") }
                .badge(workspace.inbox.badge)
                .tag(0)
            NavigationStack { NotesView() }
                .tabItem { Label("小记", systemImage: "note.text") }.tag(1)
            NavigationStack { PhoneSettings(member: profile.member) }
                .tabItem { Label("设置", systemImage: "gearshape.fill") }
                .badge(updates.offered == nil ? 0 : 1)
                .tag(2)
        }
        .overlay(alignment: .top) {
            if !workspace.editingNote {
                VStack {
                    IncomingCall()
                    MessageAlertOverlay()
                }
            }
        }
        .sensoryFeedback(.impact(weight: .medium), trigger: workspace.banner) { _, new in new != nil }
        .task(id: workspace.banner) {
            guard workspace.banner != nil else { return }
            do { try await Task.sleep(for: .seconds(5)); workspace.banner = nil } catch {}
        }
        .onChange(of: visible) { if visible == workspace.banner?.room { workspace.banner = nil } }
        .onChange(of: workspace.notificationRoom) { openRequestedChat() }
        .onChange(of: workspace.editingNote) { openRequestedChat() }
        .onChange(of: workspace.inboxRevision) { receivedInbox() }
        .task(id: phase) {
            if phase == .active { await notifications.connect(workspace.api, profile: profile) }
            else {
                workspace.banner = nil
                if notifications.registered { alerts = MessageAlerts() }
            }
        }
        .onChange(of: notifications.refresh) {
            if phase == .active { Task { await workspace.refreshInbox() } }
        }
        .fullScreenCover(item: $workspace.call, onDismiss: {
            Task { await workspace.refreshInbox() }
        }) { CallView(request: $0) }
        .environmentObject(workspace)
        .environmentObject(session)
        .environmentObject(updates)
        .task(id: automatic && phase == .active) {
            guard automatic && phase == .active else { updates.stop(); return }
            while !Task.isCancelled {
                updates.check()
                try? await Task.sleep(for: .seconds(90))
            }
        }
        .onDisappear { updates.stop() }
        .task(id: phase == .active) {
            guard phase == .active else { workspace.pauseInbox(); return }
            while !Task.isCancelled {
                await workspace.refreshInbox()
                try? await Task.sleep(for: .seconds(4))
            }
        }
    }
}

private struct PhoneSettings: View {
    let member: Member
    @EnvironmentObject private var session: SessionStore
    @EnvironmentObject private var updates: PhoneUpdates
    @AppStorage("messageBanners") private var banners = true
    @State private var confirmLogout = false

    var body: some View {
        Form {
            Section {
                HStack(spacing: 12) {
                    Avatar(name: member.name, size: 40)
                    Text(member.name).font(.headline)
                }
            }
            Section {
                NavigationLink {
                    MessageNotificationSettings()
                } label: {
                    LabeledContent("消息提醒", value: banners ? "横幅已开启" : "横幅已关闭")
                }.accessibilityIdentifier("messageSettings")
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
        .contentMargins(.top, 16, for: .scrollContent)
        .navigationTitle("设置").navigationBarTitleDisplayMode(.inline)
    }
}

struct Avatar: View {
    let name: String
    var group = false
    var size: CGFloat = 46
    var source: String?
    var version: Int?
    var botRoom: String?
    @EnvironmentObject private var space: Workspace
    @State private var image: UIImage?
    private var key: String { "\(botRoom ?? "")-\(group)-\(version ?? 0)-\(source ?? "")" }
    var color: Color {
        let palette: [Color] = [.wao, .teal, .purple, .indigo, .blue, .orange]
        return palette[name.utf8.reduce(0) { ($0 + Int($1)) % palette.count }]
    }
    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.36).fill(color.opacity(0.14))
            if let image = space.avatars.cached(key) ?? image { Image(uiImage: image).resizable().scaledToFill() }
            else if group { Image(systemName: "person.2.fill") }
            else { Text(String(name.prefix(1))).fontWeight(.semibold) }
        }
        .font(.headline).foregroundStyle(color).frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: size * 0.36))
        .accessibilityHidden(true)
        .task(id: key) {
            guard let source, let version, version > 0 else { image = nil; return }
            let api = space.api
            for attempt in 0...1 {
                do {
                    if attempt == 1 { try await Task.sleep(for: .seconds(1)) }
                    let result = try await space.avatars.load(key, edge: 144) {
                        try await api.avatar(source, group: group, version: version, botRoom: botRoom)
                    }
                    if !Task.isCancelled { image = result }
                    return
                } catch is URLError where !Task.isCancelled { continue }
                catch { return }
            }
        }
    }
}

struct LoadProblem: View {
    let message: String
    let retry: () async -> Void
    var body: some View {
        HStack {
            Text(message).font(.footnote).foregroundStyle(.secondary)
            Spacer()
            Button("重试") { Task { await retry() } }
        }
    }
}
