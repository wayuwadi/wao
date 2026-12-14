import SwiftUI
import AVKit

enum CameraProblem: String, Identifiable {
    case unavailable, denied
    var id: String { rawValue }
    var alert: Alert {
        switch self {
        case .unavailable:
            return Alert(title: Text("相机不可用"), message: Text("可以点相册按钮选择照片或视频。"),
                         dismissButton: .default(Text("知道了")))
        case .denied:
            return Alert(title: Text("未允许使用相机"), message: Text("请在设置中允许 WAO 使用相机，或从相册选择照片或视频。"),
                         primaryButton: .default(Text("去设置")) {
                             if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                         }, secondaryButton: .cancel(Text("取消")))
        }
    }
}

enum CameraCapture {
    case photo(Data)
    case movie(ChatMovie)
}

struct ChatCamera: View {
    let finish: (CameraCapture?) -> Void
    @Environment(\.scenePhase) private var phase
    @StateObject private var camera = CaptureController()
    @State private var hold: Task<Void, Never>?
    @State private var started: Date?
    @State private var longPressTriggered = false
    @State private var player: AVPlayer?

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            CameraPreview(session: camera.session).ignoresSafeArea()
            if let captured = camera.result {
                Color.black.ignoresSafeArea()
                switch captured {
                case .photo(let bytes):
                    if let image = UIImage(data: bytes) { Image(uiImage: image).resizable().scaledToFit() }
                case .movie(let movie):
                    VideoPlayer(player: player)
                        .onAppear { player = AVPlayer(url: movie.url); player?.play() }
                        .onDisappear { player?.pause(); player = nil }
                        .padding(.vertical, 90)
                }
            }
            VStack {
                HStack {
                    Button { finish(nil) } label: { Image(systemName: "xmark").frame(width: 46, height: 46) }
                        .accessibilityLabel("关闭相机")
                    Spacer()
                    if camera.state == .ready && hold == nil {
                        Button { camera.flip() } label: { Image(systemName: "camera.rotate").frame(width: 46, height: 46) }
                            .accessibilityLabel("切换摄像头")
                    }
                }.font(.title2)
                Spacer()
                if let error = camera.problem {
                    Text(error).font(.subheadline).padding(12).background(.black.opacity(0.55), in: Capsule())
                }
                if let result = camera.result {
                    HStack {
                        Button("重拍") { player?.pause(); camera.retake() }
                        Spacer()
                        Button("使用") { player?.pause(); finish(result) }.buttonStyle(.borderedProminent)
                    }.padding(18)
                } else {
                    if let started {
                        TimelineView(.periodic(from: started, by: 1)) { context in
                            let seconds = Int(context.date.timeIntervalSince(started))
                            Text(String(format: "%02d:%02d  ·  松开结束", seconds / 60, seconds % 60))
                                .monospacedDigit()
                        }
                    } else {
                        Text(camera.state == .busy ? "正在处理…" : "轻触拍照，长按录像")
                        if camera.silent { Text("麦克风未授权，将录制无声视频").font(.caption) }
                    }
                    shutter
                }
            }.foregroundStyle(.white).padding(16).shadow(color: .black.opacity(0.4), radius: 3)
        }
        .interactiveDismissDisabled()
        .task { camera.start() }
        .onChange(of: phase) { if phase != .active { release(cancel: true) } }
        .onChange(of: camera.state) { if camera.state != .recording { started = nil } }
        .onDisappear { hold?.cancel(); player?.pause(); camera.stop() }
    }

    private var shutter: some View {
        ZStack {
            Circle().stroke(.white, lineWidth: 4).frame(width: 78, height: 78)
            if started != nil { RoundedRectangle(cornerRadius: 8).fill(.red).frame(width: 34, height: 34) }
            else if camera.state == .ready { Circle().fill(.white).frame(width: 66, height: 66) }
            else { ProgressView().tint(.white) }
        }
        .frame(width: 100, height: 100).contentShape(Circle())
        .gesture(DragGesture(minimumDistance: 0).onChanged { _ in
            guard hold == nil, camera.state == .ready else { return }
            hold = Task {
                do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
                guard camera.state == .ready else { return }
                longPressTriggered = true
                started = Date()
                camera.record()
            }
        }.onEnded { _ in release(cancel: false) })
        .accessibilityAddTraits(.isButton)
        .accessibilityLabel("拍照")
        .accessibilityAction { camera.photo() }
        .accessibilityAction(named: "开始或停止录像") {
            if camera.state == .recording { release(cancel: false) }
            else if camera.state == .ready { started = Date(); camera.record() }
        }
    }

    private func release(cancel: Bool) {
        hold?.cancel()
        if camera.state == .recording { camera.endRecording() }
        else if hold != nil && !cancel && !longPressTriggered && camera.state == .ready { camera.photo() }
        hold = nil
        longPressTriggered = false
        started = nil
    }

    // Use ImageIO for library images so a 48 MP source is never drawn at full size.
    nonisolated static func jpeg(_ bytes: Data) async throws -> Data {
        let image = try await ChatPictures.decode(bytes, edge: 1920)
        return try encode(image)
    }

    nonisolated private static func encode(_ image: UIImage) throws -> Data {
        guard var jpeg = image.jpegData(compressionQuality: 0.79) else { throw APIError.invalidResponse }
        if jpeg.count > 900 * 1024, let smaller = image.jpegData(compressionQuality: 0.66) {
            jpeg = smaller
        }
        guard jpeg.count <= 20 * 1024 * 1024 else { throw APIError.server("图片过大") }
        return jpeg
    }
}

