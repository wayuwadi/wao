import SwiftUI

struct InboxView: View {
    @EnvironmentObject private var space: Workspace
    @Binding var path: [Conversation]
    @AppStorage("showInboxPreview") private var showPreview = true
    @State private var creating = false
    @State private var showingAiLookup = false
    @State private var showingUnifiedSearch = false
    @State private var showCompleted = false
    @State private var search = ""
    @State private var openingSelfChat = false
    @State private var selfChatError: String?
    private struct HistoryRequest: Identifiable {
        let id: String
        let rooms: [Room]
    }
    @State private var history: HistoryRequest?
    @State private var filter = InboxFilter.all
    private var filters: some View {
        HStack(spacing: 3) {
            ForEach(InboxFilter.allCases, id: \.self) { option in
                Button { withAnimation(.snappy(duration: 0.2)) { filter = option } } label: {
                    Text(option.rawValue)
                        .font(.subheadline.weight(filter == option ? .semibold : .regular))
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
                        .frame(maxWidth: .infinity, minHeight: 36)
                        .foregroundStyle(filter == option ? Color.wao : Color.secondary)
                        .background(filter == option ? Color.wao.opacity(0.11) : Color.clear, in: Capsule())
                }
                .accessibilityIdentifier("inboxFilter-\(option.rawValue)")
            }
        }.padding(.horizontal, 12).padding(.vertical, 5).background(.background)
    }

    private var showsSelfChatEntry: Bool {
        search.trimmed.isEmpty && (filter == .all || filter == .direct)
    }

    private var partitionedRooms: (active: [Room], completed: [Room]) {
        let base = InboxFilter.partition(
            rooms: space.inbox.rooms,
            filter: filter,
            query: search,
            titleProvider: { space.roomTitle(for: $0) }
        )
        guard showsSelfChatEntry, let selfRoom = space.selfChatRoom else {
            return base
        }
        return (
            active: base.active.filter { $0.id != selfRoom.id },
            completed: base.completed.filter { $0.id != selfRoom.id }
        )
    }

    private func openSelfChatSpace() {
        guard !openingSelfChat else { return }
        openingSelfChat = true
        Task {
            defer { openingSelfChat = false }
            do {
                let target = try await space.openSelfChat()
                path.append(target)
            } catch {
                selfChatError = error.localizedDescription
            }
        }
    }

