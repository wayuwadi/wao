import CoreGraphics
import Foundation

// MARK: - Signaling & LiveKit Token DTOs (aligned with DirectMediaController)

enum DirectMediaConstants {
    static let fallbackLiveKitURL = "wss://wao.wayuwa.cn/livekit-rtc"
    static let heartbeatIntervalSeconds: TimeInterval = 12.0
    static let peerLeaveGraceSeconds: TimeInterval = 1.5
    static let autoDismissDelaySeconds: TimeInterval = 1.2
    static let hudAutoHideSeconds: TimeInterval = 5.0
    static let minZoomScale: CGFloat = 1.0
    static let maxZoomScale: CGFloat = 3.0
    static let unsupportedP2PMessage = "当前服务端处于 P2P 模式，未启用 LiveKit 媒体服务，手机端暂不支持直连观看"
    static let peerEndedScreenShareMessage = "对方已结束屏幕共享"
    static let peerEndedCallMessage = "对方已结束通话"
    static let takeoverNoticeMessage = "已在其他设备观看"
    static let microphonePermissionFailedMessage = "无法开启麦克风，请检查系统麦克风权限"
}

struct DirectMediaPresenceRequest: Encodable, Equatable, Sendable {
    let sessionId: String
    let cameraOn: Bool
    let screenOn: Bool
    let audioOn: Bool
    let watching: Bool
    let forceTakeoverScreen: Bool?

    init(
        sessionId: String,
        cameraOn: Bool = false,
        screenOn: Bool = false,
        audioOn: Bool = false,
        watching: Bool = false,
        forceTakeoverScreen: Bool? = nil
    ) {
        self.sessionId = sessionId
        self.cameraOn = cameraOn
        self.screenOn = screenOn
        self.audioOn = audioOn
        self.watching = watching
        self.forceTakeoverScreen = forceTakeoverScreen
    }

    static func offline(sessionId: String) -> DirectMediaPresenceRequest {
        DirectMediaPresenceRequest(
            sessionId: sessionId,
            cameraOn: false,
            screenOn: false,
            audioOn: false,
            watching: false,
            forceTakeoverScreen: nil
        )
    }
}

struct DirectMediaParticipantState: Decodable, Equatable, Sendable {
    let memberId: String
    let sessionId: String
    let cameraOn: Bool
    let screenOn: Bool
    let audioOn: Bool
    let watching: Bool
    let updatedAt: Int64?

    enum CodingKeys: String, CodingKey {
        case memberId, sessionId, cameraOn, screenOn, audioOn, watching, updatedAt
    }

    init(
        memberId: String,
        sessionId: String,
        cameraOn: Bool,
        screenOn: Bool,
        audioOn: Bool,
        watching: Bool,
        updatedAt: Int64? = nil
    ) {
        self.memberId = memberId
        self.sessionId = sessionId
        self.cameraOn = cameraOn
        self.screenOn = screenOn
        self.audioOn = audioOn
        self.watching = watching
        self.updatedAt = updatedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        memberId = try c.decode(String.self, forKey: .memberId)
        sessionId = try c.decodeIfPresent(String.self, forKey: .sessionId) ?? ""
        cameraOn = try c.decodeIfPresent(Bool.self, forKey: .cameraOn) ?? false
        screenOn = try c.decodeIfPresent(Bool.self, forKey: .screenOn) ?? false
        audioOn = try c.decodeIfPresent(Bool.self, forKey: .audioOn) ?? false
        watching = try c.decodeIfPresent(Bool.self, forKey: .watching) ?? false
        if let intVal = try? c.decodeIfPresent(Int64.self, forKey: .updatedAt) {
            updatedAt = intVal
        } else if let strVal = try? c.decodeIfPresent(String.self, forKey: .updatedAt), let parsed = Int64(strVal) {
            updatedAt = parsed
        } else {
            updatedAt = nil
        }
    }
}

struct DirectMediaStateResponse: Decodable, Equatable, Sendable {
    let roomId: String
    let participants: [DirectMediaParticipantState]
    let signalCursor: Int64?
    let transportMode: String
    let callId: String?
    let startedAt: Int64?

    enum CodingKeys: String, CodingKey {
        case roomId, participants, signalCursor, transportMode, callId, startedAt
    }

    init(
        roomId: String,
        participants: [DirectMediaParticipantState] = [],
        signalCursor: Int64? = nil,
        transportMode: String = "livekit",
        callId: String? = nil,
        startedAt: Int64? = nil
    ) {
        self.roomId = roomId
        self.participants = participants
        self.signalCursor = signalCursor
        self.transportMode = transportMode
        self.callId = callId
        self.startedAt = startedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        roomId = try c.decodeIfPresent(String.self, forKey: .roomId) ?? ""
        participants = try c.decodeIfPresent([DirectMediaParticipantState].self, forKey: .participants) ?? []
        signalCursor = try c.decodeIfPresent(Int64.self, forKey: .signalCursor)
        let rawMode = (try c.decodeIfPresent(String.self, forKey: .transportMode) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        transportMode = rawMode.isEmpty ? "p2p" : rawMode
        let rawCallId = try c.decodeIfPresent(String.self, forKey: .callId)?.trimmingCharacters(in: .whitespacesAndNewlines)
        callId = (rawCallId?.isEmpty == false) ? rawCallId : nil
        startedAt = try c.decodeIfPresent(Int64.self, forKey: .startedAt)
    }

    var isLiveKitTransport: Bool {
        transportMode.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "livekit"
    }

    func withRoomIdFallback(_ fallbackRoomId: String) -> DirectMediaStateResponse {
        guard roomId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return self }
        return DirectMediaStateResponse(
            roomId: fallbackRoomId,
            participants: participants,
            signalCursor: signalCursor,
            transportMode: transportMode,
            callId: callId,
            startedAt: startedAt
        )
    }

