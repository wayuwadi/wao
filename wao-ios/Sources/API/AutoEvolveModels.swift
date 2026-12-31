import Foundation

// MARK: - Frozen Contract Models (auto-evolve-v2-concurrency, backward compatible with v1)

enum AutoEvolveLaneMode: String, Codable, Equatable, CaseIterable, Identifiable, Sendable {
    case auto = "auto"
    case custom = "custom"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .auto: return "智能分轨"
        case .custom: return "自选方向"
        }
    }

    init(rawOrDefault raw: String?) {
        let normalized = (raw ?? "").trimmed.lowercased()
        self = AutoEvolveLaneMode(rawValue: normalized) ?? .auto
    }
}

enum AutoEvolveConcurrencyOption: Int, Codable, Equatable, CaseIterable, Identifiable, Sendable {
    case single = 1
    case dual = 2
    case quad = 4
    case hexa = 6

    var id: Int { rawValue }

    var label: String {
        switch self {
        case .single: return "1 线程"
        case .dual: return "2 线程"
        case .quad: return "4 线程"
        case .hexa: return "6 线程"
        }
    }
}

struct AutoEvolveLaneDefinition: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let label: String
    let exclusivePaths: [String]
}

enum AutoEvolveLaneStatus: String, Codable, Equatable, CaseIterable, Sendable {
    case queued = "QUEUED"
    case running = "RUNNING"
    case stopping = "STOPPING"
    case stopped = "STOPPED"
    case completed = "COMPLETED"
    case failed = "FAILED"

    var isActive: Bool {
        self == .queued || self == .running || self == .stopping
    }

    var isTerminal: Bool {
        self == .stopped || self == .completed || self == .failed
    }

    var label: String {
        switch self {
        case .queued: return "排队中"
        case .running: return "运行中"
        case .stopping: return "停止中"
        case .stopped: return "已停止"
        case .completed: return "已完成"
        case .failed: return "异常"
        }
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = (try? container.decode(String.self))?.trimmed.uppercased() ?? "QUEUED"
        self = AutoEvolveLaneStatus(rawValue: raw) ?? .queued
    }
}

struct AutoEvolveLaneStateDto: Codable, Equatable, Identifiable, Sendable {
    let lane: String
    let label: String
    let exclusivePaths: [String]
    let status: AutoEvolveLaneStatus
    let currentTask: String?
    let mergedPrCount: Int
    let updatedAt: String?

    var id: String { lane }

    init(
        lane: String,
        label: String? = nil,
        exclusivePaths: [String]? = nil,
        status: AutoEvolveLaneStatus,
        currentTask: String? = nil,
        mergedPrCount: Int = 0,
        updatedAt: String? = nil
    ) {
        let definition = AutoEvolvePresentation.laneDefinition(for: lane)
        self.lane = lane
        self.label = label ?? definition?.label ?? lane
        self.exclusivePaths = exclusivePaths ?? definition?.exclusivePaths ?? []
        self.status = status
        self.currentTask = currentTask
        self.mergedPrCount = max(0, mergedPrCount)
        self.updatedAt = updatedAt
    }

    enum CodingKeys: String, CodingKey {
        case lane, label, exclusivePaths, status, currentTask, mergedPrCount, updatedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let decodedLane = (try? c.decode(String.self, forKey: .lane))?.trimmed ?? ""
        let definition = AutoEvolvePresentation.laneDefinition(for: decodedLane)
        lane = decodedLane
        let rawLabel = try? c.decodeIfPresent(String.self, forKey: .label)?.trimmed
        label = (rawLabel?.isEmpty == false ? rawLabel! : nil) ?? definition?.label ?? decodedLane
        exclusivePaths = (try? c.decodeIfPresent([String].self, forKey: .exclusivePaths))
            ?? definition?.exclusivePaths
            ?? []
        status = (try? c.decode(AutoEvolveLaneStatus.self, forKey: .status)) ?? .queued
        currentTask = try? c.decodeIfPresent(String.self, forKey: .currentTask)
        mergedPrCount = max(0, (try? c.decode(Int.self, forKey: .mergedPrCount)) ?? 0)
        updatedAt = try? c.decodeIfPresent(String.self, forKey: .updatedAt)
    }
}

typealias AutoEvolveLaneState = AutoEvolveLaneStateDto

enum AutoEvolveStatus: String, Codable, Equatable, CaseIterable, Sendable {
    case running = "RUNNING"
    case stopping = "STOPPING"
    case stopped = "STOPPED"
    case completed = "COMPLETED"
    case failed = "FAILED"

    var isActive: Bool {
        self == .running || self == .stopping
    }

    var isTerminal: Bool {
        self == .stopped || self == .completed || self == .failed
    }

    var label: String {
        switch self {
        case .running: return "运行中"
        case .stopping: return "停止中"
        case .stopped: return "已停止"
        case .completed: return "已完成"
        case .failed: return "异常中止"
        }
    }
}

enum AutoEvolveScope: String, Codable, Equatable, CaseIterable, Identifiable, Sendable {
    case all
    case pc
    case ios
    case polish

    var id: String { rawValue }

    var label: String {
        switch self {
        case .all: return "WAO 全端（PC + iOS）"
        case .pc: return "仅 PC"
        case .ios: return "仅 iOS"
        case .polish: return "体验抛光与 Bug 清零"
        }
    }

    var shortLabel: String {
        switch self {
        case .all: return "全端"
        case .pc: return "仅 PC"
        case .ios: return "仅 iOS"
        case .polish: return "体验抛光"
        }
    }

    var minimalLabel: String {
        switch self {
        case .all: return "全端"
        case .pc: return "仅 Web"
        case .ios: return "仅 iOS"
        case .polish: return "体验抛光"
        }
    }

