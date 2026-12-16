import SwiftUI

struct InboxHistory: View {
    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss
    @State var search: InboxHistorySearch
    private enum Request { case next, retry }
    @State private var request: Request? = .next
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(search.results) { result in
                        if let chat = space.inbox.destination(result.id, me: space.me) {
                            NavigationLink {
                                if result.count == 1 && !result.more {
                                    HistoryContext(room: chat.id, seq: result.latest.id)
                                } else {
                                    RoomHistory(room: chat.id, title: chat.name, query: search.term)
                                }
                            } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    HStack {
                                        Text(chat.name).font(.headline).lineLimit(1)
                                        Spacer()
                                        Text(result.more ? "60+ 条" : "\(result.count) 条").font(.caption).foregroundStyle(.secondary)
                                    }
                                    HistoryRow(hit: result.latest, term: search.term)
                                }
                            }.accessibilityIdentifier("historyRoom-" + chat.id)
                        }
                    }
                } header: {
                    Text("搜索“\(search.term)”").textCase(nil)
                }
                if let problem {
                    Text(problem).foregroundStyle(.secondary)
                } else if request != nil {
                    ProgressView("正在搜索聊天记录").frame(maxWidth: .infinity)
                } else {
                    if !search.failed.isEmpty {
                        LoadProblem(message: "\(search.failed.count) 个会话搜索失败") { request = .retry }
                    }
                    if !search.pending.isEmpty {
                        Button("继续搜索剩余 \(search.pending.count) 个会话") { request = .next }
                    } else if search.results.isEmpty && search.failed.isEmpty {
                        ContentUnavailableView("没有找到相关消息", systemImage: "magnifyingglass")
                    }
                }
            }
            .listStyle(.plain)
            .navigationTitle("聊天记录").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } } }
            .task(id: request) {
                guard let action = request else { return }
                var next = search
                do {
                    try await next.load(retrying: action == .retry, api: space.api)
                    search = next
                } catch {
                    guard !Task.isCancelled else { return }
                    problem = error.localizedDescription
                }
                request = nil
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) { SheetCallBar() }
    }
}
