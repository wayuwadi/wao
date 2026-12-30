import Foundation

// MARK: - Voice Recordings (GET /api/voice-recordings, GET /api/voice-recordings/{id})

struct VoiceRecordingSummary: Codable, Equatable, Identifiable {
    let id: String
    let folderId: String?
    let source: String?
    let externalVoiceId: String?
    let externalVersion: Int
    let title: String
    let recordedAt: Int64
    let durationMs: Int64
    let excerpt: String?
    let hasRawHtml: Bool
    let hasAnalysis: Bool
    let userEdited: Bool
    let waoTemplateId: String?
    let archivedDocId: String?
    let createdAt: String?
    let updatedAt: String?

    init(
        id: String,
        folderId: String? = nil,
        source: String? = nil,
        externalVoiceId: String? = nil,
        externalVersion: Int = 1,
        title: String,
        recordedAt: Int64 = 0,
        durationMs: Int64 = 0,
        excerpt: String? = nil,
        hasRawHtml: Bool = false,
        hasAnalysis: Bool = false,
        userEdited: Bool = false,
        waoTemplateId: String? = nil,
        archivedDocId: String? = nil,
        createdAt: String? = nil,
        updatedAt: String? = nil
    ) {
        self.id = id
        self.folderId = folderId
        self.source = source
        self.externalVoiceId = externalVoiceId
        self.externalVersion = externalVersion
        self.title = title
        self.recordedAt = max(0, recordedAt)
        self.durationMs = max(0, durationMs)
        self.excerpt = excerpt
        self.hasRawHtml = hasRawHtml
        self.hasAnalysis = hasAnalysis
        self.userEdited = userEdited
        self.waoTemplateId = waoTemplateId
        self.archivedDocId = archivedDocId
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        folderId = try c.decodeIfPresent(String.self, forKey: .folderId)
        source = try c.decodeIfPresent(String.self, forKey: .source)
        externalVoiceId = try c.decodeIfPresent(String.self, forKey: .externalVoiceId)
        externalVersion = (try? c.decodeIfPresent(Int.self, forKey: .externalVersion)) ?? 1
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? "未命名录音纪要"
        recordedAt = max(0, VoiceRecordingDecoding.decodeInt64(c, forKey: .recordedAt) ?? 0)
        durationMs = max(0, VoiceRecordingDecoding.decodeInt64(c, forKey: .durationMs) ?? 0)
        excerpt = try c.decodeIfPresent(String.self, forKey: .excerpt)
        hasRawHtml = (try? c.decodeIfPresent(Bool.self, forKey: .hasRawHtml)) ?? false
        hasAnalysis = (try? c.decodeIfPresent(Bool.self, forKey: .hasAnalysis)) ?? false
        userEdited = (try? c.decodeIfPresent(Bool.self, forKey: .userEdited)) ?? false
        waoTemplateId = try c.decodeIfPresent(String.self, forKey: .waoTemplateId)
        archivedDocId = try c.decodeIfPresent(String.self, forKey: .archivedDocId)
        createdAt = try c.decodeIfPresent(String.self, forKey: .createdAt)
        updatedAt = try c.decodeIfPresent(String.self, forKey: .updatedAt)
    }
}

struct VoiceRecordingDetail: Codable, Equatable, Identifiable {
    let id: String
    let folderId: String?
    let source: String?
    let externalVoiceId: String?
    let externalVersion: Int
    let title: String
    let recordedAt: Int64
    let durationMs: Int64
    let transcriptText: String?
    let rawHtml: String?
    let shareToken: String?
    let editableMarkdown: String?
    let userEdited: Bool
    let waoAnalysisJson: String?
    let waoTemplateId: String?
    let archivedDocId: String?
    let createdAt: String?
    let updatedAt: String?

