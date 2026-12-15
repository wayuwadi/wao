import SwiftUI

struct ChatHistory: View {
    let room: String
    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var matches: [Message] = []
    @State private var earlier = false
    @State private var loading = false
    @State private var problem: String?
    @State private var request = UUID()

    var body: some View {
        NavigationStack {
            List {
                ForEach(matches) { message in
                    NavigationLink {
                        HistoryContext(room: room, seq: message.seq)
                    } label: {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text(message.author).fontWeight(.medium)
                                Spacer()
                                Text(message.createdAt.replacingOccurrences(of: "T", with: " ").prefix(16))
                            }.font(.caption).foregroundStyle(.secondary)
                            Text(message.summary).lineLimit(4)
                            if !message.body.isEmpty, let file = message.fileName {
                                Label(file, systemImage: "paperclip").font(.footnote)
                            }
                        }
                    }
                }
                if loading { ProgressView() }
                else if let problem { LoadProblem(message: problem) { await load(older: !matches.isEmpty) } }
                else if earlier { Button("加载更早的结果") { Task { await load(older: true) } } }
            }
            .overlay {
                if matches.isEmpty && !loading && problem == nil {
                    ContentUnavailableView(query.trimmed.isEmpty ? "输入关键词查找聊天记录" : "没有找到相关消息",
                                           systemImage: "magnifyingglass")
                }
            }
            .navigationTitle("查找聊天记录").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } } }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "消息内容或附件名")
            .task(id: query.trimmed) { await load(older: false) }
        }
    }

    private func load(older: Bool) async {
        let term = query.trimmed
        let token = UUID()
        request = token
        if !older { matches = []; earlier = false }
        problem = nil
        loading = !term.isEmpty
        guard loading else { return }
        defer { if request == token { loading = false } }
        do {
            if !older { try await Task.sleep(for: .milliseconds(300)) }
            let page = try await space.api.messages(room, before: matches.last?.seq, query: term)
            guard token == request, term == query.trimmed, !Task.isCancelled else { return }
            matches += page.messages.reversed().filter { !$0.recalled }
            earlier = page.messages.count == 60
        } catch { if request == token && !Task.isCancelled { problem = error.localizedDescription } }
    }
}

// Keep the search window separate so opening an old hit never moves the conversation's read cursor.
private struct HistoryContext: View {
    let room: String
    let seq: Int
    @EnvironmentObject private var space: Workspace
    @State private var timeline = Timeline()
    @State private var problem: String?
    @State private var gallery: ChatGallery?
    @StateObject private var audio = ChatAudio()
    @StateObject private var pictures = ChatPictures()

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                if let problem { LoadProblem(message: problem) { await load() } }
                else if timeline.messages.isEmpty { ProgressView() }
                LazyVStack(alignment: .leading, spacing: 12) {
                    ForEach(timeline.messages) { message in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(message.author + " · " + message.createdAt.replacingOccurrences(of: "T", with: " ").prefix(16))
                                .font(.caption).foregroundStyle(.secondary)
                            if message.seq == seq { Text("匹配消息").foregroundStyle(Color.wao).font(.caption.bold()) }
                            Text(message.summary).textSelection(.enabled)
                            ForEach(timeline.files[message.seq] ?? []) { file in
                                FileView(file: file, room: room, nonce: message.nonce) {
                                    gallery = ChatGallery(timeline: timeline, opening: $0)
                                }
                            }
                        }.padding(12).frame(maxWidth: .infinity, alignment: .leading)
                         .background(message.seq == seq ? Color.wao.opacity(0.12) : .clear, in: RoundedRectangle(cornerRadius: 12))
                         .id(message.seq)
                    }
                }
            }.padding(.horizontal)
             .onChange(of: timeline.messages.count) { proxy.scrollTo(seq, anchor: .center) }
        }
        .navigationTitle("消息上下文")
        .fullScreenCover(item: $gallery) { group in
            ImageGallery(count: group.photos.count, selection: group.start) { index, selected in
                ChatPhotoPage(photo: group.photos[index], room: room, selected: selected)
            }
        }
        .environmentObject(audio).environmentObject(pictures)
        .onDisappear { audio.stop(); pictures.cancelPending() }
        .task { await load() }
    }

    private func load() async {
        problem = nil
        do {
            let page = try await space.api.messages(room, before: seq + 21)
            guard page.messages.contains(where: { $0.seq == seq && !$0.recalled }) else {
                problem = "这条消息已撤回或无法查看"
                return
            }
            timeline.merge(page)
        } catch { problem = error.localizedDescription }
    }
}
