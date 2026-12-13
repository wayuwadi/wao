import SwiftUI

struct NotesView: View {
    @EnvironmentObject var space: Workspace
    @Environment(\.scenePhase) var phase
    @State private var search = ""
    @State private var draft: NoteDraft?
    @State private var tag: String?
    @State private var notice: String?

    private var tags: [String] { Set(space.notes.flatMap { $0.tags ?? [] }).sorted() }
    private var notes: [Note] {
        space.notes.filter { item in
            (tag.map { item.tags?.contains($0) == true } ?? true) &&
            (search.isEmpty || [item.heading, item.text, (item.tags ?? []).joined(separator: " ")]
                .contains { $0.localizedCaseInsensitiveContains(search) })
        }
    }
    private func compose() {
        draft = NoteDraft(labels: tag ?? "")
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                if let error = space.notesError { LoadProblem(message: error, retry: space.refreshNotes) }
                if let error = space.draftError { ErrorBanner(message: error) }
                if let notice { Label(notice, systemImage: "checkmark.circle").font(.footnote).foregroundStyle(.secondary) }
                if !space.localNotes.isEmpty && search.isEmpty && tag == nil {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("本机草稿").font(.caption.weight(.medium)).foregroundStyle(.secondary)
                        ForEach(space.localNotes) { item in
                            Button { draft = item } label: {
                                Label(item.draftHeading, systemImage: "pencil.line")
                                    .lineLimit(1).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                    .contentShape(Rectangle())
                            }.accessibilityIdentifier("localDraft")
                        }
                    }
                }
                if search.isEmpty {
                    Button(action: compose) {
                        HStack(spacing: 10) {
                            Image(systemName: "square.and.pencil").foregroundStyle(Color.wao).font(.title3)
                            Text("记下此刻的想法…").foregroundStyle(.secondary)
                            Spacer()
                            Image(systemName: "arrow.up.right").foregroundStyle(.tertiary).font(.footnote)
                        }.padding(16).background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16))
                    }.accessibilityIdentifier("newNote")
                }
                if !tags.isEmpty || tag != nil {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack {
                            chip(nil)
                            ForEach(tags, id: \.self) { chip($0) }
                        }
                    }
                }
                if notes.isEmpty && space.notesError == nil {
                    if space.loadedNotes {
                        ContentUnavailableView(search.isEmpty && tag == nil ? "记下第一条小记" : "没有匹配的小记",
                            systemImage: "note.text", description: Text(search.isEmpty && tag == nil ? "点上方输入框，开始记录。" : "试试其他关键词或标签。"))

                    } else { ProgressView().frame(maxWidth: .infinity) }
                }
                ForEach(notes) { note in
                    NoteCard(note: note).contextMenu {
                        Button { UIPasteboard.general.string = note.text } label: {
                            Label("复制正文", systemImage: "doc.on.doc")
                        }
                        Button { draft = NoteDraft.editing(note).copy } label: {
                            Label("另存文字副本", systemImage: "plus.square.on.square")
                        }
                    }
                }
            }.padding(.horizontal, 16).padding(.bottom, 88)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Color(.systemGroupedBackground))
        .navigationTitle("小记")
        .overlay(alignment: .bottomTrailing) {
            Button(action: compose) {
                Image(systemName: "plus").font(.title2.weight(.semibold))
                    .frame(width: 54, height: 54).foregroundStyle(.white)
                    .background(Color.wao.gradient, in: Circle()).shadow(color: Color.wao.opacity(0.23), radius: 8, y: 4)
            }.accessibilityLabel("写小记").accessibilityIdentifier("quickNote").padding(20)
        }
        .toolbar {
            ToolbarItem(placement: .topBarLeading) { AccountMenu() }
            ToolbarItem(placement: .topBarTrailing) {
                if space.loadedNotes {
                    Text("\(space.notes.count) 条").font(.caption.weight(.medium)).foregroundStyle(.secondary)
                }
            }
        }
        .searchable(text: $search, prompt: "搜索标题、正文或标签")
        .refreshable { await space.refreshNotes() }
        .task(id: phase) { if phase == .active { await space.refreshNotes() } }
        .sheet(item: $draft, onDismiss: space.refreshDrafts) { value in
            NoteEditor(draft: value) {
                search = ""
                tag = nil
                notice = "小记已保存"
            }
        }
        .task(id: notice) {
            if notice != nil {
                try? await Task.sleep(for: .seconds(2))
                notice = nil
            }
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

private struct NoteCard: View {
    let note: Note

    private var timestamp: String {
        let date = note.updated ?? note.created ?? ""
        return String(date.prefix(16)).replacingOccurrences(of: "T", with: " ")
    }

    var body: some View {
        let content = note.renderedBody
        VStack(alignment: .leading, spacing: 12) {
            NavigationLink { NoteReader(id: note.id) } label: {
                VStack(alignment: .leading, spacing: 12) {
                    HStack {
                        Text(timestamp).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                        Spacer()
                        if !note.plain { Image(systemName: "doc.richtext").foregroundStyle(.secondary) }
                    }
                    if let title = note.title?.trimmed, !title.isEmpty, !content.summary.trimmed.hasPrefix(title) {
                        Text(title).font(.headline).lineLimit(2)
                    }
                    if !content.summary.isEmpty {
                        Text(verbatim: content.summary).font(.body).lineSpacing(5).lineLimit(9)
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
    }
}

private struct NoteReader: View {
    @EnvironmentObject var space: Workspace
    let id: String
    @State private var draft: NoteDraft?
    @State private var latest: Note?
    @State private var problem: String?
    @State private var verified = false
    private var note: Note? { latest ?? space.notes.first { $0.id == id } }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                if let problem { LoadProblem(message: problem, retry: reload) }
                if let note {
                    Text(note.heading).font(.title2.bold())
                    Text([note.updated.map { String($0.prefix(16)).replacingOccurrences(of: "T", with: " ") }, note.tags?.map { "#" + $0 }.joined(separator: "  ")]
                        .compactMap { $0 }.joined(separator: "  "))
                        .font(.caption).foregroundStyle(.secondary)
                    Divider()
                    let content = note.renderedBody
                    ForEach(content.parts.indices, id: \.self) { index in
                        switch content.parts[index] {
                        case .text(let text):
                            Text(verbatim: text).font(.body).lineSpacing(6).textSelection(.enabled)
                        case .image(let position):
                            NoteImageButton(images: content.images, index: position)
                        }
                    }
                    if !note.plain {
                        Label("可另存文字副本，完整排版请在 Mac 上查看。", systemImage: "info.circle")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                } else if problem == nil { ProgressView() }
            }.frame(maxWidth: .infinity, alignment: .leading).padding(20)
        }
        .navigationTitle("小记").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let note, verified {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(note.editable(by: space.me) ? "编辑" : "另存文字") {
                        if note.editable(by: space.me) {
                            draft = space.localNotes.first { $0.id == id } ?? .editing(note)
                        } else { draft = NoteDraft.editing(note).copy }
                    }.accessibilityIdentifier("editNote")
                }
            }
        }
        .task { await reload() }
        .sheet(item: $draft, onDismiss: space.refreshDrafts) { value in
            NoteEditor(draft: value) { latest = space.notes.first { $0.id == id } }
        }
    }
    private func reload() async {
        do {
            let item: Note = try await space.api.get("/api/docs/" + id)
            guard item.id == id, item.author == space.me, item.kbId == "kb-notes",
                  item.bodyLoaded != false else { throw APIError.invalidResponse }
            latest = item
            verified = true
            problem = nil
        } catch { problem = error.localizedDescription }
    }
}
