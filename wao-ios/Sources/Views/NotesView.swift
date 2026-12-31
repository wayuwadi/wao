import SwiftUI

struct NotesView: View {
    @EnvironmentObject var space: Workspace
    @Environment(\.scenePhase) var phase
    @State private var search = ""
    @State private var showSearchBar = false
    @FocusState private var searchFocused: Bool
    @State private var draft: NoteDraft?
    @State private var tag: String?
    @State private var notice: String?
    @State private var shareTarget: NoteShareTarget?
    @State private var openedNoteID: String?
    @State private var deleteTarget: Note?
    @State private var deletingID: String?
    @State private var deleteError: String?
    @State private var showingAiLookup = false
    @State private var showingWeReadStudy = false
    @State private var showingKnowledgeBase = false
    @State private var showingVoiceRecordings = false
    @State private var showingUnifiedSearch = false
    @State private var showingDailyReview = false
    @State private var importingWeReadNoteID: String?
    @State private var weReadError: String?

    private var tags: [String] { Set(space.notes.flatMap { $0.tags ?? [] }).sorted() }
    private var notes: [Note] {
        space.notes.filter { item in
            (tag.map { item.tags?.contains($0) == true } ?? true) &&
            (search.isEmpty || [item.title ?? "", item.heading, item.text, (item.tags ?? []).joined(separator: " ")]
                .contains { $0.localizedCaseInsensitiveContains(search) })
        }
    }
    private func compose() {
        draft = space.openQuickNoteDraft(defaultTag: tag)
    }

