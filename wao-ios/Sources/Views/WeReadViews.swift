import SwiftUI

// MARK: - Editorial Light Palette (All text colors >= 4.5:1 on light surfaces; zero #8F959E)

enum WeReadPalette {
    static let background = Color(red: 245/255, green: 246/255, blue: 248/255)    // #F5F6F8
    static let card = Color.white
    static let cardBorder = Color(red: 226/255, green: 230/255, blue: 237/255)    // #E2E6ED
    static let divider = Color(red: 234/255, green: 237/255, blue: 241/255)       // #EAEDF1
    static let ink = Color(red: 31/255, green: 35/255, blue: 41/255)              // #1F2329
    static let secondaryInk = Color(red: 82/255, green: 92/255, blue: 105/255)    // #525C69
    static let mutedInk = Color(red: 93/255, green: 104/255, blue: 119/255)       // #5D6877 (>= 5.0:1)

    static let accent = Color(red: 29/255, green: 95/255, blue: 167/255)          // #1D5FA7
    static let accentSoft = Color(red: 239/255, green: 245/255, blue: 253/255)    // #EFF5FD
    static let accentBorder = Color(red: 199/255, green: 219/255, blue: 247/255)  // #C7DBF7

    static let paperFill = Color(red: 252/255, green: 249/255, blue: 242/255)     // #FCF9F2
    static let paperBorder = Color(red: 230/255, green: 221/255, blue: 204/255)   // #E6DDCC
    static let quoteBar = Color(red: 180/255, green: 123/255, blue: 43/255)       // #B47B2B

    static let barTrack = Color(red: 232/255, green: 236/255, blue: 242/255)      // #E8ECF2
    static let barFill = Color(red: 67/255, green: 88/255, blue: 214/255)         // #4358D6 (WAO indigo)
    static let barMutedFill = Color(red: 164/255, green: 178/255, blue: 232/255)

    static let upText = Color(red: 22/255, green: 101/255, blue: 52/255)          // #166534
    static let upFill = Color(red: 240/255, green: 253/255, blue: 244/255)        // #F0FDF4
    static let upBorder = Color(red: 187/255, green: 247/255, blue: 208/255)      // #BBF7D0

    static let downText = Color(red: 159/255, green: 18/255, blue: 57/255)        // #9F1239
    static let downFill = Color(red: 255/255, green: 241/255, blue: 242/255)      // #FFF1F2
    static let downBorder = Color(red: 254/255, green: 205/255, blue: 211/255)    // #FECDD3

    static let secretText = Color(red: 146/255, green: 64/255, blue: 14/255)      // #92400E
    static let secretFill = Color(red: 254/255, green: 243/255, blue: 199/255)    // #FEF3C7
    static let secretBorder = Color(red: 245/255, green: 196/255, blue: 104/255)  // #F5C468

    static let chipFill = Color(red: 243/255, green: 245/255, blue: 248/255)      // #F3F5F8
    static let ttsHighlightFill = Color(red: 243/255, green: 245/255, blue: 255/255) // #F3F5FF
    static let ttsHighlightBorder = Color(red: 199/255, green: 210/255, blue: 254/255) // #C7D2FE
}

// MARK: - 1. Settings View (SecureField Only, Zero Local API Key Persistence)

struct WeReadSettingsView: View {
    @EnvironmentObject private var space: Workspace
    @State private var apiKeyInput = ""
    @State private var busy = false
    @State private var togglingShare = false
    @State private var confirmUnbind = false
    @State private var notice: String?
    @State private var errorMessage: String?

    private var binding: WeReadBindingStatus? { space.weReadBinding }
    private var isBound: Bool { binding?.bound == true }