    func peerParticipants(excluding me: String) -> [DirectMediaParticipantState] {
        let trimmedMe = me.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedMe.isEmpty else { return participants }
        return participants.filter { $0.memberId != trimmedMe }
    }

    func hasActivePeerMedia(excluding me: String) -> Bool {
        peerParticipants(excluding: me).contains { $0.screenOn || $0.cameraOn || $0.audioOn }
    }

    func hasActivePeerMedia(excludingSessionId sessionId: String, memberId me: String) -> Bool {
        let trimmedMe = me.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedMe.isEmpty {
            return hasActivePeerMedia(excluding: trimmedMe)
        }
        return participants.contains { $0.sessionId != sessionId && ($0.screenOn || $0.cameraOn || $0.audioOn) }
    }

    func hasSelfActiveParticipant(me: String) -> Bool {
        let trimmedMe = me.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedMe.isEmpty else { return false }
        return participants.contains {
            $0.memberId == trimmedMe && ($0.screenOn || $0.cameraOn || $0.audioOn || $0.watching)
        }
    }

    func resolvedPeerMode(excluding me: String) -> DirectCallMode? {
        let peers = peerParticipants(excluding: me)
        if peers.contains(where: \.screenOn) { return .screen }
        if peers.contains(where: \.cameraOn) { return .video }
        if peers.contains(where: \.audioOn) { return .audio }
        return nil
    }

    func activePeerParticipant(excluding me: String) -> DirectMediaParticipantState? {
        let peers = peerParticipants(excluding: me)
        return peers.first(where: \.screenOn)
            ?? peers.first(where: \.cameraOn)
            ?? peers.first(where: \.audioOn)
    }

    func activeCallRecord(excluding me: String) -> DirectCallRecord? {
        guard let mode = resolvedPeerMode(excluding: me) else { return nil }
        let peer = activePeerParticipant(excluding: me)
        return DirectCallRecord(
            callId: callId,
            mode: mode,
            status: .active,
            startedAt: startedAt,
            endedAt: nil,
            durationSec: nil,
            peerJoined: hasSelfActiveParticipant(me: me),
            initiatorId: peer?.memberId
        )
    }
}

struct DirectMediaTakeoverEvent: Decodable, Equatable, Sendable {
    let roomId: String
    let memberId: String
    let oldSessionId: String
    let newSessionId: String
    let reason: String?
    let seq: Int64?

    enum CodingKeys: String, CodingKey {
        case roomId, memberId, oldSessionId, newSessionId, reason, seq
    }

    init(
        roomId: String,
        memberId: String,
        oldSessionId: String,
        newSessionId: String,
        reason: String? = nil,
        seq: Int64? = nil
    ) {
        self.roomId = roomId
        self.memberId = memberId
        self.oldSessionId = oldSessionId
        self.newSessionId = newSessionId
        self.reason = reason
        self.seq = seq
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        roomId = (try? c.decodeIfPresent(String.self, forKey: .roomId)) ?? ""
        memberId = (try? c.decodeIfPresent(String.self, forKey: .memberId)) ?? ""
        oldSessionId = (try? c.decodeIfPresent(String.self, forKey: .oldSessionId)) ?? ""
        newSessionId = (try? c.decodeIfPresent(String.self, forKey: .newSessionId)) ?? ""
        reason = try? c.decodeIfPresent(String.self, forKey: .reason)
        seq = try? c.decodeIfPresent(Int64.self, forKey: .seq)
    }

    func withRoomId(_ resolvedRoomId: String) -> DirectMediaTakeoverEvent {
        DirectMediaTakeoverEvent(
            roomId: resolvedRoomId,
            memberId: memberId,
            oldSessionId: oldSessionId,
            newSessionId: newSessionId,
            reason: reason,
            seq: seq
        )
    }
}

enum DirectMediaSSEEvent: Equatable, Sendable {
    case state(DirectMediaStateResponse)
    case takeover(DirectMediaTakeoverEvent)

    var roomId: String {
        switch self {
        case .state(let value): return value.roomId
        case .takeover(let value): return value.roomId
        }
    }
}

struct DirectMediaGlobalAlert: Identifiable, Equatable, Sendable {
    let roomId: String
    let callKey: String
    let peerName: String
    let mode: DirectCallMode
    let startedAt: Int64?

    var id: String { callKey }
}

struct LiveKitTokenResponse: Decodable, Equatable, Sendable {
    let url: String
    let token: String
    let roomName: String
    let identity: String
    let expiresAt: Int64

