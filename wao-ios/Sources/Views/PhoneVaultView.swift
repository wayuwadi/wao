import SwiftUI
import LocalAuthentication

struct PhoneVaultView: View {
    @EnvironmentObject private var space: Workspace
    @Environment(\.scenePhase) private var phase
    @State private var groups: [VaultGroup]?
    @State private var query = ""
    @State private var problem: String?
    @State private var selected: VaultItem?
    @State private var creating = false
    @State private var busy = false
    @State private var context: LAContext?
    @State private var generation = UUID()

    var body: some View {
        Group {
            if let groups {
                List {
                    if let problem { LoadProblem(message: problem, retry: refresh) }
                    ForEach(groups) { group in
                        let items = group.matching(query)
                        if !items.isEmpty {
                            Section(group.group) {
                                ForEach(items) { item in
                                    Button { selected = item } label: {
                                        VStack(alignment: .leading, spacing: 4) {
                                            Text(item.name).font(.headline).foregroundStyle(.primary)
                                            Text(item.user ?? item.site ?? "").foregroundStyle(.secondary).lineLimit(1)
                                        }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                                    }.buttonStyle(.plain)
                                }
                            }
                        }
                    }
                }
                .overlay {
                    if problem == nil && groups.allSatisfy({ $0.matching(query).isEmpty }) {
                        ContentUnavailableView(query.isEmpty ? "暂无密码" : "没有匹配的条目", systemImage: "key")
                    }
                }
                .searchable(text: $query, prompt: "搜索名称、账号或网址")
                .refreshable { await refresh() }
                .toolbar {
                    Button { lock() } label: { Label("锁定", systemImage: "lock") }
                    Button { creating = true } label: { Label("新增密码", systemImage: "plus") }
                }
                .sheet(item: $selected) { VaultDetail(item: $0).preferredColorScheme(.light) }
                .sheet(isPresented: $creating) { CreateVaultEntry(groups: groups, saved: refresh).preferredColorScheme(.light) }
            } else {
                ContentUnavailableView {
                    Label("密码本已锁定", systemImage: "lock.shield")
                } description: {
                    Text(problem ?? "使用面容、指纹或设备密码验证身份")
                } actions: {
                    if busy { ProgressView() }
                    else { Button("解锁密码本") { Task { await unlock() } }.buttonStyle(.borderedProminent) }
                }
            }
        }
        .navigationTitle("密码本").navigationBarTitleDisplayMode(.inline)
        .privacySensitive()
        .opacity(phase == .active ? 1 : 0)
        .onChange(of: phase) {
            if phase == .background || (phase != .active && groups != nil) { lock() }
        }
        .onDisappear { lock() }
        .task(id: groups != nil) {
            guard groups != nil else { return }
            do { try await Task.sleep(for: .seconds(180)); lock() } catch {}
        }
    }

    private func lock() {
        generation = UUID()
        context?.invalidate()
        context = nil
        busy = false
        selected = nil
        creating = false
        groups = nil
        problem = nil
        query = ""
    }

    private func unlock() async {
        guard !busy, phase == .active else { return }
        let key = generation
        let auth = LAContext()
        context = auth
        busy = true
        defer { if key == generation { busy = false; context = nil } }
        do {
            guard try await auth.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "查看你的 WAO 密码本"),
                  generation == key else { return }
            if let cached = space.drafts.cachedVault() {
                groups = cached
                problem = nil
            }
            if space.network.isOnline {
                await refresh()
            } else if groups == nil {
                problem = "当前离线，尚未缓存密码本目录"
            }
        } catch { if generation == key { problem = "未通过设备验证，请重试" } }
    }

    private func refresh() async {
        guard groups != nil || context != nil else { return }
        guard space.network.isOnline else {
            if groups == nil { problem = "当前离线，无法刷新密码本" }
            return
        }
        let key = generation
        do {
            let result: [VaultGroup] = try await space.api.get("/api/vault")
            guard generation == key, !Task.isCancelled else { return }
            groups = result
            try? space.drafts.storeCachedVault(result)
            problem = nil
        } catch {
            if generation == key {
                if groups == nil { problem = "密码本读取失败，请重试" }
            }
        }
    }
}

private struct VaultDetail: View {
    let item: VaultItem
    @EnvironmentObject private var space: Workspace
    @Environment(\.scenePhase) private var phase
    @Environment(\.dismiss) private var dismiss
    @State private var secret: String?
    @State private var status: String?
    @State private var loading = false
    @State private var request = UUID()