    init(
        id: String,
        folderId: String? = nil,
        source: String? = nil,
        externalVoiceId: String? = nil,
        externalVersion: Int = 1,
        title: String,
        recordedAt: Int64 = 0,
        durationMs: Int64 = 0,
        transcriptText: String? = nil,
        rawHtml: String? = nil,
        shareToken: String? = nil,
        editableMarkdown: String? = nil,
        userEdited: Bool = false,
        waoAnalysisJson: String? = nil,
        waoTemplateId: String? = nil,
        archivedDocId: String? = nil,
        createdAt: String? = nil,
        updatedAt: String? = nil
    ) {
        self.id = id
        self.folderId = folderId
        self.source = source
        self.externalVoiceId = externalVoiceId
        self.externalVersion = externalVersion
        self.title = title
        self.recordedAt = max(0, recordedAt)
        self.durationMs = max(0, durationMs)
        self.transcriptText = transcriptText
        self.rawHtml = rawHtml
        self.shareToken = shareToken
        self.editableMarkdown = editableMarkdown
        self.userEdited = userEdited
        self.waoAnalysisJson = waoAnalysisJson
        self.waoTemplateId = waoTemplateId
        self.archivedDocId = archivedDocId
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        folderId = try c.decodeIfPresent(String.self, forKey: .folderId)
        source = try c.decodeIfPresent(String.self, forKey: .source)
        externalVoiceId = try c.decodeIfPresent(String.self, forKey: .externalVoiceId)
        externalVersion = (try? c.decodeIfPresent(Int.self, forKey: .externalVersion)) ?? 1
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? "未命名录音纪要"
        recordedAt = max(0, VoiceRecordingDecoding.decodeInt64(c, forKey: .recordedAt) ?? 0)
        durationMs = max(0, VoiceRecordingDecoding.decodeInt64(c, forKey: .durationMs) ?? 0)
        transcriptText = try c.decodeIfPresent(String.self, forKey: .transcriptText)
        rawHtml = try c.decodeIfPresent(String.self, forKey: .rawHtml)
        shareToken = try c.decodeIfPresent(String.self, forKey: .shareToken)
        editableMarkdown = try c.decodeIfPresent(String.self, forKey: .editableMarkdown)
        userEdited = (try? c.decodeIfPresent(Bool.self, forKey: .userEdited)) ?? false
        waoAnalysisJson = try c.decodeIfPresent(String.self, forKey: .waoAnalysisJson)
        waoTemplateId = try c.decodeIfPresent(String.self, forKey: .waoTemplateId)
        archivedDocId = try c.decodeIfPresent(String.self, forKey: .archivedDocId)
        createdAt = try c.decodeIfPresent(String.self, forKey: .createdAt)
        updatedAt = try c.decodeIfPresent(String.self, forKey: .updatedAt)
    }

    var parsedAnalysis: VoiceRecordingAnalysis? {
        VoiceRecordingPresentation.parseAnalysis(from: waoAnalysisJson)
    }
}

// MARK: - AI Analysis JSON Schema (Aligned with VoiceRecordingService.java)

struct VoiceRecordingKeypoint: Codable, Equatable, Identifiable {
    let id: String
    let text: String

    init(id: String, text: String) {
        self.id = id
        self.text = text
    }

    init(from decoder: Decoder) throws {
        if let raw = try? decoder.singleValueContainer().decode(String.self) {
            self.id = raw
            self.text = raw
            return
        }
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
        self.id = try c.decodeIfPresent(String.self, forKey: .id) ?? text
        self.text = text
    }
}

struct VoiceRecordingStep: Codable, Equatable, Identifiable {
    let id: String
    let label: String
    let detail: String

    init(id: String, label: String, detail: String) {
        self.id = id
        self.label = label
        self.detail = detail
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let label = try c.decodeIfPresent(String.self, forKey: .label) ?? ""
        self.id = try c.decodeIfPresent(String.self, forKey: .id) ?? label
        self.label = label
        self.detail = try c.decodeIfPresent(String.self, forKey: .detail) ?? ""
    }
}

struct VoiceRecordingActionItem: Codable, Equatable, Identifiable {
    let id: String
    let text: String
    let done: Bool
    let todoTaskId: String?

    init(id: String, text: String, done: Bool = false, todoTaskId: String? = nil) {
        self.id = id
        self.text = text
        self.done = done
        self.todoTaskId = todoTaskId
    }

    init(from decoder: Decoder) throws {
        if let raw = try? decoder.singleValueContainer().decode(String.self) {
            self.id = raw
            self.text = raw
            self.done = false
            self.todoTaskId = nil
            return
        }
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
        self.id = try c.decodeIfPresent(String.self, forKey: .id) ?? text
        self.text = text
        self.done = (try? c.decodeIfPresent(Bool.self, forKey: .done)) ?? false
        self.todoTaskId = try c.decodeIfPresent(String.self, forKey: .todoTaskId)
    }

    var isAlreadyConverted: Bool {
        if let todoTaskId, !todoTaskId.trimmed.isEmpty {
            return true
        }
        return false
    }
}

struct VoiceRecordingAnalysisSection: Codable, Equatable, Identifiable {
    let id: String
    let type: String
    let title: String
    let items: [VoiceRecordingKeypoint]
    let steps: [VoiceRecordingStep]
    let actions: [VoiceRecordingActionItem]

    init(
        id: String,
        type: String,
        title: String,
        items: [VoiceRecordingKeypoint] = [],
        steps: [VoiceRecordingStep] = [],
        actions: [VoiceRecordingActionItem] = []
    ) {
        self.id = id
        self.type = type
        self.title = title
        self.items = items
        self.steps = steps
        self.actions = actions
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let type = (try c.decodeIfPresent(String.self, forKey: .type) ?? "").trimmed.lowercased()
        let title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        self.id = try c.decodeIfPresent(String.self, forKey: .id) ?? "\(type)-\(title)"
        self.type = type
        self.title = title
        self.items = (try? c.decodeIfPresent([VoiceRecordingKeypoint].self, forKey: .items)) ?? []
        self.steps = (try? c.decodeIfPresent([VoiceRecordingStep].self, forKey: .steps)) ?? []
        self.actions = (try? c.decodeIfPresent([VoiceRecordingActionItem].self, forKey: .actions)) ?? []
    }
}