    /// Prefers the server-returned WebSocket URL, falling back to `wss://wao.wayuwa.cn/livekit-rtc`.
    var resolvedConnectURL: String {
        let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty, (trimmed.hasPrefix("wss://") || trimmed.hasPrefix("ws://")) {
            return trimmed
        }
        return DirectMediaConstants.fallbackLiveKitURL
    }
}

// MARK: - APIClient Direct Media Endpoints

extension APIClient {
    private func validatedRoomPathComponent(_ roomId: String) throws -> String {
        let trimmed = roomId.trimmed
        guard !trimmed.isEmpty, trimmed != ".", trimmed != "..",
              !trimmed.contains("/"), !trimmed.contains("?"), !trimmed.contains("#"),
              let encoded = trimmed.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/?#"))) else {
            throw APIError.invalidConfiguration
        }
        return encoded
    }

    func directMediaState(roomId: String) async throws -> DirectMediaStateResponse {
        let encoded = try validatedRoomPathComponent(roomId)
        return try await get("/api/conversations/\(encoded)/media/state")
    }

    @discardableResult
    func reportDirectMediaPresence(roomId: String, request: DirectMediaPresenceRequest) async throws -> DirectMediaStateResponse {
        let encoded = try validatedRoomPathComponent(roomId)
        return try await send("/api/conversations/\(encoded)/media/presence", method: .post, body: request)
    }

    func requestLiveKitToken(roomId: String) async throws -> LiveKitTokenResponse {
        let encoded = try validatedRoomPathComponent(roomId)
        return try await send("/api/conversations/\(encoded)/media/livekit-token", method: .post)
    }
}

// MARK: - Signaling Client Abstraction (Testable without live network)

protocol DirectMediaSignalingAPI: Sendable {
    func fetchState(roomId: String) async throws -> DirectMediaStateResponse?
    func reportPresence(roomId: String, request: DirectMediaPresenceRequest) async throws -> DirectMediaStateResponse
    func fetchLiveKitToken(roomId: String) async throws -> LiveKitTokenResponse
}

extension DirectMediaSignalingAPI {
    func fetchState(roomId: String) async throws -> DirectMediaStateResponse? { nil }
}

struct LiveDirectMediaSignalingAPI: DirectMediaSignalingAPI {
    let client: APIClient

    init(client: APIClient = .shared) {
        self.client = client
    }

    func fetchState(roomId: String) async throws -> DirectMediaStateResponse? {
        try await client.directMediaState(roomId: roomId)
    }

    func reportPresence(roomId: String, request: DirectMediaPresenceRequest) async throws -> DirectMediaStateResponse {
        try await client.reportDirectMediaPresence(roomId: roomId, request: request)
    }

    func fetchLiveKitToken(roomId: String) async throws -> LiveKitTokenResponse {
        try await client.requestLiveKitToken(roomId: roomId)
    }
}

// MARK: - RTC Client Protocol (Decouples macOS `swift test` from LiveKit SDK)

enum DirectMediaConnectionPhase: Equatable, Sendable {
    case idle
    case connecting
    case connected
    case reconnecting
    case failed(String)
    case disconnected
}

enum DirectMediaFeedKind: String, Equatable, Sendable {
    case screen
    case camera
}

enum DirectMediaAudioRoute: String, Equatable, Sendable {
    case speaker
    case earpiece
    case bluetooth
    case wiredHeadset

    var label: String {
        switch self {
        case .speaker: return "扬声器"
        case .earpiece: return "听筒"
        case .bluetooth: return "蓝牙"
        case .wiredHeadset: return "耳机"
        }
    }

    var symbolName: String {
        switch self {
        case .speaker: return "speaker.wave.2.fill"
        case .earpiece: return "speaker.fill"
        case .bluetooth: return "airpodspro"
        case .wiredHeadset: return "headphones"
        }
    }
}

struct DirectMediaRemoteTracksSnapshot: Equatable, Sendable {
    var hasScreenTrack: Bool
    var hasCameraTrack: Bool
    var hasAudioTrack: Bool
    var hasRemoteParticipant: Bool
    var remoteParticipantName: String?

    init(
        hasScreenTrack: Bool,
        hasCameraTrack: Bool,
        hasAudioTrack: Bool,
        hasRemoteParticipant: Bool? = nil,
        remoteParticipantName: String?
    ) {
        self.hasScreenTrack = hasScreenTrack
        self.hasCameraTrack = hasCameraTrack
        self.hasAudioTrack = hasAudioTrack
        self.hasRemoteParticipant = hasRemoteParticipant ?? (hasScreenTrack || hasCameraTrack || hasAudioTrack)
        self.remoteParticipantName = remoteParticipantName
    }

    static let empty = DirectMediaRemoteTracksSnapshot(
        hasScreenTrack: false,
        hasCameraTrack: false,
        hasAudioTrack: false,
        hasRemoteParticipant: false,
        remoteParticipantName: nil
    )

    var preferredPrimaryFeed: DirectMediaFeedKind? {
        if hasScreenTrack { return .screen }
        if hasCameraTrack { return .camera }
        return nil
    }

    var hasBothVideoFeeds: Bool {
        hasScreenTrack && hasCameraTrack
    }

    var hasAnyTrack: Bool {
        hasScreenTrack || hasCameraTrack || hasAudioTrack
    }
}

