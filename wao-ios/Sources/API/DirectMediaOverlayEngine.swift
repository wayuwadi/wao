import CoreGraphics
import Foundation

// MARK: - LiveKit DataChannel Read-Only Laser Pointer & Whiteboard Annotation Protocol (Aligned with PR #446 & #454)

enum DirectMediaOverlayConstants {
    static let pointerTopic = "wao.pointer.v1"
    static let annotateTopic = "wao.annotate.v1"
    static let maxPayloadBytes = 2048
    static let maxAnnotationPoints = 60
    static let maxAnnotationItems = 24
    static let maxIdLength = 64
    static let maxSenderNameLength = 24

    static let pointerLifetimeMs: Int64 = 1_200
    static let annotationHoldMs: Int64 = 4_200
    static let annotationFadeMs: Int64 = 800
    static let annotationLifetimeMs: Int64 = annotationHoldMs + annotationFadeMs
    static let annotationBadgeHoldMs: Int64 = 2_500
    static let annotationBadgeFadeMs: Int64 = 400
    static let annotationBadgeLifetimeMs: Int64 = annotationBadgeHoldMs + annotationBadgeFadeMs
}

enum DirectMediaPointerKind: String, Codable, Equatable, Sendable {
    case move
    case pulse
    case clear
}

enum DirectMediaAnnotationKind: String, Codable, Equatable, Sendable {
    case stroke
    case rect
    case clear
}

enum DirectMediaAnnotationColor: String, Codable, CaseIterable, Equatable, Sendable {
    case amber
    case coral
    case indigo

    /// High-contrast RGB aligned with Web `tokens.css` dark stage palette on `#11141D`.
    var rgbComponents: (red: Double, green: Double, blue: Double) {
        switch self {
        case .amber:
            return (245.0 / 255.0, 185.0 / 255.0, 81.0 / 255.0) // #F5B951
        case .coral:
            return (232.0 / 255.0, 110.0 / 255.0, 110.0 / 255.0) // #E86E6E
        case .indigo:
            return (124.0 / 255.0, 142.0 / 255.0, 255.0 / 255.0) // #7C8EFF
        }
    }

    var hexString: String {
        switch self {
        case .amber: return "#F5B951"
        case .coral: return "#E86E6E"
        case .indigo: return "#7C8EFF"
        }
    }
}

struct DirectMediaNormalizedPoint: Equatable, Sendable {
    let x: Double
    let y: Double

    func cgPoint(in size: CGSize) -> CGPoint {
        CGPoint(x: x * size.width, y: y * size.height)
    }
}

struct DirectMediaPointerPayload: Equatable, Sendable {
    let v: Int
    let kind: DirectMediaPointerKind
    let x: Double
    let y: Double
    let senderName: String
    let ts: Int64
}

struct DirectMediaAnnotationPayload: Equatable, Sendable {
    let v: Int
    let id: String
    let kind: DirectMediaAnnotationKind
    let color: DirectMediaAnnotationColor
    let points: [DirectMediaNormalizedPoint]
    let senderName: String
    let ts: Int64
}

enum DirectMediaOverlayPacket: Equatable, Sendable {
    case pointer(DirectMediaPointerPayload)
    case annotation(DirectMediaAnnotationPayload)
}

// MARK: - Strict Defensive Parser

enum DirectMediaOverlayParser {
    /// Parses incoming LiveKit DataPacket strictly against whitelist topics, byte cap, point count,
    /// normalized `[0, 1]` bounds, and enum values. Returns `nil` (silently drops) on any violation.
    static func parse(data: Data, topic: String?) -> DirectMediaOverlayPacket? {
        guard let topic,
              topic == DirectMediaOverlayConstants.pointerTopic || topic == DirectMediaOverlayConstants.annotateTopic else {
            return nil
        }
        guard !data.isEmpty, data.count <= DirectMediaOverlayConstants.maxPayloadBytes else {
            return nil
        }
        guard let rawObject = try? JSONSerialization.jsonObject(with: data, options: []),
              let dict = rawObject as? [String: Any] else {
            return nil
        }

        if topic == DirectMediaOverlayConstants.pointerTopic {
            return parsePointer(dict).map(DirectMediaOverlayPacket.pointer)
        } else {
            return parseAnnotation(dict).map(DirectMediaOverlayPacket.annotation)
        }
    }

