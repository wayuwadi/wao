import SwiftUI

enum CalendarViewMode: String {
    case timeline
    case list
}

struct CalendarHeaderSection: View {
    @Binding var selectedDate: Date
    @Binding var viewMode: CalendarViewMode
    @Binding var monthExpanded: Bool
    let activeDays: Set<String>
    let hasActiveFilters: Bool
    let deviceCalendarActive: Bool
    let onToday: () -> Void
    let onOpenFilters: () -> Void
    let onAddAgenda: () -> Void

    @State private var displayedMonth: Date = CalendarClock.now

    private var todayKey: String { WorkDate.day(CalendarClock.now) }
    private var selectedKey: String { WorkDate.day(selectedDate) }
    private var yearMonth: (year: String, month: String) {
        ChineseLunar.chineseYearMonth(for: monthExpanded ? displayedMonth : selectedDate)
    }

    var body: some View {
        VStack(spacing: 0) {
            topBar
            if monthExpanded {
                CalendarCompactMonthView(
                    displayedMonth: $displayedMonth,
                    selectedDate: $selectedDate,
                    todayKey: todayKey,
                    activeDays: activeDays,
                    onPickDay: { picked in
                        selectedDate = picked
                        withAnimation(.snappy(duration: 0.24)) {
                            monthExpanded = false
                        }
                    }
                )
                .transition(.opacity.combined(with: .move(edge: .top)))
            } else {
                CalendarWeekStripView(
                    selectedDate: $selectedDate,
                    todayKey: todayKey,
                    activeDays: activeDays
                )
            }
            lunarBar
        }
        .background(Color(.systemBackground))
        .onChange(of: selectedDate) {
            if !ChineseLunar.isSameMonth(displayedMonth, selectedDate) {
                displayedMonth = selectedDate
            }
        }
        .onChange(of: monthExpanded) {
            if monthExpanded { displayedMonth = selectedDate }
        }
    }

