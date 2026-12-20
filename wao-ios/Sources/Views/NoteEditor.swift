import SwiftUI

struct NoteEditor: View {
    @EnvironmentObject var space: Workspace
    @Environment(\.dismiss) var dismiss
    @State private var draft: NoteDraft
    @State private var showTitle = false
    @State private var showTags = false
    @State private var saving = false
    @State private var stored = false
    @State private var failedToStore = false
    @State private var problem: String?
    @State private var conflict = false
    @State private var discard = false
    @FocusState private var focused: Bool
    let onSave: (Bool) -> Void

    init(draft: NoteDraft, onSave: @escaping (Bool) -> Void) {
        _draft = State(initialValue: draft)
        self.onSave = onSave
    }

    init(draft: NoteDraft, onSave: @escaping () -> Void) {
        _draft = State(initialValue: draft)
        self.onSave = { _ in onSave() }
    }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 9) {
                if showTitle || !draft.title.isEmpty {
                    TextField("标题（选填）", text: $draft.title)
                        .font(.title2.bold()).accessibilityIdentifier("noteTitle")
                }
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
                if let problem {
                    ErrorBanner(message: problem)
                    if conflict {
                        Button("另存为新小记") { Task { await saveCopy() } }
                            .accessibilityIdentifier("saveCopy")
                    }
                }
                if failedToStore {
                    ErrorBanner(message: "无法保存到本机。请先复制文字或重试保存。")
                }
                Divider()
                HStack {
                    Button { showTitle = true } label: { Image(systemName: "textformat").frame(width: 42, height: 38) }
                        .accessibilityLabel("添加标题")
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
                    if !draft.isEmpty || stored {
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
                        if !failedToStore || persist() { dismiss() }
                    }.disabled(saving).accessibilityIdentifier("closeNote")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") { Task { await save() } }
                        .disabled(draft.text.trimmed.isEmpty || saving || conflict)
                        .accessibilityIdentifier("saveNote")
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
                    do { try space.drafts.discard(draft); dismiss() }
                    catch { problem = "舍弃失败，请重试" }
                }
            }
        }
        .overlay(alignment: .top) { MessageAlertOverlay() }
        .onAppear { space.editingNote = true }
        .onDisappear { space.editingNote = false }
        .onChange(of: space.notificationRoom) {
            guard space.notificationRoom != nil, !saving else { return }
            if persist() { dismiss() }
            else { space.notificationRoom = nil }
        }
    }

    private func appendLine(_ prefix: String) {
        if !draft.text.isEmpty && !draft.text.hasSuffix("\n") { draft.text += "\n" }
        draft.text += prefix
        focused = true
    }

    private func persist() -> Bool {
        do {
            if draft.isEmpty && draft.revision == nil { try space.drafts.discard(draft); stored = false }
            else { try space.drafts.store(draft); stored = true }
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
            onSave(synced)
            dismiss()
        } catch {
            conflict = error as? APIError == .conflict
            problem = error.localizedDescription
        }
    }
}
