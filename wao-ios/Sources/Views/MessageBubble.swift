import SwiftUI
import QuickLook

struct MessageBubble: View {
    let message: Message
    let mine: Bool
    let receipt: ChatStatus.Receipt?
    let room: String
    let files: [Attachment]
    let reactions: [Reaction]
    let openPhoto: (Attachment) -> Void
    let showReactions: () -> Void
    let toggle: (String) -> Void
    let botVersion: Int?
    let action: (Action) -> Void
    enum Action { case edit, recall, collect, note, restore, orca, select }
    let canRestore: Bool
    let conversions: [MessageConversionItem]
    let hasOwnTodo: Bool
    var onSelectConversions: (([MessageConversionItem]) -> Void)? = nil
    var selecting: Bool = false
    var isSelected: Bool = false
    var onToggleSelect: (() -> Void)? = nil
    var isActionHighlighted: Bool = false
    var onOpenMenu: (() -> Void)? = nil
    var twinActionBusy: Bool = false
    var onCancelTwin: ((String) -> Void)? = nil
    var onRetryTwin: ((String) -> Void)? = nil
    var onCopyTwin: (() -> Void)? = nil
    var collectingWeReadQuote: Bool = false
    var onCollectWeReadQuote: ((WeReadQuoteCardPayload) -> Void)? = nil
    var onDeletedQuoteTap: (() -> Void)? = nil
    var inThreadContext: Bool = false
    var onOpenBranch: (() -> Void)? = nil
    var onOpenDirectCall: ((DirectCallRecord) -> Void)? = nil
    let reply: () -> Void
    @EnvironmentObject private var space: Workspace

    private var groups: [[Reaction]] {
        var seen = Set<String>()
        return reactions.compactMap { response in
            guard seen.insert(response.emoji).inserted else { return nil }
            return reactions.filter { $0.emoji == response.emoji }
        }
    }

    private func names(_ group: [Reaction]) -> String {
        let first = group.prefix(2).map { value in
            value.memberId == space.me ? "我" :
                space.person(in: room, member: value.memberId)?.name ?? "成员"
        }.joined(separator: "、")
        return group.count > 2 ? first + "等 \(group.count) 人" : first
    }

    private var isBot: Bool {
        message.senderId.hasPrefix("bot:")
    }

    private var isTwin: Bool {
        message.isOrcaTwinMessage
    }

    private var isAiAnswer: Bool {
        message.isAiAnswerMessage
    }

    private var isAssistantCard: Bool {
        message.isAssistantCardMessage
    }

    private var isTwinNotice: Bool {
        message.isOrcaTwinNotice
    }

    private var botAccentColor: Color {
        if isAssistantCard { return OrcaTwinPalette.cyanInk }
        let palette: [Color] = [.teal, .indigo, .wao, .blue, .purple]
        return palette[message.author.utf8.reduce(0) { ($0 + Int($1)) % palette.count }]
    }

    @ViewBuilder
    private var avatar: some View {
        if isBot && (botVersion == nil || botVersion == 0) {
            ZStack {
                RoundedRectangle(cornerRadius: 34 * 0.36, style: .continuous)
                    .fill(isAssistantCard ? OrcaTwinPalette.cyanFill : botAccentColor.opacity(0.16))
                Image(systemName: "sparkles")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(botAccentColor)
            }
            .frame(width: 34, height: 34)
            .overlay {
                RoundedRectangle(cornerRadius: 34 * 0.36, style: .continuous)
                    .stroke(isAssistantCard ? OrcaTwinPalette.cyanBorder : botAccentColor.opacity(0.28), lineWidth: 1)
            }
            .accessibilityHidden(true)
        } else {
            let person = space.person(in: room, member: message.senderId)
            Avatar(name: message.author, size: 34, source: isBot ? String(message.senderId.dropFirst(4)) : message.senderId,
                   version: isBot ? botVersion : person?.avatarVersion, botRoom: isBot ? room : nil)
        }
    }

