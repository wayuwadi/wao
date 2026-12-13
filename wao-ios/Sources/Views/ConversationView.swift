import SwiftUI
import PhotosUI
import AVFoundation

struct ConversationView: View {
    let chat: Conversation
    @EnvironmentObject private var space: Workspace
    @Environment(\.scenePhase) private var phase
    @State private var timeline = Timeline()
    @State private var draft = ChatDraft()
    @State private var ready = false
    @State private var loading = false
    @State private var sending = false
    @State private var uploadPercent = 0
    @State private var confirmedPhoto: Int?
    @State private var lastStoredNonce: String?
    @State private var refreshRequested = false
    @StateObject private var pictures = ChatPictures()
    @State private var restoring = true
    @State private var visible = false
    @State private var error: String?
    @State private var sendError: String?
    @State private var storageError: String?
    @State private var picker: [PhotosPickerItem] = []
    @State private var showCamera = false
    @State private var cameraProblem: CameraProblem?
    @State private var capture: UIImage?
    @StateObject private var audio = ChatAudio()
    @State private var emojis = false
    @State private var voiceMode = false
    @State private var requesting = false
    @State private var cancelling = false
    @State private var pressed = false
    @State private var reactionTarget: Message?
    @State private var reacting = false
    @State private var reactionRevision = 0
    @State private var preparing = false
    @State private var atEnd = false
    @State private var scrollID: Int?
    @State private var lastRead = 0
    @State private var reading = false
    @State private var jump = 0
    @FocusState private var focused: Bool

    private var status: ChatStatus {
        ChatStatus(chat, inbox: space.inbox, me: space.me)
    }