@MainActor
protocol DirectMediaRTCClient: AnyObject {
    var onPhaseChange: ((DirectMediaConnectionPhase) -> Void)? { get set }
    var onRemoteTracksChange: ((DirectMediaRemoteTracksSnapshot) -> Void)? { get set }
    var onAudioRouteChange: ((DirectMediaAudioRoute) -> Void)? { get set }
    var onDataPacket: ((Data, String?) -> Void)? { get set }
    var onRemoteParticipantConnected: (() -> Void)? { get set }
    var onRemoteParticipantDisconnected: (() -> Void)? { get set }

    func connect(url: String, token: String) async throws
    func disconnect() async
    func setMicrophoneEnabled(_ enabled: Bool) async throws
    func setSpeakerPreferred(_ preferred: Bool) async
}

// MARK: - Stage Zoom, Pan & 90° In-View Landscape Geometry Engine

struct DirectMediaStageTransform: Equatable, Sendable {
    static let minScale: CGFloat = DirectMediaConstants.minZoomScale
    static let maxScale: CGFloat = DirectMediaConstants.maxZoomScale

    var scale: CGFloat = 1.0
    var offset: CGSize = .zero
    var isLandscape90: Bool = false

    var isZoomed: Bool {
        scale > 1.01
    }

    var formattedScaleBadge: String {
        String(format: "%.1fx", Double(scale))
    }

    static func clampScale(_ raw: CGFloat) -> CGFloat {
        guard raw.isFinite else { return minScale }
        return min(max(raw, minScale), maxScale)
    }

    static func maxTranslation(for contentSize: CGSize, scale: CGFloat) -> CGSize {
        let clampedScale = clampScale(scale)
        guard clampedScale > 1.0, contentSize.width > 0, contentSize.height > 0 else {
            return .zero
        }
        return CGSize(
            width: ((clampedScale - 1.0) * contentSize.width) / 2.0,
            height: ((clampedScale - 1.0) * contentSize.height) / 2.0
        )
    }

    static func clampOffset(_ proposed: CGSize, contentSize: CGSize, scale: CGFloat) -> CGSize {
        let limit = maxTranslation(for: contentSize, scale: scale)
        guard proposed.width.isFinite, proposed.height.isFinite else { return .zero }
        return CGSize(
            width: min(max(proposed.width, -limit.width), limit.width),
            height: min(max(proposed.height, -limit.height), limit.height)
        )
    }

    mutating func applyPinch(baseScale: CGFloat, magnification: CGFloat, contentSize: CGSize) {
        let next = Self.clampScale(baseScale * magnification)
        scale = next
        offset = Self.clampOffset(offset, contentSize: contentSize, scale: next)
    }

    mutating func applyDrag(baseOffset: CGSize, translation: CGSize, contentSize: CGSize) {
        guard scale > 1.01 else {
            offset = .zero
            return
        }
        let proposed = CGSize(
            width: baseOffset.width + translation.width,
            height: baseOffset.height + translation.height
        )
        offset = Self.clampOffset(proposed, contentSize: contentSize, scale: scale)
    }

    mutating func resetZoom() {
        scale = Self.minScale
        offset = .zero
    }

    mutating func toggleDoubleTapZoom(contentSize: CGSize) {
        if isZoomed {
            resetZoom()
        } else {
            scale = 2.0
            offset = Self.clampOffset(offset, contentSize: contentSize, scale: 2.0)
        }
    }

    mutating func toggleLandscape90() {
        isLandscape90.toggle()
        // Reset zoom/pan when rotating so the frame stays centered with zero clipping.
        resetZoom()
    }

    /// Computes the logical stage dimensions inside a portrait-locked container.
    /// When `isLandscape90` is true, width and height swap so the rotated 90° view fits flush with zero overflow.
    func effectiveStageSize(in portraitContainer: CGSize) -> CGSize {
        let safeW = max(1, portraitContainer.width)
        let safeH = max(1, portraitContainer.height)
        if isLandscape90 {
            return CGSize(width: safeH, height: safeW)
        }
        return CGSize(width: safeW, height: safeH)
    }

    var rotationDegrees: Double {
        isLandscape90 ? 90.0 : 0.0
    }
}

// MARK: - Session Controller (State Machine, Heartbeat, Audio & Leave)

@MainActor
final class DirectMediaSessionController: ObservableObject {
    @Published private(set) var phase: DirectMediaConnectionPhase = .idle
    @Published private(set) var remoteTracks: DirectMediaRemoteTracksSnapshot = .empty
    /// Default muted on join: viewer-first privacy guard & prevents locking server CallSession on peer stop.
    @Published private(set) var isMuted: Bool = true
    @Published private(set) var speakerPreferred: Bool = true
    @Published private(set) var audioRoute: DirectMediaAudioRoute = .speaker
    @Published private(set) var primaryFeedOverride: DirectMediaFeedKind? = nil
    @Published private(set) var connectedURL: String? = nil
    @Published private(set) var roomName: String? = nil
    @Published private(set) var endNoticeMessage: String? = nil
    @Published private(set) var micErrorMessage: String? = nil
    @Published private(set) var overlayState = DirectMediaOverlayState()
    @Published private(set) var overlayClockMs: Int64 = DirectMediaSessionController.currentTimeMs()
    @Published var transform = DirectMediaStageTransform()

