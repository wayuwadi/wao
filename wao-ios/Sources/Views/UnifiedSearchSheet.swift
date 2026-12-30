import SwiftUI

// MARK: - Palette (Pure Light Mode, #4358D6 Brand Accent)

private enum SearchPalette {
    static let background = Color(red: 245/255, green: 246/255, blue: 248/255)   // #F5F6F8
    static let card = Color.white
    static let cardBorder = Color(red: 226/255, green: 230/255, blue: 237/255)   // #E2E6ED
    static let divider = Color(red: 234/255, green: 237/255, blue: 241/255)      // #EAEDF1
    static let surfaceSub = Color(red: 248/255, green: 250/255, blue: 252/255)   // #F8FAFC

    static let ink = Color(red: 15/255, green: 23/255, blue: 42/255)             // #0F172A
    static let secondaryInk = Color(red: 51/255, green: 65/255, blue: 85/255)    // #334155
    static let mutedInk = Color(red: 71/255, green: 85/255, blue: 105/255)       // #475569
    static let placeholderInk = Color(red: 100/255, green: 116/255, blue: 139/255) // #64748B

    static let brand = Color(red: 67/255, green: 88/255, blue: 214/255)          // #4358D6
    static let brandSoft = Color(red: 238/255, green: 242/255, blue: 255/255)    // #EEF2FF
    static let brandBorder = Color(red: 199/255, green: 210/255, blue: 254/255)  // #C7D2FE
}

// MARK: - Unified Cross-Module Search Sheet (7 Categories)

struct UnifiedSearchSheet: View {
    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss

    var initialQuery: String = ""
    var initialCategory: UnifiedSearchCategory = .all

    @State private var query: String = ""
    @State private var selectedCategory: UnifiedSearchCategory = .all
    @State private var history: [String] = []
    @State private var loadingSources = false
    @State private var activeDestination: UnifiedSearchDestination?
    @FocusState private var searchFocused: Bool

    private let historyStore = UnifiedSearchHistoryStore()

    private var trimmedQuery: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var allMatches: [UnifiedSearchItem] {
        let corpus = space.buildUnifiedSearchCorpus()
        return UnifiedSearchEngine.search(query: trimmedQuery, corpus: corpus)
    }

    private var categoryCounts: [UnifiedSearchCategory: Int] {
        UnifiedSearchEngine.counts(for: allMatches)
    }