    var body: some View {
        if message.recalled {
            HStack(spacing: 8) {
                if selecting {
                    Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                        .font(.title3)
                        .foregroundStyle(isSelected ? Color.wao : Color.secondary)
                        .accessibilityLabel(isSelected ? "已选" : "未选")
                        .accessibilityIdentifier("select-\(message.seq)")
                }
                Spacer(minLength: 0)
                HStack(spacing: 6) {
                    Text((mine ? "你" : message.author) + "撤回了一条消息").foregroundStyle(.secondary)
                    if !selecting && mine && canRestore { Button("重新编辑") { action(.restore) } }
                }
                .font(.footnote)
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(
                    (isActionHighlighted || (selecting && isSelected)) ? Color.wao.opacity(0.10) : Color.clear,
                    in: Capsule()
                )
                .background(
                    BubbleLongPressTrigger(
                        enabled: !selecting && message.seq > 0
                    ) {
                        onOpenMenu?()
                    }
                )
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
            .highPriorityGesture(
                TapGesture().onEnded { onToggleSelect?() },
                including: selecting ? .gesture : .subviews
            )
        } else if isTwinNotice {
            HStack(spacing: 8) {
                if selecting {
                    Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                        .font(.title3)
                        .foregroundStyle(isSelected ? Color.wao : Color.secondary)
                        .accessibilityLabel(isSelected ? "已选" : "未选")
                        .accessibilityIdentifier("select-\(message.seq)")
                }
                OrcaTwinNoticeRow(text: message.body)
                    .background(
                        BubbleLongPressTrigger(
                            enabled: !selecting && message.seq > 0
                        ) {
                            onOpenMenu?()
                        }
                    )
            }
            .contentShape(Rectangle())
            .highPriorityGesture(
                TapGesture().onEnded { onToggleSelect?() },
                including: selecting ? .gesture : .subviews
            )
        } else {
            HStack(alignment: .top, spacing: 8) {
                if selecting {
                    Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                        .font(.title3)
                        .foregroundStyle(isSelected ? Color.wao : Color.secondary)
                        .padding(.top, 8)
                        .accessibilityLabel(isSelected ? "已选" : "未选")
                        .accessibilityIdentifier("select-\(message.seq)")
                }
                if mine { Spacer(minLength: 12) } else { avatar }
                VStack(alignment: mine ? .trailing : .leading, spacing: 5) {
                    HStack(spacing: 6) {
                        if !mine {
                            Text(message.author).fontWeight(.medium)
                            if isBot && !isAssistantCard {
                                Text("Bot")
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(botAccentColor)
                                    .padding(.horizontal, 5)
                                    .padding(.vertical, 1)
                                    .background(botAccentColor.opacity(0.12), in: Capsule())
                            }
                        }
                        if let receipt {
                            Text(receipt.label)
                                .fontWeight(receipt.unread > 0 ? .medium : .regular)
                                .foregroundStyle(receipt.unread > 0 ? Color.wao : Color.secondary)
                                .accessibilityIdentifier("receipt-\(message.seq)")
                        }
                        if message.revision > 0 && !isAssistantCard && !message.isDirectCallMessage { Text("已编辑") }
                        Text(message.createdAt.shortTime)
                        Button(action: showReactions) {
                            Image(systemName: "face.smiling").padding(.horizontal, 5).padding(.vertical, 3)
                        }.accessibilityLabel("表情回应").accessibilityIdentifier("react-" + String(message.seq))
                    }.font(.caption).foregroundStyle(.secondary)
                    if isAssistantCard {
                        let cardMeta = message.meta ?? MessageMeta(
                            kind: isAiAnswer ? "ai_answer" : "orca_twin",
                            state: .succeeded
                        )
                        OrcaTwinMessageView(
                            seq: message.seq,
                            bodyText: message.body,
                            meta: cardMeta,
                            badgeKind: isAiAnswer ? .ai : .twin,
                            inThreadContext: inThreadContext,
                            canOperate: cardMeta.canOperate(viewerId: space.me),
                            viewerId: space.me,
                            busy: twinActionBusy,
                            linksEnabled: !selecting,
                            onCancel: { onCancelTwin?($0) },
                            onRetry: { onRetryTwin?($0) },
                            onCopy: { onCopyTwin?() },
                            onSaveNote: { action(.note) },
                            onBranchReply: {
                                if let onOpenBranch {
                                    onOpenBranch()
                                } else {
                                    reply()
                                }
                            }
                        )
                        .overlay {
                            if isActionHighlighted || (selecting && isSelected) {
                                RoundedRectangle(cornerRadius: 14, style: .continuous)
                                    .stroke(Color.wao, lineWidth: 1.5)
                            }
                        }
                        .allowsHitTesting(!selecting)
                        .environment(\.openURL, OpenURLAction { url in
                            guard !selecting, TextLinkParser.isSafeOpenableURL(url) else { return .discarded }
                            return .systemAction
                        })
                        .background(
                            BubbleLongPressTrigger(
                                enabled: !selecting && !message.recalled && message.seq > 0
                            ) {
                                onOpenMenu?()
                            }
                        )
                    } else if let directCall = message.directCallRecord {
                        DirectCallBubbleView(
                            seq: message.seq,
                            record: directCall,
                            mine: mine,
                            isHighlighted: isActionHighlighted || (selecting && isSelected),
                            onTapActive: directCall.status == .active ? { onOpenDirectCall?(directCall) } : nil
                        )
                        .allowsHitTesting(!selecting)
                        .background(
                            BubbleLongPressTrigger(
                                enabled: !selecting && !message.recalled && message.seq > 0
                            ) {
                                onOpenMenu?()
                            }
                        )
                    } else if let weReadQuote = message.weReadQuotePayload {
                        WeReadQuoteBubbleCard(
                            seq: message.seq,
                            payload: weReadQuote,
                            collecting: collectingWeReadQuote,
                            collected: conversions.contains(where: { $0.mine && $0.kind == .note && $0.status != "revoked" }),
                            onCollect: { onCollectWeReadQuote?(weReadQuote) }
                        )
                        .overlay {
                            if isActionHighlighted || (selecting && isSelected) {
                                RoundedRectangle(cornerRadius: 14, style: .continuous)
                                    .stroke(Color.wao, lineWidth: 1.5)
                            }
                        }
                        .allowsHitTesting(!selecting)
                        .background(
                            BubbleLongPressTrigger(
                                enabled: !selecting && !message.recalled && message.seq > 0
                            ) {
                                onOpenMenu?()
                            }
                        )
                    } else {
                        bubbleContentCard
                    }
                    if !inThreadContext, let summary = message.threadSummary, summary.shouldShowPill {
                        ChatBranchSummaryPill(
                            seq: message.seq,
                            summary: summary,
                            enabled: !selecting,
                            onTap: { onOpenBranch?() }
                        )
                        .allowsHitTesting(!selecting)
                    }
                    MessageConversionBadges(items: conversions, seq: message.seq, onSelect: selecting ? nil : onSelectConversions)
                        .allowsHitTesting(!selecting)
                    if !groups.isEmpty {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 6) {
                                ForEach(groups, id: \.self) { group in
                                    if let first = group.first {
                                        let own = group.contains { $0.memberId == space.me }
                                        Button { toggle(first.emoji) } label: {
                                            HStack(spacing: 5) {
                                                if first.emoji.hasPrefix("fs|"),
                                                   let key = first.emoji.split(separator: "|").dropFirst().first,
                                                   let image = ChatEmoji.byKey[String(key)]?.image {
                                                    Image(uiImage: image).accessibilityLabel(first.label)
                                                } else { Text(first.label) }
                                                Text(names(group)).font(.caption).lineLimit(1)
                                            }.padding(.horizontal, 9).frame(minHeight: 32)
                                             .foregroundStyle(own ? Color.wao : Color.primary)
                                             .background(own ? Color.wao.opacity(0.12) : Color(.secondarySystemGroupedBackground), in: Capsule())
                                             .overlay(Capsule().stroke(own ? Color.wao.opacity(0.38) : Color.clear))
                                        }.accessibilityIdentifier("reaction-\(message.seq)-\(first.emoji)")
                                    }
                                }
                            }
                        }.defaultScrollAnchor(mine ? .trailing : .leading)
                         .frame(maxWidth: 248)
                         .allowsHitTesting(!selecting)
                    }
                }
                .layoutPriority(1)
                if mine { avatar } else { Spacer(minLength: 12) }
            }
            .contentShape(Rectangle())
            .highPriorityGesture(
                TapGesture().onEnded { onToggleSelect?() },
                including: selecting ? .gesture : .subviews
            )
        }
    }

    private var bubbleContentCard: some View {
        VStack(alignment: .leading, spacing: 8) {
                        if message.isQuoteDeleted {
                            Text("原消息已删除")
                                .font(.footnote)
                                .italic()
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .padding(.leading, 8)
                                .overlay(alignment: .leading) {
                                    Capsule().fill(Color.secondary.opacity(0.45)).frame(width: 3)
                                }
                                .contentShape(Rectangle())
                                .onTapGesture {
                                    onDeletedQuoteTap?()
                                }
                                .accessibilityIdentifier("deletedQuote-\(message.seq)")
                        } else if let quote = message.quotePreview {
                            Text(quote)
                                .font(.footnote)
                                .foregroundStyle(
                                    mine
                                        ? Color(red: 68/255, green: 75/255, blue: 102/255)
                                        : Color(red: 82/255, green: 88/255, blue: 102/255)
                                )
                                .lineLimit(3)
                                .padding(.leading, 8)
                                .overlay(alignment: .leading) {
                                    Capsule().fill(Color.wao.opacity(mine ? 0.62 : 0.5)).frame(width: 3)
                                }
                        }
                        if files.isEmpty, let notice = GroupNotice(message) {
                            VStack(alignment: .leading, spacing: 10) {
                                Label(notice.title, systemImage: "bell.badge").font(.headline).foregroundStyle(Color.wao)
                                Divider()
                                ForEach(notice.parts.indices, id: \.self) { index in
                                    switch notice.parts[index] {
                                    case .paragraph(let text):
                                        LinkableText(text, linksEnabled: !selecting, tone: mine ? .outgoingBubble : .standard)
                                            .lineSpacing(3)
                                    case .link(let label, let url):
                                        Link(destination: url) { Label(label, systemImage: "arrow.up.right") }
                                            .buttonStyle(.bordered).tint(Color.wao)
                                    }
                                }
                            }.frame(maxWidth: 290, alignment: .leading)
                        } else if let card = ChatCard(body: message.body, rich: message.richBody, files: files) {
                            ChatCardView(card: card, room: room).id(message.revision)
                        } else {
                            let segments = ChatRichMedia.buildBubbleSegments(message: message, files: files)
                            VStack(alignment: .leading, spacing: 6) {
                                ForEach(Array(segments.enumerated()), id: \.offset) { index, segment in
                                    switch segment {
                                    case .plainText(let body, let rich):
                                        LinkableMessageText(
                                            body: body,
                                            richBody: rich,
                                            linksEnabled: !selecting,
                                            tone: mine ? .outgoingBubble : .standard
                                        )
                                        .lineSpacing(3)
                                    case .richText(let tokens):
                                        let needsExtraTop = index > 0 && {
                                            if case .richText = segments[index - 1] { return false }
                                            return true
                                        }()
                                        ChatRichParagraphSegmentView(
                                            seq: message.seq,
                                            tokens: tokens,
                                            linksEnabled: !selecting,
                                            tone: mine ? .outgoingBubble : .standard,
                                            onOpenAttachment: { idx in
                                                if let file = files.first(where: { $0.idx == idx && $0.isImage }) {
                                                    openPhoto(file)
                                                }
                                            }
                                        )
                                        .padding(.top, needsExtraTop ? 4 : 0)
                                    case .compactImages(let items):
                                        CompactImageStripView(
                                            seq: message.seq,
                                            items: items,
                                            room: room,
                                            nonce: message.nonce,
                                            openPhoto: openPhoto
                                        )
                                        .id("\(message.seq)-\(message.revision)-compact-\(index)")
                                    case .classicFile(let file):
                                        FileView(file: file, room: room, nonce: message.nonce, openPhoto: openPhoto)
                                            .id("\(file.idx)-\(message.revision)")
                                    }
                                }
                            }
                        }
                    }
                    .padding(.horizontal, 13).padding(.vertical, 10)
                    .background(
                        mine
                            ? Color.wao.opacity(0.13)
                            : (isBot ? botAccentColor.opacity(0.08) : Color.white),
                        in: RoundedRectangle(cornerRadius: 16, style: .continuous)
                    )
                    .overlay {
                        if isActionHighlighted || (selecting && isSelected) {
                            RoundedRectangle(cornerRadius: 16, style: .continuous)
                                .stroke(Color.wao, lineWidth: 1.5)
                        } else if isBot && !mine {
                            RoundedRectangle(cornerRadius: 16, style: .continuous)
                                .stroke(botAccentColor.opacity(0.22), lineWidth: 1)
                        } else if !mine {
                            RoundedRectangle(cornerRadius: 16, style: .continuous)
                                .stroke(Color(red: 235/255, green: 237/255, blue: 240/255), lineWidth: 0.75)
                        }
                    }
                    .allowsHitTesting(!selecting)
                    .environment(\.openURL, OpenURLAction { url in
                        guard !selecting, TextLinkParser.isSafeOpenableURL(url) else { return .discarded }
                        return .systemAction
                    })
                    .background(
                        BubbleLongPressTrigger(
                            enabled: !selecting && !message.recalled && message.seq > 0
                        ) {
                            onOpenMenu?()
                        }
                    )
    }
}

