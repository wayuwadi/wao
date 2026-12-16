import SwiftUI
import AVFoundation
import WebRTC

// WAO exchanges one complete SDP per direction (no trickle ICE). The endpoint
// ordering must match RoomCall.vue, including when only one side sends video.
@MainActor
final class CallLink {
    let connection: RTCPeerConnection
    private var published = false

    init(factory: RTCPeerConnectionFactory, servers: [CallEndpoint.Server], audio: RTCAudioTrack,
         video: RTCVideoTrack?, receiveVideo: Bool) throws {
        let config = RTCConfiguration()
        config.sdpSemantics = .unifiedPlan
        config.iceServers = servers.map {
            RTCIceServer(urlStrings: [$0.urls], username: $0.username, credential: $0.credential)
        }
        let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        guard let pc = factory.peerConnection(with: config, constraints: constraints, delegate: nil),
              pc.add(audio, streamIds: ["wao"]) != nil else { throw APIError.server("无法初始化通话") }
        connection = pc
        if let video {
            pc.add(video, streamIds: ["wao"])
        } else if receiveVideo {
            let options = RTCRtpTransceiverInit()
            options.direction = .recvOnly
            pc.addTransceiver(of: .video, init: options)
        }
    }

    func sync(_ peer: CallPeer, from endpoint: String, send: (CallSignal) async throws -> Void) async throws {
        let offerer = endpoint < peer.endpoint
        if !published && offerer { try await publish(to: peer.endpoint, send: send) }
        if let sdp = peer.description, connection.remoteDescription == nil {
            try await connection.setRemoteDescription(RTCSessionDescription(type: offerer ? .answer : .offer, sdp: sdp))
        }
        if !published && !offerer && connection.remoteDescription != nil {
            try await publish(to: peer.endpoint, send: send)
        }
    }

    private func publish(to peer: String, send: (CallSignal) async throws -> Void) async throws {
        if connection.localDescription == nil { try await connection.setLocalDescription() }
        for _ in 0..<65 {
            if connection.iceGatheringState == .complete { break }
            try await Task.sleep(for: .milliseconds(100))
        }
        try Task.checkCancellation()
        guard let sdp = connection.localDescription?.sdp else { throw APIError.invalidResponse }
        try await send(CallSignal(recipient: peer, description: sdp))
        published = true
    }
}

@MainActor
final class RoomCall: ObservableObject {
    static let factory: RTCPeerConnectionFactory = {
        RTCInitializeSSL()
        return RTCPeerConnectionFactory(encoderFactory: RTCDefaultVideoEncoderFactory(),
                                         decoderFactory: RTCDefaultVideoDecoderFactory())
    }()
    @Published var status = "等待设备授权"
    @Published var problem: String?
    @Published var connectedAt: Date?
    private var muted = false
    @Published var cameraOff = false
    @Published var local: RTCVideoTrack?
    @Published var remote: [String: RTCVideoTrack] = [:]
    @Published var peers: [CallPeer] = []
    private var capture: RTCCameraVideoCapturer?
    private var cameraSettings: (AVCaptureDevice, AVCaptureDevice.Format)?
    @Published var changingCamera = false
    @Published private(set) var frontCamera = true
    @Published private(set) var speaker = false
    @Published var controlError: String?

    private var audio: RTCAudioTrack?
    private var links: [String: CallLink] = [:]
    private var leave: (() -> Void)?
    private var stopped = false

    var connected: Bool {
        !stopped && links.values.contains { $0.connection.connectionState == .connected }
    }

    func setMuted(_ value: Bool) {
        muted = value
        audio?.isEnabled = !value
    }

    func updateRoute() {
        speaker = AVAudioSession.sharedInstance().currentRoute.outputs.contains { $0.portType == .builtInSpeaker }
    }

