import SwiftUI
import UIKit

// MARK: - Palette (Pure Light Mode, WCAG AA >= 4.5:1)

private enum KBPalette {
    static let background = Color(red: 245/255, green: 246/255, blue: 248/255)   // #F5F6F8
    static let card = Color.white
    static let cardBorder = Color(red: 226/255, green: 230/255, blue: 237/255)   // #E2E6ED
    static let divider = Color(red: 234/255, green: 237/255, blue: 241/255)      // #EAEDF1
    static let surfaceSub = Color(red: 248/255, green: 250/255, blue: 252/255)   // #F8FAFC

    static let ink = Color(red: 15/255, green: 23/255, blue: 42/255)             // #0F172A
    static let secondaryInk = Color(red: 51/255, green: 65/255, blue: 85/255)    // #334155
    static let mutedInk = Color(red: 71/255, green: 85/255, blue: 105/255)       // #475569

    static let brand = Color(red: 67/255, green: 88/255, blue: 214/255)          // #4358D6
    static let brandSoft = Color(red: 238/255, green: 240/255, blue: 253/255)    // #EEF0FD
    static let brandBorder = Color(red: 199/255, green: 210/255, blue: 254/255)  // #C7D2FE

    static let codeBg = Color(red: 241/255, green: 245/255, blue: 249/255)       // #F1F5F9
    static let codeBorder = Color(red: 203/255, green: 213/255, blue: 225/255)   // #CBD5E1

    static let warmBg = Color(red: 252/255, green: 249/255, blue: 242/255)       // #FCF9F2
    static let warmBorder = Color(red: 230/255, green: 221/255, blue: 204/255)   // #E6DDCC
    static let warmAccent = Color(red: 161/255, green: 98/255, blue: 7/255)      // #A16207

    static let greenText = Color(red: 21/255, green: 128/255, blue: 61/255)      // #15803D
    static let greenBg = Color(red: 240/255, green: 253/255, blue: 244/255)      // #F0FDF4
    static let greenBorder = Color(red: 187/255, green: 247/255, blue: 208/255)  // #BBF7D0

    static let dangerText = Color(red: 185/255, green: 28/255, blue: 28/255)     // #B91C1C
    static let dangerBg = Color(red: 254/255, green: 242/255, blue: 242/255)     // #FEF2F2
    static let dangerBorder = Color(red: 254/255, green: 202/255, blue: 202/255) // #FECACA
}

// MARK: - 1. Symmetric Dual-Entry Bar inside NotesView (No 6th Tab)

struct NotesDualEntryBar: View {
    let onOpenKnowledgeBase: () -> Void
    let onOpenVoiceRecordings: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            entryCard(
                emoji: "📚",
                title: "知识库",
                subtitle: "目录树与文档查阅",
                iconBg: KBPalette.warmBg,
                iconBorder: KBPalette.warmBorder,
                accessibilityId: "notesKnowledgeBaseEntry",
                action: onOpenKnowledgeBase
            )
            entryCard(
                emoji: "🎙",
                title: "录音纪要",
                subtitle: "AI 总结与转写",
                iconBg: KBPalette.brandSoft,
                iconBorder: KBPalette.brandBorder,
                accessibilityId: "notesVoiceRecordingsEntry",
                action: onOpenVoiceRecordings
            )
        }
    }

    private func entryCard(
        emoji: String,
        title: String,
        subtitle: String,
        iconBg: Color,
        iconBorder: Color,
        accessibilityId: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 9) {
                Text(emoji)
                    .font(.callout)
                    .frame(width: 32, height: 32)
                    .background(iconBg, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 9, style: .continuous)
                            .strokeBorder(iconBorder, lineWidth: 0.75)
                    )

                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(KBPalette.ink)
                        .lineLimit(1)
                        .minimumScaleFactor(0.88)
                    Text(subtitle)
                        .font(.caption2)
                        .foregroundStyle(KBPalette.mutedInk)
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
                }

                Spacer(minLength: 2)

                Image(systemName: "chevron.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(KBPalette.mutedInk)
            }
            .padding(.horizontal, 11)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: 54, alignment: .leading)
            .background(KBPalette.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(KBPalette.cardBorder, lineWidth: 0.9)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(accessibilityId)
    }
}

// MARK: - 2. Knowledge Base Directory Tree Browser

