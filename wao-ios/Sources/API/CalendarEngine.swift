import Foundation

// MARK: - Chinese Lunar Calendar & Date Grid

enum ChineseLunar {
    static var calendar: Calendar {
        var cal = Calendar(identifier: .chinese)
        cal.timeZone = WorkDate.zone
        return cal
    }

    static var gregorianSundayFirst: Calendar {
        var cal = WorkDate.calendar
        cal.firstWeekday = 1 // Sunday
        return cal
    }

    private static let stems = ["甲", "乙", "丙", "丁", "戊", "己", "庚", "辛", "壬", "癸"]
    private static let branches = ["子", "丑", "寅", "卯", "辰", "巳", "午", "未", "申", "酉", "戌", "亥"]
    private static let months = ["正月", "二月", "三月", "四月", "五月", "六月", "七月", "八月", "九月", "十月", "冬月", "腊月"]
    private static let days = [
        "初一", "初二", "初三", "初四", "初五", "初六", "初七", "初八", "初九", "初十",
        "十一", "十二", "十三", "十四", "十五", "十六", "十七", "十八", "十九", "二十",
        "廿一", "廿二", "廿三", "廿四", "廿五", "廿六", "廿七", "廿八", "廿九", "三十"
    ]
    private static let weekdayLabels = ["日", "一", "二", "三", "四", "五", "六"]

    struct Info: Equatable {
        let ganZhiYear: String
        let monthName: String
        let dayName: String
        let isLeapMonth: Bool
        let dayIndex: Int

        /// Apple Calendar week strip subtitle: shows month name on lunar day 1 (e.g. "冬月"), else day name (e.g. "十一").
        var shortDayLabel: String {
            dayIndex == 1 ? monthName : dayName
        }

        /// Full bar label, e.g. "丙午年冬月十一".
        var fullLabel: String {
            "\(ganZhiYear)\(monthName)\(dayName)"
        }
    }

    static func info(for date: Date) -> Info {
        let comps = calendar.dateComponents([.year, .month, .day, .isLeapMonth], from: date)
        let cycleYear = max(1, comps.year ?? 1)
        let stem = stems[(cycleYear - 1) % 10]
        let branch = branches[(cycleYear - 1) % 12]
        let ganZhi = "\(stem)\(branch)年"

        let monthIndex = max(1, min(12, comps.month ?? 1))
        let isLeap = comps.isLeapMonth ?? false
        let monthBase = months[monthIndex - 1]
        let monthName = isLeap ? "闰\(monthBase)" : monthBase

        let dayIndex = max(1, min(30, comps.day ?? 1))
        let dayName = days[dayIndex - 1]

        return Info(
            ganZhiYear: ganZhi,
            monthName: monthName,
            dayName: dayName,
            isLeapMonth: isLeap,
            dayIndex: dayIndex
        )
    }

    static func info(day: String) -> Info? {
        guard let date = WorkDate.date(day) else { return nil }
        return info(for: date)
    }

    static func chineseYearMonth(for date: Date) -> (year: String, month: String) {
        let comps = gregorianSundayFirst.dateComponents([.year, .month], from: date)
        return ("\(comps.year ?? 2026)年", "\(comps.month ?? 1)月")
    }

    static func weekdayShortLabel(for date: Date) -> String {
        let weekday = gregorianSundayFirst.component(.weekday, from: date) // 1 = Sun ... 7 = Sat
        return weekdayLabels[max(0, min(6, weekday - 1))]
    }

    static func dayNumber(for date: Date) -> Int {
        gregorianSundayFirst.component(.day, from: date)
    }

    static func isWeekend(_ date: Date) -> Bool {
        let weekday = gregorianSundayFirst.component(.weekday, from: date)
        return weekday == 1 || weekday == 7
    }

