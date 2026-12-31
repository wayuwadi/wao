import Foundation

// MARK: - Voice Message Playback Core (Pure & Testable)

enum VoicePlaybackSpeed: Float, CaseIterable, Equatable, Sendable {
    case x1 = 1.0
    case x15 = 1.5
    case x2 = 2.0

    var rate: Float { rawValue }

    var label: String {
        switch self {
        case .x1: return "1.0x"
        case .x15: return "1.5x"
        case .x2: return "2.0x"
        }
    }

    var next: VoicePlaybackSpeed {
        switch self {
        case .x1: return .x15
        case .x15: return .x2
        case .x2: return .x1
        }
    }
}

enum VoicePlaybackMath {
    static func clampProgress(_ value: Double) -> Double {
        guard value.isFinite else { return 0 }
        return min(1, max(0, value))
    }

    static func progress(currentTime: TimeInterval, duration: TimeInterval) -> Double {
        guard duration.isFinite, duration > 0, currentTime.isFinite else { return 0 }
        return clampProgress(currentTime / duration)
    }

    static func targetTime(progress: Double, duration: TimeInterval) -> TimeInterval {
        guard duration.isFinite, duration > 0 else { return 0 }
        return clampProgress(progress) * duration
    }

    static func formatClock(seconds: TimeInterval) -> String {
        let clamped = max(0, Int((seconds.isFinite ? seconds : 0).rounded(.down)))
        let mins = clamped / 60
        let secs = clamped % 60
        return String(format: "%d:%02d", mins, secs)
    }

    static func formatProgressSummary(elapsed: TimeInterval, total: TimeInterval) -> String {
        "\(formatClock(seconds: elapsed)) / \(formatClock(seconds: total))"
    }

    static func parseDurationSeconds(fromFileName fileName: String) -> TimeInterval? {
        let lower = fileName.lowercased()
        guard lower.hasPrefix("voice-") else { return nil }
        let stem = (lower as NSString).deletingPathExtension
        let payload = stem.dropFirst("voice-".count)
        let digits = payload.hasSuffix("s") ? payload.dropLast() : payload
        guard let seconds = Int(digits), seconds > 0 else { return nil }
        return TimeInterval(seconds)
    }
}

// MARK: - Image Gallery Zoom & Swipe-Down Dismiss Core (Pure & Testable)

enum ImageGalleryGestureMath {
    static let minZoomScale: Double = 1.0
    static let maxZoomScale: Double = 4.0
    static let doubleTapZoomScale: Double = 2.5

    static func clampedZoomScale(_ scale: Double) -> Double {
        guard scale.isFinite else { return minZoomScale }
        return min(maxZoomScale, max(minZoomScale, scale))
    }

    static func isZoomed(scale: Double) -> Bool {
        scale.isFinite && scale > 1.01
    }

    static func doubleTapTargetScale(currentScale: Double) -> Double {
        isZoomed(scale: currentScale) ? minZoomScale : doubleTapZoomScale
    }

    static func clampedPanOffset(offset: Double, contentSpan: Double, viewportSpan: Double) -> Double {
        guard offset.isFinite, contentSpan.isFinite, viewportSpan.isFinite else { return 0 }
        let maxOffset = max(0, (contentSpan - viewportSpan) / 2.0)
        return min(maxOffset, max(-maxOffset, offset))
    }

    static func dismissBackdropOpacity(dragOffsetY: Double, maxDistance: Double = 280) -> Double {
        guard dragOffsetY.isFinite, maxDistance > 0 else { return 1.0 }
        let positive = max(0, dragOffsetY)
        let ratio = min(1.0, positive / maxDistance)
        return max(0.15, 1.0 - ratio * 0.85)
    }

    static func dismissPreviewScale(dragOffsetY: Double) -> Double {
        guard dragOffsetY.isFinite else { return 1.0 }
        let positive = max(0, dragOffsetY)
        return max(0.78, 1.0 - min(positive / 1100.0, 0.22))
    }

    static func shouldDismiss(
        translationY: Double,
        translationX: Double,
        predictedEndY: Double,
        isZoomed: Bool
    ) -> Bool {
        guard !isZoomed else { return false }
        guard translationY.isFinite, translationX.isFinite, predictedEndY.isFinite else { return false }
        guard translationY > abs(translationX) * 1.4 else { return false }
        return translationY > 72 || (translationY > 30 && predictedEndY > 180)
    }
}
