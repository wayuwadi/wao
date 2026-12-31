import SwiftUI
#if os(iOS)
import UIKit

enum ChatBranchPalette {
    // WeCom-inspired minimalist light-gray summary pill (high contrast on #F5F6F7 chat background)
    static let pillFill = Color(red: 235/255, green: 238/255, blue: 243/255)          // #EBEEF3
    static let pillBorder = Color(red: 217/255, green: 223/255, blue: 232/255)        // #D9DFE8
    static let pillGeneratingFill = Color(red: 234/255, green: 243/255, blue: 254/255) // #EAF3FE
    static let pillGeneratingBorder = Color(red: 191/255, green: 219/255, blue: 254/255) // #BFDBFE
    static let pillBlueIcon = Color(red: 37/255, green: 99/255, blue: 235/255)        // #2563EB (4.65:1 on pillFill)
    static let pillInk = Color(red: 43/255, green: 52/255, blue: 69/255)              // #2B3445 (10.5:1 on pillFill)
    static let pillSecondaryInk = Color(red: 82/255, green: 96/255, blue: 114/255)    // #526072 (5.4:1 on pillFill)
    static let pillChevron = Color(red: 100/255, green: 116/255, blue: 139/255)       // #64748B

    // Composer mode segmented toggle
    static let toggleTrackFill = Color(red: 239/255, green: 242/255, blue: 246/255)   // #EFF2F6
    static let humanActiveFill = Color.white
    static let humanActiveBorder = Color(red: 203/255, green: 213/255, blue: 225/255) // #CBD5E1
    static let humanActiveInk = Color(red: 31/255, green: 41/255, blue: 55/255)       // #1F2937
}

private struct BranchRootCardButtonStyle: ButtonStyle {
    let borderColor: Color

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(
                configuration.isPressed
                    ? Color(red: 243/255, green: 246/255, blue: 252/255)
                    : Color.white,
                in: RoundedRectangle(cornerRadius: 12, style: .continuous)
            )
            .overlay {
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(borderColor, lineWidth: 1)
            }
            .scaleEffect(configuration.isPressed ? 0.985 : 1.0)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

// MARK: - WeCom-Style Summary Pill

struct ChatBranchSummaryPill: View {
    let seq: Int
    let summary: MessageThreadSummary
    var enabled: Bool = true
    let onTap: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var breathing = false

    var body: some View {
        if let display = ChatBranchPresentation.pillDisplay(for: summary) {
            Button(action: onTap) {
                HStack(spacing: 6) {
                    Image(systemName: "bubble.left.and.text.bubble.right.fill")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(ChatBranchPalette.pillBlueIcon)
                        .opacity(display.isGenerating && breathing && !reduceMotion ? 0.58 : 1.0)

                    HStack(spacing: 4) {
                        if let participants = display.participantsText {
                            Text(participants)
                                .font(.system(size: 12.5, weight: .medium))
                                .foregroundStyle(ChatBranchPalette.pillInk)
                                .lineLimit(1)
                                .truncationMode(.tail)
                                .layoutPriority(0)

                            Text("·")
                                .font(.system(size: 12.5, weight: .semibold))
                                .foregroundStyle(ChatBranchPalette.pillSecondaryInk)
                                .fixedSize()
                        }

                        Text(display.countText)
                            .font(.system(size: 12.5, weight: .medium).monospacedDigit())
                            .foregroundStyle(display.participantsText == nil ? ChatBranchPalette.pillInk : ChatBranchPalette.pillSecondaryInk)
                            .lineLimit(1)
                            .fixedSize()
                            .layoutPriority(1)

                        if let statusBadge = display.statusBadge {
                            HStack(spacing: 3.5) {
                                Circle()
                                    .fill(ChatBranchPalette.pillBlueIcon)
                                    .frame(width: 5.5, height: 5.5)
                                    .scaleEffect(breathing && !reduceMotion ? 0.72 : 1.0)
                                    .opacity(breathing && !reduceMotion ? 0.42 : 1.0)
                                Text(statusBadge)
                                    .font(.system(size: 11.5, weight: .semibold))
                                    .foregroundStyle(ChatBranchPalette.pillBlueIcon)
                                    .fixedSize()
                            }
                            .padding(.leading, 2)
                            .layoutPriority(2)
                        }
                    }

                    Image(systemName: "chevron.right")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(ChatBranchPalette.pillChevron)
                        .fixedSize()
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6.5)
                .frame(minHeight: 32)
                .background(
                    display.isGenerating ? ChatBranchPalette.pillGeneratingFill : ChatBranchPalette.pillFill,
                    in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                )
                .overlay {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .stroke(
                            display.isGenerating ? ChatBranchPalette.pillGeneratingBorder : ChatBranchPalette.pillBorder,
                            lineWidth: 0.75
                        )
                }
                .frame(maxWidth: 306, alignment: .leading)
            }
            .buttonStyle(.plain)
            .disabled(!enabled)
            .accessibilityLabel(display.accessibilityLabel)
            .accessibilityIdentifier("threadSummaryPill-\(seq)")
            .onAppear {
                updateBreathing(active: display.isGenerating)
            }
            .onChange(of: display.isGenerating) { _, active in
                updateBreathing(active: active)
            }
            .onChange(of: reduceMotion) { _, _ in
                updateBreathing(active: display.isGenerating)
            }
        }
    }

    private func updateBreathing(active: Bool) {
        guard active, !reduceMotion else {
            breathing = false
            return
        }
        withAnimation(.easeInOut(duration: 1.35).repeatForever(autoreverses: true)) {
            breathing = true
        }
    }
}

// MARK: - Native Full-Screen 分支回复 View

struct ChatBranchView: View {
    let destination: ChatBranchDestination
    let bots: [ChatBotProfile]
    let onSummaryUpdated: ((MessageThreadSummary) -> Void)?
    let onJumpToRoot: ((Int) -> Void)?

    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var rootMessage: Message
    @State private var originQuestion: Message?
    @State private var threadMessages: [Message] = []
    @State private var threadFiles: [Int: [Attachment]] = [:]
    @State private var threadReactions: [Int: [Reaction]] = [:]
    @State private var threadConversions: [Int: [MessageConversionItem]] = [:]
    @State private var threadSummary: MessageThreadSummary?
    @State private var hasMore = false

