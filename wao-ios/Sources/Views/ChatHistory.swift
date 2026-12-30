import SwiftUI

struct ChatHistory: View {
    let room: String
    let live: [Message]
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            RoomHistory(room: room, live: live)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } } }
        }
    }
}

struct RoomHistory: View {
    let room: String
    var live: [Message] = []
    var title = "查找聊天记录"
    @State var query = ""
    @EnvironmentObject private var space: Workspace
    @State private var kind = HistoryFilter.Kind.all
    @State private var sender = ""
    @State private var day = ""
    @State private var date = Date.now
    @State private var pickingDate = false

    private var people: [Inbox.Person] {
        space.inbox.people.filter { $0.roomId == room && $0.memberId != space.me }
    }

    private var senderLabel: String {
        if sender == space.me { return "我" }
        return people.first { $0.memberId == sender }?.name ?? "发送人"
    }

    private var filter: HistoryFilter {
        HistoryFilter(term: query.trimmed, kind: kind, sender: sender, day: day)
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 4) {
                    ForEach(HistoryFilter.Kind.allCases, id: \.self) { option in
                        Button { kind = option } label: {
                            Text(option.rawValue).font(.subheadline.weight(kind == option ? .semibold : .regular))
                                .foregroundStyle(kind == option ? Color.wao : Color.secondary)
                                .padding(.horizontal, 12).frame(minHeight: 36)
                                .background(kind == option ? Color.wao.opacity(0.11) : Color.clear, in: Capsule())
                        }.accessibilityAddTraits(kind == option ? .isSelected : [])
                    }
                }.padding(.horizontal, 12)
            }.padding(.top, 6)
            HStack(spacing: 16) {
                Menu {
                    Picker("发送人", selection: $sender) {
                        Text("全部发送人").tag("")
                        Text("我").tag(space.me)
                        ForEach(people, id: \.memberId) { Text($0.name).tag($0.memberId) }
                    }
                } label: {
                    Label(senderLabel, systemImage: "person").lineLimit(1)
                        .foregroundStyle(sender.isEmpty ? Color.secondary : Color.wao)
                }.accessibilityIdentifier("historySender")
                Button { pickingDate = true } label: {
                    Label(day.isEmpty ? "日期" : day, systemImage: "calendar")
                        .foregroundStyle(day.isEmpty ? Color.secondary : Color.wao)
                }.fixedSize().accessibilityIdentifier("historyDate")
                Spacer(minLength: 0)
                if !day.isEmpty || !sender.isEmpty || kind != .all {
                    Button("重置") { day = ""; sender = ""; kind = .all }.fixedSize()
                }
            }.font(.subheadline).frame(minHeight: 46).padding(.horizontal)
            Divider()
            HistoryResults(room: room, filter: filter, live: live).id(filter)
        }
        .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "消息内容或附件名")
        .sheet(isPresented: $pickingDate) {
            NavigationStack {
                DatePicker("选择日期", selection: $date, in: ...Date.now, displayedComponents: .date)
                    .datePickerStyle(.graphical).environment(\.timeZone, WorkDate.zone).padding(.horizontal)
                    .navigationTitle("选择日期").navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("不限日期") { day = ""; pickingDate = false }
                        }
                        ToolbarItem(placement: .confirmationAction) {
                            Button("确定") {
                                day = WorkDate.day(date)
                                pickingDate = false
                            }
                        }
                    }
            }.presentationDetents([.height(460), .large])
             .preferredColorScheme(.light)
        }
    }
}

private struct HistoryResults: View {
    let room: String
    let filter: HistoryFilter
    let live: [Message]
    @EnvironmentObject private var space: Workspace
    @State private var matches: [HistoryHit] = []
    @State private var deletedSeqs: Set<Int> = []
    @State private var before: Int?
    @State private var loading = true
    @State private var problem: String?

    private var visible: [HistoryHit] {
        let current = Dictionary(uniqueKeysWithValues: live.map { ($0.seq, $0) })
        return matches.filter { hit in
            guard !deletedSeqs.contains(hit.id) else { return false }
            guard let row = current[hit.id] else { return true }
            return !row.recalled && row.revision <= hit.message.revision
        }
    }

