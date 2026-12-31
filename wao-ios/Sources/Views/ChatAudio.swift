import AVFAudio
import SwiftUI

@MainActor
final class ChatAudio: ObservableObject {
    @Published private(set) var playing: String?
    @Published private(set) var progress = 0.0
    @Published private(set) var currentTime: TimeInterval = 0
    @Published private(set) var duration: TimeInterval = 0
    @Published private(set) var speedPreset: VoicePlaybackSpeed = .x1
    @Published var problem: String?

    var speed: Float { speedPreset.rate }

    private var timer: Task<Void, Never>?
    private var player: AVAudioPlayer?
    private let session = AVAudioSession.sharedInstance()
    private var isScrubbing = false

    func changeSpeed() {
        speedPreset = speedPreset.next
        player?.rate = speedPreset.rate
    }

    func setSpeed(_ preset: VoicePlaybackSpeed) {
        speedPreset = preset
        player?.rate = preset.rate
    }

    func beginScrubbing() {
        isScrubbing = true
    }

    func scrub(to newProgress: Double) {
        let clamped = VoicePlaybackMath.clampProgress(newProgress)
        progress = clamped
        currentTime = VoicePlaybackMath.targetTime(progress: clamped, duration: duration)
    }

    func commitScrub(to newProgress: Double) {
        let clamped = VoicePlaybackMath.clampProgress(newProgress)
        let target = VoicePlaybackMath.targetTime(progress: clamped, duration: duration)
        progress = clamped
        currentTime = target
        if let player {
            player.currentTime = min(max(0, target), max(0, player.duration - 0.05))
            if !player.isPlaying {
                player.rate = speedPreset.rate
                player.play()
            }
        }
        isScrubbing = false
    }

    func play(_ data: Data, id: String, fallbackDuration: TimeInterval = 0) throws {
        stop()
        problem = nil
        do {
            let output = try AVAudioPlayer(data: data)
            output.enableRate = true
            output.rate = speedPreset.rate
            try session.setCategory(.playback)
            try session.setActive(true)
            guard output.play() else { throw APIError.invalidResponse }
            player = output
            playing = id
            duration = output.duration > 0 ? output.duration : max(0, fallbackDuration)
            currentTime = 0
            progress = 0
            isScrubbing = false
            timer = Task { [weak self] in
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .milliseconds(80)) } catch { return }
                    guard let self, let player = self.player else { return }
                    if self.isScrubbing { continue }
                    if !player.isPlaying { self.stop(); return }
                    let total = player.duration > 0 ? player.duration : self.duration
                    self.duration = total
                    self.currentTime = player.currentTime
                    self.progress = VoicePlaybackMath.progress(currentTime: player.currentTime, duration: total)
                }
            }
        } catch {
            deactivate()
            throw error
        }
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
        currentTime = 0
        duration = 0
        isScrubbing = false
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

/// 聊天语音消息播放器：支持播放/停止、1.0x / 1.5x / 2.0x 倍速切换、可拖拽进度条与已播/总时长显示
struct VoiceMessagePlayerView: View {
    let audioID: String
    let fallbackSeconds: TimeInterval?
    let loading: Bool
    let isPlaying: Bool
    let progress: Double
    let currentTime: TimeInterval
    let duration: TimeInterval
    let speedPreset: VoicePlaybackSpeed
    let onTogglePlay: () -> Void
    let onToggleSpeed: () -> Void
    let onBeginScrub: () -> Void
    let onScrub: (Double) -> Void
    let onCommitScrub: (Double) -> Void

    private static let ink = Color(red: 15/255, green: 23/255, blue: 42/255)
    private static let mutedInk = Color(red: 71/255, green: 85/255, blue: 105/255)
    private static let brandSoft = Color(red: 238/255, green: 242/255, blue: 255/255)
    private static let brandBorder = Color(red: 199/255, green: 210/255, blue: 254/255)
    private static let trackBg = Color(red: 203/255, green: 213/255, blue: 225/255)

    private var totalSeconds: TimeInterval {
        if isPlaying && duration > 0 { return duration }
        return fallbackSeconds ?? 0
    }

    private var idleDurationText: String {
        if let sec = fallbackSeconds, sec > 0 {
            return VoicePlaybackMath.formatClock(seconds: sec)
        }
        return "语音"
    }

