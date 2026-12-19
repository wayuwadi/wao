import AVFAudio
import SwiftUI

@MainActor
final class ChatAudio: ObservableObject {
    @Published private(set) var playing: String?
    @Published private(set) var progress = 0.0
    @Published private(set) var speed: Float = 1
    @Published var problem: String?

    func changeSpeed() {
        speed = speed == 1 ? 1.5 : speed == 1.5 ? 2 : 1
        player?.rate = speed
    }
    private var timer: Task<Void, Never>?
    private var player: AVAudioPlayer?
    private let session = AVAudioSession.sharedInstance()

    func play(_ data: Data, id: String) throws {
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
        player?.stop()
        if player != nil { deactivate() }
        player = nil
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
