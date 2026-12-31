import SwiftUI
import UIKit

// MARK: - Palette (Pure Light Mode, WCAG AA/AAA >= 4.5:1)

enum AutoEvolvePalette {
    static let background = Color(red: 245/255, green: 246/255, blue: 248/255)      // #F5F6F8
    static let card = Color.white
    static let cardBorder = Color(red: 226/255, green: 230/255, blue: 237/255)      // #E2E6ED
    static let divider = Color(red: 234/255, green: 237/255, blue: 241/255)         // #EAEDF1
    static let surfaceSub = Color(red: 248/255, green: 250/255, blue: 252/255)      // #F8FAFC

    static let ink = Color(red: 15/255, green: 23/255, blue: 42/255)                // #0F172A
    static let secondaryInk = Color(red: 51/255, green: 65/255, blue: 85/255)       // #334155
    static let mutedInk = Color(red: 71/255, green: 85/255, blue: 105/255)          // #475569
    static let placeholderInk = Color(red: 100/255, green: 116/255, blue: 139/255)  // #64748B

    static let brand = Color(red: 67/255, green: 88/255, blue: 214/255)             // #4358D6
    static let brandSoft = Color(red: 238/255, green: 242/255, blue: 255/255)       // #EEF2FF
    static let brandBorder = Color(red: 199/255, green: 210/255, blue: 254/255)     // #C7D2FE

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

// MARK: - Main Console View

struct AutoEvolveConsoleView: View {
    @EnvironmentObject private var space: Workspace
    @Environment(\.openURL) private var openURL

    @State private var scope: AutoEvolveScope = .all
    @State private var maxConcurrency: AutoEvolveConcurrencyOption = .dual
    @State private var laneMode: AutoEvolveLaneMode = .auto
    @State private var selectedLanes: [String] = ["web_ux", "ios_native"]
    @State private var durationPreset: AutoEvolveDurationPreset = .m120
    @State private var customMinutes: Int = 180
    @State private var minQuotaPct: Int = AutoEvolvePresentation.defaultMinQuotaPct
    @State private var maxRounds: Int = AutoEvolvePresentation.defaultMaxRounds
    @State private var autoDecide: Bool = true
    @State private var focusPrompt: String = ""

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
            LazyVStack(alignment: .leading, spacing: 12) {
                statusStrip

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
            .padding(.top, 8)
            .padding(.bottom, 12)
        }
        .background(AutoEvolvePalette.background)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            pinnedActionBar
        }
        .navigationTitle("自进化控制台")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button {
                    showHistorySheet = true
                } label: {
                    Image(systemName: "clock.arrow.circlepath")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(AutoEvolvePalette.brand)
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
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(AutoEvolvePalette.brand)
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
        .task {
            space.loadLocalAutoEvolveHistory()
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

    // MARK: - Top Status Strip

    private var statusStrip: some View {
        HStack(spacing: 8) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    if snapshot.quotaHint.hasAnyValue {
                        if let agyW = snapshot.quotaHint.agyWeeklyRemainPct {
                            quotaChip(label: "AGY 周", value: agyW)
                        }
                        if let agy5 = snapshot.quotaHint.agyFiveHourRemainPct {
                            quotaChip(label: "5h", value: agy5)
                        }
                        if let codex = snapshot.quotaHint.codexRemainPct {
                            quotaChip(label: "Codex", value: codex)
                        }
                    } else {
                        HStack(spacing: 4) {
                            Image(systemName: "chart.pie")
                                .font(.caption2)
                            Text("额度待同步")
                                .font(.caption)
                        }
                        .foregroundStyle(AutoEvolvePalette.mutedInk)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(AutoEvolvePalette.surfaceSub, in: Capsule())
                        .overlay(Capsule().strokeBorder(AutoEvolvePalette.cardBorder, lineWidth: 0.7))
                    }
                }
            }

            HStack(spacing: 5) {
                Circle()
                    .fill(snapshot.orcaOnline ? AutoEvolvePalette.greenText : AutoEvolvePalette.amberText)
                    .frame(width: 6, height: 6)
                Text(snapshot.orcaOnline ? "Orca 在线" : "Orca 离线")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(snapshot.orcaOnline ? AutoEvolvePalette.greenText : AutoEvolvePalette.amberText)
                    .lineLimit(1)
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 4)
            .background(
                snapshot.orcaOnline ? AutoEvolvePalette.greenFill : AutoEvolvePalette.amberFill,
                in: Capsule()
            )
            .overlay(
                Capsule().strokeBorder(
                    snapshot.orcaOnline ? AutoEvolvePalette.greenBorder : AutoEvolvePalette.amberBorder,
                    lineWidth: 0.8
                )
            )
            .fixedSize()
            .accessibilityIdentifier("autoEvolveOrcaStatusBadge")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(AutoEvolvePalette.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(AutoEvolvePalette.cardBorder, lineWidth: 0.85)
        )
    }