    var body: some View {
        if isPlaying {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    Button(action: onTogglePlay) {
                        Image(systemName: "stop.circle.fill")
                            .font(.system(size: 26, weight: .semibold))
                            .foregroundStyle(Color.wao)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("停止播放")
                    .accessibilityIdentifier("voiceToggle-\(audioID)")

                    VoiceScrubberBar(
                        progress: progress,
                        trackColor: Self.trackBg,
                        fillColor: Color.wao,
                        onBegin: onBeginScrub,
                        onChange: onScrub,
                        onCommit: onCommitScrub
                    )
                    .frame(minWidth: 112, maxWidth: 156, minHeight: 28, maxHeight: 28)
                    .accessibilityIdentifier("voiceScrubber-\(audioID)")

                    Button(action: onToggleSpeed) {
                        Text(speedPreset.label)
                            .font(.caption.weight(.bold).monospacedDigit())
                            .foregroundStyle(Color.wao)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(Self.brandSoft, in: Capsule())
                            .overlay(Capsule().strokeBorder(Self.brandBorder, lineWidth: 0.85))
                    }
                    .buttonStyle(.plain)
                    .fixedSize()
                    .accessibilityLabel("切换语音倍速，当前 \(speedPreset.label)")
                    .accessibilityIdentifier("voiceSpeedButton")
                }

                HStack(spacing: 6) {
                    Text(VoicePlaybackMath.formatProgressSummary(elapsed: currentTime, total: totalSeconds))
                        .font(.caption2.weight(.semibold).monospacedDigit())
                        .foregroundStyle(Self.ink)
                        .lineLimit(1)
                        .accessibilityIdentifier("voiceTimeLabel-\(audioID)")
                    Spacer(minLength: 4)
                    Text("拖拽进度")
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(Self.mutedInk)
                        .lineLimit(1)
                }
                .padding(.leading, 2)
            }
            .frame(minWidth: 214, maxWidth: 244, alignment: .leading)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("voicePlayerActive-\(audioID)")
        } else {
            Button(action: onTogglePlay) {
                HStack(spacing: 8) {
                    if loading {
                        ProgressView()
                            .controlSize(.small)
                            .tint(Color.wao)
                            .frame(width: 24, height: 24)
                    } else {
                        Image(systemName: "play.circle.fill")
                            .font(.system(size: 24, weight: .semibold))
                            .foregroundStyle(Color.wao)
                    }

                    HStack(spacing: 2.5) {
                        ForEach([8, 14, 10, 17, 12, 16, 9, 13, 11], id: \.self) { height in
                            Capsule()
                                .fill(Color.wao.opacity(0.68))
                                .frame(width: 2.5, height: CGFloat(height))
                        }
                    }
                    .accessibilityHidden(true)

                    Text(idleDurationText)
                        .font(.subheadline.weight(.semibold).monospacedDigit())
                        .foregroundStyle(Self.ink)
                        .lineLimit(1)
                }
                .frame(minHeight: 34)
            }
            .buttonStyle(.plain)
            .disabled(loading)
            .accessibilityLabel("播放语音")
            .accessibilityIdentifier("voiceToggle-\(audioID)")
        }
    }
}

private struct VoiceScrubberBar: View {
    let progress: Double
    let trackColor: Color
    let fillColor: Color
    let onBegin: () -> Void
    let onChange: (Double) -> Void
    let onCommit: (Double) -> Void

    @State private var dragging = false

    var body: some View {
        GeometryReader { geo in
            let width = max(1, geo.size.width)
            let clamped = VoicePlaybackMath.clampProgress(progress)
            let thumbDiameter: CGFloat = dragging ? 14 : 11
            let fillWidth = max(0, min(width, width * clamped))
            let thumbX = max(thumbDiameter / 2, min(width - thumbDiameter / 2, fillWidth))

            ZStack(alignment: .leading) {
                Capsule()
                    .fill(trackColor)
                    .frame(height: 4)

                Capsule()
                    .fill(fillColor)
                    .frame(width: max(4, fillWidth), height: 4)

                Circle()
                    .fill(Color.white)
                    .frame(width: thumbDiameter, height: thumbDiameter)
                    .overlay(Circle().strokeBorder(fillColor, lineWidth: 2))
                    .shadow(color: Color.black.opacity(0.14), radius: 2, y: 1)
                    .position(x: thumbX, y: geo.size.height / 2)
            }
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { value in
                        if !dragging {
                            dragging = true
                            onBegin()
                        }
                        let ratio = VoicePlaybackMath.clampProgress(Double(value.location.x / width))
                        onChange(ratio)
                    }
                    .onEnded { value in
                        let ratio = VoicePlaybackMath.clampProgress(Double(value.location.x / width))
                        dragging = false
                        onCommit(ratio)
                    }
            )
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("语音播放进度")
        .accessibilityValue("\(Int((VoicePlaybackMath.clampProgress(progress) * 100).rounded()))%")
        .accessibilityAdjustableAction { direction in
            let step = 0.1
            let next = direction == .increment ? progress + step : progress - step
            onBegin()
            onCommit(VoicePlaybackMath.clampProgress(next))
        }
    }
}