    private static func isBoolNumber(_ value: Any) -> Bool {
        guard let num = value as? NSNumber else { return false }
        return CFGetTypeID(num) == CFBooleanGetTypeID()
    }

    private static func finiteDouble(_ value: Any?) -> Double? {
        guard let value, !isBoolNumber(value), let num = value as? NSNumber else { return nil }
        let d = num.doubleValue
        return d.isFinite ? d : nil
    }

    private static func exactInt(_ value: Any?) -> Int? {
        guard let d = finiteDouble(value), d.rounded() == d else { return nil }
        return Int(d)
    }

    private static func exactInt64(_ value: Any?) -> Int64? {
        guard let d = finiteDouble(value) else { return nil }
        guard d >= Double(Int64.min / 2), d <= Double(Int64.max / 2) else { return nil }
        return Int64(d.rounded())
    }

    private static func isNormalized(_ value: Double) -> Bool {
        value.isFinite && value >= 0.0 && value <= 1.0
    }

    private static func parsePointer(_ dict: [String: Any]) -> DirectMediaPointerPayload? {
        guard exactInt(dict["v"]) == 1 else { return nil }
        guard let kindRaw = dict["kind"] as? String,
              let kind = DirectMediaPointerKind(rawValue: kindRaw) else {
            return nil
        }
        guard let x = finiteDouble(dict["x"]), isNormalized(x),
              let y = finiteDouble(dict["y"]), isNormalized(y) else {
            return nil
        }
        guard let senderNameRaw = dict["senderName"] as? String,
              let ts = exactInt64(dict["ts"]) else {
            return nil
        }

        let sender = String(senderNameRaw.trimmed.prefix(DirectMediaOverlayConstants.maxSenderNameLength))
        return DirectMediaPointerPayload(
            v: 1,
            kind: kind,
            x: x,
            y: y,
            senderName: sender,
            ts: ts
        )
    }

    private static func parseAnnotation(_ dict: [String: Any]) -> DirectMediaAnnotationPayload? {
        guard exactInt(dict["v"]) == 1 else { return nil }
        guard let rawId = dict["id"] as? String else { return nil }
        let id = rawId.trimmed
        guard !id.isEmpty, id.count <= DirectMediaOverlayConstants.maxIdLength else { return nil }

        guard let kindRaw = dict["kind"] as? String,
              let kind = DirectMediaAnnotationKind(rawValue: kindRaw) else {
            return nil
        }
        guard let colorRaw = dict["color"] as? String,
              let color = DirectMediaAnnotationColor(rawValue: colorRaw) else {
            return nil
        }
        guard let rawPoints = dict["points"] as? [Any],
              let senderNameRaw = dict["senderName"] as? String,
              let ts = exactInt64(dict["ts"]) else {
            return nil
        }

        var points: [DirectMediaNormalizedPoint] = []
        if kind == .clear {
            guard rawPoints.isEmpty else { return nil }
        } else {
            guard rawPoints.count >= 2,
                  rawPoints.count <= DirectMediaOverlayConstants.maxAnnotationPoints else {
                return nil
            }
            points.reserveCapacity(rawPoints.count)
            for item in rawPoints {
                guard let pair = item as? [Any], pair.count == 2,
                      let x = finiteDouble(pair[0]), isNormalized(x),
                      let y = finiteDouble(pair[1]), isNormalized(y) else {
                    return nil
                }
                points.append(DirectMediaNormalizedPoint(x: x, y: y))
            }
        }

        let sender = String(senderNameRaw.trimmed.prefix(DirectMediaOverlayConstants.maxSenderNameLength))
        return DirectMediaAnnotationPayload(
            v: 1,
            id: id,
            kind: kind,
            color: color,
            points: points,
            senderName: sender,
            ts: ts
        )
    }
}

// MARK: - Deterministic Overlay State & Lifecycle Engine

struct DirectMediaActivePointer: Equatable, Sendable {
    let kind: DirectMediaPointerKind
    let x: Double
    let y: Double
    let senderName: String
    let receivedAtMs: Int64
    let expiresAtMs: Int64

