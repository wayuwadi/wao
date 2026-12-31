import SwiftUI

/// 单手 393pt 纯净浅色「AI 查词间隔记忆闪卡复习」舞台（对齐 Web PR #453）。
struct VocabFlashcardReviewView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @EnvironmentObject private var space: Workspace
    @StateObject private var speaker = LookupSpeechPlayer()

    let owner: String
    let words: [WordbookEntry]
    let loading: Bool
    let onWordMastered: (WordbookEntry) -> Void
    let onStoreUpdated: () -> Void
    let onReloadPool: () -> Void

    @State private var mode: VocabReviewMode = .due
    @State private var storeSnapshot: [String: VocabReviewRecord] = [:]
    @State private var queue: [WordbookEntry] = []
    @State private var currentIndex = 0
    @State private var isFlipped = false
    @State private var submitting = false
    @State private var submitError: String?
    @State private var requeuedNotice = false
    @State private var sessionStarted = false

    @State private var reviewedIds: Set<String> = []
    @State private var masteredIds: Set<String> = []
    @State private var consolidateIds: Set<String> = []

    private static let canvasBg = Color(red: 248/255, green: 250/255, blue: 252/255) // #F8FAFC
    private static let cardBorder = Color(red: 226/255, green: 232/255, blue: 240/255) // #E2E8F0
    private static let primaryInk = Color(red: 15/255, green: 23/255, blue: 42/255) // #0F172A
    private static let secondaryInk = Color(red: 51/255, green: 65/255, blue: 85/255) // #334155
    private static let mutedInk = Color(red: 71/255, green: 85/255, blue: 105/255) // #475569

    private var poolSummary: VocabReviewQueueSummary {
        VocabReviewEngine.buildReviewQueue(words: words, store: storeSnapshot, mode: mode)
    }

    private var currentWord: WordbookEntry? {
        guard currentIndex >= 0, currentIndex < queue.count else { return nil }
        return queue[currentIndex]
    }

    private var isFinished: Bool {
        sessionStarted && !queue.isEmpty && currentIndex >= queue.count
    }

    private var currentStep: Int {
        queue.isEmpty ? 0 : min(currentIndex + 1, queue.count)
    }

    private var progressFraction: Double {
        guard !queue.isEmpty else { return 0 }
        if isFinished { return 1.0 }
        return Double(currentIndex) / Double(queue.count)
    }

    private var hardIntervalLabel: String {
        guard let word = currentWord else { return "1 天后" }
        return VocabReviewEngine.formatIntervalLabel(
            VocabReviewEngine.nextHardIntervalMs(previous: storeSnapshot[word.id])
        )
    }

    var body: some View {
        VStack(spacing: 0) {
            topBar
            if !queue.isEmpty {
                progressBar
            }

            Group {
                if loading && words.isEmpty {
                    loadingState
                } else if words.isEmpty {
                    emptyWordsState
                } else if queue.isEmpty && !isFinished {
                    allDoneOrMasteredState
                } else if isFinished {
                    summaryStage
                } else if let word = currentWord {
                    activeCardStage(word)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Self.canvasBg.ignoresSafeArea())
        .preferredColorScheme(.light)
        .onAppear {
            startSession(.due)
        }
        .onChange(of: words) { _, _ in
            if !sessionStarted && !loading {
                startSession(mode)
            }
        }
        .onDisappear {
            speaker.stop()
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("vocabFlashcardStage")
    }

    // MARK: - Top Bar & Progress

    private var topBar: some View {
        HStack(spacing: 10) {
            Button {
                speaker.stop()
                dismiss()
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "chevron.left")
                        .font(.subheadline.weight(.semibold))
                    Text("返回")
                        .font(.subheadline.weight(.medium))
                }
                .foregroundStyle(Self.primaryInk)
                .frame(minHeight: 36)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("flashcardCloseButton")

            Text(mode.badgeLabel)
                .font(.caption.weight(.semibold))
                .foregroundStyle(Color.wao)
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(Color.wao.opacity(0.11), in: Capsule())

            Spacer(minLength: 4)

            if requeuedNotice && !isFinished {
                Text("已加入末尾")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(Color(red: 180/255, green: 83/255, blue: 9/255))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(Color(red: 255/255, green: 251/255, blue: 235/255), in: Capsule())
                    .overlay(Capsule().strokeBorder(Color(red: 253/255, green: 230/255, blue: 138/255), lineWidth: 0.75))
            }

            if !queue.isEmpty {
                Text("\(isFinished ? queue.count : currentStep) / \(queue.count)")
                    .font(.subheadline.weight(.semibold).monospacedDigit())
                    .foregroundStyle(Self.mutedInk)
                    .accessibilityIdentifier("flashcardProgressCounter")
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 10)
        .padding(.bottom, 10)
    }

    private var activeStepFraction: Double {
        guard !queue.isEmpty else { return 0 }
        if isFinished { return 1.0 }
        return Double(currentStep) / Double(queue.count)
    }

    private var progressBar: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule()
                    .fill(Self.cardBorder)
                Capsule()
                    .fill(Color.wao.opacity(0.32))
                    .frame(width: max(0, proxy.size.width * activeStepFraction))
                    .animation(reduceMotion ? nil : .easeInOut(duration: 0.22), value: activeStepFraction)
                if progressFraction > 0 {
                    Capsule()
                        .fill(Color.wao)
                        .frame(width: max(0, proxy.size.width * progressFraction))
                        .animation(reduceMotion ? nil : .easeInOut(duration: 0.22), value: progressFraction)
                }
            }
        }
        .frame(height: 4)
        .padding(.horizontal, 16)
        .padding(.bottom, 14)
        .accessibilityHidden(true)
    }

    // MARK: - Active Flashcard Stage (Front / Flipped + Bottom Thumb Bar)

    private func activeCardStage(_ word: WordbookEntry) -> some View {
        let parsed = LookupDefinitionParser.parse(word.meaning)
        let canSpeak = LookupDefinitionParser.isShortEnglish(word.term) || parsed.ipa != nil

        return VStack(spacing: 16) {
            ZStack {
                if !isFlipped {
                    frontCard(word: word, parsed: parsed, canSpeak: canSpeak)
                        .transition(.opacity)
                } else {
                    backCard(word: word, parsed: parsed, canSpeak: canSpeak)
                        .transition(.opacity)
                }
            }
            .animation(reduceMotion ? .easeInOut(duration: 0.14) : .easeInOut(duration: 0.2), value: isFlipped)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .padding(.horizontal, 16)

            if let submitError {
                ErrorBanner(message: submitError)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .padding(.horizontal, 16)
            }

            bottomActionArea(isFlipped: isFlipped)
                .padding(.horizontal, 16)
                .padding(.bottom, 16)
        }
    }

    private func frontCard(
        word: WordbookEntry,
        parsed: ParsedLookupDefinition,
        canSpeak: Bool
    ) -> some View {
        VStack(spacing: 0) {
            HStack {
                Spacer()
                Text("查过 \(word.hits) 次")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(Self.mutedInk)
            }

            Spacer(minLength: 24)

            VStack(spacing: 14) {
                Text(word.term)
                    .font(.system(size: 34, weight: .bold))
                    .foregroundStyle(Self.primaryInk)
                    .multilineTextAlignment(.center)
                    .lineLimit(3)
                    .minimumScaleFactor(0.72)
                    .accessibilityIdentifier("flashcardHeadword")

                if let ipa = parsed.ipa {
                    Text(ipa)
                        .font(.system(size: 16, weight: .regular, design: .monospaced))
                        .foregroundStyle(Self.mutedInk)
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
                        .accessibilityIdentifier("flashcardIpa")
                }

                if canSpeak {
                    Button {
                        speaker.toggleSpeak(word.term, language: "en-US")
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: speaker.isSpeaking ? "stop.circle.fill" : "speaker.wave.2.fill")
                                .font(.subheadline.weight(.semibold))
                            Text(speaker.isSpeaking ? "停止" : "发音")
                                .font(.subheadline.weight(.semibold))
                        }
                        .foregroundStyle(Color.wao)
                        .padding(.horizontal, 16)
                        .frame(minHeight: 40)
                        .background(Color.wao.opacity(0.10), in: Capsule())
                        .overlay(Capsule().strokeBorder(Color.wao.opacity(0.24), lineWidth: 0.85))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("朗读 \(word.term)")
                    .accessibilityIdentifier("flashcardSpeakButton")
                }
            }
            .padding(.horizontal, 12)

            Spacer(minLength: 24)
        }
        .padding(22)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.white, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(Self.cardBorder, lineWidth: 1)
        )
        .contentShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .onTapGesture {
            flipCard()
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("flashcardFrontCard")
    }

    private func backCard(
        word: WordbookEntry,
        parsed: ParsedLookupDefinition,
        canSpeak: Bool
    ) -> some View {
        let exampleLines = parsed.example
            .components(separatedBy: .newlines)
            .map(\.trimmed)
            .filter { !$0.isEmpty }

        return VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .center, spacing: 8) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(word.term)
                        .font(.title2.weight(.bold))
                        .foregroundStyle(Self.primaryInk)
                        .lineLimit(2)
                        .minimumScaleFactor(0.8)
                    if let ipa = parsed.ipa {
                        Text(ipa)
                            .font(.system(size: 13, weight: .regular, design: .monospaced))
                            .foregroundStyle(Self.mutedInk)
                            .lineLimit(1)
                    }
                }
                Spacer(minLength: 6)

                if canSpeak {
                    Button {
                        speaker.toggleSpeak(word.term, language: "en-US")
                    } label: {
                        Image(systemName: speaker.isSpeaking ? "stop.circle.fill" : "speaker.wave.2.fill")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Color.wao)
                            .frame(width: 36, height: 36)
                            .background(Color.wao.opacity(0.10), in: Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("朗读 \(word.term)")
                    .accessibilityIdentifier("flashcardBackSpeakButton")
                }

                Button {
                    flipCard()
                } label: {
                    Text("翻回")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Self.mutedInk)
                        .padding(.horizontal, 10)
                        .frame(minHeight: 32)
                        .background(Self.canvasBg, in: Capsule())
                        .overlay(Capsule().strokeBorder(Self.cardBorder, lineWidth: 0.75))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("flashcardFlipBackButton")
            }

            Rectangle()
                .fill(Self.cardBorder)
                .frame(height: 0.75)

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 14) {
                    if parsed.hasStructuredFields {
                        if !parsed.meaning.isEmpty || parsed.partOfSpeech != nil {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                if let pos = parsed.partOfSpeech {
                                    Text(pos)
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(Color.wao)
                                        .padding(.horizontal, 7)
                                        .padding(.vertical, 2.5)
                                        .background(Color.wao.opacity(0.12), in: Capsule())
                                }
                                Text(verbatim: parsed.meaning)
                                    .font(.headline.weight(.semibold))
                                    .foregroundStyle(Self.primaryInk)
                                    .lineSpacing(4)
                            }
                        }

                        if !parsed.explain.isEmpty {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("释义")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(Self.mutedInk)
                                Text(verbatim: parsed.explain)
                                    .font(.body)
                                    .foregroundStyle(Self.secondaryInk)
                                    .lineSpacing(5)
                            }
                        }

                        if !exampleLines.isEmpty {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("例句与搭配")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(Self.mutedInk)
                                VStack(alignment: .leading, spacing: 6) {
                                    ForEach(Array(exampleLines.enumerated()), id: \.offset) { _, line in
                                        Text(verbatim: line)
                                            .font(.subheadline)
                                            .foregroundStyle(Self.secondaryInk)
                                            .lineSpacing(4)
                                    }
                                }
                                .padding(.leading, 12)
                                .overlay(alignment: .leading) {
                                    Capsule()
                                        .fill(Color.wao.opacity(0.45))
                                        .frame(width: 3)
                                }
                            }
                        }
                    } else {
                        Text(verbatim: word.meaning)
                            .font(.body)
                            .foregroundStyle(Self.primaryInk)
                            .lineSpacing(5)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 2)
            }
        }
        .padding(22)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Color.white, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(Self.cardBorder, lineWidth: 1)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("flashcardBackCard")
    }

    @ViewBuilder
    private func bottomActionArea(isFlipped: Bool) -> some View {
        if !isFlipped {
            Button {
                flipCard()
            } label: {
                Text("查看释义")
                    .font(.headline.weight(.semibold))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 54)
                    .background(Color.wao, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("flashcardFlipButton")
        } else {
            HStack(spacing: 10) {
                ratingButton(
                    title: "不认识",
                    subtitle: "10 分钟",
                    foreground: Color(red: 185/255, green: 28/255, blue: 28/255),
                    subtitleForeground: Color(red: 153/255, green: 27/255, blue: 27/255),
                    background: Color(red: 254/255, green: 242/255, blue: 242/255),
                    border: Color(red: 254/255, green: 202/255, blue: 202/255),
                    id: "flashcardRateAgain"
                ) {
                    Task { await rateCurrent(.again) }
                }

                ratingButton(
                    title: "模糊",
                    subtitle: hardIntervalLabel,
                    foreground: Color(red: 146/255, green: 64/255, blue: 14/255),
                    subtitleForeground: Color(red: 146/255, green: 64/255, blue: 14/255),
                    background: Color(red: 255/255, green: 251/255, blue: 235/255),
                    border: Color(red: 253/255, green: 230/255, blue: 138/255),
                    id: "flashcardRateHard"
                ) {
                    Task { await rateCurrent(.hard) }
                }

                ratingButton(
                    title: submitting ? "同步中…" : "已掌握",
                    subtitle: "移出队列",
                    foreground: Color(red: 21/255, green: 128/255, blue: 61/255),
                    subtitleForeground: Color(red: 22/255, green: 101/255, blue: 52/255),
                    background: Color(red: 240/255, green: 253/255, blue: 244/255),
                    border: Color(red: 187/255, green: 247/255, blue: 208/255),
                    id: "flashcardRateMastered"
                ) {
                    Task { await rateCurrent(.mastered) }
                }
            }
        }
    }

    private func ratingButton(
        title: String,
        subtitle: String,
        foreground: Color,
        subtitleForeground: Color,
        background: Color,
        border: Color,
        id: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            VStack(spacing: 3) {
                Text(title)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(foreground)
                    .lineLimit(1)
                Text(subtitle)
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(subtitleForeground)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity)
            .frame(height: 60)
            .background(background, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(border, lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
        .disabled(submitting)
        .accessibilityIdentifier(id)
    }

    // MARK: - Summary & Empty States

    private var summaryStage: some View {
        VStack(spacing: 22) {
            Spacer(minLength: 12)

            VStack(spacing: 18) {
                Image(systemName: "checkmark.seal.fill")
                    .font(.system(size: 42))
                    .foregroundStyle(Color(red: 21/255, green: 128/255, blue: 61/255))

                Text("本轮复习完成")
                    .font(.title2.weight(.bold))
                    .foregroundStyle(Self.primaryInk)

                HStack(spacing: 12) {
                    summaryStat(value: reviewedIds.count, label: "本轮复习", tint: Self.primaryInk)
                    summaryStat(value: masteredIds.count, label: "已掌握", tint: Color(red: 21/255, green: 128/255, blue: 61/255))
                    summaryStat(value: consolidateIds.count, label: "待巩固", tint: Color(red: 180/255, green: 83/255, blue: 9/255))
                }
            }
            .padding(24)
            .frame(maxWidth: .infinity)
            .background(Color.white, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .strokeBorder(Self.cardBorder, lineWidth: 1)
            )
            .padding(.horizontal, 16)

            VStack(spacing: 10) {
                Button {
                    restartRound()
                } label: {
                    Text("再刷一组")
                        .font(.headline.weight(.semibold))
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .frame(height: 52)
                        .background(Color.wao, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("flashcardRestartButton")

                if mode != .mastered && poolSummary.masteredCount > 0 {
                    Button {
                        startSession(.mastered)
                    } label: {
                        Text("随机重温已掌握（\(poolSummary.masteredCount)）")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Color.wao)
                            .frame(maxWidth: .infinity)
                            .frame(height: 48)
                            .background(Color.white, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 14, style: .continuous)
                                    .strokeBorder(Self.cardBorder, lineWidth: 1)
                            )
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("flashcardRevisitMasteredButton")
                }

                Button("返回生词本") {
                    dismiss()
                }
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Self.mutedInk)
                .frame(height: 44)
            }
            .padding(.horizontal, 16)

            Spacer(minLength: 16)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("flashcardSummaryCard")
    }

    private func summaryStat(value: Int, label: String, tint: Color) -> some View {
        VStack(spacing: 4) {
            Text("\(value)")
                .font(.title2.weight(.bold).monospacedDigit())
                .foregroundStyle(tint)
            Text(label)
                .font(.caption)
                .foregroundStyle(Self.mutedInk)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 12)
        .background(Self.canvasBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private var loadingState: some View {
        VStack(spacing: 12) {
            ProgressView()
            Text("正在准备闪卡词库…")
                .font(.subheadline)
                .foregroundStyle(Self.mutedInk)
        }
    }

    private var emptyWordsState: some View {
        VStack(spacing: 16) {
            Image(systemName: "rectangle.on.rectangle.angled")
                .font(.system(size: 36))
                .foregroundStyle(Color.wao)
            Text("暂无可复习生词")
                .font(.headline)
                .foregroundStyle(Self.primaryInk)
            Button("返回生词本") { dismiss() }
                .buttonStyle(.borderedProminent)
                .tint(Color.wao)
        }
        .padding(28)
        .frame(maxWidth: .infinity)
        .background(Color.white, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(Self.cardBorder, lineWidth: 1))
        .padding(.horizontal, 16)
    }

    private var allDoneOrMasteredState: some View {
        let allMastered = poolSummary.learningCount == 0
        return VStack(spacing: 18) {
            Image(systemName: allMastered ? "checkmark.circle.fill" : "clock.badge.checkmark")
                .font(.system(size: 38))
                .foregroundStyle(allMastered ? Color(red: 21/255, green: 128/255, blue: 61/255) : Color.wao)

            Text(allMastered ? "全部生词已掌握" : "待复习已全部完成")
                .font(.title3.weight(.bold))
                .foregroundStyle(Self.primaryInk)

            VStack(spacing: 10) {
                if poolSummary.learningCount > 0 {
                    Button {
                        startSession(.learning)
                    } label: {
                        Text("提前复习学习中（\(poolSummary.learningCount)）")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.white)
                            .frame(maxWidth: .infinity)
                            .frame(height: 48)
                            .background(Color.wao, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("flashcardEarlyLearningButton")
                }

                if poolSummary.masteredCount > 0 {
                    Button {
                        startSession(.mastered)
                    } label: {
                        Text("随机重温已掌握（\(poolSummary.masteredCount)）")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(allMastered ? .white : Color.wao)
                            .frame(maxWidth: .infinity)
                            .frame(height: 48)
                            .background(
                                allMastered ? Color.wao : Self.canvasBg,
                                in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .strokeBorder(allMastered ? Color.clear : Self.cardBorder, lineWidth: 1)
                            )
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("flashcardRevisitMasteredButton")
                }

                Button("返回生词本") { dismiss() }
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Self.mutedInk)
                    .frame(height: 40)
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(Color.white, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(Self.cardBorder, lineWidth: 1))
        .padding(.horizontal, 16)
    }

    // MARK: - Session Actions

    private func startSession(_ nextMode: VocabReviewMode) {
        mode = nextMode
        storeSnapshot = VocabReviewEngine.readStore(owner: owner)
        let summary = VocabReviewEngine.buildReviewQueue(words: words, store: storeSnapshot, mode: nextMode)
        queue = summary.queue
        currentIndex = 0
        isFlipped = false
        submitError = nil
        requeuedNotice = false
        reviewedIds = []
        masteredIds = []
        consolidateIds = []
        sessionStarted = !summary.queue.isEmpty
        speaker.stop()
    }

    private func flipCard() {
        guard currentWord != nil, !isFinished, !submitting else { return }
        isFlipped.toggle()
        submitError = nil
    }

    private func rateCurrent(_ rating: VocabReviewRating) async {
        guard let word = currentWord, !submitting, !isFinished else { return }
        submitting = true
        submitError = nil
        speaker.stop()
        defer { submitting = false }

        do {
            let outcome = try await VocabReviewEngine.submitRating(
                owner: owner,
                word: word,
                rating: rating,
                syncMastered: { target in
                    guard space.network.isOnline else {
                        throw APIError.server("当前离线，联网后才能同步「已掌握」状态")
                    }
                    _ = try await space.api.updateWordbook(
                        id: target.id,
                        revision: target.revision,
                        mastered: true
                    )
                }
            )
            storeSnapshot[word.id] = outcome.record
            onStoreUpdated()

            reviewedIds.insert(word.id)
            if rating == .mastered {
                masteredIds.insert(word.id)
                consolidateIds.remove(word.id)
                if !word.mastered {
                    onWordMastered(outcome.syncedWord)
                }
            } else if !masteredIds.contains(word.id) {
                consolidateIds.insert(word.id)
            }

            let progressed = VocabReviewEngine.applySessionRating(
                queue: queue,
                currentIndex: currentIndex,
                rating: rating
            )
            queue = progressed.nextQueue
            currentIndex = progressed.nextIndex
            requeuedNotice = progressed.requeued
            isFlipped = false
        } catch {
            submitError = error.localizedDescription
        }
    }

    private func restartRound() {
        onReloadPool()
        storeSnapshot = VocabReviewEngine.readStore(owner: owner)
        let summary = VocabReviewEngine.buildReviewQueue(words: words, store: storeSnapshot, mode: .due)
        if mode == .due && !summary.queue.isEmpty {
            startSession(.due)
        } else if mode == .mastered && summary.masteredCount > 0 {
            startSession(.mastered)
        } else if summary.dueCount > 0 {
            startSession(.due)
        } else if summary.learningCount > 0 {
            startSession(.learning)
        } else if summary.masteredCount > 0 {
            startSession(.mastered)
        } else {
            startSession(.due)
        }
    }
}