struct FileView: View {
    @EnvironmentObject var space: Workspace
    @EnvironmentObject var audio: ChatAudio
    @Environment(\.scenePhase) private var phase
    @State private var requestingPreview = false
    let file: Attachment
    private var audioID: String { "\(room)-\(file.seq)-\(file.idx)" }
    private var isVoice: Bool { file.mediaType?.hasPrefix("audio/") == true }
    private var voiceDurationSeconds: TimeInterval? {
        VoicePlaybackMath.parseDurationSeconds(fromFileName: file.fileName)
    }
    let room: String
    let nonce: String?
    @EnvironmentObject private var pictures: ChatPictures
    let openPhoto: (Attachment) -> Void
    private var imageKey: String { file.previewKey(room: room, nonce: nonce) }
    private var isImage: Bool { file.isImage }
    @State private var image: UIImage?
    @State private var loading = false
    @State private var problem: String?
    @State private var preview: URL?
    @State private var temporaryDirectory: URL?

    var body: some View {
        Group {
            if isVoice {
                VoiceMessagePlayerView(
                    audioID: audioID,
                    fallbackSeconds: voiceDurationSeconds,
                    loading: loading,
                    isPlaying: audio.playing == audioID,
                    progress: audio.progress,
                    currentTime: audio.currentTime,
                    duration: audio.duration,
                    speedPreset: audio.speedPreset,
                    onTogglePlay: {
                        if audio.playing == audioID {
                            audio.stop()
                        } else {
                            requestingPreview = true
                        }
                    },
                    onToggleSpeed: {
                        audio.changeSpeed()
                    },
                    onBeginScrub: {
                        audio.beginScrubbing()
                    },
                    onScrub: { value in
                        audio.scrub(to: value)
                    },
                    onCommitScrub: { value in
                        audio.commitScrub(to: value)
                    }
                )
            } else {
                Button {
                    if isImage { openPhoto(file) }
                    else { requestingPreview = true }
                } label: {
                    if file.isVideo {
                        let box = ChatMediaPlaceholderSizing.classicMediaSize(
                            cachedNaturalSize: ChatImageSizeCache.shared.size(for: imageKey)
                        )
                        if let poster = pictures.cached(imageKey) {
                            Image(uiImage: poster).resizable().scaledToFit()
                                .frame(maxWidth: 218, maxHeight: 240).clipShape(RoundedRectangle(cornerRadius: 10))
                                .overlay {
                                    if loading { ProgressView().tint(.white) }
                                    else { Image(systemName: "play.circle.fill").font(.largeTitle).foregroundStyle(.white).shadow(radius: 4) }
                                }
                        } else {
                            ZStack {
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .fill(Color.black.opacity(0.06))
                                if loading {
                                    ProgressView("正在加载视频").font(.caption)
                                } else {
                                    Label("播放视频", systemImage: "play.circle.fill")
                                        .font(.subheadline.weight(.medium))
                                        .foregroundStyle(Color.wao)
                                        .padding(8)
                                }
                            }
                            .frame(width: box.width, height: box.height)
                        }
                    } else if let image = image ?? pictures.cached(imageKey) {
                        let box = ChatMediaPlaceholderSizing.classicMediaSize(
                            cachedNaturalSize: ChatMediaSize(width: Double(image.size.width), height: Double(image.size.height))
                        )
                        Image(uiImage: image).resizable().scaledToFit()
                            .frame(width: box.width, height: box.height)
                            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    } else if isImage {
                        let box = ChatMediaPlaceholderSizing.classicMediaSize(
                            cachedNaturalSize: ChatImageSizeCache.shared.size(for: imageKey)
                        )
                        ZStack {
                            RoundedRectangle(cornerRadius: 10).fill(.secondary.opacity(0.08))
                            if problem != nil { Label("重新加载", systemImage: "arrow.clockwise") }
                            else { ProgressView("加载图片").font(.caption) }
                        }.frame(width: box.width, height: box.height)
                    } else if loading { ProgressView() }
                    else { FileLabel(name: file.fileName) }
                }
                .disabled(loading && !isImage)
                .accessibilityLabel(file.isVideo ? "播放视频" : "查看 " + file.fileName)
                .accessibilityValue(isImage && image == nil ? (problem == nil ? "加载中" : "加载失败") : "")
            }
        }
        .task(id: requestingPreview && phase == .active) {
            guard requestingPreview, phase == .active else { return }
            defer { requestingPreview = false }
            await fetch()
        }
        .onChange(of: phase) {
            if phase != .active {
                requestingPreview = false
                if isVoice || file.isVideo { preview = nil }
            }
        }
        .quickLookPreview($preview)
        .onChange(of: preview) { if preview == nil { cleanup() } }
        .onDisappear {
            image = nil
            if preview == nil { cleanup() }
        }
        .task {
            guard isImage, image == nil else { return }
            if let cached = pictures.cached(imageKey) { image = cached; return }
            // Avoid starting downloads for cells skipped during a fast scroll.
            do { try await Task.sleep(for: .milliseconds(80)) } catch { return }
            await fetch()
        }
        if let problem, !isImage || image != nil { Text(problem).font(.caption).foregroundStyle(.secondary) }
    }

