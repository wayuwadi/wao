import SwiftUI
import PhotosUI
import UniformTypeIdentifiers
import AVFoundation

struct ConversationView: View {
    let chat: Conversation
    let onNavigate: ((Conversation) -> Void)?
    @EnvironmentObject private var space: Workspace
    @Environment(\.scenePhase) private var phase
    @State private var searching = false
    @State private var editing: Message?
    @State private var recalling: Message?
    private struct DeleteConfirmation: Equatable {
        let seqs: [Int]
        let isBatch: Bool
    }
    @State private var deleteConfirmation: DeleteConfirmation?
    @State private var deletingMessages = false
    @State private var conversionDetail: [MessageConversionItem]?
    @State private var openingNoteID: String?
    @State private var openingTodoDraft: TodoDraft?
    @State private var selecting = false
    @State private var selectedSeqs: Set<Int> = []
    @State private var orcaPayload: OrcaDispatchPayload?
    @State private var aiLookupInput: AiLookupInitialInput?
    private enum BatchAction { case note, todo, delete }
    @State private var batchBusy = false
    @State private var batchAction: BatchAction? = nil
    @State private var toast: String? = nil
    @State private var recovered: [Int: String] = [:]

    private struct OrcaDispatchPayload: Identifiable {
        let id = UUID()
        let messages: [Message]
    }
    @State private var processing = Set<Int>()
    @State private var notice: String?
    @State private var bots: [ChatBotProfile]
    @State private var timeline: Timeline
    @State private var draft = ChatDraft()
    @State private var ready: Bool
    @State private var loading = false
    @State private var loadingEarlier = false
    @State private var latestPageEtag: String?
    private var pending: [OutgoingMessage] { space.outgoing[chat.id] ?? [] }
    private var accepted: [Int] {
        pending.compactMap { if case .accepted(let seq) = $0.state { return seq }; return nil }
    }
    @State private var lastStoredNonce: String?
    @State private var refreshRequested = false
    @State private var gallery: ChatGallery?
    @State private var photoPreview: ChatImagePreviewSession?
    @State private var photoOrigins: [UUID: DraftPhotoOrigin] = [:]
    @State private var restoring = true
    @State private var visible = false
    @State private var error: String?
    @State private var sendError: String?
    @State private var storageError: String?
    @State private var picker: [PhotosPickerItem] = []
    @State private var showCamera = false
    @State private var cameraProblem: CameraProblem?
    @State private var capture: CameraCapture?
    @StateObject private var audio = ChatAudio()
    @State private var emojis = false
    @State private var requesting = false
    @State private var reactionTarget: Message?
    @State private var actionTarget: Message?
    @State private var pendingMenuFollowUp: (() -> Void)?
    @State private var reacting = false
    @State private var reactionRevision = 0
    @State private var preparing = false
    @State private var atEnd = true
    @State private var latestVisibleSeq: Int?
    @State private var lastRead: Int
    @State private var scrollToBottomCommand = ChatScrollToBottomCommand(token: 0, animated: false)
    @State private var jumpToSeqCommand: ChatJumpToSeqCommand?
    @State private var jumpToSeqToken = 0
    @State private var focused = false
    @State private var composing = false
    @State private var caretUTF16 = 0
    @State private var requestedCaretUTF16: Int?
    @State private var showingGroupTwins = false
    @State private var twinActionBusy = false
    @State private var showingPresenceDetail = false
    @State private var showingWeReadStudy = false
    @State private var lastAppliedConversionTick = 0
    @State private var lastAppliedThreadSummaryTick = 0
    @State private var lastObservedDraftText = ""
    @State private var activeBranch: ChatBranchDestination?
    @State private var highlightedJumpSeq: Int?
    @State private var highlightedJumpToken = 0
    @State private var jumpingToAnchor = false
    @State private var viewingAnchorWindow = false
    @State private var directMediaStage: DirectMediaStageLaunchRequest?

    init(
        chat: Conversation,
        initial: Timeline? = nil,
        initialBots: [ChatBotProfile] = [],
        initialReadSeq: Int = 0,
        onNavigate: ((Conversation) -> Void)? = nil
    ) {
        self.chat = chat
        self.onNavigate = onNavigate
        _timeline = State(initialValue: initial ?? Timeline())
        _ready = State(initialValue: initial != nil)
        _bots = State(initialValue: chat.direct ? initialBots.filter(\.isOrcaTwin) : initialBots)
        _lastRead = State(initialValue: initialReadSeq)
    }

    private var status: ChatStatus {
        ChatStatus(chat, inbox: space.inbox, me: space.me)
    }

    private var activeTypers: [ActiveTyper] {
        space.activeTypers(in: chat.id)
    }

    private var headerTypingText: String? {
        TypingPresentation.headerText(typers: activeTypers, isDirect: chat.direct)
    }

    private var conversation: some View {
        VStack(spacing: 0) {
            if !space.network.isOnline {
                HStack(spacing: 6) {
                    Image(systemName: "wifi.slash").foregroundStyle(.orange)
                    Text("当前离线，已展示缓存消息 · 新消息将在联网后发送")
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("chatOfflineBanner")
                    Spacer()
                }
                .font(.caption)
                .padding(.horizontal, 14)
                .padding(.vertical, 6)
                .background(Color(.secondarySystemBackground))
            } else if let error {
                LoadProblem(message: error) { await refresh() }.padding(.horizontal)
            }
            if let activeCall = activeDirectCallRecord {
                DirectMediaActiveCallBanner(
                    record: activeCall,
                    peerName: chat.name,
                    onJoin: { openDirectMediaStage(for: activeCall) }
                )
            }
            history
            if let sendError { ErrorBanner(message: sendError) }
            if let storageError { ErrorBanner(message: storageError) }
            if let problem = audio.problem {
                Button { audio.problem = nil } label: { ErrorBanner(message: problem + "  ×") }
            }
            if let error = space.outboxError[chat.id] { ErrorBanner(message: error) }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if selecting { selectionBar } else { composer }
        }
        .overlay(alignment: .top) {
            if let toast {
                Text(toast)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(Color.black.opacity(0.78), in: Capsule())
                    .shadow(color: Color.black.opacity(0.16), radius: 8, y: 3)
                    .padding(.top, 8)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .allowsHitTesting(false)
            }
        }
        .task(id: toast) {
            guard toast != nil else { return }
            do { try await Task.sleep(for: .milliseconds(2400)) } catch { return }
            withAnimation(.easeOut(duration: 0.2)) {
                toast = nil
            }
        }
        .environmentObject(audio)
        .fullScreenCover(item: $gallery) { group in
            ImageGallery(count: group.photos.count, selection: group.start) { index, selected in
                ChatPhotoPage(photo: group.photos[index], room: chat.id, selected: selected)
            }
        }
        .fullScreenCover(item: $photoPreview) { session in
            ChatImagePreviewSheet(session: session) { outcome in
                photoPreview = nil
                Task { await handlePreviewOutcome(outcome, session: session) }
            }
        }
        .environmentObject(space.thumbnails)
        .fullScreenCover(isPresented: $showCamera) {
            ChatCamera { result in
                capture = result
                showCamera = false
            }
        }
        .fullScreenCover(item: $directMediaStage) { request in
            DirectMediaStageView(
                roomId: request.roomId,
                peerName: request.peerName,
                initialMode: request.mode,
                myMemberId: space.me,
                onDismiss: {
                    directMediaStage = nil
                    space.setActiveDirectMediaRoom(nil)
                    Task {
                        await space.refreshDirectMediaState(roomId: chat.id)
                        _ = await refresh()
                    }
                }
            )
            .environmentObject(space)
        }
        .alert(item: $cameraProblem) { $0.alert }
    }