    /// Returns Sunday...Saturday (7 dates) containing `date`.
    static func weekDays(containing date: Date) -> [Date] {
        let cal = gregorianSundayFirst
        let startOfDay = cal.startOfDay(for: date)
        let weekday = cal.component(.weekday, from: startOfDay) // 1 = Sun
        let sunday = cal.date(byAdding: .day, value: -(weekday - 1), to: startOfDay) ?? startOfDay
        return (0..<7).compactMap { cal.date(byAdding: .day, value: $0, to: sunday) }
    }

    /// Returns Sunday-aligned month grid (35 or 42 dates) covering the month of `date`.
    static func monthGridDays(containing date: Date) -> [Date] {
        let cal = gregorianSundayFirst
        let comps = cal.dateComponents([.year, .month], from: date)
        guard let firstOfMonth = cal.date(from: comps),
              let range = cal.range(of: .day, in: .month, for: firstOfMonth) else {
            return weekDays(containing: date)
        }
        let firstWeekday = cal.component(.weekday, from: firstOfMonth) // 1 = Sun
        let leading = firstWeekday - 1
        let totalNeeded = leading + range.count
        let cells = totalNeeded <= 35 ? 35 : 42
        let gridStart = cal.date(byAdding: .day, value: -leading, to: firstOfMonth) ?? firstOfMonth
        return (0..<cells).compactMap { cal.date(byAdding: .day, value: $0, to: gridStart) }
    }

    static func isSameMonth(_ lhs: Date, _ rhs: Date) -> Bool {
        let cal = gregorianSundayFirst
        let a = cal.dateComponents([.year, .month], from: lhs)
        let b = cal.dateComponents([.year, .month], from: rhs)
        return a.year == b.year && a.month == b.month
    }

    static func minuteOfDay(for date: Date) -> Int {
        let comps = WorkDate.calendar.dateComponents([.hour, .minute], from: date)
        return (comps.hour ?? 0) * 60 + (comps.minute ?? 0)
    }

    static func formattedHHmm(minute: Int) -> String {
        let clamped = max(0, min(1439, minute))
        return String(format: "%02d:%02d", clamped / 60, clamped % 60)
    }
}

// MARK: - Apple Calendar Overlap & Cascade Layout Engine

enum TimelineLayout {
    struct Input: Equatable {
        let id: String
        let startMinute: Int
        let endMinute: Int
    }

    struct Options: Equatable {
        /// Events starting within strictly less than this threshold share side-by-side columns
        /// so titles are never sliced in half (default 20 min covers both <15 min and 15 min offsets).
        var nearStartMinutes: Int = 20
        /// Minimum visual duration in minutes for overlap detection.
        var minVisualMinutes: Int = 24
        var baseZIndex: Int = 2
        var maxZIndex: Int = 25
    }

    enum IndentMode: Equatable {
        case column
        case cluster
    }

    struct Frame: Equatable {
        let x: Double
        let y: Double
        let width: Double
        let height: Double
    }

    struct Placement: Equatable {
        let id: String
        let col: Int
        let colCount: Int
        let stackDepth: Int
        let indentMode: IndentMode
        let zIndex: Int
        let startMinute: Int
        let endMinute: Int

        func frame(
            in containerWidth: Double,
            hourHeight: Double,
            indentStep: Double = 9,
            maxIndent: Double = 32,
            minCardHeight: Double = 22
        ) -> Frame {
            let safeWidth = max(40, containerWidth)
            let gap = 2.0
            let rawIndent = min(Double(stackDepth) * indentStep, maxIndent)

            let x: Double
            let width: Double
            if rawIndent <= 0 {
                let colW = safeWidth / Double(max(1, colCount))
                x = Double(col) * colW
                width = max(24, colW - gap)
            } else if indentMode == .cluster {
                let indent = min(rawIndent, safeWidth * 0.42)
                let avail = max(24, safeWidth - indent)
                let colW = avail / Double(max(1, colCount))
                x = indent + Double(col) * colW
                width = max(24, colW - gap)
            } else {
                let colW = safeWidth / Double(max(1, colCount))
                let indent = min(rawIndent, colW * 0.42)
                x = Double(col) * colW + indent
                width = max(24, colW - indent - gap)
            }

            let clampedStart = max(0, min(1440, startMinute))
            let clampedEnd = max(clampedStart + 15, min(1440, endMinute))
            let y = (Double(clampedStart) / 60.0) * hourHeight
            let rawHeight = (Double(clampedEnd - clampedStart) / 60.0) * hourHeight
            let height = max(minCardHeight, rawHeight - 1.0)
            return Frame(x: x, y: y, width: width, height: height)
        }
    }