    private func cleanup() {
        if let temporaryDirectory { try? FileManager.default.removeItem(at: temporaryDirectory) }
        temporaryDirectory = nil
    }

    private func fetch() async {
        guard !loading else { return }
        loading = true
        problem = nil
        defer { loading = false }
        do {
            if isImage {
                let api = space.api
                let result = try await pictures.load(imageKey, edge: 720) {
                    try await api.file(room, attachment: file, preview: true)
                }
                try Task.checkCancellation()
                image = result
                return
            }
            if isVoice {
                let voiceKey = "voice/\(room)/\(file.seq)/\(file.idx)"
                let data: Data
                if let cached = await space.mediaCache.read(voiceKey) {
                    data = cached
                } else {
                    let fetched = try await space.api.file(room, attachment: file)
                    data = fetched
                    await space.mediaCache.write(fetched, for: voiceKey)
                }
                try Task.checkCancellation()
                guard requestingPreview else { return }
                do { try audio.play(data, id: audioID, fallbackDuration: voiceDurationSeconds ?? 0); return }
                catch { problem = "此格式请用系统预览或在 Mac 上播放" }
            }
            let data = try await space.api.file(room, attachment: file)
            try Task.checkCancellation()
            guard requestingPreview else { return }
            if file.isVideo { audio.stop() }
            let directory = URL.temporaryDirectory.appending(path: String.requestID)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            temporaryDirectory = directory
            let ext = (file.fileName as NSString).pathExtension
            let url = directory.appending(path: "WAO").appendingPathExtension(
                ext.range(of: "^[a-zA-Z0-9]{1,10}$", options: .regularExpression) == nil ? "bin" : ext)
            try data.write(to: url, options: [.atomic, .completeFileProtection])
            preview = url
        } catch {
            cleanup()
            if !Task.isCancelled { problem = "附件加载失败，点按重试" }
        }
    }
}