private struct CameraPreview: UIViewRepresentable {
    final class Preview: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var preview: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
    }
    let session: AVCaptureSession
    func makeUIView(context: Context) -> Preview {
        let view = Preview()
        view.preview.videoGravity = .resizeAspect
        view.preview.session = session
        return view
    }
    func updateUIView(_ view: Preview, context: Context) {}
}

// Configure, start and stop capture on one queue. Publish UI state on the main thread.
private final class CaptureController: NSObject, ObservableObject, AVCapturePhotoCaptureDelegate,
                                       AVCaptureFileOutputRecordingDelegate {
    enum State { case busy, ready, recording, review, unavailable }
    @Published private(set) var state = State.busy
    @Published private(set) var problem: String?
    @Published private(set) var result: CameraCapture?
    @Published private(set) var silent = false
    let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "cn.wayuwa.wao.camera")
    private let photos = AVCapturePhotoOutput()
    private let movies = AVCaptureMovieFileOutput()
    private var lens: AVCaptureDeviceInput?
    private var microphone: AVCaptureDeviceInput?
    private var finishing = false
    private var closed = false

    func start() {
        queue.async { [self] in
            guard !closed else { return }
            session.beginConfiguration()
            if session.canSetSessionPreset(.hd1280x720) { session.sessionPreset = .hd1280x720 }
            guard install(.back) || install(.front), session.canAddOutput(photos) else {
                session.commitConfiguration()
                unavailable()
                return
            }
            session.addOutput(photos)
            if session.canAddOutput(movies) {
                session.addOutput(movies)
                movies.maxRecordedDuration = CMTime(seconds: 60, preferredTimescale: 600)
            }
            session.commitConfiguration()
            session.startRunning()
            guard session.isRunning else { unavailable(); return }
            DispatchQueue.main.async { [self] in
                silent = AVCaptureDevice.authorizationStatus(for: .audio) != .authorized
                state = .ready
            }
        }
    }

    private func unavailable() {
        DispatchQueue.main.async { [self] in
            problem = "无法启动相机，请关闭后重试"
            state = .unavailable
        }
    }

    private func install(_ position: AVCaptureDevice.Position) -> Bool {
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: position),
              let input = try? AVCaptureDeviceInput(device: device) else { return false }
        if let lens { session.removeInput(lens) }
        guard session.canAddInput(input) else {
            if let lens, session.canAddInput(lens) { session.addInput(lens) }
            return false
        }
        session.addInput(input)
        lens = input
        return true
    }

    func flip() {
        guard state == .ready else { return }
        state = .busy
        queue.async { [self] in
            session.beginConfiguration()
            let switched = install(lens?.device.position == .back ? .front : .back)
            session.commitConfiguration()
            complete(nil, error: switched ? nil : "无法切换摄像头")
        }
    }

    private func portrait(_ output: AVCaptureOutput) -> Bool {
        guard let connection = output.connection(with: .video), connection.isActive else { return false }
        if connection.isVideoRotationAngleSupported(90) { connection.videoRotationAngle = 90 }
        return true
    }

    func photo() {
        guard state == .ready else { return }
        state = .busy
        problem = nil
        queue.async { [self] in
            guard !closed, portrait(photos) else { complete(nil, error: "无法拍照，请重试"); return }
            photos.capturePhoto(with: AVCapturePhotoSettings(), delegate: self)
        }
    }

    func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: Error?) {
        guard error == nil, let data = photo.fileDataRepresentation() else {
            complete(nil, error: "拍照失败，请重试")
            return
        }
        complete(.photo(data))
    }

    func record() {
        guard state == .ready else { return }
        state = .recording
        problem = nil
        queue.async { [self] in
            guard !closed, movies.connection(with: .video) != nil else {
                complete(nil, error: "此设备暂时无法录像")
                return
            }
            if AVCaptureDevice.authorizationStatus(for: .audio) == .authorized {
                guard let device = AVCaptureDevice.default(for: .audio),
                      let input = try? AVCaptureDeviceInput(device: device), session.canAddInput(input) else {
                    complete(nil, error: "麦克风不可用，请重试")
                    return
                }
                session.addInput(input)
                microphone = input
            }
            guard portrait(movies) else { complete(nil, error: "无法开始录像，请重试"); return }
            finishing = false
            let url = URL.temporaryDirectory.appending(path: String.requestID + ".mov")
            movies.startRecording(to: url, recordingDelegate: self)
        }
    }

    func endRecording() {
        state = .busy
        queue.async { [self] in
            finishing = true
            if movies.isRecording { movies.stopRecording() }
        }
    }

    func fileOutput(_ output: AVCaptureFileOutput, didStartRecordingTo fileURL: URL,
                    from connections: [AVCaptureConnection]) {
        // Release can arrive before the first video frame.
        queue.async { [self] in
            if (finishing || closed) && movies.isRecording { movies.stopRecording() }
        }
    }

    func fileOutput(_ output: AVCaptureFileOutput, didFinishRecordingTo url: URL,
                    from connections: [AVCaptureConnection], error: Error?) {
        let movie = ChatMovie(url)
        if let error, (error as NSError).userInfo[AVErrorRecordingSuccessfullyFinishedKey] as? Bool != true {
            complete(nil, error: "录像失败，请按住快门稍久一些再试")
        } else {
            complete(.movie(movie))
        }
    }

    private func complete(_ capture: CameraCapture?, error: String? = nil) {
        queue.async { [self] in
            if let microphone { session.removeInput(microphone); self.microphone = nil }
            guard !closed else { return }
            if capture != nil { session.stopRunning() }
            DispatchQueue.main.async { [self] in
                result = capture
                problem = error
                state = capture == nil ? .ready : .review
            }
        }
    }

    func retake() {
        state = .busy
        result = nil
        queue.async { [self] in
            guard !closed else { return }
            session.startRunning()
            complete(nil)
        }
    }

    func stop() {
        queue.async { [self] in
            closed = true
            if movies.isRecording { movies.stopRecording() }
            session.stopRunning()
        }
    }
}