    private var topBar: some View {
        HStack(spacing: 8) {
            Button {
                withAnimation(.snappy(duration: 0.24)) {
                    monthExpanded.toggle()
                }
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(yearMonth.year)
                        .font(.title3.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Text(yearMonth.month)
                        .font(.title3.weight(.bold))
                        .foregroundStyle(.primary)
                    Image(systemName: "chevron.down")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(.secondary)
                        .rotationEffect(.degrees(monthExpanded ? 180 : 0))
                        .padding(.leading, 1)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("选择月份")
            .accessibilityIdentifier("calendarMonthPicker")

            Spacer(minLength: 4)

            HStack(spacing: 4) {
                Button(action: onToday) {
                    Text("今天")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(selectedKey == todayKey ? Color.secondary : CalendarPalette.appleRed)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 5)
                        .background(
                            (selectedKey == todayKey ? Color(.secondarySystemFill) : CalendarPalette.appleRed.opacity(0.14)),
                            in: Capsule()
                        )
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("calendarToday")

                Button {
                    withAnimation(.easeInOut(duration: 0.18)) {
                        viewMode = viewMode == .timeline ? .list : .timeline
                    }
                } label: {
                    Image(systemName: viewMode == .timeline ? "list.bullet" : "calendar.day.timeline.left")
                        .font(.system(size: 16, weight: .medium))
                        .foregroundStyle(.primary)
                        .frame(width: 34, height: 34)
                        .background(Color(.secondarySystemFill), in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(viewMode == .timeline ? "切换到列表视图" : "切换到时间轴视图")
                .accessibilityIdentifier("calendarViewModeToggle")

                Button(action: onOpenFilters) {
                    ZStack(alignment: .topTrailing) {
                        Image(systemName: "line.3.horizontal.decrease.circle")
                            .font(.system(size: 16, weight: .medium))
                            .foregroundStyle((hasActiveFilters || deviceCalendarActive) ? Color.wao : .primary)
                            .frame(width: 34, height: 34)
                            .background(Color(.secondarySystemFill), in: Circle())
                        if hasActiveFilters || deviceCalendarActive {
                            Circle()
                                .fill(Color.wao)
                                .frame(width: 7, height: 7)
                                .offset(x: -1, y: 1)
                        }
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("日历来源筛选")
                .accessibilityIdentifier("calendarFilterButton")

                Button(action: onAddAgenda) {
                    Image(systemName: "plus")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(width: 34, height: 34)
                        .background(CalendarPalette.appleRed, in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("添加日程")
                .accessibilityIdentifier("addAgenda")
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 6)
        .padding(.bottom, 8)
    }

    private var lunarBar: some View {
        let info = ChineseLunar.info(for: selectedDate)
        return VStack(spacing: 0) {
            Divider().opacity(0.45)
            Text(info.fullLabel)
                .font(.footnote.weight(.medium))
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 7)
                .accessibilityIdentifier("calendarLunarBar")
            Divider().opacity(0.45)
        }
    }
}

// MARK: - 7-Day Swipeable Week Strip

private struct CalendarWeekStripView: View {
    @Binding var selectedDate: Date
    let todayKey: String
    let activeDays: Set<String>

    @State private var pageIndex = 1
    private static let weekdays = ["日", "一", "二", "三", "四", "五", "六"]

    private var selectedKey: String { WorkDate.day(selectedDate) }

    private func weekDates(offsetWeeks: Int) -> [Date] {
        let anchor = ChineseLunar.gregorianSundayFirst.date(byAdding: .day, value: offsetWeeks * 7, to: selectedDate) ?? selectedDate
        return ChineseLunar.weekDays(containing: anchor)
    }

    var body: some View {
        VStack(spacing: 2) {
            HStack(spacing: 0) {
                ForEach(0..<7, id: \.self) { idx in
                    Text(Self.weekdays[idx])
                        .font(.caption2.weight(.medium))
                        .foregroundStyle((idx == 0 || idx == 6) ? .tertiary : .secondary)
                        .frame(maxWidth: .infinity)
                }
            }
            .padding(.horizontal, 6)

            TabView(selection: $pageIndex) {
                weekRow(weekDates(offsetWeeks: -1)).tag(0)
                weekRow(weekDates(offsetWeeks: 0)).tag(1)
                weekRow(weekDates(offsetWeeks: 1)).tag(2)
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .frame(height: 58)
            .onChange(of: pageIndex) { _, newValue in
                guard newValue != 1 else { return }
                let delta = newValue == 2 ? 7 : -7
                if let shifted = ChineseLunar.gregorianSundayFirst.date(byAdding: .day, value: delta, to: selectedDate) {
                    selectedDate = shifted
                }
                pageIndex = 1
            }
        }
        .padding(.bottom, 4)
    }

    private func weekRow(_ days: [Date]) -> some View {
        HStack(spacing: 0) {
            ForEach(days, id: \.self) { dayDate in
                let key = WorkDate.day(dayDate)
                let isSelected = key == selectedKey
                let isToday = key == todayKey
                let isWeekend = ChineseLunar.isWeekend(dayDate)
                let lunar = ChineseLunar.info(for: dayDate)
                let hasDot = activeDays.contains(key)

                Button {
                    selectedDate = dayDate
                } label: {
                    VStack(spacing: 3) {
                        ZStack {
                            if isSelected {
                                Circle()
                                    .fill(isToday ? CalendarPalette.appleRed : Color.primary)
                                    .frame(width: 42, height: 42)
                            }
                            VStack(spacing: 0) {
                                Text("\(ChineseLunar.dayNumber(for: dayDate))")
                                    .font(.system(size: 17, weight: isSelected || isToday ? .semibold : .regular))
                                    .monospacedDigit()
                                    .foregroundStyle(dayTextColor(isSelected: isSelected, isToday: isToday, isWeekend: isWeekend))
                                Text(lunar.shortDayLabel)
                                    .font(.system(size: 9.5, weight: isSelected ? .medium : .regular))
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.8)
                                    .foregroundStyle(lunarTextColor(isSelected: isSelected, isToday: isToday, isWeekend: isWeekend))
                            }
                        }
                        .frame(width: 44, height: 44)

                        Circle()
                            .fill(hasDot ? (isToday ? CalendarPalette.appleRed : Color.secondary.opacity(0.65)) : Color.clear)
                            .frame(width: 4.5, height: 4.5)
                    }
                    .frame(maxWidth: .infinity)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 6)
    }

    private func dayTextColor(isSelected: Bool, isToday: Bool, isWeekend: Bool) -> Color {
        if isSelected {
            return isToday ? .white : Color(.systemBackground)
        }
        if isToday { return CalendarPalette.appleRed }
        return isWeekend ? .secondary : .primary
    }

    private func lunarTextColor(isSelected: Bool, isToday: Bool, isWeekend: Bool) -> Color {
        if isSelected {
            return isToday ? .white.opacity(0.92) : Color(.systemBackground).opacity(0.86)
        }
        if isToday { return CalendarPalette.appleRed.opacity(0.9) }
        return isWeekend ? Color.secondary.opacity(0.65) : .secondary
    }
}

// MARK: - Compact Collapsible Month Picker

private struct CalendarCompactMonthView: View {
    @Binding var displayedMonth: Date
    @Binding var selectedDate: Date
    let todayKey: String
    let activeDays: Set<String>
    let onPickDay: (Date) -> Void

    private static let weekdays = ["日", "一", "二", "三", "四", "五", "六"]
    private let columns = Array(repeating: GridItem(.flexible(), spacing: 0), count: 7)

    private var selectedKey: String { WorkDate.day(selectedDate) }
    private var days: [Date] { ChineseLunar.monthGridDays(containing: displayedMonth) }

    var body: some View {
        VStack(spacing: 8) {
            HStack {
                Button { shiftMonth(-1) } label: {
                    Image(systemName: "chevron.left")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 34, height: 30)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("上个月")

                Spacer()
                let ym = ChineseLunar.chineseYearMonth(for: displayedMonth)
                Text("\(ym.year) \(ym.month)")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.primary)
                Spacer()

                Button { shiftMonth(1) } label: {
                    Image(systemName: "chevron.right")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 34, height: 30)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("下个月")
            }
            .padding(.horizontal, 12)

            HStack(spacing: 0) {
                ForEach(0..<7, id: \.self) { idx in
                    Text(Self.weekdays[idx])
                        .font(.caption2.weight(.medium))
                        .foregroundStyle((idx == 0 || idx == 6) ? .tertiary : .secondary)
                        .frame(maxWidth: .infinity)
                }
            }
            .padding(.horizontal, 6)

            LazyVGrid(columns: columns, spacing: 4) {
                ForEach(days, id: \.self) { dayDate in
                    let inMonth = ChineseLunar.isSameMonth(dayDate, displayedMonth)
                    let key = WorkDate.day(dayDate)
                    let isSelected = key == selectedKey
                    let isToday = key == todayKey
                    let lunar = ChineseLunar.info(for: dayDate)
                    let hasDot = activeDays.contains(key)

                    Button {
                        onPickDay(dayDate)
                    } label: {
                        VStack(spacing: 2) {
                            ZStack {
                                if isSelected {
                                    Circle()
                                        .fill(isToday ? CalendarPalette.appleRed : Color.primary)
                                        .frame(width: 36, height: 36)
                                }
                                VStack(spacing: 0) {
                                    Text("\(ChineseLunar.dayNumber(for: dayDate))")
                                        .font(.system(size: 14, weight: isSelected || isToday ? .semibold : .regular))
                                        .monospacedDigit()
                                        .foregroundStyle(cellTextColor(inMonth: inMonth, isSelected: isSelected, isToday: isToday))
                                    Text(lunar.shortDayLabel)
                                        .font(.system(size: 8.5))
                                        .lineLimit(1)
                                        .foregroundStyle(cellLunarColor(inMonth: inMonth, isSelected: isSelected, isToday: isToday))
                                }
                            }
                            .frame(width: 38, height: 38)

                            Circle()
                                .fill(hasDot && inMonth ? (isToday ? CalendarPalette.appleRed : Color.secondary.opacity(0.6)) : Color.clear)
                                .frame(width: 4, height: 4)
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 6)
            .padding(.bottom, 8)
        }
    }

    private func shiftMonth(_ offset: Int) {
        if let next = ChineseLunar.gregorianSundayFirst.date(byAdding: .month, value: offset, to: displayedMonth) {
            displayedMonth = next
        }
    }

    private func cellTextColor(inMonth: Bool, isSelected: Bool, isToday: Bool) -> Color {
        if isSelected { return isToday ? .white : Color(.systemBackground) }
        if isToday { return CalendarPalette.appleRed }
        return inMonth ? .primary : .secondary.opacity(0.35)
    }

    private func cellLunarColor(inMonth: Bool, isSelected: Bool, isToday: Bool) -> Color {
        if isSelected { return isToday ? .white.opacity(0.9) : Color(.systemBackground).opacity(0.85) }
        if isToday { return CalendarPalette.appleRed.opacity(0.88) }
        return inMonth ? .secondary : .secondary.opacity(0.3)
    }
}
