import Foundation

// MARK: - Priority Semantic Tone (PR #440 P2-2: Distinct WCAG AA >= 4.5:1)

enum DailyReviewPriorityTone: String, Equatable, CaseIterable, Sendable {
    case urgent   // P0: 红底深红字
    case high     // P1: 暖橙底深橙字
    case medium   // P2: 青绿底深青字（与小记品牌蓝 #4358D6 明确区分）
    case low      // P3/其他: 浅灰底深灰字

    static func resolve(priority: String?) -> DailyReviewPriorityTone {
        let normalized = (priority ?? "").trimmed.uppercased()
        switch normalized {
        case "P0", "紧急", "URGENT":
            return .urgent
        case "P1", "高", "HIGH":
            return .high
        case "P2", "中", "MEDIUM":
            return .medium
        default:
            return .low
        }
    }
}

// MARK: - Daily / Weekly Review Scope

enum DailyReviewScope: String, CaseIterable, Identifiable, Equatable, Sendable {
    case today
    case week

    var id: String { rawValue }

    var title: String {
        switch self {
        case .today: return "今日复盘"
        case .week: return "本周复盘"
        }
    }

    var shortLabel: String {
        switch self {
        case .today: return "今日"
        case .week: return "本周"
        }
    }
}

// MARK: - Review Window

struct DailyReviewWindow: Equatable, Sendable {
    let scope: DailyReviewScope
    let startDay: String
    let endDay: String
    let subtitle: String

    func contains(dayString: String?) -> Bool {
        guard let raw = dayString?.trimmed, raw.count >= 10 else { return false }
        let prefix = String(raw.prefix(10))
        return prefix >= startDay && prefix <= endDay
    }

    func contains(epochMs: Int64) -> Bool {
        guard epochMs > 0 else { return false }
        let date = Date(timeIntervalSince1970: Double(epochMs) / 1000.0)
        return contains(dayString: WorkDate.day(date))
    }
}

// MARK: - Aggregated Snapshot Sections

struct DailyReviewTodoItem: Equatable, Identifiable, Sendable {
    let id: String
    let title: String
    let projectName: String?
    let priority: String?
    let timeLabel: String?
}

struct DailyReviewCompletedTodosSection: Equatable, Sendable {
    let count: Int
    let items: [DailyReviewTodoItem]

    var isEmpty: Bool { count == 0 }
}

struct DailyReviewNoteItem: Equatable, Identifiable, Sendable {
    let id: String
    let title: String
    let excerpt: String
    let tags: [String]
    let timeLabel: String?
}

struct DailyReviewNotesSection: Equatable, Sendable {
    let count: Int
    let items: [DailyReviewNoteItem]

    var isEmpty: Bool { count == 0 }
}

struct DailyReviewBookItem: Equatable, Identifiable, Sendable {
    let id: String
    let title: String
    let author: String
    let progress: Int?
    let noteCount: Int
}

struct DailyReviewWeReadSection: Equatable, Sendable {
    let durationSec: Int
    let durationText: String
    let activeDays: Int?
    let streakDays: Int
    let totalNoteCount: Int
    let topBooks: [DailyReviewBookItem]

    var isEmpty: Bool {
        durationSec <= 0 && topBooks.isEmpty && totalNoteCount <= 0
    }
}

struct DailyReviewVoiceItem: Equatable, Identifiable, Sendable {
    let id: String
    let title: String
    let excerpt: String
    let durationText: String
    let timeLabel: String?
    let hasAnalysis: Bool
}

struct DailyReviewVoiceSection: Equatable, Sendable {
    let count: Int
    let totalDurationSec: Int
    let totalDurationText: String
    let items: [DailyReviewVoiceItem]

    var isEmpty: Bool { count == 0 }
}

struct DailyReviewAutoEvolveSection: Equatable, Sendable {
    let runId: String
    let status: AutoEvolveStatus
    let scopeLabel: String
    let roundProgressText: String
    let deliveredPrs: [AutoEvolveDeliveredPr]
    let summaryLines: [String]
    let updatedLabel: String?

    var isEmpty: Bool { false }
}

struct DailyReviewSnapshot: Equatable, Sendable {
    let scope: DailyReviewScope
    let window: DailyReviewWindow
    let completedTodos: DailyReviewCompletedTodosSection
    let newNotes: DailyReviewNotesSection
    let weRead: DailyReviewWeReadSection?
    let voiceRecordings: DailyReviewVoiceSection
    let autoEvolve: DailyReviewAutoEvolveSection?