    private var conversationSheets: some View {
        conversation
        .sheet(item: $actionTarget, onDismiss: runPendingMenuFollowUp) { target in
            let serverConversions = timeline.conversions[target.seq] ?? []
            let ownTodo = space.hasOwnTodo(in: chat.id, seq: target.seq, server: serverConversions)
            let ownNote = space.hasOwnNote(in: chat.id, seq: target.seq, server: serverConversions)
            let files = ChatConversionPayload.attachments(for: target, in: timeline.files)
            MessageActionSheet(
                message: target,
                mine: target.senderId == space.me,
                files: files,
                reactions: timeline.reactions[target.seq] ?? [],
                me: space.me,
                quickReactions: space.quickReactions,
                hasOwnTodo: ownTodo,
                hasOwnNote: ownNote,
                onQuickReact: { emoji in
                    space.rememberQuickReaction(emoji)
                    actionTarget = nil
                    Task { await react(to: target, emoji: emoji.reaction) }
                },
                onMoreEmoji: {
                    scheduleAfterActionSheet {
                        focused = false
                        emojis = false
                        reactionTarget = target
                    }
                },
                onSelectAction: { item in
                    handleMenuItem(item, message: target, files: files)
                },
                onDismiss: {
                    actionTarget = nil
                }
            )
            .preferredColorScheme(.light)
        }
        .sheet(isPresented: $searching) {
            ChatHistory(room: chat.id, live: timeline.messages)
                .preferredColorScheme(.light)
        }
        .sheet(isPresented: Binding(get: { conversionDetail != nil }, set: { if !$0 { conversionDetail = nil } })) {
            ConversionDetailSheet(items: conversionDetail ?? [], onOpenNote: { id in
                openingNoteID = id
            }, onOpenTask: { id in
                Task { await openTaskTarget(id) }
            }, roomId: chat.id, onCancelled: {
                notice = "已取消排队"
                Task { await refresh() }
            }, onMarkedDone: {
                latestPageEtag = nil
                showToast("已标记为已完成")
            })
            .preferredColorScheme(.light)
        }
        .sheet(item: $orcaPayload) { payload in
            let quotedBySeq = Dictionary(timeline.messages.map { ($0.seq, $0) }, uniquingKeysWith: { first, last in last })
            let allAttachments = OrcaHandoffFormatter.collectAttachments(
                for: payload.messages,
                attachments: timeline.files.values.flatMap { $0 },
                quotedMessages: quotedBySeq,
                includeQuotes: true
            )
            let existing = payload.messages.flatMap { m in
                (timeline.conversions[m.seq] ?? []).filter { $0.kind == .orca && $0.status != "revoked" }
            }
            OrcaDispatchSheet(
                roomId: chat.id,
                roomTitle: chat.name,
                isDirect: chat.direct,
                messages: payload.messages,
                attachments: allAttachments,
                quotedMessages: quotedBySeq,
                existingConversions: existing,
                onDispatched: { response in
                    exitSelection()
                    let seqs = response.dispatch.seqs.isEmpty ? payload.messages.map(\.seq) : response.dispatch.seqs
                    if !response.conversions.isEmpty {
                        timeline.applyConversions(response.conversions, for: seqs)
                        latestPageEtag = nil
                    }
                    notice = "已发往「\(response.dispatch.botName)」（排队中，在线时数秒内启动）"
                    Task { await refresh() }
                }
            )
            .preferredColorScheme(.light)
        }
        .sheet(isPresented: Binding(get: { openingNoteID != nil }, set: { if !$0 { openingNoteID = nil } })) {
            if let noteID = openingNoteID {
                NavigationStack {
                    NoteReader(id: noteID) { message in
                        openingNoteID = nil
                        showToast(message)
                    }
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("关闭") { openingNoteID = nil }
                        }
                    }
                }
                .preferredColorScheme(.light)
            }
        }
        .sheet(item: $aiLookupInput) { input in
            AiLookupSheet(initialInput: input)
                .preferredColorScheme(.light)
        }
        .sheet(item: $openingTodoDraft) { draft in
            PlannerEditor(title: "编辑任务", draft: draft) { value in
                TodoFields(draft: value, latest: space.todos.first { $0.id == draft.id })
            } save: { value in
                _ = try await space.saveTodoLocalFirst(value)
            }
            .preferredColorScheme(.light)
        }
        .sheet(item: $editing) { message in
            let current = timeline.messages.first { $0.seq == message.seq } ?? message
            let currentFiles = timeline.files[current.seq] ?? []
            ChatEditView(room: chat.id, message: current, files: currentFiles, refreshMessage: { await reloadMessage(message.seq) }) { change in
                confirm(change, message: message)
            }
            .preferredColorScheme(.light)
        }
        .alert("撤回这条消息？", isPresented: Binding(get: { recalling != nil }, set: { if !$0 { recalling = nil } }),
               presenting: recalling) { message in
            Button("撤回", role: .destructive) { Task { await perform(.recall, on: message) } }
            Button("取消", role: .cancel) {}
        } message: { _ in Text("所有成员将无法再查看这条消息和附件。") }
        .alert(
            deleteConfirmation?.isBatch == true ? "删除选中的消息" : "删除消息",
            isPresented: Binding(
                get: { deleteConfirmation != nil },
                set: { if !$0 { deleteConfirmation = nil } }
            ),
            presenting: deleteConfirmation
        ) { confirmation in
            Button("删除", role: .destructive) {
                Task { await performDelete(confirmation) }
            }
            .disabled(deletingMessages)
            Button("取消", role: .cancel) {}
        } message: { confirmation in
            if confirmation.isBatch {
                Text(
                    chat.direct
                        ? "确定删除选中的 \(confirmation.seqs.count) 条消息？删除后将在双方聊天界面不再显示，原始记录仍会在服务端保留。"
                        : "确定删除选中的 \(confirmation.seqs.count) 条消息？删除后将在群内所有成员聊天界面不再显示，原始记录仍会在服务端保留。"
                )
            } else {
                Text(
                    chat.direct
                        ? "删除后，双方聊天界面将不再显示该消息，原始记录仍会在服务端保留。"
                        : "删除后，群内所有成员聊天界面将不再显示该消息，原始记录仍会在服务端保留。"
                )
            }
        }
        .alert(notice ?? "", isPresented: Binding(get: { notice != nil }, set: { if !$0 { notice = nil } })) {
            Button("好", role: .cancel) {}
        }
        .task(id: "\(chat.id)-\(status.isSelfChat)") {
            if let fetched = try? await space.api.groupBots(chat.id) {
                let effective = OrcaTwinPresentation.visibleBots(
                    fetched,
                    isDirect: chat.direct,
                    isSelfChat: status.isSelfChat
                )
                bots = effective
                space.storeBots(effective, in: chat.id)
            }
        }
        .sheet(isPresented: $showingPresenceDetail) {
            if let peer = status.peer {
                DirectPresenceDetailSheet(
                    roomId: chat.id,
                    peerName: chat.name,
                    peerId: peer.memberId,
                    avatarVersion: peer.avatarVersion,
                    presence: space.inboxError == nil ? status.presence : nil,
                    fallbackOnline: space.inboxError == nil ? status.online : nil,
                    fallbackActivity: space.inboxError == nil ? status.activity : nil,
                    mine: status.mine,
                    peer: peer,
                    canShowRhythm: status.canShowDirectRhythm,
                    onOpenStudy: { Task { @MainActor in try? await Task.sleep(for: .milliseconds(500)); showingWeReadStudy = true } },
                    onQuickChatDraft: { text in
                        guard draft.voice == nil else { notice = "请先处理输入框里的语音"; return }
                        draft.text = WeReadPresentation.mergeQuickChatDraft(existing: draft.text, opening: text)
                        draft.revise(); emojis = false
                        Task { @MainActor in try? await Task.sleep(for: .milliseconds(350)); focused = true }
                    }
                )
                .environmentObject(space)
            }
        }
        .sheet(isPresented: $showingWeReadStudy) {
            NavigationStack { WeReadStudyView().toolbar { ToolbarItem(placement: .topBarTrailing) { Button("完成") { showingWeReadStudy = false } } } }
                .environmentObject(space).preferredColorScheme(.light)
        }
        .sheet(isPresented: $showingGroupTwins) {
            GroupTwinsSheet(
                roomId: chat.id,
                roomTitle: chat.name,
                isDirect: chat.direct,
                peerName: status.peer?.name ?? chat.name,
                initialBots: bots,
                people: space.participants(in: chat.id)
            ) { updated in
                bots = OrcaTwinPresentation.visibleBots(
                    updated,
                    isDirect: chat.direct,
                    isSelfChat: status.isSelfChat
                )
            }
            .preferredColorScheme(.light)
        }
        .sheet(item: $reactionTarget) { message in
            VStack(spacing: 14) {
                Text(message.summary).lineLimit(1).font(.subheadline).foregroundStyle(.secondary)
                EmojiPanel(selected: Set((timeline.reactions[message.seq] ?? []).filter { $0.memberId == space.me }.map(\.emoji)), responding: true) { emoji in
                    reactionTarget = nil
                    Task { await react(to: message, emoji: emoji) }
                }
            }.padding(.top, 26).padding(.horizontal, 10)
             .presentationDetents([.medium]).presentationDragIndicator(.visible)
             .preferredColorScheme(.light)
        }
        .navigationDestination(item: $activeBranch) { destination in
            ChatBranchView(
                destination: destination,
                bots: bots,
                onSummaryUpdated: { updated in
                    applyLocalThreadSummary(updated)
                },
                onJumpToRoot: { rootSeq in
                    jumpFromBranchToRoot(seq: rootSeq)
                }
            )
            .environmentObject(space)
        }
    }

    private var titledConversation: some View {
        conversationSheets
        .navigationTitle(selecting ? "已选 \(selectedSeqs.count) 条" : chat.name)
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(selecting)
        .toolbar {
            if selecting {
                ToolbarItem(placement: .topBarLeading) {
                    Button("取消") { exitSelection() }
                        .disabled(batchBusy)
                }
            } else {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if !chat.direct {
                        Button {
                            focused = false
                            emojis = false
                            showingGroupTwins = true
                        } label: {
                            Image(systemName: "sparkles")
                        }
                        .accessibilityLabel("群数字分身")
                        .accessibilityIdentifier("groupTwinsButton")
                    } else {
                        Button {
                            focused = false
                            emojis = false
                            showingGroupTwins = true
                        } label: {
                            Image(systemName: "sparkles")
                        }
                        .accessibilityLabel(status.isSelfChat ? "我的分身" : "数字分身")
                        .accessibilityIdentifier("directTwinsButton")
                    }
                    Button { focused = false; searching = true } label: { Image(systemName: "magnifyingglass") }
                        .accessibilityLabel("查找聊天记录").disabled(requesting)
                }
                if status.isSelfChat {
                    ToolbarItem(placement: .principal) {
                        HStack(spacing: 6) {
                            Text(chat.name)
                                .font(.headline)
                                .foregroundStyle(FeishuSheetPalette.ink)
                                .lineLimit(1)
                            Text("我")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(Color.wao)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 1.5)
                                .background(Color.wao.opacity(0.10), in: Capsule())
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityLabel("\(chat.name)，我")
                        .accessibilityIdentifier("selfChatHeaderTitle")
                    }
                } else if chat.direct, status.peer != nil {
                    ToolbarItem(placement: .principal) {
                        DirectPresenceHeaderTitle(
                            title: chat.name,
                            presence: space.inboxError == nil ? status.presence : nil,
                            fallbackOnline: space.inboxError == nil ? status.online : nil,
                            fallbackActivity: space.inboxError == nil ? status.activity : nil,
                            typingText: headerTypingText,
                            onTap: {
                                focused = false
                                emojis = false
                                showingPresenceDetail = true
                            }
                        )
                    }
                } else if !chat.direct {
                    ToolbarItem(placement: .principal) {
                        GroupConversationHeaderTitle(
                            title: chat.name,
                            typingText: headerTypingText
                        )
                    }
                }
            }
        }
        .background(FeishuSheetPalette.background)
    }

    var body: some View {
        titledConversation
        .task(id: "\(phase == .active)-\(space.network.isOnline)") {
            guard phase == .active else { return }
            if restoring {
                do {
                    draft = try space.restoreChat(chat.id)
                    lastObservedDraftText = draft.text
                    restoring = false
                }
                catch { storageError = "无法读取本机草稿，请稍后重新打开对话" }
            }
            guard space.network.isOnline else { return }
            var unchangedRounds = 0
            while !Task.isCancelled {
                let changed = await refresh()
                unchangedRounds = changed ? 0 : unchangedRounds + 1
                let delay = (hasActiveOrcaTwin || hasActiveDirectCall)
                    ? 2.0
                    : PollingBackoff.conversationSeconds(unchangedRounds: unchangedRounds)
                try? await Task.sleep(for: .seconds(delay))
            }
        }
        .task(id: "\(chat.id)-\(phase == .active)-\(space.network.isOnline)-\(status.isSelfChat)-typing") {
            guard !status.isSelfChat, phase == .active, space.network.isOnline else { return }
            await space.refreshRoomTyping(roomId: chat.id)
        }
        .task(id: "\(chat.id)-\(phase == .active)-\(space.network.isOnline)-\(status.isSelfChat)-directMedia") {
            guard chat.direct, !status.isSelfChat, phase == .active, space.network.isOnline else { return }
            await space.refreshDirectMediaState(roomId: chat.id)
        }
        .onChange(of: space.inboxRevision) {
            guard visible, phase == .active, space.network.isOnline,
                  let room = space.inbox.rooms.first(where: { $0.id == chat.id }) else { return }
            let localLast = timeline.messages.last?.seq ?? 0
            guard room.lastSeq > localLast || (ready && room.lastSeq < localLast) else { return }
            if loading { refreshRequested = true }
            else { Task { await refresh() } }
        }
        .onChange(of: space.network.reconnectCount) {
            guard visible, phase == .active, space.network.isOnline else { return }
            if loading { refreshRequested = true }
            else { Task { await refresh() } }
        }
        .onChange(of: space.conversionEventTick) {
            guard visible, phase == .active else { return }
            let updates = space.conversionUpdates(for: chat.id, after: lastAppliedConversionTick)
            lastAppliedConversionTick = space.conversionEventTick
            guard !updates.isEmpty else { return }
            latestPageEtag = nil
            var needsRefresh = false
            var updatedSeqs = Set<Int>()
            for entry in updates {
                if let items = entry.update.items {
                    timeline.applyConversions(items, for: entry.update.seqs)
                    updatedSeqs.formUnion(entry.update.seqs)
                } else {
                    needsRefresh = true
                }
            }
            if !updatedSeqs.isEmpty {
                space.storeTimeline(timeline, in: chat.id)
                if let detail = conversionDetail,
                   let detailSeq = detail.first?.seq,
                   let detailKind = detail.first?.kind,
                   updatedSeqs.contains(detailSeq) {
                    let refreshed = space.effectiveConversions(
                        in: chat.id,
                        seq: detailSeq,
                        server: timeline.conversions[detailSeq] ?? []
                    ).filter { $0.kind == detailKind }
                    conversionDetail = refreshed.isEmpty ? nil : refreshed
                }
            }
            if needsRefresh {
                if loading { refreshRequested = true }
                else { Task { await refresh() } }
            }
        }
        .onChange(of: space.messageUpdateTick) {
            guard visible, phase == .active, let event = space.lastMessageUpdateEvent, event.roomId == chat.id else { return }
            if event.action == "deleted" {
                let removed = Set(event.seqs.filter { $0 > 0 })
                if !removed.isEmpty {
                    reactionRevision += 1
                    timeline.removeDeleted(seqs: removed)
                    space.storeTimeline(timeline, in: chat.id)
                    handleRemovedMessages(removed)
                }
            } else if timeline.applyMessageUpdate(event) {
                space.storeTimeline(timeline, in: chat.id)
            }
            latestPageEtag = nil
            if loading { refreshRequested = true }
            else { Task { await refresh() } }
        }
        .onChange(of: space.threadSummaryTick) {
            guard visible, phase == .active else { return }
            let updates = space.threadSummaryUpdates(for: chat.id, after: lastAppliedThreadSummaryTick)
            lastAppliedThreadSummaryTick = space.threadSummaryTick
            guard !updates.isEmpty else { return }
            var changed = false
            for entry in updates {
                if timeline.applyThreadSummary(entry.event) {
                    changed = true
                }
            }
            if changed {
                latestPageEtag = nil
                space.storeTimeline(timeline, in: chat.id)
            }
        }
        .onAppear {
            visible = true
            space.activeChat = chat.id
            lastAppliedThreadSummaryTick = space.threadSummaryTick
            if ready && space.pendingChatJump?.roomId != chat.id {
                markReadIfEligible()
            }
        }
        .onChange(of: accepted) {
            guard visible, !accepted.isEmpty else { return }
            if loading { refreshRequested = true }
            else { Task { await refresh() } }
        }
        .onChange(of: visible && !showCamera && capture != nil) {
            guard visible, !showCamera, let captured = capture else { return }
            capture = nil
            Task { await prepareMedia([], capture: captured) }
        }
        .onDisappear {
            audio.stop()
            space.stopOutgoingTyping(roomId: chat.id)
            space.thumbnails.cancelPending(prefix: "received/\(chat.id)/")
            persist()
            let flushedRead = markReadIfEligible(allowingDisappear: true)
            visible = false
            space.leaveChat(chat.id)
            if !flushedRead {
                Task { await space.refreshInbox() }
            }
        }
        .task(id: draft.nonce) {
            if !draft.media.isEmpty || draft.voice != nil {
                do { try await Task.sleep(for: .milliseconds(320)) } catch { return }
            }
            if !Task.isCancelled && !draft.isEmpty { persist() }
        }
        .onChange(of: draft.text) { _, newValue in
            guard visible, !restoring, phase == .active, newValue != lastObservedDraftText else { return }
            lastObservedDraftText = newValue
            space.handleDraftTypingChanged(
                roomId: chat.id,
                text: newValue,
                isComposing: composing,
                isSelfChat: status.isSelfChat
            )
        }
        .onChange(of: composing) { _, isComposing in
            guard visible, !restoring, phase == .active else { return }
            space.handleDraftTypingChanged(
                roomId: chat.id,
                text: draft.text,
                isComposing: isComposing,
                isSelfChat: status.isSelfChat
            )
        }
        .onChange(of: draft.isEmpty) { if draft.isEmpty { persist() } }
        .onChange(of: phase) {
            if phase != .active {
                focused = false
                actionTarget = nil
                audio.stop()
                space.stopOutgoingTyping(roomId: chat.id)
                persist()
            }
        }
        .onChange(of: selecting) {
            if selecting {
                actionTarget = nil
            }
        }
        .onChange(of: atEnd) { if atEnd { markReadIfEligible() } }
        .onChange(of: latestVisibleSeq) {
            if let latestSeq = timeline.messages.last?.seq, latestVisibleSeq == latestSeq {
                markReadIfEligible()
            }
        }
        .task(id: picker) { if !picker.isEmpty { await prepareMedia(picker) } }
        .onChange(of: focused) { if focused { emojis = false } }
    }

    private func messageBubbleRow(
        _ message: Message,
        current: ChatStatus,
        botVersions: [String: Int]
    ) -> some View {
        let serverConversions = timeline.conversions[message.seq] ?? []
        let effectiveConvs = space.effectiveConversions(in: chat.id, seq: message.seq, server: serverConversions)
        let ownTodo = space.hasOwnTodo(in: chat.id, seq: message.seq, server: serverConversions)
        return MessageBubble(
            message: message,
            mine: message.senderId == space.me,
            receipt: message.senderId == space.me ? current.receipt(for: message.seq) : nil,
            room: chat.id,
            files: timeline.files[message.seq] ?? [],
            reactions: timeline.reactions[message.seq] ?? [],
            openPhoto: { file in
                focused = false
                gallery = ChatGallery(timeline: timeline, opening: file)
            },
            showReactions: { focused = false; emojis = false; reactionTarget = message },
            toggle: { emoji in Task { await react(to: message, emoji: emoji) } },
            botVersion: botVersions[message.senderId],
            action: { handle($0, message: message) },
            canRestore: recovered[message.seq] != nil,
            conversions: effectiveConvs,
            hasOwnTodo: ownTodo,
            onSelectConversions: { handleConversionTap($0) },
            selecting: selecting,
            isSelected: selectedSeqs.contains(message.seq),
            onToggleSelect: { toggleSelection(message.seq) },
            isActionHighlighted: actionTarget?.seq == message.seq,
            onOpenMenu: { openActionMenu(for: message) },
            twinActionBusy: twinActionBusy,
            onCancelTwin: { dispatchId in Task { await cancelOrcaTwin(dispatchId: dispatchId) } },
            onRetryTwin: { dispatchId in Task { await retryOrcaTwin(dispatchId: dispatchId) } },
            onCopyTwin: {
                ChatMessageClipboard.copyText(message.body)
                showToast("已复制分身回复")
            },
            collectingWeReadQuote: processing.contains(message.seq),
            onCollectWeReadQuote: { payload in
                Task { await collectWeReadQuote(payload, message: message) }
            },
            onDeletedQuoteTap: {
                showToast("原消息已删除")
            },
            onOpenBranch: {
                openBranch(for: message)
            },
            onOpenDirectCall: { record in
                openDirectMediaStage(for: record)
            }
        ) {
            beginReply(to: message)
        }
        .background {
            if highlightedJumpSeq == message.seq {
                ChatJumpHighlightBackdrop(token: highlightedJumpToken)
            }
        }
        .overlay(alignment: .topTrailing) {
            if highlightedJumpSeq == message.seq {
                Color.clear
                    .frame(width: 1, height: 1)
                    .allowsHitTesting(false)
                    .accessibilityElement()
                    .accessibilityLabel("已定位到原消息")
                    .accessibilityIdentifier("chatJumpHighlight-\(message.seq)")
            }
        }
        .id(message.seq)
    }

    private func requestScrollToBottom(animated: Bool) {
        scrollToBottomCommand = ChatScrollToBottomCommand(
            token: scrollToBottomCommand.token + 1,
            animated: animated
        )
    }

    private func buildTimelineRows(
        current: ChatStatus,
        botVersions: [String: Int]
    ) -> [ChatTimelineRow] {
        let grouped = Dictionary(grouping: pending) { entry -> Int? in
            guard let seq = entry.beforeSequence, timeline.messages.contains(where: { $0.seq == seq }) else { return nil }
            return seq
        }
        var rows: [ChatTimelineRow] = []
        rows.reserveCapacity(timeline.messages.count + pending.count + (timeline.hasEarlier ? 1 : 0))

        if timeline.hasEarlier {
            var h = Hasher()
            h.combine(loadingEarlier)
            h.combine(loading)
            rows.append(
                ChatTimelineRow(
                    id: .loadEarlier,
                    cacheRowId: "\(chat.id):earlier",
                    fingerprint: h.finalize(),
                    estimatedHeight: 44,
                    kind: .loadEarlier
                )
            )
        }

        let estimatedWidth = 390.0

        func appendPending(_ entries: [OutgoingMessage]) {
            for entry in entries {
                var h = Hasher()
                h.combine(entry.id)
                h.combine(entry.draft.nonce)
                h.combine(entry.draft.text)
                h.combine(entry.draft.media.count)
                h.combine(entry.draft.voiceSeconds)
                h.combine(entry.failure)
                switch entry.state {
                case .waiting: h.combine(0)
                case .uploading(let p): h.combine(1); h.combine(p)
                case .failed: h.combine(2)
                case .accepted(let seq): h.combine(3); h.combine(seq)
                }
                rows.append(
                    ChatTimelineRow(
                        id: .pending(entry.id),
                        cacheRowId: "\(chat.id):p:\(entry.id)",
                        fingerprint: h.finalize(),
                        estimatedHeight: entry.draft.media.isEmpty ? 76 : 168,
                        kind: .pending(entry)
                    )
                )
            }
        }

        for message in timeline.messages {
            if let beforeRows = grouped[message.seq] {
                appendPending(beforeRows)
            }
            let files = timeline.files[message.seq] ?? []
            let reactions = timeline.reactions[message.seq] ?? []
            let serverConversions = timeline.conversions[message.seq] ?? []
            let effectiveConvs = space.effectiveConversions(in: chat.id, seq: message.seq, server: serverConversions)
            let ownTodo = space.hasOwnTodo(in: chat.id, seq: message.seq, server: serverConversions)
            let receipt = message.senderId == space.me ? current.receipt(for: message.seq) : nil
            let isSelected = selectedSeqs.contains(message.seq)
            let isActionHighlighted = actionTarget?.seq == message.seq
            let isJumpHighlighted = highlightedJumpSeq == message.seq
            let canRestore = recovered[message.seq] != nil
            let collectingQuote = processing.contains(message.seq)

            var h = Hasher()
            h.combine(message.seq)
            h.combine(message.revision)
            h.combine(message.recalled)
            h.combine(message.body)
            h.combine(message.richBody)
            h.combine(message.quotePreview)
            h.combine(message.isQuoteDeleted)
            h.combine(message.meta?.state?.rawValue)
            h.combine(message.meta?.dispatchId)
            h.combine(message.threadSummary?.replyCount)
            h.combine(message.threadSummary?.latestReplyAt)
            h.combine(receipt?.label)
            h.combine(receipt?.unread)
            h.combine(files.count)
            for f in files { h.combine(f.idx); h.combine(f.fileName) }
            h.combine(reactions.count)
            for r in reactions { h.combine(r.emoji); h.combine(r.memberId) }
            h.combine(effectiveConvs.count)
            for c in effectiveConvs { h.combine(c.kind.rawValue); h.combine(c.status); h.combine(c.targetId) }
            h.combine(ownTodo)
            h.combine(selecting)
            h.combine(isSelected)
            h.combine(isActionHighlighted)
            h.combine(isJumpHighlighted ? highlightedJumpToken : 0)
            h.combine(canRestore)
            h.combine(twinActionBusy)
            h.combine(collectingQuote)
            h.combine(botVersions[message.senderId])

            let fingerprint = h.finalize()
            let estimate = ChatRowHeightEstimator.estimateMessageHeight(
                message: message,
                files: files,
                reactionsCount: reactions.count,
                conversionsCount: effectiveConvs.count,
                containerWidth: estimatedWidth
            )
            let rowKind: ChatTimelineRow.Kind
            if ChatNativeEligibility.canUseNativeTextCell(
                message: message,
                files: files,
                reactionsCount: reactions.count,
                conversionsCount: effectiveConvs.count
            ) {
                let isBot = message.senderId.hasPrefix("bot:")
                let person = isBot ? nil : space.person(in: chat.id, member: message.senderId)
                let avatarSource = isBot ? String(message.senderId.dropFirst(4)) : message.senderId
                let avatarVersion = isBot ? botVersions[message.senderId] : person?.avatarVersion
                let avatarBotRoom = isBot ? chat.id : nil
                let avatarKey = "\(avatarBotRoom ?? "")-false-\(avatarVersion ?? 0)-\(avatarSource)"
                let props = ChatNativeMessageProps(
                    seq: message.seq,
                    mine: message.senderId == space.me,
                    author: message.author,
                    senderId: message.senderId,
                    isBot: isBot,
                    botVersion: botVersions[message.senderId],
                    avatarSource: avatarSource,
                    avatarVersion: avatarVersion,
                    avatarBotRoom: avatarBotRoom,
                    avatarKey: avatarKey,
                    body: message.body,
                    richBody: message.richBody,
                    shortTime: message.createdAt.shortTime,
                    revision: message.revision,
                    quotePreview: message.quotePreview,
                    isQuoteDeleted: message.isQuoteDeleted,
                    receiptLabel: receipt?.label,
                    receiptUnread: receipt?.unread ?? 0,
                    selecting: selecting,
                    isSelected: isSelected,
                    isActionHighlighted: isActionHighlighted,
                    isJumpHighlighted: isJumpHighlighted,
                    fingerprint: fingerprint
                )
                rowKind = .nativeText(message, props)
            } else {
                rowKind = .richMessage(message, files)
            }
            rows.append(
                ChatTimelineRow(
                    id: .message(message.seq),
                    cacheRowId: "\(chat.id):m:\(message.seq)",
                    fingerprint: fingerprint,
                    estimatedHeight: estimate,
                    kind: rowKind
                )
            )
        }

        appendPending(grouped[nil] ?? [])
        return rows
    }

    private var history: some View {
        let current = status
        let botVersions = Dictionary(bots.map { ("bot:" + $0.id, $0.avatarVersion) }, uniquingKeysWith: { first, _ in first })
        let rows = buildTimelineRows(current: current, botVersions: botVersions)
        let latestSeq = timeline.messages.last?.seq
        let isJumpingToHistory = highlightedJumpSeq != nil || jumpingToAnchor || space.pendingChatJump?.roomId == chat.id

        return ChatTimelineTableView(
            roomId: chat.id,
            rows: rows,
            latestMessageSeq: latestSeq,
            ready: ready,
            isLoadingEarlier: loadingEarlier,
            isJumpingToHistory: isJumpingToHistory,
            dismissKeyboardOnTap: focused || emojis,
            scrollToBottomCommand: scrollToBottomCommand,
            jumpToSeqCommand: jumpToSeqCommand,
            onViewportStateChanged: { nextAtEnd, nextLatestVisibleSeq in
                if atEnd != nextAtEnd {
                    atEnd = nextAtEnd
                }
                if latestVisibleSeq != nextLatestVisibleSeq {
                    latestVisibleSeq = nextLatestVisibleSeq
                }
            },
            onBackgroundTap: {
                if focused {
                    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder),
                                                    to: nil, from: nil, for: nil)
                    focused = false
                }
                emojis = false
            },
            nativeCallbacks: { message in
                ChatNativeMessageCallbacks(
                    onOpenMenu: { openActionMenu(for: message) },
                    onShowReactions: {
                        focused = false
                        emojis = false
                        reactionTarget = message
                    },
                    onToggleSelect: { toggleSelection(message.seq) },
                    onDeletedQuoteTap: { showToast("原消息已删除") }
                )
            }
        ) { row in
            switch row.kind {
            case .loadEarlier:
                HStack {
                    Spacer(minLength: 0)
                    Button {
                        Task { await refresh(earlier: true) }
                    } label: {
                        HStack(spacing: 6) {
                            if loadingEarlier { ProgressView().controlSize(.small) }
                            Text(loadingEarlier ? "正在加载更早的消息…" : "加载更早的消息")
                        }
                    }
                    .font(.footnote)
                    .disabled(loading)
                    Spacer(minLength: 0)
                }
            case .nativeText(let message, _), .richMessage(let message, _):
                messageBubbleRow(message, current: current, botVersions: botVersions)
            case .pending(let entry):
                PendingBubble(room: chat.id, entry: entry, retry: {
                    space.retry(entry.id, in: chat.id)
                    requestScrollToBottom(animated: true)
                }) {
                    do { try space.discardFailed(entry.id, in: chat.id) }
                    catch { storageError = "无法删除本机消息" }
                }
            }
        }
        .overlay {
            if timeline.messages.isEmpty && pending.isEmpty && error == nil {
                if ready { Text("发条消息，聊一聊").foregroundStyle(.secondary) }
                else { ProgressView() }
            }
        }
        .overlay(alignment: .bottomTrailing) {
            if viewingAnchorWindow || ConversationTimelineLayout.shouldShowJumpToBottom(
                atEnd: atEnd,
                ready: ready,
                hasMessages: !timeline.messages.isEmpty || !pending.isEmpty
            ) {
                Button {
                    if viewingAnchorWindow {
                        viewingAnchorWindow = false
                        latestPageEtag = nil
                        Task {
                            await refresh()
                            requestScrollToBottom(animated: true)
                        }
                    } else {
                        requestScrollToBottom(animated: true)
                    }
                } label: {
                    Image(systemName: "arrow.down").padding(12).background(.regularMaterial, in: Circle())
                }.accessibilityLabel("回到最新消息").padding(12)
            }
        }
        .onChange(of: ready) {
            guard ready else { return }
            if let target = space.pendingChatJump, target.roomId == chat.id {
                applyPendingChatJump(target)
            }
        }
        .onChange(of: space.pendingChatJump) { _, target in
            guard ready, let target, target.roomId == chat.id else { return }
            applyPendingChatJump(target)
        }
        .onAppear {
            if ready, let target = space.pendingChatJump, target.roomId == chat.id {
                applyPendingChatJump(target)
            }
        }
        .onChange(of: focused) { if focused && atEnd { requestScrollToBottom(animated: true) } }
        .onChange(of: activeMention != nil) {
            if activeMention != nil && atEnd { requestScrollToBottom(animated: true) }
        }
    }

    private func applyPendingChatJump(_ target: Workspace.ChatJumpTarget) {
        space.pendingChatJump = nil
        Task { @MainActor in
            await jumpToMessage(
                seq: target.seq,
                highlightMilliseconds: ChatBranchPresentation.rootJumpHighlightDurationMilliseconds
            )
        }
    }

    private func jumpFromBranchToRoot(seq: Int) {
        activeBranch = nil
        Task { @MainActor in
            await jumpToMessage(
                seq: seq,
                highlightMilliseconds: ChatBranchPresentation.rootJumpHighlightDurationMilliseconds,
                afterPopDelayMs: 260
            )
        }
    }

    @MainActor
    private func jumpToMessage(
        seq: Int,
        highlightMilliseconds: Int = ChatBranchPresentation.rootJumpHighlightDurationMilliseconds,
        afterPopDelayMs: Int = 0
    ) async {
        guard seq > 0 else { return }
        let start = ContinuousClock.now
        jumpingToAnchor = true
        defer { jumpingToAnchor = false }

        var isDisjointReload = false
        if !timeline.messages.contains(where: { $0.seq == seq }) {
            let before = ChatBranchPresentation.anchorFetchBeforeSeq(for: seq)
            do {
                let page = try await space.api.messages(chat.id, before: before)
                guard page.messages.contains(where: { $0.seq == seq && !$0.recalled }) else {
                    await sleepRemaining(since: start, targetMs: afterPopDelayMs)
                    showToast("原消息暂不可定位")
                    return
                }
                var next = timeline
                isDisjointReload = next.applyAnchorPage(page, before: before)
                timeline = next
                if isDisjointReload {
                    viewingAnchorWindow = true
                    latestPageEtag = nil
                } else {
                    space.storeTimeline(timeline, in: chat.id)
                }
            } catch {
                await sleepRemaining(since: start, targetMs: afterPopDelayMs)
                showToast("原消息暂不可定位")
                return
            }
        }

        await sleepRemaining(since: start, targetMs: afterPopDelayMs)

        jumpToSeqToken += 1
        jumpToSeqCommand = ChatJumpToSeqCommand(
            token: jumpToSeqToken,
            seq: seq,
            animated: !isDisjointReload
        )
        highlightedJumpToken += 1
        let activeToken = highlightedJumpToken
        highlightedJumpSeq = seq

        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(highlightMilliseconds + 50))
            if highlightedJumpToken == activeToken && highlightedJumpSeq == seq {
                highlightedJumpSeq = nil
            }
        }
    }

    private func sleepRemaining(since start: ContinuousClock.Instant, targetMs: Int) async {
        guard targetMs > 0 else { return }
        let elapsed = start.duration(to: ContinuousClock.now)
        let target = Duration.milliseconds(targetMs)
        if elapsed < target {
            try? await Task.sleep(for: target - elapsed)
        }
    }

    private func handle(_ action: MessageBubble.Action, message: Message) {
        guard !processing.contains(message.seq), !restoring else { return }
        focused = false
        emojis = false
        switch action {
        case .edit: editing = message
        case .recall: recalling = message
        case .collect: Task { await perform(.collect, on: message) }
        case .note:
            Task { await saveMessageToNote(message) }
        case .restore:
            guard let text = recovered[message.seq] else { return }
            guard draft.voice == nil else { notice = "请先处理输入框里的语音"; return }
            draft.text += (draft.text.isEmpty ? "" : "\n") + text
            draft.revise()
            persist()
            recovered[message.seq] = nil
            focused = true
        case .orca:
            guard !message.recalled, message.seq > 0 else { return }
            orcaPayload = OrcaDispatchPayload(messages: [message])
        case .select:
            guard !message.recalled, message.seq > 0 else { return }
            selecting = true
            selectedSeqs = [message.seq]
        }
    }

    private func showToast(_ message: String) {
        withAnimation(.easeOut(duration: 0.2)) {
            toast = message
        }
    }

    private var deletableSelectedMessages: [Message] {
        timeline.messages
            .filter { selectedSeqs.contains($0.seq) && $0.seq > 0 }
            .sorted { $0.seq < $1.seq }
    }

    private var selectedMessages: [Message] {
        timeline.messages
            .filter { selectedSeqs.contains($0.seq) && !$0.recalled && $0.seq > 0 }
            .sorted { $0.seq < $1.seq }
    }

    private var actionableSelectedMessages: [Message] {
        selectedMessages.filter {
            !$0.body.trimmed.isEmpty || !ChatConversionPayload.attachments(for: $0, in: timeline.files).isEmpty
        }
    }

    private func toggleSelection(_ seq: Int) {
        guard seq > 0 else { return }
        if selectedSeqs.contains(seq) {
            selectedSeqs.remove(seq)
            return
        }
        if selectedSeqs.count >= Workspace.maxOrcaSelectMessages {
            notice = "单次最多选择 \(Workspace.maxOrcaSelectMessages) 条消息"
            return
        }
        selectedSeqs.insert(seq)
    }

    private func openActionMenu(for message: Message) {
        guard !selecting, message.seq > 0, !restoring else { return }
        if focused {
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder),
                                            to: nil, from: nil, for: nil)
            focused = false
        }
        emojis = false
        pendingMenuFollowUp = nil
        actionTarget = message
    }

    private func scheduleAfterActionSheet(_ work: @escaping () -> Void) {
        pendingMenuFollowUp = work
        actionTarget = nil
    }

    private func runPendingMenuFollowUp() {
        guard let followUp = pendingMenuFollowUp else { return }
        pendingMenuFollowUp = nil
        followUp()
    }

    private func handleMenuItem(_ item: ChatMessageMenuItem, message: Message, files: [Attachment]) {
        guard !restoring else { return }
        switch item.kind {
        case .copy:
            actionTarget = nil
            guard let copyKind = item.copyKind else { return }
            switch copyKind {
            case .text:
                ChatMessageClipboard.copyText(message.copyableText)
                showToast("已复制文字")
            case .plainTextStripped:
                ChatMessageClipboard.copyPlainText(for: message)
                showToast("已复制纯文本")
            case .markdownSource:
                ChatMessageClipboard.copyMarkdown(for: message)
                showToast("已复制 Markdown 原文")
            case .image:
                guard let imageAtt = files.first(where: \.isImage) else { return }
                Task {
                    do {
                        let image = try await ChatMessageClipboard.loadOriginalImage(
                            room: chat.id,
                            attachment: imageAtt,
                            space: space
                        )
                        ChatMessageClipboard.copyImage(image)
                        showToast("已复制图片")
                    } catch {
                        notice = "复制图片失败：" + error.localizedDescription
                    }
                }
            case .fileName:
                guard let name = files.first(where: { !$0.isAudioOrVideo && !$0.fileName.trimmed.isEmpty })?.fileName else { return }
                ChatMessageClipboard.copyText(name)
                showToast("已复制文件名")
            }
        case .copyMarkdown:
            actionTarget = nil
            ChatMessageClipboard.copyMarkdown(for: message)
            showToast("已复制 Markdown 原文")
        case .copyLink:
            actionTarget = nil
            if let url = ChatMessageMenuModel.messageLinkURL(baseURL: space.api.baseURL, roomId: chat.id, seq: message.seq) {
                ChatMessageClipboard.copyText(url)
                showToast("已复制消息链接")
            }
        case .reply:
            scheduleAfterActionSheet {
                beginReply(to: message)
            }
        case .branchReply:
            scheduleAfterActionSheet {
                openBranch(for: message)
            }
        case .orca:
            scheduleAfterActionSheet {
                handle(.orca, message: message)
            }
        case .select:
            actionTarget = nil
            handle(.select, message: message)
        case .aiExplain:
            scheduleAfterActionSheet {
                aiLookupInput = AiLookupInitialInput.fromChatMessage(message.copyableText)
            }
        case .collect:
            actionTarget = nil
            handle(.collect, message: message)
        case .note:
            scheduleAfterActionSheet {
                handle(.note, message: message)
            }
        case .edit:
            scheduleAfterActionSheet {
                handle(.edit, message: message)
            }
        case .recall:
            scheduleAfterActionSheet {
                handle(.recall, message: message)
            }
        case .delete:
            scheduleAfterActionSheet {
                guard message.seq > 0, !deletingMessages, !processing.contains(message.seq) else { return }
                focused = false
                emojis = false
                deleteConfirmation = DeleteConfirmation(seqs: [message.seq], isBatch: false)
            }
        }
    }

    private func handleRemovedMessages(_ removedSeqs: Set<Int>) {
        guard !removedSeqs.isEmpty else { return }
        selectedSeqs.subtract(removedSeqs)
        if let editingTarget = editing, removedSeqs.contains(editingTarget.seq) {
            editing = nil
            showToast("正在编辑的消息已删除")
        }
        if let action = actionTarget, removedSeqs.contains(action.seq) {
            actionTarget = nil
        }
        if let reaction = reactionTarget, removedSeqs.contains(reaction.seq) {
            reactionTarget = nil
        }
        if let recall = recalling, removedSeqs.contains(recall.seq) {
            recalling = nil
        }
        if let branch = activeBranch, removedSeqs.contains(branch.rootSeq) {
            activeBranch = nil
        }
        if let replySeq = draft.reply, removedSeqs.contains(replySeq) {
            draft.reply = nil
            draft.quote = nil
            draft.revise()
            persist()
            showToast("原消息已删除，已取消引用")
        }
    }

    private func performDelete(_ confirmation: DeleteConfirmation) async {
        let targets = Array(Set(confirmation.seqs.filter { $0 > 0 })).sorted()
        guard !targets.isEmpty, !deletingMessages else { return }
        deletingMessages = true
        if confirmation.isBatch {
            batchBusy = true
            batchAction = .delete
        }
        processing.formUnion(targets)
        defer {
            deletingMessages = false
            if confirmation.isBatch {
                batchBusy = false
                batchAction = nil
            }
            processing.subtract(targets)
        }
        do {
            let result = try await space.deleteMessages(in: chat.id, seqs: targets)
            let removed = result.allRemovedSeqs.isEmpty ? Set(targets) : result.allRemovedSeqs
            latestPageEtag = nil
            reactionRevision += 1
            timeline.removeDeleted(seqs: removed)
            space.storeTimeline(timeline, in: chat.id)
            handleRemovedMessages(removed)
            if confirmation.isBatch || selecting {
                exitSelection()
            }
            showToast(removed.count > 1 ? "已删除 \(removed.count) 条消息" : "已删除消息")
        } catch {
            notice = Workspace.deleteErrorMessage(for: error)
        }
    }

    private func exitSelection() {
        selecting = false
        selectedSeqs = []
        actionTarget = nil
    }

    private var selectionBar: some View {
        let actionable = actionableSelectedMessages
        let orcaBatch = selectedMessages
        let deletable = deletableSelectedMessages
        let isBusy = batchBusy || deletingMessages
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        return HStack(spacing: 6) {
            Button {
                let batch = actionable
                guard !batch.isEmpty, !isBusy else { return }
                batchBusy = true
                batchAction = .note
                Task {
                    defer {
                        batchBusy = false
                        batchAction = nil
                    }
                    do {
                        let msg = try await space.collectMessagesToNote(
                            batch,
                            in: chat.id,
                            roomTitle: chat.name,
                            attachmentsBySeq: timeline.files
                        )
                        exitSelection()
                        showToast(msg)
                    } catch {
                        notice = "转小记失败：" + error.localizedDescription
                    }
                }
            } label: {
                VStack(spacing: 3) {
                    if batchBusy && batchAction == .note {
                        ProgressView().controlSize(.small).tint(.white)
                    } else {
                        Image(systemName: "note.text")
                            .font(.system(size: 15, weight: .medium))
                    }
                    Text("转小记 (\(actionable.count))")
                        .font(.system(size: 11.5, weight: .medium))
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                }
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity, minHeight: 48)
                .padding(.horizontal, 4)
                .background(
                    (actionable.isEmpty || isBusy) ? Color.wao.opacity(0.38) : Color.wao,
                    in: shape
                )
                .contentShape(shape)
            }
            .buttonStyle(.plain)
            .disabled(actionable.isEmpty || isBusy)
            .accessibilityIdentifier("batchSaveToNote")

            Button {
                let batch = actionable
                guard !batch.isEmpty, !isBusy else { return }
                batchBusy = true
                batchAction = .todo
                Task {
                    defer {
                        batchBusy = false
                        batchAction = nil
                    }
                    do {
                        let msg = try await space.collectMessagesToTodo(
                            batch,
                            in: chat.id,
                            roomTitle: chat.name,
                            attachmentsBySeq: timeline.files
                        )
                        exitSelection()
                        showToast(msg)
                    } catch {
                        notice = "转任务失败：" + error.localizedDescription
                    }
                }
            } label: {
                VStack(spacing: 3) {
                    if batchBusy && batchAction == .todo {
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: "checkmark.square")
                            .font(.system(size: 15, weight: .medium))
                    }
                    Text("转任务 (\(actionable.count))")
                        .font(.system(size: 11.5, weight: .medium))
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                }
                .foregroundStyle((actionable.isEmpty || isBusy) ? Color.secondary : Color.primary)
                .frame(maxWidth: .infinity, minHeight: 48)
                .padding(.horizontal, 4)
                .background(Color(.secondarySystemFill), in: shape)
                .contentShape(shape)
            }
            .buttonStyle(.plain)
            .disabled(actionable.isEmpty || isBusy)
            .accessibilityIdentifier("batchSaveToTodo")

            Button {
                let batch = orcaBatch
                guard !batch.isEmpty, !isBusy else { return }
                orcaPayload = OrcaDispatchPayload(messages: batch)
            } label: {
                VStack(spacing: 3) {
                    Image(systemName: "terminal")
                        .font(.system(size: 15, weight: .medium))
                    Text("转 Orca (\(orcaBatch.count))")
                        .font(.system(size: 11.5, weight: .medium))
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                }
                .foregroundStyle((orcaBatch.isEmpty || isBusy) ? Color.secondary : Color.primary)
                .frame(maxWidth: .infinity, minHeight: 48)
                .padding(.horizontal, 4)
                .background(Color(.secondarySystemFill), in: shape)
                .contentShape(shape)
            }
            .buttonStyle(.plain)
            .disabled(orcaBatch.isEmpty || isBusy)
            .accessibilityIdentifier("batchSendToOrca")

            Button {
                let batch = deletable
                guard !batch.isEmpty, !isBusy else { return }
                deleteConfirmation = DeleteConfirmation(seqs: batch.map(\.seq), isBatch: true)
            } label: {
                let disabled = deletable.isEmpty || isBusy
                VStack(spacing: 3) {
                    if batchBusy && batchAction == .delete {
                        ProgressView().controlSize(.small).tint(FeishuSheetPalette.destructive)
                    } else {
                        Image(systemName: "trash")
                            .font(.system(size: 15, weight: .medium))
                    }
                    Text("删除 (\(deletable.count))")
                        .font(.system(size: 11.5, weight: .medium))
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                }
                .foregroundStyle(disabled ? FeishuSheetPalette.destructive.opacity(0.42) : FeishuSheetPalette.destructive)
                .frame(maxWidth: .infinity, minHeight: 48)
                .padding(.horizontal, 4)
                .background(FeishuSheetPalette.destructive.opacity(disabled ? 0.06 : 0.11), in: shape)
                .overlay {
                    shape.stroke(FeishuSheetPalette.destructive.opacity(disabled ? 0.14 : 0.28), lineWidth: 0.75)
                }
                .contentShape(shape)
            }
            .buttonStyle(.plain)
            .disabled(deletable.isEmpty || isBusy)
            .accessibilityIdentifier("batchDeleteMessages")
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(.background)
        .overlay(alignment: .top) { Divider() }
    }

    private func handleConversionTap(_ items: [MessageConversionItem]) {
        guard !items.isEmpty else { return }
        if items.count == 1, let only = items.first, only.kind != .orca, only.accessible, let targetId = only.targetId {
            switch only.kind {
            case .note:
                openingNoteID = targetId
            default:
                Task { await openTaskTarget(targetId) }
            }
            return
        }
        conversionDetail = items
    }

    private func openTaskTarget(_ taskId: String) async {
        if let local = space.pendingTodoDraft(id: taskId) {
            openingTodoDraft = local
            return
        }
        if let cached = space.todos.first(where: { $0.id == taskId }) {
            openingTodoDraft = TodoDraft(cached)
            return
        }
        if space.network.isOnline, let fetched: PhoneTodo = try? await space.api.get("/api/tasks/" + taskId) {
            openingTodoDraft = TodoDraft(fetched)
        } else {
            notice = "暂时无法打开该任务，请稍后刷新重试"
        }
    }

    /// 单条转小记 / 二次点击取消转小记：
    /// 已转小记时调用 cancelMessageConversion(deleteTarget=true) 同步取消并删除目标小记，失败回滚并轻提示；
    /// 未转小记时直接创建并以轻量 toast 反馈。
    private func saveMessageToNote(_ message: Message) async {
        guard processing.insert(message.seq).inserted else { return }
        defer { processing.remove(message.seq) }
        guard let current = timeline.messages.first(where: { $0.seq == message.seq }),
              !current.recalled else { return }
        let serverConversions = timeline.conversions[message.seq] ?? []
        if space.hasOwnNote(in: chat.id, seq: message.seq, server: serverConversions) {
            do {
                let msg = try await space.cancelMessageConversion(
                    room: chat.id,
                    seq: message.seq,
                    kind: .note,
                    serverConversions: serverConversions
                )
                latestPageEtag = nil
                showToast(msg)
            } catch {
                showToast("取消转小记失败：" + error.localizedDescription)
            }
            return
        }
        let files = ChatConversionPayload.attachments(for: current, in: timeline.files)
        guard !current.body.trimmed.isEmpty || !files.isEmpty else { return }
        do {
            let msg = try await space.collectMessagesToNote(
                [current],
                in: chat.id,
                roomTitle: chat.name,
                attachmentsBySeq: timeline.files
            )
            showToast(msg)
        } catch {
            notice = "转小记失败：" + error.localizedDescription + "，请稍后重试"
        }
    }

    private func collectWeReadQuote(_ payload: WeReadQuoteCardPayload, message: Message) async {
        guard processing.insert(message.seq).inserted else { return }
        defer { processing.remove(message.seq) }
        do {
            let msg = try await space.collectWeReadQuoteToNote(payload, roomId: chat.id, seq: message.seq)
            showToast(msg)
        } catch {
            notice = "收藏失败：" + error.localizedDescription
        }
    }

    private func perform(_ action: MessageBubble.Action, on message: Message) async {
        guard processing.insert(message.seq).inserted else { return }
        defer { processing.remove(message.seq) }
        do {
            if action == .collect {
                let serverConversions = timeline.conversions[message.seq] ?? []
                if space.hasOwnTodo(in: chat.id, seq: message.seq, server: serverConversions) {
                    do {
                        let msg = try await space.cancelMessageConversion(
                            room: chat.id,
                            seq: message.seq,
                            kind: .todo,
                            serverConversions: serverConversions
                        )
                        latestPageEtag = nil
                        showToast(msg)
                    } catch {
                        showToast("取消转待办失败：" + error.localizedDescription)
                    }
                    return
                }
                let files = ChatConversionPayload.attachments(for: message, in: timeline.files)
                let msg = try await space.collectMessageToTodo(
                    message,
                    in: chat.id,
                    roomTitle: chat.name,
                    attachments: files
                )
                showToast(msg)
            } else if action == .recall {
                try await space.api.change(chat.id, message: message, edit: nil)
                if !message.body.isEmpty { recovered[message.seq] = message.draftText }
                try? space.drafts.storeEdit(nil, room: chat.id, seq: message.seq)
                confirm(MessageChange(message, edit: nil), message: message)
            }
        } catch {
            notice = action == .collect ? "未确认创建结果，请先检查收集箱。"+error.localizedDescription : error.localizedDescription
            if action == .recall { await reloadMessage(message.seq) }
        }
    }

    // Older edits can fall outside the latest page returned by polling.
    private func reloadMessage(_ seq: Int) async {
        latestPageEtag = nil
        guard let page = try? await space.api.messages(chat.id, before: seq + 1) else { return }
        guard let current = page.messages.first(where: { $0.seq == seq }) else {
            reactionRevision += 1
            if timeline.removeDeleted(seqs: [seq]) {
                space.storeTimeline(timeline, in: chat.id)
                handleRemovedMessages([seq])
            }
            return
        }
        reactionRevision += 1
        timeline.upsert(MessagePage(reactions: page.reactions, messages: [current], attachments: page.attachments))
        space.storeTimeline(timeline, in: chat.id)
    }

    private func confirm(_ change: MessageChange, message: Message) {
        latestPageEtag = nil
        reactionRevision += 1
        timeline.confirm(change, seq: message.seq)
        if change.recall {
            space.clearConversions(room: chat.id, seq: message.seq)
        }
        space.storeTimeline(timeline, in: chat.id)
        if draft.reply == message.seq {
            draft.quote = change.recall
                ? "消息已撤回"
                : OrcaTwinPresentation.cleanEmbeddedQuote(String(change.body.prefix(120)))
            draft.revise()
        }
        if atEnd || message.seq == timeline.messages.last?.seq {
            requestScrollToBottom(animated: false)
        }
        Task { await space.refreshInbox() }
    }

    private var hasActiveOrcaTwin: Bool {
        timeline.messages.contains { msg in
            !msg.recalled && msg.isOrcaTwinMessage && (msg.meta?.isActiveStatus == true)
        }
    }

    private var hasActiveDirectCall: Bool {
        timeline.messages.contains { msg in
            !msg.recalled && msg.directCallRecord?.status == .active
        }
    }

    private var activeDirectCallRecord: DirectCallRecord? {
        guard chat.direct, !status.isSelfChat else { return nil }
        return space.activeDirectCallRecord(for: chat.id, fallbackTimelineMessages: timeline.messages)
    }

    private func openDirectMediaStage(for record: DirectCallRecord) {
        guard chat.direct, !status.isSelfChat else { return }
        focused = false
        emojis = false
        space.setActiveDirectMediaRoom(chat.id)
        directMediaStage = DirectMediaStageLaunchRequest(
            roomId: chat.id,
            peerName: chat.name,
            mode: record.mode
        )
    }

    private var activeMention: ChatMentionQuery? {
        guard !composing, !selecting, !restoring else { return nil }
        return ChatMentionEngine.detect(in: draft.text, caretUTF16: caretUTF16)
    }

    private var mentionCandidates: [ChatMentionCandidate] {
        guard let mention = activeMention else { return [] }
        return ChatMentionEngine.candidates(
            query: mention.query,
            isGroup: !chat.direct,
            isDirect: chat.direct,
            isSelfChat: status.isSelfChat,
            bots: bots,
            participants: space.participants(in: chat.id),
            me: space.me
        )
    }

    private var quotedMessageTarget: Message? {
        guard let replySeq = draft.reply else { return nil }
        return timeline.messages.first { $0.seq == replySeq }
    }

    private var quotedTwinTarget: (id: String, name: String)? {
        OrcaTwinPresentation.followupTwin(
            for: quotedMessageTarget,
            groupBots: bots,
            isGroup: !chat.direct,
            isDirect: chat.direct,
            isSelfChat: status.isSelfChat,
            viewerId: space.me
        )
    }

    private func beginReply(to message: Message) {
        draft.reply = message.seq
        draft.quote = OrcaTwinPresentation.cleanQuotePreview(for: message, maxLength: 120)
        draft.revise()
        focused = true
    }

    private func openBranch(for message: Message) {
        guard !selecting, !message.recalled, message.seq > 0 else { return }
        if focused {
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder),
                                            to: nil, from: nil, for: nil)
            focused = false
        }
        emojis = false
        let originSeq = message.meta?.targetSeq ?? message.replySeq
        let origin = originSeq.flatMap { target in
            timeline.messages.first(where: { $0.seq == target })
        }
        activeBranch = ChatBranchDestination(
            roomId: chat.id,
            roomName: chat.name,
            isDirect: chat.direct,
            rootMessage: message,
            originQuestion: origin
        )
    }

    private func applyLocalThreadSummary(_ summary: MessageThreadSummary) {
        let event = ThreadSummaryEvent(roomId: chat.id, rootSeq: summary.rootSeq, threadSummary: summary)
        if timeline.applyThreadSummary(event) {
            latestPageEtag = nil
            space.storeTimeline(timeline, in: chat.id)
        }
    }

    private func selectMention(_ candidate: ChatMentionCandidate) {
        guard let mention = activeMention else { return }
        let applied = ChatMentionEngine.apply(candidateName: candidate.name, to: draft.text, range: mention)
        draft.text = applied.text
        requestedCaretUTF16 = applied.nextCaretUTF16
        caretUTF16 = applied.nextCaretUTF16
        draft.revise()
        sendError = nil
    }

    private func cancelOrcaTwin(dispatchId: String) async {
        guard !twinActionBusy, !dispatchId.isEmpty else { return }
        twinActionBusy = true
        defer { twinActionBusy = false }
        do {
            _ = try await space.api.cancelGroupOrcaTwinDispatch(roomId: chat.id, dispatchId: dispatchId)
            latestPageEtag = nil
            await refresh()
            showToast("已取消本次分身请求")
        } catch {
            notice = error.localizedDescription
        }
    }

    private func retryOrcaTwin(dispatchId: String) async {
        guard !twinActionBusy, !dispatchId.isEmpty else { return }
        twinActionBusy = true
        defer { twinActionBusy = false }
        do {
            _ = try await space.api.retryGroupOrcaTwinDispatch(roomId: chat.id, dispatchId: dispatchId)
            latestPageEtag = nil
            await refresh()
            showToast("已重新排队等待分身响应")
        } catch {
            notice = error.localizedDescription
        }
    }

    private var composer: some View {
        let candidates = mentionCandidates
        let showAddDirectTwinGuide = ChatMentionEngine.shouldShowDirectTwinEmptyGuide(
            isDirect: chat.direct,
            isSelfChat: status.isSelfChat,
            bots: bots
        )
        return VStack(spacing: 8) {
            if let quote = draft.quote {
                composerQuoteBar(quote: quote)
            }
            if activeMention != nil && (!candidates.isEmpty || showAddDirectTwinGuide) {
                ChatMentionPickerView(
                    roomId: chat.id,
                    isDirect: chat.direct,
                    candidates: candidates,
                    showAddTwinGuide: showAddDirectTwinGuide,
                    onSelect: { candidate in
                        selectMention(candidate)
                    },
                    onAddTwin: {
                        focused = false
                        emojis = false
                        showingGroupTwins = true
                    }
                )
            }
            if !draft.media.isEmpty {
                stagedMediaStrip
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
            if preparing {
                HStack { ProgressView(); Text("正在处理图片和视频…").font(.footnote).foregroundStyle(.secondary) }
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
                }.frame(height: 298)
            }
        }
        .padding(.horizontal, 12).padding(.top, 8).padding(.bottom, 2).background(.background)
        .disabled(restoring)
    }

    private func composerQuoteBar(quote: String) -> some View {
        let cleanText = OrcaTwinPresentation.cleanEmbeddedQuote(quote)
        let author = quotedMessageTarget?.author.trimmed ?? ""
        return HStack(alignment: .center, spacing: 8) {
            Capsule()
                .fill(Color.wao)
                .frame(width: 3)
                .padding(.vertical, 2)

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(author.isEmpty ? "引用回复" : "回复 \(author)")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(OrcaTwinPalette.ink)
                        .lineLimit(1)
                    if quotedTwinTarget != nil {
                        HStack(spacing: 3) {
                            Image(systemName: "sparkles")
                                .font(.system(size: 10, weight: .semibold))
                            Text("引用免 @ 续聊")
                                .font(.system(size: 10.5, weight: .semibold))
                        }
                        .foregroundStyle(Color.wao)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Color.wao.opacity(0.10), in: Capsule())
                        .accessibilityIdentifier("replyTwinAutoFollowupHint")
                    }
                }
                Text(cleanText)
                    .font(.caption)
                    .foregroundStyle(OrcaTwinPalette.secondaryInk)
                    .lineLimit(2)
                    .accessibilityIdentifier("composerQuotePreview")
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            Button {
                draft.reply = nil
                draft.quote = nil
                draft.revise()
            } label: {
                Image(systemName: "xmark.circle.fill")
                    .font(.body)
                    .foregroundStyle(OrcaTwinPalette.mutedInk)
                    .frame(width: 32, height: 32)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("取消引用")
            .accessibilityIdentifier("dismissQuote")
        }
        .padding(.leading, 10)
        .padding(.trailing, 6)
        .padding(.vertical, 7)
        .background(Color(red: 245/255, green: 247/255, blue: 251/255), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(OrcaTwinPalette.cardBorder.opacity(0.85), lineWidth: 0.75)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private var stagedMediaStrip: some View {
        let stagedPhotos = draft.media.filter { $0.video == nil }
        let hasVideos = draft.media.contains { $0.video != nil }
        let allOriginal = !stagedPhotos.isEmpty && stagedPhotos.allSatisfy { $0.isOriginal == true }
        let someOriginal = !allOriginal && stagedPhotos.contains { $0.isOriginal == true }
        let totalPhotoBytes = stagedPhotos.reduce(0) { $0 + $1.bytes.count }
        let countSummary: String = {
            if !stagedPhotos.isEmpty && hasVideos {
                return "待发送 \(draft.media.count)/\(ChatMediaStaging.maxMediaCount)"
            }
            if hasVideos {
                return "待发送视频 \(draft.media.count)/\(ChatMediaStaging.maxMediaCount)"
            }
            return "待发送图片 \(draft.media.count)/\(ChatMediaStaging.maxMediaCount)"
        }()

        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Text(countSummary)
                    .font(.caption)
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
                Spacer(minLength: 4)
                if !stagedPhotos.isEmpty {
                    Button {
                        Task { await toggleComposerOriginal() }
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: allOriginal ? "checkmark.circle.fill" : (someOriginal ? "minus.circle.fill" : "circle"))
                                .font(.caption)
                            if allOriginal {
                                Text("原图 · \(ChatImageProcessor.formatByteSize(totalPhotoBytes))")
                                    .monospacedDigit()
                            } else if someOriginal {
                                Text("部分原图")
                            } else {
                                Text("原图")
                            }
                        }
                        .font(.caption.weight(.medium))
                        .foregroundStyle((allOriginal || someOriginal) ? Color.wao : .secondary)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(
                            (allOriginal || someOriginal) ? Color.wao.opacity(0.12) : Color(.tertiarySystemFill),
                            in: Capsule()
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(preparing || requesting)
                    .accessibilityLabel(allOriginal ? "已开启原图，点按切换为高清" : "开启原图")
                    .accessibilityIdentifier("composerOriginalToggle")
                }
            }
            .padding(.horizontal, 2)

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 10) {
                    ForEach(Array(draft.media.enumerated()), id: \.element.id) { index, item in
                        Group {
                            if let video = item.video {
                                DraftVideo(item: item, video: video)
                            } else {
                                Button {
                                    focused = false
                                    openDraftPhotoPreview(opening: item)
                                } label: {
                                    DraftPhoto(
                                        bytes: item.bytes,
                                        isEdited: item.isEdited == true,
                                        isOriginal: item.isOriginal == true
                                    )
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("预览待发送图片 " + String(index + 1))
                            }
                        }
                        .overlay(alignment: .topTrailing) {
                            Button {
                                ChatMediaStaging.removeMedia(id: item.id, from: &draft, origins: &photoOrigins)
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .symbolRenderingMode(.palette)
                                    .foregroundStyle(.white, .black.opacity(0.65))
                                    .padding(4)
                            }
                            .accessibilityLabel((item.video == nil ? "移除图片 " : "移除视频 ") + String(index + 1))
                        }
                    }

                    if draft.media.count < ChatMediaStaging.maxMediaCount && draft.voice == nil {
                        PhotosPicker(
                            selection: $picker,
                            maxSelectionCount: max(1, ChatMediaStaging.remainingCapacity(for: draft)),
                            selectionBehavior: .ordered,
                            matching: .any(of: [.images, .videos]),
                            preferredItemEncoding: .current
                        ) {
                            VStack(spacing: 4) {
                                Image(systemName: "plus")
                                    .font(.title3.weight(.medium))
                                Text("添加")
                                    .font(.caption2)
                            }
                            .foregroundStyle(.secondary)
                            .frame(width: 72, height: 72)
                            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10))
                            .overlay(
                                RoundedRectangle(cornerRadius: 10)
                                    .strokeBorder(style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
                                    .foregroundStyle(Color(.separator))
                            )
                        }
                        .accessibilityLabel("继续添加图片或视频")
                        .accessibilityIdentifier("addMorePhotos")
                        .disabled(mediaDisabled)
                    }
                }
                .padding(.vertical, 2)
            }
        }
        .disabled(preparing)
    }

    private var inputBar: some View {
        VStack(spacing: 3) {
            ChatTextInput(text: Binding(get: { draft.text }, set: {
                if draft.text != $0 { draft.text = $0; draft.revise(); sendError = nil }
            }), focused: $focused, composing: $composing, caretUTF16: $caretUTF16, requestedCaretUTF16: $requestedCaretUTF16, locked: restoring)
            .padding(.vertical, 10)
            .overlay(alignment: .topLeading) {
                if draft.text.isEmpty && !composing {
                    Text(draft.media.isEmpty ? "发送给 \(chat.name)" : "添加文字说明（可选）")
                        .foregroundStyle(.tertiary).lineLimit(1)
                        .padding(.horizontal, 12).padding(.vertical, 11)
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
            }
            .background {
                RoundedRectangle(cornerRadius: 12).fill(Color(.secondarySystemBackground))
                    .onTapGesture { focused = true }
            }

            HStack(spacing: 6) {
                Spacer(minLength: 0)
                Button {
                    let opening = !emojis
                    if opening && focused {
                        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder),
                                                        to: nil, from: nil, for: nil)
                    }
                    emojis = opening
                    focused = !opening
                    if atEnd { requestScrollToBottom(animated: true) }
                } label: {
                    Image(systemName: emojis ? "keyboard" : "face.smiling").frame(width: 44, height: 44)
                }.accessibilityLabel("表情").accessibilityIdentifier("emojiPicker")
                Button { Task { await openCamera() } } label: {
                    Image(systemName: "camera").frame(width: 44, height: 44)
                }.accessibilityLabel("拍照或录像").accessibilityIdentifier("camera").disabled(mediaDisabled)
                PhotosPicker(selection: $picker, maxSelectionCount: max(1, ChatMediaStaging.remainingCapacity(for: draft)),
                             selectionBehavior: .ordered, matching: .any(of: [.images, .videos]),
                             preferredItemEncoding: .current) {
                    if preparing { ProgressView().frame(width: 44, height: 44) }
                    else { Image(systemName: "photo.on.rectangle").frame(width: 44, height: 44) }
                }.accessibilityLabel("选择图片或视频").accessibilityIdentifier("photos").disabled(mediaDisabled)
                Button(action: send) {
                    Image(systemName: "arrow.up.circle.fill").font(.largeTitle).frame(width: 44, height: 44)
                }
                .foregroundStyle(draft.canSend && !composing ? Color.wao : Color.secondary.opacity(0.35))
                .accessibilityLabel("发送").accessibilityIdentifier("send")
                .disabled(!draft.canSend || composing || !picker.isEmpty)
            }
            .font(.title2).tint(.secondary)
            .disabled(preparing || requesting)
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
            latestPageEtag = nil
            reactionRevision += 1
            timeline.setReaction(value, active: active)
            space.storeTimeline(timeline, in: chat.id)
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
        preparing || requesting || !picker.isEmpty || draft.media.count >= 9 || draft.voice != nil
    }

    private func openCamera() async {
        guard !mediaDisabled else { return }
        focused = false
        emojis = false
        audio.stop()
        guard AVCaptureDevice.default(for: .video) != nil else {
            cameraProblem = .unavailable
            return
        }
        requesting = true
        defer { requesting = false }
        let allowed = await AVCaptureDevice.requestAccess(for: .video)
        guard visible else { return }
        guard allowed else { cameraProblem = .denied; return }
        if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
            _ = await AVCaptureDevice.requestAccess(for: .audio)
        }
        guard visible else { return }
        showCamera = true
    }

    private func openDraftPhotoPreview(opening item: DraftMedia) {
        photoPreview = ChatMediaStaging.makeDraftPreviewSession(
            draft: draft,
            opening: item,
            origins: photoOrigins
        )
    }

    private func prepareMedia(_ items: [PhotosPickerItem], capture: CameraCapture? = nil) async {
        preparing = true
        emojis = false
        defer { preparing = false; picker = [] }
        do {
            var videos: [DraftMedia] = []
            var pickedPhotoBytes: [Data] = []

            switch capture {
            case .photo(let data):
                guard draft.voice == nil else { throw APIError.server("请先移除语音") }
                guard draft.media.count < ChatMediaStaging.maxMediaCount else {
                    throw APIError.server("每条消息最多添加 9 个图片或视频")
                }
                pickedPhotoBytes.append(data)
            case .movie(let movie):
                videos.append(try await movie.prepare())
            case nil:
                break
            }

            for item in items {
                try Task.checkCancellation()
                if item.supportedContentTypes.contains(where: { $0.conforms(to: .movie) }) {
                    guard let movie = try await item.loadTransferable(type: ChatMovie.self) else {
                        throw APIError.server("无法读取视频")
                    }
                    videos.append(try await movie.prepare())
                } else {
                    guard let raw = try await item.loadTransferable(type: Data.self) else {
                        throw APIError.server("无法读取图片")
                    }
                    pickedPhotoBytes.append(raw)
                }
            }

            try Task.checkCancellation()
            guard visible else { return }

            if !pickedPhotoBytes.isEmpty {
                let source: ChatImagePreviewSource = capture != nil ? .camera : .picker(pendingVideos: videos)
                let session = try ChatMediaStaging.makeIncomingPreviewSession(
                    source: source,
                    rawPhotos: pickedPhotoBytes,
                    existingDraft: draft
                )
                focused = false
                photoPreview = session
                sendError = nil
            } else if !videos.isEmpty {
                try draft.appendMedia(videos)
                sendError = nil
                persist()
            }
        } catch {
            if !Task.isCancelled { sendError = error.localizedDescription }
        }
    }

    private func handlePreviewOutcome(_ outcome: ChatImagePreviewOutcome, session: ChatImagePreviewSession) async {
        preparing = true
        defer { preparing = false }
        let snapshotDraft = draft
        let snapshotOrigins = photoOrigins
        do {
            let update = try await Task.detached(priority: .userInitiated) {
                try ChatMediaStaging.prepareOutcome(
                    outcome,
                    session: session,
                    currentDraft: snapshotDraft,
                    currentOrigins: snapshotOrigins
                )
            }.value
            guard let update else { return }
            ChatMediaStaging.commit(update, to: &draft, origins: &photoOrigins)
            sendError = nil
            persist()
        } catch {
            if !Task.isCancelled { sendError = error.localizedDescription }
        }
    }

    private func toggleComposerOriginal() async {
        let stagedPhotos = draft.media.filter { $0.video == nil }
        guard !stagedPhotos.isEmpty, !preparing else { return }
        let target = !stagedPhotos.allSatisfy { $0.isOriginal == true }
        preparing = true
        defer { preparing = false }
        let snapshotDraft = draft
        let snapshotOrigins = photoOrigins
        do {
            let update = try await Task.detached(priority: .userInitiated) {
                try ChatMediaStaging.prepareToggleAllOriginal(
                    useOriginal: target,
                    currentDraft: snapshotDraft,
                    currentOrigins: snapshotOrigins
                )
            }.value
            guard let update else { return }
            ChatMediaStaging.commit(update, to: &draft, origins: &photoOrigins)
            sendError = nil
            persist()
        } catch {
            if !Task.isCancelled { sendError = error.localizedDescription }
        }
    }

    private func send() {
        guard draft.canSend, !composing, !preparing, !requesting, picker.isEmpty else { return }
        guard draft.text.trimmed.utf16.count <= 12000 else {
            sendError = "消息超过 12,000 字，请分段发送"
            return
        }
        audio.stop()
        let outbound = draft
        do {
            try space.enqueue(outbound, in: chat.id)
            space.stopOutgoingTyping(roomId: chat.id)
            draft = ChatDraft()
            lastObservedDraftText = ""
            photoOrigins.removeAll()
            lastStoredNonce = draft.nonce
            sendError = nil
            storageError = nil
            if viewingAnchorWindow {
                viewingAnchorWindow = false
                latestPageEtag = nil
            }
            requestScrollToBottom(animated: true)
            Task { await space.thumbnails.prepareSent(outbound.media, nonce: outbound.nonce) }
        } catch {
            storageError = "无法在本机保存待发消息，内容已保留，请检查存储空间后重试"
        }
    }

    @discardableResult
    private func refresh(earlier: Bool = false) async -> Bool {
        guard !loading else { return false }
        if !earlier && viewingAnchorWindow { return false }
        loading = true
        if earlier { loadingEarlier = true }
        defer {
            loading = false
            if earlier { loadingEarlier = false }
            if refreshRequested {
                refreshRequested = false
                if visible { Task { await refresh() } }
            }
        }
        let revision = reactionRevision
        let wasReady = ready
        let first = timeline.messages.first?.seq
        let latest = timeline.messages.last?.seq
        let previousMaxSeq = latest ?? 0
        do {
            let page: MessagePage
            if earlier {
                page = try await space.api.messages(chat.id, before: first)
            } else {
                let conditional = try await space.api.messagesConditional(
                    chat.id,
                    etag: ready && !timeline.messages.isEmpty ? latestPageEtag : nil
                )
                try Task.checkCancellation()
                guard revision == reactionRevision else { return false }
                switch conditional {
                case .notModified(let tag):
                    if let tag { latestPageEtag = tag }
                    if error != nil { error = nil }
                    markReadIfEligible()
                    return false
                case .modified(let fetched, let tag):
                    latestPageEtag = tag
                    page = fetched
                }
            }
            try Task.checkCancellation()
            guard revision == reactionRevision else { return false }
            let previousSeqs = Set(timeline.messages.map(\.seq).filter { $0 > 0 })
            var next = timeline
            next.merge(page, earlier: earlier, before: earlier ? first : nil)
            let changed = next != timeline
            if changed { timeline = next }
            let isGapReset = !earlier && wasReady && (page.messages.first?.seq ?? 0) > previousMaxSeq + 1
            if !earlier && wasReady {
                let nextSeqs = Set(next.messages.map(\.seq).filter { $0 > 0 })
                let disappeared = previousSeqs.subtracting(nextSeqs)
                if !isGapReset && !disappeared.isEmpty {
                    handleRemovedMessages(disappeared)
                }
                let arrived = page.messages.filter { $0.seq > previousMaxSeq }
                if !arrived.isEmpty {
                    space.clearTypingForArrivedMessages(arrived, in: chat.id)
                }
            }
            space.storeTimeline(timeline, in: chat.id)
            space.reconcile(page.messages, in: chat.id)
            if !draft.isEmpty, page.messages.contains(where: { $0.senderId == space.me && $0.nonce == draft.nonce }) {
                space.stopOutgoingTyping(roomId: chat.id)
                draft = ChatDraft()
                lastObservedDraftText = ""
                photoOrigins.removeAll()
                sendError = nil
            }
            if error != nil { error = nil }
            if !ready { ready = true }
            if !earlier { markReadIfEligible() }
            return changed
        } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
            return false
        }
    }

    @discardableResult
    private func markReadIfEligible(allowingDisappear: Bool = false) -> Bool {
        guard (visible || allowingDisappear), !searching, phase == .active, space.network.isOnline else { return false }
        let isJumping = highlightedJumpSeq != nil || space.pendingChatJump?.roomId == chat.id
        let latestSeq = timeline.messages.last?.seq
        let latestIsVisible = latestSeq != nil && latestVisibleSeq == latestSeq
        guard ConversationTimelineLayout.canMarkLatestRead(
            atEnd: atEnd,
            latestMessageVisible: latestIsVisible,
            isJumpingToHistory: isJumping
        ) else { return false }
        let room = space.room(id: chat.id)
        guard let seq = ConversationTimelineLayout.readTargetSeq(
            latestSeq: latestSeq,
            lastReadSeq: lastRead,
            room: room
        ) else { return false }
        lastRead = max(seq, lastRead)
        space.markRoomRead(chat.id, through: seq)
        return true
    }
}

private struct ChatJumpHighlightBackdrop: View {
    let token: Int
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var intensity: Double = 0.25

    var body: some View {
        RoundedRectangle(cornerRadius: 14, style: .continuous)
            .fill(Color.wao.opacity(0.14 * intensity))
            .overlay {
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(Color.wao.opacity(0.48 * intensity), lineWidth: 1.25)
            }
            .padding(.horizontal, -8)
            .padding(.vertical, -4)
            .allowsHitTesting(false)
            .task(id: token) {
                if reduceMotion {
                    intensity = 1.0
                    return
                }
                intensity = 0.25
                withAnimation(.easeOut(duration: 0.18)) {
                    intensity = 1.0
                }
                do {
                    try await Task.sleep(for: .milliseconds(870))
                } catch {
                    return
                }
                withAnimation(.easeOut(duration: 0.45)) {
                    intensity = 0.0
                }
            }
    }
}
