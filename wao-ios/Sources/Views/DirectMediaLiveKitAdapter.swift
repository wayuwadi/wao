import AVFoundation
import SwiftUI

#if canImport(LiveKit)
import LiveKit
#endif

// MARK: - AVAudioSession Route & Interruption Observer
// Delegates actual AVAudioSession category/activation to LiveKit.AudioManager.shared when LiveKit is linked
// so muted viewer playback uses .playback cleanly without competing for AVAudioSession or raising a mic indicator.

@MainActor
final class DirectMediaAudioSessionManager {
    private(set) var speakerPreferred = true
    private var routeObserver: NSObjectProtocol?
    private var interruptionObserver: NSObjectProtocol?
    var onRouteChanged: ((DirectMediaAudioRoute) -> Void)?

    func activate() {
        installObservers()
        applySpeakerPreference(speakerPreferred)
        onRouteChanged?(detectCurrentRoute())
    }

    func setSpeakerPreferred(_ preferred: Bool) {
        self.speakerPreferred = preferred
        applySpeakerPreference(preferred)
        #if !canImport(LiveKit)
        onRouteChanged?(detectCurrentRoute())
        #endif
    }

    func deactivate() {
        removeObservers()
        #if os(iOS) && !canImport(LiveKit)
        let session = AVAudioSession.sharedInstance()
        try? session.overrideOutputAudioPort(.none)
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        #endif
    }

    private func applySpeakerPreference(_ preferred: Bool) {
        #if canImport(LiveKit)
        // Let LiveKit.AudioManager own AVAudioSession configuration (playback-only while muted,
        // playAndRecord only when mic is explicitly enabled), avoiding category races.
        LiveKit.AudioManager.shared.isSpeakerOutputPreferred = preferred
        #elseif os(iOS)
        let session = AVAudioSession.sharedInstance()
        let currentRoute = detectCurrentRoute()
        if currentRoute == .bluetooth || currentRoute == .wiredHeadset {
            try? session.overrideOutputAudioPort(.none)
        } else {
            try? session.overrideOutputAudioPort(preferred ? .speaker : .none)
        }
        #endif
    }

    private func detectCurrentRoute() -> DirectMediaAudioRoute {
        #if os(iOS)
        let outputs = AVAudioSession.sharedInstance().currentRoute.outputs
        for output in outputs {
            switch output.portType {
            case .bluetoothA2DP, .bluetoothHFP, .bluetoothLE:
                return .bluetooth
            case .headphones, .headsetMic, .usbAudio:
                return .wiredHeadset
            case .builtInSpeaker:
                return .speaker
            case .builtInReceiver:
                return .earpiece
            default:
                continue
            }
        }
        #endif
        return speakerPreferred ? .speaker : .earpiece
    }

    private func installObservers() {
        #if os(iOS)
        removeObservers()
        let center = NotificationCenter.default
        routeObserver = center.addObserver(
            forName: AVAudioSession.routeChangeNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                self.onRouteChanged?(self.detectCurrentRoute())
            }
        }
        interruptionObserver = center.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main
        ) { [weak self] notification in
            guard let userInfo = notification.userInfo,
                  let typeRaw = userInfo[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: typeRaw) else {
                return
            }
            if type == .ended {
                Task { @MainActor in
                    guard let self else { return }
                    self.applySpeakerPreference(self.speakerPreferred)
                    self.onRouteChanged?(self.detectCurrentRoute())
                }
            }
        }
        #endif
    }

    private func removeObservers() {
        if let routeObserver {
            NotificationCenter.default.removeObserver(routeObserver)
            self.routeObserver = nil
        }
        if let interruptionObserver {
            NotificationCenter.default.removeObserver(interruptionObserver)
            self.interruptionObserver = nil
        }
    }
}

// MARK: - Production LiveKit RTC Client Adapter

#if canImport(LiveKit)
enum LiveKitDirectMediaError: LocalizedError {
    case notConnected

