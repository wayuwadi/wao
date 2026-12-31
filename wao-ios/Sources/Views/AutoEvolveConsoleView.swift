import SwiftUI
import UIKit

// MARK: - Palette (Pure Light Mode, Single-Focus Neutral Selections)

enum AutoEvolvePalette {
    static let background = Color(red: 245/255, green: 246/255, blue: 248/255)      // #F5F6F8
    static let card = Color.white
    static let cardBorder = Color(red: 226/255, green: 230/255, blue: 237/255)      // #E2E6ED
    static let divider = Color(red: 234/255, green: 237/255, blue: 241/255)         // #EAEDF1
    static let surfaceSub = Color(red: 248/255, green: 250/255, blue: 252/255)      // #F8FAFC
    static let quotaStripFill = Color(red: 238/255, green: 241/255, blue: 245/255)  // #EEF1F5
    static let selectedFill = Color(red: 237/255, green: 240/255, blue: 245/255)    // #EDF0F5
    static let selectedBorder = Color(red: 100/255, green: 116/255, blue: 139/255)  // #64748B

    static let ink = Color(red: 15/255, green: 23/255, blue: 42/255)                // #0F172A
    static let secondaryInk = Color(red: 51/255, green: 65/255, blue: 85/255)       // #334155
    static let mutedInk = Color(red: 71/255, green: 85/255, blue: 105/255)          // #475569
    static let placeholderInk = Color(red: 100/255, green: 116/255, blue: 139/255)  // #64748B

    // Single-focus CTA only (idle/restart button)
    static let brand = Color(red: 67/255, green: 88/255, blue: 214/255)             // #4358D6
    static let brandSoft = Color(red: 238/255, green: 242/255, blue: 255/255)       // #EEF2FF
    static let brandBorder = Color(red: 199/255, green: 210/255, blue: 254/255)     // #C7D2FE

    // Single-focus kill switch only (running/stopping button)
    static let dangerFill = Color(red: 220/255, green: 38/255, blue: 38/255)        // #DC2626
    static let dangerPressed = Color(red: 185/255, green: 28/255, blue: 28/255)     // #B91C1C
    static let dangerSoft = Color(red: 254/255, green: 242/255, blue: 242/255)      // #FEF2F2
    static let dangerBorder = Color(red: 254/255, green: 202/255, blue: 202/255)    // #FECACA

    static let greenText = Color(red: 21/255, green: 128/255, blue: 61/255)         // #15803D
    static let greenFill = Color(red: 240/255, green: 253/255, blue: 244/255)       // #F0FDF4
    static let greenBorder = Color(red: 187/255, green: 247/255, blue: 208/255)     // #BBF7D0

    static let amberText = Color(red: 146/255, green: 64/255, blue: 14/255)         // #92400E
    static let amberFill = Color(red: 255/255, green: 251/255, blue: 235/255)       // #FFFBEB
    static let amberBorder = Color(red: 253/255, green: 230/255, blue: 138/255)     // #FDE68A

    static let slateFill = Color(red: 241/255, green: 245/255, blue: 249/255)       // #F1F5F9
    static let slateBorder = Color(red: 203/255, green: 213/255, blue: 225/255)     // #CBD5E1
}

// MARK: - Compact Status Badge (Settings Row Entry)

struct AutoEvolveCompactStatusBadge: View {
    let badge: AutoEvolveCompactBadge

    private var foreground: Color {
        switch badge {
        case .idle: return AutoEvolvePalette.mutedInk
        case .running: return AutoEvolvePalette.greenText
        case .stopping: return AutoEvolvePalette.amberText
        }
    }

    private var background: Color {
        switch badge {
        case .idle: return AutoEvolvePalette.slateFill
        case .running: return AutoEvolvePalette.greenFill
        case .stopping: return AutoEvolvePalette.amberFill
        }
    }

    private var border: Color {
        switch badge {
        case .idle: return AutoEvolvePalette.slateBorder
        case .running: return AutoEvolvePalette.greenBorder
        case .stopping: return AutoEvolvePalette.amberBorder
        }
    }

    var body: some View {
        HStack(spacing: 5) {
            Circle()
                .fill(foreground)
                .frame(width: 6, height: 6)
            Text(badge.label)
                .font(.caption.weight(.semibold))
                .foregroundStyle(foreground)
                .lineLimit(1)
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 3)
        .background(background, in: Capsule())
        .overlay(Capsule().strokeBorder(border, lineWidth: 0.8))
        .accessibilityIdentifier("autoEvolveSettingsBadge")
    }
}

// MARK: - Neutral DisclosureGroup Style

private struct NeutralDisclosureGroupStyle: DisclosureGroupStyle {
    let accessibilityId: String
    let accessibilityLabel: String

    func makeBody(configuration: Configuration) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.snappy(duration: 0.22)) {
                    configuration.isExpanded.toggle()
                }
            } label: {
                HStack(spacing: 8) {
                    configuration.label
                    Spacer(minLength: 4)
                    Image(systemName: configuration.isExpanded ? "chevron.up" : "chevron.down")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(AutoEvolvePalette.mutedInk)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(accessibilityLabel)
            .accessibilityValue(configuration.isExpanded ? "已展开" : "已折叠")
            .accessibilityIdentifier(accessibilityId)

            if configuration.isExpanded {
                Divider()
                    .overlay(AutoEvolvePalette.divider)
                    .padding(.vertical, 7)
                configuration.content
            }
        }
    }
}

// MARK: - Main Console View

struct AutoEvolveConsoleView: View {
    @EnvironmentObject private var space: Workspace
    @Environment(\.openURL) private var openURL

    @State private var scope: AutoEvolveScope = .all
    @State private var maxConcurrency: AutoEvolveConcurrencyOption = .dual
    @State private var laneMode: AutoEvolveLaneMode = .auto
    @State private var selectedLanes: [String] = AutoEvolveLastConfig.defaultSelectedLanes
    @State private var durationPreset: AutoEvolveDurationPreset = .m120
    @State private var customMinutes: Int = 180
    @State private var minQuotaPct: Int = AutoEvolvePresentation.defaultMinQuotaPct
    @State private var maxRounds: Int = AutoEvolvePresentation.defaultMaxRounds
    @State private var autoDecide: Bool = true
    @State private var focusPrompt: String = ""
    @State private var isAdvancedExpanded: Bool = false

    @State private var hasAppliedPrefill = false
    @State private var userEditedConfig = false

    private var effectiveConcurrency: Int {
        AutoEvolvePresentation.effectiveConcurrency(
            requested: maxConcurrency.rawValue,
            laneMode: laneMode.rawValue,
            selectedLanes: selectedLanes
        )
    }

    private var isConcurrencyConverged: Bool {
        laneMode == .custom && selectedLanes.count < maxConcurrency.rawValue
    }

    private var advancedSummaryDetails: String {
        AutoEvolvePresentation.advancedSummaryDetails(
            laneMode: laneMode,
            selectedLaneCount: selectedLanes.count,
            minQuotaPct: minQuotaPct,
            maxRounds: maxRounds,
            scope: scope
        )
    }

    private var advancedSummaryText: String {
        AutoEvolvePresentation.advancedSummaryText(
            laneMode: laneMode,
            selectedLaneCount: selectedLanes.count,
            minQuotaPct: minQuotaPct,
            maxRounds: maxRounds,
            scope: scope
        )
    }

    private var customMinutesBinding: Binding<Int> {
        Binding(
            get: { customMinutes },
            set: { newValue in
                userEditedConfig = true
                customMinutes = newValue
            }
        )
    }

    private var autoDecideBinding: Binding<Bool> {
        Binding(
            get: { autoDecide },
            set: { newValue in
                userEditedConfig = true
                autoDecide = newValue
            }
        )
    }

    private var focusPromptBinding: Binding<String> {
        Binding(
            get: { focusPrompt },
            set: { newValue in
                userEditedConfig = true
                focusPrompt = newValue
            }
        )
    }

