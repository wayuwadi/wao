import Network
import SwiftUI
import UIKit

// Only a locally configured HTTPS channel may offer installation. Bonjour is advisory.
@MainActor
final class PhoneUpdates: ObservableObject {
    @Published private(set) var offered: PhoneBuild?
    @Published private(set) var checking = false
    @Published private(set) var status = "尚未检查"
    @Published private(set) var release: PhoneChannel.Release?
    @Published private(set) var channel: PhoneChannel?
    private var online: Task<Void, Never>?
    private static let directory = URL.applicationSupportDirectory.appending(path: "WAOUpdates")
    private static var file: URL { directory.appending(path: "channel") }
    private var found = false
    private var browser: NWBrowser?
    private var timeout: Task<Void, Never>?
    let current = PhoneBuild.installed
    let currentVersionLabel = PhoneBuild.installedLabel()
    let currentBuildDate = PhoneBuild.installedBuildDate()
    let currentCopyableVersion = PhoneBuild.installedCopyableSummary()

    init() {
        if let saved = try? String(contentsOf: Self.file, encoding: .utf8) {
            channel = PhoneChannel(saved)
        }
        #if DEBUG && targetEnvironment(simulator)
        if ProcessInfo.processInfo.arguments.contains("-fixture") {
            channel = ProcessInfo.processInfo.arguments.contains("-onlineUpdate")
                ? PhoneChannel("https://test.example/0123456789abcdef0123456789abcdef") : nil
        }
        #endif
    }

    func configure(_ next: PhoneChannel?) throws {
        if let next {
            var directory = Self.directory
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try directory.setResourceValues(values)
            try Data(next.root.absoluteString.utf8).write(to: Self.file, options: [.atomic, .completeFileProtection])
        } else if FileManager.default.fileExists(atPath: Self.file.path) {
            try FileManager.default.removeItem(at: Self.file)
        }
        stop()
        offered = nil
        release = nil
        channel = next
        check()
    }

    func check() {
        stop()
        guard let current else { status = "无法识别当前构建号"; return }
        checking = true
        found = false
        if let channel {
            status = "正在检查在线更新…"
            online = Task {
                let config = URLSessionConfiguration.ephemeral
                #if DEBUG && targetEnvironment(simulator)
                if ProcessInfo.processInfo.arguments.contains("-fixture") { config.protocolClasses = [FixtureProtocol.self] }
                #endif
                do {
                    let item = try await channel.latest(bundle: Bundle.main.bundleIdentifier ?? "", configuration: config)
                    guard !Task.isCancelled else { return }
                    receive(item.build, installed: current)
                    release = offered == nil ? nil : item
                } catch {
                    guard !Task.isCancelled else { return }
                    release = nil
                    offered = nil
                    if case APIError.server(let message) = error { status = message }
                    else { status = "无法检查在线更新，请确认网络、更新地址和安装包标识。" }
                }
                checking = false
                online = nil
            }
            return
        }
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
        online?.cancel()
        online = nil
        timeout?.cancel()
        timeout = nil
        browser?.cancel()
        browser = nil
        if checking && channel != nil {
            status = "已停止检查"
        } else if checking && !found {
            status = "未找到开发 Mac，请检查同一 Wi-Fi 和本地网络权限。"
            offered = nil
        }
        checking = false
    }
}

struct PhoneUpdateSettings: View {
    @EnvironmentObject private var updates: PhoneUpdates
    @AppStorage("autoCheckPhoneBuild") private var automatic = true

    @State private var address = ""
    @State private var configError: String?
    @State private var copiedVersion = false
    @State private var copyFeedbackTask: Task<Void, Never>?
    @Environment(\.openURL) private var openURL

    private func copyCurrentVersion() {
        UIPasteboard.general.string = updates.currentCopyableVersion
        copiedVersion = true
        copyFeedbackTask?.cancel()
        copyFeedbackTask = Task {
            do { try await Task.sleep(for: .milliseconds(1500)) } catch { return }
            copiedVersion = false
        }
    }

    private func configure(_ channel: PhoneChannel?) {
        do {
            try updates.configure(channel)
            address = ""
            configError = nil
        } catch { configError = "保存失败，请解锁手机后重试。" }
    }

    var body: some View {
        Form {
            Section {
                Button {
                    copyCurrentVersion()
                } label: {
                    LabeledContent {
                        HStack(spacing: 6) {
                            Text(updates.currentVersionLabel)
                                .monospacedDigit()
                                .lineLimit(1)
                                .minimumScaleFactor(0.85)
                                .foregroundStyle(.secondary)
                            if copiedVersion {
                                Text("已复制")
                                    .font(.caption)
                                    .foregroundStyle(Color.wao)
                            } else {
                                Image(systemName: "doc.on.doc")
                                    .font(.caption)
                                    .foregroundStyle(.tertiary)
                                    .accessibilityHidden(true)
                            }
                        }
                    } label: {
                        Text("当前版本")
                            .foregroundStyle(.primary)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("currentVersionRow")
                .accessibilityHint("轻点复制完整版本信息")
                if let buildDate = updates.currentBuildDate {
                    LabeledContent("构建时间") {
                        Text(buildDate).monospacedDigit()
                    }
                    .accessibilityIdentifier("currentBuildDateRow")
                }
                if let next = updates.offered {
                    LabeledContent("可用版本", value: next.label).foregroundStyle(Color.wao)
                }
                if let release = updates.release {
                    LabeledContent("安装包", value: ByteCountFormatter.string(fromByteCount: Int64(release.size), countStyle: .file))
                    if !release.notes.isEmpty { Text(release.notes) }
                    Button("立即更新") {
                        openURL(release.install) { accepted in
                            if !accepted { openURL(release.page) }
                        }
                    }.disabled(updates.checking).accessibilityIdentifier("installUpdate")
                    Link("在浏览器中安装", destination: release.page)
                    Text("请先保存编辑。按系统提示确认安装，完成后重新打开 WAO。").font(.footnote).foregroundStyle(.secondary)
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
            Section {
                if let host = updates.channel?.root.host {
                    LabeledContent("在线更新") { Text(verbatim: host) }
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("在线更新").accessibilityValue(Text(verbatim: host))
                    Button("切换回局域网", role: .destructive) { configure(nil) }
                } else {
                    SecureField("粘贴私有更新地址", text: $address)
                        .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                    if let next = PhoneChannel(address) {
                        Button("启用在线更新 · " + (next.root.host ?? "")) { configure(next) }
                    } else if !address.isEmpty {
                        Text("请粘贴完整的 HTTPS 更新目录地址。").foregroundStyle(.secondary)
                    }
                }
                if let configError { Text(configError).foregroundStyle(.red) }
            } footer: {
                Text("支持蜂窝网络。只使用自己信任的发布地址。每台 iPhone 都需包含在更新包的描述文件中。")
            }
            if updates.channel == nil {
                Section("局域网开发版安装和续签") {
                    Text("让 iPhone 和开发 Mac 连接同一 Wi-Fi。在 Mac 上打开「更新 iPhone 开发版」，选择这台手机。")
                    Text("首次安装需配对并启用开发者模式。使用免费个人团队时，每 7 天需要重新签名安装。请保留原应用。")
                }
            }
        }
        .navigationTitle("版本与更新").navigationBarTitleDisplayMode(.inline)
        .onDisappear { copyFeedbackTask?.cancel() }
    }
}