    @State private var loadingInitial = true
    @State private var loadingEarlier = false
    @State private var loadError: String?
    @State private var sendError: String?
    @State private var sending = false
    @State private var rootExpanded = false

    @State private var composerText = ""
    @State private var focused = false
    @State private var composing = false
    @State private var caretUTF16 = 0
    @State private var requestedCaretUTF16: Int?
    @State private var autoContinueEnabled: Bool
    @State private var userTouchedAutoContinue = false

    @State private var actionTarget: Message?
    @State private var pendingMenuFollowUp: (() -> Void)?
    @State private var reactionTarget: Message?
    @State private var aiLookupInput: AiLookupInitialInput?
    @State private var editing: Message?
    @State private var recalling: Message?
    @State private var deletingTarget: Message?
    @State private var twinActionBusy = false
    @State private var reacting = false
    @State private var processing = Set<Int>()
    @State private var notice: String?
    @State private var toast: String?
    @State private var jump = 0
    @State private var atEnd = true
    @State private var scrollToSeq: Int?
    @State private var lastThreadMessageTick = 0
    @State private var lastThreadSummaryTick = 0
    @StateObject private var audio = ChatAudio()

    init(
        destination: ChatBranchDestination,
        bots: [ChatBotProfile] = [],
        onSummaryUpdated: ((MessageThreadSummary) -> Void)? = nil,
        onJumpToRoot: ((Int) -> Void)? = nil
    ) {
        self.destination = destination
        self.bots = bots
        self.onSummaryUpdated = onSummaryUpdated
        self.onJumpToRoot = onJumpToRoot
        _rootMessage = State(initialValue: destination.initialRootMessage)
        _originQuestion = State(initialValue: destination.initialOriginQuestion)
        let initialSummary = destination.initialRootMessage.threadSummary
        _threadSummary = State(initialValue: initialSummary)
        let initialBinding = ChatBranchPresentation.responderBinding(
            rootMessage: destination.initialRootMessage,
            summary: initialSummary,
            groupBots: bots,
            isDirect: destination.isDirect
        )
        _autoContinueEnabled = State(initialValue: initialBinding.isBound)
    }

    private var status: ChatStatus {
        ChatStatus(
            Conversation(id: destination.roomId, name: destination.roomName, direct: destination.isDirect),
            inbox: space.inbox,
            me: space.me
        )
    }

    private var responderBinding: ThreadResponderBinding {
        ChatBranchPresentation.responderBinding(
            rootMessage: rootMessage,
            summary: threadSummary,
            groupBots: bots,
            isDirect: destination.isDirect,
            isSelfChat: status.isSelfChat,
            viewerId: space.me
        )
    }

    private var effectiveReplyCount: Int {
        ChatBranchPresentation.effectiveReplyCount(summary: threadSummary, loadedMessages: threadMessages)
    }

    private var isGenerating: Bool {
        if threadSummary?.generating == true { return true }
        return threadMessages.contains { !$0.recalled && $0.isOrcaTwinMessage && ($0.meta?.isActiveStatus == true) }
    }

    private var hasActiveInlineTwinBubble: Bool {
        threadMessages.contains { !$0.recalled && $0.isOrcaTwinMessage && ($0.meta?.isActiveStatus == true) }
    }

    private var botVersions: [String: Int] {
        Dictionary(bots.map { ("bot:" + $0.id, $0.avatarVersion) }, uniquingKeysWith: { first, _ in first })
    }

