import Foundation
import AVFoundation

/// Supported playback rates for WeRead note read-aloud (`0.8× / 1.0× / 1.25× / 1.5×`).
enum WeReadSpeechRate: Double, CaseIterable, Identifiable, Equatable, Sendable {
    case x0_8 = 0.8
    case x1_0 = 1.0
    case x1_25 = 1.25
    case x1_5 = 1.5

    var id: Double { rawValue }

    var label: String {
        switch self {
        case .x0_8: return "0.8×"
        case .x1_0: return "1.0×"
        case .x1_25: return "1.25×"
        case .x1_5: return "1.5×"
        }
    }

    var next: WeReadSpeechRate {
        let all = Self.allCases
        guard let idx = all.firstIndex(of: self) else { return .x1_0 }
        return all[(idx + 1) % all.count]
    }

    /// Maps logical multiplier smoothly onto `AVSpeechUtterance` rate bounds.
    var avSpeechRate: Float {
        let base = AVSpeechUtteranceDefaultSpeechRate
        let mapped: Float
        switch self {
        case .x0_8: mapped = base * 0.86
        case .x1_0: mapped = base
        case .x1_25: mapped = base * 1.12
        case .x1_5: mapped = base * 1.24
        }
        return min(AVSpeechUtteranceMaximumSpeechRate, max(AVSpeechUtteranceMinimumSpeechRate, mapped))
    }
}

struct WeReadSpeechTrack: Equatable, Identifiable, Sendable {
    let id: String
    let chapterTitle: String
    let spokenText: String
    let previewText: String
}

/// Abstracted speech engine so unit tests and `-fixture` UI tests never stall on simulator audio hardware.
protocol WeReadSpeechEngine: AnyObject {
    var onDidFinishUtterance: (() -> Void)? { get set }
    var onDidCancelUtterance: (() -> Void)? { get set }
    func speak(text: String, rate: WeReadSpeechRate, language: String)
    func pause()
    func resume()
    func stop()
}

final class LiveWeReadSpeechEngine: NSObject, WeReadSpeechEngine, AVSpeechSynthesizerDelegate {
    var onDidFinishUtterance: (() -> Void)?
    var onDidCancelUtterance: (() -> Void)?

    private let synthesizer = AVSpeechSynthesizer()

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    func speak(text: String, rate: WeReadSpeechRate, language: String) {
        if synthesizer.isSpeaking || synthesizer.isPaused {
            synthesizer.stopSpeaking(at: .immediate)
        }
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = AVSpeechSynthesisVoice(language: language)
        utterance.rate = rate.avSpeechRate
        synthesizer.speak(utterance)
    }

    func pause() {
        if synthesizer.isSpeaking {
            synthesizer.pauseSpeaking(at: .word)
        }
    }

    func resume() {
        if synthesizer.isPaused {
            synthesizer.continueSpeaking()
        }
    }

    func stop() {
        if synthesizer.isSpeaking || synthesizer.isPaused {
            synthesizer.stopSpeaking(at: .immediate)
        }
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        DispatchQueue.main.async { [weak self] in
            self?.onDidFinishUtterance?()
        }
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        DispatchQueue.main.async { [weak self] in
            self?.onDidCancelUtterance?()
        }
    }
}

/// Deterministic mock engine for unit tests and simulator UI test fixtures.
final class DeterministicMockWeReadSpeechEngine: WeReadSpeechEngine {
    var onDidFinishUtterance: (() -> Void)?
    var onDidCancelUtterance: (() -> Void)?

    private(set) var spokenTexts: [String] = []
    private(set) var spokenRates: [WeReadSpeechRate] = []
    private(set) var isPaused = false
    private(set) var stopCount = 0

    func speak(text: String, rate: WeReadSpeechRate, language: String) {
        isPaused = false
        spokenTexts.append(text)
        spokenRates.append(rate)
    }

    func pause() {
        isPaused = true
    }

    func resume() {
        isPaused = false
    }

    func stop() {
        isPaused = false
        stopCount += 1
    }

    func simulateFinish() {
        onDidFinishUtterance?()
    }
}

@MainActor
final class WeReadSpeechPlayer: ObservableObject {
    enum PlaybackState: Equatable {
        case idle
        case playing
        case paused
    }