    private struct ParsedItem {
        let id: String
        let index: Int
        let start: Int
        let rawEnd: Int
        let visualEnd: Int
    }

    private struct PlacedItem {
        let item: ParsedItem
        let stackDepth: Int
    }

    private enum PendingPlacement {
        case column(item: ParsedItem, col: Int, stackDepth: Int)
        case cluster(item: ParsedItem, col: Int, colCount: Int, stackDepth: Int)
    }

    static func compute(_ inputs: [Input], options: Options = Options()) -> [String: Placement] {
        guard !inputs.isEmpty else { return [:] }
        let parsed: [ParsedItem] = inputs.enumerated().map { index, input in
            let start = max(0, min(1439, input.startMinute))
            let rawEnd = max(start + 1, min(1440, input.endMinute))
            let visualEnd = max(rawEnd, start + options.minVisualMinutes)
            return ParsedItem(id: input.id, index: index, start: start, rawEnd: rawEnd, visualEnd: visualEnd)
        }.sorted { a, b in
            if a.start != b.start { return a.start < b.start }
            let durA = a.rawEnd - a.start
            let durB = b.rawEnd - b.start
            if durA != durB { return durA > durB }
            return a.index < b.index
        }

        var result: [String: Placement] = [:]

        func flushCluster(_ cluster: [ParsedItem]) {
            var waves: [[ParsedItem]] = []
            for item in cluster {
                if let lastWave = waves.last, item.start - lastWave[0].start < options.nearStartMinutes {
                    waves[waves.count - 1].append(item)
                } else {
                    waves.append([item])
                }
            }
            guard let firstWave = waves.first else { return }

            var columns: [[PlacedItem]] = Array(repeating: [], count: firstWave.count)
            var placements: [PendingPlacement] = []

            func inspectCol(_ colIndex: Int, at start: Int) -> (depth: Int, safe: Bool) {
                let active = columns[colIndex].filter { $0.item.visualEnd > start }
                guard !active.isEmpty else { return (-1, true) }
                let maxDepth = active.map(\.stackDepth).max() ?? 0
                let latestActiveStart = active.map(\.item.start).max() ?? 0
                return (maxDepth, start - latestActiveStart >= options.nearStartMinutes)
            }

            for (i, item) in firstWave.enumerated() {
                columns[i].append(PlacedItem(item: item, stackDepth: 0))
                placements.append(.column(item: item, col: i, stackDepth: 0))
            }

            for w in 1..<waves.count {
                let wave = waves[w]
                let waveStart = wave[0].start

                if wave.count == 1 {
                    let item = wave[0]
                    var bestCol = -1
                    var bestDepth = Int.max
                    for c in 0..<columns.count {
                        let info = inspectCol(c, at: item.start)
                        if info.safe && info.depth < bestDepth {
                            bestDepth = info.depth
                            bestCol = c
                        }
                    }
                    if bestCol >= 0 {
                        let depth = bestDepth + 1
                        columns[bestCol].append(PlacedItem(item: item, stackDepth: depth))
                        placements.append(.column(item: item, col: bestCol, stackDepth: depth))
                    } else {
                        let newCol = columns.count
                        columns.append([PlacedItem(item: item, stackDepth: 0)])
                        placements.append(.column(item: item, col: newCol, stackDepth: 0))
                    }
                    continue
                }

                let safeCols = (0..<columns.count)
                    .map { col -> (col: Int, depth: Int, safe: Bool) in
                        let info = inspectCol(col, at: waveStart)
                        return (col, info.depth, info.safe)
                    }
                    .filter(\.safe)
                    .sorted { ($0.depth, $0.col) < ($1.depth, $1.col) }

                if safeCols.count >= wave.count {
                    for (i, item) in wave.enumerated() {
                        let target = safeCols[i]
                        let depth = target.depth + 1
                        columns[target.col].append(PlacedItem(item: item, stackDepth: depth))
                        placements.append(.column(item: item, col: target.col, stackDepth: depth))
                    }
                } else if columns.count == 1 && safeCols.count == 1 {
                    let depth = safeCols[0].depth + 1
                    for (i, item) in wave.enumerated() {
                        columns[0].append(PlacedItem(item: item, stackDepth: depth))
                        placements.append(.cluster(item: item, col: i, colCount: wave.count, stackDepth: depth))
                    }
                } else {
                    for (i, item) in wave.enumerated() {
                        if i < safeCols.count {
                            let target = safeCols[i]
                            let depth = target.depth + 1
                            columns[target.col].append(PlacedItem(item: item, stackDepth: depth))
                            placements.append(.column(item: item, col: target.col, stackDepth: depth))
                        } else {
                            let newCol = columns.count
                            columns.append([PlacedItem(item: item, stackDepth: 0)])
                            placements.append(.column(item: item, col: newCol, stackDepth: 0))
                        }
                    }
                }
            }

            let finalColCount = columns.count
            for entry in placements {
                switch entry {
                case .column(let item, let col, let depth):
                    result[item.id] = Placement(
                        id: item.id,
                        col: col,
                        colCount: finalColCount,
                        stackDepth: depth,
                        indentMode: .column,
                        zIndex: min(options.maxZIndex, options.baseZIndex + depth),
                        startMinute: item.start,
                        endMinute: item.rawEnd
                    )
                case .cluster(let item, let col, let colCount, let depth):
                    result[item.id] = Placement(
                        id: item.id,
                        col: col,
                        colCount: colCount,
                        stackDepth: depth,
                        indentMode: .cluster,
                        zIndex: min(options.maxZIndex, options.baseZIndex + depth),
                        startMinute: item.start,
                        endMinute: item.rawEnd
                    )
                }
            }
        }

        var cluster: [ParsedItem] = []
        var clusterEnd = -1
        for item in parsed {
            if !cluster.isEmpty && item.start >= clusterEnd {
                flushCluster(cluster)
                cluster = []
                clusterEnd = -1
            }
            cluster.append(item)
            clusterEnd = max(clusterEnd, item.visualEnd)
        }
        if !cluster.isEmpty {
            flushCluster(cluster)
        }
        return result
    }
}