    var errorDescription: String? {
        switch self {
        case .notConnected:
            return "尚未连接到媒体房间"
        }
    }
}

extension DirectMediaSessionController {
    var liveKitClient: LiveKitDirectMediaClient? {
        rtcClient as? LiveKitDirectMediaClient
    }
}

@MainActor
final class LiveKitDirectMediaClient: DirectMediaRTCClient, ObservableObject {
    var onPhaseChange: ((DirectMediaConnectionPhase) -> Void)?
    var onRemoteTracksChange: ((DirectMediaRemoteTracksSnapshot) -> Void)?
    var onAudioRouteChange: ((DirectMediaAudioRoute) -> Void)?
    var onDataPacket: ((Data, String?) -> Void)?
    var onRemoteParticipantConnected: (() -> Void)?
    var onRemoteParticipantDisconnected: (() -> Void)?

    @Published private(set) var screenVideoTrack: LiveKit.VideoTrack?
    @Published private(set) var cameraVideoTrack: LiveKit.VideoTrack?

    private let audioManager = DirectMediaAudioSessionManager()
    private var room: LiveKit.Room?
    private var delegateProxy: RoomDelegateProxy?

    init() {
        audioManager.onRouteChanged = { [weak self] route in
            self?.onAudioRouteChange?(route)
        }
    }

    func connect(url: String, token: String) async throws {
        audioManager.activate()

        let proxy = RoomDelegateProxy { [weak self] event in
            Task { @MainActor in
                self?.handle(event: event)
            }
        }
        self.delegateProxy = proxy

        let options = LiveKit.RoomOptions(
            adaptiveStream: true,
            dynacast: true
        )
        let room = LiveKit.Room(delegate: proxy, roomOptions: options)
        self.room = room

        try await room.connect(url: url, token: token)
        reconcileRemoteTracks()
        onPhaseChange?(.connected)
    }

    func disconnect() async {
        if let room {
            await room.disconnect()
        }
        room = nil
        delegateProxy = nil
        screenVideoTrack = nil
        cameraVideoTrack = nil
        audioManager.deactivate()
        onRemoteTracksChange?(.empty)
        onPhaseChange?(.disconnected)
    }

    func setMicrophoneEnabled(_ enabled: Bool) async throws {
        guard let room else { throw LiveKitDirectMediaError.notConnected }
        try await room.localParticipant.setMicrophone(enabled: enabled)
    }

    func setSpeakerPreferred(_ preferred: Bool) async {
        audioManager.setSpeakerPreferred(preferred)
    }

    private enum RoomEventProxy: Sendable {
        case connected
        case reconnecting
        case reconnected
        case disconnected(String?)
        case tracksUpdated
        case remoteParticipantConnected
        case remoteParticipantDisconnected
        case dataReceived(Data, String)
    }

    private final class RoomDelegateProxy: NSObject, LiveKit.RoomDelegate, @unchecked Sendable {
        private let emit: @Sendable (RoomEventProxy) -> Void

        init(emit: @escaping @Sendable (RoomEventProxy) -> Void) {
            self.emit = emit
        }

        func roomDidConnect(_ room: LiveKit.Room) {
            emit(.connected)
        }

        func roomIsReconnecting(_ room: LiveKit.Room) {
            emit(.reconnecting)
        }

        func roomDidReconnect(_ room: LiveKit.Room) {
            emit(.reconnected)
        }

        func room(_ room: LiveKit.Room, didDisconnectWithError error: LiveKit.LiveKitError?) {
            emit(.disconnected(error?.localizedDescription))
        }

        func room(_ room: LiveKit.Room, participantDidConnect participant: LiveKit.RemoteParticipant) {
            emit(.remoteParticipantConnected)
            emit(.tracksUpdated)
        }

        func room(_ room: LiveKit.Room, participantDidDisconnect participant: LiveKit.RemoteParticipant) {
            emit(.tracksUpdated)
            emit(.remoteParticipantDisconnected)
        }

