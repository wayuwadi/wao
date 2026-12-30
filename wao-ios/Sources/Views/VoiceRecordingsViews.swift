import SwiftUI
import UIKit

// MARK: - Palette (Pure Light Mode, WCAG AA >= 4.5:1)

private enum VoiceRecordingPalette {
    static let background = Color(red: 245/255, green: 246/255, blue: 248/255)   // #F5F6F8
    static let card = Color.white
    static let cardBorder = Color(red: 226/255, green: 230/255, blue: 237/255)   // #E2E6ED
    static let divider = Color(red: 234/255, green: 237/255, blue: 241/255)      // #EAEDF1
    static let ink = Color(red: 15/255, green: 23/255, blue: 42/255)             // #0F172A
    static let secondaryInk = Color(red: 51/255, green: 65/255, blue: 85/255)    // #334155
    static let mutedInk = Color(red: 71/255, green: 85/255, blue: 105/255)       // #475569

    static let brand = Color(red: 67/255, green: 88/255, blue: 214/255)          // #4358D6
    static let brandSoft = Color(red: 238/255, green: 242/255, blue: 255/255)    // #EEF2FF
    static let brandBorder = Color(red: 199/255, green: 210/255, blue: 254/255)  // #C7D2FE

    static let greenText = Color(red: 21/255, green: 128/255, blue: 61/255)      // #15803D
    static let greenFill = Color(red: 240/255, green: 253/255, blue: 244/255)    // #F0FDF4
    static let greenBorder = Color(red: 187/255, green: 247/255, blue: 208/255)  // #BBF7D0

    static let chipFill = Color(red: 241/255, green: 245/255, blue: 249/255)     // #F1F5F9
    static let paperFill = Color(red: 248/255, green: 250/255, blue: 252/255)    // #F8FAFC
}

// MARK: - 1. Restrained Entry Bar Inside NotesView

struct VoiceRecordingsEntryBar: View {
    let onOpen: () -> Void

