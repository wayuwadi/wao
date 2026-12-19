import SwiftUI

@main
struct WAOApp: App {
    @UIApplicationDelegateAdaptor(PhoneNotifications.self) private var notifications
    @AppStorage("phoneAppearance") private var appearance = PhoneAppearance.system
    @StateObject private var session = SessionStore()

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
            .tint(Color.wao)
            .preferredColorScheme(appearance.scheme)
            .task {
                await session.restore()
            }
        }
    }
}