    func toggleSpeaker() {
        guard !stopped else { return }
        controlError = nil
        #if DEBUG && targetEnvironment(simulator)
        if ProcessInfo.processInfo.arguments.contains("-fixture") { speaker.toggle(); return }
        #endif
        let rtc = RTCAudioSession.sharedInstance()
        rtc.lockForConfiguration()
        defer { rtc.unlockForConfiguration() }
        do {
            try rtc.overrideOutputAudioPort(speaker ? .none : .speaker)
            updateRoute()
        } catch { controlError = "音频输出切换失败，请在接通后重试" }
    }

    private func camera(at position: AVCaptureDevice.Position) -> (AVCaptureDevice, AVCaptureDevice.Format)? {
        guard let device = RTCCameraVideoCapturer.captureDevices().first(where: { $0.position == position }),
              let format = RTCCameraVideoCapturer.supportedFormats(for: device)
                .filter({ $0.videoSupportedFrameRateRanges.contains(where: { $0.minFrameRate <= 30 && $0.maxFrameRate >= 30 }) })
                .min(by: { abs($0.formatDescription.dimensions.width - 640) < abs($1.formatDescription.dimensions.width - 640) })
        else { return nil }
        return (device, format)
    }

    func flipCamera() {
        guard !changingCamera, !stopped, !cameraOff, let local else { return }
        controlError = nil
        #if DEBUG && targetEnvironment(simulator)
        if ProcessInfo.processInfo.arguments.contains("-fixture") { frontCamera.toggle(); return }
        #endif
        guard let capture, let settings = camera(at: frontCamera ? .back : .front) else {
            controlError = "另一侧摄像头不可用"
            return
        }
        changingCamera = true
        local.isEnabled = false
        Task {
            defer { changingCamera = false }
            await capture.stopCapture()
            guard !stopped, !cameraOff else { return }
            do {
                try await capture.startCapture(with: settings.0, format: settings.1, fps: 30)
                guard !stopped, !cameraOff else { await capture.stopCapture(); return }
                cameraSettings = settings
                frontCamera = settings.0.position == .front
                local.isEnabled = true
            } catch {
                cameraOff = true
                controlError = "切换失败，点打开视频可恢复原摄像头"
            }
        }
    }

    func toggleCamera() {
        guard !changingCamera, !stopped, let local else { return }
        controlError = nil
        cameraOff.toggle()
        local.isEnabled = false
        guard let capture, let (camera, format) = cameraSettings else {
            local.isEnabled = !cameraOff
            return
        }
        changingCamera = true
        Task {
            defer { changingCamera = false }
            guard !stopped else { return }
            if cameraOff {
                await capture.stopCapture()
            } else {
                do {
                    try await capture.startCapture(with: camera, format: format, fps: 30)
                    if stopped || cameraOff { await capture.stopCapture() }
                    else { local.isEnabled = true }
                } catch { cameraOff = true; controlError = "无法打开摄像头，请重试" }
            }
        }
    }

    // Do not automatically resume the camera on return. In-flight camera changes
    // check cameraOff again before enabling their track.
    func pauseVideo() {
        guard !stopped, !cameraOff, let local else { return }
        cameraOff = true
        local.isEnabled = false
        guard !changingCamera, let capture else { return }
        changingCamera = true
        Task {
            await capture.stopCapture()
            changingCamera = false
        }
    }

    func stop() {
        stopped = true
        capture?.stopCapture()
        capture = nil
        cameraSettings = nil
        audio?.isEnabled = false
        local?.isEnabled = false
        links.values.forEach { $0.connection.close() }
        links.removeAll()
        audio = nil
        local = nil
        remote.removeAll()
        leave?()
        leave = nil
    }

