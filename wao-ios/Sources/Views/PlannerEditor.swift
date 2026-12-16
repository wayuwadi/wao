import SwiftUI

protocol PlanningDraft: Identifiable, Codable, Equatable {
    var title: String { get }
    var operation: String { get set }
}

extension TodoDraft: PlanningDraft {}

struct PlannerEditor<Draft: PlanningDraft, Fields: View>: View {
    let title: String
    @State var draft: Draft
    @ViewBuilder let fields: (Binding<Draft>) -> Fields
    let save: (Draft) async throws -> Void
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var space: Workspace
    @State private var saving = false
    @State private var stored = false
    @State private var storageFailure = false
    @State private var problem: String?
    @State private var discard = false

    var body: some View {
        NavigationStack {
            Form {
                fields(Binding(get: { draft }, set: { value in
                    guard value != draft else { return }
                    draft = value
                    draft.operation = UUID().uuidString.lowercased()
                    problem = nil
                    persist()
                }))
                if let problem { ErrorBanner(message: problem) }
                if storageFailure { ErrorBanner(message: "无法保存本机草稿，请保留输入并重试。") }
                if stored { Label("草稿已存本机", systemImage: "checkmark").font(.footnote).foregroundStyle(.secondary) }
                Button("舍弃本机草稿", role: .destructive) { discard = true }
            }
            .disabled(saving)
            .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") {
                        if storageFailure { persist() }
                        if !storageFailure { dismiss() }
                    }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "保存中" : "保存") { Task { await submit() } }
                        .disabled(saving || draft.title.trimmed.isEmpty).accessibilityIdentifier("savePlan")
                }
            }
            .interactiveDismissDisabled(saving || storageFailure)
            .confirmationDialog("舍弃这份本机草稿？已同步的内容不会被删除。", isPresented: $discard, titleVisibility: .visible) {
                Button("舍弃草稿", role: .destructive) { clear() }
            }
        }.environment(\.timeZone, WorkDate.zone)
        .safeAreaInset(edge: .top, spacing: 0) { SheetCallBar() }
    }

    private func persist() {
        do { try space.drafts.keep(draft); stored = true; storageFailure = false }
        catch { storageFailure = true; stored = false }
    }

    private func clear() {
        do { try space.drafts.keep(draft, discard: true); dismiss() }
        catch { problem = "本机草稿未清除，请重试" }
    }

    private func submit() async {
        guard !saving else { return }
        persist()
        guard stored else { return }
        saving = true
        defer { saving = false }
        do { try await save(draft); clear() }
        catch { problem = error.localizedDescription }
    }
}
