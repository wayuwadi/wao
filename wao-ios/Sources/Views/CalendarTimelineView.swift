import SwiftUI

private struct AnchorPillWidthKey: PreferenceKey {
    static let defaultValue: [String: CGFloat] = [:]
    static func reduce(value: inout [String: CGFloat], nextValue: () -> [String: CGFloat]) {
        value.merge(nextValue(), uniquingKeysWith: { _, new in new })
    }
}

struct CalendarTimelineView: View {
    let snapshot: AgendaDaySnapshot
    let day: String
    let isToday: Bool
    let scrollTrigger: Int
    let draftTodoIDs: Set<String>
    let anchorConfig: CalendarTimeAnchorConfig
    let anchorsLocalVisible: Bool
    let exemptionContext: CalendarExemptionContext
    let isViewingOtherMember: Bool
    let onTapTimed: (AgendaTimedEntry) -> Void
    let onToggleTodo: (PhoneTodo) -> Void
    let onTapEmptyHour: (Int) -> Void
    let onDismissAnchorToday: (CalendarTimeAnchor) -> Void
    let onEditAnchor: (CalendarTimeAnchor) -> Void
    let onManageAnchors: () -> Void

    @Environment(\.colorScheme) private var scheme
    @State private var didInitialScroll = false
    @State private var pillWidths: [String: CGFloat] = [:]

    private let hourHeight: CGFloat = 64
    private let gutterWidth: CGFloat = 54
    private let trailingPadding: CGFloat = 8
    private let pillBaseTrailingInset: CGFloat = 15
    private let topPadding: CGFloat = 14
    private let bottomPadding: CGFloat = 44