    @State private var selectedSummaryRun: AutoEvolveRun?
    @State private var expandedHistoryId: String?
    @State private var showHistorySheet = false
    @State private var loading = false
    @State private var submitting = false
    @State private var stopping = false
    @State private var errorMessage: String?
    @State private var noticeMessage: String?
    @State private var now = Date()

    private var snapshot: AutoEvolveCurrentResponse {
        space.autoEvolveCurrent ?? AutoEvolveCurrentResponse()
    }

    private var historyRuns: [AutoEvolveRun] {
        AutoEvolveHistoryStore.merge(
            serverRecent: snapshot.recent,
            localCached: space.autoEvolveHistory
        )
    }

    private var phase: AutoEvolveConsolePhase {
        AutoEvolveConsolePhase.resolve(
            active: snapshot.active,
            selectedSummary: selectedSummaryRun
        )
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 8) {
                quotaBar

                if space.autoEvolveCurrent != nil && !snapshot.orcaOnline && space.network.isOnline {
                    mildNoticeRow(message: "本机 Orca 暂未连接，上线后将自动执行")
                        .accessibilityIdentifier("autoEvolveOrcaOfflineNotice")
                }

                if !space.network.isOnline {
                    alertBanner(
                        message: "当前处于离线状态，联网后可开启、刷新或停止自进化会话。",
                        isDanger: false
                    )
                    .accessibilityIdentifier("autoEvolveOfflineBanner")
                }

                if let errorMessage {
                    alertBanner(message: errorMessage, isDanger: true)
                        .accessibilityIdentifier("autoEvolveErrorBanner")
                }

                if let noticeMessage, !noticeMessage.trimmed.isEmpty {
                    alertBanner(message: noticeMessage, isDanger: false)
                        .accessibilityIdentifier("autoEvolveNoticeBanner")
                }

                switch phase {
                case .idle:
                    idleConfigContent
                case .running(let run):
                    activeRunContent(run, isStopping: false)
                case .stopping(let run):
                    activeRunContent(run, isStopping: true)
                case .stoppedSummary(let run):
                    stoppedSummaryContent(run)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 6)
            .padding(.bottom, 12)
        }
        .background(AutoEvolvePalette.background)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            pinnedActionBar
        }
        .navigationTitle("自进化")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button {
                    showHistorySheet = true
                } label: {
                    Image(systemName: "clock.arrow.circlepath")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(AutoEvolvePalette.secondaryInk)
                }
                .accessibilityLabel("历史战报")
                .accessibilityIdentifier("autoEvolveHistoryToolbarBtn")

                Button {
                    Task { await refresh(showSpinner: true) }
                } label: {
                    if loading {
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: "arrow.clockwise")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(AutoEvolvePalette.secondaryInk)
                    }
                }
                .disabled(loading)
                .accessibilityLabel("刷新自进化状态")
                .accessibilityIdentifier("autoEvolveRefreshBtn")
            }
        }
        .sheet(isPresented: $showHistorySheet) {
            AutoEvolveHistorySheet(
                runs: historyRuns,
                initialExpandedId: expandedHistoryId ?? historyRuns.first?.id,
                onOpenFullSummary: { run in
                    showHistorySheet = false
                    selectedSummaryRun = run
                }
            )
        }
        .preferredColorScheme(.light)
        .refreshable {
            await refresh(showSpinner: false)
        }
        .onAppear {
            applyLocalPrefillIfNeeded()
        }
        .task {
            space.loadLocalAutoEvolveHistory()
            applyLocalPrefillIfNeeded()
            await refresh(showSpinner: true)
        }
        .task(id: snapshot.active?.id) {
            guard snapshot.active != nil else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(15))
                now = Date()
            }
        }
    }

    // MARK: - Top Compact Quota Bar (Single Soft Layer, No Online Badge)

    private var quotaBar: some View {
        HStack(spacing: 0) {
            if snapshot.quotaHint.hasAnyValue {
                let items = quotaItems
                ForEach(Array(items.enumerated()), id: \.offset) { index, item in
                    if index > 0 {
                        Text("·")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(AutoEvolvePalette.placeholderInk)
                            .padding(.horizontal, 8)
                    }
                    HStack(spacing: 4) {
                        Text(item.label)
                            .font(.caption)
                            .foregroundStyle(AutoEvolvePalette.mutedInk)
                        Text("\(item.value)%")
                            .font(.caption.weight(.semibold).monospacedDigit())
                            .foregroundStyle(item.value <= minQuotaPct ? AutoEvolvePalette.amberText : AutoEvolvePalette.ink)
                    }
                    .lineLimit(1)
                }
                Spacer(minLength: 0)
            } else {
                Text("额度同步中")
                    .font(.caption)
                    .foregroundStyle(AutoEvolvePalette.mutedInk)
                Spacer(minLength: 0)
            }
        }
        .padding(.horizontal, 12)
        .frame(maxWidth: .infinity, minHeight: 34, alignment: .leading)
        .background(
            AutoEvolvePalette.quotaStripFill,
            in: RoundedRectangle(cornerRadius: 10, style: .continuous)
        )
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("autoEvolveQuotaBar")
    }

    private var quotaItems: [(label: String, value: Int)] {
        var list: [(String, Int)] = []
        if let agyW = snapshot.quotaHint.agyWeeklyRemainPct {
            list.append(("AGY 周", agyW))
        }
        if let agy5 = snapshot.quotaHint.agyFiveHourRemainPct {
            list.append(("5h", agy5))
        }
        if let codex = snapshot.quotaHint.codexRemainPct {
            list.append(("Codex", codex))
        }
        return list
    }

    private func mildNoticeRow(message: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "info.circle")
                .font(.caption)
                .foregroundStyle(AutoEvolvePalette.amberText)
            Text(message)
                .font(.caption)
                .foregroundStyle(AutoEvolvePalette.amberText)
                .lineLimit(1)
                .minimumScaleFactor(0.88)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 7)
        .background(
            AutoEvolvePalette.amberFill,
            in: RoundedRectangle(cornerRadius: 9, style: .continuous)
        )
    }

    private func alertBanner(message: String, isDanger: Bool) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: isDanger ? "exclamationmark.triangle.fill" : "info.circle.fill")
                .font(.subheadline)
                .foregroundStyle(isDanger ? AutoEvolvePalette.dangerPressed : AutoEvolvePalette.amberText)
                .padding(.top, 1)
            Text(message)
                .font(.footnote)
                .foregroundStyle(isDanger ? AutoEvolvePalette.dangerPressed : AutoEvolvePalette.amberText)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(
            isDanger ? AutoEvolvePalette.dangerSoft : AutoEvolvePalette.amberFill,
            in: RoundedRectangle(cornerRadius: 12, style: .continuous)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(
                    isDanger ? AutoEvolvePalette.dangerBorder : AutoEvolvePalette.amberBorder,
                    lineWidth: 0.85
                )
        )
    }

    // MARK: - 1. Idle / Minimal Progressive-Disclosure Configuration

    private var idleConfigContent: some View {
        VStack(alignment: .leading, spacing: 8) {
            // 主配置卡：运行时长 + 并发线程 + 1 行可选备注
            VStack(alignment: .leading, spacing: 8) {
                // 运行时长
                VStack(alignment: .leading, spacing: 6) {
                    Text("运行时长")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(AutoEvolvePalette.ink)

                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 5) {
                            ForEach(AutoEvolveDurationPreset.allCases) { preset in
                                neutralChoiceChip(
                                    title: preset.label,
                                    selected: durationPreset == preset,
                                    horizontalPadding: 9,
                                    fillWidth: false,
                                    id: "autoEvolveDuration-\(preset.rawValue)"
                                ) {
                                    userEditedConfig = true
                                    durationPreset = preset
                                }
                            }
                        }
                    }

                    if durationPreset == .custom {
                        HStack {
                            Text("自定义时长")
                                .font(.caption)
                                .foregroundStyle(AutoEvolvePalette.mutedInk)
                            Spacer()
                            Stepper(
                                value: customMinutesBinding,
                                in: AutoEvolvePresentation.durationMinutesRange,
                                step: 15
                            ) {
                                Text("\(customMinutes) 分钟")
                                    .font(.caption.weight(.semibold).monospacedDigit())
                                    .foregroundStyle(AutoEvolvePalette.ink)
                            }
                            .fixedSize()
                        }
                        .padding(.top, 2)
                    }
                }

                Divider().overlay(AutoEvolvePalette.divider)

                // 并发线程（1 / 2 / 4 / 6 线程）
                VStack(alignment: .leading, spacing: 6) {
                    Text("并发线程")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(AutoEvolvePalette.ink)

                    HStack(spacing: 6) {
                        ForEach(AutoEvolveConcurrencyOption.allCases) { option in
                            neutralChoiceChip(
                                title: option.label,
                                selected: maxConcurrency == option,
                                horizontalPadding: 6,
                                fillWidth: true,
                                height: 31,
                                id: "autoEvolveConcurrency-\(option.rawValue)"
                            ) {
                                userEditedConfig = true
                                maxConcurrency = option
                            }
                        }
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("autoEvolveConcurrencySegment")
                }

                Divider().overlay(AutoEvolvePalette.divider)

                // 1 行可选备注输入
                TextField(
                    "",
                    text: focusPromptBinding,
                    prompt: Text("备注本轮关注重点（选填）")
                        .foregroundStyle(AutoEvolvePalette.placeholderInk),
                    axis: .horizontal
                )
                .lineLimit(1)
                .font(.footnote)
                .foregroundStyle(AutoEvolvePalette.ink)
                .padding(.horizontal, 10)
                .frame(height: 34)
                .background(
                    AutoEvolvePalette.surfaceSub,
                    in: RoundedRectangle(cornerRadius: 9, style: .continuous)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .strokeBorder(AutoEvolvePalette.cardBorder, lineWidth: 0.75)
                )
                .accessibilityIdentifier("autoEvolveFocusPromptField")
            }
            .padding(.horizontal, 13)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                AutoEvolvePalette.card,
                in: RoundedRectangle(cornerRadius: 14, style: .continuous)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(AutoEvolvePalette.cardBorder, lineWidth: 0.85)
            )

            // 默认折叠的 1 行 DisclosureGroup（展开零功能缩减）
            advancedSettingsCard

            // 有历史记录时展示紧凑中性回看卡；无记录时保持首屏极简留白
            if !historyRuns.isEmpty {
                historyRecapCard
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("autoEvolveIdlePanel")
    }

    private var advancedSettingsCard: some View {
        DisclosureGroup(isExpanded: $isAdvancedExpanded) {
            advancedSettingsContent
        } label: {
            (Text("高级设置")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(AutoEvolvePalette.ink)
             + Text(" · \(advancedSummaryDetails)")
                .font(.caption)
                .foregroundStyle(AutoEvolvePalette.mutedInk))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .disclosureGroupStyle(
            NeutralDisclosureGroupStyle(
                accessibilityId: "autoEvolveAdvancedToggle",
                accessibilityLabel: advancedSummaryText
            )
        )
        .padding(.horizontal, 13)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            AutoEvolvePalette.card,
            in: RoundedRectangle(cornerRadius: 14, style: .continuous)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(AutoEvolvePalette.cardBorder, lineWidth: 0.85)
        )
    }

    private var advancedSettingsContent: some View {
        VStack(alignment: .leading, spacing: 7) {
            // 1. 演进方向（智能分轨 / 自选方向 + 6 方向胶囊）
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 8) {
                    Text("演进方向")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(AutoEvolvePalette.ink)
                    Spacer(minLength: 4)
                    HStack(spacing: 5) {
                        ForEach(AutoEvolveLaneMode.allCases) { mode in
                            neutralChoiceChip(
                                title: mode.label,
                                selected: laneMode == mode,
                                horizontalPadding: 9,
                                fillWidth: false,
                                height: 25,
                                font: .caption2,
                                id: "autoEvolveLaneMode-\(mode.rawValue)"
                            ) {
                                userEditedConfig = true
                                laneMode = mode
                                if mode == .custom && selectedLanes.isEmpty {
                                    selectedLanes = AutoEvolveLastConfig.defaultSelectedLanes
                                }
                            }
                        }
                    }
                }

                LazyVGrid(
                    columns: [GridItem(.flexible(), spacing: 6), GridItem(.flexible(), spacing: 6)],
                    spacing: 5
                ) {
                    ForEach(AutoEvolvePresentation.orthogonalLanes) { lane in
                        let isSelected = laneMode == .custom && selectedLanes.contains(lane.id)
                        let isAutoPreview = laneMode == .auto
                        Button {
                            toggleLaneSelection(lane.id)
                        } label: {
                            HStack(spacing: 5) {
                                Circle()
                                    .fill(
                                        isSelected
                                            ? AutoEvolvePalette.ink
                                            : (isAutoPreview ? AutoEvolvePalette.placeholderInk.opacity(0.65) : AutoEvolvePalette.slateBorder)
                                    )
                                    .frame(width: 5, height: 5)
                                Text(lane.label)
                                    .font(.caption.weight(isSelected ? .semibold : .regular))
                                    .foregroundStyle(isSelected ? AutoEvolvePalette.ink : AutoEvolvePalette.secondaryInk)
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.85)
                                Spacer(minLength: 2)
                                if isSelected {
                                    Image(systemName: "checkmark")
                                        .font(.system(size: 10, weight: .bold))
                                        .foregroundStyle(AutoEvolvePalette.ink)
                                }
                            }
                            .padding(.horizontal, 9)
                            .frame(maxWidth: .infinity, minHeight: 28, alignment: .leading)
                            .background(
                                isSelected ? AutoEvolvePalette.selectedFill : AutoEvolvePalette.card,
                                in: Capsule()
                            )
                            .overlay(
                                Capsule().strokeBorder(
                                    isSelected ? AutoEvolvePalette.selectedBorder : AutoEvolvePalette.cardBorder,
                                    lineWidth: isSelected ? 1.0 : 0.75
                                )
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(isSelected ? .isSelected : [])
                        .accessibilityIdentifier("autoEvolveLane-\(lane.id)")
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("autoEvolveLaneGrid")

                if isConcurrencyConverged {
                    HStack(alignment: .firstTextBaseline, spacing: 5) {
                        Image(systemName: "info.circle")
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(AutoEvolvePalette.amberText)
                        Text("已选 \(selectedLanes.count) 个方向，实际按 \(effectiveConcurrency) 线程执行")
                            .font(.caption2)
                            .foregroundStyle(AutoEvolvePalette.amberText)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .accessibilityIdentifier("autoEvolveConcurrencyConvergenceHint")
                }
            }

            Divider().overlay(AutoEvolvePalette.divider)

            // 2. 额度留底 & 最大轮次（双列并排）
            HStack(alignment: .top, spacing: 10) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("额度留底")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(AutoEvolvePalette.ink)
                    HStack(spacing: 4) {
                        ForEach(AutoEvolvePresentation.quotaFloorPresets, id: \.self) { pct in
                            neutralChoiceChip(
                                title: "\(pct)%",
                                selected: minQuotaPct == pct,
                                horizontalPadding: 4,
                                fillWidth: true,
                                height: 28,
                                id: "autoEvolveQuota-\(pct)"
                            ) {
                                userEditedConfig = true
                                minQuotaPct = pct
                            }
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                VStack(alignment: .leading, spacing: 4) {
                    Text("最大轮次")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(AutoEvolvePalette.ink)
                    HStack(spacing: 4) {
                        ForEach(AutoEvolvePresentation.roundPresets, id: \.self) { rounds in
                            neutralChoiceChip(
                                title: "\(rounds) 轮",
                                selected: maxRounds == rounds,
                                horizontalPadding: 4,
                                fillWidth: true,
                                height: 28,
                                id: "autoEvolveRounds-\(rounds)"
                            ) {
                                userEditedConfig = true
                                maxRounds = rounds
                            }
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }

            Divider().overlay(AutoEvolvePalette.divider)

            // 3. 端侧范围（全端 / 仅 Web / 仅 iOS）
            VStack(alignment: .leading, spacing: 4) {
                Text("端侧范围")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(AutoEvolvePalette.ink)
                HStack(spacing: 6) {
                    ForEach(AutoEvolvePresentation.consoleSelectableScopes) { option in
                        neutralChoiceChip(
                            title: option.minimalLabel,
                            selected: scope == option,
                            horizontalPadding: 6,
                            fillWidth: true,
                            height: 28,
                            id: "autoEvolveScope-\(option.rawValue)"
                        ) {
                            userEditedConfig = true
                            scope = option
                        }
                    }
                }
            }

            Divider().overlay(AutoEvolvePalette.divider)

            // 4. 自主决策（中性开关，无蓝/绿块）
            Toggle(isOn: autoDecideBinding) {
                Text("自主决策")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(AutoEvolvePalette.ink)
            }
            .tint(AutoEvolvePalette.selectedBorder)
            .accessibilityIdentifier("autoEvolveAutoDecideToggle")
        }
    }

    private func toggleLaneSelection(_ laneId: String) {
        userEditedConfig = true
        if laneMode == .auto {
            laneMode = .custom
            selectedLanes = [laneId]
            return
        }
        if let idx = selectedLanes.firstIndex(of: laneId) {
            if selectedLanes.count > 1 {
                selectedLanes.remove(at: idx)
            }
        } else {
            selectedLanes.append(laneId)
        }
    }

    private var historyRecapCard: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 6) {
                Image(systemName: "clock.arrow.circlepath")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(AutoEvolvePalette.secondaryInk)
                Text("历史战报")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(AutoEvolvePalette.ink)
                Spacer()
                Button {
                    showHistorySheet = true
                } label: {
                    HStack(spacing: 3) {
                        Text("共 \(historyRuns.count) 份")
                            .font(.caption.weight(.medium).monospacedDigit())
                        Image(systemName: "chevron.right")
                            .font(.caption2.weight(.semibold))
                    }
                    .foregroundStyle(AutoEvolvePalette.mutedInk)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("autoEvolveOpenHistorySheetBtn")
            }

            VStack(spacing: 8) {
                ForEach(historyRuns.prefix(3)) { run in
                    historyCompactRow(run)
                }
            }
        }
        .cardContainer()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("autoEvolveHistoryCard")
    }

    private func historyCompactRow(_ run: AutoEvolveRun) -> some View {
        let isExpanded = expandedHistoryId == run.id
        let reasonText = AutoEvolvePresentation.formatStopReason(run.stopReason)
        let lines = formattedSummaryLines(for: run)

        return VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(.snappy(duration: 0.2)) {
                    expandedHistoryId = isExpanded ? nil : run.id
                }
            } label: {
                HStack(alignment: .center, spacing: 8) {
                    statusPill(for: run.status)

                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 5) {
                            Text(run.scope.minimalLabel)
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(AutoEvolvePalette.ink)
                            Text("· \(run.currentRound)/\(run.maxRounds) 轮 · \(run.deliveredPrs.count) PR")
                                .font(.caption.monospacedDigit())
                                .foregroundStyle(AutoEvolvePalette.secondaryInk)
                                .lineLimit(1)
                        }
                        HStack(spacing: 6) {
                            Text(AutoEvolvePresentation.formatDateTimeShort(run.endedAt ?? run.updatedAt))
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(AutoEvolvePalette.mutedInk)
                            if !reasonText.isEmpty {
                                Text(reasonText)
                                    .font(.caption2)
                                    .foregroundStyle(AutoEvolvePalette.mutedInk)
                                    .lineLimit(1)
                            }
                        }
                    }

                    Spacer(minLength: 4)

                    Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(AutoEvolvePalette.mutedInk)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("autoEvolveHistoryRow-\(run.id)")

            if isExpanded {
                VStack(alignment: .leading, spacing: 7) {
                    Divider().overlay(AutoEvolvePalette.divider)

                    if !run.deliveredPrs.isEmpty {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 6) {
                                ForEach(run.deliveredPrs.prefix(4)) { pr in
                                    Text("#\(pr.number) \(pr.title)")
                                        .font(.caption2.weight(.semibold))
                                        .foregroundStyle(AutoEvolvePalette.secondaryInk)
                                        .padding(.horizontal, 8)
                                        .padding(.vertical, 3)
                                        .background(AutoEvolvePalette.slateFill, in: Capsule())
                                        .lineLimit(1)
                                }
                            }
                        }
                    }

                    ForEach(Array(lines.prefix(3).enumerated()), id: \.offset) { _, line in
                        HStack(alignment: .top, spacing: 6) {
                            Circle()
                                .fill(AutoEvolvePalette.placeholderInk)
                                .frame(width: 4.5, height: 4.5)
                                .padding(.top, 5.5)
                            Text(line)
                                .font(.caption)
                                .foregroundStyle(AutoEvolvePalette.secondaryInk)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }

                    Button {
                        selectedSummaryRun = run
                    } label: {
                        HStack(spacing: 4) {
                            Text("查看完整战报")
                                .font(.caption.weight(.semibold))
                            Image(systemName: "arrow.right")
                                .font(.caption2.weight(.semibold))
                        }
                        .foregroundStyle(AutoEvolvePalette.ink)
                    }
                    .buttonStyle(.plain)
                    .padding(.top, 2)
                    .accessibilityIdentifier("autoEvolveRecentSummaryBtn")
                }
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 9)
        .background(AutoEvolvePalette.surfaceSub, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .strokeBorder(isExpanded ? AutoEvolvePalette.selectedBorder : AutoEvolvePalette.divider, lineWidth: 0.85)
        )
    }

    // MARK: - 2. Running / Stopping State

    private func activeRunContent(_ run: AutoEvolveRun, isStopping: Bool) -> some View {
        let progress = run.maxRounds > 0
            ? min(1.0, max(0.0, Double(run.currentRound) / Double(run.maxRounds)))
            : 0.0

        return VStack(alignment: .leading, spacing: 10) {
            // 实时状态 + KPI 卡片
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 8) {
                    HStack(spacing: 6) {
                        Circle()
                            .fill(isStopping ? AutoEvolvePalette.amberText : AutoEvolvePalette.greenText)
                            .frame(width: 7, height: 7)
                        Text(isStopping ? "正在收口…" : "运行中")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(isStopping ? AutoEvolvePalette.amberText : AutoEvolvePalette.greenText)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .background(
                        isStopping ? AutoEvolvePalette.amberFill : AutoEvolvePalette.greenFill,
                        in: Capsule()
                    )
                    .overlay(
                        Capsule().strokeBorder(
                            isStopping ? AutoEvolvePalette.amberBorder : AutoEvolvePalette.greenBorder,
                            lineWidth: 0.85
                        )
                    )
                    .accessibilityIdentifier("autoEvolveLiveStatusBadge")

                    Text(run.scope.minimalLabel)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(AutoEvolvePalette.secondaryInk)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(AutoEvolvePalette.slateFill, in: Capsule())

                    Text("\(run.effectiveConcurrencyCount) 线程")
                        .font(.caption2.weight(.semibold).monospacedDigit())
                        .foregroundStyle(AutoEvolvePalette.secondaryInk)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3.5)
                        .background(AutoEvolvePalette.slateFill, in: Capsule())
                        .accessibilityIdentifier("autoEvolveActiveConcurrencyBadge")

                    if run.autoDecide {
                        Text("自主决策")
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(AutoEvolvePalette.mutedInk)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 3.5)
                            .background(AutoEvolvePalette.slateFill, in: Capsule())
                    }
                    Spacer()
                }

                // 3 列核心指标
                HStack(spacing: 8) {
                    kpiTile(
                        label: "轮次进度",
                        value: "\(run.currentRound) / \(run.maxRounds) 轮",
                        sub: "留底 \(run.minQuotaPct)%",
                        id: "autoEvolveRoundProgress"
                    )
                    kpiTile(
                        label: "剩余时长",
                        value: AutoEvolvePresentation.formatRemainingCountdown(stopAt: run.stopAt, now: now),
                        sub: "截止 \(AutoEvolvePresentation.formatClock(run.stopAt))",
                        id: "autoEvolveRemainingTime"
                    )
                    kpiTile(
                        label: "已交付 PR",
                        value: "\(run.deliveredPrs.count) 个",
                        sub: "始于 \(AutoEvolvePresentation.formatClock(run.startedAt))",
                        id: "autoEvolvePrCount"
                    )
                }

                // 轮次进度条（中性深灰，保持单焦点红急停按钮）
                VStack(alignment: .leading, spacing: 4) {
                    GeometryReader { geo in
                        ZStack(alignment: .leading) {
                            Capsule()
                                .fill(AutoEvolvePalette.slateFill)
                                .frame(height: 6)
                            Capsule()
                                .fill(isStopping ? AutoEvolvePalette.amberText : AutoEvolvePalette.secondaryInk)
                                .frame(width: max(12, geo.size.width * progress), height: 6)
                        }
                    }
                    .frame(height: 6)

                    if let focus = run.focusPrompt?.trimmed, !focus.isEmpty {
                        HStack(spacing: 6) {
                            Text("备注")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(AutoEvolvePalette.secondaryInk)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(AutoEvolvePalette.slateFill, in: Capsule())
                            Text(focus)
                                .font(.caption)
                                .foregroundStyle(AutoEvolvePalette.secondaryInk)
                                .lineLimit(2)
                        }
                        .padding(.top, 2)
                    }
                }
            }
            .cardContainer()

            // 并行泳道紧凑列表
            if !run.laneStates.isEmpty {
                parallelLanesCard(run, isStopping: isStopping)
            }

            // 已交付 PR 列表
            deliveredPrsCard(run.deliveredPrs, emptyText: "暂未合入新 PR，正在推进中…")

            // 中文短徽章时间线
            timelineCard(run.events)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("autoEvolveRunningPanel")
    }

    private func parallelLanesCard(_ run: AutoEvolveRun, isStopping: Bool) -> some View {
        let activeCount = run.laneStates.filter { $0.status == .running || $0.status == .stopping }.count
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Text("并行方向")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(AutoEvolvePalette.ink)
                Spacer()
                Text("\(activeCount)/\(run.laneStates.count) 运行 · \(run.resolvedLaneMode.label)")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(AutoEvolvePalette.mutedInk)
            }

            VStack(spacing: 0) {
                ForEach(Array(run.laneStates.enumerated()), id: \.element.id) { index, laneState in
                    if index > 0 {
                        Divider()
                            .overlay(AutoEvolvePalette.divider)
                            .padding(.vertical, 7)
                    }
                    parallelLaneRow(laneState, isRunStopping: isStopping)
                }
            }
        }
        .cardContainer()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("autoEvolveParallelLanesCard")
    }

    private func parallelLaneRow(_ state: AutoEvolveLaneStateDto, isRunStopping: Bool) -> some View {
        let displayStatus: AutoEvolveLaneStatus = (isRunStopping && state.status.isActive) ? .stopping : state.status
        let dotColor = laneStatusDotColor(displayStatus)
        let textColor = laneStatusTextColor(displayStatus)

        return VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .center, spacing: 7) {
                Circle()
                    .fill(dotColor)
                    .frame(width: 7, height: 7)

                Text(state.label)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(AutoEvolvePalette.ink)
                    .lineLimit(1)

                Text(displayStatus.label)
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(textColor)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(laneStatusBgColor(displayStatus), in: Capsule())

                Spacer(minLength: 4)

                Text("\(state.mergedPrCount) PR")
                    .font(.caption2.weight(.semibold).monospacedDigit())
                    .foregroundStyle(state.mergedPrCount > 0 ? AutoEvolvePalette.ink : AutoEvolvePalette.mutedInk)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2.5)
                    .background(
                        state.mergedPrCount > 0 ? AutoEvolvePalette.selectedFill : AutoEvolvePalette.slateFill,
                        in: Capsule()
                    )
            }

            if let task = state.currentTask?.trimmed, !task.isEmpty {
                Text(task)
                    .font(.caption)
                    .foregroundStyle(AutoEvolvePalette.secondaryInk)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.leading, 14)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("autoEvolveLaneRow-\(state.lane)")
    }

    private func laneStatusDotColor(_ status: AutoEvolveLaneStatus) -> Color {
        switch status {
        case .queued: return AutoEvolvePalette.placeholderInk
        case .running: return AutoEvolvePalette.greenText
        case .stopping: return AutoEvolvePalette.amberText
        case .stopped: return AutoEvolvePalette.mutedInk
        case .completed: return AutoEvolvePalette.ink
        case .failed: return AutoEvolvePalette.dangerFill
        }
    }

    private func laneStatusTextColor(_ status: AutoEvolveLaneStatus) -> Color {
        switch status {
        case .queued: return AutoEvolvePalette.mutedInk
        case .running: return AutoEvolvePalette.greenText
        case .stopping: return AutoEvolvePalette.amberText
        case .stopped: return AutoEvolvePalette.secondaryInk
        case .completed: return AutoEvolvePalette.ink
        case .failed: return AutoEvolvePalette.dangerPressed
        }
    }

    private func laneStatusBgColor(_ status: AutoEvolveLaneStatus) -> Color {
        switch status {
        case .queued, .stopped: return AutoEvolvePalette.slateFill
        case .running: return AutoEvolvePalette.greenFill
        case .stopping: return AutoEvolvePalette.amberFill
        case .completed: return AutoEvolvePalette.selectedFill
        case .failed: return AutoEvolvePalette.dangerSoft
        }
    }

    // MARK: - 3. Stopped / Completed Summary State

    private func stoppedSummaryContent(_ run: AutoEvolveRun) -> some View {
        let stopReasonText = AutoEvolvePresentation.formatStopReason(run.stopReason)

        return VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    statusPill(for: run.status)
                        .accessibilityIdentifier("autoEvolveSummaryStatusBadge")

                    if !stopReasonText.isEmpty {
                        Text(stopReasonText)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(AutoEvolvePalette.secondaryInk)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 4)
                            .background(AutoEvolvePalette.slateFill, in: Capsule())
                            .overlay(Capsule().strokeBorder(AutoEvolvePalette.slateBorder, lineWidth: 0.75))
                            .accessibilityIdentifier("autoEvolveStopReasonBadge")
                    }
                    Spacer()
                }

                HStack(spacing: 8) {
                    kpiTile(
                        label: "完成轮次",
                        value: "\(run.currentRound) / \(run.maxRounds) 轮",
                        sub: run.scope.minimalLabel,
                        id: "autoEvolveSummaryRounds"
                    )
                    kpiTile(
                        label: "交付 PR",
                        value: "\(run.deliveredPrs.count) 个",
                        sub: "留底 \(run.minQuotaPct)%",
                        id: "autoEvolveSummaryPrCount"
                    )
                    kpiTile(
                        label: "收口时刻",
                        value: AutoEvolvePresentation.formatClock(run.endedAt ?? run.updatedAt),
                        sub: "始于 \(AutoEvolvePresentation.formatClock(run.startedAt))",
                        id: "autoEvolveSummaryTime"
                    )
                }
            }
            .cardContainer()

            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: "doc.text")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(AutoEvolvePalette.secondaryInk)
                    Text("收口战报")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(AutoEvolvePalette.ink)
                    Spacer()
                }

                let lines = formattedSummaryLines(for: run)
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                        HStack(alignment: .top, spacing: 7) {
                            Circle()
                                .fill(AutoEvolvePalette.placeholderInk)
                                .frame(width: 5, height: 5)
                                .padding(.top, 7)
                            Text(line)
                                .font(.footnote)
                                .foregroundStyle(AutoEvolvePalette.secondaryInk)
                                .lineSpacing(3.5)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .padding(11)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(AutoEvolvePalette.surfaceSub, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(AutoEvolvePalette.cardBorder, lineWidth: 0.75)
                )
            }
            .cardContainer()
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("autoEvolveSummaryCard")

            deliveredPrsCard(run.deliveredPrs, emptyText: "本次会话未产生已合入 PR。")

            if !run.events.isEmpty {
                timelineCard(Array(run.events.suffix(4)))
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("autoEvolveStoppedPanel")
    }

    // MARK: - Shared Cards

    private func deliveredPrsCard(_ prs: [AutoEvolveDeliveredPr], emptyText: String) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack {
                Text("已交付 PR")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(AutoEvolvePalette.ink)
                Spacer()
                Text("\(prs.count) 个")
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .foregroundStyle(AutoEvolvePalette.mutedInk)
            }

            if prs.isEmpty {
                Text(emptyText)
                    .font(.footnote)
                    .foregroundStyle(AutoEvolvePalette.mutedInk)
                    .padding(.vertical, 4)
            } else {
                VStack(spacing: 7) {
                    ForEach(prs) { pr in
                        HStack(alignment: .center, spacing: 8) {
                            Text("#\(pr.number)")
                                .font(.caption.weight(.bold).monospacedDigit())
                                .foregroundStyle(AutoEvolvePalette.secondaryInk)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3)
                                .background(AutoEvolvePalette.slateFill, in: Capsule())

                            Text(pr.title)
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(AutoEvolvePalette.ink)
                                .lineLimit(2)
                                .frame(maxWidth: .infinity, alignment: .leading)

                            if !pr.shortSha.isEmpty {
                                Text(pr.shortSha)
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(AutoEvolvePalette.mutedInk)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2.5)
                                    .background(AutoEvolvePalette.slateFill, in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                            }

                            if let url = URL(string: pr.url), url.scheme == "https" {
                                Button {
                                    openURL(url)
                                } label: {
                                    Image(systemName: "arrow.up.right.square")
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(AutoEvolvePalette.secondaryInk)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("打开 PR #\(pr.number)")
                            }
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 8)
                        .background(AutoEvolvePalette.surfaceSub, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .strokeBorder(AutoEvolvePalette.divider, lineWidth: 0.75)
                        )
                    }
                }
            }
        }
        .cardContainer()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("autoEvolvePrListCard")
    }

    private func timelineCard(_ events: [AutoEvolveEvent]) -> some View {
        let reversed = Array(events.reversed())
        return VStack(alignment: .leading, spacing: 9) {
            HStack {
                Text("执行时间线")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(AutoEvolvePalette.ink)
                Spacer()
                Text("\(events.count) 条")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(AutoEvolvePalette.mutedInk)
            }

            if reversed.isEmpty {
                Text("等待首条心跳事件上报…")
                    .font(.footnote)
                    .foregroundStyle(AutoEvolvePalette.mutedInk)
                    .padding(.vertical, 4)
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(reversed) { event in
                        HStack(alignment: .top, spacing: 8) {
                            Text(AutoEvolvePresentation.formatClock(event.at))
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(AutoEvolvePalette.mutedInk)
                                .frame(width: 36, alignment: .leading)
                                .padding(.top, 2)

                            Text(AutoEvolvePresentation.formatEventStage(event.stage))
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(stageColor(event.stage))
                                .padding(.horizontal, 7)
                                .padding(.vertical, 2.5)
                                .background(stageFill(event.stage), in: Capsule())
                                .fixedSize()

                            Text(event.summary)
                                .font(.caption)
                                .foregroundStyle(AutoEvolvePalette.secondaryInk)
                                .lineSpacing(3)
                                .fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
            }
        }
        .cardContainer()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("autoEvolveTimelineCard")
    }

    // MARK: - Pinned Bottom Action Bar (Single-Focus CTA)

    @ViewBuilder
    private var pinnedActionBar: some View {
        VStack(spacing: 0) {
            LinearGradient(
                colors: [AutoEvolvePalette.background.opacity(0), AutoEvolvePalette.background],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: 10)
            .allowsHitTesting(false)

            VStack(spacing: 0) {
                Divider().overlay(AutoEvolvePalette.cardBorder)
                Group {
                    switch phase {
                    case .idle:
                        Button {
                            Task { await startRun() }
                        } label: {
                            HStack(spacing: 8) {
                                if submitting {
                                    ProgressView().tint(.white)
                                }
                                Text(submitting ? "正在开始…" : "开始自进化")
                                    .font(.headline)
                            }
                            .foregroundStyle(.white)
                            .frame(maxWidth: .infinity)
                            .frame(height: 48)
                            .background(
                                (submitting || !space.network.isOnline)
                                    ? AutoEvolvePalette.brand.opacity(0.45)
                                    : AutoEvolvePalette.brand,
                                in: RoundedRectangle(cornerRadius: 13, style: .continuous)
                            )
                        }
                        .buttonStyle(.plain)
                        .disabled(submitting || !space.network.isOnline)
                        .accessibilityIdentifier("autoEvolveStartButton")

                    case .running(let run), .stopping(let run):
                        let isStoppingState = run.status == .stopping
                        Button {
                            let feedback = UINotificationFeedbackGenerator()
                            feedback.prepare()
                            feedback.notificationOccurred(.warning)
                            Task { await stopRun(run) }
                        } label: {
                            HStack(spacing: 8) {
                                if stopping {
                                    ProgressView().tint(.white)
                                } else {
                                    Image(systemName: "stop.circle.fill")
                                        .font(.body.weight(.bold))
                                }
                                Text(
                                    stopping
                                        ? "正在停止…"
                                        : (isStoppingState ? "确认急停" : "一键急停")
                                )
                                .font(.headline.weight(.bold))
                            }
                            .foregroundStyle(.white)
                            .frame(maxWidth: .infinity)
                            .frame(height: 50)
                            .background(
                                stopping ? AutoEvolvePalette.dangerPressed : AutoEvolvePalette.dangerFill,
                                in: RoundedRectangle(cornerRadius: 13, style: .continuous)
                            )
                        }
                        .buttonStyle(KillSwitchButtonStyle())
                        .disabled(stopping || !space.network.isOnline)
                        .accessibilityIdentifier("autoEvolveKillSwitchButton")

                    case .stoppedSummary:
                        Button {
                            errorMessage = nil
                            noticeMessage = nil
                            selectedSummaryRun = nil
                        } label: {
                            Text("再次开始")
                                .font(.headline)
                                .foregroundStyle(.white)
                                .frame(maxWidth: .infinity)
                                .frame(height: 48)
                                .background(
                                    AutoEvolvePalette.brand,
                                    in: RoundedRectangle(cornerRadius: 13, style: .continuous)
                                )
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("autoEvolveRestartButton")
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
            }
            .background(AutoEvolvePalette.card)
        }
    }

    // MARK: - Helpers

    private func neutralChoiceChip(
        title: String,
        selected: Bool,
        horizontalPadding: CGFloat = 9,
        fillWidth: Bool = false,
        height: CGFloat = 30,
        font: Font = .caption,
        id: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Text(title)
                .font(font.weight(selected ? .semibold : .medium).monospacedDigit())
                .foregroundStyle(selected ? AutoEvolvePalette.ink : AutoEvolvePalette.mutedInk)
                .lineLimit(1)
                .minimumScaleFactor(0.85)
                .padding(.horizontal, horizontalPadding)
                .frame(maxWidth: fillWidth ? .infinity : nil, minHeight: height)
                .background(
                    selected ? AutoEvolvePalette.selectedFill : AutoEvolvePalette.card,
                    in: Capsule()
                )
                .overlay(
                    Capsule().strokeBorder(
                        selected ? AutoEvolvePalette.selectedBorder : AutoEvolvePalette.cardBorder,
                        lineWidth: selected ? 1.0 : 0.75
                    )
                )
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier(id)
    }

    private func kpiTile(label: String, value: String, sub: String, id: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label)
                .font(.caption2)
                .foregroundStyle(AutoEvolvePalette.mutedInk)
            Text(value)
                .font(.subheadline.weight(.bold).monospacedDigit())
                .foregroundStyle(AutoEvolvePalette.ink)
                .lineLimit(1)
                .minimumScaleFactor(0.85)
                .accessibilityIdentifier(id)
            Text(sub)
                .font(.caption2.monospacedDigit())
                .foregroundStyle(AutoEvolvePalette.mutedInk)
                .lineLimit(1)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(AutoEvolvePalette.surfaceSub, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(AutoEvolvePalette.cardBorder, lineWidth: 0.75)
        )
    }

    private func statusPill(for status: AutoEvolveStatus) -> some View {
        let fg: Color
        let bg: Color
        let border: Color
        switch status {
        case .completed:
            fg = AutoEvolvePalette.greenText
            bg = AutoEvolvePalette.greenFill
            border = AutoEvolvePalette.greenBorder
        case .stopped:
            fg = AutoEvolvePalette.amberText
            bg = AutoEvolvePalette.amberFill
            border = AutoEvolvePalette.amberBorder
        case .failed:
            fg = AutoEvolvePalette.dangerPressed
            bg = AutoEvolvePalette.dangerSoft
            border = AutoEvolvePalette.dangerBorder
        default:
            fg = AutoEvolvePalette.secondaryInk
            bg = AutoEvolvePalette.slateFill
            border = AutoEvolvePalette.slateBorder
        }
        return HStack(spacing: 5) {
            Circle().fill(fg).frame(width: 6, height: 6)
            Text(status.label)
                .font(.caption.weight(.semibold))
                .foregroundStyle(fg)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 4)
        .background(bg, in: Capsule())
        .overlay(Capsule().strokeBorder(border, lineWidth: 0.85))
    }

    private func stageColor(_ stage: String) -> Color {
        switch stage.trimmed.uppercased() {
        case "MANUAL_STOP", "FAILED": return AutoEvolvePalette.dangerPressed
        case "QUOTA_FLOOR_REACHED", "ORCA_OFFLINE", "STOPPING", "STOPPED": return AutoEvolvePalette.amberText
        case "COMPLETED", "STARTED": return AutoEvolvePalette.greenText
        default: return AutoEvolvePalette.secondaryInk
        }
    }

    private func stageFill(_ stage: String) -> Color {
        switch stage.trimmed.uppercased() {
        case "MANUAL_STOP", "FAILED": return AutoEvolvePalette.dangerSoft
        case "QUOTA_FLOOR_REACHED", "ORCA_OFFLINE", "STOPPING", "STOPPED": return AutoEvolvePalette.amberFill
        case "COMPLETED", "STARTED": return AutoEvolvePalette.greenFill
        default: return AutoEvolvePalette.slateFill
        }
    }

    private func formattedSummaryLines(for run: AutoEvolveRun) -> [String] {
        AutoEvolvePresentation.formattedSummaryLines(for: run)
    }

    // MARK: - Silent Prefill & Persistence

    private func currentConfigSnapshot() -> AutoEvolveLastConfig {
        AutoEvolveLastConfig(
            scope: scope,
            maxConcurrency: maxConcurrency,
            laneMode: laneMode,
            selectedLanes: selectedLanes,
            durationPreset: durationPreset,
            customMinutes: customMinutes,
            minQuotaPct: minQuotaPct,
            maxRounds: maxRounds,
            autoDecide: autoDecide,
            focusPrompt: focusPrompt
        ).sanitized()
    }

    private func applyConfigSilently(_ config: AutoEvolveLastConfig) {
        let safe = config.sanitized()
        scope = safe.scope
        maxConcurrency = safe.maxConcurrency
        laneMode = safe.laneMode
        selectedLanes = safe.selectedLanes
        durationPreset = safe.durationPreset
        customMinutes = safe.customMinutes
        minQuotaPct = safe.minQuotaPct
        maxRounds = safe.maxRounds
        autoDecide = safe.autoDecide
        focusPrompt = safe.focusPrompt
        hasAppliedPrefill = true
    }

    private func applyLocalPrefillIfNeeded() {
        guard !hasAppliedPrefill, !userEditedConfig else { return }
        let defaults = AutoEvolveLastConfigStore.defaultUserDefaults()
        if let saved = AutoEvolveLastConfigStore.load(memberId: space.me, defaults: defaults) {
            applyConfigSilently(saved)
        }
    }

    private func applyResolvedPrefillIfNeeded() {
        guard !hasAppliedPrefill, !userEditedConfig else { return }
        let defaults = AutoEvolveLastConfigStore.defaultUserDefaults()
        if let prefill = AutoEvolveLastConfigStore.resolvePrefill(
            memberId: space.me,
            recentRuns: historyRuns,
            defaults: defaults
        ) {
            applyConfigSilently(prefill)
        }
    }

    // MARK: - Actions

    private func refresh(showSpinner: Bool) async {
        guard !loading else { return }
        guard space.network.isOnline else { return }
        if showSpinner { loading = true }
        defer { loading = false }
        errorMessage = nil
        do {
            let res = try await space.refreshAutoEvolveCurrent()
            now = Date()
            applyResolvedPrefillIfNeeded()
            if let active = res.active {
                selectedSummaryRun = nil
                noticeMessage = active.notice
            } else if selectedSummaryRun == nil,
                      ProcessInfo.processInfo.arguments.contains("-autoEvolveSummary"),
                      let latest = res.recent.first {
                selectedSummaryRun = latest
            }
        } catch {
            errorMessage = AutoEvolvePresentation.userFacingError(error)
        }
    }

    private func startRun() async {
        guard !submitting else { return }
        submitting = true
        errorMessage = nil
        noticeMessage = nil
        defer { submitting = false }

        let trimmedFocus = focusPrompt.trimmed
        let requestedLanes: [String]? = laneMode == .custom ? selectedLanes : nil
        let request: StartAutoEvolveRequest
        if durationPreset == .midnight {
            request = StartAutoEvolveRequest(
                durationMinutes: nil,
                stopAt: AutoEvolvePresentation.resolveMidnightStopAtISO(from: Date()),
                maxRounds: maxRounds,
                minQuotaPct: minQuotaPct,
                scope: scope,
                focusPrompt: trimmedFocus.isEmpty ? nil : trimmedFocus,
                autoDecide: autoDecide,
                maxConcurrency: maxConcurrency.rawValue,
                laneMode: laneMode.rawValue,
                lanes: requestedLanes
            )
        } else {
            let minutes = durationPreset.fixedMinutes
                ?? max(AutoEvolvePresentation.durationMinutesRange.lowerBound,
                       min(AutoEvolvePresentation.durationMinutesRange.upperBound, customMinutes))
            request = StartAutoEvolveRequest(
                durationMinutes: minutes,
                stopAt: nil,
                maxRounds: maxRounds,
                minQuotaPct: minQuotaPct,
                scope: scope,
                focusPrompt: trimmedFocus.isEmpty ? nil : trimmedFocus,
                autoDecide: autoDecide,
                maxConcurrency: maxConcurrency.rawValue,
                laneMode: laneMode.rawValue,
                lanes: requestedLanes
            )
        }

        do {
            let created = try await space.startAutoEvolve(request)
            AutoEvolveLastConfigStore.save(
                currentConfigSnapshot(),
                memberId: space.me,
                defaults: AutoEvolveLastConfigStore.defaultUserDefaults()
            )
            hasAppliedPrefill = true
            selectedSummaryRun = nil
            noticeMessage = created.notice
            now = Date()
        } catch {
            errorMessage = AutoEvolvePresentation.userFacingError(error)
            if case .autoEvolveConflict = error as? APIError {
                await refresh(showSpinner: false)
            }
        }
    }

    private func stopRun(_ run: AutoEvolveRun) async {
        guard !stopping else { return }
        stopping = true
        errorMessage = nil
        defer { stopping = false }
        do {
            let updated = try await space.stopAutoEvolve(runId: run.id)
            noticeMessage = updated.notice
            if updated.status.isTerminal {
                selectedSummaryRun = updated
            }
            now = Date()
        } catch {
            errorMessage = AutoEvolvePresentation.userFacingError(error)
        }
    }
}

private struct KillSwitchButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.985 : 1.0)
            .brightness(configuration.isPressed ? -0.06 : 0)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

private extension View {
    func cardContainer() -> some View {
        self
            .padding(13)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(AutoEvolvePalette.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(AutoEvolvePalette.cardBorder, lineWidth: 0.85)
            )
    }
}

// MARK: - History War Report Sheet (Pure Light Mode, Neutral Chrome)

struct AutoEvolveHistorySheet: View {
    @Environment(\.dismiss) private var dismiss

    let runs: [AutoEvolveRun]
    var initialExpandedId: String? = nil
    let onOpenFullSummary: (AutoEvolveRun) -> Void

    @State private var expandedId: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if runs.isEmpty {
                        VStack(spacing: 10) {
                            Image(systemName: "clock.arrow.circlepath")
                                .font(.title2)
                                .foregroundStyle(AutoEvolvePalette.mutedInk)
                            Text("暂无历史战报")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(AutoEvolvePalette.ink)
                            Text("已结束、到达截止时刻或一键急停的自进化会话会自动归档在此，方便随时回看交付 PR 与收口要点。")
                                .font(.caption)
                                .foregroundStyle(AutoEvolvePalette.mutedInk)
                                .multilineTextAlignment(.center)
                                .lineSpacing(3)
                        }
                        .padding(.horizontal, 24)
                        .padding(.vertical, 40)
                        .frame(maxWidth: .infinity)
                        .cardContainer()
                        .accessibilityIdentifier("autoEvolveHistorySheetEmpty")
                    } else {
                        HStack(spacing: 6) {
                            Text("近期自进化战报")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(AutoEvolvePalette.mutedInk)
                            Spacer()
                            Text("共 \(runs.count) 份 · 已同步本机")
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(AutoEvolvePalette.mutedInk)
                        }
                        .padding(.horizontal, 2)

                        ForEach(runs) { run in
                            historyDetailCard(run)
                        }
                    }
                }
                .padding(16)
            }
            .background(AutoEvolvePalette.background)
            .navigationTitle("历史战报")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                        .foregroundStyle(AutoEvolvePalette.secondaryInk)
                        .accessibilityIdentifier("autoEvolveHistoryCloseBtn")
                }
            }
        }
        .preferredColorScheme(.light)
        .onAppear {
            if expandedId == nil {
                expandedId = initialExpandedId ?? runs.first?.id
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("autoEvolveHistorySheet")
    }

    private func historyDetailCard(_ run: AutoEvolveRun) -> some View {
        let isExpanded = expandedId == run.id
        let reasonText = AutoEvolvePresentation.formatStopReason(run.stopReason)
        let lines = AutoEvolvePresentation.formattedSummaryLines(for: run)

        return VStack(alignment: .leading, spacing: 10) {
            Button {
                withAnimation(.snappy(duration: 0.2)) {
                    expandedId = isExpanded ? nil : run.id
                }
            } label: {
                HStack(alignment: .center, spacing: 8) {
                    sheetStatusPill(for: run.status)

                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            Text(run.scope.minimalLabel)
                                .font(.subheadline.weight(.bold))
                                .foregroundStyle(AutoEvolvePalette.ink)
                            Text("\(run.currentRound)/\(run.maxRounds) 轮")
                                .font(.caption.weight(.semibold).monospacedDigit())
                                .foregroundStyle(AutoEvolvePalette.secondaryInk)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 2)
                                .background(AutoEvolvePalette.slateFill, in: Capsule())
                            Text("\(run.deliveredPrs.count) PR")
                                .font(.caption.weight(.semibold).monospacedDigit())
                                .foregroundStyle(AutoEvolvePalette.secondaryInk)
                        }
                        HStack(spacing: 6) {
                            Text(AutoEvolvePresentation.formatDateTimeShort(run.endedAt ?? run.updatedAt))
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(AutoEvolvePalette.mutedInk)
                            if !reasonText.isEmpty {
                                Text("· \(reasonText)")
                                    .font(.caption2)
                                    .foregroundStyle(AutoEvolvePalette.mutedInk)
                                    .lineLimit(1)
                            }
                        }
                    }

                    Spacer(minLength: 4)

                    Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(AutoEvolvePalette.mutedInk)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("autoEvolveHistorySheetRow-\(run.id)")

            if isExpanded {
                Divider().overlay(AutoEvolvePalette.divider)

                if let focus = run.focusPrompt?.trimmed, !focus.isEmpty {
                    HStack(alignment: .top, spacing: 6) {
                        Text("备注")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(AutoEvolvePalette.secondaryInk)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(AutoEvolvePalette.slateFill, in: Capsule())
                        Text(focus)
                            .font(.caption)
                            .foregroundStyle(AutoEvolvePalette.ink)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }

                if !run.deliveredPrs.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(run.deliveredPrs.prefix(4)) { pr in
                            HStack(spacing: 7) {
                                Text("#\(pr.number)")
                                    .font(.caption2.weight(.bold).monospacedDigit())
                                    .foregroundStyle(AutoEvolvePalette.secondaryInk)
                                    .padding(.horizontal, 7)
                                    .padding(.vertical, 2)
                                    .background(AutoEvolvePalette.slateFill, in: Capsule())
                                Text(pr.title)
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(AutoEvolvePalette.ink)
                                    .lineLimit(1)
                                Spacer(minLength: 0)
                                if !pr.shortSha.isEmpty {
                                    Text(pr.shortSha)
                                        .font(.caption2.monospaced())
                                        .foregroundStyle(AutoEvolvePalette.mutedInk)
                                }
                            }
                            .padding(.horizontal, 9)
                            .padding(.vertical, 6)
                            .background(AutoEvolvePalette.surfaceSub, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        }
                    }
                }

                VStack(alignment: .leading, spacing: 5) {
                    ForEach(Array(lines.prefix(4).enumerated()), id: \.offset) { _, line in
                        HStack(alignment: .top, spacing: 6) {
                            Circle()
                                .fill(AutoEvolvePalette.placeholderInk)
                                .frame(width: 5, height: 5)
                                .padding(.top, 6)
                            Text(line)
                                .font(.caption)
                                .foregroundStyle(AutoEvolvePalette.secondaryInk)
                                .lineSpacing(2)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }

                Button {
                    onOpenFullSummary(run)
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "doc.text.magnifyingglass")
                            .font(.caption.weight(.semibold))
                        Text("展开完整战报")
                            .font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(AutoEvolvePalette.ink)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .background(AutoEvolvePalette.selectedFill, in: Capsule())
                    .overlay(Capsule().strokeBorder(AutoEvolvePalette.selectedBorder, lineWidth: 0.9))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("autoEvolveHistoryOpenFull-\(run.id)")
            }
        }
        .cardContainer()
    }

    private func sheetStatusPill(for status: AutoEvolveStatus) -> some View {
        let fg: Color
        let bg: Color
        let border: Color
        switch status {
        case .completed:
            fg = AutoEvolvePalette.greenText
            bg = AutoEvolvePalette.greenFill
            border = AutoEvolvePalette.greenBorder
        case .stopped:
            fg = AutoEvolvePalette.amberText
            bg = AutoEvolvePalette.amberFill
            border = AutoEvolvePalette.amberBorder
        case .failed:
            fg = AutoEvolvePalette.dangerPressed
            bg = AutoEvolvePalette.dangerSoft
            border = AutoEvolvePalette.dangerBorder
        default:
            fg = AutoEvolvePalette.secondaryInk
            bg = AutoEvolvePalette.slateFill
            border = AutoEvolvePalette.slateBorder
        }
        return HStack(spacing: 4) {
            Circle().fill(fg).frame(width: 6, height: 6)
            Text(status.label)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(fg)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 3.5)
        .background(bg, in: Capsule())
        .overlay(Capsule().strokeBorder(border, lineWidth: 0.8))
    }
}
