import SwiftUI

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
}

struct DirectPresenceHeaderTitle: View {
    let title: String
    let presence: MemberPresence?
    let fallbackOnline: Bool?
    let fallbackActivity: String?
    let onTap: () -> Void

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            let summary = PresencePresentation.headerSummary(
                presence: presence,
                fallbackOnline: fallbackOnline,
                fallbackActivity: fallbackActivity,
                now: context.date
            )
            VStack(spacing: 2) {
                Text(title)
                    .font(.headline)
                    .foregroundStyle(FeishuSheetPalette.ink)
                    .lineLimit(1)
                if summary.status == .unknown {
                    Text(summary.headerSubtitle)
                        .font(.caption2)
                        .foregroundStyle(PresencePalette.secondaryInk)
                        .lineLimit(1)
                        .accessibilityIdentifier("peerPresence")
                } else {
                    Button(action: onTap) {
                        HStack(spacing: 4) {
                            Circle()
                                .fill(summary.status == .online ? PresencePalette.onlineDot : PresencePalette.offlineDot)
                                .frame(width: 6.5, height: 6.5)
                            Text(summary.headerSubtitle)
                                .font(.caption2.weight(.medium))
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
                        .background(PresencePalette.headerPillFill, in: Capsule())
                        .overlay(Capsule().stroke(PresencePalette.headerPillBorder, lineWidth: 0.75))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("directPresenceTrigger")
                    .accessibilityLabel("\(title)，\(summary.headerSubtitle)，点击查看在线详情")
                }
            }
            .frame(maxWidth: 236)
        }
    }
}

struct DirectPresenceDetailSheet: View {
    let peerName: String
    let peerId: String
    let avatarVersion: Int?
    let presence: MemberPresence?
    let fallbackOnline: Bool?
    let fallbackActivity: String?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            let now = context.date
            let summary = PresencePresentation.headerSummary(
                presence: presence,
                fallbackOnline: fallbackOnline,
                fallbackActivity: fallbackActivity,
                now: now
            )
            let isOnline = summary.status == .online
            let devices = PresencePresentation.sortedDevices(presence?.devices ?? [])

            NavigationStack {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        overviewCard(summary: summary, isOnline: isOnline)

                        if isOnline {
                            onlineDevicesSection(devices: devices, summary: summary, now: now)
                            onlineTimesSection(now: now)
                        } else {
                            offlineHistorySection(now: now)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 12)
                    .padding(.bottom, 24)
                }
                .background(FeishuSheetPalette.background)
                .navigationTitle("在线状态")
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
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .preferredColorScheme(.light)
    }

    private func overviewCard(summary: PresenceHeaderSummary, isOnline: Bool) -> some View {
        HStack(spacing: 12) {
            Avatar(name: peerName, size: 44, source: peerId, version: avatarVersion)
            VStack(alignment: .leading, spacing: 3) {
                Text(peerName)
                    .font(.headline)
                    .foregroundStyle(FeishuSheetPalette.ink)
                    .lineLimit(1)
                Text(overviewSubtitle(summary: summary, isOnline: isOnline))
                    .font(.caption)
                    .foregroundStyle(PresencePalette.secondaryInk)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            Spacer(minLength: 8)
            statusBadge(isOnline: isOnline, label: isOnline ? "在线" : "离线")
        }
        .padding(14)
        .background(FeishuSheetPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(FeishuSheetPalette.divider, lineWidth: 1)
        )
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
        VStack(alignment: .leading, spacing: 8) {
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
                    .padding(.vertical, 13)
                } else {
                    ForEach(Array(devices.enumerated()), id: \.element.id) { index, device in
                        deviceRow(device: device, now: now)
                        if index < devices.count - 1 {
                            Divider()
                                .overlay(FeishuSheetPalette.divider)
                                .padding(.leading, 62)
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
        return HStack(spacing: 12) {
            ZStack {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(Color.wao.opacity(0.10))
                Image(systemName: device.platform.symbolName)
                    .font(.system(size: 16, weight: .medium))
                    .foregroundStyle(Color.wao)
            }
            .frame(width: 36, height: 36)

            VStack(alignment: .leading, spacing: 2) {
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
        .padding(.vertical, 11)
        .accessibilityElement(children: .combine)
    }

    private func onlineTimesSection(now: Date) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionHeader("在线时间")
            VStack(spacing: 0) {
                detailRow(
                    label: "本次上线时间",
                    value: PresencePresentation.formatDetailTime(presence?.onlineSince, now: now)
                )
                Divider()
                    .overlay(FeishuSheetPalette.divider)
                    .padding(.leading, 14)
                detailRow(
                    label: "上一次在线时间",
                    value: PresencePresentation.formatDetailTime(presence?.previousOnlineAt, now: now)
                )
            }
            .background(FeishuSheetPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .stroke(FeishuSheetPalette.divider, lineWidth: 1)
            )
        }
    }

    private func offlineHistorySection(now: Date) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionHeader("最近在线记录")
            VStack(spacing: 0) {
                detailRow(
                    label: "上一次在线时间",
                    value: PresencePresentation.formatDetailTime(presence?.lastOnlineAt, now: now)
                )
                Divider()
                    .overlay(FeishuSheetPalette.divider)
                    .padding(.leading, 14)
                HStack(spacing: 12) {
                    Text("上次在线设备")
                        .font(.subheadline)
                        .foregroundStyle(PresencePalette.secondaryInk)
                    Spacer(minLength: 8)
                    if let platform = presence?.lastPlatform {
                        HStack(spacing: 6) {
                            Image(systemName: platform.symbolName)
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(Color.wao)
                            Text(platform.label)
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(FeishuSheetPalette.ink)
                                .lineLimit(1)
                        }
                    } else {
                        Text("暂无记录")
                            .font(.subheadline)
                            .foregroundStyle(PresencePalette.secondaryInk)
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 13)
            }
            .background(FeishuSheetPalette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .stroke(FeishuSheetPalette.divider, lineWidth: 1)
            )
        }
    }

    private func detailRow(label: String, value: String) -> some View {
        HStack(spacing: 12) {
            Text(label)
                .font(.subheadline)
                .foregroundStyle(PresencePalette.secondaryInk)
            Spacer(minLength: 8)
            Text(value)
                .font(.subheadline.weight(.medium).monospacedDigit())
                .foregroundStyle(value == "暂无记录" ? PresencePalette.secondaryInk : FeishuSheetPalette.ink)
                .lineLimit(1)
                .multilineTextAlignment(.trailing)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 13)
    }
}
