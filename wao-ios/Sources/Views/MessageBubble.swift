import SwiftUI
import QuickLook

struct MessageBubble: View {
    let message: Message
    let mine: Bool
    let room: String
    let files: [Attachment]
    let reply: () -> Void

    var body: some View {
        if message.recalled {
            Text("\(message.author) 撤回了一条消息").font(.footnote).foregroundStyle(.secondary)
        } else {
            HStack(alignment: .top, spacing: 8) {
                if mine { Spacer(minLength: 52) }
                else { Avatar(name: message.author, size: 34) }
                VStack(alignment: mine ? .trailing : .leading, spacing: 5) {
                    HStack(spacing: 6) {
                        if !mine { Text(message.author).fontWeight(.medium) }
                        Text(message.createdAt.shortTime)
                    }.font(.caption).foregroundStyle(.secondary)
                    VStack(alignment: .leading, spacing: 8) {
                        if let quote = message.quote ?? message.quoteFileName {
                            Text([message.quoteAuthor, quote].compactMap { $0 }.joined(separator: " · "))
                                .font(.footnote).foregroundStyle(.secondary).lineLimit(3)
                                .padding(.leading, 8)
                                .overlay(alignment: .leading) { Capsule().fill(Color.wao.opacity(0.5)).frame(width: 3) }
                        }
                        if !message.body.isEmpty { Text(verbatim: message.body).lineSpacing(3) }
                        ForEach(files) { file in
                            FileView(file: file, room: room)
                        }
                    }
                    .padding(.horizontal, 13).padding(.vertical, 10)
                    .background(mine ? Color.wao.opacity(0.14) : Color(.secondarySystemGroupedBackground),
                                in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .contextMenu {
                        Button(action: reply) { Label("回复", systemImage: "arrowshape.turn.up.left") }
                        if !message.body.isEmpty {
                            Button { UIPasteboard.general.string = message.body } label: {
                                Label("复制文字", systemImage: "doc.on.doc")
                            }
                        }
                    }
                }
                if !mine { Spacer(minLength: 38) }
            }
        }
    }
}

private struct FileView: View {
    @EnvironmentObject var space: Workspace
    let file: Attachment
    let room: String
    @State private var image: UIImage?
    @State private var loading = false
    @State private var problem: String?
    @State private var preview: URL?
    @State private var temporaryDirectory: URL?

    var body: some View {
        Button { Task { await fetch(previewing: true) } } label: {
            if let image {
                Image(uiImage: image).resizable().scaledToFit()
                    .frame(maxWidth: 218, maxHeight: 240).clipShape(RoundedRectangle(cornerRadius: 10))
            } else if loading { ProgressView() }
            else { Label(file.fileName, systemImage: "doc").lineLimit(2) }
        }
        .disabled(loading).accessibilityLabel("查看 " + file.fileName)
        .quickLookPreview($preview)
        .onChange(of: preview) { if preview == nil { cleanup() } }
        .onDisappear { if preview == nil { cleanup() } }
        .task {
            if file.mediaType?.hasPrefix("image/") == true, image == nil { await fetch(previewing: false) }
        }
        if let problem { Text(problem).font(.caption).foregroundStyle(.secondary) }
    }

    private func cleanup() {
        if let temporaryDirectory { try? FileManager.default.removeItem(at: temporaryDirectory) }
        temporaryDirectory = nil
    }

    private func fetch(previewing: Bool) async {
        guard !loading else { return }
        loading = true
        problem = nil
        defer { loading = false }
        do {
            let data = try await space.api.file(room, attachment: file)
            try Task.checkCancellation()
            if previewing {
                let directory = URL.temporaryDirectory.appending(path: String.requestID)
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                temporaryDirectory = directory
                let ext = (file.fileName as NSString).pathExtension
                let url = directory.appending(path: "WAO").appendingPathExtension(
                    ext.range(of: "^[a-zA-Z0-9]{1,10}$", options: .regularExpression) == nil ? "bin" : ext)
                try data.write(to: url, options: [.atomic, .completeFileProtection])
                preview = url
            } else {
                image = await UIImage(data: data)?.byPreparingThumbnail(ofSize: CGSize(width: 660, height: 720))
            }
        } catch {
            cleanup()
            if !Task.isCancelled { problem = "附件加载失败，点按重试" }
        }
    }
}
