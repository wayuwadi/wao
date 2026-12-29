import SwiftUI
#if os(iOS)
import UIKit
#endif

enum PresencePalette {
    static let secondaryInk = Color(red: 82/255, green: 92/255, blue: 105/255)
    static let tertiaryInk = Color(red: 104/255, green: 115/255, blue: 130/255)
    static let onlineDot = Color(red: 22/255, green: 163/255, blue: 74/255)
    static let onlineBadgeText = Color(red: 21/255, green: 128/255, blue: 61/255)
    static let onlineBadgeFill = Color(red: 238/255, green: 253/255, blue: 243/255)
    static let onlineBadgeBorder = Color(red: 187/255, green: 247/255, blue: 208/255)
    static let offlineDot = Color(red: 148/255, green: 163/255, blue: 184/255)
    static let offlineBadgeText = Color(red: 71/255, green: 85/255, blue: 105/255)
    static let offlineBadgeFill = Color(red: 241/255, green: 245/255, blue: 249/255)
    static let offlineBadgeBorder = Color(red: 226/255, green: 232/255, blue: 240/255)
    static let headerPillFill = Color(red: 242/255, green: 244/255, blue: 247/255)
    static let headerPillBorder = Color(red: 228/255, green: 231/255, blue: 236/255)

    // Rhythm palette (WCAG AA >= 4.5:1 on light surfaces)
    static let readyButtonFill = Color(red: 21/255, green: 128/255, blue: 61/255)      // #15803D (5.1:1 with white)
    static let offlineButtonFill = Color(red: 180/255, green: 83/255, blue: 9/255)     // #B45309 (5.0:1 with white)
    static let meditateAccent = Color(red: 15/255, green: 118/255, blue: 110/255)      // #0F766E (5.4:1 with white)
    static let waterAccent = Color(red: 37/255, green: 99/255, blue: 235/255)          // #2563EB (5.1:1 with white)
    static let overdueText = Color(red: 146/255, green: 64/255, blue: 14/255)          // #92400E
    static let overdueFill = Color(red: 254/255, green: 243/255, blue: 199/255)        // #FEF3C7
    static let overdueBorder = Color(red: 253/255, green: 230/255, blue: 138/255)      // #FDE68A
    static let cooldownFill = Color(red: 241/255, green: 245/255, blue: 249/255)       // #F1F5F9
    static let cooldownBorder = Color(red: 226/255, green: 232/255, blue: 240/255)     // #E2E8F0
    static let cooldownText = Color(red: 71/255, green: 85/255, blue: 105/255)         // #475569 (6.8:1)
    static let feedbackErrorText = Color(red: 185/255, green: 28/255, blue: 28/255)    // #B91C1C
    static let feedbackErrorFill = Color(red: 254/255, green: 242/255, blue: 242/255)  // #FEF2F2
    static let feedbackErrorBorder = Color(red: 254/255, green: 202/255, blue: 202/255)
}

