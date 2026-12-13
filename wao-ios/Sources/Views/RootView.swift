import SwiftUI

struct RootView: View {
    @ObservedObject var session: SessionStore
    let profile: AuthSession
    @StateObject private var workspace: Workspace
    @Environment(\.scenePhase) private var phase
    @State private var tab = 0
    @StateObject private var updates = PhoneUpdates()
    @AppStorage("autoCheckPhoneBuild") private var automatic = true

    init(session: SessionStore, profile: AuthSession) {
        self.session = session
        self.profile = profile
        _workspace = StateObject(wrappedValue: Workspace(profile: profile, api: session.api))
    }

    var body: some View {
        TabView(selection: $tab) {
            InboxView()
                .tabItem { Label("消息", systemImage: "bubble.left.and.bubble.right.fill") }
                .badge(workspace.inbox.rooms.filter { !$0.muted }.reduce(0) { $0 + $1.unread })
                .tag(0)
            NavigationStack { NotesView() }
                .tabItem { Label("小记", systemImage: "note.text") }.tag(1)
        }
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
        .task(id: phase) {
            guard phase == .active else { return }
            while !Task.isCancelled {
                await workspace.refreshInbox()
                try? await Task.sleep(for: .seconds(8))
            }
        }
    }
}

struct AccountMenu: View {
    @EnvironmentObject var session: SessionStore
    @State private var confirm = false
    @State private var versionSheet = false
    @EnvironmentObject private var updates: PhoneUpdates
    var body: some View {
        if case .signedIn(let profile) = session.state {
            Menu {
                Text(profile.member.name)
                Button { versionSheet = true } label: {
                    Label(updates.offered.map { "发现新版 " + $0.version } ?? "版本与更新", systemImage: "arrow.up.circle")
                }.accessibilityIdentifier("showUpdates")
                Button("退出登录", role: .destructive) { confirm = true }
            } label: {
                Text(profile.member.initial.isEmpty ? String(profile.member.name.prefix(1)) : profile.member.initial)
                    .font(.subheadline.bold()).foregroundStyle(Color.wao)
                    .frame(width: 30, height: 30).background(Color.wao.opacity(0.12), in: Circle())
                    .overlay(alignment: .topTrailing) {
                        if updates.offered != nil {
                            Image(systemName: "arrow.up.circle.fill").font(.caption.bold())
                                .symbolRenderingMode(.palette).foregroundStyle(.white, Color.wao)
                                .offset(x: 3, y: -3)
                        }
                    }
            }
            .sheet(isPresented: $versionSheet) { UpdateSheet() }
            .accessibilityLabel("账号").accessibilityIdentifier("account")
            .confirmationDialog("退出后，草稿将保留在本机，重新登录此账号后可继续编辑。", isPresented: $confirm, titleVisibility: .visible) {
                Button("退出登录", role: .destructive) { Task { await session.logout() } }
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
    @EnvironmentObject private var space: Workspace
    @State private var image: UIImage?
    var color: Color {
        let palette: [Color] = [.wao, .teal, .purple, .indigo, .blue, .orange]
        return palette[name.utf8.reduce(0) { ($0 + Int($1)) % palette.count }]
    }
    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.36).fill(color.opacity(0.14))
            if let image { Image(uiImage: image).resizable().scaledToFill() }
            else if group { Image(systemName: "person.2.fill") }
            else { Text(String(name.prefix(1))).fontWeight(.semibold) }
        }
        .font(.headline).foregroundStyle(color).frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: size * 0.36))
        .accessibilityHidden(true)
        .task(id: "\(source ?? "")-\(version ?? 0)") {
            image = nil
            guard let source, let version, version > 0,
                  let data = try? await space.api.avatar(source, group: group, version: version),
                  !Task.isCancelled else { return }
            image = UIImage(data: data)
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