        func room(_ room: LiveKit.Room, participant: LiveKit.RemoteParticipant, didSubscribeTrack publication: LiveKit.RemoteTrackPublication) {
            emit(.tracksUpdated)
        }

        func room(_ room: LiveKit.Room, participant: LiveKit.RemoteParticipant, didUnsubscribeTrack publication: LiveKit.RemoteTrackPublication) {
            emit(.tracksUpdated)
        }

        func room(_ room: LiveKit.Room, participant: LiveKit.Participant, trackPublication: LiveKit.TrackPublication, didUpdateIsMuted isMuted: Bool) {
            emit(.tracksUpdated)
        }

        func room(
            _ room: LiveKit.Room,
            participant: LiveKit.RemoteParticipant?,
            didReceiveData data: Data,
            forTopic topic: String,
            encryptionType: LiveKit.EncryptionType
        ) {
            emit(.dataReceived(data, topic))
        }
    }

    private func handle(event: RoomEventProxy) {
        switch event {
        case .connected, .reconnected:
            reconcileRemoteTracks()
            onPhaseChange?(.connected)
        case .reconnecting:
            onPhaseChange?(.reconnecting)
        case .disconnected(let reason):
            screenVideoTrack = nil
            cameraVideoTrack = nil
            onRemoteTracksChange?(.empty)
            if let reason, !reason.isEmpty {
                onPhaseChange?(.failed(reason))
            } else {
                onPhaseChange?(.disconnected)
            }
        case .tracksUpdated:
            reconcileRemoteTracks()
        case .remoteParticipantConnected:
            onRemoteParticipantConnected?()
        case .remoteParticipantDisconnected:
            if let room, room.remoteParticipants.isEmpty {
                onRemoteParticipantDisconnected?()
            }
        case .dataReceived(let data, let topic):
            onDataPacket?(data, topic)
        }
    }

    private func reconcileRemoteTracks() {
        guard let room else { return }
        var foundScreen: LiveKit.VideoTrack?
        var foundCamera: LiveKit.VideoTrack?
        var hasAudio = false
        var remoteName: String?

        for participant in room.remoteParticipants.values {
            if remoteName == nil {
                let candidate = (participant.name ?? participant.identity?.stringValue ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if !candidate.isEmpty {
                    remoteName = candidate
                }
            }
            for publication in participant.videoTracks {
                guard !publication.isMuted, let videoTrack = publication.track as? LiveKit.VideoTrack else { continue }
                if publication.source == .screenShareVideo {
                    foundScreen = videoTrack
                } else if foundCamera == nil {
                    foundCamera = videoTrack
                }
            }
            if participant.audioTracks.contains(where: { !$0.isMuted }) {
                hasAudio = true
            }
        }

        screenVideoTrack = foundScreen
        cameraVideoTrack = foundCamera
        onRemoteTracksChange?(DirectMediaRemoteTracksSnapshot(
            hasScreenTrack: foundScreen != nil,
            hasCameraTrack: foundCamera != nil,
            hasAudioTrack: hasAudio,
            hasRemoteParticipant: !room.remoteParticipants.isEmpty,
            remoteParticipantName: remoteName
        ))
    }
}
#endif

// MARK: - LiveKit Video Surface & Simulator Preview Canvas

#if canImport(LiveKit)
private struct LiveKitObservedVideoSurface: View {
    @ObservedObject var client: LiveKitDirectMediaClient
    let feed: DirectMediaFeedKind
    let isPip: Bool
    let peerName: String
    var overlayState: DirectMediaOverlayState? = nil
    var overlayNowMs: Int64 = 0