    private var visibleItems: [UnifiedSearchItem] {
        UnifiedSearchEngine.filter(allMatches, by: selectedCategory)
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                searchInputBar
                categoryCapsuleBar
                Divider().overlay(SearchPalette.divider)

                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 12) {
                        if trimmedQuery.isEmpty && selectedCategory == .all {
                            emptyQueryContent
                        } else if visibleItems.isEmpty {
                            ContentUnavailableView(
                                "没有找到匹配内容",
                                systemImage: "magnifyingglass",
                                description: Text("试试更换关键词，或切换到「全部」分类查看其他模块命中。")
                            )
                            .padding(.top, 44)
                        } else {
                            resultsHeader
                            ForEach(visibleItems) { item in
                                resultRow(item)
                            }
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 12)
                    .padding(.bottom, 24)
                }
                .scrollDismissesKeyboard(.interactively)
                .background(SearchPalette.background)
            }
            .navigationTitle("全局秒搜")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                        .accessibilityIdentifier("unifiedSearchCloseButton")
                }
            }
            .navigationDestination(item: $activeDestination) { dest in
                destinationView(for: dest)
            }
        }
        .preferredColorScheme(.light)
        .task {
            if !initialQuery.isEmpty && query.isEmpty {
                query = initialQuery
            }
            selectedCategory = initialCategory
            history = historyStore.load()
            loadingSources = true
            await space.refreshUnifiedSearchSources()
            loadingSources = false
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("unifiedSearchSheet")
    }

    // MARK: - Search Input Bar

    private var searchInputBar: some View {
        HStack(spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(SearchPalette.brand)

                TextField(
                    "",
                    text: $query,
                    prompt: Text("搜索消息、待办、小记、知识库、录音、书摘…")
                        .foregroundStyle(SearchPalette.placeholderInk)
                )
                .font(.subheadline)
                .foregroundStyle(SearchPalette.ink)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.search)
                .focused($searchFocused)
                .onSubmit {
                    commitHistory(trimmedQuery)
                }
                .accessibilityIdentifier("unifiedSearchInput")

                if !query.isEmpty {
                    Button {
                        query = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.subheadline)
                            .foregroundStyle(SearchPalette.mutedInk)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("清除关键词")
                    .accessibilityIdentifier("unifiedSearchClearInput")
                }
            }
            .padding(.horizontal, 12)
            .frame(height: 40)
            .background(SearchPalette.surfaceSub, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(searchFocused ? SearchPalette.brand : SearchPalette.cardBorder, lineWidth: 1)
            )
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 10)
        .background(SearchPalette.card)
    }

    // MARK: - 7 Category Capsules

    private var categoryCapsuleBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(UnifiedSearchCategory.allCases) { category in
                    let isActive = selectedCategory == category
                    let count = categoryCounts[category] ?? 0
                    Button {
                        withAnimation(.snappy(duration: 0.18)) {
                            selectedCategory = category
                        }
                    } label: {
                        HStack(spacing: 5) {
                            Text(category.label)
                                .font(.footnote.weight(isActive ? .semibold : .medium))
                                .lineLimit(1)

                            Text("\(count)")
                                .font(.caption2.weight(.semibold).monospacedDigit())
                                .padding(.horizontal, 5.5)
                                .padding(.vertical, 1)
                                .background(
                                    isActive ? Color.white.opacity(0.22) : SearchPalette.surfaceSub,
                                    in: Capsule()
                                )
                        }
                        .foregroundStyle(isActive ? .white : SearchPalette.secondaryInk)
                        .padding(.horizontal, 12)
                        .frame(height: 34)
                        .background(isActive ? SearchPalette.brand : SearchPalette.card, in: Capsule())
                        .overlay(
                            Capsule().strokeBorder(
                                isActive ? SearchPalette.brand : SearchPalette.cardBorder,
                                lineWidth: 0.85
                            )
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("unifiedSearchCategory-\(category.rawValue)")
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
        }
        .background(SearchPalette.card)
    }

    // MARK: - Empty Query State (Recent History + Quick Categories)

    private var emptyQueryContent: some View {
        VStack(alignment: .leading, spacing: 16) {
            if !history.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Label("最近搜索", systemImage: "clock.arrow.circlepath")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(SearchPalette.ink)
                        Spacer()
                        Button("清空") {
                            historyStore.clear()
                            history = []
                        }
                        .font(.caption.weight(.medium))
                        .foregroundStyle(SearchPalette.mutedInk)
                        .accessibilityIdentifier("unifiedSearchClearHistory")
                    }

                    FlowChipLayout(spacing: 8) {
                        ForEach(history, id: \.self) { term in
                            Button {
                                query = term
                            } label: {
                                Text(term)
                                    .font(.footnote.weight(.medium))
                                    .foregroundStyle(SearchPalette.secondaryInk)
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 7)
                                    .background(SearchPalette.card, in: Capsule())
                                    .overlay(Capsule().strokeBorder(SearchPalette.cardBorder, lineWidth: 0.85))
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("unifiedSearchHistory-\(term)")
                        }
                    }
                }
            }

            VStack(alignment: .leading, spacing: 10) {
                Text("按模块快速浏览")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(SearchPalette.ink)

                LazyVGrid(
                    columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)],
                    spacing: 10
                ) {
                    ForEach(UnifiedSearchCategory.contentCategories) { category in
                        let count = categoryCounts[category] ?? 0
                        Button {
                            withAnimation(.snappy(duration: 0.18)) {
                                selectedCategory = category
                            }
                        } label: {
                            HStack(spacing: 10) {
                                Image(systemName: category.systemImage)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(SearchPalette.brand)
                                    .frame(width: 30, height: 30)
                                    .background(SearchPalette.brandSoft, in: RoundedRectangle(cornerRadius: 8, style: .continuous))

                                VStack(alignment: .leading, spacing: 2) {
                                    Text(category.label)
                                        .font(.footnote.weight(.semibold))
                                        .foregroundStyle(SearchPalette.ink)
                                    Text("\(count) 条可检索")
                                        .font(.caption2.monospacedDigit())
                                        .foregroundStyle(SearchPalette.mutedInk)
                                }
                                Spacer(minLength: 0)
                            }
                            .padding(11)
                            .background(SearchPalette.card, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 13, style: .continuous)
                                    .strokeBorder(SearchPalette.cardBorder, lineWidth: 0.85)
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("unifiedSearchQuick-\(category.rawValue)")
                    }
                }
            }
        }
    }

    // MARK: - Result Rows

    private var resultsHeader: some View {
        HStack {
            Text(
                trimmedQuery.isEmpty
                    ? "\(selectedCategory.label) · 共 \(visibleItems.count) 条"
                    : "命中 \(visibleItems.count) 条结果"
            )
            .font(.caption.weight(.medium))
            .foregroundStyle(SearchPalette.mutedInk)
            Spacer()
            if loadingSources {
                HStack(spacing: 5) {
                    ProgressView().controlSize(.mini)
                    Text("同步模块索引…")
                        .font(.caption2)
                        .foregroundStyle(SearchPalette.mutedInk)
                }
            }
        }
    }

    private func resultRow(_ item: UnifiedSearchItem) -> some View {
        Button {
            commitHistory(trimmedQuery)
            navigate(to: item.destination)
        } label: {
            VStack(alignment: .leading, spacing: 7) {
                HStack(spacing: 7) {
                    Image(systemName: item.category.systemImage)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(SearchPalette.brand)
                        .frame(width: 22, height: 22)
                        .background(SearchPalette.brandSoft, in: RoundedRectangle(cornerRadius: 6, style: .continuous))

                    Text(UnifiedSearchHighlighter.attributed(item.title, keyword: trimmedQuery, baseColor: SearchPalette.ink))
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(1)

                    Spacer(minLength: 4)

                    Text(item.category.badgeText)
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(SearchPalette.brand)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(SearchPalette.brandSoft, in: Capsule())
                        .overlay(Capsule().strokeBorder(SearchPalette.brandBorder, lineWidth: 0.65))
                        .fixedSize()
                }

                if !item.snippet.isEmpty {
                    Text(UnifiedSearchHighlighter.attributed(item.snippet, keyword: trimmedQuery, baseColor: SearchPalette.secondaryInk))
                        .font(.footnote)
                        .lineLimit(2)
                        .lineSpacing(3)
                        .multilineTextAlignment(.leading)
                }

                HStack(spacing: 8) {
                    Text(item.locationBadge)
                        .font(.caption2)
                        .foregroundStyle(SearchPalette.mutedInk)
                        .lineLimit(1)
                    if let updated = item.updatedAt?.trimmed, !updated.isEmpty {
                        Text("·")
                            .font(.caption2)
                            .foregroundStyle(SearchPalette.mutedInk)
                        Text(updated.shortTime)
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(SearchPalette.mutedInk)
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(SearchPalette.mutedInk)
                }
            }
            .padding(13)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(SearchPalette.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(SearchPalette.cardBorder, lineWidth: 0.9)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("unifiedSearchResult-\(item.id)")
    }

    // MARK: - Navigation & History

    private func commitHistory(_ term: String) {
        guard !term.isEmpty else { return }
        history = historyStore.add(term)
    }

    private func navigate(to destination: UnifiedSearchDestination) {
        switch destination {
        case .chat(let roomId, _, _):
            dismiss()
            space.notificationRoom = roomId
        case .todo(let todoId):
            dismiss()
            space.pendingTodoJumpId = todoId
        case .note, .kbDoc, .voiceRecording, .wereadBook:
            activeDestination = destination
        }
    }

    @ViewBuilder
    private func destinationView(for destination: UnifiedSearchDestination) -> some View {
        switch destination {
        case .note(let noteId):
            NoteReader(id: noteId) { _ in }
        case .kbDoc(_, let kbName, let docId, _):
            let initial = space.knowledgeDocs.first { $0.id == docId }
            KnowledgeDocReaderView(docId: docId, initialDoc: initial, kbName: kbName, folderName: nil)
        case .voiceRecording(let recordingId, _):
            let summary = space.voiceRecordingsCache.first { $0.id == recordingId }
            VoiceRecordingDetailView(recordingId: recordingId, summary: summary)
        case .wereadBook(let bookId, _):
            if let book = space.weReadOverview?.books.first(where: { $0.bookId == bookId }) {
                WeReadBookNotesView(book: book)
            } else {
                WeReadStudyView()
            }
        case .chat, .todo:
            EmptyView()
        }
    }
}

// MARK: - Simple Flow Layout for History Chips

private struct FlowChipLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? 360
        var x: CGFloat = 0
        var y: CGFloat = 0
        var rowHeight: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x + size.width > maxWidth, x > 0 {
                x = 0
                y += rowHeight + spacing
                rowHeight = 0
            }
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
        return CGSize(width: maxWidth, height: y + rowHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        var y = bounds.minY
        var rowHeight: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x + size.width > bounds.maxX, x > bounds.minX {
                x = bounds.minX
                y += rowHeight + spacing
                rowHeight = 0
            }
            subview.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
    }
}