struct CompactImageStripView: View {
    let seq: Int
    let items: [ChatNumberedAttachment]
    let room: String
    let nonce: String?
    let openPhoto: (Attachment) -> Void

    private let spacing: CGFloat = 6

    var body: some View {
        if items.count == 1, let single = items.first {
            CompactThumbnailTile(
                seq: seq,
                item: single,
                room: room,
                nonce: nonce,
                layout: .single,
                openPhoto: openPhoto
            )
        } else if items.count == 2 || items.count == 4 {
            let cellSize: CGFloat = 84
            let columns = Array(repeating: GridItem(.fixed(cellSize), spacing: spacing), count: 2)
            let gridWidth = 2 * cellSize + spacing

            LazyVGrid(columns: columns, alignment: .leading, spacing: spacing) {
                ForEach(items) { item in
                    CompactThumbnailTile(
                        seq: seq,
                        item: item,
                        room: room,
                        nonce: nonce,
                        layout: .fixedSquare(cellSize),
                        openPhoto: openPhoto
                    )
                }
            }
            .frame(width: gridWidth, alignment: .leading)
        } else {
            let maxCellSize: CGFloat = 88
            let columns = Array(repeating: GridItem(.flexible(minimum: 56, maximum: maxCellSize), spacing: spacing), count: 3)
            let maxGridWidth = 3 * maxCellSize + 2 * spacing

            LazyVGrid(columns: columns, alignment: .leading, spacing: spacing) {
                ForEach(items) { item in
                    CompactThumbnailTile(
                        seq: seq,
                        item: item,
                        room: room,
                        nonce: nonce,
                        layout: .flexibleSquare,
                        openPhoto: openPhoto
                    )
                }
            }
            .frame(maxWidth: maxGridWidth, alignment: .leading)
        }
    }
}

