import SwiftUI

struct NoteEditor: View {
    @EnvironmentObject var space: Workspace
    @Environment(\.dismiss) var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var draft: NoteDraft
    @State private var showTags = false
    @State private var saving = false
    @State private var stored = false
    @State private var failedToStore = false
    @State private var problem: String?
    @State private var conflict = false
    @State private var discard = false
    @State private var confirmCloseDraft = false
    @State private var finished = false
    @State private var importingToWeRead = false
    @State private var weReadNotice: String?
    @State private var linkedDocId: String?
    @State private var linkedNoteId: String?
    @State private var linkedTaskRoute: WikiTaskSheetRoute?
    @FocusState private var focused: Bool
    let onSave: (Bool) -> Void

    private var hasUnsavedNewDraftContent: Bool {
        !draft.text.trimmed.isEmpty || !draft.title.trimmed.isEmpty
    }

    private var wikiCatalog: WikiLinkTitleCatalog {
        WikiLinkTitleCatalog(docs: space.knowledgeDocs, notes: space.notes)
    }

    private var detectedWikiLinks: [WikiLinkMatch] {
        WikiLinkEngine.uniqueLinks(from: draft.text, catalog: wikiCatalog)
    }

    private var noteBacklinks: [WikiBacklinkItem] {
        guard draft.revision != nil else { return [] }
        return WikiLinkEngine
            .buildBacklinkIndex(docs: space.knowledgeDocs, notes: space.notes)
            .backlinks(for: .note, targetId: draft.id)
    }

    private static func normalizedDraft(_ source: NoteDraft) -> NoteDraft {
        var normalized = source
        if normalized.text.trimmed.isEmpty, !normalized.title.trimmed.isEmpty {
            normalized.text = normalized.title.trimmed
        }
        return normalized
    }

    init(draft: NoteDraft, onSave: @escaping (Bool) -> Void) {
        _draft = State(initialValue: Self.normalizedDraft(draft))
        self.onSave = onSave
    }

