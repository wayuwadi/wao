import SwiftUI
import AVFoundation

@MainActor
final class LookupSpeechPlayer: NSObject, ObservableObject, AVSpeechSynthesizerDelegate {
    @Published private(set) var isSpeaking = false
    private let synthesizer = AVSpeechSynthesizer()

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    func toggleSpeak(_ text: String, language: String = "en-US") {
        let clean = text.trimmed
        guard !clean.isEmpty else { return }
        if synthesizer.isSpeaking {
            synthesizer.stopSpeaking(at: .immediate)
            isSpeaking = false
            return
        }
        let utterance = AVSpeechUtterance(string: clean)
        utterance.voice = AVSpeechSynthesisVoice(language: language)
        utterance.rate = AVSpeechUtteranceDefaultSpeechRate * 0.94
        isSpeaking = true
        synthesizer.speak(utterance)
    }

    func stop() {
        if synthesizer.isSpeaking {
            synthesizer.stopSpeaking(at: .immediate)
        }
        isSpeaking = false
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in self.isSpeaking = false }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        Task { @MainActor in self.isSpeaking = false }
    }
}

/// 弹窗形态的 AI 解释 / 查词与单词本（供消息顶栏、小记顶栏、聊天长按菜单唤起）。
struct AiLookupSheet: View {
    @Environment(\.dismiss) private var dismiss
    let initialInput: AiLookupInitialInput?

    init(initialInput: AiLookupInitialInput? = nil) {
        self.initialInput = initialInput
    }

    var body: some View {
        NavigationStack {
            AiLookupContentView(initialInput: initialInput)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("关闭") { dismiss() }
                            .accessibilityIdentifier("closeAiLookup")
                    }
                }
        }
        .preferredColorScheme(.light)
    }
}

/// 导航压栈形态的 AI 解释与单词本（供设置页「AI 解释与单词本」进入）。
struct AiLookupView: View {
    let initialInput: AiLookupInitialInput?

    init(initialInput: AiLookupInitialInput? = nil) {
        self.initialInput = initialInput
    }

    var body: some View {
        AiLookupContentView(initialInput: initialInput)
            .preferredColorScheme(.light)
    }
}

private struct AiLookupContentView: View {
    private enum TargetPreference: String, CaseIterable {
        case auto = "自动"
        case zh = "译中文"
        case en = "译英语"
    }

    private enum BottomTab: String, CaseIterable {
        case recent = "最近查询"
        case wordbook = "我的单词本"
    }

    private enum WordbookFilter: String, CaseIterable {
        case all = "全部"
        case learning = "学习中"
        case mastered = "已掌握"

        var masteredParam: Bool? {
            switch self {
            case .all: return nil
            case .learning: return false
            case .mastered: return true
            }
        }
    }

    @EnvironmentObject private var space: Workspace
    @StateObject private var speaker = LookupSpeechPlayer()

    let initialInput: AiLookupInitialInput?

    @State private var mode: LookupMode
    @State private var targetPreference: TargetPreference = .auto
    @State private var queryText: String
    @State private var chatContext: String?
    @State private var candidates: [String]
    @State private var showFullContext = false

    @State private var activeTerm = ""
    @State private var activeRequestId = UUID().uuidString.lowercased()
    @State private var result: LookupResult?
    @State private var busy = false
    @State private var error: String?
    @State private var inlineCollapsed = false
    @State private var copiedToast: String?
    @State private var bookmarkBusy = false

    @State private var followUpInput = ""
    @State private var followUpAnswer: String?
    @State private var followUpBusy = false
    @State private var followUpError: String?

    @State private var bottomTab: BottomTab = .recent
    @State private var history: [LocalLookupHistoryItem] = []

    @State private var wordbook: [WordbookEntry] = []
    @State private var wordbookSearch = ""
    @State private var wordbookFilter: WordbookFilter = .all
    @State private var wordbookFrequent = false
    @State private var wordbookPage = 0
    @State private var wordbookCanLoadMore = false
    @State private var wordbookLoading = false
    @State private var wordbookLoaded = false
    @State private var wordbookError: String?
    @State private var wordbookNotice: String?

    @State private var showFlashcardReview = false
    @State private var reviewPool: [WordbookEntry] = []
    @State private var reviewPoolLoading = false
    @State private var reviewStoreRevision = 0

    @State private var didRunInitial = false
    @FocusState private var queryFocused: Bool
    @FocusState private var followUpFocused: Bool

    init(initialInput: AiLookupInitialInput? = nil) {
        self.initialInput = initialInput
        _mode = State(initialValue: initialInput?.initialMode ?? .explain)
        _queryText = State(initialValue: initialInput?.text ?? "")
        _chatContext = State(initialValue: initialInput?.context)
        _candidates = State(initialValue: initialInput?.candidates ?? [])
    }