// MARK: - Collapsible All-Day & Todo Partitioning

enum AllDayCollapse {
    struct Partition<T> {
        let visible: [T]
        let hiddenCount: Int
        let canToggle: Bool
    }

    static func partition<T>(_ items: [T], expanded: Bool, limit: Int = 2) -> Partition<T> {
        let safeLimit = max(1, limit)
        guard items.count > safeLimit else {
            return Partition(visible: items, hiddenCount: 0, canToggle: false)
        }
        if expanded {
            return Partition(visible: items, hiddenCount: 0, canToggle: true)
        }
        return Partition(
            visible: Array(items.prefix(safeLimit)),
            hiddenCount: items.count - safeLimit,
            canToggle: true
        )
    }
}

// MARK: - Unified Day Aggregation

struct AgendaAllDayEntry: Identifiable, Equatable {
    enum Kind: Equatable {
        case personal(AgendaItem, pendingSync: Bool)
        case external(ExternalCalendarFeed, ExternalCalendarEvent)
        case device(DeviceCalendarEvent)
        case todo(PhoneTodo, isDeadline: Bool, pendingSync: Bool)
    }

    let id: String
    let title: String
    let subtitle: String?
    let colorHex: String
    let kind: Kind

    var isDone: Bool {
        if case .todo(let todo, _, _) = kind { return todo.done }
        return false
    }
}