    private var defaultScrollHour: Int {
        if isToday {
            let currentHour = ChineseLunar.minuteOfDay(for: CalendarClock.now) / 60
            return max(0, min(20, currentHour - 2))
        }
        if let earliest = snapshot.timedItems.first {
            return max(0, min(18, earliest.startMinute / 60 - 1))
        }
        return 7
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.vertical, showsIndicators: true) {
                TimelineView(.periodic(from: .now, by: 60)) { context in
                    let effectiveNow = CalendarClock.effectiveNow(context.date)
                    let nowMinute = ChineseLunar.minuteOfDay(for: effectiveNow)
                    let evaluation = CalendarTimeAnchorEngine.evaluateDay(
                        config: anchorConfig,
                        localVisible: anchorsLocalVisible,
                        day: day,
                        now: effectiveNow,
                        context: exemptionContext,
                        isViewingOtherMember: isViewingOtherMember
                    )
                    let anchorPlacements = CalendarTimeAnchorLayout.compute(
                        items: evaluation.activeItems,
                        hourHeight: Double(hourHeight),
                        isToday: evaluation.isToday,
                        nowMinute: nowMinute
                    )

                    ZStack(alignment: .topLeading) {
                        hourGrid
                            .zIndex(0)
                        anchorBackdropOverlay(evaluation: evaluation, placements: anchorPlacements)
                            .zIndex(1)
                        eventsOverlay
                            .zIndex(10)
                        if !evaluation.activeItems.isEmpty {
                            anchorPillsOverlay(evaluation: evaluation, placements: anchorPlacements)
                                .zIndex(40)
                        }
                        if isToday {
                            currentTimeIndicator(nowMinute: nowMinute)
                                .zIndex(100)
                        }
                    }
                    .frame(height: topPadding + hourHeight * 24 + bottomPadding)
                    .frame(maxWidth: .infinity)
                    .onPreferenceChange(AnchorPillWidthKey.self) { widths in
                        if widths != pillWidths {
                            pillWidths = widths
                        }
                    }
                }
            }
            .background(Color(.systemBackground))
            .onAppear {
                if !didInitialScroll {
                    didInitialScroll = true
                    scrollToTarget(proxy: proxy, animated: false)
                }
            }
            .onChange(of: scrollTrigger) {
                scrollToTarget(proxy: proxy, animated: true)
            }
        }
    }

    private func scrollToTarget(proxy: ScrollViewProxy, animated: Bool) {
        let target = "timeline-hour-\(defaultScrollHour)"
        if animated {
            withAnimation(.easeOut(duration: 0.25)) {
                proxy.scrollTo(target, anchor: .top)
            }
        } else {
            proxy.scrollTo(target, anchor: .top)
        }
    }

    private var hourGrid: some View {
        VStack(spacing: 0) {
            Color.clear.frame(height: topPadding)
            ForEach(0..<24, id: \.self) { hour in
                ZStack(alignment: .topLeading) {
                    HStack(alignment: .top, spacing: 0) {
                        Text(String(format: "%02d:00", hour))
                            .font(.caption2.weight(.medium))
                            .monospacedDigit()
                            .foregroundStyle(.secondary.opacity(0.75))
                            .frame(width: gutterWidth - 8, alignment: .trailing)
                            .offset(y: -7)
                            .padding(.trailing, 8)

                        VStack(spacing: 0) {
                            Rectangle()
                                .fill(Color(.separator).opacity(scheme == .dark ? 0.35 : 0.28))
                                .frame(height: 0.5)
                            Spacer()
                            Rectangle()
                                .fill(Color(.separator).opacity(scheme == .dark ? 0.14 : 0.12))
                                .frame(height: 0.5)
                            Spacer()
                        }
                        .padding(.trailing, trailingPadding)
                    }
                    .frame(height: hourHeight)
                    .contentShape(Rectangle())
                    .onTapGesture {
                        onTapEmptyHour(hour)
                    }
                }
                .id("timeline-hour-\(hour)")
            }
            // Bottom 24:00 boundary hairline
            HStack(spacing: 0) {
                Color.clear.frame(width: gutterWidth)
                Rectangle()
                    .fill(Color(.separator).opacity(scheme == .dark ? 0.35 : 0.28))
                    .frame(height: 0.5)
                    .padding(.trailing, trailingPadding)
            }
        }
    }

    private var eventsOverlay: some View {
        GeometryReader { geo in
            let trackWidth = max(80, geo.size.width - gutterWidth - trailingPadding)
            ZStack(alignment: .topLeading) {
                ForEach(snapshot.timedItems) { entry in
                    if let placement = snapshot.placements[entry.id] {
                        let frame = placement.frame(
                            in: Double(trackWidth),
                            hourHeight: Double(hourHeight),
                            indentStep: 9,
                            maxIndent: 32,
                            minCardHeight: 24
                        )
                        TimelineEventCard(
                            entry: entry,
                            height: CGFloat(frame.height),
                            canToggleTodo: canToggleTodo(entry),
                            onTap: { onTapTimed(entry) },
                            onToggleTodo: {
                                if case .todo(let todo, _) = entry.kind {
                                    onToggleTodo(todo)
                                }
                            }
                        )
                        .frame(width: CGFloat(frame.width), height: CGFloat(frame.height), alignment: .topLeading)
                        .offset(x: gutterWidth + CGFloat(frame.x), y: topPadding + CGFloat(frame.y))
                        .zIndex(Double(placement.zIndex))
                    }
                }
            }
        }
    }

    private func anchorBackdropOverlay(
        evaluation: CalendarDayAnchorsEvaluation,
        placements: [String: CalendarTimeAnchorLayout.Placement]
    ) -> some View {
        GeometryReader { geo in
            let trackWidth = max(80, geo.size.width - gutterWidth - trailingPadding)
            ZStack(alignment: .topLeading) {
                if let ddlMinute = evaluation.earliestDeadlineMinute {
                    let ddlTone = evaluation.earliestDeadlineTone ?? .amber
                    let ddlPalette = CalendarPalette.anchorPalette(tone: ddlTone, scheme: scheme)
                    let startY = topPadding + (CGFloat(ddlMinute) / 60.0) * hourHeight
                    let twilightHeight = max(0, (CGFloat(1440 - ddlMinute) / 60.0) * hourHeight)

                    Rectangle()
                        .fill(ddlPalette.twilight)
                        .frame(width: trackWidth, height: twilightHeight)
                        .overlay(alignment: .top) {
                            if evaluation.earliestDeadlinePhase?.showsTwilightEdgeGlow == true {
                                LinearGradient(
                                    colors: [ddlPalette.twilightEdge, .clear],
                                    startPoint: .top,
                                    endPoint: .bottom
                                )
                                .frame(height: 12)
                            }
                        }
                        .offset(x: gutterWidth, y: startY)
                        .accessibilityIdentifier("calendarAnchorTwilight")
                        .accessibilityHidden(true)
                }

                ForEach(evaluation.activeItems) { rendered in
                    let palette = CalendarPalette.anchorPalette(tone: rendered.anchor.tone, scheme: scheme)
                    let lineY = topPadding + (CGFloat(rendered.minuteOfDay) / 60.0) * hourHeight
                    let isHighlightLine: Bool = {
                        switch rendered.phase {
                        case .approaching, .arrived: return true
                        default: return false
                        }
                    }()
                    let strokeColor = (isHighlightLine ? palette.active : palette.line)
                        .opacity(rendered.phase.lineOpacity)
                    let style = rendered.phase.isSolid
                        ? StrokeStyle(lineWidth: CGFloat(rendered.phase.lineWidth), lineCap: .butt)
                        : StrokeStyle(lineWidth: CGFloat(rendered.phase.lineWidth), lineCap: .butt, dash: [4, 3])
                    let lineEndX: CGFloat = {
                        let defaultEndX = gutterWidth + trackWidth
                        guard let placement = placements[rendered.id],
                              abs(placement.pillCenterY - placement.lineY) <= 6,
                              let measuredWidth = pillWidths[rendered.id],
                              measuredWidth > 0 else {
                            return defaultEndX
                        }
                        let pillRightInset = pillBaseTrailingInset + CGFloat(placement.trailingOffset)
                        return max(gutterWidth, min(defaultEndX, geo.size.width - pillRightInset - measuredWidth - 7))
                    }()

                    if lineEndX > gutterWidth {
                        Path { path in
                            path.move(to: CGPoint(x: gutterWidth, y: lineY))
                            path.addLine(to: CGPoint(x: lineEndX, y: lineY))
                        }
                        .stroke(strokeColor, style: style)
                        .accessibilityHidden(true)
                    }
                }
            }
        }
        .allowsHitTesting(false)
    }

    private func anchorPillsOverlay(
        evaluation: CalendarDayAnchorsEvaluation,
        placements: [String: CalendarTimeAnchorLayout.Placement]
    ) -> some View {
        GeometryReader { geo in
            let containerWidth = geo.size.width
            let trackWidth = max(80, containerWidth - gutterWidth - trailingPadding)
            let maxPillWidth = min(176, max(132, trackWidth * 0.52))
            ZStack(alignment: .topTrailing) {
                ForEach(evaluation.activeItems) { rendered in
                    if let placement = placements[rendered.id] {
                        let centerY = topPadding + CGFloat(placement.pillCenterY)
                        anchorPillMenu(
                            rendered: rendered,
                            isToday: evaluation.isToday
                        )
                        .frame(maxWidth: maxPillWidth, alignment: .trailing)
                        .padding(.trailing, pillBaseTrailingInset + CGFloat(placement.trailingOffset))
                        .offset(y: centerY - 14)
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
        }
    }

    private func anchorPillMenu(rendered: RenderedCalendarTimeAnchor, isToday: Bool) -> some View {
        let palette = CalendarPalette.anchorPalette(tone: rendered.anchor.tone, scheme: scheme)
        let hasSurface = rendered.phase.hasPillSurface
        let dotColor = palette.active
        let bgColor = hasSurface ? palette.pillBackground : Color(.systemBackground).opacity(scheme == .dark ? 0.90 : 0.96)
        let borderColor = hasSurface ? palette.pillBorder : Color.clear
        let horizontalPadding: CGFloat = hasSurface ? 7 : 6

        return Menu {
            Text("\(rendered.anchor.time) \(rendered.anchor.title)")
            if isToday {
                Button {
                    onDismissAnchorToday(rendered.anchor)
                } label: {
                    Label("今天先忽略", systemImage: "eye.slash")
                }
            }
            Button {
                onEditAnchor(rendered.anchor)
            } label: {
                Label("编辑此锚点", systemImage: "pencil")
            }
            Button {
                onManageAnchors()
            } label: {
                Label("管理全部锚点", systemImage: "slider.horizontal.3")
            }
        } label: {
            HStack(spacing: 4) {
                Circle()
                    .fill(dotColor)
                    .frame(width: 5, height: 5)
                Text(rendered.anchor.time)
                    .font(.system(size: 10.5, weight: .semibold))
                    .monospacedDigit()
                    .fixedSize(horizontal: true, vertical: false)
                Text(rendered.anchor.title)
                    .font(.system(size: 10.5, weight: .medium))
                    .lineLimit(1)
                    .truncationMode(.tail)
                if let suffix = rendered.suffix {
                    Text(suffix)
                        .font(.system(size: 10.5, weight: .medium))
                        .monospacedDigit()
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }
            }
            .foregroundStyle(palette.text)
            .opacity(rendered.phase.pillOpacity)
            .padding(.horizontal, horizontalPadding)
            .padding(.vertical, 3)
            .background(bgColor, in: Capsule())
            .overlay(
                Capsule()
                    .stroke(borderColor, lineWidth: 0.75)
            )
            .background(
                GeometryReader { proxy in
                    Color.clear.preference(key: AnchorPillWidthKey.self, value: [rendered.id: proxy.size.width])
                }
            )
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .accessibilityLabel("时间锚点 \(rendered.pillAccessibilityText)")
        .accessibilityIdentifier("calendarAnchorPill-\(rendered.anchor.id)")
    }

    private func currentTimeIndicator(nowMinute: Int) -> some View {
        let label = ChineseLunar.formattedHHmm(minute: nowMinute)
        let y = topPadding + (CGFloat(nowMinute) / 60.0) * hourHeight

        return HStack(spacing: 0) {
            Text(label)
                .font(.system(size: 11, weight: .bold))
                .monospacedDigit()
                .foregroundStyle(.white)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(CalendarPalette.appleRed, in: Capsule())
                .frame(width: gutterWidth - 4, alignment: .trailing)
                .padding(.trailing, 4)

            Rectangle()
                .fill(CalendarPalette.appleRed)
                .frame(height: 1.5)
                .padding(.trailing, 2)
        }
        .offset(y: y - 9)
        .allowsHitTesting(false)
        .accessibilityLabel("当前时间 \(label)")
        .accessibilityIdentifier("calendarNowLine")
    }

    private func canToggleTodo(_ entry: AgendaTimedEntry) -> Bool {
        if case .todo(let todo, let pending) = entry.kind {
            return (todo.editVersion != nil || pending) && !draftTodoIDs.contains(todo.id)
        }
        return false
    }
}

// MARK: - Apple Calendar Styled Event Card

private struct TimelineEventCard: View {
    let entry: AgendaTimedEntry
    let height: CGFloat
    let canToggleTodo: Bool
    let onTap: () -> Void
    let onToggleTodo: () -> Void

    @Environment(\.colorScheme) private var scheme

    private var isCompact: Bool { height < 38 }
    private var showExtraLine: Bool { height >= 64 }

    var body: some View {
        let palette = CalendarPalette.cardPalette(hex: entry.colorHex, scheme: scheme)
        Button(action: onTap) {
            HStack(alignment: .top, spacing: 6) {
                Capsule()
                    .fill(palette.accentBar)
                    .frame(width: 3)
                    .padding(.vertical, isCompact ? 3 : 4)

                if case .todo = entry.kind {
                    Button(action: onToggleTodo) {
                        Image(systemName: entry.isDone ? "checkmark.circle.fill" : "circle")
                            .font(.system(size: isCompact ? 13 : 15, weight: .medium))
                            .foregroundStyle(entry.isDone ? Color.green : palette.accentBar)
                    }
                    .buttonStyle(.plain)
                    .disabled(!canToggleTodo)
                    .padding(.top, isCompact ? 3 : 5)
                }

                if isCompact {
                    HStack(spacing: 4) {
                        Text(entry.title)
                            .font(.caption.weight(.semibold))
                            .strikethrough(entry.isDone)
                            .foregroundStyle(entry.isDone ? palette.title.opacity(0.6) : palette.title)
                            .lineLimit(1)
                        Spacer(minLength: 2)
                        Text(String(entry.timeRangeLabel.prefix(5)))
                            .font(.caption2)
                            .monospacedDigit()
                            .foregroundStyle(palette.subtitle)
                            .lineLimit(1)
                    }
                    .padding(.vertical, 3)
                } else {
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 4) {
                            Text(entry.title)
                                .font(.footnote.weight(.semibold))
                                .strikethrough(entry.isDone)
                                .foregroundStyle(entry.isDone ? palette.title.opacity(0.6) : palette.title)
                                .lineLimit(height > 84 ? 2 : 1)
                            if entry.isPendingSync {
                                Circle()
                                    .fill(Color.orange)
                                    .frame(width: 6, height: 6)
                            }
                        }

                        HStack(spacing: 3) {
                            Image(systemName: "clock")
                                .font(.system(size: 10, weight: .medium))
                            Text(entry.timeRangeLabel)
                                .font(.caption2.weight(.medium))
                                .monospacedDigit()
                                .lineLimit(1)
                        }
                        .foregroundStyle(palette.subtitle)

                        if showExtraLine {
                            if let location = entry.location, !location.isEmpty {
                                HStack(spacing: 3) {
                                    Image(systemName: "mappin")
                                        .font(.system(size: 9.5))
                                    Text(location)
                                        .font(.caption2)
                                        .lineLimit(1)
                                }
                                .foregroundStyle(palette.subtitle.opacity(0.9))
                            } else if entry.isReadOnly {
                                Text(entry.sourceLabel)
                                    .font(.caption2)
                                    .foregroundStyle(palette.subtitle.opacity(0.8))
                                    .lineLimit(1)
                            }
                        }
                    }
                    .padding(.vertical, 5)
                }

                Spacer(minLength: 0)
            }
            .padding(.leading, 4)
            .padding(.trailing, 6)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(palette.background, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .stroke(palette.border, lineWidth: 1)
            )
            .shadow(color: Color.black.opacity(scheme == .dark ? 0.25 : 0.06), radius: 1.5, x: 0, y: 0.5)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - List View Mode

struct CalendarDayListView: View {
    let snapshot: AgendaDaySnapshot
    let drafts: [AgendaDraft]
    let draftTodoIDs: Set<String>
    let anchorEvaluation: CalendarDayAnchorsEvaluation
    let onTapAllDay: (AgendaAllDayEntry) -> Void
    let onTapTimed: (AgendaTimedEntry) -> Void
    let onToggleTodo: (PhoneTodo) -> Void
    let onTapDraft: (AgendaDraft) -> Void
    let onAddAgenda: () -> Void
    let onDismissAnchorToday: (CalendarTimeAnchor) -> Void
    let onEditAnchor: (CalendarTimeAnchor) -> Void
    let onManageAnchors: () -> Void
    let onRefresh: () async -> Void

    @Environment(\.colorScheme) private var scheme

    private var dayListSegments: [CalendarDayListSegment] {
        CalendarDayListEngine.segments(
            timedItems: snapshot.timedItems,
            anchors: anchorEvaluation.activeItems
        )
    }

    var body: some View {
        List {
            if !drafts.isEmpty {
                Section("本机草稿") {
                    ForEach(drafts) { draft in
                        Button {
                            onTapDraft(draft)
                        } label: {
                            HStack {
                                Text(draft.title.trimmed.isEmpty ? "未命名日程" : draft.title)
                                    .foregroundStyle(.primary)
                                Spacer()
                                Text(WorkDate.day(draft.start))
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }

            if !snapshot.allDayItems.isEmpty {
                Section("全天与待办") {
                    ForEach(snapshot.allDayItems) { entry in
                        allDayRow(entry)
                    }
                }
            }

            if !snapshot.timedItems.isEmpty {
                ForEach(Array(dayListSegments.enumerated()), id: \.element.id) { index, segment in
                    switch segment {
                    case .anchor(let rendered):
                        if index == 0 {
                            Section {
                                anchorDividerRow(rendered)
                            } header: {
                                Text("日程安排")
                            }
                            .environment(\.defaultMinListRowHeight, 26)
                        } else {
                            Section {
                                anchorDividerRow(rendered)
                            }
                            .environment(\.defaultMinListRowHeight, 26)
                        }
                    case .events(_, let entries):
                        if index == 0 {
                            Section {
                                ForEach(entries) { entry in
                                    timedRow(entry)
                                }
                            } header: {
                                Text("日程安排")
                            }
                        } else {
                            Section {
                                ForEach(entries) { entry in
                                    timedRow(entry)
                                }
                            }
                        }
                    }
                }
            }

            if snapshot.allDayItems.isEmpty && snapshot.timedItems.isEmpty && drafts.isEmpty {
                if !anchorEvaluation.activeItems.isEmpty {
                    Section {
                        ForEach(anchorEvaluation.activeItems) { rendered in
                            anchorDividerRow(rendered)
                        }
                    } header: {
                        Text("时间标尺")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                }
                Section {
                    VStack(spacing: 12) {
                        Image(systemName: "calendar")
                            .font(.largeTitle)
                            .foregroundStyle(.secondary.opacity(0.6))
                        Text("当天暂无安排")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                        Button {
                            onAddAgenda()
                        } label: {
                            Label("新建日程", systemImage: "plus")
                                .font(.subheadline.weight(.semibold))
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(Color.wao)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 36)
                    .listRowBackground(Color.clear)
                }
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(8)
        .refreshable { await onRefresh() }
    }

    private func anchorDividerRow(_ rendered: RenderedCalendarTimeAnchor) -> some View {
        let palette = CalendarPalette.anchorPalette(tone: rendered.anchor.tone, scheme: scheme)
        let strokeStyle = rendered.phase.isSolid
            ? StrokeStyle(lineWidth: 1.5, lineCap: .butt)
            : StrokeStyle(lineWidth: 1.0, lineCap: .butt, dash: [4, 3])
        let lineColor = (rendered.phase.hasPillSurface ? palette.active : palette.line)
            .opacity(rendered.phase.lineOpacity)
        let horizontalPadding: CGFloat = rendered.phase.hasPillSurface ? 7 : 0

        return Menu {
            Text("\(rendered.anchor.time) \(rendered.anchor.title)")
            if anchorEvaluation.isToday {
                Button {
                    onDismissAnchorToday(rendered.anchor)
                } label: {
                    Label("今天先忽略", systemImage: "eye.slash")
                }
            }
            Button {
                onEditAnchor(rendered.anchor)
            } label: {
                Label("编辑此锚点", systemImage: "pencil")
            }
            Button {
                onManageAnchors()
            } label: {
                Label("管理全部锚点", systemImage: "slider.horizontal.3")
            }
        } label: {
            HStack(spacing: 8) {
                GeometryReader { geo in
                    Path { path in
                        path.move(to: CGPoint(x: 0, y: geo.size.height / 2))
                        path.addLine(to: CGPoint(x: geo.size.width, y: geo.size.height / 2))
                    }
                    .stroke(lineColor, style: strokeStyle)
                }
                .frame(minWidth: 24, maxWidth: .infinity)
                .frame(height: 12)

                HStack(spacing: 4) {
                    Circle()
                        .fill(palette.active)
                        .frame(width: 5, height: 5)
                    Text(rendered.anchor.time)
                        .font(.caption2.weight(.semibold))
                        .monospacedDigit()
                        .fixedSize(horizontal: true, vertical: false)
                    Text(rendered.anchor.title)
                        .font(.caption2.weight(.medium))
                        .lineLimit(1)
                        .truncationMode(.tail)
                    if let suffix = rendered.suffix {
                        Text(suffix)
                            .font(.caption2.weight(.medium))
                            .monospacedDigit()
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                    }
                }
                .foregroundStyle(palette.text)
                .opacity(rendered.phase.pillOpacity)
                .padding(.horizontal, horizontalPadding)
                .padding(.vertical, 2)
                .background(
                    rendered.phase.hasPillSurface ? palette.pillBackground : Color.clear,
                    in: Capsule()
                )
                .overlay(
                    Capsule()
                        .stroke(rendered.phase.hasPillSurface ? palette.pillBorder : Color.clear, lineWidth: 0.75)
                )
                .layoutPriority(1)
            }
            .padding(.vertical, 2)
            .contentShape(Rectangle())
        }
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
        .accessibilityLabel("时间锚点分隔线 \(rendered.pillAccessibilityText)")
        .accessibilityIdentifier("calendarListAnchorRow-\(rendered.anchor.id)")
    }

    private func allDayRow(_ entry: AgendaAllDayEntry) -> some View {
        let color = CalendarPalette.color(hex: entry.colorHex)
        return HStack(spacing: 10) {
            Capsule()
                .fill(color)
                .frame(width: 3.5, height: 28)

            if case .todo(let todo, _, let pending) = entry.kind {
                let canToggle = (todo.editVersion != nil || pending) && !draftTodoIDs.contains(todo.id)
                Button {
                    onToggleTodo(todo)
                } label: {
                    Image(systemName: todo.done ? "checkmark.circle.fill" : "circle")
                        .font(.title3)
                        .foregroundStyle(todo.done ? Color.green : color)
                }
                .buttonStyle(.plain)
                .disabled(!canToggle)
            }

            Button {
                onTapAllDay(entry)
            } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(entry.title)
                        .font(.body.weight(.medium))
                        .strikethrough(entry.isDone)
                        .foregroundStyle(entry.isDone ? .secondary : .primary)
                    if let sub = entry.subtitle, !sub.isEmpty {
                        Text(sub)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }

    private func timedRow(_ entry: AgendaTimedEntry) -> some View {
        let color = CalendarPalette.color(hex: entry.colorHex)
        return HStack(spacing: 10) {
            Capsule()
                .fill(color)
                .frame(width: 3.5)
                .padding(.vertical, 2)

            if case .todo(let todo, let pending) = entry.kind {
                let canToggle = (todo.editVersion != nil || pending) && !draftTodoIDs.contains(todo.id)
                Button {
                    onToggleTodo(todo)
                } label: {
                    Image(systemName: todo.done ? "checkmark.circle.fill" : "circle")
                        .font(.title3)
                        .foregroundStyle(todo.done ? Color.green : color)
                }
                .buttonStyle(.plain)
                .disabled(!canToggle)
            }

            Button {
                onTapTimed(entry)
            } label: {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(entry.title)
                            .font(.body.weight(.medium))
                            .strikethrough(entry.isDone)
                            .foregroundStyle(entry.isDone ? .secondary : .primary)
                        if entry.isPendingSync {
                            Text("待同步")
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(.orange)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Color.orange.opacity(0.12), in: Capsule())
                        }
                    }
                    HStack(spacing: 8) {
                        Label(entry.timeRangeLabel, systemImage: "clock")
                            .font(.caption)
                            .monospacedDigit()
                            .foregroundStyle(color)
                        if entry.isReadOnly {
                            Text(entry.sourceLabel)
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                    }
                    if let loc = entry.location, !loc.isEmpty {
                        Label(loc, systemImage: "mappin")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }
}
