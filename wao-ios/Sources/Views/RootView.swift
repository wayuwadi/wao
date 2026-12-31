import SwiftUI

struct RootView: View {
    @ObservedObject var session: SessionStore
    let profile: AuthSession
    @StateObject private var workspace: Workspace
    @Environment(\.scenePhase) private var phase
    @State private var tab = 0
    @State private var path: [Conversation] = []
    @State private var alerts = MessageAlerts()
    @State private var globalDirectMediaStage: DirectMediaStageLaunchRequest?
    @StateObject private var updates = PhoneUpdates()
    @AppStorage("autoCheckPhoneBuild") private var automatic = true
    @AppStorage("messageBanners") private var banners = true
    @AppStorage("directBannersOnly") private var directOnly = false
    @AppStorage("bannerHaptics") private var haptics = true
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

    private func openPendingChatJump() {
        guard !workspace.editingNote, let target = workspace.pendingChatJump else { return }
        workspace.banner = nil
        tab = 0
        if let chat = workspace.inbox.destination(target.roomId, me: workspace.me) {
            if path.last?.id != chat.id { path = [chat] }
        } else {
            Task {
                await workspace.refreshInbox()
                if let resolved = workspace.inbox.destination(target.roomId, me: workspace.me) {
                    if path.last?.id != resolved.id { path = [resolved] }
                }
            }
        }
    }

    private func receivedInbox() {
        guard phase == .active else { return }
        let inbox = workspace.inbox
        notifications.badge(inbox.badge)
        let next = alerts.update(inbox, me: workspace.me, visible: visible, directOnly: directOnly)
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
        _workspace = StateObject(wrappedValue: Workspace(profile: profile, api: session.api, network: session.network))
        #if DEBUG && targetEnvironment(simulator)
        if ProcessInfo.processInfo.arguments.contains("-openTabTodos") {
            _tab = State(initialValue: 3)
        }
        #endif
    }