    var visibleModuleCount: Int {
        var total = 0
        if !completedTodos.isEmpty { total += 1 }
        if !newNotes.isEmpty { total += 1 }
        if let weRead, !weRead.isEmpty { total += 1 }
        if !voiceRecordings.isEmpty { total += 1 }
        if autoEvolve != nil { total += 1 }
        return total
    }

    var isCompletelyEmpty: Bool {
        visibleModuleCount == 0
    }
}

// MARK: - Aggregation Engine (Pure Client-Side)

enum DailyReviewEngine {
    static func window(for scope: DailyReviewScope, now: Date = .now) -> DailyReviewWindow {
        let endDay = WorkDate.day(now)
        switch scope {
        case .today:
            let md = WorkDate.monthDay(endDay)
            let weekday = WorkDate.weekdayShort(endDay)
            let subtitle = weekday.isEmpty ? md : "\(md) \(weekday)"
            return DailyReviewWindow(scope: .today, startDay: endDay, endDay: endDay, subtitle: subtitle)
        case .week:
            let startDay = WorkDate.day(now, offset: -6)
            let subtitle = "\(WorkDate.monthDay(startDay)) – \(WorkDate.monthDay(endDay)) · 近 7 日"
            return DailyReviewWindow(scope: .week, startDay: startDay, endDay: endDay, subtitle: subtitle)
        }
    }

    static func buildSnapshot(
        scope: DailyReviewScope,
        todos: [PhoneTodo],
        notes: [Note],
        weReadOverview: WeReadOverview?,
        voiceRecordings: [VoiceRecordingSummary],
        autoEvolve: AutoEvolveCurrentResponse?,
        currentMemberId: String? = nil,
        now: Date = .now
    ) -> DailyReviewSnapshot {
        let win = window(for: scope, now: now)

        // 1. Completed Todos
        let matchedTodos = todos
            .filter { todo in
                let isCompleted = todo.status == "已完成" || !(todo.completedAt?.trimmed.isEmpty ?? true)
                guard isCompleted else { return false }
                let candidateDay = todo.completedAt ?? todo.updatedAt ?? todo.due
                return win.contains(dayString: candidateDay)
            }
            .sorted { lhs, rhs in
                let l = lhs.completedAt ?? lhs.updatedAt ?? lhs.due ?? ""
                let r = rhs.completedAt ?? rhs.updatedAt ?? rhs.due ?? ""
                return l > r
            }

        let todoItems = matchedTodos.prefix(6).map { todo in
            DailyReviewTodoItem(
                id: todo.id,
                title: todo.title.trimmed.isEmpty ? "未命名待办" : todo.title.trimmed,
                projectName: todo.project?.trimmed.isEmpty == false ? todo.project?.trimmed : nil,
                priority: todo.pr?.trimmed.isEmpty == false ? todo.pr?.trimmed : nil,
                timeLabel: formatTimeLabel(todo.completedAt ?? todo.updatedAt ?? todo.due, now: now)
            )
        }
        let todosSection = DailyReviewCompletedTodosSection(count: matchedTodos.count, items: todoItems)

        // 2. New Notes (kb-notes only, current member if specified)
        let matchedNotes = notes
            .filter { note in
                guard note.kbId == nil || note.kbId == "kb-notes" else { return false }
                if let member = currentMemberId?.trimmed, !member.isEmpty, let author = note.author, author != member {
                    return false
                }
                let candidateDay = note.created ?? note.updated
                return win.contains(dayString: candidateDay)
            }
            .sorted { lhs, rhs in
                let l = lhs.updated ?? lhs.created ?? ""
                let r = rhs.updated ?? rhs.created ?? ""
                return l > r
            }

        let noteItems = matchedNotes.prefix(5).map { note -> DailyReviewNoteItem in
            let body = note.displayBodyText.replacingOccurrences(of: "\n", with: " ").trimmed
            let title = note.heading
            let excerpt: String
            if body == title {
                excerpt = ""
            } else {
                excerpt = String(body.prefix(72))
            }
            return DailyReviewNoteItem(
                id: note.id,
                title: title,
                excerpt: excerpt,
                tags: Array((note.tags ?? []).prefix(3)),
                timeLabel: formatTimeLabel(note.updated ?? note.created, now: now)
            )
        }
        let notesSection = DailyReviewNotesSection(count: matchedNotes.count, items: noteItems)

        // 3. WeRead Reading Duration & Highlights (non-secret books only)
        let weReadSection = buildWeReadSection(overview: weReadOverview, window: win)

        // 4. Voice Recordings
        let matchedVoice = voiceRecordings
            .filter { rec in
                if rec.recordedAt > 0 {
                    return win.contains(epochMs: rec.recordedAt)
                }
                return win.contains(dayString: rec.createdAt ?? rec.updatedAt)
            }
            .sorted { lhs, rhs in
                if lhs.recordedAt != rhs.recordedAt {
                    return lhs.recordedAt > rhs.recordedAt
                }
                return (lhs.updatedAt ?? lhs.createdAt ?? "") > (rhs.updatedAt ?? rhs.createdAt ?? "")
            }

        let totalVoiceSec = matchedVoice.reduce(0) { $0 + max(0, Int($1.durationMs / 1000)) }
        let voiceItems = matchedVoice.prefix(4).map { rec -> DailyReviewVoiceItem in
            let sec = max(0, Int(rec.durationMs / 1000))
            let timeStr: String?
            if rec.recordedAt > 0 {
                let d = Date(timeIntervalSince1970: Double(rec.recordedAt) / 1000.0)
                timeStr = WorkDate.commentTimeLabel(WorkDate.time(d), now: now)
            } else {
                timeStr = formatTimeLabel(rec.createdAt ?? rec.updatedAt, now: now)
            }
            return DailyReviewVoiceItem(
                id: rec.id,
                title: rec.title.trimmed.isEmpty ? "未命名录音纪要" : rec.title.trimmed,
                excerpt: (rec.excerpt ?? "").trimmed,
                durationText: formatDuration(seconds: sec),
                timeLabel: timeStr,
                hasAnalysis: rec.hasAnalysis
            )
        }
        let voiceSection = DailyReviewVoiceSection(
            count: matchedVoice.count,
            totalDurationSec: totalVoiceSec,
            totalDurationText: formatDuration(seconds: totalVoiceSec),
            items: voiceItems
        )

        // 5. Auto-Evolve Latest War Report
        let evolveSection = buildAutoEvolveSection(current: autoEvolve, window: win, now: now)

        return DailyReviewSnapshot(
            scope: scope,
            window: win,
            completedTodos: todosSection,
            newNotes: notesSection,
            weRead: weReadSection,
            voiceRecordings: voiceSection,
            autoEvolve: evolveSection
        )
    }

