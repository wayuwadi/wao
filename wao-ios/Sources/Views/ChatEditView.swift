import SwiftUI

struct ChatEditView: View {
    let room: String
    let message: Message
    var files: [Attachment] = []
    let refreshMessage: () async -> Void
    let confirmed: (MessageChange) -> Void
    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool
    @State private var text = ""
    @State private var revision: Int?
    @State private var saving = false
    @State private var problem: String?
    @State private var storageProblem = false

    private var initialDraftText: String {
        ChatRichMedia.editableDraftText(for: message, files: files)
    }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 12) {
                if let revision {
                    if message.recalled {
                        Text("原消息已撤回，不能再保存。可复制下方草稿。").foregroundStyle(.orange)
                    } else if revision != message.revision {
                        Text("原消息已更新，请对照后再保存。").foregroundStyle(.orange)
                        LinkableText(message.body).lineLimit(5).textSelection(.enabled)
                        Button("保留草稿，基于新版编辑") {
                            self.revision = message.revision
                            problem = nil
                            persist()
                        }
                    }
                    if !message.inlineImages.isEmpty {
                        HStack(alignment: .top, spacing: 8) {
                            Image(systemName: "photo.on.rectangle")
                                .font(.subheadline)
                                .foregroundStyle(Color.wao)
                                .padding(.top, 1)
                            Text("包含 \(message.inlineImages.count) 张原图 · 保留 [图片 #1] 占位可维持段落位置\n删除占位后，原图仍保留在文字下方")
                                .font(.system(size: 12.5))
                                .lineSpacing(2)
                                .foregroundStyle(Color(red: 68/255, green: 75/255, blue: 102/255))
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 9)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.wao.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .overlay {
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .stroke(Color.wao.opacity(0.22), lineWidth: 0.75)
                        }
                        .accessibilityIdentifier("editInlineMediaHint")
                    } else if let rich = message.richBody, !rich.isEmpty && rich != ChatEmoji.outgoing(initialDraftText).html {
                        Text("将按纯文字保存，原附件保留。")
                            .font(.footnote)
                            .foregroundStyle(Color(red: 68/255, green: 75/255, blue: 102/255))
                    }
                    TextEditor(text: $text)
                        .onChange(of: text) { persist() }
                        .focused($focused)
                        .disabled(saving)
                        .padding(6)
                        .background(Color(.systemBackground), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .overlay {
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .stroke(FeishuSheetPalette.divider, lineWidth: 1)
                        }
                        .accessibilityIdentifier("editMessageText")
                    Button("放弃修改", role: .destructive) {
                        do { try space.drafts.storeEdit(nil, room: room, seq: message.seq); dismiss() }
                        catch { storageProblem = true }
                    }.disabled(saving)
                }
                if let problem { ErrorBanner(message: problem) }
                if storageProblem { ErrorBanner(message: "无法保护本机草稿，请先复制文字") }
            }.padding()
             .background(FeishuSheetPalette.background.ignoresSafeArea())
             .navigationTitle("编辑消息").navigationBarTitleDisplayMode(.inline)
             .toolbar {
                 ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() }.disabled(saving || storageProblem) }
                 ToolbarItem(placement: .confirmationAction) {
                     Button(saving ? "保存中…" : "保存") { Task { await save() } }
                         .disabled(saving || revision != message.revision || text.trimmed.isEmpty || text == initialDraftText || message.recalled)
                 }
             }
        }
        .interactiveDismissDisabled(saving || storageProblem)
        .onAppear {
            do {
                let saved = try space.drafts.edit(room, seq: message.seq)
                text = saved?.text ?? initialDraftText
                revision = saved?.revision ?? message.revision
                focused = true
            } catch { problem = "无法读取编辑草稿，请重新打开" }
        }
    }

    private func persist() {
        guard let revision else { return }
        let edit = text == initialDraftText ? nil : ChatEdit(revision: revision, text: text)
        do { try space.drafts.storeEdit(edit, room: room, seq: message.seq); storageProblem = false }
        catch { storageProblem = true }
    }

    private func save() async {
        guard let revision, !saving, revision == message.revision, !message.recalled else { return }
        let edit = ChatEdit(revision: revision, text: text)
        saving = true
        defer { saving = false }
        do {
            try await space.api.change(room, message: message, edit: edit, files: files)
            confirmed(MessageChange(message, edit: edit, files: files))
            try? space.drafts.storeEdit(nil, room: room, seq: message.seq)
            dismiss()
        } catch {
            problem = error.localizedDescription
            await refreshMessage()
        }
    }
}