    private var selfChatEntryRow: some View {
        let selfRoom = space.selfChatRoom
        let subtitle: String = {
            if let selfRoom, let raw = selfRoom.preview?.trimmed, !raw.isEmpty {
                return showPreview ? selfRoom.previewText : (selfRoom.unread > 0 ? "有新消息" : "已隐藏消息内容")
            }
            return "自我对话 · 记录灵感或 @我的分身"
        }()
        return Button(action: openSelfChatSpace) {
            HStack(alignment: .center, spacing: 14) {
                Avatar(
                    name: space.selfDisplayName,
                    group: false,
                    size: 46,
                    source: space.me,
                    version: space.myAvatarVersion
                )
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 6) {
                        Text(space.selfDisplayName)
                            .font(.headline)
                            .foregroundStyle(FeishuSheetPalette.ink)
                            .lineLimit(1)
                        Text("我")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(Color.wao)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 1.5)
                            .background(Color.wao.opacity(0.10), in: Capsule())
                        Spacer(minLength: 4)
                        if !openingSelfChat, let updatedAt = selfRoom?.updatedAt, !updatedAt.isEmpty {
                            Text(updatedAt.shortTime)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    HStack(spacing: 6) {
                        Text(subtitle)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                        Spacer(minLength: 4)
                        if let unread = selfRoom?.unread, unread > 0 {
                            Text(unread > 99 ? "99+" : "\(unread)")
                                .font(.caption2.bold())
                                .foregroundStyle(.white)
                                .padding(.horizontal, 6)
                                .frame(minWidth: 20, minHeight: 20)
                                .background(Color.wao, in: Capsule())
                        }
                    }
                }
                if openingSelfChat {
                    ProgressView()
                        .controlSize(.small)
                        .tint(Color.wao)
                } else if (selfRoom?.updatedAt ?? "").isEmpty {
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.tertiary)
                }
            }
            .padding(.vertical, 5)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(openingSelfChat)
        .listRowBackground(Color.wao.opacity(0.035))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(space.selfDisplayName)，我，自我对话空间")
        .accessibilityIdentifier("selfChatEntry")
    }

    @ViewBuilder
    private func roomAvatar(for room: Room, name: String, peer: Inbox.Person?) -> some View {
        Avatar(name: name, group: !room.direct,
               source: room.direct ? peer?.memberId : room.id,
               version: room.direct ? peer?.avatarVersion : room.avatarVersion)
            .overlay(alignment: .bottomTrailing) {
                if room.direct, let peer, space.inboxError == nil,
                   let online = space.inbox.online(peer.memberId) {
                    Circle().fill(online ? Color.green : Color.gray)
                        .frame(width: 12, height: 12)
                        .overlay(Circle().stroke(Color.white, lineWidth: 2))
                        .accessibilityLabel(online ? "在线" : "离线")
                }
            }
    }

    private func roomRow(_ room: Room) -> some View {
        let name = space.roomTitle(for: room)
        let peer = space.peer(in: room.id)
        let typingText = TypingPresentation.inboxPreviewText(
            typers: space.activeTypers(in: room.id),
            isDirect: room.direct
        )
        return Button {
            path.append(Conversation(id: room.id, name: name, direct: room.direct))
        } label: {
            HStack(spacing: 14) {
                roomAvatar(for: room, name: name, peer: peer)
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 5) {
                        Text(name)
                            .font(.headline)
                            .foregroundStyle(FeishuSheetPalette.ink)
                            .lineLimit(1)
                        if room.pinned { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(.secondary) }
                        if room.muted { Image(systemName: "bell.slash").font(.caption2).foregroundStyle(.secondary) }
                        Spacer()
                        Text(room.updatedAt.shortTime).font(.caption).foregroundStyle(.secondary)
                    }
                    HStack(spacing: 6) {
                        if space.outgoing[room.id]?.contains(where: { $0.failure != nil }) == true {
                            Label("发送失败", systemImage: "exclamationmark.circle.fill")
                                .font(.caption).foregroundStyle(.red)
                        }
                        if let typingText {
                            HStack(spacing: 5) {
                                TypingDotsView(dotSize: 3.5, spacing: 2, color: TypingPalette.accent)
                                Text(typingText)
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(TypingPalette.accent)
                                    .lineLimit(1)
                                    .truncationMode(.tail)
                            }
                            .accessibilityElement(children: .combine)
                            .accessibilityIdentifier("roomTypingPreview-\(room.id)")
                        } else {
                            let preview = showPreview ? room.previewText : (room.unread > 0 ? "有新消息" : "已隐藏消息内容")
                            let isActiveCall = showPreview && DirectCallPresentation.isActivePreview(preview)
                            Text(preview)
                                .lineLimit(1)
                                .font(.subheadline.weight(isActiveCall ? .medium : .regular))
                                .monospacedDigit()
                                .foregroundStyle(isActiveCall ? DirectCallBubblePalette.activePreviewInk : Color.secondary)
                        }
                        Spacer()
                        if room.unread > 0 {
                            Text(room.unread > 99 ? "99+" : "\(room.unread)")
                                .font(.caption2.bold()).foregroundStyle(.white).padding(.horizontal, 6)
                                .frame(minWidth: 20, minHeight: 20)
                                .background(room.muted ? Color.gray : Color.wao, in: Capsule())
                        } else if room.manualUnread == true { Circle().fill(Color.wao).frame(width: 9) }
                    }
                }
            }.padding(.vertical, 5).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityIdentifier("room-" + room.id)
         .listRowBackground(room.pinned ? Color.wao.opacity(0.045) : Color.white)
    }

    var body: some View {
        let grouped = partitionedRooms
        let hasAnyVisible = showsSelfChatEntry || !grouped.active.isEmpty || !grouped.completed.isEmpty
        NavigationStack(path: $path) {
            List {
                if let error = space.inboxError, (space.network.isOnline || space.inbox.rooms.isEmpty) {
                    LoadProblem(message: error, retry: space.refreshInbox)
                }
                if !search.trimmed.isEmpty, space.loadedInbox {
                    Button {
                        history = HistoryRequest(id: search.trimmed, rooms: space.inbox.rooms.filter(filter.includes))
                    } label: {
                        Label(filter == .all ? "搜索全部聊天记录" : "搜索当前筛选下的聊天记录", systemImage: "text.magnifyingglass")
                            .frame(minHeight: 36)
                    }.accessibilityIdentifier("searchHistory")
                }
                if showsSelfChatEntry {
                    selfChatEntryRow
                }
                ForEach(grouped.active) { room in
                    roomRow(room)
                }
                if !grouped.completed.isEmpty {
                    Section {
                        Button {
                            withAnimation(.snappy(duration: 0.2)) {
                                showCompleted.toggle()
                            }
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: showCompleted ? "chevron.down" : "chevron.right")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.secondary)
                                Image(systemName: "checkmark.circle.fill")
                                    .font(.caption)
                                    .foregroundStyle(.green)
                                Text("已完成（\(grouped.completed.count)）")
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(.secondary)
                                Spacer()
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("completedRoomsToggle")

                        if showCompleted {
                            ForEach(grouped.completed) { room in
                                roomRow(room)
                            }
                        }
                    }
                }
            }
            .listStyle(.plain)
            .overlay {
                if !hasAnyVisible && space.inboxError == nil {
                    if !space.loadedInbox && space.network.isOnline { ProgressView() }
                    else if !space.network.isOnline && search.trimmed.isEmpty {
                        ContentUnavailableView("当前离线",
                                               systemImage: "wifi.slash",
                                               description: Text("联网后将自动加载会话列表。"))
                    }
                    else if search.trimmed.isEmpty {
                        ContentUnavailableView(
                            filter == .unread ? "已读完所有消息" : "还没有对话",
                            systemImage: "bubble.left.and.bubble.right",
                            description: Text(filter != .all ? "关闭筛选可查看全部会话。" : "点右上角，发起一段对话。")
                        )
                    }
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                VStack(spacing: 0) {
                    SyncStatusBar()
                    filters
                }
            }
            .navigationTitle("消息")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "搜索会话或聊天记录")
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button {
                        showingUnifiedSearch = true
                    } label: {
                        Label("全局秒搜", systemImage: "magnifyingglass")
                    }
                    .accessibilityIdentifier("openUnifiedSearch")
                    Button {
                        showingAiLookup = true
                    } label: {
                        Label("AI 解释", systemImage: "lightbulb")
                    }
                    .accessibilityIdentifier("openAiLookup")
                    Button {
                        creating = true
                    } label: {
                        Label("发起聊天", systemImage: "plus")
                    }
                    .accessibilityIdentifier("startChat")
                }
            }
            .refreshable { await space.refreshInbox() }
            .navigationDestination(for: Conversation.self) { chat in
                ConversationView(
                    chat: chat,
                    initial: space.cachedTimeline(chat.id),
                    initialBots: space.cachedBots(chat.id),
                    initialReadSeq: space.roomReadSeq(for: chat.id),
                    onNavigate: { target in
                        if path.last?.id != target.id {
                            path.append(target)
                        }
                    }
                ).id(chat.id).toolbar(.hidden, for: .tabBar)
            }
            .sheet(item: $history) { item in
                InboxHistory(search: InboxHistorySearch(term: item.id, rooms: item.rooms))
                    .preferredColorScheme(.light)
            }
            .sheet(isPresented: $showingUnifiedSearch) {
                UnifiedSearchSheet()
                    .preferredColorScheme(.light)
            }
            .sheet(isPresented: $showingAiLookup) {
                AiLookupSheet()
                    .preferredColorScheme(.light)
            }
            .sheet(isPresented: $creating) {
                ContactsView { chat in
                    creating = false
                    path.append(chat)
                    Task { await space.refreshInbox() }
                }
                .preferredColorScheme(.light)
            }
            .alert("无法打开自我对话", isPresented: Binding(get: { selfChatError != nil }, set: { if !$0 { selfChatError = nil } })) {
                Button("好", role: .cancel) {}
            } message: {
                Text(selfChatError ?? "")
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
        if contacts == nil && !space.contacts.isEmpty {
            contacts = space.contacts
        }
        guard space.network.isOnline else {
            if contacts == nil { error = "当前离线，无法获取联系人" }
            return
        }
        do {
            let result: [Member] = try await space.api.get("/api/conversations/contacts")
            let filtered = result.filter { $0.id != space.me }
            contacts = filtered
            try? space.drafts.storeCachedContacts(filtered)
            space.contacts = filtered
            error = nil
        } catch {
            if contacts == nil { self.error = error.localizedDescription }
        }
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