    init(draft: NoteDraft, onSave: @escaping () -> Void) {
        _draft = State(initialValue: Self.normalizedDraft(draft))
        self.onSave = { _ in onSave() }
    }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 9) {
                if showTags || !draft.labels.isEmpty {
                    HStack {
                        Image(systemName: "number").foregroundStyle(Color.wao)
                        TextField("添加标签，用逗号分隔", text: $draft.labels)
                            .font(.subheadline).accessibilityIdentifier("noteTags")
                    }
                }
                TextEditor(text: $draft.text).font(.body).lineSpacing(5)
                    .focused($focused).accessibilityIdentifier("noteBody")
                    .overlay(alignment: .topLeading) {
                        if draft.text.isEmpty {
                            Text("写下此刻的想法…").foregroundStyle(.secondary).padding(.top, 8)
                                .padding(.leading, 5).allowsHitTesting(false)
                        }
                    }.padding(.horizontal, -4)
                let previewImages = NoteBody(draft.text).images
                if !previewImages.isEmpty {
                    NoteImageStrip(images: previewImages)
                }
                let wikiLinks = detectedWikiLinks
                if !wikiLinks.isEmpty {
                    WikiLinkCapsuleGroup(links: wikiLinks) { link in
                        openWikiLink(link)
                    }
                    .padding(.vertical, 2)
                }
                if !noteBacklinks.isEmpty {
                    WikiBacklinksSectionView(backlinks: noteBacklinks) { item in
                        openBacklink(item)
                    }
                }
                if let problem {
                    ErrorBanner(message: problem)
                    if conflict {
                        Button("另存为新小记") { Task { await saveCopy() } }
                            .accessibilityIdentifier("saveCopy")
                    }
                }
                if let weReadNotice {
                    Label(weReadNotice, systemImage: "checkmark.circle.fill")
                        .font(.caption)
                        .foregroundStyle(WeReadPalette.upText)
                }
                if failedToStore {
                    ErrorBanner(message: "无法保存到本机。请先复制文字或重试保存。")
                }
                Divider()
                HStack {
                    Button { showTags = true } label: { Image(systemName: "number").frame(width: 42, height: 38) }
                        .accessibilityLabel("添加标签")
                    Button { appendLine("• ") } label: { Image(systemName: "list.bullet").frame(width: 42, height: 38) }
                        .accessibilityLabel("添加列表项")
                    Button { appendLine("☐ ") } label: { Image(systemName: "checklist").frame(width: 42, height: 38) }
                        .accessibilityLabel("添加待办行").accessibilityIdentifier("appendTodo")
                    Spacer()
                    Button { focused.toggle() } label: {
                        Image(systemName: focused ? "keyboard.chevron.compact.down" : "keyboard").frame(width: 42, height: 38)
                    }.accessibilityLabel(focused ? "收起键盘" : "继续输入")
                }.font(.title3)
                if draft.revision == nil || conflict {
                    Label("新小记会同步到工作区，可能通知群成员。", systemImage: "person.2")
                        .font(.caption).foregroundStyle(.secondary)
                }
                HStack {
                    if saving { ProgressView(); Text("正在保存…") }
                    else if stored { Label("草稿已存本机", systemImage: "checkmark") }
                    Spacer()
                    Text("\(draft.text.count) 字")
                    if (draft.revision == nil ? hasUnsavedNewDraftContent : !draft.isEmpty) || stored {
                        Button("舍弃草稿", role: .destructive) { discard = true }
                    }
                }.font(.footnote).foregroundStyle(.secondary)
            }
            .padding(.horizontal, 20).padding(.vertical, 12).disabled(saving)
            .navigationTitle(draft.revision == nil ? "写小记" : "编辑小记")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") {
                        if draft.revision == nil && draft.reviewDay == nil {
                            if !hasUnsavedNewDraftContent {
                                _ = try? space.discardNoteDraft(draft)
                                finished = true
                                dismiss()
                            } else {
                                focused = false
                                confirmCloseDraft = true
                            }
                        } else {
                            if !failedToStore || persist() { dismiss() }
                        }
                    }.disabled(saving).accessibilityIdentifier("closeNote")
                }
                ToolbarItem(placement: .confirmationAction) {
                    HStack(spacing: 8) {
                        if space.isWeReadBound && draft.revision != nil && !space.hasPendingSync(id: draft.id) {
                            Menu {
                                Button {
                                    Task { await sendToWeRead() }
                                } label: {
                                    Label(importingToWeRead ? "正在导入…" : "送到微信读书", systemImage: "book.pages")
                                }
                                .disabled(importingToWeRead || saving)
                            } label: {
                                if importingToWeRead {
                                    ProgressView().controlSize(.small)
                                } else {
                                    Image(systemName: "ellipsis.circle")
                                }
                            }
                            .accessibilityLabel("更多操作")
                            .accessibilityIdentifier("noteEditorMore")
                        }
                        Button("保存") { Task { await save() } }
                            .disabled(draft.text.trimmed.isEmpty || saving || conflict)
                            .accessibilityIdentifier("saveNote")
                    }
                }
            }
            .interactiveDismissDisabled(saving || failedToStore)
            .onChange(of: draft) { _ = persist() }
            .onAppear {
                stored = space.localNotes.contains { $0.id == draft.id }
                if draft.revision == nil {
                    if !stored && !draft.text.isEmpty && draft.reviewDay == nil { _ = persist() }
                    focused = true
                }
            }
            .confirmationDialog("舍弃本机草稿？已同步的小记不受影响。", isPresented: $discard, titleVisibility: .visible) {
                Button("舍弃草稿", role: .destructive) {
                    discardCurrentDraftAndDismiss()
                }
            }
            .confirmationDialog("关闭未保存的小记？", isPresented: $confirmCloseDraft, titleVisibility: .visible) {
                Button("保留到草稿") {
                    if persist() { dismiss() }
                }
                Button("放弃草稿", role: .destructive) {
                    discardCurrentDraftAndDismiss()
                }
                Button("继续编辑", role: .cancel) {}
            } message: {
                Text("保留后，下次点击右下角 + 号会自动恢复继续编辑。")
            }
            .onChange(of: phase) {
                if !finished && phase != .active {
                    _ = persist()
                }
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
                    onSaved: {},
                    onDeleted: { _ in }
                )
                .preferredColorScheme(.light)
            }
        }
        .overlay(alignment: .top) { MessageAlertOverlay() }
        .onAppear { space.editingNote = true }
        .onDisappear { space.editingNote = false }
        .onChange(of: space.notificationRoom) {
            guard !finished, space.notificationRoom != nil, !saving else { return }
            if persist() { dismiss() }
            else { space.notificationRoom = nil }
        }
    }

    private func openWikiLink(_ link: WikiLinkMatch) {
        focused = false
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
        focused = false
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

    private func appendLine(_ prefix: String) {
        if !draft.text.isEmpty && !draft.text.hasSuffix("\n") { draft.text += "\n" }
        draft.text += prefix
        focused = true
    }

    private func discardCurrentDraftAndDismiss() {
        do {
            try space.discardNoteDraft(draft)
            finished = true
            stored = false
            failedToStore = false
            dismiss()
        } catch {
            problem = "舍弃失败，请重试"
        }
    }

    private func persist() -> Bool {
        guard !finished else { return true }
        do {
            if draft.revision == nil && !hasUnsavedNewDraftContent {
                try space.drafts.discard(draft)
                stored = false
            } else {
                try space.drafts.store(draft)
                stored = true
            }
            failedToStore = false
            return true
        } catch { failedToStore = true; stored = false; return false }
    }

    private func saveCopy() async {
        let previous = draft
        draft = draft.copy
        guard persist() else { draft = previous; return }
        try? space.drafts.discard(previous)
        conflict = false
        await save()
    }
    private func sendToWeRead() async {
        guard !importingToWeRead, draft.revision != nil else { return }
        importingToWeRead = true
        problem = nil
        weReadNotice = nil
        defer { importingToWeRead = false }
        do {
            let response = try await space.importNoteToWeRead(noteId: draft.id)
            if let title = response.title?.trimmed, !title.isEmpty {
                weReadNotice = "已送到微信读书：《\(title)》"
            } else {
                weReadNotice = "已送到微信读书"
            }
        } catch {
            problem = error.localizedDescription
        }
    }

    private func save() async {
        guard !saving else { return }
        guard draft.tags.count <= 20, draft.tags.allSatisfy({ $0.utf16.count <= 32 }) else {
            problem = "最多添加 20 个标签，每个标签不超过 32 个字符"
            return
        }
        saving = true
        problem = nil
        focused = false
        _ = persist()
        defer { saving = false }
        do {
            let (_, synced) = try await space.saveNoteLocalFirst(draft)
            finished = true
            onSave(synced)
            dismiss()
        } catch {
            conflict = error as? APIError == .conflict
            problem = error.localizedDescription
        }
    }
}
