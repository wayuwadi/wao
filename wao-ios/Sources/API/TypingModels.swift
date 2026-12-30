import Foundation

enum TypingConstants {
    static let localSafetyTTL: TimeInterval = 6.5
    static let localSafetyTTLMs: Int64 = 6_500
    static let renewInterval: TimeInterval = 3.0
    static let idleStopDelay: TimeInterval = 3.5
}

struct TypingUpdateRequest: Encodable, Equatable, Sendable {
    let typing: Bool
}

struct TypingUpdateResponse: Codable, Equatable, Sendable {
    let roomId: String
    let typing: Bool
    let expiresAt: Int64

    private enum CodingKeys: String, CodingKey {
        case roomId, typing, expiresAt
    }

    init(roomId: String, typing: Bool, expiresAt: Int64) {
        self.roomId = roomId
        self.typing = typing
        self.expiresAt = expiresAt
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        roomId = (try container.decodeIfPresent(String.self, forKey: .roomId) ?? "").trimmed
        typing = try container.decodeIfPresent(Bool.self, forKey: .typing) ?? false
        expiresAt = try container.decodeIfPresent(Int64.self, forKey: .expiresAt) ?? 0
    }
}

struct TypingMember: Codable, Equatable, Hashable, Identifiable, Sendable {
    let memberId: String
    let memberName: String
    let expiresAt: Int64

    var id: String { memberId }

    private enum CodingKeys: String, CodingKey {
        case memberId, memberName, expiresAt
    }

    init(memberId: String, memberName: String, expiresAt: Int64) {
        self.memberId = memberId.trimmed
        self.memberName = memberName.trimmed
        self.expiresAt = expiresAt
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        memberId = (try container.decodeIfPresent(String.self, forKey: .memberId) ?? "").trimmed
        memberName = (try container.decodeIfPresent(String.self, forKey: .memberName) ?? "").trimmed
        expiresAt = try container.decodeIfPresent(Int64.self, forKey: .expiresAt) ?? 0
    }
}

struct RoomTypingResponse: Codable, Equatable, Sendable {
    let roomId: String
    let typers: [TypingMember]

    private enum CodingKeys: String, CodingKey {
        case roomId, typers
    }

    init(roomId: String, typers: [TypingMember]) {
        self.roomId = roomId.trimmed
        self.typers = typers
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        roomId = (try container.decodeIfPresent(String.self, forKey: .roomId) ?? "").trimmed
        typers = try container.decodeIfPresent([TypingMember].self, forKey: .typers) ?? []
    }
}

struct TypingEvent: Codable, Equatable, Sendable {
    let roomId: String
    let memberId: String
    let memberName: String
    let typing: Bool
    let expiresAt: Int64

    private enum CodingKeys: String, CodingKey {
        case roomId, memberId, memberName, typing, expiresAt
    }

    init(roomId: String, memberId: String, memberName: String, typing: Bool, expiresAt: Int64) {
        self.roomId = roomId.trimmed
        self.memberId = memberId.trimmed
        self.memberName = memberName.trimmed
        self.typing = typing
        self.expiresAt = expiresAt
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        roomId = (try container.decodeIfPresent(String.self, forKey: .roomId) ?? "").trimmed
        memberId = (try container.decodeIfPresent(String.self, forKey: .memberId) ?? "").trimmed
        memberName = (try container.decodeIfPresent(String.self, forKey: .memberName) ?? "").trimmed
        typing = try container.decodeIfPresent(Bool.self, forKey: .typing) ?? false
        expiresAt = try container.decodeIfPresent(Int64.self, forKey: .expiresAt) ?? 0
    }
}

struct ActiveTyper: Equatable, Identifiable, Sendable {
    let memberId: String
    let memberName: String
    let expiresAt: Int64
    let localExpiresAt: Date
    let startedAt: Date

    var id: String { memberId }
}

enum TypingPresentation {
    static func effectiveExpirationDate(
        expiresAtMs: Int64,
        receivedAt: Date,
        localSafetyTTL: TimeInterval = TypingConstants.localSafetyTTL
    ) -> Date? {
        let localDeadline = receivedAt.addingTimeInterval(localSafetyTTL)
        guard expiresAtMs > 0 else { return localDeadline }
        let serverDeadline = Date(timeIntervalSince1970: Double(expiresAtMs) / 1000.0)
        guard serverDeadline > receivedAt else { return nil }
        return min(localDeadline, serverDeadline)
    }

    static func displayName(for typer: ActiveTyper) -> String {
        let name = typer.memberName.trimmed
        return name.isEmpty ? "对方" : name
    }

    static func headerText(typers: [ActiveTyper], isDirect: Bool) -> String? {
        guard !typers.isEmpty else { return nil }
        if isDirect { return "正在输入..." }
        if typers.count == 1 {
            return "\(displayName(for: typers[0]))正在输入..."
        }
        return "\(displayName(for: typers[0]))等 \(typers.count) 人正在输入..."
    }

    static func inboxPreviewText(typers: [ActiveTyper], isDirect: Bool) -> String? {
        headerText(typers: typers, isDirect: isDirect)
    }