struct AgendaTimedEntry: Identifiable, Equatable {
    enum Kind: Equatable {
        case personal(AgendaItem, pendingSync: Bool)
        case external(ExternalCalendarFeed, ExternalCalendarEvent)
        case device(DeviceCalendarEvent)
        case todo(PhoneTodo, pendingSync: Bool)
    }

    let id: String
    let title: String
    let startMinute: Int
    let endMinute: Int
    let timeRangeLabel: String
    let location: String?
    let sourceLabel: String
    let colorHex: String
    let isReadOnly: Bool
    let isPendingSync: Bool
    let isDone: Bool
    let kind: Kind
}

struct AgendaDaySnapshot: Equatable {
    let day: String
    let allDayItems: [AgendaAllDayEntry]
    let timedItems: [AgendaTimedEntry]
    let placements: [String: TimelineLayout.Placement]
}

enum AgendaDayAggregator {
    static let personalColorHex = "#0EA5E9"
    static let taskExecutionColorHex = "#10B981"
    static let taskDeadlineColorHex = "#F59E0B"

    static func build(
        day: String,
        personalItems: [AgendaItem],
        todos: [PhoneTodo],
        externalFeeds: [ExternalCalendarFeed],
        deviceEvents: [DeviceCalendarEvent],
        filters: AgendaFilterPreferences,
        pendingIDs: Set<String> = []
    ) -> AgendaDaySnapshot {
        var allDay: [AgendaAllDayEntry] = []
        var timed: [AgendaTimedEntry] = []

        // 1. Personal agenda events
        if filters.showPersonal {
            for item in personalItems where PendingSyncOp.agendaMatches(entry: item.entry, occurrence: item.occurrence, day: day) {
                let pending = pendingIDs.contains(item.key)
                if item.entry.allDay {
                    guard filters.showAllDaySection else { continue }
                    allDay.append(AgendaAllDayEntry(
                        id: "personal-allday:\(item.key)",
                        title: item.entry.title,
                        subtitle: item.entry.location?.trimmed.isEmpty == false ? item.entry.location : "全天",
                        colorHex: personalColorHex,
                        kind: .personal(item, pendingSync: pending)
                    ))
                } else if let range = clampedDayMinutes(start: item.entry.start, end: item.entry.end, day: day) {
                    timed.append(AgendaTimedEntry(
                        id: "personal-timed:\(item.key)",
                        title: item.entry.title,
                        startMinute: range.start,
                        endMinute: range.end,
                        timeRangeLabel: range.label,
                        location: item.entry.location?.trimmed.isEmpty == false ? item.entry.location?.trimmed : nil,
                        sourceLabel: "我的日程",
                        colorHex: personalColorHex,
                        isReadOnly: false,
                        isPendingSync: pending,
                        isDone: false,
                        kind: .personal(item, pendingSync: pending)
                    ))
                }
            }
        }

        // 2. WAO external multi-source feeds
        for feed in externalFeeds where feed.enabled && filters.isFeedVisible(feed.id) {
            let color = feed.effectiveColorHex
            for event in feed.events where event.matches(day: day) {
                let title = feed.displayTitle(for: event)
                let location = feed.displayLocation(for: event)
                if event.allDay {
                    guard filters.showAllDaySection else { continue }
                    allDay.append(AgendaAllDayEntry(
                        id: "ext-allday:\(feed.id):\(event.id)",
                        title: title,
                        subtitle: feed.accountLabel,
                        colorHex: color,
                        kind: .external(feed, event)
                    ))
                } else if let range = clampedDayMinutes(start: event.start, end: event.end, day: day) {
                    timed.append(AgendaTimedEntry(
                        id: "ext-timed:\(feed.id):\(event.id)",
                        title: title,
                        startMinute: range.start,
                        endMinute: range.end,
                        timeRangeLabel: range.label,
                        location: location,
                        sourceLabel: "\(feed.accountLabel) · 只读",
                        colorHex: color,
                        isReadOnly: true,
                        isPendingSync: false,
                        isDone: false,
                        kind: .external(feed, event)
                    ))
                }
            }
        }

        // 3. Optional iOS EventKit device calendar events
        if filters.deviceCalendarEnabled {
            for event in deviceEvents where filters.isDeviceCalendarVisible(event.calendarID) && event.matches(day: day) {
                if event.allDay {
                    guard filters.showAllDaySection else { continue }
                    allDay.append(AgendaAllDayEntry(
                        id: "device-allday:\(event.id)",
                        title: event.title,
                        subtitle: event.calendarTitle,
                        colorHex: event.colorHex,
                        kind: .device(event)
                    ))
                } else if let range = clampedDayMinutes(start: event.start, end: event.end, day: day) {
                    timed.append(AgendaTimedEntry(
                        id: "device-timed:\(event.id)",
                        title: event.title,
                        startMinute: range.start,
                        endMinute: range.end,
                        timeRangeLabel: range.label,
                        location: event.location,
                        sourceLabel: "\(event.calendarTitle) · 本机只读",
                        colorHex: event.colorHex,
                        isReadOnly: true,
                        isPendingSync: false,
                        isDone: false,
                        kind: .device(event)
                    ))
                }
            }
        }

        // 4. Todos (timed execution goes to timeline; untimed execution & deadline go to all-day/todo area)
        var placedTimedTodoIDs = Set<String>()
        for todo in todos {
            if todo.done && !filters.showCompletedTasks { continue }
            let pending = pendingIDs.contains(todo.id)
            let isScheduledToday = todo.schedule == day
            let isDueToday = todo.deadline == day
            guard isScheduledToday || isDueToday else { continue }

            // Check if todo has an explicit timed window (startAt with time component)
            if filters.showTaskExecution,
               let startAt = todo.startAt?.trimmed, startAt.count >= 16, startAt.contains("T"),
               isScheduledToday {
                let endAt = (todo.endAt?.trimmed.isEmpty == false ? todo.endAt! : nil)
                    ?? defaultTodoEnd(from: startAt)
                if let range = clampedDayMinutes(start: startAt, end: endAt, day: day) {
                    placedTimedTodoIDs.insert(todo.id)
                    timed.append(AgendaTimedEntry(
                        id: "todo-timed:\(todo.id)",
                        title: todo.title,
                        startMinute: range.start,
                        endMinute: range.end,
                        timeRangeLabel: range.label,
                        location: nil,
                        sourceLabel: "待办执行",
                        colorHex: taskExecutionColorHex,
                        isReadOnly: false,
                        isPendingSync: pending,
                        isDone: todo.done,
                        kind: .todo(todo, pendingSync: pending)
                    ))
                    continue
                }
            }

            if placedTimedTodoIDs.contains(todo.id) { continue }
            guard filters.showAllDaySection else { continue }
            let includeAsExecution = isScheduledToday && filters.showTaskExecution
            let includeAsDeadline = isDueToday && filters.showTaskDeadline
            guard includeAsExecution || includeAsDeadline else { continue }

            let isDeadlineOnly = includeAsDeadline && !includeAsExecution
            allDay.append(AgendaAllDayEntry(
                id: "todo-allday:\(todo.id)",
                title: todo.title,
                subtitle: isDeadlineOnly ? "当天截止" : (isDueToday ? "执行 · 当天截止" : "执行安排"),
                colorHex: isDeadlineOnly ? taskDeadlineColorHex : taskExecutionColorHex,
                kind: .todo(todo, isDeadline: isDeadlineOnly, pendingSync: pending)
            ))
        }

        // Sort timed events by start minute, then longer duration first
        timed.sort { a, b in
            if a.startMinute != b.startMinute { return a.startMinute < b.startMinute }
            let durA = a.endMinute - a.startMinute
            let durB = b.endMinute - b.startMinute
            if durA != durB { return durA > durB }
            return a.id < b.id
        }

        // Sort all-day items: unfinished items first, then completed todos at bottom
        allDay.sort { a, b in
            if a.isDone != b.isDone { return !a.isDone }
            return false
        }

        let placements = TimelineLayout.compute(timed.map {
            TimelineLayout.Input(id: $0.id, startMinute: $0.startMinute, endMinute: $0.endMinute)
        })
        return AgendaDaySnapshot(day: day, allDayItems: allDay, timedItems: timed, placements: placements)
    }

