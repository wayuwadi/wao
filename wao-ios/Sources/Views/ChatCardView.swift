import SwiftUI

struct ChatCardView: View {
    let card: ChatCard
    let room: String
    @EnvironmentObject private var space: Workspace
    @State private var details: ChatCard.Details?
    @State private var expanded = false
    @State private var failed = false
    @State private var attempt = 0
    private var kind: ChatCard.Kind { details?.note == true ? .note : card.kind }
    private var title: String {
        guard let details, !details.title.trimmed.isEmpty else { return card.title }
        return details.title
    }
    private var style: (symbol: String, tint: Color) {
        switch kind {
        case .task, .sub: return ("checkmark.circle", .green)
        case .note: return ("note.text", .orange)
        case .document: return ("doc.text", .wao)
        case .drawing: return ("pencil.and.outline", .purple)
        case .event: return ("calendar", .pink)
        }
    }
    private var fields: some View {
        HStack {
            if let status = details?.status, !status.isEmpty {
                Text(status).font(.subheadline.weight(.medium)).foregroundStyle(style.tint)
            }
            if let due = details?.due, !due.isEmpty {
                Label(due, systemImage: "calendar").font(.footnote).foregroundStyle(.secondary)
            }
        }
    }

    var body: some View {
        let excerpt = card.excerpt.isEmpty ? (details?.text ?? "") : card.excerpt
        let hideNoteHeading = kind == .note && (!excerpt.trimmed.isEmpty || card.url == nil)
        Button { expanded = true } label: {
            VStack(alignment: .leading, spacing: 9) {
                if hideNoteHeading {
                    Text(String((excerpt.trimmed.isEmpty ? title : excerpt).prefix(140)))
                        .font(.subheadline).foregroundStyle(.primary).lineSpacing(3)
                        .lineLimit(4).multilineTextAlignment(.leading)
                    Divider()
                    HStack(spacing: 6) {
                        Label(kind.rawValue + (card.url == nil ? " · 发送时的副本" : " · WAO"), systemImage: style.symbol)
                            .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        Spacer(minLength: 8)
                        Text(failed ? "预览失败，点按重试" : "查看全文")
                            .font(.footnote.weight(.medium)).foregroundStyle(Color.wao)
                        Image(systemName: "chevron.right")
                            .font(.footnote.weight(.medium)).foregroundStyle(Color.wao)
                    }
                } else {
                    Label(kind.rawValue + (card.url == nil ? " · 分享副本" : " · WAO"), systemImage: style.symbol)
                        .font(.subheadline.weight(.semibold)).foregroundStyle(style.tint)
                    Text(title).font(.headline).lineLimit(2).multilineTextAlignment(.leading)
                    if details?.status != nil || details?.due != nil { fields }
                    if !excerpt.isEmpty {
                        Text(String(excerpt.prefix(120))).font(.subheadline).foregroundStyle(.secondary)
                            .lineLimit(3).multilineTextAlignment(.leading)
                    }
                    Divider()
                    HStack {
                        Text(failed ? "预览失败，点按重试" : "查看详情")
                        Spacer()
                        Image(systemName: "chevron.right")
                    }.font(.footnote.weight(.medium)).foregroundStyle(Color.wao)
                }
            }.frame(maxWidth: 300, alignment: .leading).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityIdentifier("card-" + kind.rawValue)
        .task(id: card.url) {
            guard card.url != nil else { return }
            do { try await Task.sleep(for: .milliseconds(180)) } catch { return }
            await fetch()
        }
        .sheet(isPresented: $expanded) {
            NavigationStack {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        if kind != .note {
                            Text(title).font(.title2.bold())
                        }
                        if details?.status != nil || details?.due != nil { fields }
                        if let details {
                            LinkableText(details.text).lineSpacing(5).textSelection(.enabled)
                        } else if failed {
                            LoadProblem(message: "无法读取内容，请检查网络或访问权限") { await fetch() }
                        } else { ProgressView("正在读取内容") }
                        if let url = card.url {
                            Divider()
                            Link(destination: url) { Label("打开原链接", systemImage: "arrow.up.right.square") }
                            Button { UIPasteboard.general.url = url } label: { Label("复制链接", systemImage: "link") }
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading).padding()
                }
                .navigationTitle(kind == .note ? (card.url == nil ? "小记 · 发送时的副本" : "小记") : kind.rawValue + (card.url == nil ? "副本" : "详情"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { Button("完成") { expanded = false } }
                .task { await fetch() }
                .onDisappear { if card.url == nil { details = nil } }
            }.presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
             .preferredColorScheme(.light)
        }
    }

    private func fetch() async {
        attempt += 1
        let current = attempt
        failed = false
        do {
            let value = try await card.load(space.api, room: room)
            guard !Task.isCancelled, current == attempt else { return }
            details = value
        } catch {
            guard !Task.isCancelled, current == attempt else { return }
            details = nil
            failed = true
        }
    }
}

struct FileLabel: View {
    let name: String
    var body: some View {
        let ext = (name as NSString).pathExtension.lowercased()
        let format: (String, String, Color) = switch ext {
        case "md", "markdown": ("Markdown", "doc.plaintext", .wao)
        case "htm", "html": ("HTML", "chevron.left.forwardslash.chevron.right", .orange)
        case "xlsx", "xls", "csv": ("电子表格", "tablecells", .green)
        case "pdf": ("PDF", "doc.richtext", .red)
        default: (ext.isEmpty ? "文件" : ext.uppercased(), "doc", .wao)
        }
        HStack(spacing: 12) {
            Image(systemName: format.1).font(.title2).foregroundStyle(format.2)
            VStack(alignment: .leading, spacing: 4) {
                Text(name).lineLimit(2).multilineTextAlignment(.leading).foregroundStyle(.primary)
                Text(format.0 + " · 点按预览")
                    .font(.caption)
                    .foregroundStyle(Color(red: 82/255, green: 88/255, blue: 102/255))
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.caption)
        }.frame(maxWidth: 280, minHeight: 44)
    }
}