private enum CompactTileLayout {
    case single
    case fixedSquare(CGFloat)
    case flexibleSquare
}

private struct CompactThumbnailTile: View {
    let seq: Int
    let item: ChatNumberedAttachment
    let room: String
    let nonce: String?
    let layout: CompactTileLayout
    let openPhoto: (Attachment) -> Void

    @EnvironmentObject private var space: Workspace
    @EnvironmentObject private var pictures: ChatPictures
    @State private var image: UIImage?
    @State private var loading = false
    @State private var failed = false

    private var imageKey: String {
        item.attachment.previewKey(room: room, nonce: nonce)
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        Button {
            openPhoto(item.attachment)
        } label: {
            Group {
                if let loaded = image ?? pictures.cached(imageKey) {
                    switch layout {
                    case .fixedSquare(let size):
                        Color.clear
                            .frame(width: size, height: size)
                            .overlay {
                                Image(uiImage: loaded)
                                    .resizable()
                                    .scaledToFill()
                            }
                            .clipped()
                    case .flexibleSquare:
                        Color.clear
                            .aspectRatio(1, contentMode: .fit)
                            .overlay {
                                Image(uiImage: loaded)
                                    .resizable()
                                    .scaledToFill()
                            }
                            .clipped()
                    case .single:
                        let box = ChatMediaPlaceholderSizing.compactSingleSize(
                            cachedNaturalSize: ChatMediaSize(width: Double(loaded.size.width), height: Double(loaded.size.height))
                        )
                        Image(uiImage: loaded)
                            .resizable()
                            .scaledToFill()
                            .frame(width: box.width, height: box.height)
                            .clipped()
                    }
                } else {
                    let placeholder = ZStack {
                        Color.black.opacity(0.05)
                        if failed {
                            Image(systemName: "arrow.clockwise")
                                .font(.callout.weight(.medium))
                                .foregroundStyle(.secondary)
                        } else {
                            ProgressView().controlSize(.small)
                        }
                    }
                    switch layout {
                    case .fixedSquare(let size):
                        placeholder.frame(width: size, height: size)
                    case .flexibleSquare:
                        placeholder.aspectRatio(1, contentMode: .fit)
                    case .single:
                        let box = ChatMediaPlaceholderSizing.compactSingleSize(
                            cachedNaturalSize: ChatImageSizeCache.shared.size(for: imageKey)
                        )
                        placeholder.frame(width: box.width, height: box.height)
                    }
                }
            }
            .contentShape(shape)
            .clipShape(shape)
            .overlay {
                shape.stroke(Color.black.opacity(0.08), lineWidth: 0.5)
            }
            .overlay(alignment: .bottomLeading) {
                Text("#\(item.number)")
                    .font(.system(size: 10.5, weight: .semibold).monospacedDigit())
                    .foregroundStyle(.white)
                    .padding(.horizontal, 5.5)
                    .padding(.vertical, 2)
                    .background(Color.black.opacity(0.68), in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: 5, style: .continuous)
                            .stroke(Color.white.opacity(0.20), lineWidth: 0.5)
                    }
                    .padding(5)
                    .accessibilityHidden(true)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("查看图片 #\(item.number) \(item.attachment.fileName)")
        .accessibilityIdentifier("compactThumb-\(seq)-\(item.attachment.idx)")
        .task(id: imageKey) {
            guard image == nil else { return }
            if let cached = pictures.cached(imageKey) {
                image = cached
                return
            }
            await fetch()
        }
        .onDisappear {
            image = nil
        }
    }

    private func fetch() async {
        guard !loading else { return }
        loading = true
        failed = false
        defer { loading = false }
        do {
            let api = space.api
            let file = item.attachment
            let result = try await pictures.load(imageKey, edge: 480) {
                try await api.file(room, attachment: file, preview: true)
            }
            try Task.checkCancellation()
            image = result
        } catch {
            if !Task.isCancelled { failed = true }
        }
    }
}

struct PendingBubble: View {
    @EnvironmentObject private var space: Workspace
    let room: String
    let entry: OutgoingMessage
    let retry: () -> Void
    let discard: () -> Void
    @State private var options = false