    static func daysWithActivity(
        days: [String],
        personalByDay: [String: [AgendaItem]],
        todos: [PhoneTodo],
        externalFeeds: [ExternalCalendarFeed],
        deviceEvents: [DeviceCalendarEvent],
        filters: AgendaFilterPreferences
    ) -> Set<String> {
        var active = Set<String>()
        let daySet = Set(days)

        if filters.showPersonal {
            for day in days {
                if let items = personalByDay[day],
                   items.contains(where: { filters.showAllDaySection || !$0.entry.allDay }) {
                    active.insert(day)
                }
            }
        }

        for todo in todos {
            if todo.done && !filters.showCompletedTasks { continue }
            let hasTimedWindow = (todo.startAt?.trimmed.count ?? 0) >= 16 && (todo.startAt?.contains("T") == true)
            if filters.showTaskExecution && daySet.contains(todo.schedule) {
                if filters.showAllDaySection || hasTimedWindow {
                    active.insert(todo.schedule)
                }
            }
            if filters.showAllDaySection && filters.showTaskDeadline && daySet.contains(todo.deadline) {
                active.insert(todo.deadline)
            }
        }

        for feed in externalFeeds where feed.enabled && filters.isFeedVisible(feed.id) {
            for event in feed.events where filters.showAllDaySection || !event.allDay {
                for day in days where !active.contains(day) && event.matches(day: day) {
                    active.insert(day)
                }
            }
        }

        if filters.deviceCalendarEnabled {
            for event in deviceEvents where filters.isDeviceCalendarVisible(event.calendarID) && (filters.showAllDaySection || !event.allDay) {
                for day in days where !active.contains(day) && event.matches(day: day) {
                    active.insert(day)
                }
            }
        }

        return active
    }

