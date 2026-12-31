import SwiftUI
import UIKit

// MARK: - Palette (Pure Light Mode, WCAG AA >= 4.5:1)

private enum ReviewPalette {
    static let background = Color(red: 245/255, green: 246/255, blue: 248/255)   // #F5F6F8
    static let card = Color.white
    static let cardBorder = Color(red: 226/255, green: 230/255, blue: 237/255)   // #E2E6ED
    static let divider = Color(red: 234/255, green: 237/255, blue: 241/255)      // #EAEDF1
    static let surfaceSub = Color(red: 248/255, green: 250/255, blue: 252/255)   // #F8FAFC

    static let ink = Color(red: 15/255, green: 23/255, blue: 42/255)             // #0F172A
    static let secondaryInk = Color(red: 51/255, green: 65/255, blue: 85/255)    // #334155
    static let mutedInk = Color(red: 71/255, green: 85/255, blue: 105/255)       // #475569

    static let brand = Color(red: 67/255, green: 88/255, blue: 214/255)          // #4358D6
    static let brandSoft = Color(red: 238/255, green: 242/255, blue: 255/255)    // #EEF2FF
    static let brandBorder = Color(red: 199/255, green: 210/255, blue: 254/255)  // #C7D2FE

    static let greenText = Color(red: 21/255, green: 128/255, blue: 61/255)      // #15803D
    static let greenBg = Color(red: 240/255, green: 253/255, blue: 244/255)      // #F0FDF4
    static let greenBorder = Color(red: 187/255, green: 247/255, blue: 208/255)  // #BBF7D0

    static let warmText = Color(red: 161/255, green: 98/255, blue: 7/255)        // #A16207
    static let warmBg = Color(red: 254/255, green: 252/255, blue: 232/255)       // #FEFCE8
    static let warmBorder = Color(red: 253/255, green: 230/255, blue: 138/255)   // #FDE68A

    static let dangerText = Color(red: 185/255, green: 28/255, blue: 28/255)     // #B91C1C
    static let dangerBg = Color(red: 254/255, green: 242/255, blue: 242/255)     // #FEF2F2
    static let dangerBorder = Color(red: 254/255, green: 202/255, blue: 202/255) // #FECACA

    // PR #440 P2-2: P1 暖橙 / P2 深青 / P3 石板灰（全部 >= 4.5:1，与小记品牌蓝区分）
    static let orangeText = Color(red: 154/255, green: 52/255, blue: 18/255)     // #9A3412
    static let orangeBg = Color(red: 255/255, green: 247/255, blue: 237/255)     // #FFF7ED
    static let orangeBorder = Color(red: 254/255, green: 215/255, blue: 170/255) // #FED7AA

    static let tealText = Color(red: 15/255, green: 118/255, blue: 110/255)      // #0F766E
    static let tealBg = Color(red: 240/255, green: 253/255, blue: 250/255)       // #F0FDFA
    static let tealBorder = Color(red: 153/255, green: 246/255, blue: 228/255)   // #99F6E4

    static let slateText = Color(red: 71/255, green: 85/255, blue: 105/255)      // #475569
    static let slateBg = Color(red: 241/255, green: 245/255, blue: 249/255)      // #F1F5F9
    static let slateBorder = Color(red: 203/255, green: 213/255, blue: 225/255)  // #CBD5E1

    // PR #440 P2-3: 第 4 格「录音纪要」独立柔和紫语义色（与第 2 格品牌蓝区分）
    static let violetText = Color(red: 109/255, green: 40/255, blue: 217/255)    // #6D28D9
    static let violetBg = Color(red: 245/255, green: 243/255, blue: 255/255)     // #F5F3FF
    static let violetBorder = Color(red: 221/255, green: 214/255, blue: 254/255) // #DDD6FE

    // PR #440 P2-4: 固定底栏上缘 0.5pt 细分隔线
    static let barHairline = Color.black.opacity(0.06)
}

// MARK: - Native Daily / Weekly Review Light-Card Sheet

struct DailyReviewSheet: View {
    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss

    var initialScope: DailyReviewScope = .today

    @State private var scope: DailyReviewScope = .today
    @State private var loading = false
    @State private var savingNote = false
    @State private var sendingSelf = false
    @State private var toastMessage: String?
    @State private var errorMessage: String?