struct KnowledgeBaseBrowserView: View {
    @EnvironmentObject private var space: Workspace
    @State private var selectedKbId: String?
    @State private var collapsedFolders: Set<String> = []
    @State private var searchQuery = ""
    @State private var loading = false

    private var bases: [KnowledgeBase] {
        space.knowledgeBases
    }

    private var activeBase: KnowledgeBase? {
        if let selectedKbId, let matched = bases.first(where: { $0.id == selectedKbId }) {
            return matched
        }
        return bases.first
    }

    private var sections: [KnowledgeTreeSection] {
        guard let activeBase else { return [] }
        return KnowledgeTreeBuilder.buildSections(
            kb: activeBase,
            allDocs: space.knowledgeDocs,
            query: searchQuery
        )
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                if let error = space.knowledgeError {
                    LoadProblem(message: error) {
                        await load()
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(KBPalette.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(KBPalette.cardBorder, lineWidth: 0.85))
                }

                if loading && !space.loadedKnowledge {
                    VStack(spacing: 10) {
                        ProgressView()
                        Text("正在加载知识库目录…")
                            .font(.subheadline)
                            .foregroundStyle(KBPalette.mutedInk)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 60)
                } else if bases.isEmpty {
                    ContentUnavailableView(
                        "暂无可查阅的知识库",
                        systemImage: "books.vertical",
                        description: Text("在网页或 Mac 端创建知识库与文档后，这里可随时只读查阅。")
                    )
                    .padding(.top, 36)
                } else {
                    if bases.count > 1 {
                        kbSelectorStrip
                    }

                    if let activeBase {
                        kbHeaderCard(activeBase)
                    }

                    if sections.isEmpty {
                        ContentUnavailableView(
                            searchQuery.trimmed.isEmpty ? "当前知识库暂无文档" : "没有匹配的文档",
                            systemImage: "doc.text.magnifyingglass",
                            description: Text(searchQuery.trimmed.isEmpty ? "可在 Mac 或网页端向该知识库添加文档。" : "试试换一个关键词或切换其他知识库。")
                        )
                        .padding(.top, 24)
                    } else {
                        ForEach(sections) { section in
                            folderSectionCard(section, kbName: activeBase?.name ?? "知识库")
                        }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
        }
        .background(KBPalette.background)
        .navigationTitle("知识库")
        .navigationBarTitleDisplayMode(.inline)
        .preferredColorScheme(.light)
        .searchable(text: $searchQuery, prompt: "筛选文件夹或文档标题")
        .refreshable {
            await load()
        }
        .task {
            if !space.loadedKnowledge {
                await load()
            }
            if selectedKbId == nil {
                selectedKbId = bases.first?.id
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("kbBrowserView")
    }

    private var kbSelectorStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(bases) { kb in
                    let isSelected = kb.id == activeBase?.id
                    let docCount = space.knowledgeDocs.filter { $0.kbId == kb.id }.count
                    Button {
                        withAnimation(.snappy(duration: 0.2)) {
                            selectedKbId = kb.id
                        }
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "book.closed.fill")
                                .font(.caption.weight(.semibold))
                            Text(kb.name)
                                .font(.subheadline.weight(isSelected ? .semibold : .medium))
                                .lineLimit(1)
                            Text("\(docCount)")
                                .font(.caption2.weight(.semibold).monospacedDigit())
                                .padding(.horizontal, 6)
                                .padding(.vertical, 1.5)
                                .background(
                                    isSelected ? Color.black.opacity(0.20) : KBPalette.surfaceSub,
                                    in: Capsule()
                                )
                        }
                        .foregroundStyle(isSelected ? .white : KBPalette.secondaryInk)
                        .padding(.horizontal, 13)
                        .frame(minHeight: 36)
                        .background(isSelected ? KBPalette.brand : KBPalette.card, in: Capsule())
                        .overlay(
                            Capsule().strokeBorder(
                                isSelected ? KBPalette.brand : KBPalette.cardBorder,
                                lineWidth: 0.85
                            )
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("kbTab-\(kb.id)")
                }
            }
        }
    }

    private func kbHeaderCard(_ kb: KnowledgeBase) -> some View {
        let totalDocs = space.knowledgeDocs.filter { $0.kbId == kb.id }.count
        return HStack(spacing: 12) {
            ZStack {
                RoundedRectangle(cornerRadius: 11, style: .continuous)
                    .fill(KBPalette.brandSoft)
                Image(systemName: "books.vertical.fill")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(KBPalette.brand)
            }
            .frame(width: 40, height: 40)
            .overlay(
                RoundedRectangle(cornerRadius: 11, style: .continuous)
                    .strokeBorder(KBPalette.brandBorder, lineWidth: 0.75)
            )

            VStack(alignment: .leading, spacing: 3) {
                Text(kb.name)
                    .font(.headline)
                    .foregroundStyle(KBPalette.ink)
                    .lineLimit(1)
                if let desc = kb.desc?.trimmed, !desc.isEmpty {
                    Text(desc)
                        .font(.caption)
                        .foregroundStyle(KBPalette.mutedInk)
                        .lineLimit(2)
                } else {
                    Text("只读轻查阅 · 支持一键复制与送到微信读书")
                        .font(.caption)
                        .foregroundStyle(KBPalette.mutedInk)
                        .lineLimit(1)
                }
            }

            Spacer(minLength: 4)

            VStack(alignment: .trailing, spacing: 2) {
                Text("\(totalDocs)")
                    .font(.subheadline.weight(.bold).monospacedDigit())
                    .foregroundStyle(KBPalette.brand)
                Text("篇文档")
                    .font(.caption2)
                    .foregroundStyle(KBPalette.mutedInk)
            }
        }
        .padding(13)
        .background(KBPalette.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(KBPalette.cardBorder, lineWidth: 0.9)
        )
    }

    private func folderSectionCard(_ section: KnowledgeTreeSection, kbName: String) -> some View {
        let isCollapsed = collapsedFolders.contains(section.id)
        return VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.snappy(duration: 0.2)) {
                    if isCollapsed {
                        collapsedFolders.remove(section.id)
                    } else {
                        collapsedFolders.insert(section.id)
                    }
                }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: isCollapsed ? "chevron.right" : "chevron.down")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(KBPalette.mutedInk)
                        .frame(width: 14)

