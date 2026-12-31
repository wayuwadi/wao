import SwiftUI

struct ErrorBanner: View {
    let message: String

    var body: some View {
        Label(message, systemImage: "exclamationmark.triangle.fill")
            .font(.caption)
            .foregroundStyle(.red)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.regularMaterial)
    }
}

struct SyncStatusBar: View {
    @EnvironmentObject private var space: Workspace

    private var conflictCount: Int {
        space.pendingSyncOps.filter { $0.status.isConflict }.count
    }
    private var failedCount: Int {
        space.pendingSyncOps.filter { if case .failed = $0.status { return true }; return false }.count
    }
    private var pendingCount: Int {
        space.pendingSyncOps.count
    }

    var body: some View {
        if !space.network.isOnline || pendingCount > 0 {
            HStack(spacing: 8) {
                if !space.network.isOnline {
                    Image(systemName: "wifi.slash").foregroundStyle(.orange)
                    Text(pendingCount > 0 ? "离线模式 · \(pendingCount) 项修改待同步" : "当前离线，已展示本机缓存")
                        .foregroundStyle(.secondary)
                } else if conflictCount > 0 {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                    Text("\(conflictCount) 项修改存在冲突，请在草稿或设置中处理")
                        .foregroundStyle(.orange)
                } else if space.syncingLocal {
                    ProgressView().controlSize(.small)
                    Text("正在同步 \(pendingCount) 项修改…").foregroundStyle(.secondary)
                } else if failedCount > 0 {
                    Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red)
                    Text("\(failedCount) 项修改同步失败").foregroundStyle(.red)
                } else {
                    Image(systemName: "arrow.triangle.2.circlepath").foregroundStyle(Color.wao)
                    Text("\(pendingCount) 项修改待同步").foregroundStyle(.secondary)
                }
                Spacer(minLength: 4)
                if space.network.isOnline && !space.syncingLocal && pendingCount > 0 && conflictCount < pendingCount {
                    Button("同步") {
                        Task { await space.syncPendingOps(forceRetryFailed: true) }
                    }
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Color.wao)
                }
            }
            .font(.caption)
            .padding(.horizontal, 14)
            .padding(.vertical, 7)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color(.secondarySystemBackground))
            .accessibilityIdentifier("syncStatusBar")
        }
    }
}

private enum OrcaReceiptPalette {
    // 1. Queued (neutral soft gray)
    static let queuedText = Color(red: 100/255, green: 116/255, blue: 139/255)          // #64748B
    static let queuedIcon = Color(red: 100/255, green: 116/255, blue: 139/255)          // #64748B
    static let queuedFill = Color(red: 244/255, green: 245/255, blue: 247/255)          // #F4F5F7
    static let queuedBorder = Color(red: 226/255, green: 230/255, blue: 236/255)        // #E2E6EC

    // 2. Delivered / legacy succeeded (soft teal)
    static let deliveredText = Color(red: 15/255, green: 118/255, blue: 110/255)        // #0F766E
    static let deliveredIcon = Color(red: 13/255, green: 148/255, blue: 136/255)        // #0D9488
    static let deliveredFill = Color(red: 240/255, green: 253/255, blue: 250/255)       // #F0FDFA
    static let deliveredBorder = Color(red: 204/255, green: 251/255, blue: 241/255)     // #CCFBF1

    // 3. Running (soft brand blue)
    static let runningText = Color(red: 43/255, green: 80/255, blue: 201/255)           // #2B50C9
    static let runningIcon = Color(red: 59/255, green: 102/255, blue: 224/255)          // #3B66E0
    static let runningFill = Color(red: 240/255, green: 245/255, blue: 255/255)         // #F0F5FF
    static let runningBorder = Color(red: 214/255, green: 228/255, blue: 255/255)       // #D6E4FF

    // 4. Needs decision (soft amber — sole gentle attention cue in stream)
    static let needsYouText = Color(red: 180/255, green: 83/255, blue: 9/255)           // #B45309
    static let needsYouIcon = Color(red: 217/255, green: 119/255, blue: 6/255)          // #D97706
    static let needsYouFill = Color(red: 254/255, green: 246/255, blue: 219/255)        // #FEF6DB
    static let needsYouBorder = Color(red: 245/255, green: 158/255, blue: 11/255).opacity(0.42)