    var body: some View {
        let rows = visible
        List {
            ForEach(rows) { hit in
                NavigationLink {
                    HistoryContext(room: room, seq: hit.id)
                } label: {
                    HistoryRow(hit: hit, term: filter.term)
                }.accessibilityIdentifier("historyHit-\(hit.id)")
            }
            if loading { ProgressView().frame(maxWidth: .infinity) }
            else if let problem { LoadProblem(message: problem) { loading = true } }
            else if before != nil {
                Button(rows.isEmpty ? "本页没有匹配，继续查找更早记录" : "加载更早的记录") { loading = true }
            }
        }
        .listStyle(.plain)
        .scrollDismissesKeyboard(.immediately)
        .overlay {
            if rows.isEmpty && !loading && problem == nil && before == nil {
                ContentUnavailableView(filter == HistoryFilter() ? "暂无聊天记录" : "没有找到相关消息",
                                       systemImage: "magnifyingglass")
            }
        }
        .task(id: loading) {
            guard loading else { return }
            problem = nil
            do {
                if before == nil && !filter.term.isEmpty { try await Task.sleep(for: .milliseconds(300)) }
                let info = space.inbox.rooms.first { $0.id == room }
                let batch = try await filter.load(before: before, joined: info?.joinedSeq ?? 0, last: info?.lastSeq ?? 0) {
                    try await space.api.messages(room, before: $0, query: $1)
                }
                try Task.checkCancellation()
                matches += batch.hits
                before = batch.before
            } catch {
                guard !Task.isCancelled else { return }
                problem = error.localizedDescription
            }
            loading = false
        }
        .onChange(of: space.messageUpdateTick) {
            guard let event = space.lastMessageUpdateEvent,
                  event.roomId == room,
                  event.action == "deleted" else { return }
            deletedSeqs.formUnion(event.seqs)
        }
    }
}

struct HistoryRow: View {
    let hit: HistoryHit
    let term: String

    private var excerpt: AttributedString {
        var text = AttributedString(hit.excerpt(term))
        if !term.isEmpty, let range = text.range(of: term, options: [.caseInsensitive, .diacriticInsensitive]) {
            text[range].foregroundColor = .wao
            text[range].font = .body.bold()
        }
        return text
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(hit.message.author).fontWeight(.medium).lineLimit(1)
                Spacer()
                Text(hit.message.createdAt.replacingOccurrences(of: "T", with: " ").prefix(16))
            }.font(.caption).foregroundStyle(.secondary)
            HStack(alignment: .firstTextBaseline, spacing: 5) {
                if !hit.files.isEmpty { Image(systemName: "paperclip").foregroundStyle(.secondary) }
                Text(excerpt).lineLimit(3)
            }
        }.padding(.vertical, 4)
    }
}

// Keep the search window separate so opening an old hit never moves the conversation's read cursor.
struct HistoryContext: View {
    let room: String
    let seq: Int
    @EnvironmentObject private var space: Workspace
    @State private var timeline = Timeline()
    @State private var problem: String?
    private enum Direction { case earlier, later }
    @State private var loading = false
    @State private var requestedDirection: Direction?
    @State private var gallery: ChatGallery?
    @State private var conversionDetail: [MessageConversionItem]?
    @State private var openingNoteID: String?
    @State private var openingTodoDraft: TodoDraft?
    @Environment(\.scenePhase) private var phase
    @StateObject private var audio = ChatAudio()

    private var roomInfo: Room? { space.inbox.rooms.first { $0.id == room } }

