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
    var body: some View {
        List {
            if let error = space.notesError { LoadProblem(message: error, retry: space.refreshNotes) }
            if let error = space.draftError { ErrorBanner(message: error) }
            if let notice { Label(notice, systemImage: "checkmark.circle").font(.footnote).foregroundStyle(.secondary) }
            if !space.localNotes.isEmpty && search.isEmpty && tag == nil {
                Section("本机草稿") {
                    ForEach(space.localNotes) { item in
                        Button { draft = item } label: {
                            Label(item.draftHeading, systemImage: "pencil.line")
                                .lineLimit(1).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .contentShape(Rectangle())
                        }.accessibilityIdentifier("localDraft")
                    }
                }
            }
            if !tags.isEmpty || tag != nil {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        chip(nil)
                        ForEach(tags, id: \.self) { chip($0) }
                    }
                }.listRowSeparator(.hidden)
            }
            if notes.isEmpty && space.notesError == nil {
                if space.loadedNotes {
                    ContentUnavailableView(search.isEmpty && tag == nil ? "记下第一条小记" : "没有匹配的小记",
                        systemImage: "note.text", description: Text(search.isEmpty && tag == nil ? "点右上角的笔，开始记录。" : "试试其他关键词或标签。"))
                        .listRowSeparator(.hidden)
                } else { ProgressView().frame(maxWidth: .infinity).listRowSeparator(.hidden) }
            }
            ForEach(notes) { note in
                NavigationLink {
                    NoteReader(id: note.id)
                } label: {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(note.heading).font(.headline).lineLimit(2)
                        if note.text != note.heading {
                            Text(verbatim: note.text).font(.subheadline).lineSpacing(3)
                                .foregroundStyle(.secondary).lineLimit(3)
                        }
                        HStack {
                            Text((note.updated ?? "").shortTime).foregroundStyle(.secondary)
                            Text((note.tags ?? []).map { "#" + $0 }.joined(separator: "  "))
                                .foregroundStyle(Color.wao).lineLimit(1)
                        }.font(.caption)
                    }.padding(.vertical, 8)
                }.accessibilityIdentifier("note-" + note.id)
            }
        }
        .navigationTitle("小记")
        .listStyle(.plain)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) { AccountMenu() }
            ToolbarItem(placement: .topBarTrailing) {
                Button { draft = NoteDraft() } label: { Label("写小记", systemImage: "square.and.pencil") }
                    .accessibilityIdentifier("newNote")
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
            VStack(alignment: .leading, spacing: 16) {
                if let problem { LoadProblem(message: problem, retry: reload) }
                if let note {
                    Text(note.heading).font(.title2.bold())
                    Text([note.updated.map { String($0.prefix(16)).replacingOccurrences(of: "T", with: " ") }, note.tags?.map { "#" + $0 }.joined(separator: "  ")]
                        .compactMap { $0 }.joined(separator: "  "))
                        .font(.caption).foregroundStyle(.secondary)
                    Divider()
                    Text(verbatim: note.text).font(.body).lineSpacing(6).textSelection(.enabled)
                    if !note.plain {
                        Label("此处显示文字版。可另存文字副本，完整排版请在 Mac 上查看。", systemImage: "info.circle")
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