    // 5. Done (soft emerald)
    static let doneText = Color(red: 4/255, green: 120/255, blue: 87/255)               // #047857
    static let doneIcon = Color(red: 5/255, green: 150/255, blue: 105/255)              // #059669
    static let doneFill = Color(red: 236/255, green: 253/255, blue: 245/255)            // #ECFDF5
    static let doneBorder = Color(red: 187/255, green: 247/255, blue: 208/255)          // #BBF7D0
    static let doneButtonFill = Color(red: 5/255, green: 150/255, blue: 105/255)        // #059669

    // 6. Failed (soft red)
    static let failedText = Color(red: 185/255, green: 28/255, blue: 28/255)            // #B91C1C
    static let failedIcon = Color(red: 220/255, green: 38/255, blue: 38/255)            // #DC2626
    static let failedFill = Color(red: 254/255, green: 242/255, blue: 242/255)          // #FEF2F2
    static let failedBorder = Color(red: 254/255, green: 202/255, blue: 202/255)        // #FECACA

    static func colors(for state: OrcaReceiptVisualState) -> (text: Color, icon: Color, fill: Color, border: Color, borderWidth: CGFloat) {
        switch state {
        case .queued:
            return (queuedText, queuedIcon, queuedFill, queuedBorder, 0.75)
        case .delivered:
            return (deliveredText, deliveredIcon, deliveredFill, deliveredBorder, 0.75)
        case .running:
            return (runningText, runningIcon, runningFill, runningBorder, 0.75)
        case .needsYou:
            return (needsYouText, needsYouIcon, needsYouFill, needsYouBorder, 0.85)
        case .done:
            return (doneText, doneIcon, doneFill, doneBorder, 0.75)
        case .failed:
            return (failedText, failedIcon, failedFill, failedBorder, 0.75)
        }
    }
}

struct MessageConversionBadges: View {
    let items: [MessageConversionItem]
    let seq: Int
    var onSelect: (([MessageConversionItem]) -> Void)? = nil

    private struct Group: Identifiable {
        let kind: ConversionKind
        let items: [MessageConversionItem]
        var id: String { kind.rawValue }
        var primaryOrcaItem: MessageConversionItem? { OrcaReceiptPresentation.primaryItem(in: items) }
        var orcaStatus: String { primaryOrcaItem?.status ?? "delivered" }
        var orcaState: OrcaReceiptVisualState { OrcaReceiptPresentation.visualState(for: orcaStatus) }

        var icon: String {
            switch kind {
            case .todo: return "checkmark.circle.fill"
            case .task: return "checklist"
            case .note: return "note.text"
            case .orca: return OrcaReceiptPresentation.badgeSystemImage(for: orcaStatus)
            case .unknown: return "circle"
            }
        }

        var iconPointSize: CGFloat {
            if kind == .orca && orcaState == .needsYou {
                return 6.5
            }
            return 10.0
        }

        var label: String {
            switch kind {
            case .todo:
                return items.count > 1 ? "已转待办 ×\(items.count)" : "已转待办"
            case .task:
                return items.count > 1 ? "已转任务 ×\(items.count)" : "已转任务"
            case .note:
                return items.count > 1 ? "已转小记 ×\(items.count)" : "已转小记"
            case .orca:
                return OrcaReceiptPresentation.badgeLabel(for: items)
            case .unknown:
                return ""
            }
        }

        var textColor: Color {
            switch kind {
            case .todo: return .green
            case .task: return .wao
            case .note: return .orange
            case .orca: return OrcaReceiptPalette.colors(for: orcaState).text
            case .unknown: return .secondary
            }
        }

        var iconColor: Color {
            switch kind {
            case .orca: return OrcaReceiptPalette.colors(for: orcaState).icon
            default: return textColor
            }
        }

        var fillColor: Color {
            switch kind {
            case .orca: return OrcaReceiptPalette.colors(for: orcaState).fill
            default: return textColor.opacity(0.12)
            }
        }

        var borderColor: Color? {
            guard kind == .orca else { return nil }
            return OrcaReceiptPalette.colors(for: orcaState).border
        }

        var borderWidth: CGFloat {
            guard kind == .orca else { return 0 }
            return OrcaReceiptPalette.colors(for: orcaState).borderWidth
        }

        var fontWeight: Font.Weight {
            if kind == .orca && orcaState == .needsYou {
                return .semibold
            }
            return .medium
        }
    }