                    Image(systemName: section.isRootUnfiled ? "tray.full" : "folder.fill")
                        .font(.subheadline)
                        .foregroundStyle(section.isRootUnfiled ? KBPalette.mutedInk : KBPalette.brand)

                    Text(section.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(KBPalette.ink)
                        .lineLimit(1)

                    Spacer(minLength: 4)

                    Text("\(section.docs.count) 篇")
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(KBPalette.mutedInk)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 2.5)
                        .background(KBPalette.surfaceSub, in: Capsule())
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("kbFolder-\(section.folderId ?? "root")")

            if !isCollapsed {
                if section.docs.isEmpty {
                    Divider().overlay(KBPalette.divider).padding(.leading, 14)
                    Text("该文件夹暂无文档")
                        .font(.footnote)
                        .foregroundStyle(KBPalette.mutedInk)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 12)
                } else {
                    ForEach(section.docs) { doc in
                        Divider().overlay(KBPalette.divider).padding(.leading, 38)
                        NavigationLink {
                            KnowledgeDocReaderView(
                                docId: doc.id,
                                initialDoc: doc,
                                kbName: kbName,
                                folderName: section.isRootUnfiled ? nil : section.title
                            )
                        } label: {
                            docRow(doc)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("kbDocRow-\(doc.id)")
                    }
                }
            }
        }
        .background(KBPalette.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(KBPalette.cardBorder, lineWidth: 0.9)
        )
    }

    private func docRow(_ doc: KnowledgeDoc) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "doc.text")
                .font(.subheadline)
                .foregroundStyle(KBPalette.brand)
                .padding(.top, 2)
                .frame(width: 18)

            VStack(alignment: .leading, spacing: 4) {
                Text(doc.displayTitle)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(KBPalette.ink)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)

                if !doc.plainExcerpt.isEmpty {
                    Text(doc.plainExcerpt)
                        .font(.caption)
                        .foregroundStyle(KBPalette.secondaryInk)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                }

                HStack(spacing: 8) {
                    if let updated = doc.updated?.trimmed, !updated.isEmpty {
                        Text(updated.shortTime)
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(KBPalette.mutedInk)
                    }
                    if let tags = doc.tags, !tags.isEmpty {
                        ForEach(tags.prefix(2), id: \.self) { tag in
                            Text("#\(tag)")
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(KBPalette.brand)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 1.5)
                                .background(KBPalette.brandSoft, in: Capsule())
                        }
                    }
                }
            }

            Spacer(minLength: 4)

            Image(systemName: "chevron.right")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(KBPalette.mutedInk)
                .padding(.top, 4)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .contentShape(Rectangle())
    }

    private func load() async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        await space.refreshKnowledge()
        if selectedKbId == nil {
            selectedKbId = bases.first?.id
        }
    }
}