struct DirectPresenceHeaderTitle: View {
    let title: String
    let presence: MemberPresence?
    let fallbackOnline: Bool?
    let fallbackActivity: String?
    var typingText: String? = nil
    let onTap: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            let summary = PresencePresentation.headerSummary(
                presence: presence,
                fallbackOnline: fallbackOnline,
                fallbackActivity: fallbackActivity,
                now: context.date
            )
            let isTyping = typingText?.isEmpty == false
            if summary.status == .unknown {
                VStack(spacing: 2) {
                    Text(title)
                        .font(.headline)
                        .foregroundStyle(FeishuSheetPalette.ink)
                        .lineLimit(1)
                    Group {
                        if let typingText, !typingText.isEmpty {
                            TypingHeaderPill(text: typingText)
                                .transition(.opacity)
                        } else {
                            Text(summary.headerSubtitle)
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(PresencePalette.secondaryInk)
                                .lineLimit(1)
                                .truncationMode(.tail)
                                .frame(height: 19)
                                .accessibilityIdentifier("peerPresence")
                                .transition(.opacity)
                        }
                    }
                    .frame(height: 19)
                }
                .frame(maxWidth: 210, minHeight: 44, maxHeight: 44)
                .animation(reduceMotion ? nil : .easeInOut(duration: 0.18), value: typingText)
            } else {
                Button(action: onTap) {
                    VStack(spacing: 2) {
                        Text(title)
                            .font(.headline)
                            .foregroundStyle(FeishuSheetPalette.ink)
                            .lineLimit(1)
                        Group {
                            if let typingText, !typingText.isEmpty {
                                TypingHeaderPill(text: typingText)
                                    .transition(.opacity)
                            } else {
                                HStack(spacing: 4) {
                                    Circle()
                                        .fill(summary.status == .online ? PresencePalette.onlineDot : PresencePalette.offlineDot)
                                        .frame(width: 6.5, height: 6.5)
                                    Text(summary.headerSubtitle)
                                        .font(.caption2.weight(.medium).monospacedDigit())
                                        .foregroundStyle(PresencePalette.secondaryInk)
                                        .lineLimit(1)
                                        .truncationMode(.tail)
                                        .accessibilityIdentifier("peerPresence")
                                    Image(systemName: "chevron.right")
                                        .font(.system(size: 8, weight: .semibold))
                                        .foregroundStyle(PresencePalette.tertiaryInk)
                                }
                                .padding(.horizontal, 7)
                                .padding(.vertical, 2)
                                .frame(height: 19)
                                .background(PresencePalette.headerPillFill, in: Capsule())
                                .overlay(Capsule().stroke(PresencePalette.headerPillBorder, lineWidth: 0.75))
                                .transition(.opacity)
                            }
                        }
                        .frame(height: 19)
                    }
                    .frame(maxWidth: 210, minHeight: 44, maxHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .animation(reduceMotion ? nil : .easeInOut(duration: 0.18), value: typingText)
                .accessibilityIdentifier("directPresenceTrigger")
                .accessibilityLabel(
                    isTyping
                        ? "\(title)，\(typingText ?? "正在输入...")，点击查看状态与节奏"
                        : "\(title)，\(summary.headerSubtitle)，点击查看状态与节奏"
                )
            }
        }
    }
}

struct DirectPresenceDetailSheet: View {
    private enum BusyAction: Equatable {
        case ready, offline, water, meditate, remindWater, remindMeditate
    }

    private struct FeedbackBanner: Equatable {
        let message: String
        let isError: Bool
    }

    let roomId: String
    let peerName: String
    let peerId: String
    let avatarVersion: Int?
    let presence: MemberPresence?
    let fallbackOnline: Bool?
    let fallbackActivity: String?
    let mine: Inbox.Person?
    let peer: Inbox.Person?
    let canShowRhythm: Bool

    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss
    @State private var busyAction: BusyAction?
    @State private var feedback: FeedbackBanner?
    @State private var peerReading: WeReadPeerReading?

    private var peerDisplayName: String {
        let trimmed = peerName.trimmed
        return trimmed.isEmpty ? "对方" : trimmed
    }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let now = context.date
            let normalizedPresence = presence?.normalizedForDisplay()
            let summary = PresencePresentation.headerSummary(
                presence: normalizedPresence,
                fallbackOnline: fallbackOnline,
                fallbackActivity: fallbackActivity,
                now: now
            )
            let isOnline = summary.status == .online
            let devices = PresencePresentation.sortedDevices(normalizedPresence?.devices ?? [])

