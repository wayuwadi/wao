import SwiftUI
import PhotosUI

struct ConversationView: View {
    let chat: Conversation
    @EnvironmentObject private var space: Workspace
    @Environment(\.scenePhase) private var phase
    @State private var timeline = Timeline()
    @State private var draft = ChatDraft()
    @State private var ready = false
    @State private var loading = false
    @State private var sending = false
    @State private var restoring = true
    @State private var visible = false
    @State private var error: String?
    @State private var sendError: String?
    @State private var storageError: String?
    @State private var picker: PhotosPickerItem?
    @State private var preparing = false
    @State private var atEnd = false
    @State private var scrollID: Int?
    @State private var lastRead = 0
    @State private var reading = false
    @State private var jump = 0
    @FocusState private var focused: Bool

    var body: some View {
        VStack(spacing: 0) {
            if let error { LoadProblem(message: error) { await refresh() }.padding(.horizontal) }
            history
            if let sendError { ErrorBanner(message: sendError) }
            if let storageError { ErrorBanner(message: storageError) }
            composer
        }
        .navigationTitle(chat.name).navigationBarTitleDisplayMode(.inline)
        .background(Color(.systemGroupedBackground))
        .task(id: phase) {
            guard phase == .active else { return }
            if restoring {
                do { draft = try space.drafts.chat(chat.id); restoring = false }
                catch { storageError = "无法读取本机草稿，请稍后重新打开对话" }
            }
            while !Task.isCancelled {
                await refresh()
                try? await Task.sleep(for: .seconds(4))
            }
        }
        .onAppear { visible = true }
        .onDisappear {
            if !sending { persist() }
            visible = false
            Task { await space.refreshInbox() }
        }
        .task(id: draft.nonce) {
            if draft.photo != nil {
                do { try await Task.sleep(for: .milliseconds(320)) } catch { return }
            }
            if !Task.isCancelled && !draft.isEmpty { persist() }
        }
        .onChange(of: draft.isEmpty) { if draft.isEmpty && !sending { persist() } }
        .onChange(of: phase) { if phase != .active { persist() } }
        .onChange(of: atEnd) { if atEnd { Task { await markRead() } } }
        .task(id: picker) { if let picker { await preparePhoto(picker) } }
    }