    private static func defaultTodoEnd(from startAt: String) -> String {
        guard let startDate = WorkDate.date(startAt) else { return startAt }
        return WorkDate.time(startDate.addingTimeInterval(45 * 60))
    }

    static func clampedDayMinutes(start: String, end: String, day: String) -> (start: Int, end: Int, label: String)? {
        let startDay = String(start.prefix(10))
        let endDay = String(end.prefix(10))
        guard startDay.count == 10 else { return nil }

        let startMin: Int
        if startDay < day {
            startMin = 0
        } else {
            startMin = parseMinute(from: start) ?? 0
        }

        let endMin: Int
        if endDay.count == 10 && endDay > day {
            endMin = 1440
        } else {
            let parsedEnd = parseMinute(from: end) ?? (startMin + 45)
            endMin = parsedEnd > startMin ? parsedEnd : min(1440, startMin + 45)
        }

        let startText = ChineseLunar.formattedHHmm(minute: min(1439, startMin))
        let endText = endMin >= 1440 ? "24:00" : ChineseLunar.formattedHHmm(minute: endMin)
        return (startMin, max(startMin + 15, min(1440, endMin)), "\(startText) – \(endText)")
    }

    private static func parseMinute(from iso: String) -> Int? {
        guard iso.count >= 16 else { return nil }
        let idx = iso.index(iso.startIndex, offsetBy: 11)
        let hhmm = iso[idx..<iso.index(idx, offsetBy: 5)]
        let parts = hhmm.split(separator: ":")
        guard parts.count == 2, let h = Int(parts[0]), let m = Int(parts[1]),
              (0...23).contains(h), (0...59).contains(m) else { return nil }
        return h * 60 + m
    }
}