    var body: some View {
        if let track = (feed == .screen ? client.screenVideoTrack : client.cameraVideoTrack) {
            SwiftUIVideoView(track, layoutMode: isPip ? .fill : .fit)
                .overlay {
                    if !isPip, feed == .screen, let overlayState, overlayState.hasActiveItems {
                        GeometryReader { proxy in
                            let aspectRatio: CGFloat = {
                                if let dims = track.dimensions, dims.width > 0, dims.height > 0 {
                                    return CGFloat(dims.width) / CGFloat(dims.height)
                                }
                                return proxy.size.height > 0 ? proxy.size.width / proxy.size.height : 16.0 / 9.0
                            }()
                            let fitted = DirectMediaOverlayState.aspectFitRect(
                                container: proxy.size,
                                contentAspectRatio: aspectRatio
                            )
                            DirectMediaAnnotationOverlayView(state: overlayState, nowMs: overlayNowMs)
                                .frame(width: fitted.width, height: fitted.height)
                                .position(x: fitted.midX, y: fitted.midY)
                        }
                        .allowsHitTesting(false)
                    }
                }
        } else {
            // Real-device transition state while LiveKit video track is subscribing or switching:
            // render a calm dark loading surface and never fall back to demo canvases.
            ZStack {
                Color(red: 17/255, green: 20/255, blue: 29/255)
                if isPip {
                    ProgressView()
                        .tint(.white.opacity(0.8))
                        .scaleEffect(0.85)
                } else {
                    VStack(spacing: 10) {
                        ProgressView()
                            .tint(.white)
                        Text(feed == .screen ? "画面加载中..." : "正在加载摄像头画面...")
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(Color.white.opacity(0.74))
                    }
                }
            }
        }
    }
}
#endif

struct DirectMediaVideoSurface: View {
    let feed: DirectMediaFeedKind
    let isPip: Bool
    let peerName: String
    var overlayState: DirectMediaOverlayState? = nil
    var overlayNowMs: Int64 = 0
    #if canImport(LiveKit)
    let liveKitClient: LiveKitDirectMediaClient?
    #endif

    var body: some View {
        #if canImport(LiveKit)
        if let client = liveKitClient {
            LiveKitObservedVideoSurface(
                client: client,
                feed: feed,
                isPip: isPip,
                peerName: peerName,
                overlayState: overlayState,
                overlayNowMs: overlayNowMs
            )
        } else {
            simulatedSurface
        }
        #else
        simulatedSurface
        #endif
    }

    @ViewBuilder
    private var simulatedSurface: some View {
        if feed == .screen {
            SimulatedScreenShareCanvas(
                peerName: peerName,
                overlayState: isPip ? nil : overlayState,
                overlayNowMs: overlayNowMs
            )
        } else {
            SimulatedCameraFeedCanvas(peerName: peerName, isPip: isPip)
        }
    }
}

// MARK: - Read-Only Laser Pointer & Whiteboard Annotation Canvas Overlay

struct DirectMediaAnnotationOverlayView: View {
    let state: DirectMediaOverlayState
    let nowMs: Int64

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let pointerDotColor = Color(red: 255/255, green: 77/255, blue: 109/255) // #FF4D6D
    private static let haloColor = Color(red: 10/255, green: 12/255, blue: 18/255).opacity(0.68)
    private static let badgeBackground = Color(red: 17/255, green: 20/255, blue: 28/255).opacity(0.88)

