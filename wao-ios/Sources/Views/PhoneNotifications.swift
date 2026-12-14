import SwiftUI
import CryptoKit
import UserNotifications

@MainActor
final class PhoneNotifications: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate, ObservableObject {
    @Published private(set) var status = "正在检查通知权限…"
    @Published private(set) var denied = false
    @Published private(set) var registered = false
    @Published private(set) var refresh = 0
    @Published var pending: PushDestination?
    private let center = UNUserNotificationCenter.current()
    private weak var api: APIClient?
    private var registration: Task<Void, Never>?
    private var binding = ""
    private var bindingKey: String?
    private var fixtures: Bool {
        #if DEBUG && targetEnvironment(simulator)
        return ProcessInfo.processInfo.arguments.contains("-fixture")
        #else
        return false
        #endif
    }

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        center.delegate = self
        return true
    }

    func connect(_ client: APIClient, profile: AuthSession) async {
        api = client
        #if DEBUG && targetEnvironment(simulator)
        if fixtures {
            status = "模拟器测试中"
            if binding.isEmpty {
                binding = "fixture"
                if ProcessInfo.processInfo.arguments.contains("-pushTap") {
                    pending = PushDestination(["binding": binding, "room": "chat"])
                }
            }
            return
        }
        #endif
        let scope = SHA256.hash(data: Data((profile.accountId + "\0" + profile.member.id).utf8))
        let key = "iphonePushBinding." + Data(scope).base64EncodedString()
        bindingKey = key
        binding = UserDefaults.standard.string(forKey: key) ?? .requestID
        UserDefaults.standard.set(binding, forKey: key)
        var settings = await center.notificationSettings()
        guard api === client else { return }
        if settings.authorizationStatus == .notDetermined {
            do {
                _ = try await center.requestAuthorization(options: [.alert, .sound, .badge])
                settings = await center.notificationSettings()
            } catch { status = "暂时无法请求通知权限，请重试"; return }
        }
        guard api === client else { return }
        denied = settings.authorizationStatus == .denied
        if denied {
            status = "系统通知已关闭"
            registered = false
            registration?.cancel()
            UIApplication.shared.unregisterForRemoteNotifications()
            _ = try? await client.send("/api/conversations/iphone-push", method: .delete, as: EmptyResponse.self)
            return
        }
        status = "正在注册这台 iPhone…"
        UIApplication.shared.registerForRemoteNotifications()
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        guard let api, !denied, let topic = Bundle.main.bundleIdentifier else { return }
        let input = PushRegistration(token: token.map { String(format: "%02x", $0) }.joined(),
                                     binding: binding, topic: topic)
        registration?.cancel()
        registration = Task {
            do {
                let enabled: Bool = try await api.send("/api/conversations/iphone-push", method: .put, body: input)
                guard !Task.isCancelled, self.api === api else { return }
                registered = enabled
                status = enabled ? "这台 iPhone 已在 WAO 登记推送" : "服务端尚未为此版本启用推送"
            } catch {
                guard !Task.isCancelled, self.api === api else { return }
                registered = false
                status = "未能连接 WAO 推送服务，请重试"
            }
        }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        registered = false
        status = "无法注册 Apple 推送，请检查网络和应用签名的推送权限"
    }

    func disconnect() {
        api = nil
        registration?.cancel()
        binding = ""
        if let bindingKey { UserDefaults.standard.removeObject(forKey: bindingKey) }
        bindingKey = nil
        registered = false
        pending = nil
        if fixtures { return }
        UIApplication.shared.unregisterForRemoteNotifications()
        center.removeAllDeliveredNotifications()
        badge(0)
    }

    func badge(_ count: Int) {
        guard !fixtures else { return }
        center.setBadgeCount(count) { _ in }
    }

    func destination(in inbox: Inbox, me: String) -> Conversation? {
        pending?.resolve(in: inbox, me: me, binding: binding)
    }

    // 在前台统一由会话列表判断是否显示横幅，避免 APNs 与轮询重复提醒。
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        let target = PushDestination(notification.request.content.userInfo)
        await MainActor.run { if target?.binding == binding { refresh += 1 } }
        return []
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            didReceive response: UNNotificationResponse) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              let target = PushDestination(response.notification.request.content.userInfo) else { return }
        await MainActor.run { pending = target; refresh += 1 }
    }
}

struct MessageAlertOverlay: View {
    @EnvironmentObject private var space: Workspace

    var body: some View {
        Group {
            if let banner = space.banner {
                MessageAlertBanner(alert: banner) {
                    space.notificationRoom = banner.room
                    space.banner = nil
                } close: { space.banner = nil }
                .transition(.move(edge: .top).combined(with: .opacity))
            }
        }.animation(.easeOut(duration: 0.2), value: space.banner)
    }
}

private struct MessageAlertBanner: View {
    let alert: MessageAlert
    let open: () -> Void
    let close: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            Button(action: open) {
                HStack(spacing: 12) {
                    Image(systemName: "bubble.left.fill").font(.title3).foregroundStyle(Color.wao)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(alert.title).font(.headline).lineLimit(1)
                        Text("收到新消息").font(.subheadline).foregroundStyle(.secondary)
                    }
                    Spacer()
                }.contentShape(Rectangle())
            }.accessibilityIdentifier("openMessageAlert")
            Button(action: close) {
                Image(systemName: "xmark").frame(width: 44, height: 44).foregroundStyle(.secondary)
            }.accessibilityLabel("关闭提醒")
        }
        .buttonStyle(.plain)
        .padding(.leading, 16).padding(.trailing, 6).padding(.vertical, 10)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18))
        .shadow(color: .black.opacity(0.13), radius: 12, y: 4)
        .padding(.horizontal, 12).padding(.top, 4)
    }
}

struct MessageNotificationSettings: View {
    @EnvironmentObject private var notifications: PhoneNotifications
    @EnvironmentObject private var session: SessionStore
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @AppStorage("messageBanners") private var banners = true

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Toggle("应用内横幅", isOn: $banners)
                } footer: { Text("正在查看的对话和已静音的会话不会弹出横幅。") }
                Section {
                    Text(notifications.status)
                    if !notifications.denied {
                        Button("重新注册") {
                            if case .signedIn(let profile) = session.state {
                                Task { await notifications.connect(session.api, profile: profile) }
                            }
                        }
                    }
                    Button("打开系统通知设置") {
                        if let url = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(url) }
                    }
                } header: { Text("锁屏与后台") }
                  footer: { Text("锁屏通知不显示消息正文。可在系统设置中调整横幅、声音和角标。") }
            }
            .navigationTitle("消息提醒").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("完成") { dismiss() } }
        }
    }
}
