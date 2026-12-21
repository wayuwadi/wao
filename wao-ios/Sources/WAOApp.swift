import SwiftUI
import UIKit

@main
struct WAOApp: App {
    @UIApplicationDelegateAdaptor(PhoneNotifications.self) private var notifications
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var session = SessionStore()

    private func enforceLightWindows() {
        for scene in UIApplication.shared.connectedScenes {
            guard let windowScene = scene as? UIWindowScene else { continue }
            for window in windowScene.windows where window.overrideUserInterfaceStyle != .light {
                window.overrideUserInterfaceStyle = .light
            }
        }
    }

    var body: some Scene {
        WindowGroup {
            Group {
                switch session.state {
                case .restoring:
                    ProgressView("正在恢复登录…")
                case .signedOut:
                    LoginView(session: session)
                case .signedIn(let profile):
                    RootView(session: session, profile: profile)
                        .id("\(profile.accountId)-\(profile.member.id)")
                }
            }
            .environmentObject(notifications)
            .environmentObject(session.network)
            .onChange(of: session.state) {
                if session.state == .signedOut { notifications.disconnect() }
            }
            .onAppear {
                enforceLightWindows()
            }
            .onChange(of: scenePhase) {
                if scenePhase == .active {
                    enforceLightWindows()
                }
            }
            .tint(Color.wao)
            .preferredColorScheme(.light)
            .task {
                enforceLightWindows()
                await session.restore()
            }
        }
    }
}