    var onAutoDismiss: (() -> Void)?

    let roomId: String
    let peerName: String
    let initialMode: DirectCallMode
    let myMemberId: String
    let sessionId: String

    private let signaling: DirectMediaSignalingAPI
    private let rtc: DirectMediaRTCClient
    private let heartbeatInterval: TimeInterval
    private let peerLeaveGraceInterval: TimeInterval
    private let autoDismissDelay: TimeInterval
    private var activeJoinTask: Task<Void, Never>?
    private var heartbeatTask: Task<Void, Never>?
    private var overlayTickTask: Task<Void, Never>?
    private var peerLeaveGraceTask: Task<Void, Never>?
    private var autoDismissTask: Task<Void, Never>?
    private var hasObservedRemoteMedia = false
    private var lastServerPeerActive: Bool? = nil
    private var hasLeft = false
    private var exitedViaTakeover = false

    /// Read-only access to the owned RTC client so iOS views always observe the single connected instance.
    var rtcClient: DirectMediaRTCClient { rtc }

    static func currentTimeMs() -> Int64 {
        Int64((Date().timeIntervalSince1970 * 1000.0).rounded())
    }

    init(
        roomId: String,
        peerName: String,
        initialMode: DirectCallMode,
        myMemberId: String = "",
        sessionId: String = "ios-\(UUID().uuidString.lowercased())",
        signaling: DirectMediaSignalingAPI = LiveDirectMediaSignalingAPI(),
        rtc: DirectMediaRTCClient,
        heartbeatInterval: TimeInterval = DirectMediaConstants.heartbeatIntervalSeconds,
        peerLeaveGraceInterval: TimeInterval = DirectMediaConstants.peerLeaveGraceSeconds,
        autoDismissDelay: TimeInterval = DirectMediaConstants.autoDismissDelaySeconds
    ) {
        self.roomId = roomId
        self.peerName = peerName
        self.initialMode = initialMode
        self.myMemberId = myMemberId
        self.sessionId = sessionId
        self.signaling = signaling
        self.rtc = rtc
        self.heartbeatInterval = heartbeatInterval
        self.peerLeaveGraceInterval = peerLeaveGraceInterval
        self.autoDismissDelay = autoDismissDelay

        self.rtc.onPhaseChange = { [weak self] newPhase in
            guard let self else { return }
            self.phase = newPhase
            switch newPhase {
            case .reconnecting:
                self.cancelPeerLeaveGrace()
            case .disconnected, .failed:
                self.cancelPeerLeaveGrace()
                self.clearOverlay()
            default:
                break
            }
        }
        self.rtc.onRemoteTracksChange = { [weak self] snapshot in
            guard let self else { return }
            self.remoteTracks = snapshot
            if snapshot.hasAnyTrack {
                self.hasObservedRemoteMedia = true
                self.cancelPeerLeaveGrace()
            } else if snapshot.hasRemoteParticipant {
                // Peer is still present in LiveKit (e.g. muted mic during voice or switching windows):
                // never falsely kick the viewer solely because audio track is muted.
            } else if self.hasObservedRemoteMedia, self.isMuted, !self.hasLeft, self.phase == .connected {
                self.schedulePeerLeaveGrace()
            }
        }
        self.rtc.onAudioRouteChange = { [weak self] route in
            self?.audioRoute = route
            if route == .speaker {
                self?.speakerPreferred = true
            } else if route == .earpiece {
                self?.speakerPreferred = false
            }
        }
        self.rtc.onDataPacket = { [weak self] data, topic in
            self?.handleIncomingDataPacket(data, topic: topic)
        }
        self.rtc.onRemoteParticipantConnected = { [weak self] in
            self?.cancelPeerLeaveGrace()
        }
        self.rtc.onRemoteParticipantDisconnected = { [weak self] in
            guard let self else { return }
            guard self.isMuted, !self.hasLeft, self.phase == .connected else { return }
            self.schedulePeerLeaveGrace()
        }
    }

    func handleIncomingDataPacket(_ data: Data, topic: String?, nowMs: Int64? = nil) {
        guard let packet = DirectMediaOverlayParser.parse(data: data, topic: topic) else {
            return
        }
        let effectiveNow = nowMs ?? Self.currentTimeMs()
        overlayClockMs = effectiveNow
        overlayState.apply(packet, nowMs: effectiveNow)
        if overlayState.hasActiveItems {
            startOverlayTickIfNeeded()
        } else {
            stopOverlayTick()
        }
    }

    func clearOverlay() {
        stopOverlayTick()
        overlayState.clearAll()
    }