    var hint: String {
        switch self {
        case .all: return "全仓库个人域协同演进"
        case .pc: return "服务端 / Web / Mac 桌面端"
        case .ios: return "浅色锁定与 5 Tab 护栏内"
        case .polish: return "聚焦视觉留档与测试债"
        }
    }
}

enum AutoEvolveDurationPreset: String, Codable, CaseIterable, Identifiable, Equatable, Sendable {
    case m60 = "60"
    case m120 = "120"
    case m240 = "240"
    case midnight = "midnight"
    case custom = "custom"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .m60: return "1 小时"
        case .m120: return "2 小时"
        case .m240: return "4 小时"
        case .midnight: return "今晚 24:00"
        case .custom: return "自定义"
        }
    }

    var fixedMinutes: Int? {
        switch self {
        case .m60: return 60
        case .m120: return 120
        case .m240: return 240
        case .midnight, .custom: return nil
        }
    }
}

struct AutoEvolveQuotaHint: Codable, Equatable, Sendable {
    let agyWeeklyRemainPct: Int?
    let agyFiveHourRemainPct: Int?
    let codexRemainPct: Int?

    static let empty = AutoEvolveQuotaHint(
        agyWeeklyRemainPct: nil,
        agyFiveHourRemainPct: nil,
        codexRemainPct: nil
    )

    init(
        agyWeeklyRemainPct: Int? = nil,
        agyFiveHourRemainPct: Int? = nil,
        codexRemainPct: Int? = nil
    ) {
        self.agyWeeklyRemainPct = agyWeeklyRemainPct
        self.agyFiveHourRemainPct = agyFiveHourRemainPct
        self.codexRemainPct = codexRemainPct
    }

    var hasAnyValue: Bool {
        agyWeeklyRemainPct != nil || agyFiveHourRemainPct != nil || codexRemainPct != nil
    }
}

struct AutoEvolveDeliveredPr: Codable, Equatable, Identifiable, Sendable {
    let number: Int
    let title: String
    let url: String
    let sha: String

    var id: Int { number }

    var shortSha: String {
        String(sha.prefix(7))
    }

    init(number: Int, title: String, url: String = "", sha: String = "") {
        self.number = number
        self.title = title
        self.url = url
        self.sha = sha
    }

    enum CodingKeys: String, CodingKey {
        case number, title, url, sha
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        number = try c.decode(Int.self, forKey: .number)
        title = (try? c.decode(String.self, forKey: .title)) ?? "PR #\(number)"
        url = (try? c.decode(String.self, forKey: .url)) ?? ""
        sha = (try? c.decode(String.self, forKey: .sha)) ?? ""
    }
}

struct AutoEvolveEvent: Codable, Equatable, Identifiable, Sendable {
    let at: String
    let stage: String
    let summary: String

    var id: String { "\(at)|\(stage)|\(summary)" }

    init(at: String, stage: String, summary: String) {
        self.at = at
        self.stage = stage
        self.summary = summary
    }
}