            NavigationStack {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        overviewCard(
                            presence: normalizedPresence,
                            summary: summary,
                            isOnline: isOnline,
                            now: now
                        )

                        if isOnline {
                            onlineDevicesSection(devices: devices, summary: summary, now: now)
                        }

                        if canShowRhythm {
                            rhythmSection(now: now)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 10)
                    .padding(.bottom, 20)
                }
                .background(FeishuSheetPalette.background)
                .navigationTitle("状态与节奏")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("完成") { dismiss() }
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Color.wao)
                    }
                }
            }
            .accessibilityIdentifier("directPresenceSheet")
        }
        .task(id: feedback) {
            guard feedback != nil else { return }
            do { try await Task.sleep(for: .milliseconds(2600)) } catch { return }
            withAnimation(.easeOut(duration: 0.2)) {
                feedback = nil
            }
        }
        .task(id: "\(peerId)-\(space.network.isOnline)") {
            guard space.network.isOnline, !peerId.trimmed.isEmpty, peerId != space.me else {
                peerReading = nil
                return
            }
            peerReading = try? await space.api.weReadPeerReading(memberId: peerId)
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .preferredColorScheme(.light)
    }

    // MARK: - Top Section: Peer Presence

    private func overviewCard(
        presence: MemberPresence?,
        summary: PresenceHeaderSummary,
        isOnline: Bool,
        now: Date
    ) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Avatar(name: peerDisplayName, size: 40, source: peerId, version: avatarVersion)
                VStack(alignment: .leading, spacing: 2) {
                    Text(peerDisplayName)
                        .font(.headline)
                        .foregroundStyle(FeishuSheetPalette.ink)
                        .lineLimit(1)
                    Text(overviewSubtitle(summary: summary, isOnline: isOnline))
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(PresencePalette.secondaryInk)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                Spacer(minLength: 8)
                statusBadge(isOnline: isOnline, label: isOnline ? "在线" : "离线")
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)

            if !isOnline {
                Divider()
                    .overlay(FeishuSheetPalette.divider)
                    .padding(.horizontal, 14)
                compactOfflineRecordRow(presence: presence, now: now)
            }

            if let readingText = WeReadPresentation.peerReadingText(peerReading) {
                Divider()
                    .overlay(FeishuSheetPalette.divider)
                    .padding(.horizontal, 14)
                HStack(spacing: 7) {
                    Text("📖")
                        .font(.caption)
                    Text(readingText)
                        .font(.caption.weight(.medium).monospacedDigit())
                        .foregroundStyle(WeReadPalette.ink)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(WeReadPalette.paperFill)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("peerWeReadReadingRow")
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .background(FeishuSheetPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(FeishuSheetPalette.divider, lineWidth: 1)
        )
    }

    private func compactOfflineRecordRow(presence: MemberPresence?, now: Date) -> some View {
        let lastTime = PresencePresentation.formatDetailTime(presence?.lastOnlineAt, now: now)
        let supportedPlatform = presence?.lastPlatform.flatMap { $0.isSupported ? $0 : nil }
        let platformLabel = supportedPlatform?.label
        return HStack(spacing: 8) {
            Text("最近在线")
                .font(.caption)
                .foregroundStyle(PresencePalette.secondaryInk)
            Spacer(minLength: 8)
            HStack(spacing: 5) {
                Text(lastTime)
                    .font(.caption.weight(.medium).monospacedDigit())
                    .foregroundStyle(lastTime == "暂无记录" ? PresencePalette.secondaryInk : FeishuSheetPalette.ink)
                    .lineLimit(1)
                if let platform = supportedPlatform, let platformLabel {
                    Text("·")
                        .font(.caption)
                        .foregroundStyle(PresencePalette.tertiaryInk)
                    Image(systemName: platform.symbolName)
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(Color.wao)
                    Text(platformLabel)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(FeishuSheetPalette.ink)
                        .lineLimit(1)
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("compactOfflineRecord")
    }

    private func overviewSubtitle(summary: PresenceHeaderSummary, isOnline: Bool) -> String {
        if isOnline {
            if !summary.secondaryText.isEmpty {
                return "\(summary.primaryText) · \(summary.secondaryText)"
            }
            return summary.primaryText
        }
        return summary.secondaryText.isEmpty ? "当前离线" : summary.secondaryText
    }

    private func statusBadge(isOnline: Bool, label: String) -> some View {
        HStack(spacing: 5) {
            Circle()
                .fill(isOnline ? PresencePalette.onlineDot : PresencePalette.offlineDot)
                .frame(width: 7, height: 7)
            Text(label)
                .font(.caption.weight(.semibold))
                .foregroundStyle(isOnline ? PresencePalette.onlineBadgeText : PresencePalette.offlineBadgeText)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(
            isOnline ? PresencePalette.onlineBadgeFill : PresencePalette.offlineBadgeFill,
            in: Capsule()
        )
        .overlay(
            Capsule().stroke(
                isOnline ? PresencePalette.onlineBadgeBorder : PresencePalette.offlineBadgeBorder,
                lineWidth: 1
            )
        )
        .fixedSize()
    }

    private func sectionHeader(_ title: String, trailing: String? = nil) -> some View {
        HStack(spacing: 6) {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(PresencePalette.secondaryInk)
            if let trailing, !trailing.isEmpty {
                Text(trailing)
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(PresencePalette.tertiaryInk)
            }
            Spacer()
        }
        .padding(.horizontal, 4)
    }

    private func onlineDevicesSection(
        devices: [PresenceDevice],
        summary: PresenceHeaderSummary,
        now: Date
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            sectionHeader(
                "当前在线设备",
                trailing: devices.count > 1 ? "共 \(devices.count) 台" : nil
            )
            VStack(spacing: 0) {
                if devices.isEmpty {
                    HStack {
                        Text(summary.primaryText)
                            .font(.subheadline)
                            .foregroundStyle(PresencePalette.secondaryInk)
                        Spacer()
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 11)
                } else {
                    ForEach(Array(devices.enumerated()), id: \.element.id) { index, device in
                        deviceRow(device: device, now: now)
                        if index < devices.count - 1 {
                            Divider()
                                .overlay(FeishuSheetPalette.divider)
                                .padding(.leading, 56)
                        }
                    }
                }
            }
            .background(FeishuSheetPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .stroke(FeishuSheetPalette.divider, lineWidth: 1)
            )
        }
    }

    private func deviceRow(device: PresenceDevice, now: Date) -> some View {
        let sinceText = PresencePresentation.formatDeviceOnlineSince(device.onlineSince, now: now)
        return HStack(spacing: 10) {
            ZStack {
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .fill(Color.wao.opacity(0.10))
                Image(systemName: device.platform.symbolName)
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(Color.wao)
            }
            .frame(width: 32, height: 32)

            VStack(alignment: .leading, spacing: 1) {
                Text(device.displayLabel)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(FeishuSheetPalette.ink)
                    .lineLimit(1)
                Text(PresencePresentation.activityShortLabel(device.activity))
                    .font(.caption)
                    .foregroundStyle(PresencePalette.secondaryInk)
                    .lineLimit(1)
            }

            Spacer(minLength: 8)

            if !sinceText.isEmpty {
                Text(sinceText)
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(PresencePalette.secondaryInk)
                    .lineLimit(1)
                    .fixedSize()
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .accessibilityElement(children: .combine)
    }

    // MARK: - Bottom Section: My Daily Rhythm (Thumb Zone)

    private func rhythmSection(now: Date) -> some View {
        let ownMutex = DirectRhythmEngine.resolvePresenceMutex(
            lastReadyAt: mine?.lastReadyAt,
            lastOfflineAt: mine?.lastOfflineAt,
            now: now
        )
        let peerMutex = DirectRhythmEngine.resolvePresenceMutex(
            lastReadyAt: peer?.lastReadyAt,
            lastOfflineAt: peer?.lastOfflineAt,
            now: now
        )
        let waterOverdue = DirectRhythmEngine.isWaterOverdue(
            lastReadyAt: mine?.lastReadyAt,
            lastOfflineAt: mine?.lastOfflineAt,
            lastWaterAt: mine?.lastWaterAt,
            now: now
        )
        let waterCooldown = DirectRhythmEngine.cooldownRemainingSeconds(lastAtMs: mine?.lastWaterAt, now: now)
        let meditateCooldown = DirectRhythmEngine.cooldownRemainingSeconds(lastAtMs: mine?.lastMeditateAt, now: now)
        let waterRemindCooldown = DirectRhythmEngine.reminderCooldownRemainingSeconds(
            until: space.waterReminderCooldownUntil[roomId],
            now: now
        )
        let meditateRemindCooldown = DirectRhythmEngine.reminderCooldownRemainingSeconds(
            until: space.meditateReminderCooldownUntil[roomId],
            now: now
        )
        let ownMeditateCount = DirectRhythmEngine.resolveMeditateTodayCount(
            lastMeditateAt: mine?.lastMeditateAt,
            reportedTodayCount: mine?.meditateTodayCount,
            now: now
        )
        let peerMeditateCount = DirectRhythmEngine.resolveMeditateTodayCount(
            lastMeditateAt: peer?.lastMeditateAt,
            reportedTodayCount: peer?.meditateTodayCount,
            now: now
        )

        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text("我的今日节奏")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(PresencePalette.secondaryInk)
                Spacer(minLength: 4)
                if let feedback {
                    feedbackPill(feedback)
                        .transition(.opacity)
                }
            }
            .padding(.horizontal, 4)

            presenceMutexCard(ownMutex: ownMutex, peerMutex: peerMutex)

            HStack(alignment: .top, spacing: 12) {
                waterCard(
                    waterOverdue: waterOverdue,
                    cooldownSeconds: waterCooldown,
                    remindCooldownSeconds: waterRemindCooldown
                )
                meditateCard(
                    ownTodayCount: ownMeditateCount,
                    peerTodayCount: peerMeditateCount,
                    cooldownSeconds: meditateCooldown,
                    remindCooldownSeconds: meditateRemindCooldown
                )
            }
        }
    }

    private func feedbackPill(_ item: FeedbackBanner) -> some View {
        HStack(spacing: 4) {
            Image(systemName: item.isError ? "exclamationmark.circle.fill" : "checkmark.circle.fill")
                .font(.caption2.weight(.semibold))
            Text(item.message)
                .font(.caption2.weight(.semibold))
                .lineLimit(1)
                .truncationMode(.tail)
        }
        .foregroundStyle(item.isError ? PresencePalette.feedbackErrorText : PresencePalette.onlineBadgeText)
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(
            item.isError ? PresencePalette.feedbackErrorFill : PresencePalette.onlineBadgeFill,
            in: Capsule()
        )
        .overlay(
            Capsule().stroke(
                item.isError ? PresencePalette.feedbackErrorBorder : PresencePalette.onlineBadgeBorder,
                lineWidth: 0.75
            )
        )
        .accessibilityIdentifier("rhythmFeedbackBanner")
    }

    private func presenceMutexCard(
        ownMutex: DirectPresenceMutex,
        peerMutex: DirectPresenceMutex
    ) -> some View {
        let isBusy = busyAction == .ready || busyAction == .offline
        return HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 6) {
                    Circle()
                        .fill(mutexDotColor(ownMutex.state))
                        .frame(width: 7, height: 7)
                    Text(DirectRhythmEngine.formatPresenceLine(prefix: "我", mutex: ownMutex))
                        .font(.subheadline.weight(.semibold).monospacedDigit())
                        .foregroundStyle(FeishuSheetPalette.ink)
                        .lineLimit(1)
                        .minimumScaleFactor(0.88)
                }
                HStack(spacing: 6) {
                    Circle()
                        .fill(mutexDotColor(peerMutex.state))
                        .frame(width: 6, height: 6)
                    Text(DirectRhythmEngine.formatPresenceLine(prefix: peerDisplayName, mutex: peerMutex))
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(PresencePalette.secondaryInk)
                        .lineLimit(1)
                        .minimumScaleFactor(0.88)
                }
            }

            Spacer(minLength: 4)

            if ownMutex.canReady {
                Button {
                    Task { await performReady() }
                } label: {
                    Group {
                        if busyAction == .ready {
                            ProgressView().tint(.white)
                        } else {
                            Text("我就位了")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(.white)
                        }
                    }
                    .frame(minWidth: 96, minHeight: 46)
                    .padding(.horizontal, 12)
                    .background(PresencePalette.readyButtonFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(isBusy)
                .accessibilityIdentifier("rhythmReadyButton")
            } else {
                Button {
                    Task { await performOffline() }
                } label: {
                    Group {
                        if busyAction == .offline {
                            ProgressView().tint(.white)
                        } else {
                            Text("我下线了")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(.white)
                        }
                    }
                    .frame(minWidth: 96, minHeight: 46)
                    .padding(.horizontal, 12)
                    .background(PresencePalette.offlineButtonFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(isBusy)
                .accessibilityIdentifier("rhythmOfflineButton")
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(FeishuSheetPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(FeishuSheetPalette.divider, lineWidth: 1)
        )
    }

    private func mutexDotColor(_ state: DirectPresenceMutexState) -> Color {
        switch state {
        case .ready: return PresencePalette.onlineDot
        case .offline: return PresencePalette.offlineButtonFill
        case .idle: return PresencePalette.offlineDot
        }
    }

    private func waterCard(
        waterOverdue: Bool,
        cooldownSeconds: Int,
        remindCooldownSeconds: Int
    ) -> some View {
        let cooldownLabel = DirectRhythmEngine.formatCooldownLabel(remainingSeconds: cooldownSeconds)
        let remindedLabel = DirectRhythmEngine.formatRemindedLabel(remainingSeconds: remindCooldownSeconds)
        let isCooling = cooldownLabel != nil
        let isBusy = busyAction == .water
        let isReminding = busyAction == .remindWater

        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 5) {
                Image(systemName: "drop.fill")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(PresencePalette.waterAccent)
                Text("喝水")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(FeishuSheetPalette.ink)
                    .lineLimit(1)
                Spacer(minLength: 2)
                if waterOverdue {
                    Text("已满 1 小时")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(PresencePalette.overdueText)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(PresencePalette.overdueFill, in: Capsule())
                        .overlay(Capsule().stroke(PresencePalette.overdueBorder, lineWidth: 0.75))
                        .lineLimit(1)
                        .fixedSize()
                        .accessibilityIdentifier("waterOverdueBadge")
                }
            }

            VStack(alignment: .leading, spacing: 3) {
                Text(DirectRhythmEngine.formatWaterSummary(prefix: "我", lastWaterAt: mine?.lastWaterAt))
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(FeishuSheetPalette.ink)
                    .lineLimit(1)
                Text(DirectRhythmEngine.formatWaterSummary(prefix: peerDisplayName, lastWaterAt: peer?.lastWaterAt))
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(PresencePalette.secondaryInk)
                    .lineLimit(1)
            }

            Button {
                Task { await performWater() }
            } label: {
                Group {
                    if isBusy {
                        ProgressView().tint(.white)
                    } else {
                        Text(cooldownLabel ?? "记喝水")
                            .font(.subheadline.weight(.semibold).monospacedDigit())
                            .foregroundStyle(isCooling ? PresencePalette.cooldownText : .white)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 46)
                .background(
                    isCooling ? PresencePalette.cooldownFill : PresencePalette.waterAccent,
                    in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .stroke(isCooling ? PresencePalette.cooldownBorder : .clear, lineWidth: 1)
                )
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(isBusy || isCooling)
            .accessibilityIdentifier("rhythmWaterButton")

            Button {
                Task { await performRemindWater() }
            } label: {
                Group {
                    if isReminding {
                        ProgressView().controlSize(.mini)
                    } else {
                        Text(remindedLabel ?? "提醒\(peerDisplayName)喝水")
                            .font(.caption.weight(.medium).monospacedDigit())
                            .foregroundStyle(remindedLabel != nil ? PresencePalette.secondaryInk : PresencePalette.waterAccent)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 30)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(isReminding || remindedLabel != nil)
            .accessibilityIdentifier("rhythmRemindWaterButton")
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(FeishuSheetPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(FeishuSheetPalette.divider, lineWidth: 1)
        )
    }

    private func meditateCard(
        ownTodayCount: Int,
        peerTodayCount: Int,
        cooldownSeconds: Int,
        remindCooldownSeconds: Int
    ) -> some View {
        let cooldownLabel = DirectRhythmEngine.formatCooldownLabel(remainingSeconds: cooldownSeconds)
        let remindedLabel = DirectRhythmEngine.formatRemindedLabel(remainingSeconds: remindCooldownSeconds)
        let isCooling = cooldownLabel != nil
        let isBusy = busyAction == .meditate
        let isReminding = busyAction == .remindMeditate
        let lastOwnClock = DirectRhythmEngine.formatClockHHMM(mine?.lastMeditateAt)

        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 5) {
                Image(systemName: "leaf.fill")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(PresencePalette.meditateAccent)
                Text("冥想")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(FeishuSheetPalette.ink)
                    .lineLimit(1)
                Spacer(minLength: 2)
            }

            VStack(alignment: .leading, spacing: 3) {
                Text("我今日 \(ownTodayCount) 次 · 对方 \(peerTodayCount) 次")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(FeishuSheetPalette.ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.84)
                Text(lastOwnClock.map { "上次 \($0)" } ?? "今日未记录")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(PresencePalette.secondaryInk)
                    .lineLimit(1)
            }

            Button {
                Task { await performMeditate() }
            } label: {
                Group {
                    if isBusy {
                        ProgressView().tint(.white)
                    } else {
                        Text(cooldownLabel ?? "记冥想")
                            .font(.subheadline.weight(.semibold).monospacedDigit())
                            .foregroundStyle(isCooling ? PresencePalette.cooldownText : .white)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 46)
                .background(
                    isCooling ? PresencePalette.cooldownFill : PresencePalette.meditateAccent,
                    in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .stroke(isCooling ? PresencePalette.cooldownBorder : .clear, lineWidth: 1)
                )
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(isBusy || isCooling)
            .accessibilityIdentifier("rhythmMeditateButton")

            Button {
                Task { await performRemindMeditate() }
            } label: {
                Group {
                    if isReminding {
                        ProgressView().controlSize(.mini)
                    } else {
                        Text(remindedLabel ?? "提醒\(peerDisplayName)冥想")
                            .font(.caption.weight(.medium).monospacedDigit())
                            .foregroundStyle(remindedLabel != nil ? PresencePalette.secondaryInk : PresencePalette.meditateAccent)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 30)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(isReminding || remindedLabel != nil)
            .accessibilityIdentifier("rhythmRemindMeditateButton")
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(FeishuSheetPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(FeishuSheetPalette.divider, lineWidth: 1)
        )
    }

    // MARK: - Actions & Haptics

    private func triggerHaptic(success: Bool) {
        #if os(iOS)
        if success {
            let generator = UINotificationFeedbackGenerator()
            generator.notificationOccurred(.success)
        } else {
            let generator = UINotificationFeedbackGenerator()
            generator.notificationOccurred(.warning)
        }
        #endif
    }

    private func performReady() async {
        guard busyAction == nil else { return }
        busyAction = .ready
        defer { busyAction = nil }
        do {
            _ = try await space.recordDirectReady(in: roomId)
            triggerHaptic(success: true)
            feedback = FeedbackBanner(message: "已记录今日就位", isError: false)
        } catch {
            triggerHaptic(success: false)
            feedback = FeedbackBanner(message: error.localizedDescription, isError: true)
        }
    }

    private func performOffline() async {
        guard busyAction == nil else { return }
        busyAction = .offline
        defer { busyAction = nil }
        do {
            _ = try await space.recordDirectOffline(in: roomId)
            triggerHaptic(success: true)
            feedback = FeedbackBanner(message: "已记录收工下线", isError: false)
        } catch {
            triggerHaptic(success: false)
            feedback = FeedbackBanner(message: error.localizedDescription, isError: true)
        }
    }

    private func performWater() async {
        guard busyAction == nil else { return }
        busyAction = .water
        defer { busyAction = nil }
        do {
            _ = try await space.recordDirectWater(in: roomId)
            triggerHaptic(success: true)
            feedback = FeedbackBanner(message: "已记录喝水", isError: false)
        } catch {
            triggerHaptic(success: false)
            feedback = FeedbackBanner(message: error.localizedDescription, isError: true)
        }
    }

    private func performMeditate() async {
        guard busyAction == nil else { return }
        busyAction = .meditate
        defer { busyAction = nil }
        do {
            let result = try await space.recordDirectMeditate(in: roomId)
            triggerHaptic(success: true)
            feedback = FeedbackBanner(message: "已记录冥想（今日第 \(result.todayCount) 次）", isError: false)
        } catch {
            triggerHaptic(success: false)
            feedback = FeedbackBanner(message: error.localizedDescription, isError: true)
        }
    }

    private func performRemindWater() async {
        guard busyAction == nil else { return }
        busyAction = .remindWater
        defer { busyAction = nil }
        do {
            try await space.remindPeerWater(in: roomId, peerLastWaterAt: peer?.lastWaterAt)
            triggerHaptic(success: true)
            feedback = FeedbackBanner(message: "已提醒\(peerDisplayName)喝水", isError: false)
        } catch {
            triggerHaptic(success: false)
            feedback = FeedbackBanner(message: error.localizedDescription, isError: true)
        }
    }

    private func performRemindMeditate() async {
        guard busyAction == nil else { return }
        busyAction = .remindMeditate
        defer { busyAction = nil }
        do {
            try await space.remindPeerMeditate(in: roomId, peerLastMeditateAt: peer?.lastMeditateAt)
            triggerHaptic(success: true)
            feedback = FeedbackBanner(message: "已提醒\(peerDisplayName)冥想", isError: false)
        } catch {
            triggerHaptic(success: false)
            feedback = FeedbackBanner(message: error.localizedDescription, isError: true)
        }
    }
}