    private func quotaChip(label: String, value: Int) -> some View {
        let low = value <= minQuotaPct
        return HStack(spacing: 4) {
            Text(label)
                .font(.caption2)
                .foregroundStyle(low ? AutoEvolvePalette.amberText : AutoEvolvePalette.mutedInk)
            Text("\(value)%")
                .font(.caption2.weight(.semibold).monospacedDigit())
                .foregroundStyle(low ? AutoEvolvePalette.amberText : AutoEvolvePalette.ink)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(low ? AutoEvolvePalette.amberFill : AutoEvolvePalette.surfaceSub, in: Capsule())
        .overlay(
            Capsule().strokeBorder(
                low ? AutoEvolvePalette.amberBorder : AutoEvolvePalette.cardBorder,
                lineWidth: 0.75
            )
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
                    lineWidth: 0.9
                )
        )
    }

    // MARK: - 1. Idle / Configuration State

    private var idleConfigContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            // 并发线程与 6 条正交泳道配置（0 套娃描边）
            concurrencyAndLanesCard

            // 范围选择器（白名单硬锁）
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text("进化范围")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(AutoEvolvePalette.ink)
                    Spacer()
                    Text("仅限个人域 WAO")
                        .font(.caption)
                        .foregroundStyle(AutoEvolvePalette.mutedInk)
                }

                LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                    ForEach(AutoEvolveScope.allCases) { option in
                        let selected = scope == option
                        Button {
                            scope = option
                        } label: {
                            VStack(alignment: .leading, spacing: 3) {
                                HStack(spacing: 4) {
                                    Text(option.shortLabel)
                                        .font(.footnote.weight(.semibold))
                                        .foregroundStyle(selected ? AutoEvolvePalette.brand : AutoEvolvePalette.ink)
                                        .lineLimit(1)
                                    Spacer(minLength: 2)
                                    if selected {
                                        Image(systemName: "checkmark.circle.fill")
                                            .font(.caption)
                                            .foregroundStyle(AutoEvolvePalette.brand)
                                    }
                                }
                                Text(option.hint)
                                    .font(.caption2)
                                    .foregroundStyle(AutoEvolvePalette.mutedInk)
                                    .lineLimit(1)
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 7)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(
                                selected ? AutoEvolvePalette.brandSoft : AutoEvolvePalette.surfaceSub,
                                in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .strokeBorder(
                                        selected ? AutoEvolvePalette.brand : AutoEvolvePalette.cardBorder,
                                        lineWidth: selected ? 1.3 : 0.8
                                    )
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                        .accessibilityIdentifier("autoEvolveScope-\(option.rawValue)")
                    }
                }
            }
            .cardContainer()

            // 时长 / 额度底线 / 最大轮次 / 自主决策
            VStack(alignment: .leading, spacing: 9) {
                // 时长预设
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("时长 / 截止预设")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(AutoEvolvePalette.ink)
                        Spacer()
                        Text("先触发先停")
                            .font(.caption2)
                            .foregroundStyle(AutoEvolvePalette.mutedInk)
                    }

                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(AutoEvolveDurationPreset.allCases) { preset in
                                choiceChip(
                                    title: preset.label,
                                    selected: durationPreset == preset,
                                    id: "autoEvolveDuration-\(preset.rawValue)"
                                ) {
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
                                value: $customMinutes,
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

                // 剩余额度底线 & 最大轮次
                HStack(alignment: .top, spacing: 12) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("额度底线")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(AutoEvolvePalette.ink)
                        HStack(spacing: 5) {
                            ForEach(AutoEvolvePresentation.quotaFloorPresets, id: \.self) { pct in
                                choiceChip(
                                    title: "≤\(pct)%",
                                    selected: minQuotaPct == pct,
                                    id: "autoEvolveQuota-\(pct)"
                                ) {
                                    minQuotaPct = pct
                                }
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)

                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 4) {
                            Text("最大轮次")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(AutoEvolvePalette.ink)
                            Text("1–10")
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(AutoEvolvePalette.mutedInk)
                        }
                        HStack(spacing: 6) {
                            Button {
                                if maxRounds > AutoEvolvePresentation.maxRoundsRange.lowerBound {
                                    maxRounds -= 1
                                }
                            } label: {
                                Image(systemName: "minus")
                                    .font(.caption.weight(.bold))
                                    .foregroundStyle(maxRounds > 1 ? AutoEvolvePalette.ink : AutoEvolvePalette.slateBorder)
                                    .frame(width: 28, height: 28)
                                    .background(AutoEvolvePalette.surfaceSub, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(AutoEvolvePalette.cardBorder, lineWidth: 0.8))
                            }
                            .buttonStyle(.plain)
                            .disabled(maxRounds <= 1)
                            .accessibilityIdentifier("autoEvolveRoundsMinus")

                            Text("\(maxRounds) 轮")
                                .font(.footnote.weight(.semibold).monospacedDigit())
                                .foregroundStyle(AutoEvolvePalette.brand)
                                .frame(minWidth: 40)
                                .accessibilityIdentifier("autoEvolveRoundsValue")

                            Button {
                                if maxRounds < AutoEvolvePresentation.maxRoundsRange.upperBound {
                                    maxRounds += 1
                                }
                            } label: {
                                Image(systemName: "plus")
                                    .font(.caption.weight(.bold))
                                    .foregroundStyle(maxRounds < 10 ? AutoEvolvePalette.ink : AutoEvolvePalette.slateBorder)
                                    .frame(width: 28, height: 28)
                                    .background(AutoEvolvePalette.surfaceSub, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(AutoEvolvePalette.cardBorder, lineWidth: 0.8))
                            }
                            .buttonStyle(.plain)
                            .disabled(maxRounds >= 10)
                            .accessibilityIdentifier("autoEvolveRoundsPlus")
                        }
                    }
                }

                Divider().overlay(AutoEvolvePalette.divider)

                // 自主决策开关
                Toggle(isOn: $autoDecide) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("按首推方案自主决策")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(AutoEvolvePalette.ink)
                        Text("常规设计抉择自动采用首推方案推进，保留高风险门禁")
                            .font(.caption2)
                            .foregroundStyle(AutoEvolvePalette.mutedInk)
                    }
                }
                .tint(AutoEvolvePalette.brand)
                .accessibilityIdentifier("autoEvolveAutoDecideToggle")

                // 可选焦点
                TextField(
                    "",
                    text: $focusPrompt,
                    prompt: Text("可选焦点（留空由 Orca 自主挑选高优短板）")
                        .foregroundStyle(AutoEvolvePalette.placeholderInk)
                )
                    .font(.footnote)
                    .foregroundStyle(AutoEvolvePalette.ink)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                    .background(AutoEvolvePalette.surfaceSub, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 9, style: .continuous)
                            .strokeBorder(AutoEvolvePalette.cardBorder, lineWidth: 0.8)
                    )
                    .accessibilityIdentifier("autoEvolveFocusPromptField")
            }
            .cardContainer()

            // 底部固定 4 条不可关闭安全护栏说明卡
            guardrailsCard

            // 历史战报回看入口（支持展开简要明细、打开完整战报或进入全部历史面板）
            historyRecapCard
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("autoEvolveIdlePanel")
    }

    private var concurrencyAndLanesCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            // 标题 + 智能分轨 / 自选方向 切换
            HStack(spacing: 8) {
                Text("并发线程与泳道")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(AutoEvolvePalette.ink)
                Spacer(minLength: 4)
                HStack(spacing: 2) {
                    ForEach(AutoEvolveLaneMode.allCases) { mode in
                        let selected = laneMode == mode
                        Button {
                            laneMode = mode
                            if mode == .custom && selectedLanes.isEmpty {
                                selectedLanes = ["web_ux", "ios_native"]
                            }
                        } label: {
                            Text(mode.label)
                                .font(.caption2.weight(selected ? .semibold : .medium))
                                .foregroundStyle(selected ? AutoEvolvePalette.brand : AutoEvolvePalette.mutedInk)
                                .padding(.horizontal, 9)
                                .frame(height: 26)
                                .background(
                                    selected ? Color.white : Color.clear,
                                    in: Capsule()
                                )
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                        .accessibilityIdentifier("autoEvolveLaneMode-\(mode.rawValue)")
                    }
                }
                .padding(2)
                .background(AutoEvolvePalette.slateFill, in: Capsule())
            }

            // 4 档分段胶囊（1 单线 / 2 双线 / 4 四线 / 6 六线）
            HStack(spacing: 3) {
                ForEach(AutoEvolveConcurrencyOption.allCases) { option in
                    let selected = maxConcurrency == option
                    Button {
                        maxConcurrency = option
                    } label: {
                        Text(option.label)
                            .font(.caption.weight(selected ? .semibold : .medium).monospacedDigit())
                            .foregroundStyle(selected ? AutoEvolvePalette.brand : AutoEvolvePalette.secondaryInk)
                            .frame(maxWidth: .infinity)
                            .frame(height: 32)
                            .background(
                                selected ? Color.white : Color.clear,
                                in: Capsule()
                            )
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    .accessibilityIdentifier("autoEvolveConcurrency-\(option.rawValue)")
                }
            }
            .padding(3)
            .background(AutoEvolvePalette.slateFill, in: Capsule())
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("autoEvolveConcurrencySegment")

            // 6 枚正交方向紧凑胶囊（0 套娃描边）
            LazyVGrid(
                columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)],
                spacing: 7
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
                                        ? AutoEvolvePalette.brand
                                        : (isAutoPreview ? AutoEvolvePalette.brand.opacity(0.45) : AutoEvolvePalette.slateBorder)
                                )
                                .frame(width: 6, height: 6)
                            Text(lane.label)
                                .font(.caption.weight(isSelected ? .semibold : .medium))
                                .foregroundStyle(
                                    isSelected ? AutoEvolvePalette.brand : AutoEvolvePalette.secondaryInk
                                )
                                .lineLimit(1)
                                .minimumScaleFactor(0.9)
                            Spacer(minLength: 2)
                            if isSelected {
                                Image(systemName: "checkmark")
                                    .font(.system(size: 10, weight: .bold))
                                    .foregroundStyle(AutoEvolvePalette.brand)
                            }
                        }
                        .padding(.horizontal, 10)
                        .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
                        .background(
                            isSelected ? AutoEvolvePalette.brandSoft : AutoEvolvePalette.surfaceSub,
                            in: Capsule()
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                    .accessibilityIdentifier("autoEvolveLane-\(lane.id)")
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("autoEvolveLaneGrid")

            // 并发收敛克制轻提示
            if isConcurrencyConverged {
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    Image(systemName: "info.circle")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(AutoEvolvePalette.amberText)
                    Text("已选 \(selectedLanes.count) 条方向，实际并发自动收敛为 \(effectiveConcurrency) 线，避免空跑线程")
                        .font(.caption2)
                        .foregroundStyle(AutoEvolvePalette.amberText)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityIdentifier("autoEvolveConcurrencyConvergenceHint")
            } else if laneMode == .auto {
                Text("智能分轨将按目录互斥自动编排 \(effectiveConcurrency) 条并行泳道")
                    .font(.caption2)
                    .foregroundStyle(AutoEvolvePalette.mutedInk)
            } else {
                Text("已选 \(selectedLanes.count) 条方向，按 \(effectiveConcurrency) 线并发互斥推进")
                    .font(.caption2)
                    .foregroundStyle(AutoEvolvePalette.mutedInk)
            }
        }
        .cardContainer()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("autoEvolveConcurrencyCard")
    }

    private func toggleLaneSelection(_ laneId: String) {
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
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(AutoEvolvePalette.brand)
                Text("历史战报回看")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(AutoEvolvePalette.ink)
                Spacer()
                if !historyRuns.isEmpty {
                    Button {
                        showHistorySheet = true
                    } label: {
                        HStack(spacing: 3) {
                            Text("共 \(historyRuns.count) 份")
                                .font(.caption.weight(.semibold).monospacedDigit())
                            Image(systemName: "chevron.right")
                                .font(.caption2.weight(.semibold))
                        }
                        .foregroundStyle(AutoEvolvePalette.brand)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("autoEvolveOpenHistorySheetBtn")
                }
            }

            if historyRuns.isEmpty {
                HStack(spacing: 9) {
                    Image(systemName: "doc.text.magnifyingglass")
                        .font(.subheadline)
                        .foregroundStyle(AutoEvolvePalette.mutedInk)
                    Text("暂无已结束或急停的历史战报，完成一轮自进化后会自动归档。")
                        .font(.caption)
                        .foregroundStyle(AutoEvolvePalette.mutedInk)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.vertical, 4)
                .accessibilityIdentifier("autoEvolveHistoryEmptyState")
            } else {
                VStack(spacing: 8) {
                    ForEach(historyRuns.prefix(3)) { run in
                        historyCompactRow(run)
                    }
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
                            Text(run.scope.shortLabel)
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
                                        .foregroundStyle(AutoEvolvePalette.brand)
                                        .padding(.horizontal, 8)
                                        .padding(.vertical, 3)
                                        .background(AutoEvolvePalette.brandSoft, in: Capsule())
                                        .lineLimit(1)
                                }
                            }
                        }
                    }

                    ForEach(Array(lines.prefix(3).enumerated()), id: \.offset) { _, line in
                        HStack(alignment: .top, spacing: 6) {
                            Circle()
                                .fill(AutoEvolvePalette.brand)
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
                            Text("查看完整收口战报")
                                .font(.caption.weight(.semibold))
                            Image(systemName: "arrow.right")
                                .font(.caption2.weight(.semibold))
                        }
                        .foregroundStyle(AutoEvolvePalette.brand)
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
                .strokeBorder(isExpanded ? AutoEvolvePalette.brandBorder : AutoEvolvePalette.divider, lineWidth: 0.85)
        )
    }

    private var guardrailsCard: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "shield.lefthalf.filled")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(AutoEvolvePalette.brand)
                Text("不可关闭安全护栏（4 项硬锁）")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(AutoEvolvePalette.brand)
                Spacer()
                Text("始终生效")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(AutoEvolvePalette.brand)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(Color.white, in: Capsule())
                    .overlay(Capsule().strokeBorder(AutoEvolvePalette.brandBorder, lineWidth: 0.75))
            }

            LazyVGrid(columns: [GridItem(.flexible(), spacing: 6), GridItem(.flexible(), spacing: 6)], spacing: 6) {
                ForEach(AutoEvolvePresentation.immutableGuardrails) { rule in
                    HStack(alignment: .center, spacing: 5) {
                        Image(systemName: rule.systemImage)
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(AutoEvolvePalette.brand)
                        Text(rule.title)
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(AutoEvolvePalette.ink)
                            .lineLimit(2)
                            .minimumScaleFactor(0.85)
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.white, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .strokeBorder(AutoEvolvePalette.brandBorder, lineWidth: 0.75)
                    )
                }
            }
        }
        .padding(10)
        .background(AutoEvolvePalette.brandSoft, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 13, style: .continuous)
                .strokeBorder(AutoEvolvePalette.brandBorder, lineWidth: 0.9)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("autoEvolveGuardrailsCard")
    }

    // MARK: - 2. Running / Stopping State

    private func activeRunContent(_ run: AutoEvolveRun, isStopping: Bool) -> some View {
        let progress = run.maxRounds > 0
            ? min(1.0, max(0.0, Double(run.currentRound) / Double(run.maxRounds)))
            : 0.0

        return VStack(alignment: .leading, spacing: 12) {
            // 实时状态 + KPI 卡片
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 8) {
                    HStack(spacing: 6) {
                        Circle()
                            .fill(isStopping ? AutoEvolvePalette.amberText : AutoEvolvePalette.greenText)
                            .frame(width: 7, height: 7)
                        Text(isStopping ? "正在安全收口…" : "自进化运行中")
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

                    Text(run.scope.shortLabel)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(AutoEvolvePalette.brand)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(AutoEvolvePalette.brandSoft, in: Capsule())

                    Text("\(run.effectiveConcurrencyCount) 线并行")
                        .font(.caption2.weight(.semibold).monospacedDigit())
                        .foregroundStyle(AutoEvolvePalette.secondaryInk)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3.5)
                        .background(AutoEvolvePalette.slateFill, in: Capsule())
                        .accessibilityIdentifier("autoEvolveActiveConcurrencyBadge")

                    if run.autoDecide {
                        Text("自动拍板")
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
                        sub: "底线 ≤\(run.minQuotaPct)%",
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

                // 轮次进度条
                VStack(alignment: .leading, spacing: 4) {
                    GeometryReader { geo in
                        ZStack(alignment: .leading) {
                            Capsule()
                                .fill(AutoEvolvePalette.slateFill)
                                .frame(height: 6)
                            Capsule()
                                .fill(isStopping ? AutoEvolvePalette.amberText : AutoEvolvePalette.brand)
                                .frame(width: max(12, geo.size.width * progress), height: 6)
                        }
                    }
                    .frame(height: 6)

                    if let focus = run.focusPrompt?.trimmed, !focus.isEmpty {
                        HStack(spacing: 6) {
                            Text("焦点")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(AutoEvolvePalette.brand)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(AutoEvolvePalette.brandSoft, in: Capsule())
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

            // 并行泳道紧凑列表（静态状态微点 + 当前任务 + 已合 PR 数，0 套娃描边）
            if !run.laneStates.isEmpty {
                parallelLanesCard(run, isStopping: isStopping)
            }

            // 已交付 PR 列表
            deliveredPrsCard(run.deliveredPrs, emptyText: "暂未合入新 PR，Orca 正在按护栏编排执行…")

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
                Text("并行泳道")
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
                    .foregroundStyle(state.mergedPrCount > 0 ? AutoEvolvePalette.brand : AutoEvolvePalette.mutedInk)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2.5)
                    .background(
                        state.mergedPrCount > 0 ? AutoEvolvePalette.brandSoft : AutoEvolvePalette.slateFill,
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
        case .completed: return AutoEvolvePalette.brand
        case .failed: return AutoEvolvePalette.dangerFill
        }
    }

    private func laneStatusTextColor(_ status: AutoEvolveLaneStatus) -> Color {
        switch status {
        case .queued: return AutoEvolvePalette.mutedInk
        case .running: return AutoEvolvePalette.greenText
        case .stopping: return AutoEvolvePalette.amberText
        case .stopped: return AutoEvolvePalette.secondaryInk
        case .completed: return AutoEvolvePalette.brand
        case .failed: return AutoEvolvePalette.dangerPressed
        }
    }

    private func laneStatusBgColor(_ status: AutoEvolveLaneStatus) -> Color {
        switch status {
        case .queued, .stopped: return AutoEvolvePalette.slateFill
        case .running: return AutoEvolvePalette.greenFill
        case .stopping: return AutoEvolvePalette.amberFill
        case .completed: return AutoEvolvePalette.brandSoft
        case .failed: return AutoEvolvePalette.dangerSoft
        }
    }

    // MARK: - 3. Stopped / Completed Summary State

    private func stoppedSummaryContent(_ run: AutoEvolveRun) -> some View {
        let stopReasonText = AutoEvolvePresentation.formatStopReason(run.stopReason)

        return VStack(alignment: .leading, spacing: 12) {
            // 结束状态与原因头部卡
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
                        sub: run.scope.shortLabel,
                        id: "autoEvolveSummaryRounds"
                    )
                    kpiTile(
                        label: "交付 PR",
                        value: "\(run.deliveredPrs.count) 个",
                        sub: "底线 ≤\(run.minQuotaPct)%",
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

            // 战报摘要卡
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: "doc.text.fill")
                        .font(.subheadline)
                        .foregroundStyle(AutoEvolvePalette.brand)
                    Text("收口战报摘要")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(AutoEvolvePalette.ink)
                    Spacer()
                }

                let lines = formattedSummaryLines(for: run)
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                        HStack(alignment: .top, spacing: 7) {
                            Circle()
                                .fill(AutoEvolvePalette.brand)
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

            // 已交付 PR 列表
            deliveredPrsCard(run.deliveredPrs, emptyText: "本次会话未产生已合入 PR。")

            // 关键时间线（最近 4 条）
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
                                .foregroundStyle(AutoEvolvePalette.brand)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3)
                                .background(AutoEvolvePalette.brandSoft, in: Capsule())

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
                                        .foregroundStyle(AutoEvolvePalette.brand)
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

    // MARK: - Pinned Bottom Action Bar

    @ViewBuilder
    private var pinnedActionBar: some View {
        VStack(spacing: 0) {
            LinearGradient(
                colors: [AutoEvolvePalette.background.opacity(0), AutoEvolvePalette.background],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: 7)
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
                            } else {
                                Image(systemName: "sparkles")
                                    .font(.subheadline.weight(.semibold))
                            }
                            Text(submitting ? "正在开启自进化…" : "开启自进化")
                                .font(.headline)
                        }
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .frame(height: 46)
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
                                    ? "正在发送急停指令…"
                                    : (isStoppingState ? "再次确认一键紧急停止" : "一键紧急停止")
                            )
                            .font(.headline.weight(.bold))
                        }
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .frame(height: 52)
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
                        HStack(spacing: 8) {
                            Image(systemName: "arrow.clockwise.circle.fill")
                                .font(.subheadline.weight(.semibold))
                            Text("再次开启")
                                .font(.headline)
                        }
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .frame(height: 46)
                        .background(AutoEvolvePalette.brand, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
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

    private func choiceChip(title: String, selected: Bool, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.caption.weight(selected ? .semibold : .medium).monospacedDigit())
                .foregroundStyle(selected ? AutoEvolvePalette.brand : AutoEvolvePalette.secondaryInk)
                .padding(.horizontal, 10)
                .frame(minHeight: 30)
                .background(
                    selected ? AutoEvolvePalette.brandSoft : AutoEvolvePalette.surfaceSub,
                    in: Capsule()
                )
                .overlay(
                    Capsule().strokeBorder(
                        selected ? AutoEvolvePalette.brand : AutoEvolvePalette.cardBorder,
                        lineWidth: selected ? 1.2 : 0.8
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
            fg = AutoEvolvePalette.brand
            bg = AutoEvolvePalette.brandSoft
            border = AutoEvolvePalette.brandBorder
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
        default: return AutoEvolvePalette.brand
        }
    }

    private func stageFill(_ stage: String) -> Color {
        switch stage.trimmed.uppercased() {
        case "MANUAL_STOP", "FAILED": return AutoEvolvePalette.dangerSoft
        case "QUOTA_FLOOR_REACHED", "ORCA_OFFLINE", "STOPPING", "STOPPED": return AutoEvolvePalette.amberFill
        case "COMPLETED", "STARTED": return AutoEvolvePalette.greenFill
        default: return AutoEvolvePalette.brandSoft
        }
    }

    private func formattedSummaryLines(for run: AutoEvolveRun) -> [String] {
        AutoEvolvePresentation.formattedSummaryLines(for: run)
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
                    .strokeBorder(AutoEvolvePalette.cardBorder, lineWidth: 0.9)
            )
    }
}

// MARK: - History War Report Sheet (Pure Light Mode)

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
                            Text("共 \(runs.count) 份 · 已同步本机缓存")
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
                            Text(run.scope.shortLabel)
                                .font(.subheadline.weight(.bold))
                                .foregroundStyle(AutoEvolvePalette.ink)
                            Text("\(run.currentRound)/\(run.maxRounds) 轮")
                                .font(.caption.weight(.semibold).monospacedDigit())
                                .foregroundStyle(AutoEvolvePalette.brand)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 2)
                                .background(AutoEvolvePalette.brandSoft, in: Capsule())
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
                        Text("焦点")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(AutoEvolvePalette.brand)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(AutoEvolvePalette.brandSoft, in: Capsule())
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
                                    .foregroundStyle(AutoEvolvePalette.brand)
                                    .padding(.horizontal, 7)
                                    .padding(.vertical, 2)
                                    .background(AutoEvolvePalette.brandSoft, in: Capsule())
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
                                .fill(AutoEvolvePalette.brand)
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
                    .foregroundStyle(AutoEvolvePalette.brand)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .background(AutoEvolvePalette.brandSoft, in: Capsule())
                    .overlay(Capsule().strokeBorder(AutoEvolvePalette.brandBorder, lineWidth: 0.75))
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
            fg = AutoEvolvePalette.brand
            bg = AutoEvolvePalette.brandSoft
            border = AutoEvolvePalette.brandBorder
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
