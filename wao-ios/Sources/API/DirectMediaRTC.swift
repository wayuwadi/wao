import CoreGraphics
import Foundation

// MARK: - Signaling & LiveKit Token DTOs (aligned with DirectMediaController)

enum DirectMediaConstants {
    static let fallbackLiveKitURL = "wss://wao.wayuwa.cn/livekit-rtc"
    static let heartbeatIntervalSeconds: TimeInterval = 12.0
    static let minZoomScale: CGFloat = 1.0
    static let maxZoomScale: CGFloat = 3.0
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
    func reportPresence(roomId: String, request: DirectMediaPresenceRequest) async throws -> DirectMediaStateResponse
    func fetchLiveKitToken(roomId: String) async throws -> LiveKitTokenResponse
}

struct LiveDirectMediaSignalingAPI: DirectMediaSignalingAPI {
    let client: APIClient

    init(client: APIClient = .shared) {
        self.client = client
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
    var remoteParticipantName: String?

    static let empty = DirectMediaRemoteTracksSnapshot(
        hasScreenTrack: false,
        hasCameraTrack: false,
        hasAudioTrack: false,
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
}

@MainActor
protocol DirectMediaRTCClient: AnyObject {
    var onPhaseChange: ((DirectMediaConnectionPhase) -> Void)? { get set }
    var onRemoteTracksChange: ((DirectMediaRemoteTracksSnapshot) -> Void)? { get set }
    var onAudioRouteChange: ((DirectMediaAudioRoute) -> Void)? { get set }
    var onDataPacket: ((Data, String?) -> Void)? { get set }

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
    @Published private(set) var isMuted: Bool = false
    @Published private(set) var speakerPreferred: Bool = true
    @Published private(set) var audioRoute: DirectMediaAudioRoute = .speaker
    @Published private(set) var primaryFeedOverride: DirectMediaFeedKind? = nil
    @Published private(set) var connectedURL: String? = nil
    @Published private(set) var roomName: String? = nil
    @Published private(set) var overlayState = DirectMediaOverlayState()
    @Published private(set) var overlayClockMs: Int64 = DirectMediaSessionController.currentTimeMs()
    @Published var transform = DirectMediaStageTransform()

    let roomId: String
    let peerName: String
    let initialMode: DirectCallMode
    let sessionId: String

    private let signaling: DirectMediaSignalingAPI
    private let rtc: DirectMediaRTCClient
    private let heartbeatInterval: TimeInterval
    private var heartbeatTask: Task<Void, Never>?
    private var overlayTickTask: Task<Void, Never>?
    private var hasLeft = false

    static func currentTimeMs() -> Int64 {
        Int64((Date().timeIntervalSince1970 * 1000.0).rounded())
    }

    init(
        roomId: String,
        peerName: String,
        initialMode: DirectCallMode,
        sessionId: String = "ios-\(UUID().uuidString.lowercased())",
        signaling: DirectMediaSignalingAPI = LiveDirectMediaSignalingAPI(),
        rtc: DirectMediaRTCClient,
        heartbeatInterval: TimeInterval = DirectMediaConstants.heartbeatIntervalSeconds
    ) {
        self.roomId = roomId
        self.peerName = peerName
        self.initialMode = initialMode
        self.sessionId = sessionId
        self.signaling = signaling
        self.rtc = rtc
        self.heartbeatInterval = heartbeatInterval

        self.rtc.onPhaseChange = { [weak self] newPhase in
            guard let self else { return }
            self.phase = newPhase
            switch newPhase {
            case .disconnected, .failed:
                self.clearOverlay()
            default:
                break
            }
        }
        self.rtc.onRemoteTracksChange = { [weak self] snapshot in
            self?.remoteTracks = snapshot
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
        hasLeft = false
        phase = .connecting

        do {
            // 1. Report presence (watching + bidirectional audio, no mobile screen/camera publish in V1)
            let joinPresence = DirectMediaPresenceRequest(
                sessionId: sessionId,
                cameraOn: false,
                screenOn: false,
                audioOn: !isMuted,
                watching: true
            )
            _ = try await signaling.reportPresence(roomId: roomId, request: joinPresence)

            // 2. Request LiveKit SFU short-lived JWT token
            let tokenPayload = try await signaling.fetchLiveKitToken(roomId: roomId)
            let targetURL = tokenPayload.resolvedConnectURL
            connectedURL = targetURL
            roomName = tokenPayload.roomName

            // 3. Configure preferred speaker output and connect to LiveKit room
            await rtc.setSpeakerPreferred(speakerPreferred)
            try await rtc.connect(url: targetURL, token: tokenPayload.token)

            // 4. Enable bidirectional microphone unless muted
            if !isMuted {
                try? await rtc.setMicrophoneEnabled(true)
            }

            if phase == .connecting {
                phase = .connected
            }
            startHeartbeat()
        } catch {
            phase = .failed(error.localizedDescription)
        }
    }

    func toggleMute() async {
        let nextMuted = !isMuted
        isMuted = nextMuted
        try? await rtc.setMicrophoneEnabled(!nextMuted)
        if !hasLeft && (phase == .connected || phase == .reconnecting) {
            let req = DirectMediaPresenceRequest(
                sessionId: sessionId,
                cameraOn: false,
                screenOn: false,
                audioOn: !nextMuted,
                watching: true
            )
            _ = try? await signaling.reportPresence(roomId: roomId, request: req)
        }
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
        heartbeatTask?.cancel()
        heartbeatTask = nil
        clearOverlay()

        // Always report offline presence and release RTC/audio resources.
        _ = try? await signaling.reportPresence(
            roomId: roomId,
            request: .offline(sessionId: sessionId)
        )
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
                _ = try? await self.signaling.reportPresence(roomId: self.roomId, request: req)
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

    private(set) var connectedURLs: [String] = []
    private(set) var connectedTokens: [String] = []
    private(set) var microphoneStates: [Bool] = []
    private(set) var speakerPreferences: [Bool] = []
    private(set) var disconnectCount: Int = 0

    var connectError: Error?
    var initialRemoteTracks: DirectMediaRemoteTracksSnapshot

    init(
        initialRemoteTracks: DirectMediaRemoteTracksSnapshot = DirectMediaRemoteTracksSnapshot(
            hasScreenTrack: true,
            hasCameraTrack: true,
            hasAudioTrack: true,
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
        microphoneStates.append(enabled)
    }

    func setSpeakerPreferred(_ preferred: Bool) async {
        speakerPreferences.append(preferred)
        onAudioRouteChange?(preferred ? .speaker : .earpiece)
    }

    func simulateAudioRoute(_ route: DirectMediaAudioRoute) {
        onAudioRouteChange?(route)
    }

    func simulateRemoteTracks(_ tracks: DirectMediaRemoteTracksSnapshot) {
        onRemoteTracksChange?(tracks)
    }

    func simulateDataPacket(_ data: Data, topic: String?) {
        onDataPacket?(data, topic)
    }
}
