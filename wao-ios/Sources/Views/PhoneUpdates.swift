import Network
import SwiftUI

// Discovery is advisory. A network peer cannot supply URLs, code or install commands.
@MainActor
final class PhoneUpdates: ObservableObject {
    @Published private(set) var offered: PhoneBuild?
    @Published private(set) var checking = false
    @Published private(set) var status = "尚未检查"
    private var found = false
    private var browser: NWBrowser?
    private var timeout: Task<Void, Never>?
    let current = PhoneBuild.installed

    func check() {
        stop()
        guard let current else { status = "无法识别当前构建号"; return }
        checking = true
        found = false
        status = "正在查找开发 Mac…"
        #if DEBUG && targetEnvironment(simulator)
        if ProcessInfo.processInfo.arguments.contains("-fixture") {
            if ProcessInfo.processInfo.arguments.contains("-nextBuild"),
               let next = PhoneBuild(version: current.version, build: String(current.number + 1)) {
                receive(next, installed: current)
            } else { receive(current, installed: current) }
            stop()
            return
        }
        #endif
        let scanner = NWBrowser(for: .bonjourWithTXTRecord(type: "_waobuild._udp", domain: "local."), using: .udp)
        browser = scanner
        scanner.browseResultsChangedHandler = { [weak self, weak scanner] results, _ in
            let builds = results.compactMap { result -> PhoneBuild? in
                guard case .bonjour(let record) = result.metadata else { return nil }
                return PhoneBuild(version: record["version"], build: record["build"])
            }
            Task { @MainActor in
                guard let self, let scanner, self.browser === scanner,
                      let best = builds.max(by: { $0.number < $1.number }) else { return }
                self.receive(best, installed: current)
            }
        }
        scanner.start(queue: .main)
        timeout = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(6)) } catch { return }
            self?.stop()
        }
    }

    private func receive(_ build: PhoneBuild, installed: PhoneBuild) {
        found = true
        offered = build.isNewer(than: installed) ? build : nil
        status = offered == nil ? "未发现更高版本" : "发现新版本"
    }

    func stop() {
        timeout?.cancel()
        timeout = nil
        browser?.cancel()
        browser = nil
        if checking && !found {
            status = "未找到开发 Mac，请检查同一 Wi-Fi 和本地网络权限。"
            offered = nil
        }
        checking = false
    }
}

struct UpdateSheet: View {
    @EnvironmentObject private var updates: PhoneUpdates
    @Environment(\.dismiss) private var dismiss
    @AppStorage("autoCheckPhoneBuild") private var automatic = true

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent("当前版本", value: updates.current?.label ?? "未知")
                    if let next = updates.offered {
                        LabeledContent("可用版本", value: next.label).foregroundStyle(Color.wao)
                    }
                    Toggle("自动检查更新", isOn: $automatic)
                    Button { updates.check() } label: {
                        HStack {
                            Text("立即检查")
                            Spacer()
                            if updates.checking { ProgressView() }
                        }
                    }.disabled(updates.checking).accessibilityIdentifier("checkUpdate")
                } footer: { Text(updates.status) }
                Section("开发版安装和续签") {
                    Text("让 iPhone 和开发 Mac 连接同一 Wi-Fi。在 Mac 上打开「更新 iPhone 开发版」，选择这台手机。")
                    Text("首次安装需配对并启用开发者模式。使用免费个人团队时，每 7 天需要重新签名安装。请保留原应用。")
                }
            }
            .navigationTitle("版本与更新").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } }
            }
        }
    }
}