    static func bubbleCaption(typers: [ActiveTyper]) -> String? {
        guard !typers.isEmpty else { return nil }
        if typers.count == 1 {
            return "\(displayName(for: typers[0]))正在输入"
        }
        if typers.count == 2 {
            return "\(displayName(for: typers[0]))、\(displayName(for: typers[1]))正在输入"
        }
        return "\(displayName(for: typers[0]))等 \(typers.count) 人正在输入"
    }
}

@MainActor
final class ChatTypingReporter {
    private let renewInterval: TimeInterval
    private let idleStopDelay: TimeInterval
    private let nowProvider: () -> Date
    private let sendTyping: @Sendable (_ roomId: String, _ typing: Bool) async throws -> Void

    private(set) var activeRoomId: String?
    private(set) var isCurrentlyTyping = false
    private(set) var lastTrueSentAt: Date?
    private var idleStopTask: Task<Void, Never>?
    private var pendingTailTask: Task<Void, Never>?

    init(
        renewInterval: TimeInterval = TypingConstants.renewInterval,
        idleStopDelay: TimeInterval = TypingConstants.idleStopDelay,
        nowProvider: @escaping () -> Date = { .now },
        sendTyping: @escaping @Sendable (_ roomId: String, _ typing: Bool) async throws -> Void
    ) {
        self.renewInterval = renewInterval
        self.idleStopDelay = idleStopDelay
        self.nowProvider = nowProvider
        self.sendTyping = sendTyping
    }

    deinit {
        idleStopTask?.cancel()
    }

    func handleDraftChanged(
        roomId: String,
        text: String,
        isComposing: Bool = false,
        isSelfChat: Bool,
        isOnline: Bool = true
    ) {
        let trimmedRoom = roomId.trimmed
        if trimmedRoom.isEmpty || isSelfChat {
            if !trimmedRoom.isEmpty && isCurrentlyTyping && activeRoomId == trimmedRoom {
                stopTyping(roomId: trimmedRoom)
            }
            return
        }

        let hasContent = isComposing || !text.trimmed.isEmpty
        guard hasContent else {
            stopTyping(roomId: trimmedRoom)
            return
        }

        guard isOnline else {
            idleStopTask?.cancel()
            idleStopTask = nil
            isCurrentlyTyping = false
            lastTrueSentAt = nil
            activeRoomId = nil
            return
        }

        if let previousRoom = activeRoomId, previousRoom != trimmedRoom, isCurrentlyTyping {
            enqueueSend(roomId: previousRoom, typing: false)
            activeRoomId = nil
            isCurrentlyTyping = false
            lastTrueSentAt = nil
        }

        let now = nowProvider()
        if !isCurrentlyTyping || activeRoomId != trimmedRoom {
            activeRoomId = trimmedRoom
            isCurrentlyTyping = true
            lastTrueSentAt = now
            enqueueSend(roomId: trimmedRoom, typing: true)
        } else if let lastSent = lastTrueSentAt {
            if now.timeIntervalSince(lastSent) >= renewInterval {
                lastTrueSentAt = now
                enqueueSend(roomId: trimmedRoom, typing: true)
            }
        } else {
            lastTrueSentAt = now
            enqueueSend(roomId: trimmedRoom, typing: true)
        }

        scheduleIdleStop(roomId: trimmedRoom)
    }

    func stopTyping(roomId: String, allowBackgroundExecution: Bool = false) {
        let trimmedRoom = roomId.trimmed
        guard !trimmedRoom.isEmpty else { return }
        if activeRoomId == trimmedRoom {
            idleStopTask?.cancel()
            idleStopTask = nil
        }
        guard isCurrentlyTyping && activeRoomId == trimmedRoom else { return }
        isCurrentlyTyping = false
        lastTrueSentAt = nil
        activeRoomId = nil
        enqueueSend(roomId: trimmedRoom, typing: false)
    }

    func stopAll(allowBackgroundExecution: Bool = false) {
        idleStopTask?.cancel()
        idleStopTask = nil
        guard let room = activeRoomId, isCurrentlyTyping else {
            activeRoomId = nil
            isCurrentlyTyping = false
            lastTrueSentAt = nil
            return
        }
        stopTyping(roomId: room, allowBackgroundExecution: allowBackgroundExecution)
    }

    func flushPending() async {
        await pendingTailTask?.value
    }

    private func scheduleIdleStop(roomId: String) {
        idleStopTask?.cancel()
        let delay = max(0, idleStopDelay)
        let nanos = UInt64((delay * 1_000_000_000).rounded())
        idleStopTask = Task { [weak self] in
            if nanos > 0 {
                try? await Task.sleep(nanoseconds: nanos)
            }
            guard !Task.isCancelled, let self else { return }
            self.stopTyping(roomId: roomId)
        }
    }

    private func enqueueSend(roomId: String, typing: Bool) {
        let previous = pendingTailTask
        let sender = sendTyping
        pendingTailTask = Task {
            await previous?.value
            do {
                try await sender(roomId, typing)
            } catch {
                // Typing telemetry failures must never block drafting or sending messages.
            }
        }
    }
}