struct AutoEvolveRun: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let ownerMemberId: String
    let status: AutoEvolveStatus
    let scope: AutoEvolveScope
    let focusPrompt: String?
    let autoDecide: Bool
    let stopAt: String
    let maxRounds: Int
    let currentRound: Int
    let minQuotaPct: Int
    let dispatchId: String?
    let stopReason: String?
    let deliveredPrs: [AutoEvolveDeliveredPr]
    let events: [AutoEvolveEvent]
    let summaryMarkdown: String?
    let startedAt: String
    let endedAt: String?
    let updatedAt: String
    let orcaOnline: Bool
    let notice: String?
    let maxConcurrency: Int
    let laneMode: String
    let lanes: [String]
    let laneStates: [AutoEvolveLaneStateDto]

    var resolvedLaneMode: AutoEvolveLaneMode {
        AutoEvolveLaneMode(rawOrDefault: laneMode)
    }

    var effectiveConcurrencyCount: Int {
        AutoEvolvePresentation.effectiveConcurrency(
            requested: maxConcurrency,
            laneMode: laneMode,
            selectedLanes: lanes
        )
    }

    init(
        id: String,
        ownerMemberId: String,
        status: AutoEvolveStatus,
        scope: AutoEvolveScope,
        focusPrompt: String? = nil,
        autoDecide: Bool = true,
        stopAt: String,
        maxRounds: Int,
        currentRound: Int,
        minQuotaPct: Int,
        dispatchId: String? = nil,
        stopReason: String? = nil,
        deliveredPrs: [AutoEvolveDeliveredPr] = [],
        events: [AutoEvolveEvent] = [],
        summaryMarkdown: String? = nil,
        startedAt: String,
        endedAt: String? = nil,
        updatedAt: String,
        orcaOnline: Bool = true,
        notice: String? = nil,
        maxConcurrency: Int = AutoEvolvePresentation.defaultMaxConcurrency,
        laneMode: String = AutoEvolveLaneMode.auto.rawValue,
        lanes: [String] = [],
        laneStates: [AutoEvolveLaneStateDto] = []
    ) {
        self.id = id
        self.ownerMemberId = ownerMemberId
        self.status = status
        self.scope = scope
        self.focusPrompt = focusPrompt
        self.autoDecide = autoDecide
        self.stopAt = stopAt
        self.maxRounds = maxRounds
        self.currentRound = currentRound
        self.minQuotaPct = minQuotaPct
        self.dispatchId = dispatchId
        self.stopReason = stopReason
        self.deliveredPrs = deliveredPrs
        self.events = events
        self.summaryMarkdown = summaryMarkdown
        self.startedAt = startedAt
        self.endedAt = endedAt
        self.updatedAt = updatedAt
        self.orcaOnline = orcaOnline
        self.notice = notice
        self.maxConcurrency = maxConcurrency
        self.laneMode = laneMode
        self.lanes = lanes
        self.laneStates = laneStates
    }

    enum CodingKeys: String, CodingKey {
        case id, ownerMemberId, status, scope, focusPrompt, autoDecide
        case stopAt, maxRounds, currentRound, minQuotaPct, dispatchId, stopReason
        case deliveredPrs, events, summaryMarkdown, startedAt, endedAt, updatedAt
        case orcaOnline, notice
        case maxConcurrency, laneMode, lanes, laneStates
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        ownerMemberId = (try? c.decode(String.self, forKey: .ownerMemberId)) ?? ""
        status = try c.decode(AutoEvolveStatus.self, forKey: .status)
        let rawScope = (try? c.decode(String.self, forKey: .scope))?.lowercased() ?? "all"
        scope = AutoEvolveScope(rawValue: rawScope) ?? .all
        focusPrompt = try? c.decodeIfPresent(String.self, forKey: .focusPrompt)
        autoDecide = (try? c.decode(Bool.self, forKey: .autoDecide)) ?? true
        stopAt = (try? c.decode(String.self, forKey: .stopAt)) ?? ""
        maxRounds = (try? c.decode(Int.self, forKey: .maxRounds)) ?? AutoEvolvePresentation.defaultMaxRounds
        currentRound = (try? c.decode(Int.self, forKey: .currentRound)) ?? 0
        minQuotaPct = (try? c.decode(Int.self, forKey: .minQuotaPct)) ?? AutoEvolvePresentation.defaultMinQuotaPct
        dispatchId = try? c.decodeIfPresent(String.self, forKey: .dispatchId)
        stopReason = try? c.decodeIfPresent(String.self, forKey: .stopReason)
        deliveredPrs = (try? c.decodeIfPresent([AutoEvolveDeliveredPr].self, forKey: .deliveredPrs)) ?? []
        events = (try? c.decodeIfPresent([AutoEvolveEvent].self, forKey: .events)) ?? []
        summaryMarkdown = try? c.decodeIfPresent(String.self, forKey: .summaryMarkdown)
        startedAt = (try? c.decode(String.self, forKey: .startedAt)) ?? ""
        endedAt = try? c.decodeIfPresent(String.self, forKey: .endedAt)
        updatedAt = (try? c.decode(String.self, forKey: .updatedAt)) ?? ""
        orcaOnline = (try? c.decode(Bool.self, forKey: .orcaOnline)) ?? false
        notice = try? c.decodeIfPresent(String.self, forKey: .notice)
        maxConcurrency = (try? c.decodeIfPresent(Int.self, forKey: .maxConcurrency))
            ?? AutoEvolvePresentation.defaultMaxConcurrency
        let rawLaneMode = (try? c.decodeIfPresent(String.self, forKey: .laneMode))?.trimmed.lowercased()
        laneMode = (rawLaneMode == AutoEvolveLaneMode.custom.rawValue)
            ? AutoEvolveLaneMode.custom.rawValue
            : AutoEvolveLaneMode.auto.rawValue
        lanes = (try? c.decodeIfPresent([String].self, forKey: .lanes)) ?? []
        laneStates = (try? c.decodeIfPresent([AutoEvolveLaneStateDto].self, forKey: .laneStates)) ?? []
    }
}

typealias AutoEvolveRunDto = AutoEvolveRun

struct AutoEvolveCurrentResponse: Codable, Equatable, Sendable {
    let active: AutoEvolveRun?
    let recent: [AutoEvolveRun]
    let quotaHint: AutoEvolveQuotaHint
    let orcaOnline: Bool

    init(
        active: AutoEvolveRun? = nil,
        recent: [AutoEvolveRun] = [],
        quotaHint: AutoEvolveQuotaHint = .empty,
        orcaOnline: Bool = false
    ) {
        self.active = active
        self.recent = recent
        self.quotaHint = quotaHint
        self.orcaOnline = orcaOnline
    }

    enum CodingKeys: String, CodingKey {
        case active, recent, quotaHint, orcaOnline
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        active = try? c.decodeIfPresent(AutoEvolveRun.self, forKey: .active)
        recent = (try? c.decodeIfPresent([AutoEvolveRun].self, forKey: .recent)) ?? []
        quotaHint = (try? c.decodeIfPresent(AutoEvolveQuotaHint.self, forKey: .quotaHint)) ?? .empty
        orcaOnline = (try? c.decode(Bool.self, forKey: .orcaOnline)) ?? false
    }
}

struct StartAutoEvolveRequest: Codable, Equatable, Sendable {
    let durationMinutes: Int?
    let stopAt: String?
    let maxRounds: Int
    let minQuotaPct: Int
    let scope: AutoEvolveScope
    let focusPrompt: String?
    let autoDecide: Bool
    let maxConcurrency: Int?
    let laneMode: String?
    let lanes: [String]?

    init(
        durationMinutes: Int? = nil,
        stopAt: String? = nil,
        maxRounds: Int = AutoEvolvePresentation.defaultMaxRounds,
        minQuotaPct: Int = AutoEvolvePresentation.defaultMinQuotaPct,
        scope: AutoEvolveScope = .all,
        focusPrompt: String? = nil,
        autoDecide: Bool = true,
        maxConcurrency: Int? = AutoEvolvePresentation.defaultMaxConcurrency,
        laneMode: String? = AutoEvolveLaneMode.auto.rawValue,
        lanes: [String]? = nil
    ) {
        self.durationMinutes = durationMinutes
        self.stopAt = stopAt
        self.maxRounds = maxRounds
        self.minQuotaPct = minQuotaPct
        self.scope = scope
        self.focusPrompt = focusPrompt
        self.autoDecide = autoDecide
        self.maxConcurrency = maxConcurrency
        self.laneMode = laneMode
        self.lanes = lanes
    }
}