    private func startOverlayTickIfNeeded() {
        guard overlayTickTask == nil else { return }
        overlayTickTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 50_000_000) // 50ms smooth fade/eviction tick
                guard !Task.isCancelled, let self else { break }
                let now = Self.currentTimeMs()
                self.overlayClockMs = now
                self.overlayState.prune(nowMs: now)
                if !self.overlayState.hasActiveItems {
                    self.overlayTickTask = nil
                    break
                }
            }
        }
    }

    private func stopOverlayTick() {
        overlayTickTask?.cancel()
        overlayTickTask = nil
    }

    private func cancelPeerLeaveGrace() {
        peerLeaveGraceTask?.cancel()
        peerLeaveGraceTask = nil
    }

    private func schedulePeerLeaveGrace() {
        guard peerLeaveGraceTask == nil else { return }
        let delay = max(0, peerLeaveGraceInterval)
        peerLeaveGraceTask = Task { [weak self] in
            if delay > 0 {
                try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            }
            guard !Task.isCancelled, let self else { return }
            self.peerLeaveGraceTask = nil
            // Re-verify live connected phase & pure viewer mode after grace window to avoid kicking during reconnects.
            guard !self.hasLeft, self.phase == .connected, self.isMuted else { return }
            let serverConfirmedNoPeer = (self.lastServerPeerActive == false)
            let rtcConfirmedPeerGone = !self.remoteTracks.hasRemoteParticipant && !self.remoteTracks.hasAnyTrack
            guard serverConfirmedNoPeer || rtcConfirmedPeerGone else { return }
            await self.finishWithAutoDismiss(
                notice: self.peerEndedNoticeText,
                reportOffline: true
            )
        }
    }

    private var peerEndedNoticeText: String {
        if initialMode == .screen {
            return DirectMediaConstants.peerEndedScreenShareMessage
        }
        return DirectMediaConstants.peerEndedCallMessage
    }

    private func sendOfflineBestEffort() async {
        let signalingAPI = self.signaling
        let targetRoomId = self.roomId
        let targetSessionId = self.sessionId
        await Task.detached(priority: .utility) {
            _ = try? await signalingAPI.reportPresence(
                roomId: targetRoomId,
                request: .offline(sessionId: targetSessionId)
            )
        }.value
    }

    private func triggerTakeoverExit() {
        guard !hasLeft else { return }
        exitedViaTakeover = true
        activeJoinTask?.cancel()
        activeJoinTask = nil
        Task { [weak self] in
            guard let self else { return }
            // Do not send offline presence on takeover to avoid any race with the newly active session.
            await self.finishWithAutoDismiss(
                notice: DirectMediaConstants.takeoverNoticeMessage,
                reportOffline: false
            )
        }
    }

    private func finishWithAutoDismiss(notice: String, reportOffline: Bool) async {
        guard !hasLeft else { return }
        hasLeft = true
        if !reportOffline {
            exitedViaTakeover = true
        }
        activeJoinTask?.cancel()
        activeJoinTask = nil
        cancelPeerLeaveGrace()
        heartbeatTask?.cancel()
        heartbeatTask = nil
        clearOverlay()
        endNoticeMessage = notice

        if reportOffline {
            await sendOfflineBestEffort()
        }
        await rtc.disconnect()
        phase = .disconnected

        autoDismissTask?.cancel()
        let delay = max(0, autoDismissDelay)
        if delay <= 0 {
            onAutoDismiss?()
            return
        }
        autoDismissTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            guard !Task.isCancelled, let self else { return }
            self.autoDismissTask = nil
            self.onAutoDismiss?()
        }
    }

    func handleServerState(_ state: DirectMediaStateResponse) {
        guard state.roomId == roomId, !hasLeft else { return }

        // Fallback takeover detection: if our memberId is now bound to a different non-empty sessionId,
        // exit gracefully without reporting offline so we never fight the newly active device.
        let trimmedMe = myMemberId.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedMe.isEmpty,
           let selfEntry = state.participants.first(where: { $0.memberId == trimmedMe }),
           !selfEntry.sessionId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
           selfEntry.sessionId != sessionId {
            triggerTakeoverExit()
            return
        }

        let peerActive = state.hasActivePeerMedia(excludingSessionId: sessionId, memberId: myMemberId)
        lastServerPeerActive = peerActive
        if peerActive {
            hasObservedRemoteMedia = true
            cancelPeerLeaveGrace()
            return
        }

        // Only schedule grace auto-exit when actively connected in pure viewer mode (never during
        // connecting/reconnecting or desktop window-switch transients, and never when user unmuted).
        guard phase == .connected, isMuted else { return }
        schedulePeerLeaveGrace()
    }

    func handleTakeover(_ event: DirectMediaTakeoverEvent) {
        guard event.roomId == roomId, event.oldSessionId == sessionId, !hasLeft else { return }
        triggerTakeoverExit()
    }

    var effectivePrimaryFeed: DirectMediaFeedKind? {
        if let override = primaryFeedOverride {
            if override == .screen, remoteTracks.hasScreenTrack { return .screen }
            if override == .camera, remoteTracks.hasCameraTrack { return .camera }
        }
        return remoteTracks.preferredPrimaryFeed
    }

    var secondaryPipFeed: DirectMediaFeedKind? {
        guard remoteTracks.hasBothVideoFeeds, let primary = effectivePrimaryFeed else { return nil }
        return primary == .screen ? .camera : .screen
    }

    func swapPrimaryAndPip() {
        guard remoteTracks.hasBothVideoFeeds else { return }
        primaryFeedOverride = (effectivePrimaryFeed == .screen) ? .camera : .screen
        transform.resetZoom()
    }

    func join() async {
        guard phase == .idle || phase == .disconnected || isFailedPhase else { return }
        activeJoinTask?.cancel()
        hasLeft = false
        exitedViaTakeover = false
        endNoticeMessage = nil
        micErrorMessage = nil
        hasObservedRemoteMedia = false
        lastServerPeerActive = nil
        cancelPeerLeaveGrace()
        autoDismissTask?.cancel()
        autoDismissTask = nil
        phase = .connecting

        let task = Task { [weak self] in
            guard let self else { return }
            await self.performJoin()
        }
        activeJoinTask = task
        await withTaskCancellationHandler {
            await task.value
        } onCancel: {
            task.cancel()
        }
        if activeJoinTask == task {
            activeJoinTask = nil
        }
    }

    private func cleanupAbortedJoin(presenceReported: Bool) async {
        if presenceReported && !exitedViaTakeover {
            await sendOfflineBestEffort()
        }
        await rtc.disconnect()
        if !hasLeft {
            phase = .disconnected
        }
    }

    private func performJoin() async {
        var presenceReported = false
        do {
            // 1. Pre-check transportMode when state endpoint is available to avoid raw 503 on P2P servers
            if let preState = try await signaling.fetchState(roomId: roomId) {
                if hasLeft || Task.isCancelled {
                    await cleanupAbortedJoin(presenceReported: false)
                    return
                }
                guard preState.isLiveKitTransport else {
                    phase = .failed(DirectMediaConstants.unsupportedP2PMessage)
                    return
                }
                let peerActive = preState.hasActivePeerMedia(excludingSessionId: sessionId, memberId: myMemberId)
                lastServerPeerActive = peerActive
                if peerActive {
                    hasObservedRemoteMedia = true
                }
            }

            if hasLeft || Task.isCancelled {
                await cleanupAbortedJoin(presenceReported: false)
                return
            }

            // 2. Report presence (viewer-first: watching=true, audioOn=!isMuted which defaults to false)
            let joinPresence = DirectMediaPresenceRequest(
                sessionId: sessionId,
                cameraOn: false,
                screenOn: false,
                audioOn: !isMuted,
                watching: true
            )
            let presenceState = try await signaling.reportPresence(roomId: roomId, request: joinPresence)
            presenceReported = true

            if hasLeft || Task.isCancelled {
                await cleanupAbortedJoin(presenceReported: true)
                return
            }

            guard presenceState.isLiveKitTransport else {
                await sendOfflineBestEffort()
                phase = .failed(DirectMediaConstants.unsupportedP2PMessage)
                return
            }
            let peerActive = presenceState.hasActivePeerMedia(excludingSessionId: sessionId, memberId: myMemberId)
            lastServerPeerActive = peerActive
            if peerActive {
                hasObservedRemoteMedia = true
            }

            // 3. Request LiveKit SFU short-lived JWT token
            let tokenPayload = try await signaling.fetchLiveKitToken(roomId: roomId)
            if hasLeft || Task.isCancelled {
                await cleanupAbortedJoin(presenceReported: true)
                return
            }
            let targetURL = tokenPayload.resolvedConnectURL
            connectedURL = targetURL
            roomName = tokenPayload.roomName

            // 4. Configure preferred speaker output and connect to LiveKit room
            await rtc.setSpeakerPreferred(speakerPreferred)
            if hasLeft || Task.isCancelled {
                await cleanupAbortedJoin(presenceReported: true)
                return
            }
            try await rtc.connect(url: targetURL, token: tokenPayload.token)
            if hasLeft || Task.isCancelled {
                await cleanupAbortedJoin(presenceReported: true)
                return
            }

            // 5. Never enable microphone automatically when muted (default true).
            if !isMuted {
                do {
                    try await rtc.setMicrophoneEnabled(true)
                } catch {
                    isMuted = true
                    micErrorMessage = DirectMediaConstants.microphonePermissionFailedMessage
                    if !hasLeft {
                        let mutedReq = DirectMediaPresenceRequest(
                            sessionId: sessionId,
                            cameraOn: false,
                            screenOn: false,
                            audioOn: false,
                            watching: true
                        )
                        _ = try? await signaling.reportPresence(roomId: roomId, request: mutedReq)
                    }
                }
                if hasLeft || Task.isCancelled {
                    await cleanupAbortedJoin(presenceReported: true)
                    return
                }
            }

            if phase == .connecting {
                phase = .connected
            }
            startHeartbeat()
        } catch is CancellationError {
            await cleanupAbortedJoin(presenceReported: presenceReported)
        } catch {
            if hasLeft || Task.isCancelled {
                await cleanupAbortedJoin(presenceReported: presenceReported)
            } else {
                if presenceReported && !exitedViaTakeover {
                    await sendOfflineBestEffort()
                }
                await rtc.disconnect()
                phase = .failed(error.localizedDescription)
            }
        }
    }

    func toggleMute() async {
        guard !hasLeft, (phase == .connected || phase == .reconnecting) else { return }
        let nextMuted = !isMuted
        micErrorMessage = nil
        if !nextMuted {
            // Explicitly unmuting: request mic & publish track before flipping state.
            do {
                try await rtc.setMicrophoneEnabled(true)
                isMuted = false
            } catch {
                isMuted = true
                micErrorMessage = DirectMediaConstants.microphonePermissionFailedMessage
                return
            }
        } else {
            isMuted = true
            try? await rtc.setMicrophoneEnabled(false)
        }
        if !hasLeft && (phase == .connected || phase == .reconnecting) {
            let req = DirectMediaPresenceRequest(
                sessionId: sessionId,
                cameraOn: false,
                screenOn: false,
                audioOn: !isMuted,
                watching: true
            )
            _ = try? await signaling.reportPresence(roomId: roomId, request: req)
        }
    }

    func clearMicError() {
        micErrorMessage = nil
    }

    func toggleSpeaker() async {
        let nextPreferred = !speakerPreferred
        speakerPreferred = nextPreferred
        await rtc.setSpeakerPreferred(nextPreferred)
        if audioRoute != .bluetooth && audioRoute != .wiredHeadset {
            audioRoute = nextPreferred ? .speaker : .earpiece
        }
    }

    func toggleLandscape90() {
        transform.toggleLandscape90()
    }

    func leave() async {
        guard !hasLeft else { return }
        hasLeft = true
        activeJoinTask?.cancel()
        activeJoinTask = nil
        cancelPeerLeaveGrace()
        autoDismissTask?.cancel()
        autoDismissTask = nil
        heartbeatTask?.cancel()
        heartbeatTask = nil
        clearOverlay()

        // Always report offline presence in a non-cancelled context and release RTC/audio resources.
        await sendOfflineBestEffort()
        await rtc.disconnect()
        phase = .disconnected
    }

    private var isFailedPhase: Bool {
        if case .failed = phase { return true }
        return false
    }

    private func startHeartbeat() {
        heartbeatTask?.cancel()
        guard heartbeatInterval > 0 else { return }
        let intervalNs = UInt64(heartbeatInterval * 1_000_000_000)
        heartbeatTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: intervalNs)
                guard !Task.isCancelled, let self, !self.hasLeft else { break }
                let req = DirectMediaPresenceRequest(
                    sessionId: self.sessionId,
                    cameraOn: false,
                    screenOn: false,
                    audioOn: !self.isMuted,
                    watching: true
                )
                if let state = try? await self.signaling.reportPresence(roomId: self.roomId, request: req) {
                    self.handleServerState(state)
                }
            }
        }
    }
}