    var body: some View {
        Button(action: onOpen) {
            HStack(spacing: 10) {
                Text("🎙")
                    .font(.callout)
                    .frame(width: 30, height: 30)
                    .background(VoiceRecordingPalette.brandSoft, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .strokeBorder(VoiceRecordingPalette.brandBorder, lineWidth: 0.75)
                    )

                VStack(alignment: .leading, spacing: 2) {
                    Text("录音纪要")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(VoiceRecordingPalette.ink)
                    Text("查阅已同步的 AI 总结、行动项与转写原文")
                        .font(.caption)
                        .foregroundStyle(VoiceRecordingPalette.mutedInk)
                        .lineLimit(1)
                }

                Spacer(minLength: 4)

                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(VoiceRecordingPalette.mutedInk)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .frame(minHeight: 48)
            .background(VoiceRecordingPalette.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(VoiceRecordingPalette.cardBorder, lineWidth: 0.9)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("notesVoiceRecordingsEntry")
    }
}

// MARK: - 2. Synced Voice Recordings List

struct VoiceRecordingsListView: View {
    @EnvironmentObject private var space: Workspace
    @State private var recordings: [VoiceRecordingSummary] = []
    @State private var loading = false
    @State private var loaded = false
    @State private var errorMessage: String?
    @State private var searchQuery = ""

    private var filteredRecordings: [VoiceRecordingSummary] {
        let needle = searchQuery.trimmed
        guard !needle.isEmpty else { return recordings }
        return recordings.filter { item in
            item.title.localizedCaseInsensitiveContains(needle)
                || (item.excerpt?.localizedCaseInsensitiveContains(needle) == true)
        }
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                if let errorMessage {
                    LoadProblem(message: errorMessage) {
                        await load()
                    }
                }

                if loading && !loaded {
                    VStack(spacing: 10) {
                        ProgressView()
                        Text("正在加载录音纪要…")
                            .font(.subheadline)
                            .foregroundStyle(VoiceRecordingPalette.mutedInk)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 56)
                } else if filteredRecordings.isEmpty && errorMessage == nil {
                    ContentUnavailableView(
                        searchQuery.trimmed.isEmpty ? "暂无已同步的录音纪要" : "没有匹配的录音纪要",
                        systemImage: "waveform",
                        description: Text(
                            searchQuery.trimmed.isEmpty
                                ? "在 Mac 端同步录音纪要后，这里会自动展示 AI 总结与转写原文。"
                                : "试试换一个关键词搜索。"
                        )
                    )
                    .padding(.top, 36)
                } else {
                    ForEach(filteredRecordings) { item in
                        NavigationLink {
                            VoiceRecordingDetailView(recordingId: item.id, summary: item)
                        } label: {
                            recordingRow(item)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("voiceRecordingRow-\(item.id)")
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 14)
        }
        .background(VoiceRecordingPalette.background)
        .navigationTitle("录音纪要")
        .navigationBarTitleDisplayMode(.inline)
        .preferredColorScheme(.light)
        .searchable(text: $searchQuery, prompt: "搜索标题或摘要")
        .refreshable {
            await load()
        }
        .task {
            if !loaded {
                await load()
            }
        }
    }

    private func recordingRow(_ item: VoiceRecordingSummary) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(item.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(VoiceRecordingPalette.ink)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)

                Spacer(minLength: 4)

                if item.hasAnalysis {
                    Text("AI 总结")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(VoiceRecordingPalette.brand)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2.5)
                        .background(VoiceRecordingPalette.brandSoft, in: Capsule())
                        .overlay(Capsule().strokeBorder(VoiceRecordingPalette.brandBorder, lineWidth: 0.7))
                        .fixedSize()
                }
            }

            HStack(spacing: 10) {
                Label(
                    VoiceRecordingPresentation.formatRecordedAt(ms: item.recordedAt, fallback: item.createdAt),
                    systemImage: "calendar"
                )
                .font(.caption.monospacedDigit())
                .foregroundStyle(VoiceRecordingPalette.mutedInk)

                Label(
                    VoiceRecordingPresentation.formatDuration(ms: item.durationMs),
                    systemImage: "clock"
                )
                .font(.caption.monospacedDigit())
                .foregroundStyle(VoiceRecordingPalette.mutedInk)
            }

            if let excerpt = item.excerpt?.trimmed, !excerpt.isEmpty {
                Text(excerpt)
                    .font(.footnote)
                    .foregroundStyle(VoiceRecordingPalette.secondaryInk)
                    .lineLimit(2)
                    .lineSpacing(3)
                    .multilineTextAlignment(.leading)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(VoiceRecordingPalette.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(VoiceRecordingPalette.cardBorder, lineWidth: 0.9)
        )
        .contentShape(Rectangle())
    }

    private func load() async {
        guard !loading else { return }
        guard space.network.isOnline else {
            errorMessage = "当前离线，联网后可查阅云端录音纪要"
            return
        }
        loading = true
        errorMessage = nil
        defer { loading = false }
        do {
            recordings = try await space.api.voiceRecordings()
            loaded = true
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

// MARK: - 3. Voice Recording Detail (Meta + AI Summary & Action-to-Todo + Transcript Copy)

struct VoiceRecordingDetailView: View {
    let recordingId: String
    let summary: VoiceRecordingSummary?

    @EnvironmentObject private var space: Workspace
    @State private var detail: VoiceRecordingDetail?
    @State private var loading = false
    @State private var errorMessage: String?
    @State private var toast: String?
    @State private var convertingActionID: String?
    @State private var convertedActionIDs: Set<String> = []
    @State private var copiedTranscript = false

    private var displayTitle: String {
        detail?.title ?? summary?.title ?? "录音纪要"
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                if let errorMessage {
                    LoadProblem(message: errorMessage) {
                        await load()
                    }
                }

                metaHeaderCard

                if let detail {
                    if let analysis = detail.parsedAnalysis {
                        aiSummaryCard(detail: detail, analysis: analysis)
                    } else {
                        noAnalysisCard
                    }

                    transcriptCard(detail: detail)
                } else if loading {
                    VStack(spacing: 10) {
                        ProgressView()
                        Text("正在读取录音详情…")
                            .font(.subheadline)
                            .foregroundStyle(VoiceRecordingPalette.mutedInk)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 48)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 14)
        }
        .background(VoiceRecordingPalette.background)
        .navigationTitle("纪要详情")
        .navigationBarTitleDisplayMode(.inline)
        .preferredColorScheme(.light)
        .overlay(alignment: .top) {
            if let toast {
                HStack(spacing: 6) {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(VoiceRecordingPalette.greenText)
                    Text(toast)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(VoiceRecordingPalette.greenText)
                        .lineLimit(1)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(VoiceRecordingPalette.greenFill, in: Capsule())
                .overlay(Capsule().strokeBorder(VoiceRecordingPalette.greenBorder, lineWidth: 1))
                .shadow(color: .black.opacity(0.08), radius: 10, y: 4)
                .padding(.top, 8)
                .allowsHitTesting(false)
                .accessibilityIdentifier("voiceRecordingToast")
            }
        }
        .animation(.easeOut(duration: 0.2), value: toast)
        .refreshable {
            await load()
        }
        .task {
            if detail == nil {
                await load()
            }
        }
        .task(id: toast) {
            guard toast != nil else { return }
            try? await Task.sleep(for: .seconds(2.2))
            toast = nil
        }
    }

    private var metaHeaderCard: some View {
        let recordedAtMs = detail?.recordedAt ?? summary?.recordedAt ?? 0
        let durationMs = detail?.durationMs ?? summary?.durationMs ?? 0
        let createdAt = detail?.createdAt ?? summary?.createdAt
        let source = detail?.source ?? summary?.source

        return VStack(alignment: .leading, spacing: 10) {
            Text(displayTitle)
                .font(.headline)
                .foregroundStyle(VoiceRecordingPalette.ink)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("voiceRecordingDetailTitle")

            HStack(spacing: 8) {
                Label(
                    VoiceRecordingPresentation.formatRecordedAt(ms: recordedAtMs, fallback: createdAt),
                    systemImage: "calendar"
                )
                .font(.caption.monospacedDigit())
                .foregroundStyle(VoiceRecordingPalette.mutedInk)

                Text("·")
                    .font(.caption)
                    .foregroundStyle(VoiceRecordingPalette.mutedInk)

                Label(
                    VoiceRecordingPresentation.formatDuration(ms: durationMs),
                    systemImage: "clock"
                )
                .font(.caption.monospacedDigit())
                .foregroundStyle(VoiceRecordingPalette.mutedInk)

                Spacer(minLength: 4)

                Text(VoiceRecordingPresentation.sourceLabel(source))
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(VoiceRecordingPalette.mutedInk)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(VoiceRecordingPalette.chipFill, in: Capsule())
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(VoiceRecordingPalette.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(VoiceRecordingPalette.cardBorder, lineWidth: 0.9)
        )
    }

    private func aiSummaryCard(detail: VoiceRecordingDetail, analysis: VoiceRecordingAnalysis) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 6) {
                Image(systemName: "sparkles")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(VoiceRecordingPalette.brand)
                Text("AI 总结")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(VoiceRecordingPalette.ink)
                Spacer()
                Text(analysis.category)
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(VoiceRecordingPalette.brand)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(VoiceRecordingPalette.brandSoft, in: Capsule())
                    .overlay(Capsule().strokeBorder(VoiceRecordingPalette.brandBorder, lineWidth: 0.7))
            }

            if !analysis.summary.isEmpty {
                Text(analysis.summary)
                    .font(.subheadline)
                    .foregroundStyle(VoiceRecordingPalette.ink)
                    .lineSpacing(4)
                    .padding(11)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(VoiceRecordingPalette.paperFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(VoiceRecordingPalette.cardBorder, lineWidth: 0.75)
                    )
            }

            if !analysis.keypoints.isEmpty {
                VStack(alignment: .leading, spacing: 7) {
                    Text("核心要点")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(VoiceRecordingPalette.mutedInk)
                    ForEach(analysis.keypoints) { point in
                        HStack(alignment: .top, spacing: 7) {
                            Circle()
                                .fill(VoiceRecordingPalette.brand)
                                .frame(width: 5, height: 5)
                                .padding(.top, 7)
                            Text(point.text)
                                .font(.footnote)
                                .foregroundStyle(VoiceRecordingPalette.secondaryInk)
                                .lineSpacing(3.5)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
            }

            if !analysis.actions.isEmpty {
                Divider()
                    .overlay(VoiceRecordingPalette.divider)

                VStack(alignment: .leading, spacing: 9) {
                    HStack {
                        Text("行动项")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(VoiceRecordingPalette.mutedInk)
                        Spacer()
                        Text("\(analysis.actions.count) 项")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(VoiceRecordingPalette.mutedInk)
                    }

                    ForEach(analysis.actions) { action in
                        actionItemRow(detail: detail, action: action)
                    }
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(VoiceRecordingPalette.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(VoiceRecordingPalette.cardBorder, lineWidth: 0.9)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("voiceRecordingSummaryCard")
    }

    private func actionItemRow(detail: VoiceRecordingDetail, action: VoiceRecordingActionItem) -> some View {
        let converted = action.isAlreadyConverted || convertedActionIDs.contains(action.id)
        let busy = convertingActionID == action.id

        return HStack(alignment: .center, spacing: 10) {
            Image(systemName: converted ? "checkmark.circle.fill" : "circle")
                .font(.subheadline)
                .foregroundStyle(converted ? VoiceRecordingPalette.greenText : VoiceRecordingPalette.mutedInk)

            Text(action.text)
                .font(.footnote.weight(.medium))
                .foregroundStyle(VoiceRecordingPalette.ink)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)

            if converted {
                HStack(spacing: 4) {
                    Image(systemName: "checkmark")
                        .font(.caption2.weight(.bold))
                    Text("已转待办")
                        .font(.caption.weight(.semibold))
                        .lineLimit(1)
                }
                .foregroundStyle(VoiceRecordingPalette.greenText)
                .padding(.horizontal, 10)
                .frame(minHeight: 32)
                .background(VoiceRecordingPalette.greenFill, in: Capsule())
                .overlay(Capsule().strokeBorder(VoiceRecordingPalette.greenBorder, lineWidth: 0.9))
                .accessibilityLabel("已转待办")
                .accessibilityIdentifier("voiceActionToTodo-\(action.id)")
            } else {
                Button {
                    Task { await convertActionToTodo(detail: detail, action: action) }
                } label: {
                    HStack(spacing: 4) {
                        if busy {
                            ProgressView().controlSize(.mini)
                        } else {
                            Image(systemName: "checklist")
                                .font(.caption2.weight(.semibold))
                        }
                        Text("转待办")
                            .font(.caption.weight(.semibold))
                            .lineLimit(1)
                    }
                    .foregroundStyle(VoiceRecordingPalette.brand)
                    .padding(.horizontal, 10)
                    .frame(minHeight: 32)
                    .background(VoiceRecordingPalette.brandSoft, in: Capsule())
                    .overlay(Capsule().strokeBorder(VoiceRecordingPalette.brandBorder, lineWidth: 0.8))
                }
                .buttonStyle(.plain)
                .disabled(convertingActionID != nil)
                .accessibilityIdentifier("voiceActionToTodo-\(action.id)")
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(VoiceRecordingPalette.paperFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(VoiceRecordingPalette.divider, lineWidth: 0.75)
        )
    }

    private var noAnalysisCard: some View {
        HStack(spacing: 10) {
            Image(systemName: "sparkles")
                .font(.subheadline)
                .foregroundStyle(VoiceRecordingPalette.mutedInk)
            Text("该条录音暂未生成 AI 总结，可在 Mac 或网页端一键提炼。")
                .font(.footnote)
                .foregroundStyle(VoiceRecordingPalette.mutedInk)
            Spacer(minLength: 0)
        }
        .padding(14)
        .background(VoiceRecordingPalette.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(VoiceRecordingPalette.cardBorder, lineWidth: 0.9)
        )
    }

    private func transcriptCard(detail: VoiceRecordingDetail) -> some View {
        let text = detail.transcriptText?.trimmed ?? ""

        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Label("转写原文", systemImage: "doc.plaintext")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(VoiceRecordingPalette.ink)

                if !text.isEmpty {
                    Text("\(text.count) 字")
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(VoiceRecordingPalette.mutedInk)
                }

                Spacer(minLength: 4)

                Button {
                    guard !text.isEmpty else { return }
                    UIPasteboard.general.string = text
                    copiedTranscript = true
                    toast = "已复制转写原文"
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: copiedTranscript ? "checkmark" : "doc.on.doc")
                            .font(.caption2.weight(.semibold))
                        Text(copiedTranscript ? "已复制" : "复制原文")
                            .font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(copiedTranscript ? VoiceRecordingPalette.greenText : VoiceRecordingPalette.brand)
                    .padding(.horizontal, 10)
                    .frame(minHeight: 32)
                    .background(
                        copiedTranscript ? VoiceRecordingPalette.greenFill : VoiceRecordingPalette.brandSoft,
                        in: Capsule()
                    )
                    .overlay(
                        Capsule().strokeBorder(
                            copiedTranscript ? VoiceRecordingPalette.greenBorder : VoiceRecordingPalette.brandBorder,
                            lineWidth: 0.8
                        )
                    )
                }
                .buttonStyle(.plain)
                .disabled(text.isEmpty)
                .accessibilityIdentifier("voiceCopyTranscript")
            }

            Divider()
                .overlay(VoiceRecordingPalette.divider)

            if text.isEmpty {
                Text("暂无转写原文")
                    .font(.subheadline)
                    .foregroundStyle(VoiceRecordingPalette.mutedInk)
                    .padding(.vertical, 8)
            } else {
                Text(verbatim: text)
                    .font(.subheadline)
                    .foregroundStyle(VoiceRecordingPalette.secondaryInk)
                    .lineSpacing(5)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("voiceTranscriptBody")
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(VoiceRecordingPalette.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(VoiceRecordingPalette.cardBorder, lineWidth: 0.9)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("voiceRecordingTranscriptCard")
    }

    private func load() async {
        guard !loading else { return }
        guard space.network.isOnline else {
            errorMessage = "当前离线，联网后可查看录音纪要详情"
            return
        }
        loading = true
        errorMessage = nil
        defer { loading = false }
        do {
            detail = try await space.api.voiceRecordingDetail(id: recordingId)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func convertActionToTodo(detail: VoiceRecordingDetail, action: VoiceRecordingActionItem) async {
        guard convertingActionID == nil else { return }
        convertingActionID = action.id
        errorMessage = nil
        defer { convertingActionID = nil }
        do {
            let draft = VoiceRecordingPresentation.buildTodoDraft(recording: detail, action: action)
            let synced = try await space.saveTodoLocalFirst(draft)
            convertedActionIDs.insert(action.id)
            toast = synced ? "已转入待办收集箱" : "已存本机待办，联网后自动同步"
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