    var body: some View {
        VStack(spacing: 0) {
            pinnedRootHeader
            if let loadError, !threadMessages.isEmpty {
                LoadProblem(message: loadError) { await loadThread(earlier: false) }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 6)
                    .background(Color.white)
            }
            threadStream
            if let sendError {
                ErrorBanner(message: sendError)
            }
        }
        .background(FeishuSheetPalette.background.ignoresSafeArea())
        .safeAreaInset(edge: .bottom, spacing: 0) {
            branchComposer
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
            do { try await Task.sleep(for: .milliseconds(2200)) } catch { return }
            withAnimation(.easeOut(duration: 0.2)) { toast = nil }
        }
        .environmentObject(audio)
        .environmentObject(space.thumbnails)
        .navigationTitle(ChatBranchPresentation.navigationTitle(replyCount: effectiveReplyCount))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .onAppear {
            lastThreadMessageTick = space.threadMessageTick
            lastThreadSummaryTick = space.threadSummaryTick
            syncDefaultAutoContinueIfNeeded()
        }
        .task(id: "\(destination.id)-\(phase == .active)-\(space.network.isOnline)") {
            guard phase == .active else { return }
            await loadThread(earlier: false)
            guard space.network.isOnline else { return }
            while !Task.isCancelled {
                let delay: Double = isGenerating ? 2.5 : 8.0
                try? await Task.sleep(for: .seconds(delay))
                guard !Task.isCancelled, phase == .active, space.network.isOnline else { break }
                await loadThread(earlier: false, silent: true)
            }
        }
        .onChange(of: space.threadMessageTick) {
            let updates = space.threadMessageUpdates(
                for: destination.roomId,
                rootSeq: destination.rootSeq,
                after: lastThreadMessageTick
            )
            lastThreadMessageTick = space.threadMessageTick
            guard !updates.isEmpty else { return }
            var changed = false
            for entry in updates {
                let merged = ChatBranchPresentation.mergeThreadMessage(entry.event.message, into: threadMessages)
                if merged != threadMessages {
                    threadMessages = merged
                    changed = true
                }
            }
            if changed && atEnd {
                jump += 1
            }
        }
        .onChange(of: space.threadSummaryTick) {
            let updates = space.threadSummaryUpdates(for: destination.roomId, after: lastThreadSummaryTick)
            lastThreadSummaryTick = space.threadSummaryTick
            for entry in updates where entry.event.rootSeq == destination.rootSeq {
                applySummary(entry.event.threadSummary)
            }
        }
        .onChange(of: space.messageUpdateTick) {
            guard let event = space.lastMessageUpdateEvent, event.roomId == destination.roomId else { return }
            if event.action == "deleted" {
                let removed = Set(event.seqs)
                if !removed.isEmpty {
                    threadMessages.removeAll { removed.contains($0.seq) }
                }
            } else if event.updatedBody != nil || event.updatedMeta != nil {
                var didUpdate = false
                for seq in event.seqs {
                    if let idx = threadMessages.firstIndex(where: { $0.seq == seq }) {
                        if let body = event.updatedBody { threadMessages[idx].body = body }
                        if let meta = event.updatedMeta { threadMessages[idx].meta = meta }
                        if let rev = event.revision { threadMessages[idx].revision = max(threadMessages[idx].revision, rev) }
                        didUpdate = true
                    } else if rootMessage.seq == seq {
                        if let body = event.updatedBody { rootMessage.body = body }
                        if let meta = event.updatedMeta { rootMessage.meta = meta }
                        if let rev = event.revision { rootMessage.revision = max(rootMessage.revision, rev) }
                    }
                }
                if didUpdate && atEnd { jump += 1 }
            }
        }
        .onDisappear {
            audio.stop()
        }
        .sheet(item: $actionTarget, onDismiss: runPendingMenuFollowUp) { target in
            let serverConvs = threadConversions[target.seq] ?? []
            let ownTodo = space.hasOwnTodo(in: destination.roomId, seq: target.seq, server: serverConvs)
            let ownNote = space.hasOwnNote(in: destination.roomId, seq: target.seq, server: serverConvs)
            let files = ChatConversionPayload.attachments(for: target, in: threadFiles)
            MessageActionSheet(
                message: target,
                mine: target.senderId == space.me,
                files: files,
                reactions: threadReactions[target.seq] ?? [],
                me: space.me,
                quickReactions: space.quickReactions,
                hasOwnTodo: ownTodo,
                hasOwnNote: ownNote,
                allowBranchReply: false,
                onQuickReact: { emoji in
                    space.rememberQuickReaction(emoji)
                    actionTarget = nil
                    Task { await react(to: target, emoji: emoji.reaction) }
                },
                onMoreEmoji: {
                    scheduleAfterActionSheet {
                        focused = false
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
        .sheet(item: $aiLookupInput) { input in
            AiLookupSheet(initialInput: input)
                .preferredColorScheme(.light)
        }
        .sheet(item: $editing) { message in
            let current = threadMessages.first { $0.seq == message.seq } ?? message
            ChatEditView(
                room: destination.roomId,
                message: current,
                files: threadFiles[current.seq] ?? [],
                refreshMessage: { await loadThread(earlier: false, silent: true) }
            ) { change in
                if let idx = threadMessages.firstIndex(where: { $0.seq == message.seq }) {
                    threadMessages[idx].revision += 1
                    threadMessages[idx].body = change.body
                    threadMessages[idx].richBody = change.richBody
                    threadMessages[idx].recalled = change.recall
                }
            }
            .preferredColorScheme(.light)
        }
        .sheet(item: $reactionTarget) { message in
            VStack(spacing: 14) {
                Text(message.summary).lineLimit(1).font(.subheadline).foregroundStyle(.secondary)
                EmojiPanel(
                    selected: Set((threadReactions[message.seq] ?? []).filter { $0.memberId == space.me }.map(\.emoji)),
                    responding: true
                ) { emoji in
                    reactionTarget = nil
                    Task { await react(to: message, emoji: emoji) }
                }
            }
            .padding(.top, 26)
            .padding(.horizontal, 10)
            .presentationDetents([.medium])
            .presentationDragIndicator(.visible)
            .preferredColorScheme(.light)
        }
        .alert("撤回这条消息？", isPresented: Binding(get: { recalling != nil }, set: { if !$0 { recalling = nil } }), presenting: recalling) { message in
            Button("撤回", role: .destructive) { Task { await recallMessage(message) } }
            Button("取消", role: .cancel) {}
        } message: { _ in Text("所有成员将无法再查看这条消息。") }
        .alert("删除消息", isPresented: Binding(get: { deletingTarget != nil }, set: { if !$0 { deletingTarget = nil } }), presenting: deletingTarget) { message in
            Button("删除", role: .destructive) { Task { await deleteMessage(message) } }
            Button("取消", role: .cancel) {}
        } message: { _ in Text("删除后将在聊天界面不再显示该消息，原始记录仍会在服务端保留。") }
        .alert(notice ?? "", isPresented: Binding(get: { notice != nil }, set: { if !$0 { notice = nil } })) {
            Button("好", role: .cancel) {}
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chatBranchView-\(destination.rootSeq)")
    }

    // MARK: - Pinned Root Context

    private func triggerJumpToRoot() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        if focused {
            UIApplication.shared.sendAction(
                #selector(UIResponder.resignFirstResponder),
                to: nil, from: nil, for: nil
            )
            focused = false
        }
        if let onJumpToRoot {
            onJumpToRoot(rootMessage.seq)
        } else {
            dismiss()
        }
    }

    private func rootMetaContent(isAssistantRoot: Bool, badgeKind: AssistantCardBadgeKind, showChevron: Bool) -> some View {
        HStack(alignment: .center, spacing: 6) {
            if isAssistantRoot {
                HStack(spacing: 3) {
                    Image(systemName: badgeKind.systemImage)
                        .font(.system(size: 9.5, weight: .semibold))
                    Text(badgeKind.label)
                        .font(.system(size: 10.5, weight: .semibold))
                }
                .foregroundStyle(OrcaTwinPalette.cyanInk)
                .padding(.horizontal, 6.5)
                .padding(.vertical, 2)
                .background(OrcaTwinPalette.cyanFill, in: Capsule())
                .overlay {
                    Capsule().stroke(OrcaTwinPalette.cyanBorder, lineWidth: 0.7)
                }
            }

            Text(rootMessage.author)
                .font(.caption.weight(.semibold))
                .foregroundStyle(OrcaTwinPalette.ink)
                .lineLimit(1)

            Text(rootMessage.createdAt.shortTime)
                .font(.caption2.monospacedDigit())
                .foregroundStyle(OrcaTwinPalette.mutedInk)

            if showChevron {
                Image(systemName: "chevron.right")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(ChatBranchPalette.pillChevron)
            }
        }
    }

    private var pinnedRootHeader: some View {
        let isAssistantRoot = rootMessage.isAssistantCardMessage
        let badgeKind: AssistantCardBadgeKind = rootMessage.isAiAnswerMessage ? .ai : .twin
        let snippet = ChatBranchPresentation.cleanRootSnippet(for: rootMessage, maxChars: 180)
        let isLongRoot = rootMessage.body.count > 88 || rootMessage.body.contains("\n")
        let cardBorderColor = isAssistantRoot ? OrcaTwinPalette.cyanBorder : ChatBranchPalette.pillBorder

        return VStack(alignment: .leading, spacing: 8) {
            if let origin = originQuestion, !origin.body.trimmed.isEmpty {
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    Text("原提问")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(OrcaTwinPalette.secondaryInk)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Color(red: 237/255, green: 240/255, blue: 245/255), in: Capsule())

                    Text("\(origin.author)：\(ChatBranchPresentation.cleanRootSnippet(for: origin, maxChars: 72))")
                        .font(.caption)
                        .foregroundStyle(OrcaTwinPalette.secondaryInk)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .accessibilityIdentifier("branchOriginQuestion")
            }

            if rootExpanded {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .center, spacing: 6) {
                        Button(action: triggerJumpToRoot) {
                            HStack(alignment: .center, spacing: 6) {
                                rootMetaContent(isAssistantRoot: isAssistantRoot, badgeKind: badgeKind, showChevron: true)
                                Spacer(minLength: 4)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("点按定位回原消息")
                        .accessibilityIdentifier("branchPinnedRootCard")

                        if isLongRoot {
                            Button {
                                withAnimation(.easeInOut(duration: 0.2)) {
                                    rootExpanded.toggle()
                                }
                            } label: {
                                HStack(spacing: 2.5) {
                                    Text("收起")
                                        .font(.caption2.weight(.medium))
                                    Image(systemName: "chevron.up")
                                        .font(.system(size: 9.5, weight: .semibold))
                                }
                                .foregroundStyle(isAssistantRoot ? OrcaTwinPalette.cyanInk : Color.wao)
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("branchRootToggle")
                        }
                    }

                    ScrollView(.vertical, showsIndicators: true) {
                        if isAssistantRoot {
                            OrcaTwinMarkdownView(markdown: rootMessage.body, linksEnabled: true)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        } else {
                            LinkableMessageText(
                                body: rootMessage.body,
                                richBody: rootMessage.richBody,
                                linksEnabled: true,
                                tone: .standard
                            )
                            .font(.footnote)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    .frame(maxHeight: 168)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9.5)
                .background(Color.white, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .stroke(cardBorderColor, lineWidth: 1)
                }
            } else {
                ZStack(alignment: .topTrailing) {
                    Button(action: triggerJumpToRoot) {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(alignment: .center, spacing: 6) {
                                rootMetaContent(isAssistantRoot: isAssistantRoot, badgeKind: badgeKind, showChevron: isLongRoot)
                                Spacer(minLength: isLongRoot ? 76 : 4)
                                if !isLongRoot {
                                    Image(systemName: "chevron.right")
                                        .font(.system(size: 10.5, weight: .semibold))
                                        .foregroundStyle(ChatBranchPalette.pillChevron)
                                }
                            }

                            Text(snippet)
                                .font(.footnote)
                                .foregroundStyle(OrcaTwinPalette.ink)
                                .multilineTextAlignment(.leading)
                                .lineLimit(2)
                                .lineSpacing(2)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 9.5)
                        .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    .buttonStyle(BranchRootCardButtonStyle(borderColor: cardBorderColor))
                    .accessibilityHint("点按定位回原消息")
                    .accessibilityIdentifier("branchPinnedRootCard")

                    if isLongRoot {
                        Button {
                            withAnimation(.easeInOut(duration: 0.2)) {
                                rootExpanded.toggle()
                            }
                        } label: {
                            HStack(spacing: 2.5) {
                                Text("展开原文")
                                    .font(.caption2.weight(.medium))
                                Image(systemName: "chevron.down")
                                    .font(.system(size: 9.5, weight: .semibold))
                            }
                            .foregroundStyle(isAssistantRoot ? OrcaTwinPalette.cyanInk : Color.wao)
                            .padding(.vertical, 2)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .padding(.top, 9.5)
                        .padding(.trailing, 12)
                        .accessibilityIdentifier("branchRootToggle")
                    }
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 10)
        .padding(.bottom, 10)
        .background(Color(red: 249/255, green: 250/255, blue: 252/255))
        .overlay(alignment: .bottom) {
            Rectangle()
                .fill(FeishuSheetPalette.divider)
                .frame(height: 0.75)
        }
    }

    // MARK: - Thread Message Stream

    private var threadStream: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 14) {
                    if hasMore {
                        Button {
                            Task { await loadThread(earlier: true) }
                        } label: {
                            HStack(spacing: 6) {
                                if loadingEarlier { ProgressView().controlSize(.small) }
                                Text(loadingEarlier ? "正在加载更早的分支回复…" : "加载更早的分支回复")
                            }
                            .font(.footnote)
                            .foregroundStyle(Color.wao)
                            .padding(.vertical, 6)
                        }
                        .disabled(loadingEarlier)
                        .accessibilityIdentifier("branchLoadEarlier")
                    }

                    ForEach(threadMessages) { message in
                        threadMessageRow(message)
                    }

                    if isGenerating && !hasActiveInlineTwinBubble {
                        BranchGeneratingStatusRow(
                            responderName: responderBinding.displayName.isEmpty ? "分身" : responderBinding.displayName,
                            reduceMotion: reduceMotion
                        )
                    }

                    Color.clear.frame(height: 2).id("branchEnd")
                }
                .onGeometryChange(for: Bool.self) { content in
                    guard let viewport = content.bounds(of: .scrollView) else { return true }
                    return viewport.maxY >= content.size.height - 24
                } action: { atEnd = $0 }
                .padding(.horizontal, 16)
                .padding(.top, 12)
                .padding(.bottom, 12)
            }
            .scrollDismissesKeyboard(.interactively)
            .contentShape(Rectangle())
            .simultaneousGesture(
                TapGesture().onEnded {
                    if focused {
                        UIApplication.shared.sendAction(
                            #selector(UIResponder.resignFirstResponder),
                            to: nil, from: nil, for: nil
                        )
                        focused = false
                    }
                },
                including: focused ? .all : .subviews
            )
            .defaultScrollAnchor(.bottom)
            .overlay {
                if loadingInitial && threadMessages.isEmpty {
                    VStack(spacing: 10) {
                        ProgressView()
                        Text("正在加载分支回复…")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                } else if let loadError, threadMessages.isEmpty {
                    VStack(spacing: 12) {
                        Image(systemName: "exclamationmark.triangle")
                            .font(.title2)
                            .foregroundStyle(.secondary)
                        Text(loadError)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                        Button("重试") {
                            Task { await loadThread(earlier: false) }
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(Color.wao)
                    }
                    .padding(24)
                } else if threadMessages.isEmpty && !isGenerating {
                    emptyBranchView
                }
            }
            .onChange(of: jump) {
                withAnimation(.easeOut(duration: 0.2)) {
                    proxy.scrollTo("branchEnd", anchor: .bottom)
                }
            }
            .onChange(of: scrollToSeq) {
                if let target = scrollToSeq {
                    proxy.scrollTo(target, anchor: .top)
                    scrollToSeq = nil
                }
            }
        }
    }

    private var emptyBranchView: some View {
        VStack(spacing: 8) {
            Image(systemName: "arrow.branch")
                .font(.system(size: 24, weight: .medium))
                .foregroundStyle(responderBinding.isBound ? OrcaTwinPalette.cyanInk : ChatBranchPalette.pillBlueIcon)
                .frame(width: 48, height: 48)
                .background(
                    (responderBinding.isBound ? OrcaTwinPalette.cyanFill : ChatBranchPalette.pillGeneratingFill),
                    in: Circle()
                )
            Text("开启分支讨论")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(OrcaTwinPalette.ink)
            Text(responderBinding.isBound
                 ? "在这里继续追问「\(responderBinding.displayName)」，回复仅保留在本分支中。"
                 : "在这里围绕这条消息展开讨论，回复仅保留在本分支中。")
                .font(.footnote)
                .foregroundStyle(OrcaTwinPalette.mutedInk)
                .multilineTextAlignment(.center)
                .lineSpacing(2.5)
                .frame(maxWidth: 272)
        }
        .padding(24)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("branchEmptyState")
    }

    private func threadMessageRow(_ message: Message) -> some View {
        let serverConvs = threadConversions[message.seq] ?? []
        let effectiveConvs = space.effectiveConversions(in: destination.roomId, seq: message.seq, server: serverConvs)
        let ownTodo = space.hasOwnTodo(in: destination.roomId, seq: message.seq, server: serverConvs)
        return MessageBubble(
            message: message,
            mine: message.senderId == space.me,
            receipt: nil,
            room: destination.roomId,
            files: threadFiles[message.seq] ?? [],
            reactions: threadReactions[message.seq] ?? [],
            openPhoto: { _ in },
            showReactions: {
                focused = false
                reactionTarget = message
            },
            toggle: { emoji in Task { await react(to: message, emoji: emoji) } },
            botVersion: botVersions[message.senderId],
            action: { handleBubbleAction($0, message: message) },
            canRestore: false,
            conversions: effectiveConvs,
            hasOwnTodo: ownTodo,
            isActionHighlighted: actionTarget?.seq == message.seq,
            onOpenMenu: { openActionMenu(for: message) },
            twinActionBusy: twinActionBusy,
            onCancelTwin: { dispatchId in Task { await cancelTwin(dispatchId: dispatchId) } },
            onRetryTwin: { dispatchId in Task { await retryTwin(dispatchId: dispatchId) } },
            onCopyTwin: {
                ChatMessageClipboard.copyPlainText(for: message)
                showToast("已复制纯文本")
            },
            inThreadContext: true
        ) {}
        .id(message.seq)
    }

    // MARK: - Independent Bottom Composer

    private var branchComposer: some View {
        let binding = responderBinding
        let canSubmit = !composerText.trimmed.isEmpty && !composing && !sending

        return VStack(spacing: 8) {
            if binding.isBound {
                boundResponderToggleBar(binding: binding)
            }

            HStack(alignment: .bottom, spacing: 8) {
                ChatTextInput(
                    text: Binding(
                        get: { composerText },
                        set: {
                            if composerText != $0 {
                                composerText = $0
                                sendError = nil
                            }
                        }
                    ),
                    focused: $focused,
                    composing: $composing,
                    caretUTF16: $caretUTF16,
                    requestedCaretUTF16: $requestedCaretUTF16,
                    locked: sending
                )
                .padding(.vertical, 9)
                .overlay(alignment: .topLeading) {
                    if composerText.isEmpty && !composing {
                        Text(binding.isBound && autoContinueEnabled
                             ? "向 \(binding.displayName) 继续追问…"
                             : "在分支中回复…")
                            .foregroundStyle(.tertiary)
                            .lineLimit(1)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 10)
                            .allowsHitTesting(false)
                            .accessibilityHidden(true)
                    }
                }
                .background {
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(Color(.secondarySystemBackground))
                        .onTapGesture { focused = true }
                }

                Button {
                    Task { await sendMessage() }
                } label: {
                    if sending {
                        ProgressView()
                            .frame(width: 38, height: 38)
                    } else {
                        Image(systemName: "arrow.up.circle.fill")
                            .font(.system(size: 32))
                            .frame(width: 38, height: 38)
                    }
                }
                .foregroundStyle(canSubmit ? Color.wao : Color.secondary.opacity(0.35))
                .disabled(!canSubmit)
                .accessibilityLabel("发送分支回复")
                .accessibilityIdentifier("branchSendButton")
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, 9)
        .padding(.bottom, 8)
        .background(Color.white)
        .overlay(alignment: .top) {
            Rectangle()
                .fill(FeishuSheetPalette.divider)
                .frame(height: 0.75)
        }
    }

    private func boundResponderToggleBar(binding: ThreadResponderBinding) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 8) {
                HStack(spacing: 4) {
                    Button {
                        withAnimation(.easeInOut(duration: 0.16)) {
                            userTouchedAutoContinue = true
                            autoContinueEnabled = true
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "sparkles")
                                .font(.system(size: 11, weight: .semibold))
                            Text("免重复 @ 自动续聊")
                                .font(.system(size: 12, weight: autoContinueEnabled ? .semibold : .medium))
                                .lineLimit(1)
                        }
                        .foregroundStyle(autoContinueEnabled ? OrcaTwinPalette.cyanInk : OrcaTwinPalette.mutedInk)
                        .padding(.horizontal, 10.5)
                        .padding(.vertical, 6)
                        .background(
                            autoContinueEnabled ? OrcaTwinPalette.cyanFill : Color.clear,
                            in: Capsule()
                        )
                        .overlay {
                            Capsule().stroke(
                                autoContinueEnabled ? OrcaTwinPalette.cyanBorder : Color.clear,
                                lineWidth: 0.9
                            )
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(autoContinueEnabled ? .isSelected : [])
                    .accessibilityIdentifier("branchAutoContinueOnButton")

                    Button {
                        withAnimation(.easeInOut(duration: 0.16)) {
                            userTouchedAutoContinue = true
                            autoContinueEnabled = false
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "person.2")
                                .font(.system(size: 11, weight: .medium))
                            Text("仅人工讨论")
                                .font(.system(size: 12, weight: !autoContinueEnabled ? .semibold : .medium))
                                .lineLimit(1)
                        }
                        .foregroundStyle(!autoContinueEnabled ? ChatBranchPalette.humanActiveInk : OrcaTwinPalette.mutedInk)
                        .padding(.horizontal, 10.5)
                        .padding(.vertical, 6)
                        .background(
                            !autoContinueEnabled ? ChatBranchPalette.humanActiveFill : Color.clear,
                            in: Capsule()
                        )
                        .overlay {
                            Capsule().stroke(
                                !autoContinueEnabled ? ChatBranchPalette.humanActiveBorder : Color.clear,
                                lineWidth: 0.9
                            )
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(!autoContinueEnabled ? .isSelected : [])
                    .accessibilityIdentifier("branchHumanOnlyButton")
                }
                .padding(3)
                .background(ChatBranchPalette.toggleTrackFill, in: Capsule())
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("branchAutoContinueToggle")

                Spacer(minLength: 0)
            }

            Text(autoContinueEnabled
                 ? "发送后自动由「\(binding.displayName)」续聊，无需再次 @"
                 : "已切换为仅人工讨论，本次发送不会唤醒「\(binding.displayName)」")
                .font(.system(size: 11))
                .foregroundStyle(autoContinueEnabled ? OrcaTwinPalette.cyanInk : OrcaTwinPalette.mutedInk)
                .lineLimit(1)
                .truncationMode(.tail)
                .padding(.horizontal, 4)
                .accessibilityIdentifier("branchAutoContinueHint")
        }
    }

    // MARK: - Data Loading & Actions

    private func syncDefaultAutoContinueIfNeeded() {
        guard !userTouchedAutoContinue else { return }
        autoContinueEnabled = responderBinding.isBound
    }

    private func applySummary(_ next: MessageThreadSummary) {
        var normalized = next
        if normalized.rootSeq <= 0 { normalized.rootSeq = destination.rootSeq }
        threadSummary = normalized
        rootMessage.threadSummary = normalized
        syncDefaultAutoContinueIfNeeded()
        onSummaryUpdated?(normalized)
    }

    private func loadThread(earlier: Bool, silent: Bool = false) async {
        if earlier {
            guard !loadingEarlier, hasMore else { return }
            loadingEarlier = true
        } else if !silent && threadMessages.isEmpty {
            loadingInitial = true
        }
        defer {
            loadingInitial = false
            loadingEarlier = false
        }
        let earliestSeq = earlier ? threadMessages.first(where: { $0.seq > 0 })?.seq : nil
        do {
            let page = try await space.api.threadMessages(
                roomId: destination.roomId,
                rootSeq: destination.rootSeq,
                before: earliestSeq,
                limit: 50
            )
            guard !Task.isCancelled else { return }
            rootMessage = page.rootMessage
            if let origin = page.originQuestion {
                originQuestion = origin
            }
            if let summary = page.threadSummary {
                applySummary(summary)
            }
            hasMore = page.hasMore
            if earlier {
                let anchor = earliestSeq
                threadMessages = ChatBranchPresentation.mergeThreadMessages(existing: threadMessages, incoming: page.messages)
                if let anchor { scrollToSeq = anchor }
            } else {
                let previousCount = threadMessages.count
                threadMessages = ChatBranchPresentation.mergeThreadMessages(existing: threadMessages, incoming: page.messages)
                if previousCount == 0 || atEnd {
                    jump += 1
                }
            }
            mergeAuxiliary(page)
            loadError = nil
        } catch {
            guard !Task.isCancelled else { return }
            if error.isNotFoundError && !earlier && threadMessages.isEmpty {
                // Fresh 0-reply branch not yet persisted on server -> show clean empty state.
                loadError = nil
                return
            }
            if !silent || threadMessages.isEmpty {
                loadError = error.localizedDescription
            }
        }
    }

    private func mergeAuxiliary(_ page: ThreadMessagesPage) {
        if let attachments = page.attachments {
            let grouped = Dictionary(grouping: attachments, by: \.seq)
            for (seq, list) in grouped {
                threadFiles[seq] = list
            }
        }
        for msg in page.messages {
            if let name = msg.fileName {
                var list = threadFiles[msg.seq] ?? []
                if !list.contains(where: { $0.idx == 0 }) {
                    list.insert(Attachment(seq: msg.seq, idx: 0, fileName: name, mediaType: msg.mediaType), at: 0)
                }
                threadFiles[msg.seq] = list
            }
        }
        if let reactions = page.reactions {
            let grouped = Dictionary(grouping: reactions, by: \.seq)
            for (seq, list) in grouped {
                threadReactions[seq] = list
            }
        }
        if let conversions = page.conversions {
            let grouped = Dictionary(grouping: conversions, by: \.seq)
            for (seq, list) in grouped {
                threadConversions[seq] = list.filter(\.isVisible)
            }
        }
    }

    private func sendMessage() async {
        let text = composerText.trimmed
        guard !text.isEmpty, !sending else { return }
        guard text.utf16.count <= 12000 else {
            sendError = "消息超过 12,000 字，请分段发送"
            return
        }
        guard space.network.isOnline else {
            sendError = "当前离线，联网后即可发送分支回复"
            return
        }
        sending = true
        sendError = nil
        let nonce = String.requestID
        let payload = ChatBranchPresentation.effectiveSendPayload(
            binding: responderBinding,
            autoContinueEnabled: autoContinueEnabled
        )
        defer { sending = false }
        do {
            let seq = try await space.api.sendThreadMessage(
                roomId: destination.roomId,
                rootSeq: destination.rootSeq,
                body: composerText,
                autoContinueTarget: payload.target,
                autoContinueTwinBotId: payload.twinBotId,
                nonce: nonce
            )
            composerText = ""
            let meName = space.person(in: destination.roomId, member: space.me)?.name ?? "我"
            let sent = Message(
                seq: seq,
                senderId: space.me,
                author: meName,
                body: text,
                createdAt: ChatTimestampFormatter.formatServerLocalISO(Date()),
                nonce: nonce,
                recalled: false,
                revision: 0,
                threadRootSeq: destination.rootSeq
            )
            threadMessages = ChatBranchPresentation.mergeThreadMessage(sent, into: threadMessages)
            var updatedSummary = threadSummary ?? MessageThreadSummary(
                rootSeq: destination.rootSeq,
                replyCount: 0,
                participantNames: [],
                boundTwinBotId: responderBinding.twinBotId,
                boundTwinName: responderBinding.target == .twin ? responderBinding.displayName : nil,
                boundAi: responderBinding.target == .ai,
                generating: false
            )
            updatedSummary.replyCount = max(updatedSummary.replyCount + 1, threadMessages.filter { $0.seq > 0 }.count)
            if !updatedSummary.participantNames.contains(meName) {
                updatedSummary.participantNames.append(meName)
            }
            if payload.target != .none {
                updatedSummary.generating = true
            }
            applySummary(updatedSummary)
            space.recordThreadSummaryEvent(ThreadSummaryEvent(
                roomId: destination.roomId,
                rootSeq: destination.rootSeq,
                threadSummary: updatedSummary
            ))
            jump += 1
            await loadThread(earlier: false, silent: true)
        } catch {
            sendError = "发送失败：" + error.localizedDescription
        }
    }

    private func openActionMenu(for message: Message) {
        guard message.seq > 0 else { return }
        if focused {
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            focused = false
        }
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
            case .fileName:
                if let name = files.first(where: { !$0.isAudioOrVideo && !$0.fileName.trimmed.isEmpty })?.fileName {
                    ChatMessageClipboard.copyText(name)
                    showToast("已复制文件名")
                }
            case .image:
                break
            }
        case .copyMarkdown:
            actionTarget = nil
            ChatMessageClipboard.copyMarkdown(for: message)
            showToast("已复制 Markdown 原文")
        case .copyLink:
            actionTarget = nil
            if let url = ChatMessageMenuModel.messageLinkURL(baseURL: space.api.baseURL, roomId: destination.roomId, seq: message.seq) {
                ChatMessageClipboard.copyText(url)
                showToast("已复制消息链接")
            }
        case .reply:
            actionTarget = nil
            focused = true
        case .aiExplain:
            scheduleAfterActionSheet {
                aiLookupInput = AiLookupInitialInput.fromChatMessage(message.copyableText)
            }
        case .collect:
            actionTarget = nil
            Task { await collectToTodo(message) }
        case .note:
            scheduleAfterActionSheet {
                Task { await saveToNote(message) }
            }
        case .edit:
            scheduleAfterActionSheet { editing = message }
        case .recall:
            scheduleAfterActionSheet { recalling = message }
        case .delete:
            scheduleAfterActionSheet { deletingTarget = message }
        case .branchReply, .orca, .select:
            actionTarget = nil
        }
    }

    private func handleBubbleAction(_ action: MessageBubble.Action, message: Message) {
        switch action {
        case .note: Task { await saveToNote(message) }
        case .collect: Task { await collectToTodo(message) }
        case .edit: editing = message
        case .recall: recalling = message
        case .restore, .orca, .select: break
        }
    }

    private func saveToNote(_ message: Message) async {
        guard processing.insert(message.seq).inserted else { return }
        defer { processing.remove(message.seq) }
        let serverConvs = threadConversions[message.seq] ?? []
        if space.hasOwnNote(in: destination.roomId, seq: message.seq, server: serverConvs) {
            do {
                let msg = try await space.cancelMessageConversion(
                    room: destination.roomId,
                    seq: message.seq,
                    kind: .note,
                    serverConversions: serverConvs
                )
                threadConversions[message.seq] = serverConvs.filter { !($0.mine && $0.kind == .note) }
                showToast(msg)
            } catch {
                showToast("取消转小记失败：" + error.localizedDescription)
            }
            return
        }
        do {
            let msg = try await space.collectMessagesToNote(
                [message],
                in: destination.roomId,
                roomTitle: destination.roomName,
                attachmentsBySeq: threadFiles
            )
            showToast(msg)
        } catch {
            notice = "转小记失败：" + error.localizedDescription
        }
    }

    private func collectToTodo(_ message: Message) async {
        guard processing.insert(message.seq).inserted else { return }
        defer { processing.remove(message.seq) }
        let serverConvs = threadConversions[message.seq] ?? []
        if space.hasOwnTodo(in: destination.roomId, seq: message.seq, server: serverConvs) {
            do {
                let msg = try await space.cancelMessageConversion(
                    room: destination.roomId,
                    seq: message.seq,
                    kind: .todo,
                    serverConversions: serverConvs
                )
                threadConversions[message.seq] = serverConvs.filter { !($0.mine && ($0.kind == .todo || $0.kind == .task)) }
                showToast(msg)
            } catch {
                showToast("取消转待办失败：" + error.localizedDescription)
            }
            return
        }
        do {
            let msg = try await space.collectMessageToTodo(
                message,
                in: destination.roomId,
                roomTitle: destination.roomName,
                attachments: threadFiles[message.seq] ?? []
            )
            showToast(msg)
        } catch {
            notice = "转待办失败：" + error.localizedDescription
        }
    }

    private func recallMessage(_ message: Message) async {
        do {
            try await space.api.change(destination.roomId, message: message, edit: nil)
            if let idx = threadMessages.firstIndex(where: { $0.seq == message.seq }) {
                threadMessages[idx].recalled = true
                threadMessages[idx].body = ""
            }
        } catch {
            notice = error.localizedDescription
        }
    }

    private func deleteMessage(_ message: Message) async {
        do {
            _ = try await space.deleteMessages(in: destination.roomId, seqs: [message.seq])
            threadMessages.removeAll { $0.seq == message.seq }
            showToast("已删除消息")
        } catch {
            notice = Workspace.deleteErrorMessage(for: error)
        }
    }

    private func react(to message: Message, emoji: String) async {
        guard !reacting else { return }
        let value = Reaction(seq: message.seq, memberId: space.me, emoji: emoji)
        let active = !(threadReactions[message.seq] ?? []).contains(value)
        reacting = true
        defer { reacting = false }
        do {
            try await space.api.react(destination.roomId, seq: message.seq, emoji: emoji, active: active)
            var current = threadReactions[message.seq] ?? []
            current.removeAll { $0 == value }
            if active { current.append(value) }
            threadReactions[message.seq] = current
        } catch {
            sendError = "回应失败：" + error.localizedDescription
        }
    }

    private func cancelTwin(dispatchId: String) async {
        guard !twinActionBusy, !dispatchId.isEmpty else { return }
        twinActionBusy = true
        defer { twinActionBusy = false }
        do {
            _ = try await space.api.cancelGroupOrcaTwinDispatch(roomId: destination.roomId, dispatchId: dispatchId)
            await loadThread(earlier: false, silent: true)
            showToast("已取消本次分身请求")
        } catch {
            notice = error.localizedDescription
        }
    }

    private func retryTwin(dispatchId: String) async {
        guard !twinActionBusy, !dispatchId.isEmpty else { return }
        twinActionBusy = true
        defer { twinActionBusy = false }
        do {
            _ = try await space.api.retryGroupOrcaTwinDispatch(roomId: destination.roomId, dispatchId: dispatchId)
            await loadThread(earlier: false, silent: true)
            showToast("已重新排队等待分身响应")
        } catch {
            notice = error.localizedDescription
        }
    }

    private func showToast(_ message: String) {
        withAnimation(.easeOut(duration: 0.2)) {
            toast = message
        }
    }
}

private struct BranchGeneratingStatusRow: View {
    let responderName: String
    let reduceMotion: Bool
    @State private var pulsing = false

    var body: some View {
        HStack(spacing: 8) {
            Circle()
                .fill(OrcaTwinPalette.cyanInk)
                .frame(width: 7, height: 7)
                .scaleEffect(pulsing && !reduceMotion ? 0.72 : 1.0)
                .opacity(pulsing && !reduceMotion ? 0.40 : 1.0)
            Text("\(responderName) 正在分支中生成回复…")
                .font(.caption.weight(.medium))
                .foregroundStyle(OrcaTwinPalette.cyanInk)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8.5)
        .background(OrcaTwinPalette.cyanFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(OrcaTwinPalette.cyanBorder, lineWidth: 0.85)
        }
        .frame(maxWidth: 280, alignment: .leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.leading, 42)
        .accessibilityIdentifier("branchGeneratingIndicator")
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 1.3).repeatForever(autoreverses: true)) {
                pulsing = true
            }
        }
    }
}
#endif