// MARK: - Deterministic Mock RTC Client (for Unit Tests & Simulator UI Tests)

@MainActor
final class MockDirectMediaRTCClient: DirectMediaRTCClient {
    var onPhaseChange: ((DirectMediaConnectionPhase) -> Void)?
    var onRemoteTracksChange: ((DirectMediaRemoteTracksSnapshot) -> Void)?
    var onAudioRouteChange: ((DirectMediaAudioRoute) -> Void)?
    var onDataPacket: ((Data, String?) -> Void)?
    var onRemoteParticipantConnected: (() -> Void)?
    var onRemoteParticipantDisconnected: (() -> Void)?

    private(set) var connectedURLs: [String] = []
    private(set) var connectedTokens: [String] = []
    private(set) var microphoneStates: [Bool] = []
    private(set) var speakerPreferences: [Bool] = []
    private(set) var disconnectCount: Int = 0

    var connectError: Error?
    var microphoneError: Error?
    var initialRemoteTracks: DirectMediaRemoteTracksSnapshot

    init(
        initialRemoteTracks: DirectMediaRemoteTracksSnapshot = DirectMediaRemoteTracksSnapshot(
            hasScreenTrack: true,
            hasCameraTrack: true,
            hasAudioTrack: true,
            hasRemoteParticipant: true,
            remoteParticipantName: "小雨 · MacBook Pro"
        )
    ) {
        self.initialRemoteTracks = initialRemoteTracks
    }