// MARK: - 3. Knowledge Base Read-Only Markdown Reader

struct KnowledgeDocReaderView: View {
    @EnvironmentObject private var space: Workspace
    let docId: String
    let initialDoc: KnowledgeDoc?
    let kbName: String?
    let folderName: String?

    @State private var doc: KnowledgeDoc?
    @State private var loading = false
    @State private var loadError: String?
    @State private var sendingToWeRead = false
    @State private var toastMessage: String?
    @State private var errorToast: String?
    @State private var linkedDocId: String?
    @State private var linkedNoteId: String?
    @State private var linkedTaskRoute: WikiTaskSheetRoute?

    private var activeDoc: KnowledgeDoc? {
        doc ?? initialDoc
    }

    private var markdownBlocks: [KnowledgeMarkdownBlock] {
        guard let text = activeDoc?.markdownText, !text.isEmpty else { return [] }
        return KnowledgeMarkdownParser.parse(text)
    }

    private var wikiCatalog: WikiLinkTitleCatalog {
        WikiLinkTitleCatalog(docs: space.knowledgeDocs, notes: space.notes)
    }

    private var backlinks: [WikiBacklinkItem] {
        WikiLinkEngine
            .buildBacklinkIndex(docs: space.knowledgeDocs, notes: space.notes)
            .backlinks(for: .doc, targetId: docId)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let errorToast {
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .font(.subheadline)
                            .foregroundStyle(KBPalette.dangerText)
                            .padding(.top, 1)
                        Text(errorToast)
                            .font(.footnote)
                            .foregroundStyle(KBPalette.dangerText)
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                        Button {
                            self.errorToast = nil
                        } label: {
                            Image(systemName: "xmark")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(KBPalette.dangerText)
                        }
                        .buttonStyle(.plain)
                    }
                    .padding(12)
                    .background(KBPalette.dangerBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(KBPalette.dangerBorder, lineWidth: 0.85))
                    .accessibilityIdentifier("kbDocErrorBanner")
                }

