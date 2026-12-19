import SwiftUI

struct CalendarTimelineView: View {
    let snapshot: AgendaDaySnapshot
    let isToday: Bool
    let scrollTrigger: Int
    let draftTodoIDs: Set<String>
    let onTapTimed: (AgendaTimedEntry) -> Void
    let onToggleTodo: (PhoneTodo) -> Void
    let onTapEmptyHour: (Int) -> Void

    @Environment(\.colorScheme) private var scheme
    @State private var didInitialScroll = false

    private let hourHeight: CGFloat = 64
    private let gutterWidth: CGFloat = 54
    private let trailingPadding: CGFloat = 8
    private let topPadding: CGFloat = 14
    private let bottomPadding: CGFloat = 44

    private var defaultScrollHour: Int {
        if isToday {
            let currentHour = ChineseLunar.minuteOfDay(for: .now) / 60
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
                ZStack(alignment: .topLeading) {
                    hourGrid
                    eventsOverlay
                    if isToday {
                        currentTimeIndicator
                    }
                }
                .frame(height: topPadding + hourHeight * 24 + bottomPadding)
                .frame(maxWidth: .infinity)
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

    private var currentTimeIndicator: some View {
        TimelineView(.periodic(from: .now, by: 60)) { context in
            let minute = ChineseLunar.minuteOfDay(for: context.date)
            let label = ChineseLunar.formattedHHmm(minute: minute)
            let y = topPadding + (CGFloat(minute) / 60.0) * hourHeight

            HStack(spacing: 0) {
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
            .zIndex(100)
            .allowsHitTesting(false)
            .accessibilityLabel("当前时间 \(label)")
            .accessibilityIdentifier("calendarNowLine")
        }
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
    let onTapAllDay: (AgendaAllDayEntry) -> Void
    let onTapTimed: (AgendaTimedEntry) -> Void
    let onToggleTodo: (PhoneTodo) -> Void
    let onTapDraft: (AgendaDraft) -> Void
    let onAddAgenda: () -> Void
    let onRefresh: () async -> Void

    @Environment(\.colorScheme) private var scheme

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
                Section("日程安排") {
                    ForEach(snapshot.timedItems) { entry in
                        timedRow(entry)
                    }
                }
            }

            if snapshot.allDayItems.isEmpty && snapshot.timedItems.isEmpty && drafts.isEmpty {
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
        .refreshable { await onRefresh() }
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