    @ViewBuilder
    private func pageControl(_ direction: Direction) -> some View {
        if loading && requestedDirection == direction {
            ProgressView()
        } else if let problem, requestedDirection == direction {
            LoadProblem(message: problem) { await load(direction) }
        } else {
            Button(direction == .earlier ? "查看更早消息" : "查看后续消息") {
                Task { await load(direction) }
            }.disabled(loading)
        }
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                if timeline.messages.isEmpty {
                    if let problem { LoadProblem(message: problem) { await load() } }
                    else { ProgressView() }
                } else if timeline.hasEarlier, let first = timeline.messages.first, first.seq > (roomInfo?.joinedSeq ?? 0) + 1 {
                    pageControl(.earlier)
                }
                LazyVStack(alignment: .leading, spacing: 12) {
                    ForEach(timeline.messages) { message in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(message.author + " · " + message.createdAt.replacingOccurrences(of: "T", with: " ").prefix(16))
                                .font(.caption).foregroundStyle(.secondary)
                            if message.seq == seq { Text("匹配消息").foregroundStyle(Color.wao).font(.caption.bold()) }
                            if !message.recalled {
                                if message.isQuoteDeleted {
                                    Text("原消息已删除").lineLimit(1).font(.footnote).italic().foregroundStyle(.secondary)
                                } else if let quote = message.quotePreview {
                                    Text(quote).lineLimit(3).font(.footnote).foregroundStyle(.secondary)
                                }
                            }
                            if !message.recalled {
                                let files = timeline.files[message.seq] ?? []
                                let openPhoto: (Attachment) -> Void = {
                                    gallery = ChatGallery(timeline: timeline, opening: $0)
                                }
                                if message.hasInlineAttachments {
                                    let segments = ChatRichMedia.buildBubbleSegments(message: message, files: files)
                                    VStack(alignment: .leading, spacing: 6) {
                                        ForEach(Array(segments.enumerated()), id: \.offset) { index, segment in
                                            switch segment {
                                            case .plainText(let body, let rich):
                                                LinkableMessageText(body: body, richBody: rich)
                                                    .lineSpacing(3)
                                                    .textSelection(.enabled)
                                            case .richText(let tokens):
                                                ChatRichParagraphSegmentView(
                                                    seq: message.seq,
                                                    tokens: tokens,
                                                    linksEnabled: true,
                                                    tone: .standard,
                                                    selectable: true,
                                                    onOpenAttachment: { idx in
                                                        if let file = files.first(where: { $0.idx == idx && $0.isImage }) {
                                                            openPhoto(file)
                                                        }
                                                    }
                                                )
                                            case .compactImages(let items):
                                                CompactImageStripView(
                                                    seq: message.seq,
                                                    items: items,
                                                    room: room,
                                                    nonce: message.nonce,
                                                    openPhoto: openPhoto
                                                )
                                                .id("\(message.seq)-\(message.revision)-hcompact-\(index)")
                                            case .classicFile(let file):
                                                FileView(file: file, room: room, nonce: message.nonce, openPhoto: openPhoto)
                                            }
                                        }
                                    }
                                } else {
                                    if !message.body.isEmpty {
                                        LinkableMessageText(body: message.body, richBody: message.richBody)
                                            .lineSpacing(3)
                                            .textSelection(.enabled)
                                    } else {
                                        Text(message.summary).textSelection(.enabled)
                                    }
                                    ForEach(files) { file in
                                        FileView(file: file, room: room, nonce: message.nonce, openPhoto: openPhoto)
                                    }
                                }
                            } else {
                                Text(message.summary).textSelection(.enabled)
                            }
                            let effectiveConvs = space.effectiveConversions(in: room, seq: message.seq, server: timeline.conversions[message.seq] ?? [])
                            MessageConversionBadges(items: effectiveConvs, seq: message.seq) { items in
                                if items.count == 1, let only = items.first, only.kind != .orca, only.accessible, let targetId = only.targetId {
                                    if only.kind == .note { openingNoteID = targetId }
                                    else if let found = space.todos.first(where: { $0.id == targetId }) { openingTodoDraft = TodoDraft(found) }
                                } else {
                                    conversionDetail = items
                                }
                            }
                        }.padding(12).frame(maxWidth: .infinity, alignment: .leading)
                         .background(message.seq == seq ? Color.wao.opacity(0.12) : .clear, in: RoundedRectangle(cornerRadius: 12))
                         .id(message.seq)
                    }
                }
                if let last = timeline.messages.last, last.seq < (roomInfo?.lastSeq ?? 0) {
                    pageControl(.later)
                }
            }.padding(.horizontal)
             .onChange(of: timeline.messages.first?.seq) { previous, current in
                 if previous == nil { proxy.scrollTo(seq, anchor: .center) }
                 else if let previous, let current, current < previous { proxy.scrollTo(previous, anchor: .top) }
             }
        }
        .navigationTitle("消息上下文")
        .fullScreenCover(item: $gallery) { group in
            ImageGallery(count: group.photos.count, selection: group.start) { index, selected in
                ChatPhotoPage(photo: group.photos[index], room: room, selected: selected)
            }
        }
        .sheet(isPresented: Binding(get: { conversionDetail != nil }, set: { if !$0 { conversionDetail = nil } })) {
            ConversionDetailSheet(items: conversionDetail ?? [], onOpenNote: { openingNoteID = $0 }, onOpenTask: { id in
                if let found = space.todos.first(where: { $0.id == id }) { openingTodoDraft = TodoDraft(found) }
            }, roomId: room)
            .preferredColorScheme(.light)
        }
        .sheet(isPresented: Binding(get: { openingNoteID != nil }, set: { if !$0 { openingNoteID = nil } })) {
            if let noteID = openingNoteID {
                NavigationStack {
                    NoteReader(id: noteID)
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) { Button("关闭") { openingNoteID = nil } }
                        }
                }
                .preferredColorScheme(.light)
            }
        }
        .sheet(item: $openingTodoDraft) { draft in
            PlannerEditor(title: "编辑任务", draft: draft) { value in
                TodoFields(draft: value, latest: space.todos.first { $0.id == draft.id })
            } save: { value in
                _ = try await space.saveTodoLocalFirst(value)
            }
            .preferredColorScheme(.light)
        }
        .environmentObject(audio).environmentObject(space.thumbnails)
        .onChange(of: phase) { if phase != .active { audio.stop() } }
        .onDisappear { audio.stop() }
        .task { if timeline.messages.isEmpty { await load() } }
    }

    private func load(_ direction: Direction? = nil) async {
        guard !loading else { return }
        loading = true
        requestedDirection = direction
        defer { loading = false }
        problem = nil
        let before: Int
        switch direction {
        case nil: before = seq + 21
        case .earlier: before = timeline.messages.first?.seq ?? seq
        case .later: before = (timeline.messages.last?.seq ?? seq) + 61
        }
        do {
            let page = try await space.api.messages(room, before: before)
            try Task.checkCancellation()
            if direction == nil && !page.messages.contains(where: { $0.seq == seq && !$0.recalled }) {
                problem = "这条消息已撤回、已删除或无法查看"
                return
            }
            timeline.merge(page, earlier: direction == .earlier, before: before)
        } catch { if !Task.isCancelled { problem = error.localizedDescription } }
    }
}