struct VoiceRecordingAnalysis: Codable, Equatable {
    let category: String
    let summary: String
    let sections: [VoiceRecordingAnalysisSection]

    init(category: String = "AI 总结", summary: String = "", sections: [VoiceRecordingAnalysisSection] = []) {
        self.category = category
        self.summary = summary
        self.sections = sections
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let rawCat = (try c.decodeIfPresent(String.self, forKey: .category) ?? "").trimmed
        category = rawCat.isEmpty ? "AI 总结" : rawCat
        summary = (try c.decodeIfPresent(String.self, forKey: .summary) ?? "").trimmed
        sections = (try? c.decodeIfPresent([VoiceRecordingAnalysisSection].self, forKey: .sections)) ?? []
    }

    var keypoints: [VoiceRecordingKeypoint] {
        sections.filter { $0.type == "keypoints" }.flatMap(\.items)
    }

    var steps: [VoiceRecordingStep] {
        sections.filter { $0.type == "steps" }.flatMap(\.steps)
    }

    var actions: [VoiceRecordingActionItem] {
        sections.filter { $0.type == "actions" }.flatMap(\.actions)
    }
}

// MARK: - Defensive Decoding

private enum VoiceRecordingDecoding {
    static func decodeInt64<K: CodingKey>(_ container: KeyedDecodingContainer<K>, forKey key: K) -> Int64? {
        if let v = try? container.decodeIfPresent(Int64.self, forKey: key) { return v }
        if let v = try? container.decodeIfPresent(Double.self, forKey: key), v.isFinite { return Int64(v.rounded()) }
        if let raw = try? container.decodeIfPresent(String.self, forKey: key), let v = Int64(raw.trimmed) { return v }
        return nil
    }
}

// MARK: - Presentation & Todo Mapping

enum VoiceRecordingPresentation {
    static func parseAnalysis(from rawJson: String?) -> VoiceRecordingAnalysis? {
        guard let raw = rawJson?.trimmed, !raw.isEmpty,
              let data = raw.data(using: .utf8) else {
            return nil
        }
        guard let parsed = try? JSONDecoder().decode(VoiceRecordingAnalysis.self, from: data) else {
            return nil
        }
        if parsed.summary.isEmpty && parsed.sections.isEmpty {
            return nil
        }
        return parsed
    }

    static func formatDuration(ms: Int64) -> String {
        let totalSec = max(0, Int(ms / 1000))
        if totalSec == 0 { return "不到 1 秒" }
        if totalSec < 60 { return "\(totalSec) 秒" }
        let hours = totalSec / 3600
        let minutes = (totalSec % 3600) / 60
        let seconds = totalSec % 60
        if hours > 0 {
            return String(format: "%d 小时 %02d 分", hours, minutes)
        }
        if seconds == 0 {
            return "\(minutes) 分钟"
        }
        return "\(minutes) 分 \(seconds) 秒"
    }

    static func formatRecordedAt(ms: Int64, fallback: String? = nil, timeZone: TimeZone = .current) -> String {
        if ms > 0 {
            let seconds = ms > 1_000_000_000_000 ? Double(ms) / 1000.0 : Double(ms)
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.timeZone = timeZone
            formatter.dateFormat = "yyyy-MM-dd HH:mm"
            return formatter.string(from: Date(timeIntervalSince1970: seconds))
        }
        if let fallback = fallback?.trimmed, !fallback.isEmpty {
            let normalized = fallback.replacingOccurrences(of: "T", with: " ")
            return String(normalized.prefix(16))
        }
        return "时间未知"
    }

    static func sourceLabel(_ source: String?) -> String {
        switch (source ?? "").trimmed.lowercased() {
        case "mac_sync", "mac", "client":
            return "Mac 同步"
        case "wetype", "voice_input":
            return "语音输入"
        case "web":
            return "网页端"
        default:
            return "录音纪要"
        }
    }

    static func buildTodoDraft(
        recording: VoiceRecordingDetail,
        action: VoiceRecordingActionItem
    ) -> TodoDraft {
        let cleanAction = action.text.trimmed
        let recordingTitle = recording.title.trimmed.isEmpty ? "录音纪要" : recording.title.trimmed
        var draft = TodoDraft(due: "")
        draft.title = cleanAction.isEmpty ? "跟进：\(recordingTitle)" : cleanAction
        var details: [String] = ["来源录音：《\(recordingTitle)》"]
        let recorded = formatRecordedAt(ms: recording.recordedAt, fallback: recording.createdAt)
        let duration = formatDuration(ms: recording.durationMs)
        details.append("录制时间：\(recorded)（时长 \(duration)）")
        if let summary = recording.parsedAnalysis?.summary, !summary.isEmpty {
            details.append("AI 摘要：\(summary)")
        }
        draft.desc = details.joined(separator: "\n")
        return draft
    }
}