    private var history: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 16) {
                    if timeline.hasEarlier {
                        Button("加载更早的消息") { Task { await refresh(earlier: true) } }
                            .font(.footnote).disabled(loading)
                    }
                    ForEach(timeline.messages) { message in
                        MessageBubble(message: message, mine: message.senderId == space.me,
                                      room: chat.id, files: timeline.files[message.seq] ?? []) {
                            draft.reply = message.seq
                            draft.quote = String(message.summary.prefix(120))
                            draft.revise()
                            focused = true
                        }
                        .id(message.seq)
                    }
                    Color.clear.frame(height: 2).id("end")
                        .onAppear { atEnd = true }
                        .onDisappear { atEnd = false }
                }.padding(.horizontal, 16).padding(.top, 12)
            }
            .scrollDismissesKeyboard(.interactively)
            .defaultScrollAnchor(.bottom)
            .overlay {
                if timeline.messages.isEmpty && error == nil {
                    if ready { Text("发条消息，聊一聊").foregroundStyle(.secondary) }
                    else { ProgressView() }
                }
            }
            .overlay(alignment: .bottomTrailing) {
                if !atEnd && ready {
                    Button { withAnimation { proxy.scrollTo("end", anchor: .bottom) } } label: {
                        Image(systemName: "arrow.down").padding(12).background(.regularMaterial, in: Circle())
                    }.accessibilityLabel("回到最新消息").padding(12)
                }
            }
            .onChange(of: jump) { proxy.scrollTo("end", anchor: .bottom) }
            .onChange(of: scrollID) {
                if let scrollID { proxy.scrollTo(scrollID, anchor: .top); self.scrollID = nil }
            }
            .onChange(of: focused) { if focused && atEnd { jump += 1 } }
        }
    }

    private var composer: some View {
        VStack(spacing: 8) {
            if let quote = draft.quote {
                HStack {
                    Text("回复 · " + quote).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                    Spacer()
                    Button("取消引用") { draft.reply = nil; draft.quote = nil; draft.revise() }.font(.footnote)
                }
            }
            if let data = draft.photo, let image = UIImage(data: data) {
                HStack {
                    Image(uiImage: image).resizable().scaledToFit().frame(height: 68).clipShape(RoundedRectangle(cornerRadius: 8))
                    Button("移除图片") { draft.photo = nil; draft.revise() }.font(.footnote)
                    Spacer()
                }
            }
            HStack(alignment: .bottom, spacing: 8) {
                PhotosPicker(selection: $picker, matching: .images) {
                    if preparing { ProgressView() }
                    else { Image(systemName: "photo").font(.title2).frame(width: 40, height: 44) }
                }.accessibilityLabel("选择照片").disabled(preparing)
                TextField("发消息", text: Binding(get: { draft.text }, set: {
                    if draft.text != $0 { draft.text = $0; draft.revise(); sendError = nil }
                }), axis: .vertical)
                    .focused($focused).lineLimit(1...5).padding(.horizontal, 14).padding(.vertical, 11)
                    .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 20))
                    .accessibilityIdentifier("message")
                Button {
                    Task { await send() }
                } label: {
                    if sending { ProgressView().frame(width: 44, height: 44) }
                    else { Image(systemName: "arrow.up.circle.fill").font(.largeTitle).frame(width: 44, height: 44) }
                }
                .accessibilityLabel("发送").accessibilityIdentifier("send").disabled(!draft.canSend || preparing)
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 8).background(.background)
        .disabled(sending || restoring)
    }

    private func persist() {
        guard visible, !restoring else { return }
        do { try space.drafts.store(draft, in: chat.id); storageError = nil }
        catch { storageError = "草稿写入失败，请勿离开此页" }
    }

    private func preparePhoto(_ item: PhotosPickerItem) async {
        preparing = true
        defer { preparing = false; picker = nil }
        do {
            guard let raw = try await item.loadTransferable(type: Data.self),
                  let image = UIImage(data: raw),
                  let resized = await image.byPreparingThumbnail(ofSize: CGSize(width: 2400, height: 2400)),
                  let jpeg = resized.jpegData(compressionQuality: 0.86), jpeg.count <= 20 * 1024 * 1024 else {
                throw APIError.server("无法读取图片或图片过大")
            }
            try Task.checkCancellation()
            draft.photo = jpeg
            draft.revise()
        } catch { if !Task.isCancelled { sendError = "图片处理失败，请重新选择" } }
    }

    private func send() async {
        guard draft.canSend, !sending else { return }
        guard draft.text.trimmed.utf16.count <= 12000 else {
            sendError = "消息超过 12,000 字，请分段发送"
            return
        }
        sending = true
        sendError = nil
        persist()
        defer { sending = false }
        do {
            let outbound = draft
            let sent = try await space.api.post(outbound, to: chat.id)
            do { try space.drafts.acknowledge(outbound.nonce, in: chat.id) }
            catch { storageError = "已发送，但本地草稿暂未清理" }
            guard visible, draft.nonce == outbound.nonce else { return }
            draft = ChatDraft()
            if sent > (timeline.messages.last?.seq ?? 0) { await refresh() }
            jump += 1
            await space.refreshInbox()
        } catch { sendError = error.localizedDescription + "。发送未确认，可再次点发送。" }
    }

    private func refresh(earlier: Bool = false) async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        let first = timeline.messages.first?.seq
        let latest = timeline.messages.last?.seq
        do {
            let page = try await space.api.messages(chat.id, before: earlier ? first : nil)
            try Task.checkCancellation()
            timeline.merge(page, earlier: earlier)
            if !sending, page.messages.contains(where: { $0.senderId == space.me && $0.nonce == draft.nonce }) {
                draft = ChatDraft()
                sendError = nil
            }
            error = nil
            if earlier { scrollID = first }
            else if !ready || (atEnd && latest != timeline.messages.last?.seq) { jump += 1 }
            ready = true
            if !earlier { await markRead() }
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }

    private func markRead() async {
        guard visible, !reading, phase == .active, atEnd, let seq = timeline.messages.last?.seq, seq > lastRead else { return }
        do {
            reading = true
            defer { reading = false }
            try await space.api.read(chat.id, through: seq)
            lastRead = max(seq, lastRead)
            await space.refreshInbox()
        } catch { /* Retry on the next successful refresh while at the end. */ }
    }
}