    private var compactHeader: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("小记")
                        .font(.title3.weight(.bold))
                        .foregroundStyle(.primary)
                    if space.loadedNotes {
                        Text("\(space.notes.count) 条")
                            .font(.caption.weight(.medium))
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                            .accessibilityIdentifier("notesCountLabel")
                    }
                }

                Spacer(minLength: 8)

                HStack(spacing: 2) {
                    Button {
                        withAnimation(.snappy(duration: 0.2)) {
                            if showSearchBar {
                                search = ""
                                searchFocused = false
                                showSearchBar = false
                            } else {
                                showSearchBar = true
                                DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
                                    searchFocused = true
                                }
                            }
                        }
                    } label: {
                        Image(systemName: "magnifyingglass")
                            .font(.system(size: 15, weight: .medium))
                            .foregroundStyle((showSearchBar || !search.isEmpty) ? Color.wao : .primary)
                            .frame(width: 38, height: 36)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(showSearchBar ? "收起搜索" : "搜索小记")
                    .accessibilityIdentifier("notesSearchToggle")

                    Button {
                        showingDailyReview = true
                    } label: {
                        Image(systemName: "chart.bar.doc.horizontal")
                            .font(.system(size: 15, weight: .medium))
                            .foregroundStyle(.primary)
                            .frame(width: 38, height: 36)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("今日复盘")
                    .accessibilityIdentifier("notesDailyReview")

                    Button {
                        showingAiLookup = true
                    } label: {
                        Image(systemName: "lightbulb")
                            .font(.system(size: 15, weight: .medium))
                            .foregroundStyle(Color.wao)
                            .frame(width: 38, height: 36)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("AI 解释")
                    .accessibilityIdentifier("notesAiLookup")
                }
                .padding(.horizontal, 4)
                .background(Color(.secondarySystemGroupedBackground), in: Capsule())
                .overlay(
                    Capsule()
                        .strokeBorder(Color.black.opacity(0.08), lineWidth: 0.75)
                )
            }
            .padding(.horizontal, 16)
            .padding(.top, 6)
            .padding(.bottom, 8)

            if showSearchBar {
                HStack(spacing: 8) {
                    HStack(spacing: 6) {
                        Image(systemName: "magnifyingglass")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                        TextField("搜索正文或标签", text: $search)
                            .font(.subheadline)
                            .focused($searchFocused)
                            .submitLabel(.search)
                            .accessibilityIdentifier("notesSearchField")
                        if !search.isEmpty {
                            Button {
                                search = ""
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .font(.subheadline)
                                    .foregroundStyle(.tertiary)
                                    .frame(width: 28, height: 28)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("清空搜索")
                        }
                    }
                    .padding(.horizontal, 10)
                    .frame(minHeight: 38)
                    .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 11, style: .continuous)
                            .strokeBorder(Color.black.opacity(0.07), lineWidth: 0.75)
                    )

                    Button {
                        searchFocused = false
                        showingUnifiedSearch = true
                    } label: {
                        Text("全局")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(Color.wao)
                            .padding(.horizontal, 9)
                            .frame(minHeight: 36)
                            .background(Color.wao.opacity(0.10), in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("全局秒搜")
                    .accessibilityIdentifier("notesUnifiedSearch")

                    Button("取消") {
                        withAnimation(.snappy(duration: 0.2)) {
                            search = ""
                            searchFocused = false
                            showSearchBar = false
                        }
                    }
                    .font(.subheadline)
                    .foregroundStyle(Color.wao)
                    .frame(minHeight: 36)
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("notesSearchCancel")
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 8)
                .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .background(Color(.systemGroupedBackground))
    }

    var body: some View {
        VStack(spacing: 0) {
            compactHeader

            List {
            if !space.network.isOnline || !space.pendingSyncOps.isEmpty {
                SyncStatusBar()
                    .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 8, trailing: 0))
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            }
            if let error = space.notesError, (space.network.isOnline || space.notes.isEmpty) {
                LoadProblem(message: error, retry: space.refreshNotes)
                    .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 8, trailing: 16))
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            }
            if let error = deleteError {
                ErrorBanner(message: error)
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                    .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 8, trailing: 16))
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            }
            if let error = weReadError {
                ErrorBanner(message: error)
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                    .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 8, trailing: 16))
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            }
            if space.isWeReadBound && search.isEmpty && tag == nil {
                WeReadBreathingBar(overview: space.weReadOverview) {
                    showingWeReadStudy = true
                }
                .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 6, trailing: 16))
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
            }
            if search.isEmpty && tag == nil {
                NotesDualEntryBar(
                    onOpenKnowledgeBase: { showingKnowledgeBase = true },
                    onOpenVoiceRecordings: { showingVoiceRecordings = true }
                )
                .listRowInsets(EdgeInsets(top: 2, leading: 16, bottom: 6, trailing: 16))
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
            }
            if let error = space.draftError {
                ErrorBanner(message: error)
                    .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 8, trailing: 16))
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            }
            if !tags.isEmpty || tag != nil {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        chip(nil)
                        ForEach(tags, id: \.self) { chip($0) }
                    }
                }
                .listRowInsets(EdgeInsets(top: 2, leading: 16, bottom: 8, trailing: 16))
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
            }
            if notes.isEmpty && space.notesError == nil {
                Group {
                    if space.loadedNotes || !space.network.isOnline {
                        ContentUnavailableView(
                            search.isEmpty && tag == nil ? "记下第一条小记" : "没有匹配的小记",
                            systemImage: "note.text",
                            description: Text(search.isEmpty && tag == nil ? "点右下角 + 开始记录。" : "试试其他关键词或标签。")
                        )
                    } else {
                        ProgressView().frame(maxWidth: .infinity).padding(.vertical, 24)
                    }
                }
                .listRowInsets(EdgeInsets(top: 20, leading: 16, bottom: 20, trailing: 16))
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
            }
            ForEach(notes) { note in
                NoteCard(
                    note: note,
                    pending: space.hasPendingSync(id: note.id),
                    deleting: deletingID == note.id,
                    importingToWeRead: importingWeReadNoteID == note.id,
                    onOpen: { openedNoteID = note.id },
                    onShare: { shareTarget = NoteShareTarget(id: note.id) },
                    onSendToWeRead: (space.isWeReadBound && !space.isUnsyncedLocalNote(note))
                        ? { Task { await sendNoteToWeRead(note) } }
                        : nil
                )
                .contextMenu {
                    Button { shareTarget = NoteShareTarget(id: note.id) } label: {
                        Label("分享到聊天", systemImage: "arrowshape.turn.up.right")
                    }
                    if space.isWeReadBound && !space.isUnsyncedLocalNote(note) {
                        Button { Task { await sendNoteToWeRead(note) } } label: {
                            Label("送到微信读书", systemImage: "book.pages")
                        }
                        .disabled(importingWeReadNoteID != nil)
                    }
                    Button { UIPasteboard.general.string = note.text.trimmed.isEmpty ? note.displayBodyText : note.text } label: {
                        Label("复制正文", systemImage: "doc.on.doc")
                    }
                    Button { draft = NoteDraft.editing(note).copy } label: {
                        Label("另存文字副本", systemImage: "plus.square.on.square")
                    }
                    Divider()
                    Button(role: .destructive) { deleteTarget = note } label: {
                        Label(space.isUnsyncedLocalNote(note) ? "删除未同步小记" : "移入回收站", systemImage: "trash")
                    }
                }
                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                    Button(role: .destructive) {
                        deleteTarget = note
                    } label: {
                        Label("删除", systemImage: "trash")
                    }
                }
                .listRowInsets(EdgeInsets(top: 7, leading: 16, bottom: 7, trailing: 16))
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
            }
            Color.clear
                .frame(height: 80)
                .listRowInsets(EdgeInsets())
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .refreshable {
            await space.refreshNotes()
            await space.refreshWeReadSummaryIfBound()
        }
        }
        .background(Color(.systemGroupedBackground))
        .toolbar(.hidden, for: .navigationBar)
        .navigationDestination(item: $openedNoteID) { noteID in
            NoteReader(id: noteID) { message in
                notice = message
            }
            .toolbar(.visible, for: .navigationBar)
        }
        .navigationDestination(isPresented: $showingWeReadStudy) {
            WeReadStudyView()
                .toolbar(.visible, for: .navigationBar)
        }
        .navigationDestination(isPresented: $showingKnowledgeBase) {
            KnowledgeBaseBrowserView()
                .toolbar(.visible, for: .navigationBar)
        }
        .navigationDestination(isPresented: $showingVoiceRecordings) {
            VoiceRecordingsListView()
                .toolbar(.visible, for: .navigationBar)
        }
        .sheet(isPresented: $showingUnifiedSearch) {
            UnifiedSearchSheet()
                .preferredColorScheme(.light)
        }
        .sheet(isPresented: $showingDailyReview) {
            DailyReviewSheet()
                .preferredColorScheme(.light)
        }
        .sheet(item: $shareTarget) { target in
            NoteChatShareSheet(noteID: target.id) { notice = $0 }
                .preferredColorScheme(.light)
        }
        .sheet(isPresented: $showingAiLookup) {
            AiLookupSheet()
                .preferredColorScheme(.light)
        }
        .confirmationDialog(
            deleteTarget.map { space.isUnsyncedLocalNote($0) ? "删除未同步小记？" : "移入回收站？" } ?? "",
            isPresented: Binding(get: { deleteTarget != nil }, set: { if !$0 { deleteTarget = nil } }),
            titleVisibility: .visible,
            presenting: deleteTarget
        ) { target in
            Button(space.isUnsyncedLocalNote(target) ? "确认删除" : "移入回收站", role: .destructive) {
                Task { await performDelete(target) }
            }
            Button("取消", role: .cancel) {}
        } message: { target in
            Text(
                space.isUnsyncedLocalNote(target)
                    ? "该小记尚未上传到服务端，删除后将从本机移除。"
                    : "小记将移入知识库回收站，7 天内可在网页或 Mac 端恢复。"
            )
        }
        .overlay(alignment: .top) {
            if let notice { NoteNoticeToast(message: notice) }
        }
        .animation(.spring(response: 0.32, dampingFraction: 0.86), value: notice)
        .overlay(alignment: .bottomTrailing) {
            Button(action: compose) {
                ZStack(alignment: .topTrailing) {
                    Image(systemName: "plus").font(.title2.weight(.semibold))
                        .frame(width: 54, height: 54).foregroundStyle(.white)
                        .background(Color.wao.gradient, in: Circle()).shadow(color: Color.wao.opacity(0.23), radius: 8, y: 4)
                    if space.hasQuickNoteDraft {
                        Circle()
                            .fill(Color.orange)
                            .frame(width: 12, height: 12)
                            .overlay(Circle().stroke(Color.white, lineWidth: 2))
                            .offset(x: -2, y: 2)
                            .accessibilityHidden(true)
                    }
                }
            }
            .accessibilityLabel(space.hasQuickNoteDraft ? "继续写小记（有草稿）" : "写小记")
            .accessibilityIdentifier("quickNote")
            .padding(20)
        }
        .task(id: "\(phase == .active)-\(space.network.isOnline)") {
            if phase == .active && space.network.isOnline {
                await space.refreshNotes()
                await space.refreshWeReadSummaryIfBound()
            }
        }
        .sheet(item: $draft, onDismiss: space.refreshDrafts) { value in
            NoteEditor(draft: value) { synced in
                search = ""
                showSearchBar = false
                searchFocused = false
                tag = nil
                notice = synced ? "小记已保存" : "小记已存本机，联网后自动同步"
            }
            .preferredColorScheme(.light)
        }
        .task(id: notice) {
            if notice != nil {
                try? await Task.sleep(for: .seconds(2))
                notice = nil
            }
        }
    }

    private func performDelete(_ target: Note) async {
        guard deletingID == nil else { return }
        deletingID = target.id
        deleteError = nil
        defer { deletingID = nil }
        do {
            let message = try await space.deleteNote(target)
            notice = message
        } catch {
            deleteError = error.localizedDescription
        }
    }

    private func sendNoteToWeRead(_ target: Note) async {
        guard importingWeReadNoteID == nil else { return }
        importingWeReadNoteID = target.id
        weReadError = nil
        defer { importingWeReadNoteID = nil }
        do {
            let response = try await space.importNoteToWeRead(noteId: target.id)
            if let title = response.title?.trimmed, !title.isEmpty {
                notice = "已送到微信读书：《\(title)》"
            } else {
                notice = "已送到微信读书"
            }
        } catch {
            weReadError = error.localizedDescription
        }
    }

    private func chip(_ value: String?) -> some View {
        Button { tag = value } label: {
            Text(value ?? "全部").font(.subheadline).fontWeight(tag == value ? .semibold : .regular)
                .padding(.horizontal, 14).frame(minHeight: 36)
                .foregroundStyle(tag == value ? Color.wao : .secondary)
                .background(tag == value ? Color.wao.opacity(0.12) : Color(.secondarySystemBackground), in: Capsule())
        }.buttonStyle(.plain)
    }
}