    var body: some View {
        GeometryReader { proxy in
            let size = proxy.size
            ZStack(alignment: .topLeading) {
                Canvas { context, canvasSize in
                    drawAnnotations(in: &context, size: canvasSize)
                    drawPointer(in: &context, size: canvasSize)
                }

                // Deduplicated compact author corner badges (max 1 per author, auto-fade after 2.5s)
                ForEach(state.deduplicatedAnnotationBadges(at: nowMs), id: \.annotation.id) { entry in
                    if let anchor = badgeAnchor(for: entry.annotation, in: size) {
                        annotationCornerBadge(
                            name: String(entry.annotation.senderName.prefix(6)),
                            dotColor: swiftUIColor(for: entry.annotation.color)
                        )
                        .position(x: anchor.x, y: anchor.y)
                        .opacity(entry.opacity * 0.78)
                    }
                }

                // Sender badge pill for active laser pointer (real-time follow)
                if let pointer = state.activePointer {
                    let alpha = pointer.opacity(at: nowMs)
                    if alpha > 0.01, !pointer.senderName.isEmpty {
                        let px = pointer.x * size.width
                        let py = pointer.y * size.height
                        senderBadge(
                            name: String(pointer.senderName.prefix(4)),
                            dotColor: Self.pointerDotColor
                        )
                        .position(
                            x: min(max(px + 28, 32), max(32, size.width - 36)),
                            y: min(max(py + 18, 16), max(16, size.height - 14))
                        )
                        .opacity(alpha)
                    }
                }
            }
            .frame(width: size.width, height: size.height)
            .clipped()
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .accessibilityIdentifier("directMediaAnnotationOverlay")
    }

    private func swiftUIColor(for color: DirectMediaAnnotationColor) -> Color {
        let rgb = color.rgbComponents
        return Color(red: rgb.red, green: rgb.green, blue: rgb.blue)
    }

    private func annotationCornerBadge(name: String, dotColor: Color) -> some View {
        HStack(spacing: 3.5) {
            Circle()
                .fill(dotColor)
                .frame(width: 5, height: 5)
            Text(name)
                .font(.system(size: 9.5, weight: .semibold))
                .foregroundStyle(.white)
                .lineLimit(1)
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(Self.badgeBackground, in: Capsule())
        .overlay(Capsule().strokeBorder(Color.white.opacity(0.20), lineWidth: 0.65))
    }

    private func senderBadge(name: String, dotColor: Color) -> some View {
        HStack(spacing: 4) {
            Circle()
                .fill(dotColor)
                .frame(width: 6, height: 6)
            Text(name)
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(.white)
                .lineLimit(1)
        }
        .padding(.horizontal, 7)
        .padding(.vertical, 2.5)
        .background(Self.badgeBackground, in: Capsule())
        .overlay(Capsule().strokeBorder(Color.white.opacity(0.22), lineWidth: 0.75))
    }

    private func badgeAnchor(for item: DirectMediaActiveAnnotation, in size: CGSize) -> CGPoint? {
        guard !item.points.isEmpty else { return nil }
        let maxX = item.points.map(\.x).max() ?? 0
        let minY = item.points.map(\.y).min() ?? 0
        // Anchor above the outer trailing edge so left-aligned source text & lower elements stay unobstructed.
        let rawX = maxX * size.width - 10
        let x = min(max(rawX, 26), max(26, size.width - 26))
        let rawY = minY * size.height - 11
        let y = min(max(rawY, 12), max(12, size.height - 12))
        return CGPoint(x: x, y: y)
    }

    private func drawAnnotations(in context: inout GraphicsContext, size: CGSize) {
        for item in state.annotations {
            let alpha = item.opacity(at: nowMs)
            guard alpha > 0.01 else { continue }
            let color = swiftUIColor(for: item.color)

            context.drawLayer { layer in
                layer.opacity = alpha
                switch item.kind {
                case .stroke:
                    let path = strokePath(points: item.points, in: size)
                    layer.stroke(
                        path,
                        with: .color(Self.haloColor),
                        style: StrokeStyle(lineWidth: 6.5, lineCap: .round, lineJoin: .round)
                    )
                    layer.stroke(
                        path,
                        with: .color(color),
                        style: StrokeStyle(lineWidth: 3.2, lineCap: .round, lineJoin: .round)
                    )

                case .rect:
                    guard let rect = item.normalizedRect(in: size) else { return }
                    let rounded = Path(roundedRect: rect, cornerRadius: 8)
                    layer.fill(rounded, with: .color(color.opacity(0.14)))
                    layer.stroke(
                        rounded,
                        with: .color(Self.haloColor),
                        style: StrokeStyle(lineWidth: 6.0, lineJoin: .round)
                    )
                    layer.stroke(
                        rounded,
                        with: .color(color),
                        style: StrokeStyle(lineWidth: 2.8, lineJoin: .round)
                    )

                case .clear:
                    break
                }
            }
        }
    }

    private func drawPointer(in context: inout GraphicsContext, size: CGSize) {
        guard let pointer = state.activePointer else { return }
        let alpha = pointer.opacity(at: nowMs)
        guard alpha > 0.01 else { return }

        let center = CGPoint(x: pointer.x * size.width, y: pointer.y * size.height)
        context.drawLayer { layer in
            layer.opacity = alpha
            if pointer.kind == .pulse {
                let progress = reduceMotion ? 0.45 : pointer.pulseProgress(at: nowMs)
                let ringRadius = 9.0 + progress * 18.0
                let ringAlpha = reduceMotion ? 0.72 : max(0.0, 1.0 - progress * 0.85)
                let ringRect = CGRect(
                    x: center.x - ringRadius,
                    y: center.y - ringRadius,
                    width: ringRadius * 2,
                    height: ringRadius * 2
                )
                layer.stroke(
                    Path(ellipseIn: ringRect),
                    with: .color(Self.pointerDotColor.opacity(ringAlpha * 0.72)),
                    lineWidth: 2.2
                )
            }

            let glowRect = CGRect(x: center.x - 9, y: center.y - 9, width: 18, height: 18)
            layer.fill(Path(ellipseIn: glowRect), with: .color(Self.pointerDotColor.opacity(0.32)))

            let coreRect = CGRect(x: center.x - 5.5, y: center.y - 5.5, width: 11, height: 11)
            layer.fill(Path(ellipseIn: coreRect), with: .color(Self.pointerDotColor))
            layer.stroke(Path(ellipseIn: coreRect), with: .color(.white.opacity(0.85)), lineWidth: 1.2)
        }
    }

    private func strokePath(points: [DirectMediaNormalizedPoint], in size: CGSize) -> Path {
        var path = Path()
        guard points.count >= 2 else { return path }
        let coords = points.map { $0.cgPoint(in: size) }
        path.move(to: coords[0])
        if coords.count == 2 {
            path.addLine(to: coords[1])
            return path
        }
        for i in 1..<(coords.count - 1) {
            let current = coords[i]
            let next = coords[i + 1]
            let mid = CGPoint(x: (current.x + next.x) / 2.0, y: (current.y + next.y) / 2.0)
            path.addQuadCurve(to: mid, control: current)
        }
        if let last = coords.last {
            path.addLine(to: last)
        }
        return path
    }
}

/// High-clarity simulated Mac desktop screen share canvas used in simulator fixture mode
/// (renders realistic workspace layout + fine typography to verify pinch-to-zoom & 90° landscape sharpness).
private struct SimulatedScreenShareCanvas: View {
    let peerName: String
    var overlayState: DirectMediaOverlayState? = nil
    var overlayNowMs: Int64 = 0

    var body: some View {
        ZStack {
            LinearGradient(
                colors: [Color(red: 16/255, green: 20/255, blue: 28/255), Color(red: 22/255, green: 27/255, blue: 38/255)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            VStack(spacing: 0) {
                // Simulated macOS window chrome
                HStack(spacing: 6) {
                    Circle().fill(Color(red: 255/255, green: 95/255, blue: 86/255)).frame(width: 8, height: 8)
                    Circle().fill(Color(red: 255/255, green: 189/255, blue: 46/255)).frame(width: 8, height: 8)
                    Circle().fill(Color(red: 39/255, green: 201/255, blue: 63/255)).frame(width: 8, height: 8)
                    Spacer()
                    Text("WAO · 交互评审稿 v2.4 — \(peerName) 的屏幕")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(Color.white.opacity(0.76))
                        .lineLimit(1)
                    Spacer()
                    Text("1080p · 15fps")
                        .font(.system(size: 10, weight: .medium).monospacedDigit())
                        .foregroundStyle(Color(red: 74/255, green: 222/255, blue: 128/255))
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(Color.white.opacity(0.06))

                // Simulated 2-column code + design review content
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("01 · 留白与对比度核查")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(.white)
                        Text("• 标题与正文间距 12pt，行高 1.45")
                            .font(.system(size: 11))
                            .foregroundStyle(Color.white.opacity(0.82))
                        Text("• 主按钮对比度 7.4:1 (WCAG AA)")
                            .font(.system(size: 11))
                            .foregroundStyle(Color.white.opacity(0.82))
                        Text("• 底部控制胶囊距安全区 14pt")
                            .font(.system(size: 11))
                            .foregroundStyle(Color.white.opacity(0.82))
                        Spacer(minLength: 4)
                        HStack(spacing: 8) {
                            metricChip(title: "RTT", value: "24 ms")
                            metricChip(title: "码率", value: "2.4 Mbps")
                        }
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                    VStack(alignment: .leading, spacing: 6) {
                        Text("DirectMediaStage.swift")
                            .font(.system(size: 11, weight: .semibold, design: .monospaced))
                            .foregroundStyle(Color(red: 147/255, green: 197/255, blue: 253/255))
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
                        Text("scale = clamp(1.0...3.0)")
                            .font(.system(size: 10, design: .monospaced))
                            .foregroundStyle(Color(red: 134/255, green: 239/255, blue: 172/255))
                        Text("rotation = isLandscape ? 90 : 0")
                            .font(.system(size: 10, design: .monospaced))
                            .foregroundStyle(Color(red: 253/255, green: 224/255, blue: 71/255))
                        Text("audio.route = .speaker")
                            .font(.system(size: 10, design: .monospaced))
                            .foregroundStyle(Color.white.opacity(0.78))
                        Spacer(minLength: 4)
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .fill(Color.wao.opacity(0.32))
                            .frame(height: 36)
                            .overlay {
                                Text("LiveKit SFU · 实时同步")
                                    .font(.system(size: 10.5, weight: .semibold))
                                    .foregroundStyle(.white)
                            }
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .background(Color(red: 12/255, green: 15/255, blue: 22/255), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(Color.white.opacity(0.10), lineWidth: 1)
                    )
                }
                .padding(12)
            }
            .aspectRatio(16.0 / 10.0, contentMode: .fit)
            .background(Color(red: 20/255, green: 24/255, blue: 34/255), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(Color.white.opacity(0.14), lineWidth: 1)
            )
            .overlay {
                if let overlayState, overlayState.hasActiveItems {
                    DirectMediaAnnotationOverlayView(state: overlayState, nowMs: overlayNowMs)
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
            }
            .padding(8)
        }
    }

    private func metricChip(title: String, value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.system(size: 9, weight: .medium))
                .foregroundStyle(Color.white.opacity(0.55))
            Text(value)
                .font(.system(size: 11, weight: .semibold).monospacedDigit())
                .foregroundStyle(.white)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 5)
        .background(Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
    }
}

private struct SimulatedCameraFeedCanvas: View {
    let peerName: String
    let isPip: Bool

    var body: some View {
        ZStack {
            LinearGradient(
                colors: [Color(red: 36/255, green: 44/255, blue: 62/255), Color(red: 21/255, green: 26/255, blue: 39/255)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            VStack(spacing: isPip ? 6 : 12) {
                Circle()
                    .fill(Color.wao.opacity(0.32))
                    .frame(width: isPip ? 42 : 76, height: isPip ? 42 : 76)
                    .overlay {
                        Text(String(peerName.prefix(1)))
                            .font(.system(size: isPip ? 18 : 30, weight: .semibold))
                            .foregroundStyle(.white)
                    }
                    .overlay(Circle().strokeBorder(Color.white.opacity(0.28), lineWidth: 1))
                Text(peerName)
                    .font(.system(size: isPip ? 11 : 15, weight: .medium))
                    .foregroundStyle(.white.opacity(0.92))
                    .lineLimit(1)
            }
            if isPip {
                VStack {
                    HStack {
                        Spacer()
                        Image(systemName: "arrow.triangle.2.circlepath")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(.white.opacity(0.85))
                            .padding(5)
                            .background(Color.black.opacity(0.45), in: Circle())
                    }
                    Spacer()
                }
                .padding(6)
            }
        }
    }
}