// MARK: - Guardrails, Console Phase & 4-Gate Logic

struct AutoEvolveGuardrail: Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let detail: String
    let systemImage: String
}

enum AutoEvolveCompactBadge: Equatable, Sendable {
    case idle
    case running
    case stopping

    var label: String {
        switch self {
        case .idle: return "空闲"
        case .running: return "运行中"
        case .stopping: return "停止中"
        }
    }

    static func from(active: AutoEvolveRun?) -> AutoEvolveCompactBadge {
        guard let active else { return .idle }
        switch active.status {
        case .running: return .running
        case .stopping: return .stopping
        case .stopped, .completed, .failed: return .idle
        }
    }
}

enum AutoEvolveConsolePhase: Equatable, Sendable {
    case idle
    case running(AutoEvolveRun)
    case stopping(AutoEvolveRun)
    case stoppedSummary(AutoEvolveRun)

    static func resolve(
        active: AutoEvolveRun?,
        selectedSummary: AutoEvolveRun?
    ) -> AutoEvolveConsolePhase {
        if let active {
            switch active.status {
            case .running: return .running(active)
            case .stopping: return .stopping(active)
            case .stopped, .completed, .failed: return .stoppedSummary(active)
            }
        }
        if let selectedSummary, selectedSummary.status.isTerminal {
            return .stoppedSummary(selectedSummary)
        }
        return .idle
    }
}

enum AutoEvolveBrakeGate: String, Equatable, Sendable {
    case nonRunningStatus = "BRAKE_STATUS"
    case deadlineReached = "DEADLINE_REACHED"
    case maxRoundsReached = "MAX_ROUNDS_REACHED"
    case quotaFloorReached = "QUOTA_FLOOR_REACHED"
}

enum AutoEvolvePresentation {
    static let defaultMaxRounds = 5
    static let defaultDurationMinutes = 120
    static let defaultMinQuotaPct = 15
    static let defaultMaxConcurrency = 2

    static let allowedConcurrencies: [Int] = [1, 2, 4, 6]
    static let maxRoundsRange = 1...10
    static let minQuotaRange = 0...80
    static let durationMinutesRange = 15...720
    static let maxFocusPromptChars = 500

    static let quotaFloorPresets: [Int] = [10, 15, 20]
    static let roundPresets: [Int] = [3, 5, 8]
    static let consoleSelectableScopes: [AutoEvolveScope] = [.all, .pc, .ios]

    static func advancedSummaryDetails(
        laneMode: AutoEvolveLaneMode,
        selectedLaneCount: Int,
        minQuotaPct: Int,
        maxRounds: Int,
        scope: AutoEvolveScope
    ) -> String {
        let laneText = laneMode == .auto ? "智能分轨" : "自选 \(max(1, selectedLaneCount)) 方向"
        return "\(laneText) · 留底 \(minQuotaPct)% · 最多 \(maxRounds) 轮 · \(scope.minimalLabel)"
    }

    static func advancedSummaryText(
        laneMode: AutoEvolveLaneMode,
        selectedLaneCount: Int,
        minQuotaPct: Int,
        maxRounds: Int,
        scope: AutoEvolveScope
    ) -> String {
        "高级设置 · \(advancedSummaryDetails(laneMode: laneMode, selectedLaneCount: selectedLaneCount, minQuotaPct: minQuotaPct, maxRounds: maxRounds, scope: scope))"
    }

    /// 6 条正交互斥泳道（与 24h Server / Web 逐字锁定）
    static let orthogonalLanes: [AutoEvolveLaneDefinition] = [
        AutoEvolveLaneDefinition(
            id: "web_ux",
            label: "Web 体验与减噪",
            exclusivePaths: [
                "wao-web/src/components/",
                "wao-web/src/views/"
            ]
        ),
        AutoEvolveLaneDefinition(
            id: "perf_stability",
            label: "性能与稳定性",
            exclusivePaths: [
                "wao-web/src/composables/",
                "wao-web/src/utils/",
                "wao-web/src/__tests__/perf*"
            ]
        ),
        AutoEvolveLaneDefinition(
            id: "ios_native",
            label: "iOS 原生端",
            exclusivePaths: [
                "wao-ios/"
            ]
        ),
        AutoEvolveLaneDefinition(
            id: "mac_desktop",
            label: "Mac 桌面端",
            exclusivePaths: [
                "wao-client/"
            ]
        ),
        AutoEvolveLaneDefinition(
            id: "server_sync",
            label: "服务端与同步",
            exclusivePaths: [
                "wao-server/",
                "docs/api.md"
            ]
        ),
        AutoEvolveLaneDefinition(
            id: "knowledge_tools",
            label: "知识库与效率工具",
            exclusivePaths: [
                "wao-web/src/views/Knowledge*",
                "wao-web/src/views/Notes*",
                "wao-web/src/views/Todo*",
                "wao-web/src/components/knowledge/",
                "wao-web/src/components/notes/",
                "wao-web/src/components/todo/"
            ]
        )
    ]

    static func laneDefinition(for id: String) -> AutoEvolveLaneDefinition? {
        let normalized = id.trimmed.lowercased()
        return orthogonalLanes.first { $0.id == normalized }
    }