private struct NoteNoticeToast: View {
    let message: String

    private static let green = Color(red: 0.08, green: 0.50, blue: 0.24)      // #15803D
    private static let textGreen = Color(red: 0.086, green: 0.396, blue: 0.204) // #166534
    private static let surface = Color(red: 0.941, green: 0.992, blue: 0.957) // #F0FDF4
    private static let border = Color(red: 0.733, green: 0.969, blue: 0.816)  // #BBF7D0

    var body: some View {
        HStack(spacing: 7) {
            Image(systemName: "checkmark.circle.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Self.green)
            Text(message)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Self.textGreen)
                .lineLimit(2)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .background(Self.surface, in: Capsule())
        .overlay(Capsule().strokeBorder(Self.border, lineWidth: 1))
        .shadow(color: .black.opacity(0.08), radius: 10, y: 4)
        .padding(.horizontal, 20)
        .padding(.top, 8)
        .allowsHitTesting(false)
        .transition(.move(edge: .top).combined(with: .opacity))
        .accessibilityIdentifier("noteNoticeToast")
    }
}

private struct NoteCard: View {
    let note: Note
    var pending = false
    var deleting = false
    var importingToWeRead = false
    var onOpen: () -> Void
    var onShare: (() -> Void)?
    var onSendToWeRead: (() -> Void)? = nil