    private static func buildWeReadSection(
        overview: WeReadOverview?,
        window: DailyReviewWindow
    ) -> DailyReviewWeReadSection? {
        guard let overview else { return nil }
        let publicBooks = overview.displayBooks.filter { !$0.secret }
        let totalNoteCount = publicBooks.reduce(0) { $0 + $1.effectiveNoteCount }
        let topBookItems = publicBooks.prefix(3).map { book in
            DailyReviewBookItem(
                id: book.bookId,
                title: book.title.trimmed.isEmpty ? "未命名书籍" : book.title.trimmed,
                author: book.author.trimmed,
                progress: book.progress,
                noteCount: book.effectiveNoteCount
            )
        }

        let durationSec: Int
        let activeDays: Int?
        switch window.scope {
        case .today:
            if let todayBar = overview.dailyBars.first(where: { $0.date.hasPrefix(window.endDay) }) {
                durationSec = todayBar.durationSec
            } else {
                durationSec = 0
            }
            activeDays = nil
        case .week:
            let barSum = overview.dailyBars
                .filter { window.contains(dayString: $0.date) }
                .reduce(0) { $0 + $1.durationSec }
            durationSec = overview.weeklyDurationSec > 0 ? overview.weeklyDurationSec : barSum
            activeDays = overview.weeklyActiveDays > 0 ? overview.weeklyActiveDays : overview.dailyBars.filter { $0.durationSec > 0 }.count
        }

        let section = DailyReviewWeReadSection(
            durationSec: durationSec,
            durationText: formatDuration(seconds: durationSec),
            activeDays: activeDays,
            streakDays: overview.streakDays,
            totalNoteCount: totalNoteCount,
            topBooks: topBookItems
        )
        return section.isEmpty ? nil : section
    }