    private var badgeGroups: [Group] {
        let visible = items.filter(\.isVisible)
        let order: [ConversionKind] = [.todo, .task, .note, .orca]
        return order.compactMap { kind in
            let list = visible.filter { $0.kind == kind }
            return list.isEmpty ? nil : Group(kind: kind, items: list)
        }
    }

    var body: some View {
        let groups = badgeGroups
        if !groups.isEmpty {
            HStack(spacing: 6) {
                ForEach(groups) { group in
                    if let onSelect {
                        Button { onSelect(group.items) } label: {
                            badgeLabel(group)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("converted-\(group.kind.rawValue)-\(seq)")
                    } else {
                        badgeLabel(group)
                            .accessibilityElement(children: .combine)
                            .accessibilityIdentifier("converted-\(group.kind.rawValue)-\(seq)")
                    }
                }
            }
        }
    }

    private func badgeLabel(_ group: Group) -> some View {
        HStack(spacing: 4) {
            Image(systemName: group.icon)
                .font(.system(size: group.iconPointSize, weight: group.fontWeight))
                .foregroundStyle(group.iconColor)
            Text(group.label)
                .font(.caption2.weight(group.fontWeight))
                .foregroundStyle(group.textColor)
                .lineLimit(1)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 3.5)
        .background(group.fillColor, in: Capsule())
        .overlay {
            if let borderColor = group.borderColor {
                Capsule().strokeBorder(borderColor, lineWidth: group.borderWidth)
            }
        }
    }
}

struct ConversionDetailSheet: View {
    let items: [MessageConversionItem]
    let onOpenNote: (String) -> Void
    let onOpenTask: (String) -> Void
    var roomId: String? = nil
    var onCancelled: (() -> Void)? = nil
    var onMarkedDone: (() -> Void)? = nil
    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss
    @State private var currentItems: [MessageConversionItem]
    @State private var dispatches: [OrcaDispatch] = []
    @State private var cancellingId: String?
    @State private var markingDoneId: String?
    @State private var actionError: String?

    init(
        items: [MessageConversionItem],
        onOpenNote: @escaping (String) -> Void,
        onOpenTask: @escaping (String) -> Void,
        roomId: String? = nil,
        onCancelled: (() -> Void)? = nil,
        onMarkedDone: (() -> Void)? = nil
    ) {
        self.items = items
        self.onOpenNote = onOpenNote
        self.onOpenTask = onOpenTask
        self.roomId = roomId
        self.onCancelled = onCancelled
        self.onMarkedDone = onMarkedDone
        _currentItems = State(initialValue: items)
    }

    private var isOrcaOnlySheet: Bool {
        !currentItems.isEmpty && currentItems.allSatisfy { $0.kind == .orca }
    }

    private var actionableItems: [MessageConversionItem] {
        currentItems.filter { OrcaReceiptPresentation.canMarkDone($0, roomId: roomId) }
    }

    private var hasNonOwnerOrcaItem: Bool {
        currentItems.contains { $0.kind == .orca && !$0.mine }
    }

    private func matchingDispatch(for item: MessageConversionItem) -> OrcaDispatch? {
        dispatches.first { OrcaReceiptPresentation.dispatchMatches(dispatch: $0, item: item) }
    }

    private func cancel(_ dispatch: OrcaDispatch) async {
        guard let roomId, cancellingId == nil, markingDoneId == nil else { return }
        cancellingId = dispatch.id
        actionError = nil
        defer { cancellingId = nil }
        do {
            _ = try await space.cancelOrcaDispatch(id: dispatch.id, in: roomId)
            onCancelled?()
            dismiss()
        } catch {
            actionError = error.localizedDescription
        }
    }

    private func markDone(_ item: MessageConversionItem) async {
        guard let roomId, markingDoneId == nil, cancellingId == nil else { return }
        markingDoneId = item.id
        actionError = nil
        defer { markingDoneId = nil }
        do {
            let updated = try await space.markOrcaConversionDone(
                roomId: roomId,
                seq: item.seq,
                conversionId: item.id
            )
            onMarkedDone?()
            if currentItems.count == 1 {
                dismiss()
            } else {
                let byId = Dictionary(uniqueKeysWithValues: updated.map { ($0.id, $0) })
                currentItems = currentItems.compactMap { existing in
                    guard let next = byId[existing.id] else { return existing }
                    return next.isVisible ? next : nil
                }
            }
        } catch {
            actionError = error.localizedDescription
        }
    }