    /// 当 laneMode == "custom" 且自选泳道数少于目标并发数时自动收敛为 selectedLanes.count（至少 1），避免空跑线程。
    static func effectiveConcurrency(
        requested: Int,
        laneMode: String,
        selectedLanes: [String]
    ) -> Int {
        let clampedRequested = max(1, min(orthogonalLanes.count, requested))
        guard laneMode.trimmed.lowercased() == AutoEvolveLaneMode.custom.rawValue else {
            return clampedRequested
        }
        let validUniqueCount = Set(
            selectedLanes
                .map { $0.trimmed.lowercased() }
                .filter { !$0.isEmpty }
        ).count
        guard validUniqueCount > 0 else { return 1 }
        return max(1, min(clampedRequested, validUniqueCount))
    }

    /// 一键紧急停止时同步将所有在途/排队泳道收敛为 STOPPED（保留已终态的 COMPLETED / FAILED）。
    static func applyEmergencyStop(
        to laneStates: [AutoEvolveLaneStateDto],
        updatedAt: String? = nil
    ) -> [AutoEvolveLaneStateDto] {
        laneStates.map { state in
            guard state.status.isActive else { return state }
            return AutoEvolveLaneStateDto(
                lane: state.lane,
                label: state.label,
                exclusivePaths: state.exclusivePaths,
                status: .stopped,
                currentTask: state.currentTask,
                mergedPrCount: state.mergedPrCount,
                updatedAt: updatedAt ?? state.updatedAt
            )
        }
    }

    /// 底部固定 4 条不可关闭安全护栏（与 Web `AUTO_EVOLVE_GUARDRAILS` 100% 对齐）
    static let immutableGuardrails: [AutoEvolveGuardrail] = [
        AutoEvolveGuardrail(
            id: "personal-wao-only",
            title: "仅限个人 WAO",
            detail: "范围硬锁个人域白名单，严禁触碰外部项目",
            systemImage: "lock.shield"
        ),
        AutoEvolveGuardrail(
            id: "tests-and-visual-gate",
            title: "必过单测与视觉门禁",
            detail: "每轮交付均须通过自动化测试与视觉审查",
            systemImage: "checkmark.seal"
        ),
        AutoEvolveGuardrail(
            id: "auto-wind-down",
            title: "截止前 20–30 分钟自动收口",
            detail: "到时、满轮或触底自动刹车并沉淀收口战报",
            systemImage: "timer"
        ),
        AutoEvolveGuardrail(
            id: "instant-kill-switch",
            title: "随时一键急停与自动战报",
            detail: "任意时刻可红色急停，实时归档已交付 PR",
            systemImage: "hand.raised"
        )
    ]

    static func validateStartRequest(_ request: StartAutoEvolveRequest) throws {
        guard maxRoundsRange.contains(request.maxRounds) else {
            throw APIError.server("最大演进轮次需在 1–10 之间")
        }
        guard minQuotaRange.contains(request.minQuotaPct) else {
            throw APIError.server("剩余额度保护底线需在 0–80% 之间")
        }
        if let minutes = request.durationMinutes {
            guard durationMinutesRange.contains(minutes) else {
                throw APIError.server("自进化时长需在 15–720 分钟之间")
            }
        } else if let stopAt = request.stopAt?.trimmed {
            guard !stopAt.isEmpty, parseTimestamp(stopAt) != nil else {
                throw APIError.server("截止时刻格式无效")
            }
        } else {
            throw APIError.server("请设置自进化时长或截止时刻")
        }
        if let focus = request.focusPrompt?.trimmed, focus.count > maxFocusPromptChars {
            throw APIError.server("可选焦点不能超过 \(maxFocusPromptChars) 字")
        }
        if let concurrency = request.maxConcurrency, !allowedConcurrencies.contains(concurrency) {
            throw APIError.server("并发线程数仅支持 1 / 2 / 4 / 6 档")
        }
        if let rawMode = request.laneMode?.trimmed.lowercased(),
           rawMode != AutoEvolveLaneMode.auto.rawValue,
           rawMode != AutoEvolveLaneMode.custom.rawValue {
            throw APIError.server("泳道模式仅支持 auto 或 custom")
        }
        if request.laneMode?.trimmed.lowercased() == AutoEvolveLaneMode.custom.rawValue {
            let validIds = Set(orthogonalLanes.map(\.id))
            let cleaned = (request.lanes ?? []).map { $0.trimmed.lowercased() }.filter { !$0.isEmpty }
            guard !cleaned.isEmpty else {
                throw APIError.server("自选方向模式下请至少选择 1 条泳道")
            }
            guard cleaned.allSatisfy({ validIds.contains($0) }) else {
                throw APIError.server("包含未识别的自进化泳道标识")
            }
        }
    }

    static func isQuotaBelowFloor(_ hint: AutoEvolveQuotaHint?, minQuotaPct: Int) -> Bool {
        guard let hint, minQuotaPct > 0 else { return false }
        if let weekly = hint.agyWeeklyRemainPct, weekly <= minQuotaPct { return true }
        if let fiveHour = hint.agyFiveHourRemainPct, fiveHour <= minQuotaPct { return true }
        if let codex = hint.codexRemainPct, codex <= minQuotaPct { return true }
        return false
    }

    /// 镜像服务端 4 闸门自动刹车判定（供客户端预检与单测覆盖）
    static func triggeredBrakeGate(
        run: AutoEvolveRun,
        quotaHint: AutoEvolveQuotaHint?,
        now: Date
    ) -> AutoEvolveBrakeGate? {
        if run.status != .running {
            return .nonRunningStatus
        }
        if let deadline = parseTimestamp(run.stopAt), now >= deadline {
            return .deadlineReached
        }
        if run.currentRound >= run.maxRounds {
            return .maxRoundsReached
        }
        if isQuotaBelowFloor(quotaHint, minQuotaPct: run.minQuotaPct) {
            return .quotaFloorReached
        }
        return nil
    }