    func connect(url: String, token: String) async throws {
        connectedURLs.append(url)
        connectedTokens.append(token)
        if let connectError {
            onPhaseChange?(.failed(connectError.localizedDescription))
            throw connectError
        }
        onPhaseChange?(.connected)
        onRemoteTracksChange?(initialRemoteTracks)
    }

    func disconnect() async {
        disconnectCount += 1
        onRemoteTracksChange?(.empty)
        onPhaseChange?(.disconnected)
    }

    func setMicrophoneEnabled(_ enabled: Bool) async throws {
        if enabled, let microphoneError {
            throw microphoneError
        }
        microphoneStates.append(enabled)
    }

    func setSpeakerPreferred(_ preferred: Bool) async {
        speakerPreferences.append(preferred)
        onAudioRouteChange?(preferred ? .speaker : .earpiece)
    }

    func simulateAudioRoute(_ route: DirectMediaAudioRoute) {
        onAudioRouteChange?(route)
    }

    func simulatePhase(_ phase: DirectMediaConnectionPhase) {
        onPhaseChange?(phase)
    }

    func simulateRemoteTracks(_ tracks: DirectMediaRemoteTracksSnapshot) {
        onRemoteTracksChange?(tracks)
    }

    func simulateRemoteParticipantConnected() {
        onRemoteParticipantConnected?()
    }

    func simulateRemoteParticipantDisconnected() {
        onRemoteTracksChange?(.empty)
        onRemoteParticipantDisconnected?()
    }

    func simulateDataPacket(_ data: Data, topic: String?) {
        onDataPacket?(data, topic)
    }
}