    var body: some View {
        let draft = entry.draft
        HStack(spacing: 4) {
            Spacer(minLength: 12)
            if let reason = entry.failure {
                Button { options = true } label: {
                    Image(systemName: "exclamationmark.circle.fill").font(.title2)
                        .foregroundStyle(.red).frame(width: 44, height: 44)
                }
                .accessibilityLabel("发送失败，点按重发").accessibilityIdentifier("retryMessage")
                .confirmationDialog("发送未确认", isPresented: $options, titleVisibility: .visible) {
                    Button("重新发送", action: retry)
                    Button("删除本机副本", role: .destructive, action: discard)
                    Button("取消", role: .cancel) {}
                } message: { Text(reason) }
            }
            VStack(alignment: .trailing, spacing: 5) {
                Group {
                    switch entry.state {
                    case .waiting: Text("等待发送")
                    case .uploading(let percent):
                        if draft.media.isEmpty && draft.voice == nil { Text("发送中") }
                        else { Text(percent == 100 ? "等待确认" : "上传中 \(percent)%") }
                    case .failed: Text("发送失败").foregroundStyle(.red)
                    case .accepted: Text("已发送")
                    }
                }.font(.caption).foregroundStyle(.secondary)
                VStack(alignment: .leading, spacing: 6) {
                    if let quote = draft.quote { Text(quote).font(.caption).foregroundStyle(.secondary).lineLimit(2) }
                    if !draft.text.isEmpty {
                        LinkableMessageText(body: draft.text, richBody: nil, linksEnabled: true, tone: .outgoingBubble)
                            .lineSpacing(3)
                    }
                    if draft.voice != nil { Label("语音 \(draft.voiceSeconds ?? 0)″", systemImage: "waveform") }
                    if !draft.media.isEmpty {
                        LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: min(3, draft.media.count))) {
                            ForEach(draft.media) { item in
                                DraftPhoto(bytes: item.video?.poster ?? item.bytes)
                                    .overlay { if item.video != nil { Image(systemName: "play.circle.fill").foregroundStyle(.white) } }
                            }
                        }.frame(maxWidth: CGFloat(min(3, draft.media.count)) * 80)
                    }
                }.padding(12).background(Color.wao.opacity(0.14), in: RoundedRectangle(cornerRadius: 16))
            }
            let person = space.person(in: room, member: space.me)
            Avatar(name: person?.name ?? "我", size: 34, source: space.me, version: person?.avatarVersion)
        }
    }
}