    private var resolvedTarget: LookupLanguage {
        switch targetPreference {
        case .auto: return .defaultTarget(for: queryText)
        case .zh: return .zh
        case .en: return .en
        }
    }

    private var trimmedQuery: String { queryText.trimmed }

    private var reviewAccountKey: String {
        let acct = space.account.trimmed
        return acct.isEmpty ? space.me : acct
    }

    private var dueReviewCount: Int {
        _ = reviewStoreRevision
        let store = VocabReviewEngine.readStore(owner: reviewAccountKey)
        return VocabReviewEngine.buildReviewQueue(words: reviewPool, store: store, mode: .due).dueCount
    }

    private var inlineCardDisplay: AiLookupInlineCardDisplay {
        AiLookupInlineCardDisplay.resolve(
            queryText: queryText,
            activeTerm: activeTerm,
            busy: busy,
            error: error,
            result: result,
            isCollapsed: inlineCollapsed
        )
    }

    var body: some View {
        List {
            modeAndInputSection
            bottomSwitchSection
            if bottomTab == .recent {
                recentHistorySection
            } else {
                wordbookSection
            }
        }
        .listStyle(.insetGrouped)
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("AI 解释")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    showFlashcardReview = true
                    if reviewPool.isEmpty {
                        Task { await loadReviewPool() }
                    }
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "rectangle.on.rectangle.angled")
                            .font(.caption.weight(.semibold))
                        Text("闪卡复习")
                            .font(.caption.weight(.semibold))
                        if dueReviewCount > 0 {
                            Text("\(dueReviewCount)")
                                .font(.caption2.weight(.bold).monospacedDigit())
                                .foregroundStyle(.white)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 1.5)
                                .background(Color.wao, in: Capsule())
                        }
                    }
                    .foregroundStyle(Color.wao)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Color.wao.opacity(0.11), in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("aiLookupFlashcardEntryButton")
            }
        }
        .fullScreenCover(isPresented: $showFlashcardReview) {
            VocabFlashcardReviewView(
                owner: reviewAccountKey,
                words: reviewPool,
                loading: reviewPoolLoading,
                onWordMastered: { synced in
                    if let idx = reviewPool.firstIndex(where: { $0.id == synced.id }) {
                        reviewPool[idx] = synced
                    }
                    if let idx = wordbook.firstIndex(where: { $0.id == synced.id }) {
                        wordbook[idx] = synced
                    }
                    reviewStoreRevision += 1
                },
                onStoreUpdated: {
                    reviewStoreRevision += 1
                },
                onReloadPool: {
                    Task { await loadReviewPool() }
                }
            )
            .environmentObject(space)
        }
        .overlay(alignment: .top) {
            if let message = copiedToast ?? wordbookNotice {
                Text(message)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(Color.black.opacity(0.78), in: Capsule())
                    .padding(.top, 8)
                    .allowsHitTesting(false)
                    .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(.easeInOut(duration: 0.2), value: copiedToast)
        .animation(.easeInOut(duration: 0.2), value: wordbookNotice)
        .task {
            history = space.drafts.cachedLookupHistory()
            if !didRunInitial {
                didRunInitial = true
                Task { await loadReviewPool() }
                if initialInput?.autoRun == true, !trimmedQuery.isEmpty {
                    await runLookup(refresh: false)
                }
            }
        }
        .task(id: copiedToast) {
            guard copiedToast != nil else { return }
            try? await Task.sleep(for: .seconds(1.8))
            copiedToast = nil
        }
        .task(id: wordbookNotice) {
            guard wordbookNotice != nil else { return }
            try? await Task.sleep(for: .seconds(2))
            wordbookNotice = nil
        }
        .onChange(of: bottomTab) {
            if bottomTab == .wordbook && !wordbookLoaded {
                Task { await loadWordbook(reset: true) }
            }
        }
        .onChange(of: wordbookFilter) {
            Task { await loadWordbook(reset: true) }
        }
        .onChange(of: wordbookFrequent) {
            Task { await loadWordbook(reset: true) }
        }
        .onChange(of: queryText) { _, newValue in
            if newValue.trimmed.isEmpty && !busy {
                result = nil
                error = nil
                inlineCollapsed = false
                followUpAnswer = nil
                followUpError = nil
                speaker.stop()
            }
        }
        .onDisappear {
            speaker.stop()
        }
    }

    // MARK: - Section 1: Mode, Context & Input

    private var modeAndInputSection: some View {
        Section {
            Picker("模式", selection: $mode) {
                ForEach(LookupMode.allCases, id: \.self) { option in
                    Text(option.title).tag(option)
                }
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("aiLookupModePicker")

            if mode == .translate {
                HStack(spacing: 8) {
                    Text("目标语言")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Spacer()
                    ForEach(TargetPreference.allCases, id: \.self) { pref in
                        Button {
                            targetPreference = pref
                        } label: {
                            Text(pref.rawValue)
                                .font(.caption.weight(targetPreference == pref ? .semibold : .regular))
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                                .foregroundStyle(targetPreference == pref ? Color.wao : .secondary)
                                .background(
                                    targetPreference == pref ? Color.wao.opacity(0.12) : Color(.secondarySystemFill),
                                    in: Capsule()
                                )
                        }
                        .buttonStyle(.plain)
                    }
                }
            }

            if let ctx = chatContext, !ctx.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 6) {
                        Button {
                            withAnimation(.snappy(duration: 0.2)) { showFullContext.toggle() }
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "text.quote")
                                    .font(.caption)
                                    .foregroundStyle(Color.wao)
                                Text("原消息上下文")
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(.secondary)
                                Image(systemName: showFullContext ? "chevron.up" : "chevron.down")
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .buttonStyle(.plain)
                        Spacer()
                        Button {
                            queryText = ctx
                            queryFocused = false
                            Task { await runLookup(refresh: false) }
                        } label: {
                            Text("解释整条消息")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(Color.wao)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("aiLookupExplainWhole")
                    }

                    if showFullContext {
                        Text(verbatim: ctx)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                            .padding(10)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Color(.tertiarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 10))
                    }

                    if !candidates.isEmpty {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 7) {
                                ForEach(candidates, id: \.self) { term in
                                    Button {
                                        queryText = term
                                        queryFocused = false
                                        Task { await runLookup(refresh: false) }
                                    } label: {
                                        Text(term)
                                            .font(.caption.weight(.medium))
                                            .foregroundStyle(Color.wao)
                                            .padding(.horizontal, 10)
                                            .padding(.vertical, 6)
                                            .background(Color.wao.opacity(0.10), in: Capsule())
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                            .padding(.vertical, 1)
                        }
                    }
                }
            }

            VStack(alignment: .leading, spacing: 10) {
                TextField(
                    mode == .explain ? "输入想让 AI 解释的词句或概念…" : "输入要翻译或查询的单词、短语或句子…",
                    text: $queryText,
                    axis: .vertical
                )
                .lineLimit(2...5)
                .font(.body)
                .focused($queryFocused)
                .accessibilityIdentifier("aiLookupInput")

                HStack(spacing: 10) {
                    Button {
                        if let text = UIPasteboard.general.string?.trimmed, !text.isEmpty {
                            queryText = String(text.prefix(LookupQuery.maxTextLength))
                        }
                    } label: {
                        Label("粘贴", systemImage: "doc.on.clipboard")
                            .font(.caption.weight(.medium))
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .accessibilityIdentifier("aiLookupPaste")

                    if !queryText.isEmpty {
                        Button {
                            queryText = ""
                            error = nil
                            result = nil
                            inlineCollapsed = false
                            followUpAnswer = nil
                            followUpError = nil
                            speaker.stop()
                        } label: {
                            Label("清空", systemImage: "xmark.circle")
                                .font(.caption.weight(.medium))
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .accessibilityIdentifier("aiLookupClear")
                    }

                    Spacer()

                    Button {
                        queryFocused = false
                        Task { await runLookup(refresh: false) }
                    } label: {
                        HStack(spacing: 5) {
                            if busy {
                                ProgressView()
                                    .controlSize(.mini)
                                    .tint(.white)
                            }
                            Text(mode == .explain ? "解释" : "查询")
                                .font(.subheadline.weight(.semibold))
                        }
                        .padding(.horizontal, 8)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(Color.wao)
                    .controlSize(.small)
                    .disabled(trimmedQuery.isEmpty || busy)
                    .accessibilityIdentifier("aiLookupSubmit")
                }

                if inlineCardDisplay != .hidden {
                    inlineResultContainer
                        .padding(.top, 4)
                        .transition(.opacity.combined(with: .move(edge: .top)))
                }
            }
            .padding(.vertical, 2)
        }
    }

    // MARK: - Inline Result Card (Directly Beneath Search Input)

    @ViewBuilder
    private var inlineResultContainer: some View {
        switch inlineCardDisplay {
        case .hidden:
            EmptyView()
        case .loading(let term):
            HStack(spacing: 10) {
                ProgressView()
                    .controlSize(.small)
                Text(term.isEmpty ? "AI 正在解读，请稍候…" : "AI 正在解读「\(term)」…")
                    .font(.subheadline)
                    .foregroundStyle(Color(red: 71/255, green: 85/255, blue: 105/255))
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(12)
            .background(Color(red: 248/255, green: 250/255, blue: 252/255), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(Color(red: 226/255, green: 232/255, blue: 240/255), lineWidth: 0.9)
            )
            .accessibilityIdentifier("aiLookupInlineLoading")

        case .error(let message):
            VStack(alignment: .leading, spacing: 8) {
                ErrorBanner(message: message)
                    .clipShape(RoundedRectangle(cornerRadius: 8))
                HStack {
                    Button("重试") {
                        Task { await runLookup(refresh: false) }
                    }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Color.wao)
                    Spacer()
                    Button("收起") {
                        error = nil
                    }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                }
            }
            .padding(12)
            .background(Color(red: 254/255, green: 242/255, blue: 242/255), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(Color(red: 252/255, green: 165/255, blue: 165/255), lineWidth: 0.85)
            )
            .accessibilityIdentifier("aiLookupInlineError")

        case .collapsed(let term, let preview):
            Button {
                withAnimation(.snappy(duration: 0.2)) { inlineCollapsed = false }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "sparkles")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Color.wao)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(term)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Color(red: 15/255, green: 23/255, blue: 42/255))
                            .lineLimit(1)
                        if !preview.isEmpty {
                            Text(preview)
                                .font(.caption)
                                .foregroundStyle(Color(red: 71/255, green: 85/255, blue: 105/255))
                                .lineLimit(1)
                        }
                    }
                    Spacer(minLength: 4)
                    HStack(spacing: 3) {
                        Text("展开")
                            .font(.caption.weight(.semibold))
                        Image(systemName: "chevron.down")
                            .font(.caption2.weight(.semibold))
                    }
                    .foregroundStyle(Color.wao)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(Color(red: 238/255, green: 242/255, blue: 255/255), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(Color(red: 199/255, green: 210/255, blue: 254/255), lineWidth: 0.9)
                )
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("aiLookupInlineCollapsedBar")

        case .expanded(let term, let current):
            resultCardContent(current, displayTerm: term)
                .padding(13)
                .background(Color(red: 248/255, green: 250/255, blue: 252/255), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .strokeBorder(Color(red: 199/255, green: 210/255, blue: 254/255), lineWidth: 1.0)
                )
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("aiLookupInlineCard")
        }
    }

    @ViewBuilder
    private func resultCardContent(_ current: LookupResult, displayTerm: String) -> some View {
        let parsed = LookupDefinitionParser.parse(current.answer)
        let ipa = LookupDefinitionParser.normalizeIpa(current.ipa) ?? parsed.ipa
        let canSpeak = LookupDefinitionParser.isShortEnglish(displayTerm) || ipa != nil
        let isBookmarked = current.word != nil

        VStack(alignment: .leading, spacing: 11) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .center, spacing: 8) {
                    Text(displayTerm)
                        .font(.headline)
                        .foregroundStyle(Color(red: 15/255, green: 23/255, blue: 42/255))
                        .lineLimit(2)
                        .textSelection(.enabled)
                    Spacer(minLength: 4)

                    if canSpeak {
                        Button {
                            speaker.toggleSpeak(displayTerm, language: "en-US")
                        } label: {
                            Image(systemName: speaker.isSpeaking ? "stop.circle.fill" : "speaker.wave.2.fill")
                                .font(.body.weight(.semibold))
                                .foregroundStyle(Color.wao)
                                .frame(width: 34, height: 34)
                                .background(Color.wao.opacity(0.11), in: Circle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(speaker.isSpeaking ? "停止朗读" : "朗读英文")
                        .accessibilityIdentifier("aiLookupSpeak")
                    }

                    Button {
                        Task { await toggleBookmarkCurrent() }
                    } label: {
                        HStack(spacing: 4) {
                            if bookmarkBusy {
                                ProgressView().controlSize(.mini)
                            } else {
                                Image(systemName: isBookmarked ? "bookmark.fill" : "bookmark")
                                    .font(.caption.weight(.semibold))
                            }
                            Text(isBookmarked ? "已收藏" : "收藏")
                                .font(.caption.weight(.semibold))
                        }
                        .foregroundStyle(
                            isBookmarked
                                ? Color(red: 21/255, green: 128/255, blue: 61/255)
                                : Color.wao
                        )
                        .padding(.horizontal, 10)
                        .frame(minHeight: 32)
                        .background(
                            isBookmarked
                                ? Color(red: 240/255, green: 253/255, blue: 244/255)
                                : Color.white,
                            in: Capsule()
                        )
                        .overlay(
                            Capsule().strokeBorder(
                                isBookmarked
                                    ? Color(red: 187/255, green: 247/255, blue: 208/255)
                                    : Color(red: 199/255, green: 210/255, blue: 254/255),
                                lineWidth: 0.85
                            )
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(bookmarkBusy)
                    .accessibilityIdentifier("aiLookupBookmarkToggle")

                    Button {
                        withAnimation(.snappy(duration: 0.2)) { inlineCollapsed = true }
                    } label: {
                        Image(systemName: "chevron.up")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Color(red: 71/255, green: 85/255, blue: 105/255))
                            .frame(width: 30, height: 32)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("折叠查词结果")
                    .accessibilityIdentifier("aiLookupToggleCollapse")
                }

                if let ipa {
                    Text(ipa)
                        .font(.system(size: 13, weight: .regular, design: .monospaced))
                        .foregroundStyle(Color(red: 71/255, green: 85/255, blue: 105/255))
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityIdentifier("aiLookupIpa")
                }
            }

            Divider()
                .overlay(Color(red: 226/255, green: 232/255, blue: 240/255))

            if parsed.hasStructuredFields {
                VStack(alignment: .leading, spacing: 8) {
                    if !parsed.meaning.isEmpty || parsed.partOfSpeech != nil {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            if let pos = parsed.partOfSpeech {
                                Text(pos)
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(Color.wao)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(Color.wao.opacity(0.12), in: Capsule())
                            }
                            Text(verbatim: parsed.meaning)
                                .font(.body.weight(.medium))
                                .foregroundStyle(Color(red: 15/255, green: 23/255, blue: 42/255))
                                .lineSpacing(4)
                                .textSelection(.enabled)
                        }
                    }
                    if !parsed.explain.isEmpty {
                        VStack(alignment: .leading, spacing: 3) {
                            Text("释义")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(Color(red: 71/255, green: 85/255, blue: 105/255))
                            Text(verbatim: parsed.explain)
                                .font(.subheadline)
                                .foregroundStyle(Color(red: 30/255, green: 41/255, blue: 59/255))
                                .lineSpacing(4)
                                .textSelection(.enabled)
                        }
                    }
                    if !parsed.example.isEmpty {
                        VStack(alignment: .leading, spacing: 3) {
                            Text("例句 / 搭配")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(Color(red: 71/255, green: 85/255, blue: 105/255))
                            Text(verbatim: parsed.example)
                                .font(.subheadline)
                                .foregroundStyle(Color(red: 51/255, green: 65/255, blue: 85/255))
                                .lineSpacing(4)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 7)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(Color.white, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                                        .strokeBorder(Color(red: 226/255, green: 232/255, blue: 240/255), lineWidth: 0.75)
                                )
                                .textSelection(.enabled)
                        }
                    }
                }
            } else {
                Text(verbatim: current.answer)
                    .font(.body)
                    .foregroundStyle(Color(red: 15/255, green: 23/255, blue: 42/255))
                    .lineSpacing(5)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("aiLookupAnswer")
            }

            if current.pending {
                HStack(spacing: 8) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(.orange)
                    Text("释义已生成，但自动写入单词本暂未完成。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button("重试收录") {
                        Task { await retryPendingWord() }
                    }
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Color.wao)
                    .disabled(busy)
                }
                .padding(10)
                .background(Color.orange.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
            }

            // 操作栏：复制 / 举个例子 / 重新解读（收藏生词切换已置顶于卡片头部）
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    actionChip(title: "复制", systemImage: "doc.on.doc") {
                        UIPasteboard.general.string = current.answer
                        copiedToast = "已复制解读内容"
                    }

                    if let word = current.word {
                        Label("已查 \(word.hits) 次", systemImage: "chart.bar")
                            .font(.caption.weight(.medium).monospacedDigit())
                            .foregroundStyle(Color(red: 71/255, green: 85/255, blue: 105/255))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(Color.white, in: Capsule())
                            .overlay(Capsule().strokeBorder(Color(red: 226/255, green: 232/255, blue: 240/255), lineWidth: 0.75))
                    }

                    actionChip(title: "举个例子", systemImage: "text.bubble") {
                        Task { await askFollowUp(LookupMode.exampleFollowUpPrompt) }
                    }
                    .disabled(followUpBusy || busy)

                    actionChip(title: "重新解读", systemImage: "arrow.clockwise") {
                        Task { await runLookup(refresh: true) }
                    }
                    .disabled(busy)
                }
            }

            if followUpBusy {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("正在生成追问回复…")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            } else if let followUpError {
                ErrorBanner(message: followUpError)
                    .clipShape(RoundedRectangle(cornerRadius: 8))
            } else if let followUpAnswer {
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("追问回复")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Color.wao)
                        Spacer()
                        Button {
                            UIPasteboard.general.string = followUpAnswer
                            copiedToast = "已复制追问回复"
                        } label: {
                            Image(systemName: "doc.on.doc")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        .buttonStyle(.plain)
                    }
                    Text(verbatim: followUpAnswer)
                        .font(.subheadline)
                        .lineSpacing(5)
                        .textSelection(.enabled)
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color(.tertiarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12))
            }

            // 底部「继续提问」追问栏
            HStack(spacing: 8) {
                TextField("继续提问（如近义词辨析…）", text: $followUpInput)
                    .font(.subheadline)
                    .textFieldStyle(.roundedBorder)
                    .focused($followUpFocused)
                    .submitLabel(.send)
                    .onSubmit {
                        let q = followUpInput.trimmed
                        guard !q.isEmpty, !followUpBusy else { return }
                        Task { await askFollowUp(q) }
                    }
                    .accessibilityIdentifier("aiLookupFollowUpInput")

                Button {
                    let q = followUpInput.trimmed
                    guard !q.isEmpty else { return }
                    followUpFocused = false
                    Task { await askFollowUp(q) }
                } label: {
                    Image(systemName: "arrow.up.circle.fill")
                        .font(.title2)
                        .foregroundStyle(followUpInput.trimmed.isEmpty || followUpBusy ? Color.secondary.opacity(0.4) : Color.wao)
                }
                .buttonStyle(.plain)
                .disabled(followUpInput.trimmed.isEmpty || followUpBusy)
                .accessibilityLabel("发送追问")
                .accessibilityIdentifier("aiLookupFollowUpSend")
            }
        }
        .padding(.vertical, 4)
    }

    private func actionChip(title: String, systemImage: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: systemImage)
                .font(.caption.weight(.medium))
                .foregroundStyle(.primary)
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(Color(.secondarySystemFill), in: Capsule())
        }
        .buttonStyle(.plain)
    }

    // MARK: - Section 3: Dual Bottom Tabs (Recent History / Wordbook)

    private var bottomSwitchSection: some View {
        Section {
            Picker("记录", selection: $bottomTab) {
                ForEach(BottomTab.allCases, id: \.self) { tab in
                    Text(tab.rawValue).tag(tab)
                }
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("aiLookupBottomTab")
        }
    }

    private var recentHistorySection: some View {
        Section {
            if history.isEmpty {
                Text("暂无最近查询。输入词句点击解释或查询，记录会保存在本机。")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .padding(.vertical, 6)
            } else {
                ForEach(history) { item in
                    Button {
                        restoreFromHistory(item)
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(spacing: 6) {
                                Text(item.mode.badge)
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(Color.wao)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(Color.wao.opacity(0.11), in: Capsule())
                                Text(item.text)
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                Spacer()
                                Text(item.createdAt, style: .relative)
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                            }
                            Text(item.answer.replacingOccurrences(of: "\n", with: " "))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                        }
                        .padding(.vertical, 2)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                        Button(role: .destructive) {
                            deleteHistoryItem(item)
                        } label: {
                            Label("删除", systemImage: "trash")
                        }
                    }
                }
            }
        } header: {
            HStack {
                Text("最近查询（本机最多 \(DraftStore.maxLookupHistoryCount) 条）")
                Spacer()
                if !history.isEmpty {
                    Button("清空") {
                        history = []
                        try? space.drafts.storeCachedLookupHistory([])
                    }
                    .font(.caption)
                    .textCase(nil)
                }
            }
        }
    }

    private var wordbookSection: some View {
        Section {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass")
                        .foregroundStyle(.secondary)
                    TextField("搜索单词本…", text: $wordbookSearch)
                        .font(.subheadline)
                        .submitLabel(.search)
                        .onSubmit {
                            Task { await loadWordbook(reset: true) }
                        }
                    if !wordbookSearch.isEmpty {
                        Button {
                            wordbookSearch = ""
                            Task { await loadWordbook(reset: true) }
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .foregroundStyle(.secondary)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .background(Color(.tertiarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 10))

                HStack(spacing: 6) {
                    ForEach(WordbookFilter.allCases, id: \.self) { option in
                        Button {
                            wordbookFilter = option
                        } label: {
                            Text(option.rawValue)
                                .font(.caption.weight(wordbookFilter == option ? .semibold : .regular))
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                                .foregroundStyle(wordbookFilter == option ? Color.wao : .secondary)
                                .background(
                                    wordbookFilter == option ? Color.wao.opacity(0.12) : Color(.secondarySystemFill),
                                    in: Capsule()
                                )
                        }
                        .buttonStyle(.plain)
                    }
                    Spacer()
                    Button {
                        wordbookFrequent.toggle()
                    } label: {
                        Label(wordbookFrequent ? "高频优先" : "最近优先", systemImage: "arrow.up.arrow.down")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.vertical, 2)

            if let wordbookError {
                LoadProblem(message: wordbookError) {
                    await loadWordbook(reset: true)
                }
            }

            if wordbookLoading && wordbook.isEmpty {
                HStack {
                    Spacer()
                    ProgressView()
                    Spacer()
                }
                .padding(.vertical, 12)
            } else if wordbook.isEmpty && wordbookError == nil {
                Text(wordbookSearch.trimmed.isEmpty ? "单词本还是空的。查词或点击「加入单词本」即可与网页/Mac 实时同步。" : "没有匹配的单词本记录。")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .padding(.vertical, 6)
            } else {
                ForEach(wordbook) { entry in
                    wordbookRow(entry)
                }
                if wordbookCanLoadMore {
                    Button {
                        Task { await loadWordbook(reset: false) }
                    } label: {
                        HStack {
                            Spacer()
                            if wordbookLoading { ProgressView().controlSize(.small) }
                            else { Text("加载更多").font(.subheadline).foregroundStyle(Color.wao) }
                            Spacer()
                        }
                    }
                    .disabled(wordbookLoading)
                }
            }
        } header: {
            HStack {
                Text("我的单词本（云端同步）")
                Spacer()
                Button("刷新") {
                    Task { await loadWordbook(reset: true) }
                }
                .font(.caption)
                .textCase(nil)
                .disabled(wordbookLoading)
            }
        }
    }

    private func wordbookRow(_ entry: WordbookEntry) -> some View {
        let parsed = LookupDefinitionParser.parse(entry.meaning)
        let preview = (parsed.meaning.isEmpty ? entry.meaning : parsed.meaning)
            .replacingOccurrences(of: "\n", with: " ")
        return Button {
            openWordbookEntry(entry)
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(entry.term)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    if entry.mastered {
                        Text("已掌握")
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(Color(red: 0.08, green: 0.50, blue: 0.24))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color.green.opacity(0.12), in: Capsule())
                    }
                    Spacer()
                    Text("查过 \(entry.hits) 次")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
                Text(preview)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            .padding(.vertical, 2)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            Button {
                Task { await toggleMastered(entry) }
            } label: {
                Label(entry.mastered ? "学习中" : "已掌握",
                      systemImage: entry.mastered ? "arrow.uturn.backward" : "checkmark.circle.fill")
            }
            .tint(entry.mastered ? .orange : .green)
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button(role: .destructive) {
                Task { await removeWordbookEntry(entry) }
            } label: {
                Label("删除", systemImage: "trash")
            }
        }
    }

    // MARK: - Actions

    private func runLookup(refresh: Bool) async {
        let clean = trimmedQuery
        guard !clean.isEmpty, !busy else { return }
        guard clean.count <= LookupQuery.maxTextLength else {
            error = "一次最多查询 \(LookupQuery.maxTextLength) 字，请缩短内容"
            return
        }
        guard space.network.isOnline else {
            error = "当前离线，联网后才能使用 AI 解释与查词"
            return
        }

        let requestId = UUID().uuidString.lowercased()
        activeRequestId = requestId
        activeTerm = clean
        busy = true
        error = nil
        inlineCollapsed = false
        followUpAnswer = nil
        followUpError = nil
        followUpInput = ""
        if !refresh { result = nil }
        defer { busy = false }

        let target = resolvedTarget
        let query: LookupQuery
        switch mode {
        case .explain:
            query = .explain(text: clean, context: chatContext, requestId: requestId, refresh: refresh ? true : nil)
        case .translate:
            let translateOnly = targetPreference != .auto
            query = .translate(
                text: clean,
                target: target,
                translateOnly: translateOnly,
                requestId: requestId,
                refresh: refresh ? true : nil
            )
        }

        do {
            let response = try await space.api.lookup(query)
            result = response
            let item = LocalLookupHistoryItem(
                text: clean,
                mode: mode,
                target: target,
                answer: response.answer,
                ipa: LookupDefinitionParser.normalizeIpa(response.ipa),
                context: chatContext
            )
            history = LocalLookupHistoryItem.upsert(item, into: history)
            try? space.drafts.storeCachedLookupHistory(history)
            if response.word != nil && wordbookLoaded {
                Task { await loadWordbook(reset: true) }
            }
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func retryPendingWord() async {
        guard !busy else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            let response = try await space.api.retryLookup(requestId: activeRequestId)
            result = response
            if response.word != nil && wordbookLoaded {
                Task { await loadWordbook(reset: true) }
            }
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func toggleBookmarkCurrent() async {
        guard let current = result, !bookmarkBusy else { return }
        if let existing = current.word {
            guard space.network.isOnline else {
                error = "当前离线，联网后才能更新单词本"
                return
            }
            bookmarkBusy = true
            defer { bookmarkBusy = false }
            do {
                try await space.api.deleteWordbook(id: existing.id, revision: existing.revision)
                result = LookupResult(answer: current.answer, word: nil, pending: false, ipa: current.ipa)
                wordbook.removeAll { $0.id == existing.id }
                copiedToast = "已取消收藏生词"
            } catch {
                self.error = error.localizedDescription
            }
        } else {
            await bookmarkCurrent()
        }
    }

    private func bookmarkCurrent() async {
        guard let current = result, !bookmarkBusy else { return }
        guard space.network.isOnline else {
            error = "当前离线，联网后才能加入单词本"
            return
        }
        bookmarkBusy = true
        defer { bookmarkBusy = false }
        do {
            let saved = try await space.api.bookmarkWord(
                requestId: activeRequestId,
                text: activeTerm.isEmpty ? trimmedQuery : activeTerm,
                answer: current.answer
            )
            result = LookupResult(answer: current.answer, word: saved, pending: false, ipa: current.ipa)
            copiedToast = "已加入单词本"
            if wordbookLoaded {
                Task { await loadWordbook(reset: true) }
            }
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func askFollowUp(_ question: String) async {
        guard let current = result, !followUpBusy else { return }
        guard space.network.isOnline else {
            followUpError = "当前离线，联网后才能继续提问"
            return
        }
        followUpBusy = true
        followUpError = nil
        defer { followUpBusy = false }

        let contextText = chatContext ?? current.answer
        let query = LookupQuery.followUp(
            text: activeTerm.isEmpty ? trimmedQuery : activeTerm,
            question: question,
            context: contextText
        )
        do {
            let response = try await space.api.lookup(query)
            followUpAnswer = response.answer
            followUpInput = ""
        } catch {
            followUpError = error.localizedDescription
        }
    }

    private func restoreFromHistory(_ item: LocalLookupHistoryItem) {
        queryFocused = false
        mode = item.mode
        queryText = item.text
        activeTerm = item.text
        activeRequestId = UUID().uuidString.lowercased()
        chatContext = item.context
        error = nil
        inlineCollapsed = false
        followUpAnswer = nil
        followUpError = nil
        result = LookupResult(answer: item.answer, word: nil, pending: false, ipa: item.ipa)
    }

    private func deleteHistoryItem(_ item: LocalLookupHistoryItem) {
        history.removeAll { $0.id == item.id }
        try? space.drafts.storeCachedLookupHistory(history)
    }

    private func openWordbookEntry(_ entry: WordbookEntry) {
        queryFocused = false
        mode = .translate
        queryText = entry.term
        activeTerm = entry.term
        activeRequestId = UUID().uuidString.lowercased()
        error = nil
        inlineCollapsed = false
        followUpAnswer = nil
        followUpError = nil
        let parsed = LookupDefinitionParser.parse(entry.meaning)
        result = LookupResult(answer: entry.meaning, word: entry, pending: false, ipa: parsed.ipa)
    }

    private func loadReviewPool() async {
        guard !reviewPoolLoading, space.network.isOnline else { return }
        reviewPoolLoading = true
        defer { reviewPoolLoading = false }
        var collected: [WordbookEntry] = []
        var seen = Set<String>()
        for page in 0..<2 {
            guard let batch = try? await space.api.searchWordbook(
                search: "",
                frequent: false,
                mastered: nil,
                page: page
            ) else { break }
            for item in batch where seen.insert(item.id).inserted {
                collected.append(item)
            }
            if batch.count < 50 { break }
        }
        reviewPool = collected
        reviewStoreRevision += 1
    }

    private func loadWordbook(reset: Bool) async {
        guard !wordbookLoading else { return }
        guard space.network.isOnline else {
            if wordbook.isEmpty { wordbookError = "当前离线，联网后可查看云端单词本" }
            return
        }
        let nextPage = reset ? 0 : wordbookPage + 1
        wordbookLoading = true
        wordbookError = nil
        defer { wordbookLoading = false }
        do {
            let items = try await space.api.searchWordbook(
                search: wordbookSearch,
                frequent: wordbookFrequent,
                mastered: wordbookFilter.masteredParam,
                page: nextPage
            )
            if reset {
                wordbook = items
            } else {
                let existingIds = Set(wordbook.map(\.id))
                wordbook.append(contentsOf: items.filter { !existingIds.contains($0.id) })
            }
            wordbookPage = nextPage
            wordbookCanLoadMore = items.count >= 50
            wordbookLoaded = true
        } catch {
            wordbookError = error.localizedDescription
        }
    }

    private func toggleMastered(_ entry: WordbookEntry) async {
        guard space.network.isOnline else {
            wordbookError = "当前离线，联网后才能更新单词本"
            return
        }
        let nextMastered = !entry.mastered
        do {
            _ = try await space.api.updateWordbook(id: entry.id, revision: entry.revision, mastered: nextMastered)
            wordbookNotice = nextMastered ? "已标记为掌握" : "已恢复为学习中"
            await loadWordbook(reset: true)
        } catch {
            wordbookError = error.localizedDescription
        }
    }

    private func removeWordbookEntry(_ entry: WordbookEntry) async {
        guard space.network.isOnline else {
            wordbookError = "当前离线，联网后才能删除单词本词条"
            return
        }
        do {
            _ = try await space.api.deleteWordbook(id: entry.id, revision: entry.revision)
            wordbook.removeAll { $0.id == entry.id }
            if result?.word?.id == entry.id, let current = result {
                result = LookupResult(answer: current.answer, word: nil, pending: false, ipa: current.ipa)
            }
            wordbookNotice = "已从单词本移除"
        } catch {
            wordbookError = error.localizedDescription
        }
    }
}