                if let loadError {
                    LoadProblem(message: loadError) {
                        await loadFullDoc()
                    }
                    .padding(12)
                    .background(KBPalette.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }

                // Header Card
                if let activeDoc {
                    VStack(alignment: .leading, spacing: 10) {
                        if let breadcrumb = breadcrumbText {
                            HStack(spacing: 5) {
                                Image(systemName: "books.vertical")
                                    .font(.caption2)
                                Text(breadcrumb)
                                    .font(.caption.weight(.medium))
                                    .lineLimit(1)
                            }
                            .foregroundStyle(KBPalette.brand)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 4)
                            .background(KBPalette.brandSoft, in: Capsule())
                        }

                        Text(activeDoc.displayTitle)
                            .font(.title3.weight(.bold))
                            .foregroundStyle(KBPalette.ink)
                            .fixedSize(horizontal: false, vertical: true)

                        HStack(spacing: 12) {
                            if let updated = activeDoc.updated?.trimmed, !updated.isEmpty {
                                Label(updated.shortTime, systemImage: "clock")
                                    .font(.caption.monospacedDigit())
                                    .foregroundStyle(KBPalette.mutedInk)
                            }
                            if let tags = activeDoc.tags, !tags.isEmpty {
                                HStack(spacing: 6) {
                                    ForEach(tags.prefix(3), id: \.self) { tag in
                                        Text("#\(tag)")
                                            .font(.caption2.weight(.medium))
                                            .foregroundStyle(KBPalette.brand)
                                            .padding(.horizontal, 7)
                                            .padding(.vertical, 2)
                                            .background(KBPalette.brandSoft, in: Capsule())
                                    }
                                }
                            }
                        }
                    }
                    .padding(16)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(KBPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 16, style: .continuous)
                            .strokeBorder(KBPalette.cardBorder, lineWidth: 0.9)
                    )
                }

                // Markdown Body Card
                if loading && markdownBlocks.isEmpty {
                    VStack(spacing: 10) {
                        ProgressView()
                        Text("正在加载文档正文…")
                            .font(.subheadline)
                            .foregroundStyle(KBPalette.mutedInk)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 48)
                } else if markdownBlocks.isEmpty {
                    ContentUnavailableView(
                        "文档暂无正文内容",
                        systemImage: "doc.plaintext",
                        description: Text("该文档目前为空，可在网页或 Mac 端编辑。")
                    )
                    .padding(.top, 20)
                } else {
                    VStack(alignment: .leading, spacing: 14) {
                        ForEach(Array(markdownBlocks.enumerated()), id: \.offset) { _, block in
                            renderBlock(block)
                        }
                    }
                    .padding(18)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(KBPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 16, style: .continuous)
                            .strokeBorder(KBPalette.cardBorder, lineWidth: 0.9)
                    )
                    .textSelection(.enabled)
                }

                // Backlinks Light Section (Hidden completely when 0 backlinks)
                if !backlinks.isEmpty {
                    WikiBacklinksSectionView(backlinks: backlinks) { item in
                        openBacklink(item)
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 24)
        }
        .background(KBPalette.background)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            bottomActionBar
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
                onSaved: {
                    toastMessage = "待办已保存"
                },
                onDeleted: { _ in }
            )
            .preferredColorScheme(.light)
        }
        .overlay(alignment: .top) {
            if let toastMessage {
                HStack(spacing: 7) {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(KBPalette.greenText)
                    Text(toastMessage)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(KBPalette.greenText)
                        .lineLimit(2)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(KBPalette.greenBg, in: Capsule())
                .overlay(Capsule().strokeBorder(KBPalette.greenBorder, lineWidth: 1))
                .shadow(color: .black.opacity(0.08), radius: 10, y: 4)
                .padding(.horizontal, 20)
                .padding(.top, 8)
                .allowsHitTesting(false)
                .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(.spring(response: 0.3, dampingFraction: 0.85), value: toastMessage)
        .navigationTitle("文档查阅")
        .navigationBarTitleDisplayMode(.inline)
        .preferredColorScheme(.light)
        .task(id: docId) {
            await loadFullDoc()
        }
        .task(id: toastMessage) {
            if toastMessage != nil {
                try? await Task.sleep(for: .seconds(2.2))
                toastMessage = nil
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("kbDocReaderView")
    }

    private var breadcrumbText: String? {
        let parts = [kbName?.trimmed, folderName?.trimmed].compactMap { $0 }.filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts.joined(separator: " › ")
    }

    private var bottomActionBar: some View {
        VStack(spacing: 0) {
            LinearGradient(
                colors: [KBPalette.background.opacity(0), KBPalette.background],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: 8)

            VStack(spacing: 0) {
                Divider().overlay(KBPalette.cardBorder)
                HStack(spacing: 10) {
                    Button {
                        copyMarkdown()
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "doc.on.doc")
                                .font(.subheadline.weight(.semibold))
                            Text("复制")
                                .font(.subheadline.weight(.semibold))
                        }
                        .foregroundStyle(KBPalette.ink)
                        .frame(maxWidth: .infinity)
                        .frame(height: 44)
                        .background(KBPalette.surfaceSub, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .strokeBorder(KBPalette.cardBorder, lineWidth: 0.9)
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("kbDocCopyButton")

                    Button {
                        Task { await sendToWeRead() }
                    } label: {
                        HStack(spacing: 6) {
                            if sendingToWeRead {
                                ProgressView()
                                    .controlSize(.small)
                                    .tint(.white)
                            } else {
                                Image(systemName: "book.fill")
                                    .font(.system(size: 15, weight: .semibold))
                                    .foregroundStyle(.white)
                            }
                            Text(sendingToWeRead ? "正在导入…" : "送到微信读书")
                                .font(.subheadline.weight(.semibold))
                                .lineLimit(1)
                                .minimumScaleFactor(0.88)
                        }
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .frame(height: 44)
                        .background(
                            sendingToWeRead ? KBPalette.brand.opacity(0.6) : KBPalette.brand,
                            in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(sendingToWeRead)
                    .accessibilityIdentifier("kbDocSendToWeReadButton")
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
            }
            .background(KBPalette.card)
        }
    }

    @ViewBuilder
    private func renderBlock(_ block: KnowledgeMarkdownBlock) -> some View {
        switch block {
        case .heading(let level, let text):
            Text(inlineMarkdown(text))
                .font(headingFont(for: level))
                .foregroundStyle(KBPalette.ink)
                .padding(.top, level <= 2 ? 4 : 2)
                .fixedSize(horizontal: false, vertical: true)

        case .paragraph(let text):
            let links = WikiLinkEngine.uniqueLinks(from: text, catalog: wikiCatalog)
            VStack(alignment: .leading, spacing: 8) {
                Text(inlineMarkdown(links.isEmpty ? text : WikiLinkEngine.plainDisplayText(text)))
                    .font(.body)
                    .foregroundStyle(KBPalette.secondaryInk)
                    .lineSpacing(5)
                    .fixedSize(horizontal: false, vertical: true)
                if !links.isEmpty {
                    WikiLinkCapsuleGroup(links: links) { link in
                        openWikiLink(link)
                    }
                }
            }

        case .unorderedList(let items):
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    let links = WikiLinkEngine.uniqueLinks(from: item, catalog: wikiCatalog)
                    HStack(alignment: .top, spacing: 8) {
                        Circle()
                            .fill(KBPalette.brand)
                            .frame(width: 5.5, height: 5.5)
                            .padding(.top, 8)
                        VStack(alignment: .leading, spacing: 6) {
                            Text(inlineMarkdown(links.isEmpty ? item : WikiLinkEngine.plainDisplayText(item)))
                                .font(.body)
                                .foregroundStyle(KBPalette.secondaryInk)
                                .lineSpacing(4)
                                .fixedSize(horizontal: false, vertical: true)
                            if !links.isEmpty {
                                WikiLinkCapsuleGroup(links: links) { link in
                                    openWikiLink(link)
                                }
                            }
                        }
                    }
                }
            }

        case .orderedList(let items):
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    let links = WikiLinkEngine.uniqueLinks(from: item.text, catalog: wikiCatalog)
                    HStack(alignment: .top, spacing: 8) {
                        Text("\(item.number).")
                            .font(.subheadline.weight(.semibold).monospacedDigit())
                            .foregroundStyle(KBPalette.brand)
                            .frame(minWidth: 20, alignment: .trailing)
                            .padding(.top, 1)
                        VStack(alignment: .leading, spacing: 6) {
                            Text(inlineMarkdown(links.isEmpty ? item.text : WikiLinkEngine.plainDisplayText(item.text)))
                                .font(.body)
                                .foregroundStyle(KBPalette.secondaryInk)
                                .lineSpacing(4)
                                .fixedSize(horizontal: false, vertical: true)
                            if !links.isEmpty {
                                WikiLinkCapsuleGroup(links: links) { link in
                                    openWikiLink(link)
                                }
                            }
                        }
                    }
                }
            }

        case .codeBlock(let language, let code):
            VStack(alignment: .leading, spacing: 0) {
                if let language, !language.isEmpty {
                    HStack {
                        Text(language)
                            .font(.caption2.weight(.semibold).monospaced())
                            .foregroundStyle(KBPalette.mutedInk)
                        Spacer()
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(KBPalette.codeBorder.opacity(0.35))
                }
                ScrollView(.horizontal, showsIndicators: false) {
                    Text(code)
                        .font(.system(.footnote, design: .monospaced))
                        .foregroundStyle(KBPalette.ink)
                        .lineSpacing(4)
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .background(KBPalette.codeBg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(KBPalette.codeBorder, lineWidth: 0.8)
            )

        case .blockquote(let lines, let callout):
            let accent = calloutAccentColor(callout)
            let bg = calloutBackground(callout)
            let border = calloutBorder(callout)
            VStack(alignment: .leading, spacing: 6) {
                if let callout {
                    HStack(spacing: 5) {
                        Image(systemName: callout.systemImage)
                            .font(.caption.weight(.semibold))
                        Text(callout.label)
                            .font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(accent)
                }
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    Text(inlineMarkdown(line))
                        .font(.subheadline)
                        .foregroundStyle(KBPalette.secondaryInk)
                        .lineSpacing(4)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(bg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(alignment: .leading) {
                RoundedRectangle(cornerRadius: 2)
                    .fill(accent)
                    .frame(width: 3.5)
                    .padding(.vertical, 4)
            }
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(border, lineWidth: 0.75)
            )

        case .divider:
            Divider().overlay(KBPalette.divider).padding(.vertical, 2)
        }
    }

    private func headingFont(for level: Int) -> Font {
        switch level {
        case 1: return .title3.weight(.bold)
        case 2: return .headline.weight(.bold)
        case 3: return .subheadline.weight(.bold)
        default: return .subheadline.weight(.semibold)
        }
    }

    private func inlineMarkdown(_ text: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(
            interpretedSyntax: .inlineOnlyPreservingWhitespace
        )
        if let parsed = try? AttributedString(markdown: text, options: options) {
            return parsed
        }
        return AttributedString(text)
    }

    private func calloutAccentColor(_ kind: KnowledgeCalloutKind?) -> Color {
        switch kind {
        case .tip: return KBPalette.greenText
        case .warning: return KBPalette.warmAccent
        case .important: return KBPalette.brand
        case .note, .none: return KBPalette.brand
        }
    }

    private func calloutBackground(_ kind: KnowledgeCalloutKind?) -> Color {
        switch kind {
        case .tip: return KBPalette.greenBg
        case .warning: return KBPalette.warmBg
        case .important, .note, .none: return KBPalette.brandSoft.opacity(0.65)
        }
    }

    private func calloutBorder(_ kind: KnowledgeCalloutKind?) -> Color {
        switch kind {
        case .tip: return KBPalette.greenBorder
        case .warning: return KBPalette.warmBorder
        case .important, .note, .none: return KBPalette.brandBorder
        }
    }

    private func copyMarkdown() {
        guard let activeDoc else { return }
        let body = activeDoc.markdownText.trimmed.isEmpty ? activeDoc.displayTitle : activeDoc.markdownText
        UIPasteboard.general.string = "# \(activeDoc.displayTitle)\n\n\(body)"
        toastMessage = "已复制文档正文"
    }

    private func sendToWeRead() async {
        guard !sendingToWeRead else { return }
        sendingToWeRead = true
        errorToast = nil
        defer { sendingToWeRead = false }
        do {
            let response = try await space.importDocToWeRead(docId: docId)
            if let title = response.title?.trimmed, !title.isEmpty {
                toastMessage = "已送到微信读书：《\(title)》"
            } else {
                toastMessage = "已送到微信读书"
            }
        } catch {
            errorToast = error.localizedDescription
        }
    }

    private func openWikiLink(_ link: WikiLinkMatch) {
        guard let targetId = link.targetId?.trimmed, !targetId.isEmpty else {
            errorToast = "未找到「\(link.label)」，可能尚未加载或已删除"
            return
        }
        switch link.type {
        case .doc:
            if space.knowledgeDocs.contains(where: { $0.id == targetId }) {
                linkedDocId = targetId
            } else if space.notes.contains(where: { $0.id == targetId }) {
                linkedNoteId = targetId
            } else {
                errorToast = "未找到关联文档「\(link.label)」"
            }
        case .note:
            if space.notes.contains(where: { $0.id == targetId }) {
                linkedNoteId = targetId
            } else if space.knowledgeDocs.contains(where: { $0.id == targetId }) {
                linkedDocId = targetId
            } else {
                errorToast = "未找到关联小记「\(link.label)」"
            }
        case .task:
            if let task = space.todos.first(where: { $0.id == targetId }) {
                linkedTaskRoute = WikiTaskSheetRoute(task: task)
            } else {
                errorToast = "未找到关联待办「\(link.label)」"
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
                errorToast = "未找到来源小记「\(item.title)」"
            }
        } else {
            if space.knowledgeDocs.contains(where: { $0.id == item.sourceId }) {
                linkedDocId = item.sourceId
            } else if space.notes.contains(where: { $0.id == item.sourceId }) {
                linkedNoteId = item.sourceId
            } else {
                errorToast = "未找到来源文档「\(item.title)」"
            }
        }
    }

    private func loadFullDoc() async {
        if let existing = activeDoc, existing.bodyLoaded == true, existing.hasBody {
            doc = existing
            return
        }
        loading = true
        loadError = nil
        defer { loading = false }
        do {
            doc = try await space.loadKnowledgeDoc(id: docId)
        } catch {
            if activeDoc?.hasBody != true {
                loadError = error.localizedDescription
            }
        }
    }
}

// MARK: - 4. Shared Wiki Link Capsules & Backlinks Light Section

struct WikiTaskSheetRoute: Identifiable {
    var id: String { task.id }
    let task: PhoneTodo
}

struct WikiLinkFlowLayout: Layout {
    var spacing: CGFloat = 7
    var lineSpacing: CGFloat = 7

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        var currentX: CGFloat = 0
        var currentY: CGFloat = 0
        var lineHeight: CGFloat = 0
        var usedWidth: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if currentX > 0 && currentX + size.width > maxWidth {
                currentX = 0
                currentY += lineHeight + lineSpacing
                lineHeight = 0
            }
            usedWidth = max(usedWidth, currentX + size.width)
            currentX += size.width + spacing
            lineHeight = max(lineHeight, size.height)
        }
        return CGSize(width: usedWidth, height: currentY + lineHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var currentX = bounds.minX
        var currentY = bounds.minY
        var lineHeight: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if currentX > bounds.minX && currentX + size.width > bounds.maxX {
                currentX = bounds.minX
                currentY += lineHeight + lineSpacing
                lineHeight = 0
            }
            subview.place(
                at: CGPoint(x: currentX, y: currentY),
                proposal: ProposedViewSize(width: min(size.width, bounds.width), height: size.height)
            )
            currentX += size.width + spacing
            lineHeight = max(lineHeight, size.height)
        }
    }
}

struct WikiLinkCapsuleGroup: View {
    let links: [WikiLinkMatch]
    let onTap: (WikiLinkMatch) -> Void

    var body: some View {
        WikiLinkFlowLayout(spacing: 7, lineSpacing: 7) {
            ForEach(links) { link in
                Button {
                    onTap(link)
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: link.type.symbolName)
                            .font(.system(size: 11, weight: .semibold))
                        Text(link.label)
                            .font(.caption.weight(.semibold))
                            .lineLimit(1)
                        Image(systemName: "arrow.up.right")
                            .font(.system(size: 9.5, weight: .bold))
                            .opacity(0.78)
                    }
                    .foregroundStyle(KBPalette.brand)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5.5)
                    .background(KBPalette.brandSoft, in: Capsule())
                    .overlay(
                        Capsule()
                            .strokeBorder(KBPalette.brandBorder, lineWidth: 0.75)
                    )
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("wikiLinkCapsule-\(link.type.rawValue)-\(link.targetId ?? link.label)")
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wikiLinkCapsuleGroup")
    }
}

struct WikiBacklinksSectionView: View {
    let backlinks: [WikiBacklinkItem]
    let onSelect: (WikiBacklinkItem) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                Image(systemName: "arrow.turn.down.left")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(KBPalette.brand)
                Text("反向引用 · \(backlinks.count)")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(KBPalette.ink)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16)
            .padding(.top, 13)
            .padding(.bottom, 10)

            ForEach(Array(backlinks.enumerated()), id: \.element.id) { idx, item in
                if idx > 0 {
                    Divider()
                        .overlay(KBPalette.divider)
                        .padding(.leading, 40)
                }
                Button {
                    onSelect(item)
                } label: {
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: item.sourceType.symbolName)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(KBPalette.brand)
                            .frame(width: 16, height: 18)
                            .padding(.top, 1)

                        VStack(alignment: .leading, spacing: 3) {
                            Text(item.title)
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(KBPalette.ink)
                                .lineLimit(1)
                            if !item.snippet.isEmpty {
                                Text(item.snippet)
                                    .font(.caption)
                                    .foregroundStyle(KBPalette.mutedInk)
                                    .lineLimit(2)
                                    .multilineTextAlignment(.leading)
                            }
                        }

                        Spacer(minLength: 6)

                        Image(systemName: "chevron.right")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(KBPalette.mutedInk)
                            .padding(.top, 4)
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("wikiBacklinkRow-\(item.sourceId)")
            }
            .padding(.bottom, 4)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(KBPalette.surfaceSub, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(KBPalette.cardBorder, lineWidth: 0.9)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wikiBacklinksSection")
    }
}