    static func formatStopReason(_ reason: String?) -> String {
        switch (reason ?? "").trimmed.uppercased() {
        case "MANUAL_STOP": return "手动一键急停"
        case "DEADLINE_REACHED": return "到达截止时刻自动收口"
        case "MAX_ROUNDS_REACHED": return "达到最大演进轮次"
        case "ALL_ROUNDS_COMPLETED": return "全部轮次已完成"
        case "QUOTA_FLOOR_REACHED": return "触及剩余额度保护底线"
        case "ORCA_OFFLINE": return "本机 Orca 桌面端离线"
        case "": return ""
        default: return reason?.trimmed ?? ""
        }
    }

    static func formatEventStage(_ stage: String?) -> String {
        let clean = (stage ?? "").trimmed
        guard !clean.isEmpty else { return "进度更新" }
        let upper = clean.uppercased()
        if upper.hasPrefix("ROUND_"), let round = Int(upper.dropFirst("ROUND_".count)) {
            return "第 \(round) 轮"
        }
        switch upper {
        case "STARTED": return "已启动"
        case "HEARTBEAT": return "心跳上报"
        case "STOPPING": return "正在停止"
        case "STOPPED": return "已停止"
        case "COMPLETED": return "已完成"
        case "FAILED": return "异常中止"
        case "MANUAL_STOP": return "一键急停"
        case "DEADLINE_REACHED": return "到时收口"
        case "MAX_ROUNDS_REACHED": return "满轮收口"
        case "QUOTA_FLOOR_REACHED": return "额度刹车"
        case "ORCA_OFFLINE": return "桌面离线"
        case "BRAKE_STATUS": return "状态刹车"
        default: return clean
        }
    }

    static func parseTimestamp(_ raw: String?) -> Date? {
        guard let raw = raw?.trimmed, !raw.isEmpty else { return nil }
        let isoWithFrac = ISO8601DateFormatter()
        isoWithFrac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = isoWithFrac.date(from: raw) { return date }

        let isoPlain = ISO8601DateFormatter()
        isoPlain.formatOptions = [.withInternetDateTime]
        if let date = isoPlain.date(from: raw) { return date }

        // Java LocalDateTime (Asia/Shanghai) without timezone suffix
        let shanghai = TimeZone(identifier: "Asia/Shanghai") ?? TimeZone(secondsFromGMT: 8 * 3600)!
        let localFormats = [
            "yyyy-MM-dd'T'HH:mm:ss.SSS",
            "yyyy-MM-dd'T'HH:mm:ss",
            "yyyy-MM-dd HH:mm:ss"
        ]
        for fmt in localFormats {
            let df = DateFormatter()
            df.locale = Locale(identifier: "en_US_POSIX")
            df.timeZone = shanghai
            df.dateFormat = fmt
            if let date = df.date(from: raw) { return date }
        }
        return nil
    }

    static func formatRemainingCountdown(stopAt: String?, now: Date = Date()) -> String {
        guard let end = parseTimestamp(stopAt) else { return "--" }
        let remainingSec = Int(end.timeIntervalSince(now))
        if remainingSec <= 0 {
            return "即将收口"
        }
        let totalMinutes = max(1, Int(ceil(Double(remainingSec) / 60.0)))
        if totalMinutes >= 60 {
            let h = totalMinutes / 60
            let m = totalMinutes % 60
            return m > 0 ? "\(h)h \(m)m" : "\(h)h"
        }
        return "\(totalMinutes)m"
    }

    static func formatClock(_ raw: String?) -> String {
        guard let date = parseTimestamp(raw) else { return "--:--" }
        let df = DateFormatter()
        df.locale = Locale(identifier: "zh_CN")
        df.timeZone = TimeZone(identifier: "Asia/Shanghai") ?? .current
        df.dateFormat = "HH:mm"
        return df.string(from: date)
    }

    static func formatDateTimeShort(_ raw: String?) -> String {
        guard let date = parseTimestamp(raw) else { return "--" }
        let df = DateFormatter()
        df.locale = Locale(identifier: "zh_CN")
        df.timeZone = TimeZone(identifier: "Asia/Shanghai") ?? .current
        df.dateFormat = "MM-dd HH:mm"
        return df.string(from: date)
    }

    static func resolveMidnightStopAtISO(from now: Date = Date()) -> String {
        let shanghai = TimeZone(identifier: "Asia/Shanghai") ?? TimeZone(secondsFromGMT: 8 * 3600)!
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = shanghai
        let startOfToday = cal.startOfDay(for: now)
        var target = cal.date(byAdding: .day, value: 1, to: startOfToday) ?? now.addingTimeInterval(3600 * 2)
        if target.timeIntervalSince(now) < 20 * 60 {
            target = cal.date(byAdding: .day, value: 1, to: target) ?? target.addingTimeInterval(86400)
        }
        let iso = ISO8601DateFormatter()
        iso.timeZone = shanghai
        iso.formatOptions = [.withInternetDateTime]
        return iso.string(from: target)
    }

    static func userFacingError(_ error: Error) -> String {
        if let apiError = error as? APIError {
            switch apiError {
            case .autoEvolveConflict(let message):
                return message.trimmed.isEmpty
                    ? "当前已有进行中的自进化会话，请先等待完成或点击一键紧急停止"
                    : message
            case .autoEvolveForbidden(let message):
                return message.trimmed.isEmpty
                    ? "无权访问或操作他人的自进化会话"
                    : message
            case .unauthorized:
                return "登录已过期，请重新登录后再操作自进化"
            case .notFound:
                return "当前服务端暂未启用自进化控制台接口"
            default:
                return apiError.localizedDescription
            }
        }
        if let urlError = error as? URLError {
            switch urlError.code {
            case .notConnectedToInternet, .networkConnectionLost, .dataNotAllowed:
                return "当前处于离线状态，联网后可读取或控制自进化会话"
            case .timedOut:
                return "请求超时，请检查网络连接后重试"
            default:
                return "网络连接异常，请稍后重试"
            }
        }
        return error.localizedDescription
    }