    private var timestamp: String {
        let date = note.updated ?? note.created ?? ""
        return String(date.prefix(16)).replacingOccurrences(of: "T", with: " ")
    }

    var body: some View {
        let content = note.renderedBody
        let bodyText = note.displayBodyText
        VStack(alignment: .leading, spacing: 12) {
            Button(action: onOpen) {
                VStack(alignment: .leading, spacing: 12) {
                    HStack(spacing: 6) {
                        Text(timestamp).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                        if pending {
                            Text("待同步")
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(Color.orange)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Color.orange.opacity(0.12), in: Capsule())
                        }
                        if deleting || importingToWeRead {
                            ProgressView().controlSize(.mini)
                        }
                        Spacer()
                        if !note.plain { Image(systemName: "doc.richtext").font(.subheadline).foregroundStyle(.secondary) }
                        // 给右上角的分享与更多菜单按钮留位置，避免与富文本标记重叠。
                        if onShare != nil { Color.clear.frame(width: onSendToWeRead != nil ? 68 : 30, height: 1) }
                    }
                    if !bodyText.isEmpty {
                        Text(verbatim: bodyText).font(.body).lineSpacing(5).lineLimit(9)
                            .multilineTextAlignment(.leading)
                    }
                    if let tags = note.tags, !tags.isEmpty {
                        Text(tags.map { "#" + $0 }.joined(separator: "   "))
                            .font(.subheadline).foregroundStyle(Color.wao).lineLimit(2)
                    }
                }.contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityIdentifier("note-" + note.id)
            if !content.images.isEmpty { NoteImageStrip(images: content.images) }
        }.frame(maxWidth: .infinity, alignment: .leading)
         .padding(18)
         .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 18))
         .opacity(deleting ? 0.55 : 1)
         .overlay(alignment: .topTrailing) {
             if let onShare {
                 HStack(spacing: 0) {
                     Button(action: onShare) {
                         Image(systemName: "arrowshape.turn.up.right").font(.subheadline)
                             .foregroundStyle(.secondary).frame(width: onSendToWeRead != nil ? 38 : 44, height: 44).contentShape(Rectangle())
                     }.buttonStyle(.plain)
                      .accessibilityLabel("分享到聊天").accessibilityIdentifier("shareNote-" + note.id)
                     if let onSendToWeRead {
                         Menu {
                             Button(action: onShare) {
                                 Label("分享到聊天", systemImage: "arrowshape.turn.up.right")
                             }
                             Button(action: onSendToWeRead) {
                                 Label("送到微信读书", systemImage: "book.pages")
                             }
                             .disabled(importingToWeRead)
                         } label: {
                             Image(systemName: "ellipsis")
                                 .font(.subheadline.weight(.medium))
                                 .foregroundStyle(.secondary)
                                 .frame(width: 36, height: 44)
                                 .contentShape(Rectangle())
                         }
                         .accessibilityLabel("更多操作")
                         .accessibilityIdentifier("noteMenu-" + note.id)
                     }
                 }
                 .padding(.top, 5.5).padding(.trailing, 4)
             }
         }
    }
}

