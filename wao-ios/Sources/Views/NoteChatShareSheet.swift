import SwiftUI

struct NoteShareTarget: Identifiable, Equatable {
    let id: String
}

/// 在小记列表和详情页共用的「分享到聊天」选择器：读取已保存的小记，选择会话（可多选）并附带可选留言，
/// 发送与网页端一致的小记文字副本卡片。
struct NoteChatShareSheet: View {
    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss
    let noteID: String
    /// 全部发送成功后回调，参数是轻量提示文案。
    let onFinished: (String) -> Void

    @State private var delivery: NoteChatShareDelivery?
    @State private var loading = true
    @State private var loadError: String?
    @State private var query = ""
    @State private var message = ""
    @State private var selected: [String] = []
    @State private var sent: Set<String> = []
    @State private var failures: [String: NoteChatShareOutcome.Failure] = [:]
    @State private var sendError: String?
    @State private var sending = false
    @FocusState private var messageFocused: Bool

    private static let sentGreen = Color(red: 0.08, green: 0.50, blue: 0.24) // #15803D

    private var sendButtonTitle: String {
        let base = failures.isEmpty ? "发送" : "重试发送"
        return selected.isEmpty ? base : "\(base) (\(selected.count))"
    }

    private var rooms: [Room] {
        let term = query.trimmed
        return space.inbox.rooms.filter { room in
            !room.isLegacyTopic && (term.isEmpty || space.roomTitle(for: room).localizedCaseInsensitiveContains(term))
        }
    }