    /// 统一战报要点中的半角括号为中文全角括号 `（…）`，避免中英标点混排。
    static func normalizeChineseParentheses(_ text: String) -> String {
        text
            .replacingOccurrences(of: " (", with: "（")
            .replacingOccurrences(of: "(", with: "（")
            .replacingOccurrences(of: ")", with: "）")
    }

    /// 解析并规范化已停止/已完成战报要点列表（供视图渲染与单元测试共用）。
    static func formattedSummaryLines(for run: AutoEvolveRun) -> [String] {
        if let raw = run.summaryMarkdown?.trimmed, !raw.isEmpty {
            let cleaned = raw
                .components(separatedBy: .newlines)
                .map { line -> String in
                    var s = line.trimmed
                    while s.hasPrefix("#") { s = String(s.dropFirst()).trimmed }
                    if s.hasPrefix("- ") || s.hasPrefix("* ") { s = String(s.dropFirst(2)).trimmed }
                    s = s.replacingOccurrences(of: "**", with: "")
                    s = s.replacingOccurrences(of: "`", with: "")
                    return normalizeChineseParentheses(s)
                }
                .filter { !$0.isEmpty && $0 != "WAO 自进化收口战报" }
            if !cleaned.isEmpty { return cleaned }
        }
        var fallback = [
            "状态：\(run.status.label)\(run.stopReason.map { "（\(formatStopReason($0))）" } ?? "")",
            "范围：\(run.scope.label) · 完成 \(run.currentRound)/\(run.maxRounds) 轮",
            "已交付 PR：\(run.deliveredPrs.count) 个"
        ]
        if let focus = run.focusPrompt?.trimmed, !focus.isEmpty {
            fallback.append("本次焦点：\(focus)")
        }
        return fallback.map(normalizeChineseParentheses)
    }
}

// MARK: - Local History Persistence & Server List Seamless Merge

enum AutoEvolveHistoryStore {
    static let maxCachedRuns = 20
    private static let keyPrefix = "wao.autoEvolve.history.v1."

    static func storageKey(for memberId: String) -> String {
        let clean = memberId.trimmed.isEmpty ? "default" : memberId.trimmed
        return keyPrefix + clean
    }

    static func merge(
        serverRecent: [AutoEvolveRun],
        localCached: [AutoEvolveRun],
        limit: Int = maxCachedRuns
    ) -> [AutoEvolveRun] {
        var byId: [String: AutoEvolveRun] = [:]
        for run in localCached where run.status.isTerminal {
            byId[run.id] = run
        }
        // Server copy takes precedence for the same run id
        for run in serverRecent where run.status.isTerminal {
            byId[run.id] = run
        }
        let sorted = byId.values.sorted { lhs, rhs in
            let lKey = sortTimestamp(for: lhs)
            let rKey = sortTimestamp(for: rhs)
            if lKey != rKey { return lKey > rKey }
            return lhs.id > rhs.id
        }
        return Array(sorted.prefix(max(1, limit)))
    }

    static func defaultUserDefaults() -> UserDefaults {
        AutoEvolveLastConfigStore.defaultUserDefaults()
    }

    static func load(
        memberId: String,
        defaults: UserDefaults = AutoEvolveHistoryStore.defaultUserDefaults()
    ) -> [AutoEvolveRun] {
        guard let data = defaults.data(forKey: storageKey(for: memberId)) else {
            return []
        }
        guard let decoded = try? JSONDecoder().decode([AutoEvolveRun].self, from: data) else {
            return []
        }
        return merge(serverRecent: [], localCached: decoded)
    }

    @discardableResult
    static func save(
        _ runs: [AutoEvolveRun],
        memberId: String,
        defaults: UserDefaults = AutoEvolveHistoryStore.defaultUserDefaults()
    ) -> [AutoEvolveRun] {
        let normalized = merge(serverRecent: runs, localCached: [])
        if let data = try? JSONEncoder().encode(normalized) {
            defaults.set(data, forKey: storageKey(for: memberId))
        }
        return normalized
    }

    @discardableResult
    static func mergeAndPersist(
        serverRecent: [AutoEvolveRun],
        memberId: String,
        defaults: UserDefaults = AutoEvolveHistoryStore.defaultUserDefaults()
    ) -> [AutoEvolveRun] {
        let local = load(memberId: memberId, defaults: defaults)
        let merged = merge(serverRecent: serverRecent, localCached: local)
        if let data = try? JSONEncoder().encode(merged) {
            defaults.set(data, forKey: storageKey(for: memberId))
        }
        return merged
    }

    static func clear(
        memberId: String,
        defaults: UserDefaults = AutoEvolveHistoryStore.defaultUserDefaults()
    ) {
        defaults.removeObject(forKey: storageKey(for: memberId))
    }

    private static func sortTimestamp(for run: AutoEvolveRun) -> TimeInterval {
        if let d = AutoEvolvePresentation.parseTimestamp(run.endedAt) { return d.timeIntervalSince1970 }
        if let d = AutoEvolvePresentation.parseTimestamp(run.updatedAt) { return d.timeIntervalSince1970 }
        if let d = AutoEvolvePresentation.parseTimestamp(run.startedAt) { return d.timeIntervalSince1970 }
        return 0
    }
}

// MARK: - Silent Last Configuration Persistence & Prefill