struct NoteReader: View {
    @EnvironmentObject var space: Workspace
    @Environment(\.dismiss) private var dismiss
    let id: String
    var onDeleted: ((String) -> Void)? = nil
    @State private var draft: NoteDraft?
    @State private var latest: Note?
    @State private var problem: String?
    @State private var verified = false
    @State private var shareTarget: NoteShareTarget?
    @State private var notice: String?
    @State private var confirmDelete = false
    @State private var deleting = false
    @State private var importingToWeRead = false
    @State private var linkedDocId: String?
    @State private var linkedNoteId: String?
    @State private var linkedTaskRoute: WikiTaskSheetRoute?
    private var note: Note? { latest ?? space.notes.first { $0.id == id } }

    private var wikiCatalog: WikiLinkTitleCatalog {
        WikiLinkTitleCatalog(docs: space.knowledgeDocs, notes: space.notes)
    }

    private var noteBacklinks: [WikiBacklinkItem] {
        WikiLinkEngine
            .buildBacklinkIndex(docs: space.knowledgeDocs, notes: space.notes)
            .backlinks(for: .note, targetId: id)
    }

    private func canEditInPlace(_ note: Note) -> Bool {
        note.editable(by: space.me) || space.pendingNoteDraft(id: id) != nil
    }

    private var canOpenEditor: Bool {
        if verified { return true }
        guard let note else { return false }
        return note.author == space.me && note.kbId == "kb-notes" && note.bodyLoaded != false
    }