    private static func buildAutoEvolveSection(
        current: AutoEvolveCurrentResponse?,
        window: DailyReviewWindow,
        now: Date
    ) -> DailyReviewAutoEvolveSection? {
        guard let current else { return nil }
        let candidate: AutoEvolveRun?
        if let active = current.active {
            candidate = active
        } else {
            candidate = current.recent.first { run in
                window.contains(dayString: run.endedAt ?? run.updatedAt) || window.contains(dayString: run.startedAt)
            }
        }
        guard let run = candidate else { return nil }
        let lines = AutoEvolvePresentation.formattedSummaryLines(for: run)
        return DailyReviewAutoEvolveSection(
            runId: run.id,
            status: run.status,
            scopeLabel: run.scope.shortLabel,
            roundProgressText: "\(run.currentRound)/\(run.maxRounds) 轮",
            deliveredPrs: run.deliveredPrs,
            summaryLines: Array(lines.prefix(4)),
            updatedLabel: formatTimeLabel(run.endedAt ?? run.updatedAt, now: now)
        )
    }

    static func formatDuration(seconds: Int) -> String {
        let clamped = max(0, seconds)
        if clamped == 0 { return "0 分钟" }
        let hours = clamped / 3600
        let minutes = (clamped % 3600) / 60
        if hours > 0 && minutes > 0 {
            return "\(hours) 小时 \(minutes) 分"
        }
        if hours > 0 {
            return "\(hours) 小时"
        }
        return "\(max(1, minutes)) 分钟"
    }

    /// KPI 格中文简写时长（统一中文单位，消除 `58分` 与 `5h35m` 混排）
    static func formatCompactDuration(seconds: Int) -> String {
        let clamped = max(0, seconds)
        if clamped == 0 { return "0分" }
        let hours = clamped / 3600
        let mins = (clamped % 3600) / 60
        if hours > 0 && mins > 0 { return "\(hours)时\(mins)分" }
        if hours > 0 { return "\(hours)小时" }
        return "\(max(1, mins))分"
    }

    private static func formatTimeLabel(_ raw: String?, now: Date) -> String? {
        let formatted = WorkDate.commentTimeLabel(raw, now: now)
        return formatted.isEmpty ? nil : formatted
    }
}

// MARK: - Export Formatters (Plain Text / Markdown / NoteDraft / Self-Chat)

enum DailyReviewFormatter {
    static func noteTitle(for snapshot: DailyReviewSnapshot) -> String {
        switch snapshot.scope {
        case .today:
            return "\(snapshot.window.endDay) 今日复盘"
        case .week:
            return "\(snapshot.window.startDay)～\(snapshot.window.endDay) 本周复盘"
        }
    }

    static func plainText(for snapshot: DailyReviewSnapshot) -> String {
        var lines: [String] = []
        lines.append("【WAO \(snapshot.scope.title)】\(snapshot.window.subtitle)")

        if snapshot.isCompletelyEmpty {
            lines.append("")
            lines.append("本周期暂无可汇总的待办、小记、阅读、录音或自进化记录。")
            return lines.joined(separator: "\n")
        }

        if !snapshot.completedTodos.isEmpty {
            lines.append("")
            lines.append("一、已完成待办（\(snapshot.completedTodos.count) 项）")
            for item in snapshot.completedTodos.items {
                let pr = item.priority.map { "[\($0)] " } ?? ""
                lines.append("✓ \(pr)\(item.title)")
            }
        }

        if !snapshot.newNotes.isEmpty {
            lines.append("")
            lines.append("二、新增小记（\(snapshot.newNotes.count) 条）")
            for item in snapshot.newNotes.items {
                if item.excerpt.isEmpty {
                    lines.append("• \(item.title)")
                } else {
                    lines.append("• \(item.title)：\(item.excerpt)")
                }
            }
        }

        if let weRead = snapshot.weRead, !weRead.isEmpty {
            lines.append("")
            var meta = "阅读时长 \(weRead.durationText)"
            if let days = weRead.activeDays, days > 0 {
                meta += " · 活跃 \(days) 天"
            }
            if weRead.streakDays > 0 {
                meta += " · 连续 \(weRead.streakDays) 天"
            }
            if weRead.totalNoteCount > 0 {
                meta += " · 累计书摘 \(weRead.totalNoteCount) 条"
            }
            lines.append("三、微信读书（\(meta)）")
            for book in weRead.topBooks {
                var detail = "《\(book.title)》"
                if let progress = book.progress {
                    detail += " \(progress)%"
                }
                if book.noteCount > 0 {
                    detail += "（\(book.noteCount) 条笔记）"
                }
                lines.append("• \(detail)")
            }
        }

        if !snapshot.voiceRecordings.isEmpty {
            lines.append("")
            lines.append("四、录音纪要（\(snapshot.voiceRecordings.count) 条 · 共 \(snapshot.voiceRecordings.totalDurationText)）")
            for rec in snapshot.voiceRecordings.items {
                let summary = rec.excerpt.isEmpty ? "" : " — \(rec.excerpt)"
                lines.append("• \(rec.title)（\(rec.durationText)）\(summary)")
            }
        }

        if let evolve = snapshot.autoEvolve {
            lines.append("")
            lines.append("五、自进化战报（\(evolve.status.label) · \(evolve.scopeLabel) · \(evolve.roundProgressText)）")
            if !evolve.deliveredPrs.isEmpty {
                let prs = evolve.deliveredPrs.map { "#\($0.number) \($0.title)" }.joined(separator: "；")
                lines.append("• 交付 PR：\(prs)")
            }
            for line in evolve.summaryLines {
                lines.append("• \(line)")
            }
        }

        return lines.joined(separator: "\n")
    }