    func opacity(at nowMs: Int64) -> Double {
        guard nowMs < expiresAtMs else { return 0.0 }
        let elapsed = max(0, nowMs - receivedAtMs)
        let total = max(1, expiresAtMs - receivedAtMs)
        let progress = Double(elapsed) / Double(total)
        if progress <= 0.70 { return 1.0 }
        return max(0.0, min(1.0, (1.0 - progress) / 0.30))
    }

    func pulseProgress(at nowMs: Int64) -> Double {
        let elapsed = max(0, nowMs - receivedAtMs)
        let total = max(1, expiresAtMs - receivedAtMs)
        return max(0.0, min(1.0, Double(elapsed) / Double(total)))
    }
}

struct DirectMediaActiveAnnotation: Equatable, Identifiable, Sendable {
    let id: String
    let kind: DirectMediaAnnotationKind
    let color: DirectMediaAnnotationColor
    let points: [DirectMediaNormalizedPoint]
    let senderName: String
    let receivedAtMs: Int64
    let fadeStartAtMs: Int64
    let expiresAtMs: Int64

    func isFading(at nowMs: Int64) -> Bool {
        nowMs >= fadeStartAtMs && nowMs < expiresAtMs
    }

    func opacity(at nowMs: Int64) -> Double {
        guard nowMs < expiresAtMs else { return 0.0 }
        if nowMs <= fadeStartAtMs { return 1.0 }
        let fadeDuration = max(1, expiresAtMs - fadeStartAtMs)
        let remaining = max(0, expiresAtMs - nowMs)
        return max(0.0, min(1.0, Double(remaining) / Double(fadeDuration)))
    }

    /// Author corner badge holds for 2.5s after stroke completion, then fades out smoothly.
    func badgeOpacity(at nowMs: Int64) -> Double {
        let strokeAlpha = opacity(at: nowMs)
        guard strokeAlpha > 0.0 else { return 0.0 }
        let badgeFadeStart = receivedAtMs + DirectMediaOverlayConstants.annotationBadgeHoldMs
        let badgeExpire = receivedAtMs + DirectMediaOverlayConstants.annotationBadgeLifetimeMs
        guard nowMs < badgeExpire else { return 0.0 }
        if nowMs <= badgeFadeStart { return strokeAlpha }
        let fadeDuration = max(1, badgeExpire - badgeFadeStart)
        let remaining = max(0, badgeExpire - nowMs)
        let badgeAlpha = max(0.0, min(1.0, Double(remaining) / Double(fadeDuration)))
        return min(strokeAlpha, badgeAlpha)
    }

    /// Computes the bounding rect from the first and last point for `.rect` annotations.
    func normalizedRect(in size: CGSize) -> CGRect? {
        guard kind == .rect, let first = points.first, let last = points.last, points.count >= 2 else {
            return nil
        }
        let minX = min(first.x, last.x) * size.width
        let minY = min(first.y, last.y) * size.height
        let maxX = max(first.x, last.x) * size.width
        let maxY = max(first.y, last.y) * size.height
        return CGRect(
            x: minX,
            y: minY,
            width: max(2.0, maxX - minX),
            height: max(2.0, maxY - minY)
        )
    }
}

struct DirectMediaOverlayState: Equatable, Sendable {
    var activePointer: DirectMediaActivePointer? = nil
    var annotations: [DirectMediaActiveAnnotation] = []

    var hasActiveItems: Bool {
        activePointer != nil || !annotations.isEmpty
    }

    mutating func apply(_ packet: DirectMediaOverlayPacket, nowMs: Int64) {
        switch packet {
        case .pointer(let payload):
            if payload.kind == .clear {
                activePointer = nil
                return
            }
            activePointer = DirectMediaActivePointer(
                kind: payload.kind,
                x: payload.x,
                y: payload.y,
                senderName: payload.senderName,
                receivedAtMs: nowMs,
                expiresAtMs: nowMs + DirectMediaOverlayConstants.pointerLifetimeMs
            )

        case .annotation(let payload):
            if payload.kind == .clear {
                annotations.removeAll()
                return
            }
            annotations.removeAll { $0.id == payload.id }
            while annotations.count >= DirectMediaOverlayConstants.maxAnnotationItems {
                annotations.removeFirst()
            }
            let item = DirectMediaActiveAnnotation(
                id: payload.id,
                kind: payload.kind,
                color: payload.color,
                points: payload.points,
                senderName: payload.senderName,
                receivedAtMs: nowMs,
                fadeStartAtMs: nowMs + DirectMediaOverlayConstants.annotationHoldMs,
                expiresAtMs: nowMs + DirectMediaOverlayConstants.annotationLifetimeMs
            )
            annotations.append(item)
        }
    }