    private func nonOrcaSummary(_ item: MessageConversionItem) -> String {
        switch item.kind {
        case .note:
            if !item.accessible { return "由 \(item.creatorName) 转为私密小记 · 仅本人可见" }
            return "\(item.creatorName) 已转为小记\(item.targetTitle.map { "「\($0)」" } ?? "")"
        case .todo:
            if !item.accessible { return "由 \(item.creatorName) 转为个人待办 · 仅本人可见" }
            return "\(item.creatorName) 已转为个人待办\(item.targetTitle.map { "「\($0)」" } ?? "")\(item.targetStatus.map { " · \($0)" } ?? "")"
        case .task:
            if !item.accessible { return "由 \(item.creatorName) 转为项目任务 · 仅本人可见" }
            return "\(item.creatorName) 已转为项目任务\(item.targetTitle.map { "「\($0)」" } ?? "")\(item.targetStatus.map { " · \($0)" } ?? "")"
        case .orca, .unknown:
            return "转存记录"
        }
    }

    var body: some View {
        NavigationStack {
            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 12) {
                    if let actionError {
                        HStack(alignment: .top, spacing: 8) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .foregroundStyle(OrcaReceiptPalette.failedIcon)
                            Text(actionError)
                                .font(.footnote)
                                .foregroundStyle(OrcaReceiptPalette.failedText)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                        }
                        .padding(12)
                        .background(OrcaReceiptPalette.failedFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay {
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .strokeBorder(OrcaReceiptPalette.failedBorder, lineWidth: 0.75)
                        }
                    }

                    ForEach(currentItems) { item in
                        if item.kind == .orca {
                            orcaCard(for: item)
                        } else {
                            standardCard(for: item)
                        }
                    }

                    if hasNonOwnerOrcaItem {
                        Text("任务状态在当前会话共享；执行摘要与操作仅发起人本人可见。")
                            .font(.caption)
                            .foregroundStyle(FeishuSheetPalette.mutedInk)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 4)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 14)
                .padding(.bottom, 24)
            }
            .background(FeishuSheetPalette.background.ignoresSafeArea())
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if actionableItems.count == 1, let target = actionableItems.first {
                    bottomActionBar(for: target)
                }
            }
            .task {
                guard let roomId, space.network.isOnline,
                      currentItems.contains(where: { $0.kind == .orca && $0.mine }) else {
                    return
                }
                if let list = try? await space.api.orcaDispatches(roomId: roomId, limit: 20) {
                    dispatches = list
                }
            }
            .onChange(of: items) { _, newValue in
                currentItems = newValue
            }
            .navigationTitle(isOrcaOnlySheet ? "Orca 执行回执" : "转存记录")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("关闭") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .presentationBackground(FeishuSheetPalette.background)
        .preferredColorScheme(.light)
    }

    private func orcaCard(for item: MessageConversionItem) -> some View {
        let matched = matchingDispatch(for: item)
        let visualState = OrcaReceiptPresentation.visualState(for: item.status)
        let palette = OrcaReceiptPalette.colors(for: visualState)
        let statusText = OrcaReceiptPresentation.statusLabel(for: item.status)
        let targetLabel = OrcaReceiptPresentation.targetLabel(for: item)
        let batchSummary = OrcaReceiptPresentation.batchSummaryText(for: item)
        let timestamp = OrcaReceiptPresentation.formattedTimestamp(for: item)
        let timestampTitle = OrcaReceiptPresentation.timestampTitle(for: item)
        let errorCode = OrcaReceiptPresentation.errorCode(for: item)
        let errorDetail = (matched?.status == "failed" || matched?.status == "expired")
            ? matched?.errorMessage?.trimmed
            : nil
        let summaryText = OrcaReceiptPresentation.visibleSummary(for: item)
        let showInlineMarkDone = actionableItems.count > 1 && OrcaReceiptPresentation.canMarkDone(item, roomId: roomId)

        return VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .center, spacing: 8) {
                HStack(spacing: 5) {
                    Image(systemName: OrcaReceiptPresentation.badgeSystemImage(for: item.status))
                        .font(.system(size: visualState == .needsYou ? 7.5 : 11.5, weight: .semibold))
                        .foregroundStyle(palette.icon)
                    Text(statusText)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(palette.text)
                        .lineLimit(1)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(palette.fill, in: Capsule())
                .overlay {
                    Capsule().strokeBorder(palette.border, lineWidth: palette.borderWidth)
                }
                .accessibilityIdentifier("orcaReceiptStatus-\(item.id)")

                Spacer(minLength: 8)

                Text(item.mine ? "我的转交" : "来自 \(item.creatorName)")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(Color(red: 82/255, green: 88/255, blue: 102/255))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3.5)
                    .background(Color(red: 242/255, green: 244/255, blue: 247/255), in: Capsule())
            }

            VStack(alignment: .leading, spacing: 9) {
                if let batchSummary {
                    detailMetaRow(label: "转交范围", value: batchSummary)
                        .accessibilityIdentifier("orcaReceiptBatch-\(item.id)")
                }
                if let targetLabel {
                    detailMetaRow(label: "目标分身", value: targetLabel)
                }
                detailMetaRow(
                    label: "发起人",
                    value: item.mine ? "\(item.creatorName)（本人）" : item.creatorName
                )
                if let matched, matched.isSharedDispatch {
                    detailMetaRow(label: "投递方式", value: "通过共享数字分身私密投递")
                }
                if let timestamp {
                    detailMetaRow(label: timestampTitle, value: timestamp, monospaced: true)
                }
            }

            if errorCode != nil || (errorDetail?.isEmpty == false) {
                VStack(alignment: .leading, spacing: 4) {
                    if let errorCode {
                        Text("错误码：\(errorCode)")
                            .font(.caption.weight(.semibold).monospaced())
                            .foregroundStyle(OrcaReceiptPalette.failedText)
                    }
                    if let errorDetail, !errorDetail.isEmpty {
                        LinkableText(errorDetail)
                            .font(.caption)
                            .foregroundStyle(OrcaReceiptPalette.failedText)
                    }
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(OrcaReceiptPalette.failedFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(OrcaReceiptPalette.failedBorder, lineWidth: 0.75)
                }
            }

            if let summaryText {
                Divider()
                    .overlay(FeishuSheetPalette.divider)

                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 6) {
                        Text("执行摘要")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Color(red: 82/255, green: 88/255, blue: 102/255))
                        Spacer(minLength: 4)
                        Text("仅本人可见")
                            .font(.caption2)
                            .foregroundStyle(FeishuSheetPalette.mutedInk)
                    }

                    HStack(alignment: .top, spacing: 10) {
                        Capsule()
                            .fill(palette.icon)
                            .frame(width: 3)
                            .padding(.vertical, 2)
                        Text(summaryText)
                            .font(.subheadline)
                            .foregroundStyle(FeishuSheetPalette.ink)
                            .lineSpacing(3)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityIdentifier("orcaReceiptSummary-\(item.id)")
                    }
                }
            }

            if (matched?.status == "queued" && roomId != nil) || showInlineMarkDone {
                HStack(spacing: 10) {
                    Spacer(minLength: 0)
                    if let matched, matched.status == "queued", roomId != nil {
                        Button(role: .destructive) {
                            Task { await cancel(matched) }
                        } label: {
                            if cancellingId == matched.id {
                                ProgressView().controlSize(.small)
                            } else {
                                Text("取消排队").font(.caption.weight(.semibold))
                            }
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .disabled(cancellingId != nil || markingDoneId != nil || !space.network.isOnline)
                        .accessibilityIdentifier("cancelOrcaDispatch-\(matched.id)")
                    }
                    if showInlineMarkDone {
                        Button {
                            Task { await markDone(item) }
                        } label: {
                            HStack(spacing: 4) {
                                if markingDoneId == item.id {
                                    ProgressView().controlSize(.small).tint(.white)
                                } else {
                                    Image(systemName: "checkmark.circle.fill")
                                        .font(.caption.weight(.semibold))
                                }
                                Text("标记已完成")
                                    .font(.caption.weight(.semibold))
                            }
                            .foregroundStyle(.white)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 7)
                            .background(
                                OrcaReceiptPalette.doneButtonFill.opacity(
                                    (markingDoneId != nil || cancellingId != nil || !space.network.isOnline) ? 0.45 : 1.0
                                ),
                                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                            )
                        }
                        .buttonStyle(.plain)
                        .disabled(markingDoneId != nil || cancellingId != nil || !space.network.isOnline)
                        .accessibilityIdentifier("markOrcaDone-\(item.id)")
                    }
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(FeishuSheetPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(FeishuSheetPalette.divider, lineWidth: 1)
        }
    }

    private func detailMetaRow(label: String, value: String, monospaced: Bool = false) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(label)
                .font(.footnote)
                .foregroundStyle(Color(red: 104/255, green: 115/255, blue: 130/255))
                .frame(width: 60, alignment: .leading)
            Text(value)
                .font(monospaced ? .footnote.weight(.medium).monospacedDigit() : .footnote.weight(.medium))
                .foregroundStyle(FeishuSheetPalette.ink)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func standardCard(for item: MessageConversionItem) -> some View {
        Group {
            if item.accessible, let targetId = item.targetId {
                Button {
                    dismiss()
                    switch item.kind {
                    case .note: onOpenNote(targetId)
                    default: onOpenTask(targetId)
                    }
                } label: {
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(nonOrcaSummary(item))
                                .font(.subheadline)
                                .foregroundStyle(FeishuSheetPalette.ink)
                                .multilineTextAlignment(.leading)
                            if let time = item.createdAt?.shortTime {
                                Text(time)
                                    .font(.caption.monospacedDigit())
                                    .foregroundStyle(FeishuSheetPalette.mutedInk)
                            }
                        }
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(FeishuSheetPalette.mutedInk)
                    }
                    .padding(16)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(FeishuSheetPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: 16, style: .continuous)
                            .strokeBorder(FeishuSheetPalette.divider, lineWidth: 1)
                    }
                }
                .buttonStyle(.plain)
            } else {
                VStack(alignment: .leading, spacing: 4) {
                    Text(nonOrcaSummary(item))
                        .font(.subheadline)
                        .foregroundStyle(FeishuSheetPalette.ink)
                    if let time = item.createdAt?.shortTime {
                        Text(time)
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(FeishuSheetPalette.mutedInk)
                    }
                }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(FeishuSheetPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .strokeBorder(FeishuSheetPalette.divider, lineWidth: 1)
                }
            }
        }
    }

    private func bottomActionBar(for item: MessageConversionItem) -> some View {
        let isBusy = markingDoneId == item.id
        let isDisabled = markingDoneId != nil || cancellingId != nil || !space.network.isOnline
        return VStack(spacing: 8) {
            Text(space.network.isOnline
                 ? "确认任务已在 Orca 完成后，可手动同步完成标识给会话成员"
                 : "当前离线，联网后可标记已完成")
                .font(.caption)
                .foregroundStyle(Color(red: 104/255, green: 115/255, blue: 130/255))
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)

            Button {
                Task { await markDone(item) }
            } label: {
                HStack(spacing: 8) {
                    if isBusy {
                        ProgressView()
                            .controlSize(.small)
                            .tint(.white)
                        Text("正在标记已完成…")
                            .font(.subheadline.weight(.semibold))
                    } else {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.subheadline.weight(.semibold))
                        Text("标记已完成")
                            .font(.subheadline.weight(.semibold))
                    }
                }
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity, minHeight: 48)
                .background(
                    OrcaReceiptPalette.doneButtonFill.opacity(isDisabled ? 0.45 : 1.0),
                    in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                )
            }
            .buttonStyle(.plain)
            .disabled(isDisabled)
            .accessibilityIdentifier("markOrcaDoneButton")
        }
        .padding(.horizontal, 16)
        .padding(.top, 10)
        .padding(.bottom, 12)
        .background(FeishuSheetPalette.background)
        .overlay(alignment: .top) {
            Divider().overlay(FeishuSheetPalette.divider)
        }
    }
}

struct StatusText: View {
    let value: String

    var body: some View {
        Text(displayValue)
            .font(.caption.bold())
            .foregroundStyle(color)
    }

    private var displayValue: String {
        switch value {
        case "queued": return "排队中"
        case "claimed": return "已领取"
        case "running": return "运行中"
        case "succeeded": return "已成功"
        case "failed": return "失败"
        case "cancelled": return "已取消"
        default: return value
        }
    }

    private var color: Color {
        switch value {
        case "succeeded", "正常": return .green
        case "failed", "待修复": return .red
        case "running", "claimed": return .blue
        default: return .secondary
        }
    }
}