    var body: some View {
        TabView(selection: $tab) {
            InboxView(path: $path)
                .tabItem { Label("消息", systemImage: "bubble.left.and.bubble.right.fill") }
                .badge(workspace.inbox.badge)
                .tag(0)
            NavigationStack { PhoneTodosView() }
                .tabItem { Label("待办", systemImage: "checklist") }.tag(3)
            NavigationStack { PhoneAgendaView() }
                .tabItem { Label("日程", systemImage: "calendar") }.tag(4)
            NavigationStack { NotesView() }
                .tabItem { Label("小记", systemImage: "note.text") }.tag(1)
            NavigationStack { PhoneSettings(member: profile.member) }
                .tabItem { Label("设置", systemImage: "gearshape.fill") }
                .badge(updates.offered == nil ? 0 : 1)
                .tag(2)
        }
        .overlay(alignment: .top) {
            if !workspace.editingNote {
                if globalDirectMediaStage == nil && workspace.activeDirectCallAlert != nil {
                    DirectMediaGlobalBannerOverlay { alert in
                        workspace.setActiveDirectMediaRoom(alert.roomId)
                        globalDirectMediaStage = DirectMediaStageLaunchRequest(
                            roomId: alert.roomId,
                            peerName: alert.peerName,
                            mode: alert.mode
                        )
                    }
                } else {
                    MessageAlertOverlay()
                }
            }
        }
        .fullScreenCover(item: $globalDirectMediaStage) { request in
            DirectMediaStageView(
                roomId: request.roomId,
                peerName: request.peerName,
                initialMode: request.mode,
                myMemberId: workspace.me,
                onDismiss: {
                    let dismissedRoom = request.roomId
                    globalDirectMediaStage = nil
                    workspace.setActiveDirectMediaRoom(nil)
                    Task { await workspace.refreshDirectMediaState(roomId: dismissedRoom) }
                }
            )
            .environmentObject(workspace)
        }
        .sensoryFeedback(.impact(weight: .medium), trigger: workspace.banner) { _, new in haptics && new != nil }
        .onChange(of: banners) { if !banners { workspace.banner = nil } }
        .onChange(of: directOnly) { workspace.banner = nil }
        .task(id: workspace.banner) {
            guard workspace.banner != nil else { return }
            do { try await Task.sleep(for: .seconds(5)); workspace.banner = nil } catch {}
        }
        .onAppear { workspace.updateVisibleChatRoom(visible) }
        .onChange(of: visible) {
            workspace.updateVisibleChatRoom(visible)
            if visible == workspace.banner?.room { workspace.banner = nil }
        }
        .onChange(of: workspace.notificationRoom) { openRequestedChat() }
        .onChange(of: workspace.pendingChatJump) { openPendingChatJump() }
        .onChange(of: workspace.pendingTodoJumpId) { _, todoId in
            guard todoId != nil else { return }
            tab = 3
            workspace.pendingTodoJumpId = nil
        }
        .onChange(of: workspace.editingNote) { openRequestedChat(); openPendingChatJump() }
        .onChange(of: workspace.inboxRevision) { receivedInbox() }
        .task(id: "\(phase == .active)-\(session.network.isOnline)") {
            if phase == .active {
                if session.network.isOnline {
                    await notifications.connect(workspace.api, profile: profile)
                    await session.revalidateIfNeeded()
                    await workspace.syncPendingOps()
                    await workspace.warmLocalCachesIfNeeded()
                }
            } else {
                workspace.banner = nil
                if notifications.registered { alerts = MessageAlerts() }
            }
        }
        .onChange(of: session.network.reconnectCount) {
            guard phase == .active, session.network.isOnline else { return }
            Task {
                await session.revalidateIfNeeded()
                await workspace.handleNetworkReconnect()
                await workspace.warmLocalCachesIfNeeded()
            }
        }
        .onChange(of: notifications.refresh) {
            if phase == .active && session.network.isOnline {
                Task {
                    await workspace.refreshInbox()
                    receivedInbox()
                }
            }
        }
        .environmentObject(workspace)
        .environmentObject(session)
        .environmentObject(updates)
        .task(id: automatic && phase == .active && session.network.isOnline) {
            guard automatic && phase == .active && session.network.isOnline else { updates.stop(); return }
            while !Task.isCancelled {
                updates.check()
                try? await Task.sleep(for: .seconds(90))
            }
        }
        .onDisappear { updates.stop() }
        .onChange(of: tab) {
            if tab == 0 && phase == .active && session.network.isOnline {
                Task { await workspace.refreshInbox() }
            }
        }
        .task(id: phase == .active && session.network.isOnline) {
            guard phase == .active && session.network.isOnline else { workspace.pauseInbox(); return }
            var unchangedRounds = 0
            while !Task.isCancelled {
                let changed = await workspace.refreshInboxCheckingChanges()
                unchangedRounds = changed ? 0 : unchangedRounds + 1
                let delay = PollingBackoff.inboxSeconds(unchangedRounds: unchangedRounds, onMessagesTab: tab == 0)
                try? await Task.sleep(for: .seconds(delay))
            }
        }
        .onChange(of: phase) { _, newPhase in
            switch newPhase {
            case .active:
                workspace.cancelPendingPresenceOffline()
            case .inactive:
                workspace.stopAllOutgoingTyping()
                workspace.scheduleInactivePresenceOffline()
            case .background:
                workspace.stopAllOutgoingTyping()
                workspace.reportBackgroundPresenceOffline()
            @unknown default:
                break
            }
        }
        .task(id: "\(phase == .active)-\(session.network.isOnline)-presence") {
            guard phase == .active && session.network.isOnline else { return }
            while !Task.isCancelled {
                await workspace.sendPresenceHeartbeat()
                try? await Task.sleep(for: .seconds(20))
            }
        }
        .task(id: "\(phase == .active)-\(session.network.isOnline)-events") {
            guard phase == .active && session.network.isOnline else { return }
            var backoff = 2.0
            while !Task.isCancelled {
                let started = Date()
                for await event in workspace.api.conversationEvents() {
                    if Task.isCancelled { break }
                    await workspace.handleConversationEvent(event)
                }
                if Date().timeIntervalSince(started) > 10 { backoff = 2.0 }
                try? await Task.sleep(for: .seconds(backoff))
                backoff = min(backoff * 1.5, 15.0)
            }
        }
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
