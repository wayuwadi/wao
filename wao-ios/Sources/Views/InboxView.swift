import SwiftUI

struct InboxView: View {
    @EnvironmentObject private var space: Workspace
    @State private var path: [Conversation] = []
    @State private var creating = false
    @State private var search = ""
    @State private var onlyUnread = false

    private var rooms: [Room] {
        space.inbox.rooms.filter { room in
            (!onlyUnread || room.unread > 0 || room.manualUnread == true) &&
            (search.isEmpty || space.inbox.title(for: room, me: space.me).localizedCaseInsensitiveContains(search)
                || room.preview?.localizedCaseInsensitiveContains(search) == true)
        }
    }

    var body: some View {
        NavigationStack(path: $path) {
            List {
                if let error = space.inboxError { LoadProblem(message: error, retry: space.refreshInbox) }
                ForEach(rooms) { room in
                    let name = space.inbox.title(for: room, me: space.me)
                    NavigationLink(value: Conversation(id: room.id, name: name, direct: room.direct)) {
                        HStack(spacing: 14) {
                            Avatar(name: name, group: !room.direct)
                            VStack(alignment: .leading, spacing: 6) {
                                HStack(spacing: 5) {
                                    Text(name).font(.headline).lineLimit(1)
                                    if room.pinned { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(.secondary) }
                                    if room.muted { Image(systemName: "bell.slash").font(.caption2).foregroundStyle(.secondary) }
                                    Spacer()
                                    Text(room.updatedAt.shortTime).font(.caption).foregroundStyle(.secondary)
                                }
                                HStack {
                                    Text(room.preview?.trimmed.isEmpty == false ? room.preview! : "暂无消息")
                                        .lineLimit(1).foregroundStyle(.secondary).font(.subheadline)
                                    Spacer()
                                    if room.unread > 0 {
                                        Text(room.unread > 99 ? "99+" : "\(room.unread)")
                                            .font(.caption2.bold()).foregroundStyle(.white).padding(.horizontal, 6)
                                            .frame(minWidth: 20, minHeight: 20)
                                            .background(room.muted ? Color.gray : Color.wao, in: Capsule())
                                    } else if room.manualUnread == true { Circle().fill(Color.wao).frame(width: 9) }
                                }
                            }
                        }.padding(.vertical, 5)
                    }.accessibilityIdentifier("room-" + room.id)
                }
            }
            .listStyle(.plain)
            .overlay {
                if rooms.isEmpty && space.inboxError == nil {
                    if !space.loadedInbox { ProgressView() }
                    else if !search.isEmpty { ContentUnavailableView.search(text: search) }
                    else {
                        ContentUnavailableView(onlyUnread ? "已读完所有消息" : "还没有对话",
                                               systemImage: "bubble.left.and.bubble.right",
                                               description: Text(onlyUnread ? "关闭筛选可查看全部会话。" : "点右上角，发起一段对话。"))
                    }
                }
            }
            .navigationTitle(onlyUnread ? "未读消息" : "消息")
            .searchable(text: $search, prompt: "搜索会话或最近消息")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { AccountMenu() }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button { onlyUnread.toggle() } label: {
                        Label("只看未读", systemImage: onlyUnread ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
                    }
                    Button { creating = true } label: { Label("发起聊天", systemImage: "square.and.pencil") }
                        .accessibilityIdentifier("startChat")
                }
            }
            .refreshable { await space.refreshInbox() }
            .navigationDestination(for: Conversation.self) { chat in
                ConversationView(chat: chat).toolbar(.hidden, for: .tabBar)
            }
            .sheet(isPresented: $creating) {
                ContactsView { chat in
                    creating = false
                    path.append(chat)
                    Task { await space.refreshInbox() }
                }
            }
        }
    }
}

private struct ContactsView: View {
    @EnvironmentObject var space: Workspace
    @Environment(\.dismiss) var dismiss
    let open: (Conversation) -> Void
    @State private var contacts: [Member]?
    @State private var selected: Set<String> = []
    @State private var title = ""
    @State private var query = ""
    @State private var nonce = String.requestID
    @State private var error: String?
    @State private var submitting = false

    var body: some View {
        NavigationStack {
            List {
                if let error { LoadProblem(message: error, retry: load) }
                if selected.count > 1 { TextField("群聊名称", text: $title) }
                if let contacts {
                    ForEach(contacts.filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) }, id: \.id) { member in
                        Button {
                            if selected.contains(member.id) { selected.remove(member.id) }
                            else { selected.insert(member.id) }
                        } label: {
                            HStack {
                                Avatar(name: member.name, size: 36)
                                Text(member.name).foregroundStyle(.primary)
                                Spacer()
                                Image(systemName: selected.contains(member.id) ? "checkmark.circle.fill" : "circle")
                            }
                        }.accessibilityIdentifier("contact-" + member.id)
                    }
                    if contacts.isEmpty { Text("暂无可联系的成员").foregroundStyle(.secondary) }
                } else if error == nil { ProgressView() }
            }
            .navigationTitle("发起聊天").navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, prompt: "查找成员")
            .onChange(of: selected) { nonce = .requestID }
            .onChange(of: title) { nonce = .requestID }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(selected.count > 1 ? "建群" : "开始") { Task { await start() } }
                        .disabled(selected.isEmpty).accessibilityIdentifier("openChat")
                }
            }.disabled(submitting).interactiveDismissDisabled(submitting)
            .task { await load() }
        }
    }

    private func load() async {
        do {
            let result: [Member] = try await space.api.get("/api/conversations/contacts")
            contacts = result.filter { $0.id != space.me }
            error = nil
        } catch { self.error = error.localizedDescription }
    }
    private func start() async {
        guard !submitting else { return }
        submitting = true
        defer { submitting = false }
        do {
            let id = try await space.api.openChat(selected.sorted(), title: title, nonce: nonce)
            let name = selected.count == 1 ? contacts?.first { selected.contains($0.id) }?.name : title.trimmed
            open(Conversation(id: id, name: name?.isEmpty == false ? name! : "新群聊", direct: selected.count == 1))
        } catch { self.error = error.localizedDescription }
    }
}