    private var snapshot: DailyReviewSnapshot {
        DailyReviewEngine.buildSnapshot(
            scope: scope,
            todos: space.todos,
            notes: space.notes,
            weReadOverview: space.weReadOverview,
            voiceRecordings: space.voiceRecordingsCache,
            autoEvolve: space.autoEvolveCurrent,
            currentMemberId: space.me
        )
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                scopeSegmentBar
                Divider().overlay(ReviewPalette.divider)

                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        if let errorMessage {
                            errorBanner(errorMessage)
                        }

                        overviewHeroCard

                        if snapshot.isCompletelyEmpty {
                            emptyReviewCard
                        } else {
                            if !snapshot.completedTodos.isEmpty {
                                completedTodosCard(snapshot.completedTodos)
                            }
                            if !snapshot.newNotes.isEmpty {
                                newNotesCard(snapshot.newNotes)
                            }
                            if let weRead = snapshot.weRead, !weRead.isEmpty {
                                weReadCard(weRead)
                            }
                            if !snapshot.voiceRecordings.isEmpty {
                                voiceRecordingsCard(snapshot.voiceRecordings)
                            }
                            if let evolve = snapshot.autoEvolve {
                                autoEvolveCard(evolve)
                            }
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 14)
                    .padding(.bottom, 24)
                }
                .background(ReviewPalette.background)
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                bottomActionBar
            }
            .overlay(alignment: .top) {
                if let toastMessage {
                    toastCapsule(toastMessage)
                }
            }
            .animation(.spring(response: 0.3, dampingFraction: 0.85), value: toastMessage)
            .navigationTitle("工作复盘")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                        .accessibilityIdentifier("dailyReviewCloseButton")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        Task { await refreshAll() }
                    } label: {
                        if loading {
                            ProgressView().controlSize(.small)
                        } else {
                            Image(systemName: "arrow.clockwise")
                                .font(.subheadline.weight(.medium))
                        }
                    }
                    .disabled(loading)
                    .accessibilityLabel("刷新复盘数据")
                    .accessibilityIdentifier("dailyReviewRefreshButton")
                }
            }
        }
        .preferredColorScheme(.light)
        .task {
            scope = initialScope
            await refreshAll()
        }
        .task(id: toastMessage) {
            if toastMessage != nil {
                try? await Task.sleep(for: .seconds(2.2))
                toastMessage = nil
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("dailyReviewSheet")
    }

    // MARK: - Segmented Scope Bar

    private var scopeSegmentBar: some View {
        VStack(spacing: 8) {
            HStack(spacing: 6) {
                ForEach(DailyReviewScope.allCases) { item in
                    let isSelected = scope == item
                    Button {
                        withAnimation(.snappy(duration: 0.2)) {
                            scope = item
                        }
                    } label: {
                        Text(item.title)
                            .font(.subheadline.weight(isSelected ? .semibold : .medium))
                            .foregroundStyle(isSelected ? .white : ReviewPalette.secondaryInk)
                            .frame(maxWidth: .infinity)
                            .frame(height: 36)
                            .background(
                                isSelected ? ReviewPalette.brand : Color.clear,
                                in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                            )
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("dailyReviewScope-\(item.rawValue)")
                }
            }
            .padding(3)
            .background(ReviewPalette.surfaceSub, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(ReviewPalette.cardBorder, lineWidth: 0.85)
            )
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(ReviewPalette.card)
    }

    // MARK: - Overview Hero Card

    private var overviewHeroCard: some View {
        let current = snapshot
        return VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: "chart.bar.doc.horizontal.fill")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(ReviewPalette.brand)
                    Text("复盘概览")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(ReviewPalette.secondaryInk)
                }

                Spacer(minLength: 4)

                Text(current.window.subtitle)
                    .font(.caption.weight(.medium).monospacedDigit())
                    .foregroundStyle(ReviewPalette.brand)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4)
                    .background(ReviewPalette.brandSoft, in: Capsule())
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
            }

            HStack(spacing: 8) {
                kpiTile(
                    value: "\(current.completedTodos.count)",
                    label: "完成待办",
                    tint: ReviewPalette.greenText
                )
                kpiTile(
                    value: "\(current.newNotes.count)",
                    label: "新增小记",
                    tint: ReviewPalette.brand
                )
                kpiTile(
                    value: DailyReviewEngine.formatCompactDuration(seconds: current.weRead?.durationSec ?? 0),
                    label: "微信读书",
                    tint: ReviewPalette.warmText
                )
                kpiTile(
                    value: "\(current.voiceRecordings.count)",
                    label: "录音纪要",
                    tint: ReviewPalette.violetText
                )
            }
        }
        .padding(14)
        .background(ReviewPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(ReviewPalette.cardBorder, lineWidth: 0.9)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("dailyReviewHeroCard")
    }

    private func kpiTile(value: String, label: String, tint: Color) -> some View {
        VStack(spacing: 3) {
            Text(value)
                .font(.subheadline.weight(.bold).monospacedDigit())
                .foregroundStyle(tint)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
            Text(label)
                .font(.caption2.weight(.medium))
                .foregroundStyle(ReviewPalette.mutedInk)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 9)
        .padding(.horizontal, 4)
        .background(ReviewPalette.surfaceSub, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .strokeBorder(ReviewPalette.divider, lineWidth: 0.75)
        )
    }

    private func priorityBadgeStyle(for priority: String) -> (fg: Color, bg: Color, border: Color) {
        switch DailyReviewPriorityTone.resolve(priority: priority) {
        case .urgent:
            return (ReviewPalette.dangerText, ReviewPalette.dangerBg, ReviewPalette.dangerBorder)
        case .high:
            return (ReviewPalette.orangeText, ReviewPalette.orangeBg, ReviewPalette.orangeBorder)
        case .medium:
            return (ReviewPalette.tealText, ReviewPalette.tealBg, ReviewPalette.tealBorder)
        case .low:
            return (ReviewPalette.slateText, ReviewPalette.slateBg, ReviewPalette.slateBorder)
        }
    }

    // MARK: - Module 1: Completed Todos

    private func completedTodosCard(_ section: DailyReviewCompletedTodosSection) -> some View {
        moduleCard(
            icon: "checkmark.circle.fill",
            iconColor: ReviewPalette.greenText,
            iconBg: ReviewPalette.greenBg,
            title: "已完成待办",
            badge: "\(section.count) 项",
            accessibilityId: "dailyReviewTodosCard"
        ) {
            VStack(alignment: .leading, spacing: 9) {
                ForEach(section.items) { item in
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(ReviewPalette.greenText)
                            .padding(.top, 2)

                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.title)
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(ReviewPalette.ink)
                                .lineLimit(2)
                                .fixedSize(horizontal: false, vertical: true)

                            if item.priority != nil || item.timeLabel != nil {
                                HStack(spacing: 6) {
                                    if let pr = item.priority {
                                        let style = priorityBadgeStyle(for: pr)
                                        Text(pr)
                                            .font(.caption2.weight(.semibold))
                                            .foregroundStyle(style.fg)
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 1.5)
                                            .background(style.bg, in: Capsule())
                                            .overlay(Capsule().strokeBorder(style.border, lineWidth: 0.6))
                                    }
                                    if let timeLabel = item.timeLabel {
                                        Text(timeLabel)
                                            .font(.caption2.monospacedDigit())
                                            .foregroundStyle(ReviewPalette.mutedInk)
                                    }
                                }
                            }
                        }

                        Spacer(minLength: 0)
                    }
                }
            }
        }
    }

    // MARK: - Module 2: New Notes

    private func newNotesCard(_ section: DailyReviewNotesSection) -> some View {
        moduleCard(
            icon: "note.text",
            iconColor: ReviewPalette.brand,
            iconBg: ReviewPalette.brandSoft,
            title: "新增小记",
            badge: "\(section.count) 条",
            accessibilityId: "dailyReviewNotesCard"
        ) {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(section.items) { item in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text(item.title)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(ReviewPalette.ink)
                                .lineLimit(1)
                            Spacer(minLength: 4)
                            if let timeLabel = item.timeLabel {
                                Text(timeLabel)
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(ReviewPalette.mutedInk)
                            }
                        }

                        if !item.excerpt.isEmpty {
                            Text(item.excerpt)
                                .font(.caption)
                                .foregroundStyle(ReviewPalette.secondaryInk)
                                .lineLimit(2)
                                .lineSpacing(2)
                        }

                        if !item.tags.isEmpty {
                            HStack(spacing: 6) {
                                ForEach(item.tags, id: \.self) { tag in
                                    Text("#\(tag)")
                                        .font(.caption2.weight(.medium))
                                        .foregroundStyle(ReviewPalette.brand)
                                        .padding(.horizontal, 6)
                                        .padding(.vertical, 1.5)
                                        .background(ReviewPalette.brandSoft, in: Capsule())
                                }
                            }
                        }
                    }
                    .padding(.bottom, item.id == section.items.last?.id ? 0 : 6)
                    if item.id != section.items.last?.id {
                        Divider().overlay(ReviewPalette.divider)
                    }
                }
            }
        }
    }

    // MARK: - Module 3: WeRead Reading & Highlights

    private func weReadCard(_ section: DailyReviewWeReadSection) -> some View {
        moduleCard(
            icon: "book.fill",
            iconColor: ReviewPalette.warmText,
            iconBg: ReviewPalette.warmBg,
            title: "微信读书",
            badge: section.durationText,
            accessibilityId: "dailyReviewWeReadCard"
        ) {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    if let activeDays = section.activeDays, activeDays > 0 {
                        statChip("活跃 \(activeDays) 天", tint: ReviewPalette.warmText, bg: ReviewPalette.warmBg)
                    }
                    if section.streakDays > 0 {
                        statChip("连续 \(section.streakDays) 天", tint: ReviewPalette.greenText, bg: ReviewPalette.greenBg)
                    }
                    if section.totalNoteCount > 0 {
                        statChip("书摘 \(section.totalNoteCount) 条", tint: ReviewPalette.brand, bg: ReviewPalette.brandSoft)
                    }
                }

                ForEach(section.topBooks) { book in
                    HStack(spacing: 8) {
                        Image(systemName: "bookmark.fill")
                            .font(.caption2)
                            .foregroundStyle(ReviewPalette.warmText)

                        VStack(alignment: .leading, spacing: 1.5) {
                            Text("《\(book.title)》")
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(ReviewPalette.ink)
                                .lineLimit(1)
                            if !book.author.isEmpty {
                                Text(book.author)
                                    .font(.caption2)
                                    .foregroundStyle(ReviewPalette.mutedInk)
                                    .lineLimit(1)
                            }
                        }

                        Spacer(minLength: 4)

                        VStack(alignment: .trailing, spacing: 1.5) {
                            if let progress = book.progress {
                                Text("\(progress)%")
                                    .font(.caption.weight(.semibold).monospacedDigit())
                                    .foregroundStyle(ReviewPalette.brand)
                            }
                            if book.noteCount > 0 {
                                Text("\(book.noteCount) 条笔记")
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(ReviewPalette.mutedInk)
                            }
                        }
                    }
                }
            }
        }
    }

    // MARK: - Module 4: Voice Recordings

    private func voiceRecordingsCard(_ section: DailyReviewVoiceSection) -> some View {
        moduleCard(
            icon: "waveform",
            iconColor: ReviewPalette.violetText,
            iconBg: ReviewPalette.violetBg,
            title: "录音纪要",
            badge: "\(section.count) 条 · \(section.totalDurationText)",
            accessibilityId: "dailyReviewVoiceCard"
        ) {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(section.items) { item in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text(item.title)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(ReviewPalette.ink)
                                .lineLimit(1)
                            Spacer(minLength: 4)
                            Text(item.durationText)
                                .font(.caption2.weight(.medium).monospacedDigit())
                                .foregroundStyle(ReviewPalette.violetText)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 1.5)
                                .background(ReviewPalette.violetBg, in: Capsule())
                        }
                        if !item.excerpt.isEmpty {
                            Text(item.excerpt)
                                .font(.caption)
                                .foregroundStyle(ReviewPalette.secondaryInk)
                                .lineLimit(2)
                                .lineSpacing(2)
                        }
                    }
                    if item.id != section.items.last?.id {
                        Divider().overlay(ReviewPalette.divider)
                    }
                }
            }
        }
    }

    // MARK: - Module 5: Auto-Evolve Latest War Report

    private func autoEvolveCard(_ section: DailyReviewAutoEvolveSection) -> some View {
        moduleCard(
            icon: "sparkles",
            iconColor: ReviewPalette.brand,
            iconBg: ReviewPalette.brandSoft,
            title: "自进化最新战报",
            badge: "\(section.status.label) · \(section.roundProgressText)",
            accessibilityId: "dailyReviewAutoEvolveCard"
        ) {
            VStack(alignment: .leading, spacing: 9) {
                if !section.deliveredPrs.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(section.deliveredPrs.prefix(3)) { pr in
                            HStack(spacing: 7) {
                                Text("#\(pr.number)")
                                    .font(.caption2.weight(.bold).monospacedDigit())
                                    .foregroundStyle(ReviewPalette.brand)
                                    .padding(.horizontal, 7)
                                    .padding(.vertical, 2)
                                    .background(ReviewPalette.brandSoft, in: Capsule())
                                Text(pr.title)
                                    .font(.footnote.weight(.medium))
                                    .foregroundStyle(ReviewPalette.ink)
                                    .lineLimit(1)
                                Spacer(minLength: 0)
                            }
                        }
                    }
                }

                if !section.summaryLines.isEmpty {
                    VStack(alignment: .leading, spacing: 5) {
                        ForEach(section.summaryLines, id: \.self) { line in
                            HStack(alignment: .top, spacing: 7) {
                                Circle()
                                    .fill(ReviewPalette.brand)
                                    .frame(width: 5, height: 5)
                                    .padding(.top, 6)
                                Text(line)
                                    .font(.caption)
                                    .foregroundStyle(ReviewPalette.secondaryInk)
                                    .lineSpacing(2)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                }
            }
        }
    }

    // MARK: - Empty Card & Error Banner

    private var emptyReviewCard: some View {
        VStack(spacing: 10) {
            Image(systemName: "tray")
                .font(.title2)
                .foregroundStyle(ReviewPalette.mutedInk)
            Text("本周期暂无可汇总记录")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(ReviewPalette.ink)
            Text("完成待办、记下小记、阅读微信读书或同步录音纪要后，这里会自动为你生成结构化复盘。")
                .font(.caption)
                .foregroundStyle(ReviewPalette.mutedInk)
                .multilineTextAlignment(.center)
                .lineSpacing(3)
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 32)
        .frame(maxWidth: .infinity)
        .background(ReviewPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(ReviewPalette.cardBorder, lineWidth: 0.9)
        )
        .accessibilityIdentifier("dailyReviewEmptyCard")
    }

    private func errorBanner(_ message: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.subheadline)
                .foregroundStyle(ReviewPalette.dangerText)
                .padding(.top, 1)
            Text(message)
                .font(.footnote)
                .foregroundStyle(ReviewPalette.dangerText)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            Button {
                errorMessage = nil
            } label: {
                Image(systemName: "xmark")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(ReviewPalette.dangerText)
            }
            .buttonStyle(.plain)
        }
        .padding(12)
        .background(ReviewPalette.dangerBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(ReviewPalette.dangerBorder, lineWidth: 0.85)
        )
        .accessibilityIdentifier("dailyReviewErrorBanner")
    }

    // MARK: - Reusable Card & Chip Chrome

    private func moduleCard<Content: View>(
        icon: String,
        iconColor: Color,
        iconBg: Color,
        title: String,
        badge: String,
        accessibilityId: String,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 11) {
            HStack(spacing: 8) {
                Image(systemName: icon)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(iconColor)
                    .frame(width: 26, height: 26)
                    .background(iconBg, in: RoundedRectangle(cornerRadius: 8, style: .continuous))

                Text(title)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(ReviewPalette.ink)

                Spacer(minLength: 4)

                Text(badge)
                    .font(.caption2.weight(.semibold).monospacedDigit())
                    .foregroundStyle(ReviewPalette.secondaryInk)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(ReviewPalette.surfaceSub, in: Capsule())
                    .lineLimit(1)
            }

            Divider().overlay(ReviewPalette.divider)

            content()
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(ReviewPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(ReviewPalette.cardBorder, lineWidth: 0.9)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(accessibilityId)
    }

    private func statChip(_ text: String, tint: Color, bg: Color) -> some View {
        Text(text)
            .font(.caption2.weight(.semibold).monospacedDigit())
            .foregroundStyle(tint)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(bg, in: Capsule())
            .lineLimit(1)
    }

    private func toastCapsule(_ message: String) -> some View {
        HStack(spacing: 7) {
            Image(systemName: "checkmark.circle.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(ReviewPalette.greenText)
            Text(message)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(ReviewPalette.greenText)
                .lineLimit(2)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .background(ReviewPalette.greenBg, in: Capsule())
        .overlay(Capsule().strokeBorder(ReviewPalette.greenBorder, lineWidth: 1))
        .shadow(color: .black.opacity(0.08), radius: 10, y: 4)
        .padding(.horizontal, 20)
        .padding(.top, 8)
        .allowsHitTesting(false)
        .transition(.move(edge: .top).combined(with: .opacity))
        .accessibilityIdentifier("dailyReviewToast")
    }

    // MARK: - Bottom 3 High-Contrast Action Bar

    private var bottomActionBar: some View {
        VStack(spacing: 0) {
            LinearGradient(
                colors: [ReviewPalette.background.opacity(0), ReviewPalette.background],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: 8)

            VStack(spacing: 0) {
                Rectangle()
                    .fill(ReviewPalette.barHairline)
                    .frame(height: 0.5)

                HStack(spacing: 8) {
                    // 1. Save as Review Note (Primary #4358D6)
                    Button {
                        Task { await saveAsNote() }
                    } label: {
                        VStack(spacing: 4) {
                            if savingNote {
                                ProgressView()
                                    .controlSize(.small)
                                    .tint(.white)
                            } else {
                                Image(systemName: "square.and.pencil")
                                    .font(.system(size: 15, weight: .semibold))
                            }
                            Text(savingNote ? "保存中…" : "存为复盘小记")
                                .font(.caption.weight(.semibold))
                                .lineLimit(1)
                                .minimumScaleFactor(0.86)
                        }
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .frame(height: 52)
                        .background(
                            savingNote ? ReviewPalette.brand.opacity(0.65) : ReviewPalette.brand,
                            in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(savingNote || sendingSelf)
                    .accessibilityIdentifier("dailyReviewSaveNoteButton")

                    // 2. Send to "我" Self-Chat (Brand Soft High-Contrast)
                    Button {
                        Task { await sendToSelfChat() }
                    } label: {
                        VStack(spacing: 4) {
                            if sendingSelf {
                                ProgressView()
                                    .controlSize(.small)
                                    .tint(ReviewPalette.brand)
                            } else {
                                Image(systemName: "paperplane.fill")
                                    .font(.system(size: 15, weight: .semibold))
                            }
                            Text(sendingSelf ? "发送中…" : "发到「我」")
                                .font(.caption.weight(.semibold))
                                .lineLimit(1)
                                .minimumScaleFactor(0.86)
                        }
                        .foregroundStyle(ReviewPalette.brand)
                        .frame(maxWidth: .infinity)
                        .frame(height: 52)
                        .background(
                            ReviewPalette.brandSoft,
                            in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .strokeBorder(ReviewPalette.brandBorder, lineWidth: 0.9)
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(savingNote || sendingSelf)
                    .accessibilityIdentifier("dailyReviewSendSelfButton")

                    // 3. Copy Plain Text (Neutral High-Contrast)
                    Button {
                        copyPlainText()
                    } label: {
                        VStack(spacing: 4) {
                            Image(systemName: "doc.on.doc")
                                .font(.system(size: 15, weight: .semibold))
                            Text("复制纯文本")
                                .font(.caption.weight(.semibold))
                                .lineLimit(1)
                                .minimumScaleFactor(0.86)
                        }
                        .foregroundStyle(ReviewPalette.ink)
                        .frame(maxWidth: .infinity)
                        .frame(height: 52)
                        .background(
                            ReviewPalette.surfaceSub,
                            in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .strokeBorder(ReviewPalette.cardBorder, lineWidth: 0.95)
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("dailyReviewCopyTextButton")
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
            }
            .background(ReviewPalette.card)
        }
    }

    // MARK: - Actions

    private func refreshAll() async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        await space.refreshDailyReviewSources()
    }

    private func saveAsNote() async {
        guard !savingNote else { return }
        savingNote = true
        errorMessage = nil
        defer { savingNote = false }
        do {
            let message = try await space.saveDailyReviewAsNote(snapshot)
            toastMessage = message
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func sendToSelfChat() async {
        guard !sendingSelf else { return }
        sendingSelf = true
        errorMessage = nil
        defer { sendingSelf = false }
        do {
            try await space.sendDailyReviewToSelf(snapshot)
            toastMessage = "已发送到「我」"
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func copyPlainText() {
        UIPasteboard.general.string = DailyReviewFormatter.plainText(for: snapshot)
        toastMessage = "已复制\(snapshot.scope.shortLabel)复盘纯文本"
    }
}