struct AutoEvolveLastConfig: Codable, Equatable, Sendable {
    var scope: AutoEvolveScope
    var maxConcurrency: AutoEvolveConcurrencyOption
    var laneMode: AutoEvolveLaneMode
    var selectedLanes: [String]
    var durationPreset: AutoEvolveDurationPreset
    var customMinutes: Int
    var minQuotaPct: Int
    var maxRounds: Int
    var autoDecide: Bool
    var focusPrompt: String

    static let defaultSelectedLanes = ["web_ux", "ios_native"]

    func sanitized() -> AutoEvolveLastConfig {
        let validLaneIds = Set(AutoEvolvePresentation.orthogonalLanes.map(\.id))
        var seen = Set<String>()
        let cleanedLanes = selectedLanes
            .map { $0.trimmed.lowercased() }
            .filter { validLaneIds.contains($0) && seen.insert($0).inserted }
        let safeLanes = cleanedLanes.isEmpty ? Self.defaultSelectedLanes : cleanedLanes
        let safeCustomMinutes = max(
            AutoEvolvePresentation.durationMinutesRange.lowerBound,
            min(AutoEvolvePresentation.durationMinutesRange.upperBound, customMinutes)
        )
        let safeMinQuota = max(
            AutoEvolvePresentation.minQuotaRange.lowerBound,
            min(AutoEvolvePresentation.minQuotaRange.upperBound, minQuotaPct)
        )
        let safeMaxRounds = max(
            AutoEvolvePresentation.maxRoundsRange.lowerBound,
            min(AutoEvolvePresentation.maxRoundsRange.upperBound, maxRounds)
        )
        let safeFocus = String(focusPrompt.trimmed.prefix(AutoEvolvePresentation.maxFocusPromptChars))
        return AutoEvolveLastConfig(
            scope: scope,
            maxConcurrency: maxConcurrency,
            laneMode: laneMode,
            selectedLanes: safeLanes,
            durationPreset: durationPreset,
            customMinutes: safeCustomMinutes,
            minQuotaPct: safeMinQuota,
            maxRounds: safeMaxRounds,
            autoDecide: autoDecide,
            focusPrompt: safeFocus
        )
    }
}

enum AutoEvolveLastConfigStore {
    private static let keyPrefix = "wao.autoEvolve.lastConfig.v1."

    static func storageKey(for memberId: String) -> String {
        let clean = memberId.trimmed.isEmpty ? "default" : memberId.trimmed
        return keyPrefix + clean
    }

    static func defaultUserDefaults() -> UserDefaults {
        #if DEBUG && targetEnvironment(simulator)
        if ProcessInfo.processInfo.arguments.contains("-fixture") {
            let account = ProcessInfo.processInfo.environment["WAO_FIXTURE_ACCOUNT"] ?? "default"
            let suiteName = "wao.fixture.autoevolve.\(account)"
            return UserDefaults(suiteName: suiteName) ?? .standard
        }
        #endif
        return .standard
    }

    static func load(
        memberId: String,
        defaults: UserDefaults = .standard
    ) -> AutoEvolveLastConfig? {
        guard let data = defaults.data(forKey: storageKey(for: memberId)) else {
            return nil
        }
        guard let decoded = try? JSONDecoder().decode(AutoEvolveLastConfig.self, from: data) else {
            return nil
        }
        return decoded.sanitized()
    }

    @discardableResult
    static func save(
        _ config: AutoEvolveLastConfig,
        memberId: String,
        defaults: UserDefaults = .standard
    ) -> AutoEvolveLastConfig {
        let normalized = config.sanitized()
        if let data = try? JSONEncoder().encode(normalized) {
            defaults.set(data, forKey: storageKey(for: memberId))
        }
        return normalized
    }

    static func clear(
        memberId: String,
        defaults: UserDefaults = AutoEvolveHistoryStore.defaultUserDefaults()
    ) {
        defaults.removeObject(forKey: storageKey(for: memberId))
    }

    static func fromRun(_ run: AutoEvolveRun) -> AutoEvolveLastConfig {
        let durationPreset: AutoEvolveDurationPreset
        let customMinutes: Int
        if let start = AutoEvolvePresentation.parseTimestamp(run.startedAt),
           let stop = AutoEvolvePresentation.parseTimestamp(run.stopAt),
           stop > start {
            let mins = max(
                AutoEvolvePresentation.durationMinutesRange.lowerBound,
                min(AutoEvolvePresentation.durationMinutesRange.upperBound, Int((stop.timeIntervalSince(start) / 60.0).rounded()))
            )
            switch mins {
            case 60:
                durationPreset = .m60
                customMinutes = 180
            case 120:
                durationPreset = .m120
                customMinutes = 180
            case 240:
                durationPreset = .m240
                customMinutes = 180
            default:
                durationPreset = .custom
                customMinutes = mins
            }
        } else {
            durationPreset = .m120
            customMinutes = 180
        }

        let concurrency = AutoEvolveConcurrencyOption.allCases.min { lhs, rhs in
            abs(lhs.rawValue - run.maxConcurrency) < abs(rhs.rawValue - run.maxConcurrency)
        } ?? .dual

        return AutoEvolveLastConfig(
            scope: run.scope,
            maxConcurrency: concurrency,
            laneMode: run.resolvedLaneMode,
            selectedLanes: run.lanes,
            durationPreset: durationPreset,
            customMinutes: customMinutes,
            minQuotaPct: run.minQuotaPct,
            maxRounds: run.maxRounds,
            autoDecide: run.autoDecide,
            focusPrompt: run.focusPrompt ?? ""
        ).sanitized()
    }

    static func resolvePrefill(
        memberId: String,
        recentRuns: [AutoEvolveRun],
        defaults: UserDefaults = .standard
    ) -> AutoEvolveLastConfig? {
        if let saved = load(memberId: memberId, defaults: defaults) {
            return saved
        }
        return recentRuns.first.map(fromRun)
    }
}