    var body: some View {
        VStack(spacing: 0) {
            if let error { LoadProblem(message: error) { await refresh() }.padding(.horizontal) }
            history
            if let sendError { ErrorBanner(message: sendError) }
            if let storageError { ErrorBanner(message: storageError) }
            if let problem = audio.problem {
                Button { audio.problem = nil } label: { ErrorBanner(message: problem + "  ×") }
            }
            if sending && (draft.photo != nil || draft.voice != nil) {
                HStack {
                    ProgressView(value: Double(uploadPercent), total: 100)
                    Text(uploadPercent == 100 ? "等待服务器确认" : "上传中 \(uploadPercent)%")
                        .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                }.padding(.horizontal, 6)
            } else if let confirmedPhoto, confirmedPhoto > (timeline.messages.last?.seq ?? 0), error == nil {
                Label("照片已发送，正在同步会话", systemImage: "checkmark.circle")
                    .font(.caption).foregroundStyle(.secondary)
            }
            composer
        }
        .environmentObject(audio)
        .environmentObject(pictures)
        .fullScreenCover(isPresented: $showCamera, onDismiss: {
            guard let image = capture else { return }
            capture = nil
            Task { await preparePhotos([], capture: image) }
        }) {
            ChatCamera { image in
                capture = image
                showCamera = false
            }.ignoresSafeArea()
        }
        .alert(item: $cameraProblem) { $0.alert }
        .sheet(item: $reactionTarget) { message in
            VStack(spacing: 14) {
                Text(message.summary).lineLimit(1).font(.subheadline).foregroundStyle(.secondary)
                EmojiPanel(selected: Set((timeline.reactions[message.seq] ?? []).filter { $0.memberId == space.me }.map(\.emoji)), responding: true) { emoji in
                    reactionTarget = nil
                    Task { await react(to: message, emoji: emoji) }
                }
            }.padding(.top, 26).padding(.horizontal, 10)
             .presentationDetents([.medium]).presentationDragIndicator(.visible)
        }
        .navigationTitle(chat.name).navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if chat.direct {
                ToolbarItem(placement: .principal) {
                    let online = space.inboxError == nil ? status.online : nil
                    VStack(spacing: 1) {
                        Text(chat.name).font(.headline).lineLimit(1)
                        HStack(spacing: 4) {
                            if let online {
                                Circle().fill(online ? Color.green : Color.secondary).frame(width: 7, height: 7)
                            }
                            Text(online.map { $0 ? "在线" : "离线" } ?? "状态未知")
                                .font(.caption2).foregroundStyle(.secondary)
                                .accessibilityIdentifier("peerPresence")
                        }
                    }
                }
            }
        }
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
            audio.stop()
            pictures.cancelPending()
            if !sending { persist() }
            visible = false
            Task { await space.refreshInbox() }
        }
        .task(id: draft.nonce) {
            if draft.photo != nil || draft.voice != nil {
                do { try await Task.sleep(for: .milliseconds(320)) } catch { return }
            }
            if !Task.isCancelled && !draft.isEmpty { persist() }
        }
        .onChange(of: draft.isEmpty) { if draft.isEmpty && !sending { persist() } }
        .onChange(of: phase) { if phase != .active { audio.stop(); pressed = false; persist() } }
        .onChange(of: atEnd) { if atEnd { Task { await markRead() } } }
        .task(id: picker) { if !picker.isEmpty { await preparePhotos(picker) } }
        .onChange(of: focused) { if focused { emojis = false; voiceMode = false } }
    }

    private var history: some View {
        let current = status
        return ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 16) {
                    if timeline.hasEarlier {
                        Button("加载更早的消息") { Task { await refresh(earlier: true) } }
                            .font(.footnote).disabled(loading)
                    }
                    ForEach(timeline.messages) { message in
                        MessageBubble(message: message, mine: message.senderId == space.me,
                                      receipt: message.senderId == space.me ? current.receipt(for: message.seq) : nil,
                                      room: chat.id, files: timeline.files[message.seq] ?? [],
                                      reactions: timeline.reactions[message.seq] ?? [],
                                      showReactions: { focused = false; emojis = false; reactionTarget = message },
                                      toggle: { emoji in Task { await react(to: message, emoji: emoji) } }) {
                            guard !sending, !audio.recording else { return }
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
            .onTapGesture { focused = false; emojis = false }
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
            if !draft.photos.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 12) {
                        ForEach(Array(draft.photos.enumerated()), id: \.offset) { index, bytes in
                            DraftPhoto(bytes: bytes)
                                .overlay(alignment: .topTrailing) {
                                    Button {
                                        draft.photos.remove(at: index)
                                        draft.revise()
                                    } label: { Image(systemName: "xmark.circle.fill").symbolRenderingMode(.palette)
                                        .foregroundStyle(.white, .black.opacity(0.6)).padding(5) }
                                    .accessibilityLabel("移除图片 \(index + 1)")
                                }
                        }
                    }
                }.disabled(preparing)
            }
            if let voice = draft.voice {
                HStack {
                    Button {
                        if audio.playing == "draft" { audio.stop() }
                        else {
                            do { try audio.play(voice, id: "draft") }
                            catch { audio.problem = "无法试听，请重新录制" }
                        }
                    } label: {
                        VoiceLabel(title: "试听 \(draft.voiceSeconds ?? 0)″", playing: audio.playing == "draft", progress: audio.progress)
                    }
                    Spacer()
                    Button("移除语音") {
                        audio.stop()
                        draft.voice = nil
                        draft.voiceSeconds = nil
                        draft.revise()
                    }.font(.footnote)
                }.padding(.horizontal, 8)
            }
            inputBar
            if emojis {
                EmojiPanel(backspace: {
                    guard !draft.text.isEmpty else { return }
                    if draft.text.last == "]", let start = draft.text.lastIndex(of: "["),
                       ChatEmoji.byToken[String(draft.text[start...])] != nil {
                        draft.text.removeSubrange(start...)
                    } else { draft.text.removeLast() }
                    draft.revise()
                }) { emoji in
                    draft.text += emoji
                    draft.revise()
                    sendError = nil
                }.frame(height: 252)
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 8).background(.background)
        .disabled(sending || restoring)
    }

    private var inputBar: some View {
        HStack(alignment: .bottom, spacing: 2) {
            Button {
                if voiceMode { voiceMode = false; focused = true }
                else {
                    requesting = true
                    focused = false
                    emojis = false
                    Task {
                        let allowed = await audio.permission()
                        requesting = false
                        if visible && allowed { voiceMode = true }
                    }
                }
            } label: {
                Image(systemName: voiceMode ? "keyboard" : "mic").font(.title2).frame(width: 40, height: 44)
            }.disabled(requesting || draft.voice != nil || !draft.photos.isEmpty || preparing || pressed)
             .accessibilityLabel(voiceMode ? "切换键盘" : "语音消息").accessibilityIdentifier("voiceMode")
            if voiceMode {
                recordPad
            } else {
                TextField("发消息", text: Binding(get: { draft.text }, set: {
                    if draft.text != $0 { draft.text = $0; draft.revise(); sendError = nil }
                }), axis: .vertical)
                    .focused($focused).lineLimit(1...5).padding(.horizontal, 12).padding(.vertical, 11)
                    .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 17))
                    .accessibilityIdentifier("message")
                Button {
                    emojis.toggle()
                    focused = !emojis
                    if atEnd { jump += 1 }
                } label: {
                    Image(systemName: emojis ? "keyboard" : "face.smiling").font(.title2).frame(width: 40, height: 44)
                }.accessibilityLabel("表情").accessibilityIdentifier("emojiPicker")
                Button { Task { await openCamera() } } label: {
                    Image(systemName: "camera").font(.title2).frame(width: 40, height: 44)
                }.accessibilityLabel("拍照").accessibilityIdentifier("camera")
                 .disabled(mediaDisabled)
                PhotosPicker(selection: $picker, maxSelectionCount: max(1, 9 - draft.photos.count),
                             selectionBehavior: .ordered, matching: .images) {
                    if preparing { ProgressView().frame(width: 40, height: 44) }
                    else { Image(systemName: "photo").font(.title2).frame(width: 40, height: 44) }
                }.accessibilityLabel("选择照片").accessibilityIdentifier("photos").disabled(mediaDisabled)
                if draft.canSend || sending {
                    Button { Task { await send() } } label: {
                        if sending { ProgressView().frame(width: 42, height: 44) }
                        else { Image(systemName: "arrow.up.circle.fill").font(.largeTitle).frame(width: 42, height: 44) }
                    }.accessibilityLabel("发送").accessibilityIdentifier("send").disabled(preparing || !picker.isEmpty)
                }
            }
        }
    }

    private var recordPad: some View {
        Text(audio.recording ? (cancelling ? "松开取消" : "正在录音 \(audio.elapsed)″ · 上滑取消") : "按住说话")
            .font(.subheadline.weight(.semibold)).frame(maxWidth: .infinity, minHeight: 46)
            .foregroundStyle(cancelling ? Color.red : Color.wao)
            .background((cancelling ? Color.red : Color.wao).opacity(0.1), in: RoundedRectangle(cornerRadius: 16))
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 0).onChanged { value in
                if !pressed {
                    pressed = true
                    audio.begin { finishRecording() }
                }
                cancelling = value.translation.height < -48
            }.onEnded { value in
                cancelling = value.translation.height < -48
                finishRecording()
            })
            .accessibilityAddTraits(.isButton)
            .accessibilityAction {
                if audio.recording { finishRecording() }
                else { audio.begin { finishRecording() } }
            }
    }

    private func finishRecording() {
        defer { pressed = false; cancelling = false }
        if cancelling { audio.stop(); return }
        if let (data, seconds) = audio.finish() {
            draft.voice = data
            draft.voiceSeconds = seconds
            draft.revise()
            voiceMode = false
            persist()
        }
    }

    private func react(to message: Message, emoji: String) async {
        guard !reacting else { return }
        let value = Reaction(seq: message.seq, memberId: space.me, emoji: emoji)
        let active = !(timeline.reactions[message.seq] ?? []).contains(value)
        reacting = true
        defer { reacting = false }
        do {
            try await space.api.react(chat.id, seq: message.seq, emoji: emoji, active: active)
            reactionRevision += 1
            timeline.setReaction(value, active: active)
            sendError = nil
        } catch { sendError = "回应失败：" + error.localizedDescription }
    }

    private func persist() {
        guard visible, !restoring, lastStoredNonce != draft.nonce else { return }
        do {
            try space.drafts.store(draft, in: chat.id)
            lastStoredNonce = draft.nonce
            storageError = nil
        } catch { storageError = "草稿写入失败，请勿离开此页" }
    }

    private var mediaDisabled: Bool {
        preparing || requesting || !picker.isEmpty || draft.photos.count >= 9 || draft.voice != nil
    }

    private func openCamera() async {
        guard !mediaDisabled, !sending else { return }
        focused = false
        emojis = false
        audio.stop()
        guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
            cameraProblem = .unavailable
            return
        }
        requesting = true
        defer { requesting = false }
        let allowed = await AVCaptureDevice.requestAccess(for: .video)
        guard visible, !sending else { return }
        guard allowed else { cameraProblem = .denied; return }
        showCamera = true
    }

    private func preparePhotos(_ items: [PhotosPickerItem], capture: UIImage? = nil) async {
        preparing = true
        defer { preparing = false; picker = [] }
        do {
            var images: [Data] = []
            if let capture { images.append(try await ChatCamera.jpeg(capture)) }
            for item in items {
                try Task.checkCancellation()
                guard let raw = try await item.loadTransferable(type: Data.self) else {
                    throw APIError.server("无法读取图片")
                }
                images.append(try await ChatCamera.jpeg(raw))
                try draft.validatePhotos(images)
            }
            try Task.checkCancellation()
            try draft.appendPhotos(images)
            sendError = nil
            persist()
        } catch { if !Task.isCancelled { sendError = error.localizedDescription } }
    }

    private func send() async {
        guard draft.canSend, !sending, !preparing, !requesting, picker.isEmpty else { return }
        guard draft.text.trimmed.utf16.count <= 12000 else {
            sendError = "消息超过 12,000 字，请分段发送"
            return
        }
        audio.stop()
        let outbound = draft
        sending = true
        uploadPercent = 0
        sendError = nil
        persist()
        let photos = Task { await pictures.prepareSent(outbound.photos, nonce: outbound.nonce) }
        do {
            let sent = try await space.api.post(outbound, to: chat.id) { percent in
                Task { @MainActor in
                    if sending && draft.nonce == outbound.nonce { uploadPercent = max(uploadPercent, percent) }
                }
            }
            do { try space.drafts.acknowledge(outbound.nonce, in: chat.id) }
            catch { storageError = "已发送，但本地草稿暂未清理" }
            guard draft.nonce == outbound.nonce else { return }
            // The POST receipt is authoritative. Never keep the composer locked behind GETs.
            if outbound.photo != nil { confirmedPhoto = sent }
            draft = ChatDraft()
            sending = false
            guard visible else { return }
            jump += 1
            if sent > (timeline.messages.last?.seq ?? 0) {
                if loading { refreshRequested = true }
                else { await refresh() }
            }
        } catch {
            photos.cancel()
            guard draft.nonce == outbound.nonce else { return }
            sending = false
            sendError = error.localizedDescription + "。发送未确认，可再次点发送。"
        }
    }

    private func refresh(earlier: Bool = false) async {
        guard !loading else { return }
        loading = true
        defer {
            loading = false
            if refreshRequested {
                refreshRequested = false
                if visible { Task { await refresh() } }
            }
        }
        let revision = reactionRevision
        let first = timeline.messages.first?.seq
        let latest = timeline.messages.last?.seq
        do {
            let page = try await space.api.messages(chat.id, before: earlier ? first : nil)
            try Task.checkCancellation()
            guard revision == reactionRevision else { return }
            timeline.merge(page, earlier: earlier)
            if let confirmedPhoto, confirmedPhoto <= (timeline.messages.last?.seq ?? 0) { self.confirmedPhoto = nil }
            if !draft.isEmpty, page.messages.contains(where: { $0.senderId == space.me && $0.nonce == draft.nonce }) {
                sending = false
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