    mutating func prune(nowMs: Int64) {
        if let pointer = activePointer, nowMs >= pointer.expiresAtMs {
            activePointer = nil
        }
        annotations.removeAll { nowMs >= $0.expiresAtMs }
    }

    mutating func clearAll() {
        activePointer = nil
        annotations.removeAll()
    }

    /// Deduplicates annotation author badges so each sender keeps at most 1 badge on their latest
    /// active annotation, and auto-hides badges once their 2.5s + fade window elapses.
    func deduplicatedAnnotationBadges(at nowMs: Int64) -> [(annotation: DirectMediaActiveAnnotation, opacity: Double)] {
        var latestBySender: [String: (index: Int, annotation: DirectMediaActiveAnnotation, opacity: Double)] = [:]
        for (idx, item) in annotations.enumerated() {
            let sender = item.senderName.trimmed
            guard !sender.isEmpty else { continue }
            let alpha = item.badgeOpacity(at: nowMs)
            guard alpha > 0.01 else { continue }
            if let existing = latestBySender[sender] {
                if item.receivedAtMs >= existing.annotation.receivedAtMs {
                    latestBySender[sender] = (idx, item, alpha)
                }
            } else {
                latestBySender[sender] = (idx, item, alpha)
            }
        }
        return latestBySender.values
            .sorted { $0.index < $1.index }
            .map { ($0.annotation, $0.opacity) }
    }

    /// Computes the aspect-fit rectangle inside a container so `[0, 1]` overlay coordinates
    /// align pixel-for-pixel with the rendered video content.
    static func aspectFitRect(container: CGSize, contentAspectRatio: CGFloat) -> CGRect {
        guard container.width > 0, container.height > 0,
              contentAspectRatio.isFinite, contentAspectRatio > 0 else {
            return CGRect(origin: .zero, size: container)
        }
        let containerRatio = container.width / container.height
        if containerRatio > contentAspectRatio {
            let height = container.height
            let width = height * contentAspectRatio
            return CGRect(x: (container.width - width) / 2.0, y: 0, width: width, height: height)
        } else {
            let width = container.width
            let height = width / contentAspectRatio
            return CGRect(x: 0, y: (container.height - height) / 2.0, width: width, height: height)
        }
    }

    /// Deterministic demo packets (amber stroke, coral rounded rect, indigo stroke, laser pointer pulse)
    /// used in simulator UI test demo mode to exercise the full parser + overlay canvas pipeline.
    static func demoPackets(nowMs: Int64) -> [(topic: String, data: Data)] {
        let items: [(String, [String: Any])] = [
            (DirectMediaOverlayConstants.annotateTopic, [
                "v": 1,
                "id": "demo-rect-coral",
                "kind": "rect",
                "color": "coral",
                "points": [[0.06, 0.22], [0.47, 0.66]],
                "senderName": "小雨",
                "ts": nowMs
            ]),
            (DirectMediaOverlayConstants.annotateTopic, [
                "v": 1,
                "id": "demo-stroke-amber",
                "kind": "stroke",
                "color": "amber",
                "points": [
                    [0.54, 0.44], [0.64, 0.41], [0.76, 0.44], [0.88, 0.42]
                ],
                "senderName": "小雨",
                "ts": nowMs
            ]),
            (DirectMediaOverlayConstants.annotateTopic, [
                "v": 1,
                "id": "demo-stroke-indigo",
                "kind": "stroke",
                "color": "indigo",
                "points": [
                    [0.54, 0.72], [0.66, 0.76], [0.78, 0.73], [0.90, 0.77]
                ],
                "senderName": "阿林",
                "ts": nowMs
            ]),
            (DirectMediaOverlayConstants.pointerTopic, [
                "v": 1,
                "kind": "pulse",
                "x": 0.36,
                "y": 0.80,
                "senderName": "小雨",
                "ts": nowMs
            ])
        ]
        return items.compactMap { topic, dict in
            guard let data = try? JSONSerialization.data(withJSONObject: dict) else { return nil }
            return (topic, data)
        }
    }
}