    static func markdown(for snapshot: DailyReviewSnapshot) -> String {
        var lines: [String] = []
        lines.append("# \(noteTitle(for: snapshot))")
        lines.append("")
        lines.append("> 周期：\(snapshot.window.subtitle)")

        if snapshot.isCompletelyEmpty {
            lines.append("")
            lines.append("本周期暂无可汇总记录。")
            return lines.joined(separator: "\n")
        }

        if !snapshot.completedTodos.isEmpty {
            lines.append("")
            lines.append("## 已完成待办（\(snapshot.completedTodos.count)）")
            for item in snapshot.completedTodos.items {
                let pr = item.priority.map { "`\($0)` " } ?? ""
                lines.append("- [x] \(pr)\(item.title)")
            }
        }

        if !snapshot.newNotes.isEmpty {
            lines.append("")
            lines.append("## 新增小记（\(snapshot.newNotes.count)）")
            for item in snapshot.newNotes.items {
                if item.excerpt.isEmpty {
                    lines.append("- **\(item.title)**")
                } else {
                    lines.append("- **\(item.title)**：\(item.excerpt)")
                }
            }
        }

        if let weRead = snapshot.weRead, !weRead.isEmpty {
            lines.append("")
            lines.append("## 微信读书")
            var summary = "- 时长：**\(weRead.durationText)**"
            if let days = weRead.activeDays, days > 0 {
                summary += " · 活跃 \(days) 天"
            }
            if weRead.streakDays > 0 {
                summary += " · 连续阅读 \(weRead.streakDays) 天"
            }
            if weRead.totalNoteCount > 0 {
                summary += " · 书摘 \(weRead.totalNoteCount) 条"
            }
            lines.append(summary)
            for book in weRead.topBooks {
                var detail = "- 《\(book.title)》"
                if let progress = book.progress {
                    detail += "（进度 \(progress)%）"
                }
                if book.noteCount > 0 {
                    detail += " · \(book.noteCount) 条笔记"
                }
                lines.append(detail)
            }
        }

        if !snapshot.voiceRecordings.isEmpty {
            lines.append("")
            lines.append("## 录音纪要（\(snapshot.voiceRecordings.count) 条 · \(snapshot.voiceRecordings.totalDurationText)）")
            for rec in snapshot.voiceRecordings.items {
                let summary = rec.excerpt.isEmpty ? "" : "：\(rec.excerpt)"
                lines.append("- **\(rec.title)**（\(rec.durationText)）\(summary)")
            }
        }

        if let evolve = snapshot.autoEvolve {
            lines.append("")
            lines.append("## 自进化战报（\(evolve.status.label) · \(evolve.roundProgressText)）")
            for pr in evolve.deliveredPrs {
                lines.append("- PR #\(pr.number)：\(pr.title)")
            }
            for line in evolve.summaryLines {
                lines.append("- \(line)")
            }
        }

        return lines.joined(separator: "\n")
    }

    static func noteDraft(for snapshot: DailyReviewSnapshot) -> NoteDraft {
        NoteDraft(
            title: noteTitle(for: snapshot),
            text: markdown(for: snapshot),
            labels: snapshot.scope == .today ? "复盘,今日复盘" : "复盘,本周复盘",
            reviewDay: snapshot.scope == .today ? snapshot.window.endDay : nil,
            disableAutoAi: true
        )
    }

    static func selfChatMessage(for snapshot: DailyReviewSnapshot) -> String {
        plainText(for: snapshot)
    }
}