    private func canManage(_ note: Note) -> Bool {
        note.kbId == "kb-notes" && note.author == space.me
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                if let problem, (space.network.isOnline || note == nil) {
                    LoadProblem(message: problem, retry: reload)
                }
                if let note {
                    let metaText = [
                        (note.updated ?? note.created).map { String($0.prefix(16)).replacingOccurrences(of: "T", with: " ") },
                        note.tags?.filter { !$0.isEmpty }.map { "#" + $0 }.joined(separator: "  ")
                    ]
                    .compactMap { $0 }
                    .filter { !$0.isEmpty }
                    .joined(separator: "  ")
                    if !metaText.isEmpty {
                        Text(metaText)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Divider()
                    let content = note.renderedBody
                    if content.parts.isEmpty {
                        let fallback = note.displayBodyText
                        if !fallback.isEmpty {
                            let links = WikiLinkEngine.uniqueLinks(from: fallback, catalog: wikiCatalog)
                            LinkableText(links.isEmpty ? fallback : WikiLinkEngine.plainDisplayText(fallback))
                                .font(.body).lineSpacing(6).textSelection(.enabled)
                            if !links.isEmpty {
                                WikiLinkCapsuleGroup(links: links) { link in
                                    openWikiLink(link)
                                }
                            }
                        }
                    } else {
                        ForEach(content.parts.indices, id: \.self) { index in
                            switch content.parts[index] {
                            case .text(let text):
                                let links = WikiLinkEngine.uniqueLinks(from: text, catalog: wikiCatalog)
                                LinkableText(links.isEmpty ? text : WikiLinkEngine.plainDisplayText(text))
                                    .font(.body).lineSpacing(6).textSelection(.enabled)
                                if !links.isEmpty {
                                    WikiLinkCapsuleGroup(links: links) { link in
                                        openWikiLink(link)
                                    }
                                }
                            case .image(let position):
                                NoteImageButton(images: content.images, index: position)
                            }
                        }
                    }
                    if !noteBacklinks.isEmpty {
                        WikiBacklinksSectionView(backlinks: noteBacklinks) { item in
                            openBacklink(item)
                        }
                        .padding(.top, 4)
                    }
                    if !note.plain {
                        Label("可另存文字副本，完整排版请在 Mac 上查看。", systemImage: "info.circle")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                } else if problem == nil { ProgressView() }
            }.frame(maxWidth: .infinity, alignment: .leading).padding(20)
        }
        .navigationTitle("小记").navigationBarTitleDisplayMode(.inline)
        .overlay(alignment: .top) {
            if let notice { NoteNoticeToast(message: notice) }
        }
        .animation(.spring(response: 0.32, dampingFraction: 0.86), value: notice)
        .toolbar {
            if let note, canManage(note) {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { shareTarget = NoteShareTarget(id: id) } label: {
                        Label("分享到聊天", systemImage: "arrowshape.turn.up.right")
                    }
                    .disabled(deleting)
                    .accessibilityIdentifier("shareNote")
                }
                if space.isWeReadBound && !space.isUnsyncedLocalNote(note) {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { Task { await sendCurrentToWeRead(note) } } label: {
                            if importingToWeRead { ProgressView().controlSize(.small) }
                            else { Label("送到微信读书", systemImage: "book.pages") }
                        }
                        .disabled(deleting || importingToWeRead)
                        .accessibilityIdentifier("sendNoteToWeRead")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button(role: .destructive) { confirmDelete = true } label: {
                        if deleting { ProgressView().controlSize(.small) }
                        else { Label("移入回收站", systemImage: "trash") }
                    }
                    .disabled(deleting)
                    .accessibilityIdentifier("deleteNote")
                }
            }
            if let note, canOpenEditor {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(canEditInPlace(note) ? "编辑" : "另存文字") {
                        if canEditInPlace(note) {
                            draft = space.localNotes.first { $0.id == id }
                                ?? space.pendingNoteDraft(id: id)
                                ?? .editing(note)
                        } else { draft = NoteDraft.editing(note).copy }
                    }
                    .disabled(deleting)
                    .accessibilityIdentifier("editNote")
                }
            }
        }
        .confirmationDialog(
            note.map { space.isUnsyncedLocalNote($0) ? "删除未同步小记？" : "移入回收站？" } ?? "",
            isPresented: $confirmDelete,
            titleVisibility: .visible
        ) {
            if let note {
                Button(space.isUnsyncedLocalNote(note) ? "确认删除" : "移入回收站", role: .destructive) {
                    Task { await deleteCurrent(note) }
                }
            }
            Button("取消", role: .cancel) {}
        } message: {
            if let note {
                Text(
                    space.isUnsyncedLocalNote(note)
                        ? "该小记尚未上传到服务端，删除后将从本机移除。"
                        : "小记将移入知识库回收站，7 天内可在网页或 Mac 端恢复。"
                )
            }
        }
        .task { await reload() }
        .task(id: notice) {
            if notice != nil {
                try? await Task.sleep(for: .seconds(2))
                notice = nil
            }
        }
        .sheet(item: $draft, onDismiss: space.refreshDrafts) { value in
            NoteEditor(draft: value) { _ in latest = space.notes.first { $0.id == id } }
                .preferredColorScheme(.light)
        }
        .sheet(item: $shareTarget) { target in
            NoteChatShareSheet(noteID: target.id) { notice = $0 }
                .preferredColorScheme(.light)
        }
        .navigationDestination(item: $linkedDocId) { targetId in
            let targetDoc = space.knowledgeDocs.first { $0.id == targetId }
            let targetKb = targetDoc?.kbId.flatMap { kbId in space.knowledgeBases.first { $0.id == kbId } }
            KnowledgeDocReaderView(
                docId: targetId,
                initialDoc: targetDoc,
                kbName: targetKb?.name,
                folderName: nil
            )
        }
        .navigationDestination(item: $linkedNoteId) { targetId in
            NoteReader(id: targetId)
        }
        .sheet(item: $linkedTaskRoute) { route in
            TodoDetailSheet(
                draft: space.pendingTodoDraft(id: route.task.id) ?? TodoDraft(route.task),
                task: route.task,
                projects: [],
                onSaved: { notice = "待办已保存" },
                onDeleted: { _ in }
            )
            .preferredColorScheme(.light)
        }
    }

    private func openWikiLink(_ link: WikiLinkMatch) {
        guard let targetId = link.targetId?.trimmed, !targetId.isEmpty else {
            problem = "未找到「\(link.label)」，可能尚未加载或已删除"
            return
        }
        switch link.type {
        case .doc:
            if space.knowledgeDocs.contains(where: { $0.id == targetId }) {
                linkedDocId = targetId
            } else if space.notes.contains(where: { $0.id == targetId }) {
                linkedNoteId = targetId
            } else {
                problem = "未找到关联文档「\(link.label)」"
            }
        case .note:
            if space.notes.contains(where: { $0.id == targetId }) {
                linkedNoteId = targetId
            } else if space.knowledgeDocs.contains(where: { $0.id == targetId }) {
                linkedDocId = targetId
            } else {
                problem = "未找到关联小记「\(link.label)」"
            }
        case .task:
            if let task = space.todos.first(where: { $0.id == targetId }) {
                linkedTaskRoute = WikiTaskSheetRoute(task: task)
            } else {
                problem = "未找到关联待办「\(link.label)」"
            }
        }
    }

    private func openBacklink(_ item: WikiBacklinkItem) {
        if item.sourceType == .note {
            if space.notes.contains(where: { $0.id == item.sourceId }) {
                linkedNoteId = item.sourceId
            } else if space.knowledgeDocs.contains(where: { $0.id == item.sourceId }) {
                linkedDocId = item.sourceId
            } else {
                problem = "未找到来源小记「\(item.title)」"
            }
        } else {
            if space.knowledgeDocs.contains(where: { $0.id == item.sourceId }) {
                linkedDocId = item.sourceId
            } else if space.notes.contains(where: { $0.id == item.sourceId }) {
                linkedNoteId = item.sourceId
            } else {
                problem = "未找到来源文档「\(item.title)」"
            }
        }
    }

    private func deleteCurrent(_ current: Note) async {
        guard !deleting else { return }
        deleting = true
        problem = nil
        defer { deleting = false }
        do {
            let message = try await space.deleteNote(current)
            onDeleted?(message)
            dismiss()
        } catch {
            problem = error.localizedDescription
        }
    }

    private func sendCurrentToWeRead(_ current: Note) async {
        guard !importingToWeRead else { return }
        importingToWeRead = true
        problem = nil
        defer { importingToWeRead = false }
        do {
            let response = try await space.importNoteToWeRead(noteId: current.id)
            if let title = response.title?.trimmed, !title.isEmpty {
                notice = "已送到微信读书：《\(title)》"
            } else {
                notice = "已送到微信读书"
            }
        } catch {
            problem = error.localizedDescription
        }
    }

    private func reload() async {
        guard space.network.isOnline else {
            if note == nil { problem = "当前离线，无法读取该小记" }
            else { problem = nil }
            return
        }
        if space.hasPendingSync(id: id) {
            latest = space.notes.first { $0.id == id }
            verified = latest != nil
            problem = nil
            return
        }
        do {
            let item: Note = try await space.api.get("/api/docs/" + id)
            guard item.id == id, item.author == space.me, item.kbId == "kb-notes",
                  item.bodyLoaded != false else { throw APIError.invalidResponse }
            latest = item
            space.storeNoteDetail(item)
            verified = true
            problem = nil
        } catch {
            if note == nil || !error.isNetworkError {
                problem = error.localizedDescription
            } else {
                problem = nil
            }
        }
    }
}