    var body: some View {
        Form {
            if isBound, let binding {
                Section {
                    HStack(spacing: 12) {
                        ZStack {
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(WeReadPalette.accentSoft)
                            Image(systemName: "book.closed.fill")
                                .font(.body.weight(.semibold))
                                .foregroundStyle(WeReadPalette.accent)
                        }
                        .frame(width: 38, height: 38)

                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 6) {
                                Text("微信读书")
                                    .font(.headline)
                                    .foregroundStyle(WeReadPalette.ink)
                                Text("已连接")
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(WeReadPalette.upText)
                                    .padding(.horizontal, 7)
                                    .padding(.vertical, 2)
                                    .background(WeReadPalette.upFill, in: Capsule())
                                    .overlay(Capsule().strokeBorder(WeReadPalette.upBorder, lineWidth: 0.75))
                            }
                            if let hint = binding.keyHint?.trimmed, !hint.isEmpty {
                                Text("密钥：\(hint)")
                                    .font(.caption.monospaced())
                                    .foregroundStyle(WeReadPalette.mutedInk)
                                    .accessibilityIdentifier("wereadKeyHint")
                            }
                            if let synced = WeReadPresentation.formatTimestamp(binding.lastSyncedAt) {
                                Text("最近同步：\(synced)")
                                    .font(.caption.monospacedDigit())
                                    .foregroundStyle(WeReadPalette.mutedInk)
                            }
                        }
                    }
                    .padding(.vertical, 2)
                }

                Section {
                    Toggle(isOn: Binding(
                        get: { binding.shareReadingEnabled },
                        set: { next in Task { await updateShareSetting(next) } }
                    )) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("向私聊共享最近在读")
                                .foregroundStyle(WeReadPalette.ink)
                            Text("仅展示公开阅读且近 7 天活跃的书目，私密书自动隐藏")
                                .font(.caption)
                                .foregroundStyle(WeReadPalette.mutedInk)
                        }
                    }
                    .disabled(togglingShare || busy || !space.network.isOnline)
                    .accessibilityIdentifier("wereadShareToggle")
                } header: {
                    Text("双人伴随")
                }

                Section {
                    SecureField("输入新的微信读书 API Key", text: $apiKeyInput)
                        .textContentType(.password)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .disabled(busy || !space.network.isOnline)
                        .accessibilityIdentifier("wereadApiKeyField")

                    Button {
                        Task { await submitBind(shareDefault: binding.shareReadingEnabled) }
                    } label: {
                        HStack {
                            Text("更新绑定")
                            Spacer()
                            if busy { ProgressView() }
                        }
                    }
                    .disabled(apiKeyInput.trimmed.isEmpty || busy || !space.network.isOnline)
                    .accessibilityIdentifier("wereadBindSubmit")
                } header: {
                    Text("更换密钥")
                } footer: {
                    Text("密钥仅经 HTTPS 加密提交至服务端保存，不在本机缓存、不写入日志，提交后输入框会立即清空。")
                        .foregroundStyle(WeReadPalette.mutedInk)
                }

                Section {
                    Button(role: .destructive) {
                        confirmUnbind = true
                    } label: {
                        HStack {
                            Text("解除微信读书绑定")
                            Spacer()
                            if busy { ProgressView() }
                        }
                    }
                    .disabled(busy || !space.network.isOnline)
                    .accessibilityIdentifier("wereadUnbindButton")
                }
            } else {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("连接微信读书")
                            .font(.headline)
                            .foregroundStyle(WeReadPalette.ink)
                        Text("连接后可在「小记」页顶进入原生阅读书房、查看划线与想法、把 WAO 小记送到微信读书，并在私聊与对方分享读书金句卡。")
                            .font(.footnote)
                            .foregroundStyle(WeReadPalette.secondaryInk)
                            .lineSpacing(3)
                    }
                    .padding(.vertical, 2)

                    SecureField("粘贴微信读书 API Key（wrk-...）", text: $apiKeyInput)
                        .textContentType(.password)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .disabled(busy || !space.network.isOnline)
                        .accessibilityIdentifier("wereadApiKeyField")

                    Button {
                        Task { await submitBind(shareDefault: true) }
                    } label: {
                        HStack {
                            Spacer()
                            if busy {
                                ProgressView().tint(.white)
                            } else {
                                Text("连接微信读书")
                                    .fontWeight(.semibold)
                            }
                            Spacer()
                        }
                    }
                    .listRowBackground(
                        (apiKeyInput.trimmed.isEmpty || busy || !space.network.isOnline)
                            ? WeReadPalette.barMutedFill
                            : Color.wao
                    )
                    .foregroundStyle(.white)
                    .disabled(apiKeyInput.trimmed.isEmpty || busy || !space.network.isOnline)
                    .accessibilityIdentifier("wereadBindSubmit")
                } footer: {
                    Text("首次绑定默认开启「向私聊共享最近在读」，私密阅读书籍始终自动屏蔽。API Key 提交后立即清空输入态，不在本机明文存储。")
                        .foregroundStyle(WeReadPalette.mutedInk)
                }
            }

            if let errorMessage {
                Section {
                    Text(errorMessage)
                        .font(.footnote)
                        .foregroundStyle(WeReadPalette.downText)
                }
            }
            if let notice {
                Section {
                    Label(notice, systemImage: "checkmark.circle.fill")
                        .font(.footnote)
                        .foregroundStyle(WeReadPalette.upText)
                }
            }
        }
        .navigationTitle("微信读书")
        .navigationBarTitleDisplayMode(.inline)
        .preferredColorScheme(.light)
        .task {
            await space.refreshWeReadBinding()
        }
        .onDisappear {
            apiKeyInput = ""
        }
        .confirmationDialog("解除微信读书绑定？", isPresented: $confirmUnbind, titleVisibility: .visible) {
            Button("确认解除", role: .destructive) {
                Task { await performUnbind() }
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text("解除后将停止同步阅读书房数据，已收藏到小记的书摘与聊天金句卡不受影响。")
        }
    }

    private func submitBind(shareDefault: Bool) async {
        let candidate = apiKeyInput.trimmed
        // Immediately wipe input state before awaiting network I/O.
        apiKeyInput = ""
        guard !candidate.isEmpty, !busy else { return }
        busy = true
        notice = nil
        errorMessage = nil
        defer { busy = false }
        do {
            let status = try await space.bindWeRead(apiKey: candidate, shareReadingEnabled: shareDefault)
            notice = status.bound ? "已连接微信读书" : "绑定状态已更新"
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func updateShareSetting(_ enabled: Bool) async {
        guard !togglingShare else { return }
        togglingShare = true
        notice = nil
        errorMessage = nil
        defer { togglingShare = false }
        do {
            _ = try await space.setWeReadShareReadingEnabled(enabled)
            notice = enabled ? "已开启向私聊共享最近在读" : "已关闭向私聊共享最近在读"
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func performUnbind() async {
        guard !busy else { return }
        busy = true
        notice = nil
        errorMessage = nil
        apiKeyInput = ""
        defer { busy = false }
        do {
            try await space.unbindWeRead()
            notice = "已解除微信读书绑定"
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

// MARK: - 2. Notes Header Breathing Bar (Shown Only When Bound)

struct WeReadBreathingBar: View {
    let overview: WeReadOverview?
    let onOpenStudy: () -> Void
    @AppStorage("weReadBreathingBarCollapsed") private var collapsed = false

    var body: some View {
        if collapsed {
            HStack(spacing: 8) {
                Button {
                    withAnimation(.easeInOut(duration: 0.2)) { collapsed = false }
                } label: {
                    HStack(spacing: 5) {
                        Text("📖")
                            .font(.caption)
                        Text("微信读书")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(WeReadPalette.ink)
                        Image(systemName: "chevron.down")
                            .font(.system(size: 9, weight: .semibold))
                            .foregroundStyle(WeReadPalette.mutedInk)
                    }
                    .padding(.horizontal, 12)
                    .frame(minHeight: 34)
                    .background(WeReadPalette.card, in: Capsule())
                    .overlay(Capsule().strokeBorder(WeReadPalette.cardBorder, lineWidth: 0.8))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("wereadBreathingToggle")

                Spacer(minLength: 0)

                Button(action: onOpenStudy) {
                    Text("进入书房")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(WeReadPalette.accent)
                        .padding(.horizontal, 11)
                        .frame(minHeight: 34)
                        .background(WeReadPalette.accentSoft, in: Capsule())
                        .overlay(Capsule().strokeBorder(WeReadPalette.accentBorder, lineWidth: 0.8))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("wereadBreathingBar")
            }
        } else {
            HStack(spacing: 6) {
                Button(action: onOpenStudy) {
                    HStack(spacing: 8) {
                        Text("📖")
                            .font(.callout)
                            .frame(width: 30, height: 30)
                            .background(WeReadPalette.paperFill, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .strokeBorder(WeReadPalette.paperBorder, lineWidth: 0.75)
                            )

                        VStack(alignment: .leading, spacing: 2) {
                            Text(WeReadPresentation.breathingBarTitle(overview: overview))
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(WeReadPalette.ink)
                                .lineLimit(1)
                                .minimumScaleFactor(0.9)
                                .truncationMode(.tail)

                            Text(sublineText)
                                .font(.caption.monospacedDigit())
                                .foregroundStyle(WeReadPalette.mutedInk)
                                .lineLimit(1)
                        }

                        Spacer(minLength: 2)

                        Image(systemName: "chevron.right")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(WeReadPalette.mutedInk)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("wereadBreathingBar")

                Button {
                    withAnimation(.easeInOut(duration: 0.2)) { collapsed = true }
                } label: {
                    Image(systemName: "chevron.up")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(WeReadPalette.mutedInk)
                        .frame(width: 24, height: 34)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("折叠阅读呼吸条")
                .accessibilityIdentifier("wereadBreathingToggle")
            }
            .padding(.leading, 10)
            .padding(.trailing, 8)
            .padding(.vertical, 9)
            .background(WeReadPalette.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(WeReadPalette.cardBorder, lineWidth: 0.9)
            )
        }
    }

    private var sublineText: String {
        guard let overview else { return "轻点查看阅读统计、书架与章节笔记" }
        var parts: [String] = []
        if overview.weeklyActiveDays > 0 {
            parts.append("本周活跃 \(overview.weeklyActiveDays) 天")
        }
        if overview.streakDays > 0 {
            parts.append("连续阅读 \(overview.streakDays) 天")
        }
        if parts.isEmpty {
            parts.append("共 \(overview.shelfTotalCount) 项书架内容")
        }
        return parts.joined(separator: " · ")
    }
}

// MARK: - 3. Native Study Overview ("阅读书房")

struct WeReadStudyView: View {
    @EnvironmentObject private var space: Workspace
    @State private var loading = false
    @State private var errorMessage: String?
    @State private var shelfFilter: WeReadShelfFilter = .all

    private var overview: WeReadOverview? { space.weReadOverview }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                if let errorMessage {
                    WeReadInlineBanner(message: errorMessage, tone: .error)
                }

                if let overview {
                    if overview.stale || (overview.error?.trimmed.isEmpty == false) {
                        let msg = overview.error?.trimmed.isEmpty == false
                            ? "当前展示缓存数据：\(overview.error!.trimmed)"
                            : "当前展示最近缓存数据，下拉可实时刷新。"
                        WeReadInlineBanner(message: msg, tone: .warning)
                    }

                    weeklySummaryCard(overview)
                    shelfSummaryCard(overview)
                    booksSection(overview)
                } else if loading {
                    VStack(spacing: 12) {
                        ProgressView()
                        Text("正在同步微信读书书房…")
                            .font(.subheadline)
                            .foregroundStyle(WeReadPalette.mutedInk)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 60)
                } else {
                    ContentUnavailableView {
                        Label("暂未读取到阅读数据", systemImage: "book.closed")
                    } description: {
                        Text("请下拉刷新或检查网络后重试。")
                    } actions: {
                        Button("立即刷新") {
                            Task { await load(refresh: true) }
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(Color.wao)
                    }
                    .padding(.top, 36)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 14)
        }
        .background(WeReadPalette.background)
        .navigationTitle("阅读书房")
        .navigationBarTitleDisplayMode(.inline)
        .preferredColorScheme(.light)
        .refreshable {
            await load(refresh: true)
        }
        .task {
            if overview == nil {
                await load(refresh: false)
            }
        }
    }

    private func weeklySummaryCard(_ overview: WeReadOverview) -> some View {
        let compare = WeReadPresentation.formatCompareDelta(seconds: overview.weeklyCompareSec)
        let maxDuration = max(overview.dailyBars.map(\.durationSec).max() ?? 0, 1)

        return VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .top, spacing: 10) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("本周阅读")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(WeReadPalette.mutedInk)
                    Text(WeReadPresentation.formatDetailedDuration(seconds: overview.weeklyDurationSec))
                        .font(.title2.bold().monospacedDigit())
                        .foregroundStyle(WeReadPalette.ink)
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
                }

                Spacer(minLength: 6)

                if let compare {
                    comparePill(compare.text, direction: compare.direction)
                }
            }

            HStack(spacing: 16) {
                Label("活跃 \(overview.weeklyActiveDays) 天", systemImage: "calendar")
                    .font(.caption.weight(.medium).monospacedDigit())
                    .foregroundStyle(WeReadPalette.secondaryInk)
                Label("连续 \(overview.streakDays) 天", systemImage: "flame")
                    .font(.caption.weight(.medium).monospacedDigit())
                    .foregroundStyle(WeReadPalette.secondaryInk)
            }

            if !overview.dailyBars.isEmpty {
                VStack(spacing: 8) {
                    HStack(alignment: .bottom, spacing: 8) {
                        ForEach(overview.dailyBars) { bar in
                            let ratio = bar.durationSec > 0
                                ? max(0.14, Double(bar.durationSec) / Double(maxDuration))
                                : 0.06
                            let isPeak = bar.durationSec == maxDuration && maxDuration > 0
                            VStack(spacing: 5) {
                                ZStack(alignment: .bottom) {
                                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                                        .fill(WeReadPalette.barTrack)
                                        .frame(height: 68)
                                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                                        .fill(
                                            bar.durationSec == 0
                                                ? WeReadPalette.barTrack
                                                : (isPeak ? WeReadPalette.barFill : WeReadPalette.barMutedFill)
                                        )
                                        .frame(height: 68 * ratio)
                                }
                                Text(bar.label)
                                    .font(.caption2.weight(isPeak ? .semibold : .regular))
                                    .foregroundStyle(isPeak ? WeReadPalette.ink : WeReadPalette.mutedInk)
                                    .lineLimit(1)
                            }
                            .frame(maxWidth: .infinity)
                        }
                    }
                    HStack {
                        Text("7 日阅读节奏")
                            .font(.caption2)
                            .foregroundStyle(WeReadPalette.mutedInk)
                        Spacer()
                        Text("峰值 \(WeReadPresentation.formatCompactDuration(seconds: maxDuration == 1 && overview.dailyBars.allSatisfy { $0.durationSec == 0 } ? 0 : maxDuration))")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(WeReadPalette.mutedInk)
                    }
                }
                .padding(.top, 2)
            }
        }
        .padding(16)
        .background(WeReadPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(WeReadPalette.cardBorder, lineWidth: 0.9)
        )
    }

    private func comparePill(_ text: String, direction: WeReadPresentation.CompareDirection) -> some View {
        let fg: Color
        let bg: Color
        let border: Color
        let icon: String
        switch direction {
        case .up:
            fg = WeReadPalette.upText
            bg = WeReadPalette.upFill
            border = WeReadPalette.upBorder
            icon = "arrow.up.right"
        case .down:
            fg = WeReadPalette.downText
            bg = WeReadPalette.downFill
            border = WeReadPalette.downBorder
            icon = "arrow.down.right"
        case .flat:
            fg = WeReadPalette.secondaryInk
            bg = WeReadPalette.chipFill
            border = WeReadPalette.cardBorder
            icon = "minus"
        }
        return HStack(spacing: 3) {
            Image(systemName: icon)
                .font(.caption2.weight(.semibold))
            Text(text)
                .font(.caption2.weight(.semibold).monospacedDigit())
                .lineLimit(1)
        }
        .foregroundStyle(fg)
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(bg, in: Capsule())
        .overlay(Capsule().strokeBorder(border, lineWidth: 0.75))
        .fixedSize()
    }

    private func shelfSummaryCard(_ overview: WeReadOverview) -> some View {
        let composition = WeReadPresentation.shelfCompositionItems(overview: overview)
        return VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                Text("我的书架")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(WeReadPalette.ink)
                Spacer()
                Text(WeReadPresentation.shelfTotalLabel(overview: overview))
                    .font(.subheadline.weight(.semibold).monospacedDigit())
                    .foregroundStyle(WeReadPalette.accent)
                    .accessibilityIdentifier("wereadShelfTotal")
            }

            HStack(spacing: 10) {
                ForEach(composition, id: \.label) { entry in
                    VStack(spacing: 3) {
                        Text("\(entry.count)")
                            .font(.headline.monospacedDigit())
                            .foregroundStyle(WeReadPalette.ink)
                        Text(entry.label)
                            .font(.caption)
                            .foregroundStyle(WeReadPalette.mutedInk)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 10)
                    .background(WeReadPalette.chipFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
            }
        }
        .padding(16)
        .background(WeReadPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(WeReadPalette.cardBorder, lineWidth: 0.9)
        )
    }

    private func booksSection(_ overview: WeReadOverview) -> some View {
        let books = WeReadPresentation.filteredBooks(for: shelfFilter, overview: overview)
        let albums = WeReadPresentation.filteredAlbums(for: shelfFilter, overview: overview)
        let isEmpty = books.isEmpty && albums.isEmpty

        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("书架与阅读进度")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(WeReadPalette.secondaryInk)
                Spacer()
                Text(shelfFilter == .album ? "已同步有声书" : "点按查看章节笔记")
                    .font(.caption)
                    .foregroundStyle(WeReadPalette.mutedInk)
            }
            .padding(.horizontal, 4)

            shelfFilterBar(overview)

            if isEmpty {
                VStack(spacing: 10) {
                    Image(systemName: shelfFilter == .album ? "headphones" : "books.vertical")
                        .font(.title3)
                        .foregroundStyle(WeReadPalette.mutedInk)
                    Text("「\(shelfFilter.label)」分类下暂无内容")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(WeReadPalette.secondaryInk)
                    if shelfFilter != .all {
                        Button("查看全部") {
                            withAnimation(.easeInOut(duration: 0.18)) {
                                shelfFilter = .all
                            }
                        }
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(WeReadPalette.barFill)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .background(WeReadPalette.ttsHighlightFill, in: Capsule())
                        .overlay(Capsule().strokeBorder(WeReadPalette.ttsHighlightBorder, lineWidth: 0.8))
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("wereadFilterReset")
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 26)
                .background(WeReadPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .strokeBorder(WeReadPalette.cardBorder, lineWidth: 0.9)
                )
                .accessibilityIdentifier("wereadFilterEmptyState")
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(books.enumerated()), id: \.element.id) { index, book in
                        NavigationLink {
                            WeReadBookNotesView(book: book)
                        } label: {
                            WeReadBookRow(book: book)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("wereadBook-\(book.bookId)")

                        if index < books.count - 1 || !albums.isEmpty {
                            Divider()
                                .overlay(WeReadPalette.divider)
                                .padding(.leading, 72)
                        }
                    }

                    ForEach(Array(albums.enumerated()), id: \.element.id) { index, album in
                        WeReadAlbumRow(album: album)
                            .accessibilityIdentifier("wereadAlbum-\(album.albumId)")

                        if index < albums.count - 1 {
                            Divider()
                                .overlay(WeReadPalette.divider)
                                .padding(.leading, 72)
                        }
                    }
                }
                .background(WeReadPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .strokeBorder(WeReadPalette.cardBorder, lineWidth: 0.9)
                )
            }
        }
    }

    private func shelfFilterBar(_ overview: WeReadOverview) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(WeReadShelfFilter.allCases) { option in
                    let active = shelfFilter == option
                    let count = WeReadPresentation.shelfFilterCount(option, overview: overview)
                    Button {
                        withAnimation(.easeInOut(duration: 0.18)) {
                            shelfFilter = option
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Text(option.label)
                                .font(.caption.weight(active ? .semibold : .medium))
                            Text("\(count)")
                                .font(.caption2.monospacedDigit().weight(.semibold))
                                .foregroundStyle(active ? Color.white.opacity(0.92) : WeReadPalette.mutedInk)
                        }
                        .foregroundStyle(active ? .white : WeReadPalette.secondaryInk)
                        .padding(.horizontal, 12)
                        .frame(minHeight: 34)
                        .background(
                            active ? WeReadPalette.barFill : WeReadPalette.card,
                            in: Capsule()
                        )
                        .overlay(
                            Capsule().strokeBorder(
                                active ? WeReadPalette.barFill : WeReadPalette.cardBorder,
                                lineWidth: 0.85
                            )
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(active ? [.isButton, .isSelected] : [.isButton])
                    .accessibilityIdentifier("wereadFilter-\(option.rawValue)")
                }
            }
            .padding(.vertical, 2)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wereadShelfFilterBar")
    }

    private func load(refresh: Bool) async {
        guard !loading else { return }
        loading = true
        errorMessage = nil
        defer { loading = false }
        do {
            _ = try await space.refreshWeReadOverview(refresh: refresh)
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

private struct WeReadBookRow: View {
    let book: WeReadBook

    var body: some View {
        HStack(spacing: 12) {
            WeReadBookCover(book: book, width: 46, height: 62)

            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 6) {
                    Text(book.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(WeReadPalette.ink)
                        .lineLimit(1)
                    if book.secret {
                        WeReadSecretBadge(bookId: book.bookId)
                    }
                    Spacer(minLength: 0)
                }

                HStack(spacing: 6) {
                    if !book.author.trimmed.isEmpty {
                        Text(book.author)
                            .font(.caption)
                            .foregroundStyle(WeReadPalette.mutedInk)
                            .lineLimit(1)
                    }
                    if let sec = book.readingTimeSec, sec > 0 {
                        if !book.author.trimmed.isEmpty {
                            Text("·")
                                .font(.caption)
                                .foregroundStyle(WeReadPalette.mutedInk)
                        }
                        Text("已读 \(WeReadPresentation.formatCompactDuration(seconds: sec))")
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(WeReadPalette.mutedInk)
                            .lineLimit(1)
                    }
                    if book.hasNotes {
                        Text("· \(book.effectiveNoteCount) 条笔记")
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(WeReadPalette.accent)
                            .lineLimit(1)
                    }
                }

                if let progress = book.progress {
                    HStack(spacing: 8) {
                        GeometryReader { geo in
                            ZStack(alignment: .leading) {
                                Capsule().fill(WeReadPalette.barTrack)
                                Capsule()
                                    .fill(book.secret ? WeReadPalette.quoteBar : Color.wao)
                                    .frame(width: geo.size.width * CGFloat(progress) / 100.0)
                            }
                        }
                        .frame(height: 5)

                        Text("\(progress)%")
                            .font(.caption2.weight(.semibold).monospacedDigit())
                            .foregroundStyle(WeReadPalette.secondaryInk)
                            .fixedSize()
                    }
                    .padding(.top, 2)
                }
            }

            Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(WeReadPalette.mutedInk)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .contentShape(Rectangle())
    }
}

private struct WeReadAlbumRow: View {
    let album: WeReadAlbum
    @Environment(\.openURL) private var openURL

    var body: some View {
        let externalURL = WeReadPresentation.safeExternalURL(album.readerLink)
        HStack(spacing: 12) {
            ZStack {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(WeReadPalette.ttsHighlightFill)
                Image(systemName: "headphones")
                    .font(.headline.weight(.semibold))
                    .foregroundStyle(WeReadPalette.barFill)
            }
            .frame(width: 46, height: 62)
            .overlay(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(WeReadPalette.ttsHighlightBorder, lineWidth: 0.8)
            )

            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 6) {
                    Text(album.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(WeReadPalette.ink)
                        .lineLimit(1)
                    Text("有声书")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(WeReadPalette.barFill)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(WeReadPalette.ttsHighlightFill, in: Capsule())
                        .overlay(Capsule().strokeBorder(WeReadPalette.ttsHighlightBorder, lineWidth: 0.7))
                        .fixedSize()
                    Spacer(minLength: 0)
                }

                if !album.author.trimmed.isEmpty {
                    Text(album.author)
                        .font(.caption)
                        .foregroundStyle(WeReadPalette.mutedInk)
                        .lineLimit(1)
                }

                if let updated = WeReadPresentation.formatTimestamp(album.readUpdateTime) {
                    Text("最近收听 \(updated)")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(WeReadPalette.mutedInk)
                }
            }

            if let externalURL {
                Button {
                    openURL(externalURL)
                } label: {
                    Image(systemName: "arrow.up.right.square")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(WeReadPalette.accent)
                        .frame(width: 32, height: 32)
                        .background(WeReadPalette.accentSoft, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .strokeBorder(WeReadPalette.accentBorder, lineWidth: 0.75)
                        )
                }
                .buttonStyle(.plain)
                .accessibilityLabel("在微信读书中打开有声书")
                .accessibilityIdentifier("wereadAlbumExternal-\(album.id)")
            } else {
                Text("仅书架")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(WeReadPalette.mutedInk)
                    .padding(.horizontal, 8)
                    .frame(height: 26)
                    .background(WeReadPalette.chipFill, in: Capsule())
                    .overlay(Capsule().strokeBorder(WeReadPalette.cardBorder, lineWidth: 0.75))
                    .fixedSize()
                    .accessibilityLabel("仅在微信读书书架展示，暂不支持外部跳转")
                    .accessibilityIdentifier("wereadAlbumShelfOnly-\(album.id)")
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .contentShape(Rectangle())
    }
}

private struct WeReadSecretBadge: View {
    let bookId: String

    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: "lock.fill")
                .font(.system(size: 9, weight: .semibold))
            Text("私密")
                .font(.caption2.weight(.semibold))
        }
        .foregroundStyle(WeReadPalette.secretText)
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(WeReadPalette.secretFill, in: Capsule())
        .overlay(Capsule().strokeBorder(WeReadPalette.secretBorder, lineWidth: 0.75))
        .fixedSize()
        .accessibilityIdentifier("wereadSecretBadge-\(bookId)")
    }
}

private struct WeReadBookCover: View {
    let book: WeReadBook
    let width: CGFloat
    let height: CGFloat

    private var spineColor: Color {
        let palette: [Color] = [
            Color(red: 45/255, green: 79/255, blue: 128/255),
            Color(red: 92/255, green: 70/255, blue: 56/255),
            Color(red: 47/255, green: 93/255, blue: 80/255),
            Color(red: 101/255, green: 67/255, blue: 112/255)
        ]
        let hash = book.bookId.utf8.reduce(0) { ($0 + Int($1)) % palette.count }
        return palette[hash]
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 7, style: .continuous)
        Group {
            if let url = WeReadPresentation.safeExternalURL(book.cover) {
                AsyncImage(url: url) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFill()
                    } else {
                        placeholder
                    }
                }
            } else {
                placeholder
            }
        }
        .frame(width: width, height: height)
        .clipShape(shape)
        .overlay(shape.strokeBorder(Color.black.opacity(0.08), lineWidth: 0.6))
    }

    private var placeholder: some View {
        ZStack {
            LinearGradient(
                colors: [spineColor, spineColor.opacity(0.80)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            Text(String(book.title.prefix(2)))
                .font(.caption.weight(.bold))
                .foregroundStyle(.white)
                .padding(4)
                .multilineTextAlignment(.center)
        }
    }
}

// MARK: - 4. Single Book Notes Detail (Chapter Grouped)

struct WeReadBookNotesView: View {
    let book: WeReadBook
    @EnvironmentObject private var space: Workspace
    @Environment(\.openURL) private var openURL
    @StateObject private var speechPlayer = WeReadSpeechPlayer.makeDefault()
    @State private var detail: WeReadBookNotes?
    @State private var loading = false
    @State private var errorMessage: String?
    @State private var toast: String?
    @State private var busyNoteItemID: String?
    @State private var busyTodoItemID: String?
    @State private var shareContext: ShareQuoteContext?
    @State private var searchQuery = ""
    @FocusState private var searchFocused: Bool

    private struct ShareQuoteContext: Identifiable {
        let id: String
        let book: WeReadBook
        let chapterTitle: String?
        let item: WeReadBookNoteItem
    }

    private var activeBook: WeReadBook { detail?.book ?? book }
    private var canShare: Bool { WeReadPresentation.canShareQuote(for: activeBook) }
    private var allChapters: [WeReadBookChapter] { detail?.chapters ?? [] }
    private var filteredChapters: [WeReadBookChapter] {
        WeReadPresentation.filterChapters(allChapters, query: searchQuery)
    }
    private var filteredTracks: [WeReadSpeechTrack] {
        WeReadPresentation.speechTracks(from: filteredChapters)
    }
    private var totalFilteredCount: Int {
        WeReadPresentation.totalNoteCount(in: filteredChapters)
    }
    private var totalAllCount: Int {
        WeReadPresentation.totalNoteCount(in: allChapters)
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                bookHeaderCard

                if activeBook.secret {
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "lock.fill")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(WeReadPalette.secretText)
                            .padding(.top, 1)
                        Text("私密阅读书籍：仅自己可见，已禁用「分享金句卡到私聊」。仍可放心存为小记或转成待办。")
                            .font(.caption)
                            .foregroundStyle(WeReadPalette.secretText)
                            .lineSpacing(3)
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(WeReadPalette.secretFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .strokeBorder(WeReadPalette.secretBorder, lineWidth: 0.8)
                    )
                    .accessibilityIdentifier("wereadSecretNotice")
                }

                if let errorMessage {
                    WeReadInlineBanner(message: errorMessage, tone: .error)
                }

                if let detail {
                    if !detail.chapters.isEmpty {
                        notesSearchBar
                        speechPlayerBar
                    }

                    if detail.chapters.isEmpty {
                        ContentUnavailableView(
                            "暂无划线与想法",
                            systemImage: "text.quote",
                            description: Text("在微信读书中记录划线或想法后，下拉即可同步。")
                        )
                        .padding(.top, 24)
                    } else if filteredChapters.isEmpty {
                        VStack(spacing: 10) {
                            Image(systemName: "magnifyingglass")
                                .font(.title3)
                                .foregroundStyle(WeReadPalette.mutedInk)
                            Text("没有找到包含「\(searchQuery.trimmed)」的笔记")
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(WeReadPalette.secondaryInk)
                                .multilineTextAlignment(.center)
                            Button("清除搜索") {
                                searchQuery = ""
                            }
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(WeReadPalette.barFill)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .background(WeReadPalette.ttsHighlightFill, in: Capsule())
                            .overlay(Capsule().strokeBorder(WeReadPalette.ttsHighlightBorder, lineWidth: 0.8))
                            .buttonStyle(.plain)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 28)
                        .background(WeReadPalette.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 14, style: .continuous)
                                .strokeBorder(WeReadPalette.cardBorder, lineWidth: 0.9)
                        )
                        .accessibilityIdentifier("wereadNotesSearchEmpty")
                    } else {
                        ForEach(filteredChapters) { chapter in
                            VStack(alignment: .leading, spacing: 10) {
                                HStack(alignment: .firstTextBaseline) {
                                    Text(chapter.chapterTitle)
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(WeReadPalette.ink)
                                    Spacer(minLength: 8)
                                    Text("\(chapter.items.count) 条")
                                        .font(.caption.monospacedDigit())
                                        .foregroundStyle(WeReadPalette.mutedInk)
                                }
                                .padding(.horizontal, 4)

                                ForEach(chapter.items) { item in
                                    noteItemCard(chapterTitle: chapter.chapterTitle, item: item)
                                }
                            }
                        }
                    }
                } else if loading {
                    VStack(spacing: 10) {
                        ProgressView()
                        Text("正在加载章节笔记…")
                            .font(.subheadline)
                            .foregroundStyle(WeReadPalette.mutedInk)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 48)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 14)
        }
        .background(WeReadPalette.background)
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("书摘与笔记")
        .navigationBarTitleDisplayMode(.inline)
        .preferredColorScheme(.light)
        .overlay(alignment: .top) {
            if let toast {
                WeReadToast(message: toast)
                    .padding(.top, 8)
            }
        }
        .animation(.easeOut(duration: 0.2), value: toast)
        .refreshable {
            await load(refresh: true)
        }
        .task {
            if detail == nil {
                await load(refresh: false)
            }
        }
        .task(id: toast) {
            guard toast != nil else { return }
            try? await Task.sleep(for: .seconds(2.2))
            toast = nil
        }
        .onChange(of: searchQuery) { _, _ in
            speechPlayer.syncTracks(filteredTracks)
        }
        .onDisappear {
            speechPlayer.stop()
        }
        .sheet(item: $shareContext) { ctx in
            WeReadShareQuoteSheet(
                book: ctx.book,
                chapterTitle: ctx.chapterTitle,
                quote: ctx.item.markText,
                initialThought: ctx.item.thoughtText
            ) { message in
                toast = message
            }
            .preferredColorScheme(.light)
        }
    }

    private var notesSearchBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.subheadline)
                .foregroundStyle(WeReadPalette.mutedInk)

            TextField("搜索划线、想法或章节…", text: $searchQuery)
                .font(.subheadline)
                .foregroundStyle(WeReadPalette.ink)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.search)
                .focused($searchFocused)
                .onSubmit { searchFocused = false }
                .accessibilityIdentifier("wereadNotesSearchField")

            if !searchQuery.isEmpty {
                Button {
                    searchQuery = ""
                    searchFocused = false
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.subheadline)
                        .foregroundStyle(WeReadPalette.mutedInk)
                        .frame(width: 28, height: 28)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("清除关键词")
                .accessibilityIdentifier("wereadNotesSearchClear")
            }

            Text(searchQuery.trimmed.isEmpty ? "共 \(totalAllCount) 条" : "命中 \(totalFilteredCount) 条")
                .font(.caption2.weight(.semibold).monospacedDigit())
                .foregroundStyle(searchQuery.trimmed.isEmpty ? WeReadPalette.mutedInk : WeReadPalette.barFill)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(
                    searchQuery.trimmed.isEmpty ? WeReadPalette.chipFill : WeReadPalette.ttsHighlightFill,
                    in: Capsule()
                )
                .fixedSize()
                .accessibilityIdentifier("wereadNotesHitCount")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(WeReadPalette.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(WeReadPalette.cardBorder, lineWidth: 0.9)
        )
    }

    @ViewBuilder
    private var speechPlayerBar: some View {
        let tracks = filteredTracks
        if !tracks.isEmpty {
            if speechPlayer.state == .idle {
                HStack(spacing: 10) {
                    Button {
                        searchFocused = false
                        speechPlayer.play(tracks: tracks, startingAt: 0)
                    } label: {
                        HStack(spacing: 7) {
                            Image(systemName: "headphones")
                                .font(.system(size: 15, weight: .semibold))
                                .foregroundStyle(WeReadPalette.barFill)
                            Text("朗读笔记")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(WeReadPalette.ink)
                            Text("· 顺序连读 \(tracks.count) 条")
                                .font(.caption.monospacedDigit())
                                .foregroundStyle(WeReadPalette.mutedInk)
                                .lineLimit(1)
                        }
                        .frame(minHeight: 36, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("wereadTtsPlayButton")

                    Spacer(minLength: 4)

                    Button {
                        speechPlayer.cycleRate()
                    } label: {
                        Text(speechPlayer.rate.label)
                            .font(.caption.weight(.semibold).monospacedDigit())
                            .foregroundStyle(WeReadPalette.barFill)
                            .padding(.horizontal, 9)
                            .frame(minHeight: 30)
                            .background(WeReadPalette.ttsHighlightFill, in: Capsule())
                            .overlay(Capsule().strokeBorder(WeReadPalette.ttsHighlightBorder, lineWidth: 0.8))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("切换朗读倍速")
                    .accessibilityIdentifier("wereadTtsRateButton")
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(WeReadPalette.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(WeReadPalette.cardBorder, lineWidth: 0.9)
                )
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("wereadTtsMiniPlayer")
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 8) {
                        Image(systemName: "headphones")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(WeReadPalette.barFill)
                        Text(speechPlayer.state == .playing ? "正在朗读" : "已暂停")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(WeReadPalette.barFill)
                        Text("\(speechPlayer.currentIndex + 1)/\(max(1, speechPlayer.totalCount))")
                            .font(.caption.weight(.semibold).monospacedDigit())
                            .foregroundStyle(WeReadPalette.secondaryInk)
                        if let current = speechPlayer.currentTrack {
                            Text(current.previewText)
                                .font(.caption)
                                .foregroundStyle(WeReadPalette.secondaryInk)
                                .lineLimit(1)
                                .truncationMode(.tail)
                        }
                        Spacer(minLength: 0)
                    }

                    HStack(spacing: 8) {
                        Button {
                            speechPlayer.togglePlayPause(tracks: tracks)
                        } label: {
                            Label(
                                speechPlayer.state == .playing ? "暂停" : "继续",
                                systemImage: speechPlayer.state == .playing ? "pause.fill" : "play.fill"
                            )
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 11)
                            .frame(minHeight: 32)
                            .background(WeReadPalette.barFill, in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("wereadTtsPlayPause")

                        Button {
                            speechPlayer.next()
                        } label: {
                            Label("下一条", systemImage: "forward.end.fill")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(speechPlayer.hasNext ? WeReadPalette.barFill : WeReadPalette.mutedInk)
                                .padding(.horizontal, 10)
                                .frame(minHeight: 32)
                                .background(Color.white, in: Capsule())
                                .overlay(Capsule().strokeBorder(WeReadPalette.ttsHighlightBorder, lineWidth: 0.85))
                        }
                        .buttonStyle(.plain)
                        .disabled(!speechPlayer.hasNext)
                        .accessibilityIdentifier("wereadTtsNext")

                        Button {
                            speechPlayer.cycleRate()
                        } label: {
                            Text(speechPlayer.rate.label)
                                .font(.caption.weight(.semibold).monospacedDigit())
                                .foregroundStyle(WeReadPalette.barFill)
                                .padding(.horizontal, 10)
                                .frame(minHeight: 32)
                                .background(Color.white, in: Capsule())
                                .overlay(Capsule().strokeBorder(WeReadPalette.ttsHighlightBorder, lineWidth: 0.85))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("切换朗读倍速")
                        .accessibilityIdentifier("wereadTtsRateButton")

                        Spacer(minLength: 0)

                        Button {
                            speechPlayer.stop()
                        } label: {
                            Image(systemName: "stop.fill")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(WeReadPalette.downText)
                                .frame(width: 32, height: 32)
                                .background(WeReadPalette.downFill, in: Circle())
                                .overlay(Circle().strokeBorder(WeReadPalette.downBorder, lineWidth: 0.8))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("停止朗读")
                        .accessibilityIdentifier("wereadTtsStop")
                    }
                }
                .padding(12)
                .background(WeReadPalette.ttsHighlightFill, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .strokeBorder(WeReadPalette.barFill.opacity(0.45), lineWidth: 1.1)
                )
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("wereadTtsMiniPlayer")
            }
        }
    }

    private var bookHeaderCard: some View {
        HStack(alignment: .top, spacing: 14) {
            WeReadBookCover(book: activeBook, width: 58, height: 78)

            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Text(activeBook.title)
                        .font(.headline)
                        .foregroundStyle(WeReadPalette.ink)
                        .lineLimit(2)
                    if activeBook.secret {
                        WeReadSecretBadge(bookId: activeBook.bookId)
                    }
                }

                if !activeBook.author.trimmed.isEmpty {
                    Text(activeBook.author)
                        .font(.subheadline)
                        .foregroundStyle(WeReadPalette.secondaryInk)
                        .lineLimit(1)
                }

                HStack(spacing: 10) {
                    if let progress = WeReadPresentation.formatProgress(activeBook.progress) {
                        Text("进度 \(progress)")
                            .font(.caption.weight(.medium).monospacedDigit())
                            .foregroundStyle(WeReadPalette.mutedInk)
                    }
                    if let sec = activeBook.readingTimeSec, sec > 0 {
                        Text("已读 \(WeReadPresentation.formatDetailedDuration(seconds: sec))")
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(WeReadPalette.mutedInk)
                    }
                }

                if let url = WeReadPresentation.safeExternalURL(activeBook.readerLink) {
                    Button {
                        openURL(url)
                    } label: {
                        Label("在微信读书中打开", systemImage: "arrow.up.right.square")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(WeReadPalette.accent)
                    }
                    .buttonStyle(.plain)
                    .padding(.top, 2)
                }
            }

            Spacer(minLength: 0)
        }
        .padding(14)
        .background(WeReadPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(WeReadPalette.cardBorder, lineWidth: 0.9)
        )
    }

    private func noteItemCard(chapterTitle: String, item: WeReadBookNoteItem) -> some View {
        let isThought = item.type == .thought
        let savingNote = busyNoteItemID == item.id
        let savingTodo = busyTodoItemID == item.id
        let isSpeakingThis = speechPlayer.state != .idle && speechPlayer.currentTrackID == item.id
        return VStack(alignment: .leading, spacing: 11) {
            HStack(spacing: 8) {
                Text(item.type.label)
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(isThought ? WeReadPalette.secretText : WeReadPalette.accent)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2.5)
                    .background(isThought ? WeReadPalette.secretFill : WeReadPalette.accentSoft, in: Capsule())

                if isSpeakingThis {
                    HStack(spacing: 4) {
                        Image(systemName: speechPlayer.state == .playing ? "speaker.wave.2.fill" : "pause.fill")
                            .font(.system(size: 9.5, weight: .semibold))
                        Text(speechPlayer.state == .playing ? "朗读中" : "已暂停")
                            .font(.caption2.weight(.semibold))
                    }
                    .foregroundStyle(WeReadPalette.barFill)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2.5)
                    .background(Color.white, in: Capsule())
                    .overlay(Capsule().strokeBorder(WeReadPalette.ttsHighlightBorder, lineWidth: 0.8))
                    .accessibilityIdentifier("wereadSpeakingBadge-\(item.id)")
                }

                if let date = WeReadPresentation.formatTimestamp(item.createdAt) {
                    Text(date)
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(WeReadPalette.mutedInk)
                }
                Spacer()
            }

            if !item.markText.trimmed.isEmpty {
                HStack(alignment: .top, spacing: 10) {
                    Capsule()
                        .fill(WeReadPalette.quoteBar)
                        .frame(width: 3)
                        .padding(.vertical, 2)
                    Text(item.markText)
                        .font(.subheadline)
                        .foregroundStyle(WeReadPalette.ink)
                        .lineSpacing(4)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }

            if let thought = item.thoughtText?.trimmed, !thought.isEmpty {
                Text("想法：\(thought)")
                    .font(.footnote)
                    .foregroundStyle(WeReadPalette.secondaryInk)
                    .lineSpacing(3.5)
                    .padding(.horizontal, 11)
                    .padding(.vertical, 9)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(WeReadPalette.paperFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(WeReadPalette.paperBorder, lineWidth: 0.75)
                    )
            }

            HStack(spacing: 8) {
                actionChip(
                    title: "存为小记",
                    icon: "note.text",
                    busy: savingNote,
                    disabled: savingNote || savingTodo,
                    id: "wereadSaveNote-\(item.id)"
                ) {
                    Task { await saveAsNote(chapterTitle: chapterTitle, item: item) }
                }

                actionChip(
                    title: "转成待办",
                    icon: "checklist",
                    busy: savingTodo,
                    disabled: savingNote || savingTodo,
                    id: "wereadSaveTodo-\(item.id)"
                ) {
                    Task { await saveAsTodo(chapterTitle: chapterTitle, item: item) }
                }

                Button {
                    guard canShare else { return }
                    shareContext = ShareQuoteContext(
                        id: item.id,
                        book: activeBook,
                        chapterTitle: chapterTitle,
                        item: item
                    )
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: canShare ? "arrowshape.turn.up.right" : "lock.fill")
                            .font(.caption2.weight(.semibold))
                        Text(canShare ? "分享金句" : "私密不可分享")
                            .font(.caption.weight(.medium))
                            .lineLimit(1)
                    }
                    .foregroundStyle(canShare ? WeReadPalette.accent : WeReadPalette.mutedInk)
                    .padding(.horizontal, 10)
                    .frame(minHeight: 32)
                    .background(canShare ? WeReadPalette.accentSoft : WeReadPalette.chipFill, in: Capsule())
                    .overlay(
                        Capsule().strokeBorder(canShare ? WeReadPalette.accentBorder : WeReadPalette.cardBorder, lineWidth: 0.75)
                    )
                }
                .buttonStyle(.plain)
                .disabled(!canShare)
                .accessibilityIdentifier("wereadShareQuote-\(item.id)")

                Spacer(minLength: 0)
            }
        }
        .padding(14)
        .background(
            isSpeakingThis ? WeReadPalette.ttsHighlightFill : WeReadPalette.card,
            in: RoundedRectangle(cornerRadius: 14, style: .continuous)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(
                    isSpeakingThis ? WeReadPalette.barFill : WeReadPalette.cardBorder,
                    lineWidth: isSpeakingThis ? 1.5 : 0.9
                )
        )
        .animation(.easeInOut(duration: 0.18), value: isSpeakingThis)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wereadNoteItem-\(item.id)")
    }

    private func actionChip(
        title: String,
        icon: String,
        busy: Bool,
        disabled: Bool,
        id: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 4) {
                if busy {
                    ProgressView().controlSize(.mini)
                } else {
                    Image(systemName: icon)
                        .font(.caption2.weight(.semibold))
                }
                Text(title)
                    .font(.caption.weight(.medium))
                    .lineLimit(1)
            }
            .foregroundStyle(WeReadPalette.secondaryInk)
            .padding(.horizontal, 10)
            .frame(minHeight: 32)
            .background(WeReadPalette.chipFill, in: Capsule())
            .overlay(Capsule().strokeBorder(WeReadPalette.cardBorder, lineWidth: 0.75))
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .accessibilityIdentifier(id)
    }

    private func load(refresh: Bool) async {
        guard !loading else { return }
        loading = true
        errorMessage = nil
        defer { loading = false }
        do {
            detail = try await space.api.weReadBookNotes(bookId: book.bookId, refresh: refresh)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func saveAsNote(chapterTitle: String, item: WeReadBookNoteItem) async {
        guard busyNoteItemID == nil else { return }
        busyNoteItemID = item.id
        errorMessage = nil
        defer { busyNoteItemID = nil }
        do {
            let draft = WeReadPresentation.buildNoteDraft(book: activeBook, chapterTitle: chapterTitle, item: item)
            let (_, synced) = try await space.saveNoteLocalFirst(draft)
            toast = synced ? "已存为小记" : "已保存本机小记，联网后自动同步"
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func saveAsTodo(chapterTitle: String, item: WeReadBookNoteItem) async {
        guard busyTodoItemID == nil else { return }
        busyTodoItemID = item.id
        errorMessage = nil
        defer { busyTodoItemID = nil }
        do {
            let draft = WeReadPresentation.buildTodoDraft(book: activeBook, chapterTitle: chapterTitle, item: item)
            let synced = try await space.saveTodoLocalFirst(draft)
            toast = synced ? "已加入待办收集箱" : "已保存本机待办，联网后自动同步"
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

// MARK: - 5. Share Quote Card Sheet

struct WeReadShareQuoteSheet: View {
    let book: WeReadBook
    let chapterTitle: String?
    let quote: String
    let initialThought: String?
    let onShared: (String) -> Void

    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss
    @State private var thought: String
    @State private var query = ""
    @State private var selectedRoomID: String?
    @State private var sending = false
    @State private var errorMessage: String?

    init(
        book: WeReadBook,
        chapterTitle: String?,
        quote: String,
        initialThought: String?,
        onShared: @escaping (String) -> Void
    ) {
        self.book = book
        self.chapterTitle = chapterTitle
        self.quote = quote
        self.initialThought = initialThought
        self.onShared = onShared
        _thought = State(initialValue: initialThought ?? "")
    }

    private var rooms: [Room] {
        let term = query.trimmed
        return space.inbox.rooms
            .filter { room in
                !room.isLegacyTopic && (term.isEmpty || space.roomTitle(for: room).localizedCaseInsensitiveContains(term))
            }
            .sorted { lhs, rhs in
                if lhs.direct != rhs.direct { return lhs.direct && !rhs.direct }
                return lhs.updatedAt > rhs.updatedAt
            }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    WeReadQuoteCardContent(
                        payload: WeReadQuoteCardPayload(
                            bookTitle: book.title,
                            chapterTitle: chapterTitle,
                            quote: quote,
                            thought: thought.trimmed.isEmpty ? nil : thought.trimmed
                        )
                    )
                    .listRowInsets(EdgeInsets(top: 10, leading: 14, bottom: 10, trailing: 14))
                    .listRowBackground(Color.clear)

                    TextField("附上一句短评（可选）", text: $thought, axis: .vertical)
                        .lineLimit(1...3)
                        .disabled(sending)
                        .accessibilityIdentifier("wereadShareThoughtField")
                }

                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .font(.footnote)
                            .foregroundStyle(WeReadPalette.downText)
                    }
                }

                Section("选择会话") {
                    if rooms.isEmpty {
                        Text("暂无可选会话")
                            .foregroundStyle(WeReadPalette.mutedInk)
                    }
                    ForEach(rooms) { room in
                        let name = space.roomTitle(for: room)
                        let peer = space.peer(in: room.id)
                        let selected = selectedRoomID == room.id
                        Button {
                            selectedRoomID = room.id
                            errorMessage = nil
                        } label: {
                            HStack(spacing: 12) {
                                Avatar(
                                    name: name,
                                    group: !room.direct,
                                    size: 38,
                                    source: room.direct ? peer?.memberId : room.id,
                                    version: room.direct ? peer?.avatarVersion : room.avatarVersion
                                )
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(name)
                                        .foregroundStyle(WeReadPalette.ink)
                                        .lineLimit(1)
                                    Text(room.direct ? "私聊" : "群聊")
                                        .font(.caption)
                                        .foregroundStyle(WeReadPalette.mutedInk)
                                }
                                Spacer()
                                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(selected ? Color.wao : WeReadPalette.mutedInk)
                            }
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("wereadShareRoom-\(room.id)")
                    }
                }
            }
            .searchable(text: $query, prompt: "搜索会话")
            .navigationTitle("分享读书金句")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                        .disabled(sending)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        Task { await sendQuote() }
                    } label: {
                        if sending { ProgressView() }
                        else { Text("发送").fontWeight(.semibold) }
                    }
                    .disabled(sending || selectedRoomID == nil || !WeReadPresentation.canShareQuote(for: book))
                    .accessibilityIdentifier("wereadShareConfirm")
                }
            }
        }
        .interactiveDismissDisabled(sending)
        .task {
            if !space.loadedInbox {
                await space.refreshInbox()
            }
            if selectedRoomID == nil {
                selectedRoomID = rooms.first(where: \.direct)?.id ?? rooms.first?.id
            }
        }
    }

    private func sendQuote() async {
        guard let roomId = selectedRoomID, !sending else { return }
        guard WeReadPresentation.canShareQuote(for: book) else {
            errorMessage = WeReadPresentation.secretBookShareDisabledReason
            return
        }
        sending = true
        errorMessage = nil
        defer { sending = false }
        do {
            let req = WeReadShareQuoteRequest(
                roomId: roomId,
                bookId: book.bookId,
                bookTitle: book.title,
                chapterTitle: chapterTitle,
                quote: quote,
                thought: thought.trimmed.isEmpty ? nil : thought.trimmed
            )
            _ = try await space.api.shareWeReadQuote(req)
            onShared("已分享金句卡到会话")
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

// MARK: - 6. Chat Quote Bubble Card (Single-Layer Warm Paper Editorial Card)

struct WeReadQuoteBubbleCard: View {
    let seq: Int
    let payload: WeReadQuoteCardPayload
    let collecting: Bool
    let collected: Bool
    let onCollect: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            WeReadQuoteCardContent(payload: payload)

            HStack(spacing: 8) {
                Text("《\(payload.bookTitle)》")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(WeReadPalette.secondaryInk)
                    .lineLimit(1)
                    .truncationMode(.tail)

                Spacer(minLength: 4)

                Button(action: onCollect) {
                    HStack(spacing: 4) {
                        if collecting {
                            ProgressView().controlSize(.mini)
                        } else {
                            Image(systemName: collected ? "checkmark" : "bookmark")
                                .font(.caption2.weight(.semibold))
                        }
                        Text(collected ? "已收藏" : "收藏到小记")
                            .font(.caption2.weight(.semibold))
                            .lineLimit(1)
                    }
                    .foregroundStyle(collected ? WeReadPalette.upText : WeReadPalette.accent)
                    .padding(.horizontal, 9)
                    .frame(minHeight: 28)
                    .background(collected ? WeReadPalette.upFill : Color.white, in: Capsule())
                    .overlay(
                        Capsule().strokeBorder(
                            collected ? WeReadPalette.upBorder : WeReadPalette.accentBorder,
                            lineWidth: 0.8
                        )
                    )
                }
                .buttonStyle(.plain)
                .disabled(collecting || collected)
                .accessibilityIdentifier("collectWeReadQuote-\(seq)")
            }
        }
        .padding(13)
        .frame(maxWidth: 286, alignment: .leading)
        .background(WeReadPalette.paperFill, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(WeReadPalette.paperBorder, lineWidth: 1)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("weReadQuoteCard-\(seq)")
    }
}

private struct WeReadQuoteCardContent: View {
    let payload: WeReadQuoteCardPayload

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 5) {
                Image(systemName: "book.fill")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(WeReadPalette.quoteBar)
                Text("读书金句")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(WeReadPalette.mutedInk)
                if let chapter = payload.chapterTitle?.trimmed, !chapter.isEmpty {
                    Text("· \(chapter)")
                        .font(.caption2)
                        .foregroundStyle(WeReadPalette.mutedInk)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
            }

            HStack(alignment: .top, spacing: 9) {
                Capsule()
                    .fill(WeReadPalette.quoteBar)
                    .frame(width: 3)
                    .padding(.vertical, 2)
                Text(payload.quote)
                    .font(.subheadline)
                    .foregroundStyle(WeReadPalette.ink)
                    .lineSpacing(4)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            if let thought = payload.thought?.trimmed, !thought.isEmpty {
                Divider()
                    .overlay(WeReadPalette.paperBorder)
                Text("短评：\(thought)")
                    .font(.caption)
                    .foregroundStyle(WeReadPalette.secondaryInk)
                    .lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

// MARK: - Shared Feedback Components

private struct WeReadInlineBanner: View {
    enum Tone { case warning, error }
    let message: String
    let tone: Tone

    var body: some View {
        let isError = tone == .error
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: isError ? "exclamationmark.triangle.fill" : "info.circle.fill")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(isError ? WeReadPalette.downText : WeReadPalette.secretText)
                .padding(.top, 1)
            Text(message)
                .font(.caption)
                .foregroundStyle(isError ? WeReadPalette.downText : WeReadPalette.secretText)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(11)
        .background(isError ? WeReadPalette.downFill : WeReadPalette.secretFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(isError ? WeReadPalette.downBorder : WeReadPalette.secretBorder, lineWidth: 0.75)
        )
    }
}

private struct WeReadToast: View {
    let message: String

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "checkmark.circle.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(WeReadPalette.upText)
            Text(message)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(WeReadPalette.upText)
                .lineLimit(1)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .background(WeReadPalette.upFill, in: Capsule())
        .overlay(Capsule().strokeBorder(WeReadPalette.upBorder, lineWidth: 1))
        .shadow(color: .black.opacity(0.08), radius: 10, y: 4)
        .allowsHitTesting(false)
    }
}
