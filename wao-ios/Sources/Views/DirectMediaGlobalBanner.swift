import SwiftUI

/// Restrained light-mode cross-tab floating banner when a non-muted direct peer starts
/// sharing screen or calling while the user is browsing inbox, todos, agenda, notes, or another chat.
struct DirectMediaGlobalBannerOverlay: View {
    @EnvironmentObject private var space: Workspace
    let onJoin: (DirectMediaGlobalAlert) -> Void

    var body: some View {
        Group {
            if let alert = space.activeDirectCallAlert {
                DirectMediaGlobalBannerCard(
                    alert: alert,
                    onJoin: { onJoin(alert) },
                    onDismiss: { space.dismissActiveDirectCallAlert() }
                )
                .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(.easeOut(duration: 0.2), value: space.activeDirectCallAlert)
    }
}

private struct DirectMediaGlobalBannerCard: View {
    let alert: DirectMediaGlobalAlert
    let onJoin: () -> Void
    let onDismiss: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Circle()
                .fill(DirectCallBubblePalette.liveDotGreen)
                .frame(width: 8, height: 8)
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 1) {
                Text("\(alert.peerName) 正在\(alert.mode.activeLabel)")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(DirectCallBubblePalette.primaryInk)
                    .lineLimit(1)
                Text(alert.mode == .screen ? "点击进入高清看屏" : "点击一键加入通话")
                    .font(.caption2)
                    .foregroundStyle(DirectCallBubblePalette.captionInk)
                    .lineLimit(1)
            }

            Spacer(minLength: 6)

            Button(action: onJoin) {
                HStack(spacing: 4) {
                    Image(systemName: alert.mode == .screen ? "display" : "video.fill")
                        .font(.system(size: 11, weight: .semibold))
                    Text(alert.mode == .screen ? "进入看屏" : "加入")
                        .font(.caption.weight(.semibold))
                }
                .foregroundStyle(.white)
                .padding(.horizontal, 12)
                .frame(height: 31)
                .background(DirectCallBubblePalette.liveDotGreen, in: Capsule())
                .contentShape(Rectangle().inset(by: -6))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("directMediaGlobalBannerJoinButton")

            Button(action: onDismiss) {
                Image(systemName: "xmark")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(DirectCallBubblePalette.captionInk)
                    .frame(width: 34, height: 34)
                    .contentShape(Rectangle().inset(by: -5))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("忽略本次屏幕共享提醒")
            .accessibilityIdentifier("directMediaGlobalBannerDismissButton")
        }
        .padding(.leading, 14)
        .padding(.trailing, 8)
        .padding(.vertical, 9)
        .background(Color(red: 240/255, green: 253/255, blue: 244/255), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(DirectCallBubblePalette.liveDotGreen.opacity(0.24), lineWidth: 0.9)
        )
        .shadow(color: Color.black.opacity(0.10), radius: 10, y: 4)
        .padding(.horizontal, 12)
        .padding(.top, 4)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("directMediaGlobalBanner")
    }
}