    var body: some View {
        NavigationStack {
            Form {
                if let user = item.user, !user.isEmpty {
                    LabeledContent("账号", value: user)
                    Button("复制账号") { copy(user) }
                }
                if let site = item.site, !site.isEmpty {
                    if TextLinkParser.containsLink(in: site, parseMarkdown: false) {
                        LabeledContent("网址") {
                            LinkableText(site, parseMarkdown: false, allowMailto: false)
                                .multilineTextAlignment(.trailing)
                        }
                    } else {
                        LabeledContent("网址", value: site)
                    }
                }
                if let note = item.note, !note.isEmpty {
                    LinkableText(note).textSelection(.enabled)
                }
                Section {
                    if let secret {
                        Text(verbatim: secret).font(.body.monospaced())
                        Button("隐藏密码") { self.secret = nil }
                    } else {
                        Button("查看密码") { Task { await access(copyOnly: false) } }
                    }
                    Button("复制密码") { Task { await access(copyOnly: true) } }
                } footer: {
                    Text(item.hasSecret ? "密码显示 20 秒。复制仅限本机，60 秒后过期。" : "此条目未保存密码")
                }.disabled(loading || !item.hasSecret)
                if loading { ProgressView() }
                if let status { Text(status).foregroundStyle(.secondary) }
            }
            .navigationTitle(item.name).navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("关闭") { dismiss() } }
        }
        .privacySensitive().opacity(phase == .active ? 1 : 0)
        .onDisappear { request = UUID(); secret = nil }
        .onChange(of: phase) { if phase != .active { request = UUID(); secret = nil; dismiss() } }
        .task(id: secret != nil) {
            guard secret != nil else { return }
            do { try await Task.sleep(for: .seconds(20)); secret = nil } catch {}
        }
    }

    private func copy(_ value: String) {
        UIPasteboard.general.setItems([["public.utf8-plain-text": value]],
            options: [.localOnly: true, .expirationDate: Date.now.addingTimeInterval(60)])
        status = "已复制到本机，60 秒后过期"
    }

    private func access(copyOnly: Bool) async {
        guard !loading, phase == .active else { return }
        guard space.network.isOnline else {
            status = "当前离线，查看或复制密码需要联网验证"
            return
        }
        loading = true
        defer { loading = false }
        let key = request
        status = nil
        do {
            let value = try await space.api.revealVault(item)
            guard key == request, phase == .active else { return }
            if copyOnly { copy(value) } else { secret = value }
        } catch { status = "无法读取密码，请重新打开条目后重试" }
    }
}

private struct CreateVaultEntry: View {
    let groups: [VaultGroup]
    let saved: () async -> Void
    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var value = NewVaultItem()
    @State private var saving = false
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            Form {
                TextField("名称", text: $value.name)
                TextField("账号", text: $value.user)
                SecureField("密码", text: $value.secret)
                TextField("网址", text: $value.site)
                Picker("分组", selection: $value.groupId) {
                    Text("默认分组").tag("")
                    ForEach(groups) { Text($0.group).tag($0.id) }
                }
                Text("锁定、离开或切到后台时清除未保存的输入。").font(.footnote).foregroundStyle(.secondary)
                if let problem { ErrorBanner(message: problem) }
            }.disabled(saving).autocorrectionDisabled().textInputAutocapitalization(.never)
            .navigationTitle("新增密码").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") { Task { await save() } }
                        .disabled(saving || value.name.trimmed.isEmpty || value.secret.isEmpty)
                }
            }
        }.interactiveDismissDisabled(saving).privacySensitive().opacity(phase == .active ? 1 : 0)
        .onChange(of: phase) { if phase != .active { value = NewVaultItem(); dismiss() } }
        .onDisappear { value = NewVaultItem() }
    }

    private func save() async {
        guard !saving, phase == .active else { return }
        saving = true
        defer { saving = false }
        do {
            let item: VaultItem = try await space.api.send("/api/vault/items", method: .post, body: value)
            guard item.hasSecret else { throw APIError.invalidResponse }
            value = NewVaultItem()
            dismiss()
            await saved()
        } catch { problem = "未确认保存结果，请先核对密码本，避免重复创建。" }
    }
}