    var body: some View {
        NavigationStack {
            Group {
                if let delivery { content(delivery.snapshot) }
                else if let loadError {
                    ContentUnavailableView {
                        Label("无法分享", systemImage: "exclamationmark.triangle")
                    } description: {
                        Text(loadError)
                    } actions: {
                        Button("重新加载") { Task { await load() } }
                            .buttonStyle(.bordered)
                            .disabled(loading)
                            .accessibilityIdentifier("shareNoteReload")
                    }
                } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
            }
            .navigationTitle("分享到聊天").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }.disabled(sending)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if sending { ProgressView() }
                    else {
                        Button(sendButtonTitle) { Task { await send() } }
                            .fontWeight(.semibold)
                            .buttonStyle(.borderedProminent)
                            .tint(Color.wao)
                            .disabled(delivery == nil || selected.isEmpty)
                            .accessibilityIdentifier("shareNoteSend")
                    }
                }
            }
        }
        .interactiveDismissDisabled(sending)
        .task { await load() }
    }

    private func content(_ snapshot: NoteChatSnapshot) -> some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "note.text")
                            .font(.subheadline)
                            .foregroundStyle(Color.wao)
                            .padding(.top, 2)
                        Text(verbatim: snapshot.text)
                            .font(.subheadline)
                            .foregroundStyle(.primary)
                            .lineLimit(4)
                            .multilineTextAlignment(.leading)
                    }
                    Text("以文字副本发送，不含图片，不同步后续修改。")
                        .font(.caption).foregroundStyle(.secondary)
                }
                .padding(.vertical, 2)
                .alignmentGuide(.listRowSeparatorLeading) { d in d[.leading] }
                TextField("留言（可选）", text: $message, axis: .vertical)
                    .lineLimit(1...4).disabled(sending)
                    .focused($messageFocused)
                    .accessibilityIdentifier("shareNoteMessage")
            }
            if let sendError {
                Section {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .font(.footnote)
                            .foregroundStyle(.red)
                        Text(sendError)
                            .font(.footnote)
                            .foregroundStyle(.red)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .listRowBackground(Color.red.opacity(0.08))
                }
            }
            Section("选择会话") {
                if rooms.isEmpty {
                    Text(space.inbox.rooms.isEmpty ? "暂无可分享的会话" : "没有匹配的会话")
                        .foregroundStyle(.secondary)
                }
                ForEach(rooms) { room in row(room) }
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .searchable(text: $query, prompt: "搜索会话")
        .disabled(sending)
    }

    private func row(_ room: Room) -> some View {
        let name = space.roomTitle(for: room)
        let peer = space.peer(in: room.id)
        let picked = selected.contains(room.id)
        let done = sent.contains(room.id)
        return Button {
            guard !done else { return }
            messageFocused = false
            if picked { selected.removeAll { $0 == room.id } } else { selected.append(room.id) }
            failures[room.id] = nil
            if failures.isEmpty { sendError = nil }
        } label: {
            HStack(spacing: 12) {
                Avatar(name: name, group: !room.direct, size: 40,
                       source: room.direct ? peer?.memberId : room.id,
                       version: room.direct ? peer?.avatarVersion : room.avatarVersion)
                VStack(alignment: .leading, spacing: 2) {
                    Text(name).foregroundStyle(done ? .secondary : .primary).lineLimit(1)
                    if done { Text("已发送").font(.caption).foregroundStyle(Self.sentGreen) }
                    else if failures[room.id] != nil { Text("发送失败").font(.caption).foregroundStyle(.red) }
                }
                .alignmentGuide(.listRowSeparatorLeading) { d in d[.leading] }
                Spacer()
                Image(systemName: done ? "checkmark.circle.fill" : picked ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(done ? Self.sentGreen : picked ? Color.wao : Color.secondary)
            }.frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .allowsHitTesting(!done)
        .accessibilityIdentifier("shareNoteRoom-" + room.id)
    }

    private func load() async {
        loading = true
        defer { loading = false }
        loadError = nil
        guard space.network.isOnline else { loadError = "当前离线，联网后再分享到聊天"; return }
        guard !space.hasPendingSync(id: noteID) else {
            loadError = "这篇小记还有未同步的修改，同步完成后再分享"
            return
        }
        do {
            // 只分享服务端已保存的正文，不读取本机未提交的草稿。
            let item: Note = try await space.api.get("/api/docs/" + noteID)
            guard item.id == noteID else { throw APIError.invalidResponse }
            let snapshot = try NoteChatSnapshot(note: item, member: space.me)
            if !space.loadedInbox { await space.refreshInbox() }
            delivery = NoteChatShareDelivery(snapshot: snapshot)
        } catch {
            loadError = error.localizedDescription
        }
    }

    private func send() async {
        guard let delivery, !sending, !selected.isEmpty else { return }
        messageFocused = false
        sending = true
        sendError = nil
        defer { sending = false }
        let api = space.api
        let targets = selected
        let outcome = await delivery.deliver(
            to: targets, message: message,
            postCard: { snapshot, nonce, room in _ = try await api.post(snapshot, nonce: nonce, to: room) },
            postMessage: { text, nonce, room in _ = try await api.post(ChatDraft(text: text, nonce: nonce), to: room) })
        sent.formUnion(outcome.delivered)
        selected.removeAll { outcome.delivered.contains($0) }
        failures = outcome.failed
        if !outcome.delivered.isEmpty { Task { await space.refreshInbox() } }
        if outcome.failed.isEmpty {
            let name = sent.count == 1
                ? sent.first.flatMap { space.room(id: $0) }.map { space.roomTitle(for: $0) }
                : nil
            onFinished(name.map { "已分享给 \($0)" } ?? "已发送给 \(sent.count) 个聊天")
            dismiss()
            return
        }
        let names = outcome.failed.keys
            .compactMap { space.room(id: $0) }
            .map { "「\(space.roomTitle(for: $0))」" }
            .sorted()
            .joined(separator: "、")
        let cardAlreadySent = outcome.failed.values.allSatisfy(\.cardSent)
        if cardAlreadySent {
            sendError = "小记已发送，\(names)的附带留言失败，可点击重试"
        } else if sent.isEmpty {
            sendError = "发送至\(names)失败，请检查网络后重试"
        } else {
            sendError = "已发送 \(sent.count) 个聊天，\(names)失败，可点击重试"
        }
    }
}
