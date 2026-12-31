import AVFoundation
import SwiftUI

#if canImport(LiveKit)
import LiveKit
#endif

// MARK: - AVAudioSession Route & Interruption Manager

@MainActor
final class DirectMediaAudioSessionManager {
    private var speakerPreferred = true
    private var routeObserver: NSObjectProtocol?
    private var interruptionObserver: NSObjectProtocol?
    var onRouteChanged: ((DirectMediaAudioRoute) -> Void)?

    func activate(speakerPreferred: Bool) {
        self.speakerPreferred = speakerPreferred
        installObservers()
        applySessionConfiguration(speakerPreferred: speakerPreferred)
        onRouteChanged?(detectCurrentRoute())
    }

    func setSpeakerPreferred(_ preferred: Bool) {
        self.speakerPreferred = preferred
        #if canImport(LiveKit)
        LiveKit.AudioManager.shared.isSpeakerOutputPreferred = preferred
        #endif
        applySessionConfiguration(speakerPreferred: preferred)
        onRouteChanged?(detectCurrentRoute())
    }

    func deactivate() {
        removeObservers()
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        try? session.overrideOutputAudioPort(.none)
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        #endif
    }

    private func applySessionConfiguration(speakerPreferred: Bool) {
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        let options: AVAudioSession.CategoryOptions = [
            .allowBluetoothHFP,
            .allowBluetoothA2DP,
            .defaultToSpeaker
        ]
        try? session.setCategory(.playAndRecord, mode: .voiceChat, options: options)
        try? session.setActive(true)
        let currentRoute = detectCurrentRoute()
        if currentRoute == .bluetooth || currentRoute == .wiredHeadset {
            // Respect external Bluetooth/wired audio routes instead of forcing speaker override.
            try? session.overrideOutputAudioPort(.none)
        } else {
            try? session.overrideOutputAudioPort(speakerPreferred ? .speaker : .none)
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
                    self.applySessionConfiguration(speakerPreferred: self.speakerPreferred)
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
@MainActor
final class LiveKitDirectMediaClient: DirectMediaRTCClient, ObservableObject {
    var onPhaseChange: ((DirectMediaConnectionPhase) -> Void)?
    var onRemoteTracksChange: ((DirectMediaRemoteTracksSnapshot) -> Void)?
    var onAudioRouteChange: ((DirectMediaAudioRoute) -> Void)?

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
        audioManager.activate(speakerPreferred: true)
        LiveKit.AudioManager.shared.isSpeakerOutputPreferred = true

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
        guard let room else { return }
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
            emit(.tracksUpdated)
        }

        func room(_ room: LiveKit.Room, participantDidDisconnect participant: LiveKit.RemoteParticipant) {
            emit(.tracksUpdated)
        }

        func room(_ room: LiveKit.Room, participant: LiveKit.RemoteParticipant, didSubscribeTrack publication: LiveKit.RemoteTrackPublication) {
            emit(.tracksUpdated)
        }

        func room(_ room: LiveKit.Room, participant: LiveKit.RemoteParticipant, didUnsubscribeTrack publication: LiveKit.RemoteTrackPublication) {
            emit(.tracksUpdated)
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
                guard let videoTrack = publication.track as? LiveKit.VideoTrack else { continue }
                if publication.source == .screenShareVideo {
                    foundScreen = videoTrack
                } else if foundCamera == nil {
                    foundCamera = videoTrack
                }
            }
            if !participant.audioTracks.isEmpty {
                hasAudio = true
            }
        }

        screenVideoTrack = foundScreen
        cameraVideoTrack = foundCamera
        onRemoteTracksChange?(DirectMediaRemoteTracksSnapshot(
            hasScreenTrack: foundScreen != nil,
            hasCameraTrack: foundCamera != nil,
            hasAudioTrack: hasAudio,
            remoteParticipantName: remoteName
        ))
    }
}
#endif

// MARK: - LiveKit Video Surface & Simulator Preview Canvas

struct DirectMediaVideoSurface: View {
    let feed: DirectMediaFeedKind
    let isPip: Bool
    let peerName: String
    #if canImport(LiveKit)
    let liveKitClient: LiveKitDirectMediaClient?
    #endif

    var body: some View {
        #if canImport(LiveKit)
        if let client = liveKitClient, let track = (feed == .screen ? client.screenVideoTrack : client.cameraVideoTrack) {
            SwiftUIVideoView(track, layoutMode: isPip ? .fill : .fit)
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
            SimulatedScreenShareCanvas(peerName: peerName)
        } else {
            SimulatedCameraFeedCanvas(peerName: peerName, isPip: isPip)
        }
    }
}

/// High-clarity simulated Mac desktop screen share canvas used in simulator fixture mode
/// (renders realistic workspace layout + fine typography to verify pinch-to-zoom & 90° landscape sharpness).
private struct SimulatedScreenShareCanvas: View {
    let peerName: String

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