    @Published private(set) var state: PlaybackState = .idle
    @Published private(set) var rate: WeReadSpeechRate = .x1_0
    @Published private(set) var currentTrackID: String?
    @Published private(set) var currentIndex: Int = 0
    @Published private(set) var totalCount: Int = 0

    private let engine: WeReadSpeechEngine
    private var tracks: [WeReadSpeechTrack] = []
    private var ignoreNextCancel = false

    var currentTrack: WeReadSpeechTrack? {
        guard state != .idle, currentIndex >= 0, currentIndex < tracks.count else { return nil }
        return tracks[currentIndex]
    }

    var hasNext: Bool {
        state != .idle && currentIndex + 1 < tracks.count
    }

    init(engine: WeReadSpeechEngine) {
        self.engine = engine
        self.engine.onDidFinishUtterance = { [weak self] in
            Task { @MainActor [weak self] in
                self?.handleUtteranceFinished()
            }
        }
        self.engine.onDidCancelUtterance = { [weak self] in
            Task { @MainActor [weak self] in
                self?.handleUtteranceCancelled()
            }
        }
    }

    static func makeDefault() -> WeReadSpeechPlayer {
        #if DEBUG && targetEnvironment(simulator)
        if ProcessInfo.processInfo.arguments.contains("-fixture") {
            return WeReadSpeechPlayer(engine: DeterministicMockWeReadSpeechEngine())
        }
        #endif
        return WeReadSpeechPlayer(engine: LiveWeReadSpeechEngine())
    }

    func play(tracks newTracks: [WeReadSpeechTrack], startingAt index: Int = 0) {
        guard !newTracks.isEmpty else {
            stop()
            return
        }
        let clampedIndex = min(max(0, index), newTracks.count - 1)
        tracks = newTracks
        totalCount = newTracks.count
        speakTrack(at: clampedIndex)
    }

    func togglePlayPause(tracks newTracks: [WeReadSpeechTrack]) {
        switch state {
        case .idle:
            play(tracks: newTracks, startingAt: 0)
        case .playing:
            engine.pause()
            state = .paused
        case .paused:
            engine.resume()
            state = .playing
        }
    }

    func next() {
        guard state != .idle else { return }
        let nextIndex = currentIndex + 1
        if nextIndex < tracks.count {
            speakTrack(at: nextIndex)
        } else {
            stop()
        }
    }

    func stop() {
        if state != .idle {
            ignoreNextCancel = true
            engine.stop()
        }
        state = .idle
        currentTrackID = nil
        currentIndex = 0
        totalCount = 0
        tracks = []
    }

    func cycleRate() {
        setRate(rate.next)
    }

    func setRate(_ newRate: WeReadSpeechRate) {
        guard rate != newRate else { return }
        rate = newRate
        if state == .playing, currentIndex < tracks.count {
            speakTrack(at: currentIndex)
        }
    }

    /// Reconciles active queue when the user changes the search filter.
    func syncTracks(_ updatedTracks: [WeReadSpeechTrack]) {
        guard state != .idle else { return }
        guard let activeID = currentTrackID,
              let newIndex = updatedTracks.firstIndex(where: { $0.id == activeID }) else {
            stop()
            return
        }
        tracks = updatedTracks
        currentIndex = newIndex
        totalCount = updatedTracks.count
    }

    private func speakTrack(at index: Int) {
        guard index >= 0, index < tracks.count else {
            stop()
            return
        }
        let track = tracks[index]
        ignoreNextCancel = (state != .idle)
        currentIndex = index
        currentTrackID = track.id
        totalCount = tracks.count
        state = .playing
        engine.speak(text: track.spokenText, rate: rate, language: "zh-CN")
    }

    private func handleUtteranceFinished() {
        guard state == .playing else { return }
        let nextIndex = currentIndex + 1
        if nextIndex < tracks.count {
            speakTrack(at: nextIndex)
        } else {
            state = .idle
            currentTrackID = nil
            currentIndex = 0
            totalCount = 0
            tracks = []
        }
    }

    private func handleUtteranceCancelled() {
        if ignoreNextCancel {
            ignoreNextCancel = false
            return
        }
    }
}