    private func prepare(video: Bool) async throws {
        #if DEBUG && targetEnvironment(simulator)
        if ProcessInfo.processInfo.arguments.contains("-fixture") {
            audio = Self.factory.audioTrack(withTrackId: "fixture")
            if video { local = Self.factory.videoTrack(with: Self.factory.videoSource(), trackId: "fixture-camera") }
            return
        }
        #endif
        guard await AVAudioApplication.requestRecordPermission() else {
            throw APIError.server("请在系统设置中允许 WAO 使用麦克风")
        }
        guard !stopped else { throw CancellationError() }
        let config = RTCAudioSessionConfiguration.webRTC()
        // Keep the default route available when the caller turns hands-free off.
        config.categoryOptions.remove(.defaultToSpeaker)
        RTCAudioSessionConfiguration.setWebRTC(config)
        audio = Self.factory.audioTrack(withTrackId: "mic")
        guard video else { return }
        guard await AVCaptureDevice.requestAccess(for: .video) else {
            throw APIError.server("请在系统设置中允许 WAO 使用摄像头，或改用语音通话")
        }
        guard !stopped else { throw CancellationError() }
        guard let (camera, format) = camera(at: .front) else {
            throw APIError.server("前置摄像头不可用，请改用语音通话")
        }
        let source = Self.factory.videoSource()
        let capturer = RTCCameraVideoCapturer(delegate: source)
        capture = capturer
        cameraSettings = (camera, format)
        try await capturer.startCapture(with: camera, format: format, fps: 30)
        guard !stopped else { await capturer.stopCapture(); throw CancellationError() }
        local = Self.factory.videoTrack(with: source, trackId: "camera")
    }

    func run(_ request: CallRequest, api: APIClient, finished: () -> Void) async {
        let room = request.chat.id
        muted = request.muted
        defer { stop() }
        do {
            try await prepare(video: request.video)
            guard let audio, !stopped else { return }
            audio.isEnabled = !muted
            status = "正在加入通话"
            let session = try await api.joinCall(room, video: request.video)
            let id = session.endpoint
            leave = { Task { await api.leaveCall(room, endpoint: id) } }
            var failures = 0
            var disconnected = Date.now
            var hadPeer = false
            while !stopped && !Task.isCancelled {
                do {
                    let list = try await api.pollCall(room, endpoint: id).filter { $0.endpoint != id }
                    guard !stopped else { return }
                    if list.isEmpty && hadPeer { finished(); return }
                    hadPeer = !list.isEmpty
                    peers = list
                    for key in Array(links.keys) where !list.contains(where: { $0.endpoint == key }) {
                        links.removeValue(forKey: key)?.connection.close()
                        remote[key] = nil
                    }
                    // Gather candidates concurrently so a group can't exhaust the 35 s lease.
                    var jobs: [Task<Void, Error>] = []
                    defer { jobs.forEach { $0.cancel() } }
                    for peer in list {
                        let key = peer.endpoint
                        let link = try links[key] ?? CallLink(factory: Self.factory, servers: session.servers,
                                                              audio: audio, video: local, receiveVideo: peer.video)
                        links[key] = link
                        jobs.append(Task {
                            try await link.sync(peer, from: id) { signal in
                                _ = try await api.pollCall(room, endpoint: id, signal: signal)
                            }
                        })
                    }
                    for job in jobs { try await job.value }
                    guard !stopped else { return }
                    for (key, link) in links {
                        if link.connection.connectionState == .failed {
                            throw APIError.server("通话连接失败，请检查网络或中继配置")
                        }
                        if remote[key] == nil {
                            remote[key] = link.connection.receivers.compactMap { $0.track as? RTCVideoTrack }.first
                        }
                    }
                    if connected {
                        if connectedAt == nil {
                            connectedAt = .now
                            updateRoute()
                            if request.video && AVAudioSession.sharedInstance().currentRoute.outputs.first?.portType == .builtInReceiver {
                                toggleSpeaker()
                            }
                        }
                        disconnected = .now
                        status = "通话中"
                    } else {
                        status = list.isEmpty ? "等待对方加入…" : "正在连接…"
                        if Date.now.timeIntervalSince(disconnected) >= 90 { throw APIError.server("未接通，通话已结束") }
                    }
                    failures = 0
                } catch is URLError where failures < 2 {
                    failures += 1
                    status = "网络不稳定，正在重连…"
                }
                try await Task.sleep(for: .seconds(1))
            }
        } catch {
            guard !stopped, !Task.isCancelled else { return }
            problem = (error as? APIError)?.localizedDescription ?? "通话中断，请检查网络和设备后重试"
        }
    }
}
