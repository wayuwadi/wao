import AVFAudio
import SwiftUI

@MainActor
final class ChatAudio: ObservableObject {
    static let settings: [String: Any] = [
        AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 24000,
        AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 48000
    ]
    @Published private(set) var recording = false
    @Published private(set) var elapsed = 0
    @Published private(set) var playing: String?
    @Published private(set) var progress = 0.0
    @Published private(set) var speed: Float = 1
    @Published var problem: String?

    func changeSpeed() {
        speed = speed == 1 ? 1.5 : speed == 1.5 ? 2 : 1
        player?.rate = speed
    }
    private var timer: Task<Void, Never>?
    private var recorder: AVAudioRecorder?
    private var player: AVAudioPlayer?
    private let session = AVAudioSession.sharedInstance()

    func permission() async -> Bool {
        let granted = await AVAudioApplication.requestRecordPermission()
        problem = granted ? nil : "请在 iPhone 的设置中允许 WAO 使用麦克风"
        return granted
    }

    func begin(limit: @escaping () -> Void) {
        guard !recording else { return }
        stop()
        problem = nil
        let url = URL.temporaryDirectory.appending(path: String.requestID + ".m4a")
        do {
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
            try session.setActive(true)
            let input = try AVAudioRecorder(url: url, settings: Self.settings)
            guard input.record(forDuration: 120) else { throw APIError.invalidResponse }
            recorder = input
            recording = true
            elapsed = 0
            timer = Task { [weak self] in
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
                    guard let self, let recorder = self.recorder else { return }
                    if !recorder.isRecording { limit(); return }
                    self.elapsed = Int(recorder.currentTime)
                }
            }
        } catch {
            try? FileManager.default.removeItem(at: url)
            deactivate()
            problem = "录音不可用，请检查麦克风后重试"
        }
    }

    func finish() -> (Data, Int)? {
        guard let recorder else { return nil }
        recorder.stop()
        defer { stop() }
        do {
            let duration = try AVAudioPlayer(contentsOf: recorder.url).duration
            guard duration >= 0.5 else { problem = "说话时间太短，请重新录制"; return nil }
            return (try Data(contentsOf: recorder.url), Int(ceil(duration)))
        } catch { problem = "录音未能保存，请重新录制"; return nil }
    }

    func play(_ data: Data, id: String) throws {
        guard !recording else { return }
        stop()
        problem = nil
        do {
            let output = try AVAudioPlayer(data: data)
            output.enableRate = true
            output.rate = speed
            try session.setCategory(.playback)
            try session.setActive(true)
            guard output.play() else { throw APIError.invalidResponse }
            player = output
            playing = id
            timer = Task { [weak self] in
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
                    guard let self, let player = self.player else { return }
                    if !player.isPlaying { self.stop(); return }
                    self.progress = player.currentTime / max(0.01, player.duration)
                }
            }
        } catch { deactivate(); throw error }
    }

    private func deactivate() {
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
    }

    func stop() {
        timer?.cancel()
        timer = nil
        if let recorder {
            recorder.stop()
            try? FileManager.default.removeItem(at: recorder.url)
        }
        player?.stop()
        if recorder != nil || player != nil { deactivate() }
        recorder = nil
        player = nil
        recording = false
        playing = nil
        progress = 0
    }
}

struct VoiceLabel: View {
    let title: String
    let playing: Bool
    let progress: Double
    var body: some View {
        HStack(spacing: 7) {
            Image(systemName: playing ? "stop.circle.fill" : "play.circle.fill").font(.title2)
            if playing {
                ProgressView(value: progress).frame(width: 72)
            } else {
                Image(systemName: "waveform").imageScale(.large)
            }
            Text(title).font(.subheadline.monospacedDigit())
        }.foregroundStyle(Color.wao).frame(minHeight: 36)
    }
}
