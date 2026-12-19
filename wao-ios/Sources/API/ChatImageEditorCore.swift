import Foundation
import CoreGraphics
import CoreImage
import CoreText
import ImageIO
import UniformTypeIdentifiers

// MARK: - Export & Inspection Models

enum ChatImageExportMode: String, Codable, Equatable, Sendable {
    case standard
    case original
}

struct ChatImageExportOptions: Equatable, Sendable {
    var mode: ChatImageExportMode
    var standardMaxLongEdge: Int
    var standardJPEGQuality: CGFloat
    var originalJPEGQuality: CGFloat
    var maxBytes: Int

    init(
        mode: ChatImageExportMode = .standard,
        standardMaxLongEdge: Int = 1920,
        standardJPEGQuality: CGFloat = 0.82,
        originalJPEGQuality: CGFloat = 0.95,
        maxBytes: Int = DraftMedia.maxBytes
    ) {
        self.mode = mode
        self.standardMaxLongEdge = standardMaxLongEdge
        self.standardJPEGQuality = standardJPEGQuality
        self.originalJPEGQuality = originalJPEGQuality
        self.maxBytes = maxBytes
    }
}

struct ChatImageInfo: Equatable, Sendable {
    let pixelWidth: Int
    let pixelHeight: Int
    let byteCount: Int
    let hasAlpha: Bool
    let isPNG: Bool
    let isJPEG: Bool
    let orientation: CGImagePropertyOrientation
}

struct ChatImageExportResult: Equatable, Sendable {
    let data: Data
    let pixelWidth: Int
    let pixelHeight: Int
    let mediaType: String
    let fileExtension: String
    let isOriginal: Bool
}

// MARK: - Editor Geometry & Color Primitives

struct EditorColor: Codable, Equatable, Hashable, Sendable {
    var red: CGFloat
    var green: CGFloat
    var blue: CGFloat
    var alpha: CGFloat

    init(red: CGFloat, green: CGFloat, blue: CGFloat, alpha: CGFloat = 1) {
        self.red = red
        self.green = green
        self.blue = blue
        self.alpha = alpha
    }

    var cgColor: CGColor {
        CGColor(colorSpace: CGColorSpaceCreateDeviceRGB(), components: [red, green, blue, alpha])
            ?? CGColor(gray: 1, alpha: 1)
    }

    /// Relative luminance for picking high-contrast text color inside capsule backgrounds.
    var isLight: Bool {
        (0.299 * red + 0.587 * green + 0.114 * blue) > 0.65
    }

    static let red = EditorColor(red: 0.98, green: 0.318, blue: 0.318)      // #FA5151
    static let yellow = EditorColor(red: 1.0, green: 0.765, blue: 0.0)     // #FFC300
    static let green = EditorColor(red: 0.027, green: 0.757, blue: 0.376)  // #07C160
    static let blue = EditorColor(red: 0.063, green: 0.682, blue: 1.0)     // #10AEFF
    static let white = EditorColor(red: 1.0, green: 1.0, blue: 1.0)        // #FFFFFF
    static let black = EditorColor(red: 0.098, green: 0.098, blue: 0.098)  // #191919

    static let palette: [EditorColor] = [.red, .yellow, .green, .blue, .white, .black]
}

struct NormalizedPoint: Codable, Equatable, Sendable {
    var x: CGFloat
    var y: CGFloat

    func clamped() -> NormalizedPoint {
        NormalizedPoint(x: min(max(x, 0), 1), y: min(max(y, 0), 1))
    }

    /// Rotates a top-left normalized point 90 degrees clockwise.
    func rotated90Clockwise() -> NormalizedPoint {
        NormalizedPoint(x: 1 - y, y: x)
    }
}

enum CropAspectPreset: String, CaseIterable, Codable, Equatable, Identifiable, Sendable {
    case free
    case square
    case fourByThree
    case sixteenByNine
    case threeByFour

    var id: String { rawValue }

    var title: String {
        switch self {
        case .free: return "自由"
        case .square: return "1:1"
        case .fourByThree: return "4:3"
        case .sixteenByNine: return "16:9"
        case .threeByFour: return "3:4"
        }
    }

    /// Desired width / height pixel aspect ratio, or nil for freeform.
    var ratio: CGFloat? {
        switch self {
        case .free: return nil
        case .square: return 1.0
        case .fourByThree: return 4.0 / 3.0
        case .sixteenByNine: return 16.0 / 9.0
        case .threeByFour: return 3.0 / 4.0
        }
    }
}

struct NormalizedRect: Codable, Equatable, Sendable {
    var x: CGFloat
    var y: CGFloat
    var width: CGFloat
    var height: CGFloat

    static let full = NormalizedRect(x: 0, y: 0, width: 1, height: 1)

    var maxX: CGFloat { x + width }
    var maxY: CGFloat { y + height }
    var midX: CGFloat { x + width / 2 }
    var midY: CGFloat { y + height / 2 }

    var isFull: Bool {
        abs(x) < 0.0005 && abs(y) < 0.0005 && abs(width - 1) < 0.0005 && abs(height - 1) < 0.0005
    }

    /// Clamps coordinates strictly inside [0, 1] x [0, 1] with a minimum side length.
    func clamped(minSide: CGFloat = 0.08) -> NormalizedRect {
        let floorSide = min(max(minSide, 0.01), 1.0)
        var w = width.isFinite ? width : 1
        var h = height.isFinite ? height : 1
        var nx = x.isFinite ? x : 0
        var ny = y.isFinite ? y : 0

        w = min(max(w, floorSide), 1.0)
        h = min(max(h, floorSide), 1.0)
        nx = min(max(nx, 0), 1.0 - w)
        ny = min(max(ny, 0), 1.0 - h)
        return NormalizedRect(x: nx, y: ny, width: w, height: h)
    }

    /// Rotates a top-left normalized rect 90 degrees clockwise.
    func rotated90Clockwise() -> NormalizedRect {
        NormalizedRect(x: 1 - (y + height), y: x, width: height, height: width).clamped(minSide: 0.01)
    }

    /// Computes the largest centered crop rect matching `targetAspect` (width / height) on an image with `imageAspect`.
    static func fitted(targetAspect: CGFloat, imageAspect: CGFloat, inside bounds: NormalizedRect = .full) -> NormalizedRect {
        guard targetAspect > 0, imageAspect > 0 else { return bounds.clamped() }
        let safeBounds = bounds.clamped()
        let boundsPixelAspect = (safeBounds.width * imageAspect) / max(safeBounds.height, 0.0001)
        let w: CGFloat
        let h: CGFloat
        if boundsPixelAspect >= targetAspect {
            // Height-constrained
            h = safeBounds.height
            w = h * (targetAspect / imageAspect)
        } else {
            // Width-constrained
            w = safeBounds.width
            h = w * (imageAspect / targetAspect)
        }
        let cx = safeBounds.midX
        let cy = safeBounds.midY
        return NormalizedRect(x: cx - w / 2, y: cy - h / 2, width: w, height: h).clamped()
    }

    /// Converts normalized coordinates to an integer-aligned top-left pixel CGRect within image bounds.
    func pixelRect(imageWidth: Int, imageHeight: Int) -> CGRect {
        let safeW = max(1, imageWidth)
        let safeH = max(1, imageHeight)
        let c = clamped(minSide: 0.01)
        let px = max(0, min(safeW - 1, Int((c.x * CGFloat(safeW)).rounded(.down))))
        let py = max(0, min(safeH - 1, Int((c.y * CGFloat(safeH)).rounded(.down))))
        let pw = max(1, min(safeW - px, Int((c.width * CGFloat(safeW)).rounded())))
        let ph = max(1, min(safeH - py, Int((c.height * CGFloat(safeH)).rounded())))
        return CGRect(x: px, y: py, width: pw, height: ph)
    }

    /// Maps a point in visible cropped canvas space [0, 1] x [0, 1] to full rotated image normalized space.
    func toFullImage(_ canvasPoint: NormalizedPoint) -> NormalizedPoint {
        NormalizedPoint(
            x: x + canvasPoint.x * width,
            y: y + canvasPoint.y * height
        )
    }

    /// Maps a point in full rotated image normalized space to visible cropped canvas space [0, 1] x [0, 1].
    func toCanvas(_ fullPoint: NormalizedPoint) -> NormalizedPoint {
        NormalizedPoint(
            x: (fullPoint.x - x) / max(width, 0.0001),
            y: (fullPoint.y - y) / max(height, 0.0001)
        )
    }
}

// MARK: - Annotation Models

struct BrushStroke: Codable, Equatable, Identifiable, Sendable {
    let id: UUID
    var points: [NormalizedPoint]
    var color: EditorColor
    var lineWidthNormalized: CGFloat

    init(id: UUID = UUID(), points: [NormalizedPoint], color: EditorColor, lineWidthNormalized: CGFloat) {
        self.id = id
        self.points = points
        self.color = color
        self.lineWidthNormalized = lineWidthNormalized
    }

    func rotated90Clockwise() -> BrushStroke {
        BrushStroke(
            id: id,
            points: points.map { $0.rotated90Clockwise() },
            color: color,
            lineWidthNormalized: lineWidthNormalized
        )
    }
}

struct MosaicStroke: Codable, Equatable, Identifiable, Sendable {
    let id: UUID
    var points: [NormalizedPoint]
    var brushWidthNormalized: CGFloat

    init(id: UUID = UUID(), points: [NormalizedPoint], brushWidthNormalized: CGFloat = 0.055) {
        self.id = id
        self.points = points
        self.brushWidthNormalized = brushWidthNormalized
    }

    func rotated90Clockwise() -> MosaicStroke {
        MosaicStroke(
            id: id,
            points: points.map { $0.rotated90Clockwise() },
            brushWidthNormalized: brushWidthNormalized
        )
    }
}

enum AnnotationShapeKind: String, Codable, Equatable, CaseIterable, Sendable {
    case rectangle
    case arrow

    var title: String {
        switch self {
        case .rectangle: return "矩形"
        case .arrow: return "箭头"
        }
    }
}

struct ShapeAnnotation: Codable, Equatable, Identifiable, Sendable {
    let id: UUID
    var kind: AnnotationShapeKind
    var start: NormalizedPoint
    var end: NormalizedPoint
    var color: EditorColor
    var lineWidthNormalized: CGFloat

    init(
        id: UUID = UUID(),
        kind: AnnotationShapeKind,
        start: NormalizedPoint,
        end: NormalizedPoint,
        color: EditorColor,
        lineWidthNormalized: CGFloat
    ) {
        self.id = id
        self.kind = kind
        self.start = start
        self.end = end
        self.color = color
        self.lineWidthNormalized = lineWidthNormalized
    }

    func rotated90Clockwise() -> ShapeAnnotation {
        ShapeAnnotation(
            id: id,
            kind: kind,
            start: start.rotated90Clockwise(),
            end: end.rotated90Clockwise(),
            color: color,
            lineWidthNormalized: lineWidthNormalized
        )
    }
}

struct TextAnnotation: Codable, Equatable, Identifiable, Sendable {
    let id: UUID
    var text: String
    var center: NormalizedPoint
    var color: EditorColor
    var hasBackgroundCapsule: Bool
    var fontSizeNormalized: CGFloat
    var scale: CGFloat
    var rotationRadians: CGFloat

    init(
        id: UUID = UUID(),
        text: String,
        center: NormalizedPoint = NormalizedPoint(x: 0.5, y: 0.5),
        color: EditorColor = .white,
        hasBackgroundCapsule: Bool = true,
        fontSizeNormalized: CGFloat = 0.058,
        scale: CGFloat = 1.0,
        rotationRadians: CGFloat = 0
    ) {
        self.id = id
        self.text = text
        self.center = center
        self.color = color
        self.hasBackgroundCapsule = hasBackgroundCapsule
        self.fontSizeNormalized = fontSizeNormalized
        self.scale = min(max(scale, 0.35), 4.5)
        self.rotationRadians = rotationRadians
    }

    func rotated90Clockwise() -> TextAnnotation {
        TextAnnotation(
            id: id,
            text: text,
            center: center.rotated90Clockwise(),
            color: color,
            hasBackgroundCapsule: hasBackgroundCapsule,
            fontSizeNormalized: fontSizeNormalized,
            scale: scale,
            rotationRadians: rotationRadians + .pi / 2
        )
    }
}

// MARK: - Complete Edit State & Undo History State Machine

struct ChatImageEditState: Codable, Equatable, Sendable {
    /// Clockwise 90-degree turns in 0...3.
    var quarterTurns: Int = 0
    /// Crop rectangle in the rotated image's [0, 1] x [0, 1] normalized space.
    var cropRect: NormalizedRect = .full
    var mosaicStrokes: [MosaicStroke] = []
    var brushStrokes: [BrushStroke] = []
    var shapes: [ShapeAnnotation] = []
    var texts: [TextAnnotation] = []

    static let identity = ChatImageEditState()

    var normalizedQuarterTurns: Int {
        ((quarterTurns % 4) + 4) % 4
    }

    var isIdentity: Bool {
        normalizedQuarterTurns == 0 &&
        cropRect.isFull &&
        mosaicStrokes.isEmpty &&
        brushStrokes.isEmpty &&
        shapes.isEmpty &&
        texts.isEmpty
    }

    /// Returns a new edit state rotated 90 degrees clockwise, transforming crop rect and all annotations seamlessly.
    func rotated90Clockwise() -> ChatImageEditState {
        ChatImageEditState(
            quarterTurns: (normalizedQuarterTurns + 1) % 4,
            cropRect: cropRect.rotated90Clockwise(),
            mosaicStrokes: mosaicStrokes.map { $0.rotated90Clockwise() },
            brushStrokes: brushStrokes.map { $0.rotated90Clockwise() },
            shapes: shapes.map { $0.rotated90Clockwise() },
            texts: texts.map { $0.rotated90Clockwise() }
        )
    }

    func rotatedDimensions(width: Int, height: Int) -> (width: Int, height: Int) {
        normalizedQuarterTurns % 2 == 1 ? (height, width) : (width, height)
    }
}

struct ChatImageEditorHistory: Equatable, Sendable {
    private(set) var current: ChatImageEditState
    private(set) var undoStack: [ChatImageEditState] = []
    private(set) var redoStack: [ChatImageEditState] = []
    let maxDepth: Int

    init(initial: ChatImageEditState = .identity, maxDepth: Int = 60) {
        self.current = initial
        self.maxDepth = max(1, maxDepth)
    }

    var canUndo: Bool { !undoStack.isEmpty }
    var canRedo: Bool { !redoStack.isEmpty }
    var canReset: Bool { !current.isIdentity }

    mutating func commit(_ next: ChatImageEditState) {
        var sanitized = next
        sanitized.quarterTurns = sanitized.normalizedQuarterTurns
        sanitized.cropRect = sanitized.cropRect.clamped()
        guard sanitized != current else { return }
        undoStack.append(current)
        if undoStack.count > maxDepth {
            undoStack.removeFirst(undoStack.count - maxDepth)
        }
        redoStack.removeAll()
        current = sanitized
    }

    @discardableResult
    mutating func undo() -> Bool {
        guard let previous = undoStack.popLast() else { return false }
        redoStack.append(current)
        current = previous
        return true
    }

    @discardableResult
    mutating func redo() -> Bool {
        guard let next = redoStack.popLast() else { return false }
        undoStack.append(current)
        current = next
        return true
    }

    /// Resets the state to `.identity`. Unless `clearHistory` is true, reset itself can be undone.
    mutating func reset(clearHistory: Bool = false) {
        if clearHistory {
            undoStack.removeAll()
            redoStack.removeAll()
            current = .identity
        } else {
            commit(.identity)
        }
    }
}

// MARK: - CoreGraphics / CoreImage / ImageIO Pipeline

enum ChatImagePipelineError: LocalizedError, Equatable {
    case unreadableImage
    case renderFailed
    case encodeFailed
    case exceedsSizeLimit

    var errorDescription: String? {
        switch self {
        case .unreadableImage: return "无法读取图片内容"
        case .renderFailed: return "图片合成失败，请重试"
        case .encodeFailed: return "图片编码失败，请重试"
        case .exceedsSizeLimit: return "图片超过 20 MB 限制，请关闭原图或裁剪后发送"
        }
    }
}

enum ChatImageRenderer {
    private static let sharedCIContext: CIContext = {
        CIContext(options: [.useSoftwareRenderer: false])
    }()

    /// Rotates a CGImage clockwise by `quarterTurns` * 90 degrees.
    static func rotateCGImage(_ image: CGImage, quarterTurns: Int) -> CGImage? {
        let turns = ((quarterTurns % 4) + 4) % 4
        if turns == 0 { return image }
        return autoreleasepool {
            let w = image.width
            let h = image.height
            let outW = (turns % 2 == 1) ? h : w
            let outH = (turns % 2 == 1) ? w : h
            guard let context = makeRGBAContext(width: outW, height: outH) else { return nil }
            switch turns {
            case 1:
                context.translateBy(x: 0, y: CGFloat(w))
                context.rotate(by: -.pi / 2)
            case 2:
                context.translateBy(x: CGFloat(w), y: CGFloat(h))
                context.rotate(by: .pi)
            case 3:
                context.translateBy(x: CGFloat(h), y: 0)
                context.rotate(by: .pi / 2)
            default:
                break
            }
            context.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
            return context.makeImage()
        }
    }

    /// Generates a CoreImage `CIPixellate` mosaic version of `image` without dark border bleed.
    static func makePixelatedImage(_ image: CGImage, scale: CGFloat? = nil) -> CGImage? {
        autoreleasepool {
            let ciInput = CIImage(cgImage: image)
            let extent = ciInput.extent
            let autoScale = min(max(max(extent.width, extent.height) / 42.0, 8.0), 56.0)
            let pixelScale = max(4.0, scale ?? autoScale)
            guard let filter = CIFilter(name: "CIPixellate") else { return nil }
            filter.setValue(ciInput.clampedToExtent(), forKey: kCIInputImageKey)
            filter.setValue(pixelScale, forKey: kCIInputScaleKey)
            filter.setValue(CIVector(x: extent.midX, y: extent.midY), forKey: kCIInputCenterKey)
            guard let output = filter.outputImage?.cropped(to: extent) else { return nil }
            return sharedCIContext.createCGImage(output, from: extent)
        }
    }

    /// Renders all edit layers (rotation, crop, mosaic, brush strokes, shapes, text) onto `baseImage`
    /// with zero coordinate offset between preview and export.
    static func render(
        baseImage: CGImage,
        state: ChatImageEditState,
        maxOutputLongEdge: Int? = nil
    ) -> CGImage? {
        autoreleasepool {
            let turns = state.normalizedQuarterTurns
            guard let rotated = rotateCGImage(baseImage, quarterTurns: turns) else { return nil }
            let rotatedW = rotated.width
            let rotatedH = rotated.height

            let clampedCrop = state.cropRect.clamped(minSide: 0.01)
            let cropPx = clampedCrop.pixelRect(imageWidth: rotatedW, imageHeight: rotatedH)
            guard let cropped = rotated.cropping(to: cropPx) else { return nil }

            var outW = max(1, Int(cropPx.width))
            var outH = max(1, Int(cropPx.height))
            if let limit = maxOutputLongEdge, limit > 0, max(outW, outH) > limit {
                let ratio = CGFloat(limit) / CGFloat(max(outW, outH))
                outW = max(1, Int((CGFloat(outW) * ratio).rounded()))
                outH = max(1, Int((CGFloat(outH) * ratio).rounded()))
            }

            let baseMinEdge = CGFloat(min(rotatedW, rotatedH))
            let renderScale = CGFloat(outW) / max(cropPx.width, 1)

            guard let context = makeRGBAContext(width: outW, height: outH) else { return nil }
            let bounds = CGRect(x: 0, y: 0, width: outW, height: outH)
            context.interpolationQuality = .high
            context.draw(cropped, in: bounds)

            // 1. Mosaic layer (applied directly over cropped photo before strokes/shapes/text)
            if !state.mosaicStrokes.isEmpty {
                drawMosaicLayer(
                    into: context,
                    croppedBase: cropped,
                    outW: outW,
                    outH: outH,
                    crop: clampedCrop,
                    baseMinEdge: baseMinEdge,
                    renderScale: renderScale,
                    strokes: state.mosaicStrokes
                )
            }

            // Flip vertically so all subsequent vector/text drawing uses exact top-left (0, 0) coordinates.
            context.saveGState()
            context.translateBy(x: 0, y: CGFloat(outH))
            context.scaleBy(x: 1, y: -1)

            func mapPoint(_ point: NormalizedPoint) -> CGPoint {
                let c = clampedCrop.toCanvas(point)
                return CGPoint(x: c.x * CGFloat(outW), y: c.y * CGFloat(outH))
            }

            // 2. Brush doodle strokes
            for stroke in state.brushStrokes where !stroke.points.isEmpty {
                let width = max(1.5, stroke.lineWidthNormalized * baseMinEdge * renderScale)
                let pts = stroke.points.map(mapPoint)
                drawSmoothStroke(in: context, points: pts, color: stroke.color.cgColor, lineWidth: width)
            }

            // 3. Shapes (rectangle & arrow)
            for shape in state.shapes {
                let width = max(1.5, shape.lineWidthNormalized * baseMinEdge * renderScale)
                let start = mapPoint(shape.start)
                let end = mapPoint(shape.end)
                drawShape(in: context, kind: shape.kind, start: start, end: end, color: shape.color.cgColor, lineWidth: width, minOutSide: CGFloat(min(outW, outH)))
            }

            // 4. Text annotations
            for textItem in state.texts {
                let trimmed = textItem.text.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !trimmed.isEmpty else { continue }
                let center = mapPoint(textItem.center)
                let fontSize = max(10, textItem.fontSizeNormalized * textItem.scale * baseMinEdge * renderScale)
                drawTextAnnotation(in: context, item: textItem, text: trimmed, center: center, fontSize: fontSize)
            }

            context.restoreGState()
            return context.makeImage()
        }
    }

    private static func makeRGBAContext(width: Int, height: Int) -> CGContext? {
        let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        return CGContext(
            data: nil,
            width: max(1, width),
            height: max(1, height),
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )
    }

    private static func drawMosaicLayer(
        into mainContext: CGContext,
        croppedBase: CGImage,
        outW: Int,
        outH: Int,
        crop: NormalizedRect,
        baseMinEdge: CGFloat,
        renderScale: CGFloat,
        strokes: [MosaicStroke]
    ) {
        autoreleasepool {
            let scaledBase: CGImage
            if croppedBase.width != outW || croppedBase.height != outH,
               let resizedCtx = makeRGBAContext(width: outW, height: outH) {
                resizedCtx.interpolationQuality = .high
                resizedCtx.draw(croppedBase, in: CGRect(x: 0, y: 0, width: outW, height: outH))
                scaledBase = resizedCtx.makeImage() ?? croppedBase
            } else {
                scaledBase = croppedBase
            }

            guard let pixelated = makePixelatedImage(scaledBase),
                  let maskLayer = makeRGBAContext(width: outW, height: outH) else { return }

            // Draw mosaic brush strokes in opaque white in top-left coordinate space.
            maskLayer.saveGState()
            maskLayer.translateBy(x: 0, y: CGFloat(outH))
            maskLayer.scaleBy(x: 1, y: -1)
            let white = EditorColor.white.cgColor
            for stroke in strokes where !stroke.points.isEmpty {
                let width = max(6.0, stroke.brushWidthNormalized * baseMinEdge * renderScale)
                let pts = stroke.points.map { pt -> CGPoint in
                    let c = crop.toCanvas(pt)
                    return CGPoint(x: c.x * CGFloat(outW), y: c.y * CGFloat(outH))
                }
                drawSmoothStroke(in: maskLayer, points: pts, color: white, lineWidth: width)
            }
            maskLayer.restoreGState()

            // Fill brushed region with the pixelated image using `.sourceIn` compositing.
            maskLayer.setBlendMode(.sourceIn)
            maskLayer.draw(pixelated, in: CGRect(x: 0, y: 0, width: outW, height: outH))

            if let maskedMosaic = maskLayer.makeImage() {
                mainContext.draw(maskedMosaic, in: CGRect(x: 0, y: 0, width: outW, height: outH))
            }
        }
    }

    private static func drawSmoothStroke(in context: CGContext, points: [CGPoint], color: CGColor, lineWidth: CGFloat) {
        guard !points.isEmpty else { return }
        context.saveGState()
        if points.count == 1 {
            context.setFillColor(color)
            let r = lineWidth / 2
            context.fillEllipse(in: CGRect(x: points[0].x - r, y: points[0].y - r, width: lineWidth, height: lineWidth))
            context.restoreGState()
            return
        }
        context.setStrokeColor(color)
        context.setLineWidth(lineWidth)
        context.setLineCap(.round)
        context.setLineJoin(.round)
        context.beginPath()
        context.move(to: points[0])
        if points.count == 2 {
            context.addLine(to: points[1])
        } else {
            for idx in 1..<(points.count - 1) {
                let mid = CGPoint(
                    x: (points[idx].x + points[idx + 1].x) * 0.5,
                    y: (points[idx].y + points[idx + 1].y) * 0.5
                )
                context.addQuadCurve(to: mid, control: points[idx])
            }
            if let last = points.last {
                context.addLine(to: last)
            }
        }
        context.strokePath()
        context.restoreGState()
    }

    private static func drawShape(
        in context: CGContext,
        kind: AnnotationShapeKind,
        start: CGPoint,
        end: CGPoint,
        color: CGColor,
        lineWidth: CGFloat,
        minOutSide: CGFloat
    ) {
        context.saveGState()
        context.setStrokeColor(color)
        context.setFillColor(color)
        context.setLineWidth(lineWidth)
        context.setLineCap(.round)
        context.setLineJoin(.round)

        switch kind {
        case .rectangle:
            let rect = CGRect(
                x: min(start.x, end.x),
                y: min(start.y, end.y),
                width: abs(end.x - start.x),
                height: abs(end.y - start.y)
            )
            guard rect.width >= 1 || rect.height >= 1 else { context.restoreGState(); return }
            let radius = min(lineWidth * 0.9, min(rect.width, rect.height) * 0.25)
            let path = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
            context.addPath(path)
            context.strokePath()

        case .arrow:
            let dx = end.x - start.x
            let dy = end.y - start.y
            let length = hypot(dx, dy)
            guard length >= 2 else { context.restoreGState(); return }
            let angle = atan2(dy, dx)
            let headLength = min(length * 0.55, max(lineWidth * 4.0, minOutSide * 0.032))
            let headAngle: CGFloat = 28 * .pi / 180

            let shaftEnd = CGPoint(
                x: end.x - cos(angle) * headLength * 0.68,
                y: end.y - sin(angle) * headLength * 0.68
            )
            context.beginPath()
            context.move(to: start)
            context.addLine(to: shaftEnd)
            context.strokePath()

            let wing1 = CGPoint(
                x: end.x - cos(angle - headAngle) * headLength,
                y: end.y - sin(angle - headAngle) * headLength
            )
            let wing2 = CGPoint(
                x: end.x - cos(angle + headAngle) * headLength,
                y: end.y - sin(angle + headAngle) * headLength
            )
            context.beginPath()
            context.move(to: end)
            context.addLine(to: wing1)
            context.addLine(to: wing2)
            context.closePath()
            context.fillPath()
        }

        context.restoreGState()
    }

    private static func drawTextAnnotation(
        in context: CGContext,
        item: TextAnnotation,
        text: String,
        center: CGPoint,
        fontSize: CGFloat
    ) {
        let font = CTFontCreateWithName("PingFangSC-Semibold" as CFString, fontSize, nil)
        let lines = text.components(separatedBy: .newlines)
        let foreground: CGColor = item.hasBackgroundCapsule
            ? (item.color.isLight ? EditorColor.black.cgColor : EditorColor.white.cgColor)
            : item.color.cgColor

        let attributes: [CFString: Any] = [
            kCTFontAttributeName: font,
            kCTForegroundColorAttributeName: foreground
        ]

        var ctLines: [(line: CTLine, width: CGFloat, ascent: CGFloat, descent: CGFloat, leading: CGFloat)] = []
        var maxWidth: CGFloat = 0
        var totalHeight: CGFloat = 0
        let lineSpacing = fontSize * 0.22

        for (idx, lineText) in lines.enumerated() {
            let attrStr = CFAttributedStringCreate(nil, lineText as CFString, attributes as CFDictionary)!
            let ctLine = CTLineCreateWithAttributedString(attrStr)
            var ascent: CGFloat = 0
            var descent: CGFloat = 0
            var leading: CGFloat = 0
            let width = CGFloat(CTLineGetTypographicBounds(ctLine, &ascent, &descent, &leading))
            let effectiveH = max(ascent + descent, fontSize)
            maxWidth = max(maxWidth, width)
            totalHeight += effectiveH + (idx > 0 ? lineSpacing : 0)
            ctLines.append((ctLine, width, ascent, descent, leading))
        }

        guard maxWidth > 0, totalHeight > 0 else { return }

        context.saveGState()
        context.translateBy(x: center.x, y: center.y)
        context.rotate(by: item.rotationRadians)

        let hPad = fontSize * 0.45
        let vPad = fontSize * 0.28
        if item.hasBackgroundCapsule {
            let bgRect = CGRect(
                x: -(maxWidth / 2 + hPad),
                y: -(totalHeight / 2 + vPad),
                width: maxWidth + hPad * 2,
                height: totalHeight + vPad * 2
            )
            let radius = min(fontSize * 0.28, bgRect.height * 0.45)
            let bgPath = CGPath(roundedRect: bgRect, cornerWidth: radius, cornerHeight: radius, transform: nil)
            context.setFillColor(item.color.cgColor)
            context.addPath(bgPath)
            context.fillPath()
        } else {
            context.setShadow(
                offset: CGSize(width: 0, height: fontSize * 0.06),
                blur: fontSize * 0.16,
                color: CGColor(colorSpace: CGColorSpaceCreateDeviceRGB(), components: [0, 0, 0, 0.72])
            )
        }

        // Unflip text matrix locally so CoreText renders right-side up inside our top-left flipped CGContext.
        context.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
        var cursorY = -totalHeight / 2
        for entry in ctLines {
            let baselineY = cursorY + entry.ascent
            let startX = -entry.width / 2
            context.textPosition = CGPoint(x: startX, y: baselineY)
            CTLineDraw(entry.line, context)
            cursorY += max(entry.ascent + entry.descent, fontSize) + lineSpacing
        }

        context.restoreGState()
    }
}

// MARK: - Image Processor (Orientation, Inspection, Compression vs Original)

enum ChatImageProcessor {
    private static let pngSignature: [UInt8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]

    static func isPNGData(_ data: Data) -> Bool {
        data.count >= pngSignature.count && data.prefix(pngSignature.count).elementsEqual(pngSignature)
    }

    /// Inspects image metadata without decoding full pixels into RAM (safe for 48MP iPhone photos).
    static func inspect(_ data: Data) -> ChatImageInfo? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let rawW = props[kCGImagePropertyPixelWidth] as? Int,
              let rawH = props[kCGImagePropertyPixelHeight] as? Int,
              rawW > 0, rawH > 0 else {
            return nil
        }

        let rawOrientation = (props[kCGImagePropertyOrientation] as? UInt32)
            .flatMap(CGImagePropertyOrientation.init(rawValue:)) ?? .up
        let swapsAxes = [.left, .right, .leftMirrored, .rightMirrored].contains(rawOrientation)
        let width = swapsAxes ? rawH : rawW
        let height = swapsAxes ? rawW : rawH
        let hasAlpha: Bool
        if let boolVal = props[kCGImagePropertyHasAlpha] as? Bool {
            hasAlpha = boolVal
        } else if let numVal = props[kCGImagePropertyHasAlpha] as? NSNumber {
            hasAlpha = numVal.boolValue
        } else {
            hasAlpha = false
        }

        let typeID = CGImageSourceGetType(source) as String?
        let isPNG = (typeID == UTType.png.identifier) || isPNGData(data)
        let isJPEG = (typeID == UTType.jpeg.identifier)

        return ChatImageInfo(
            pixelWidth: width,
            pixelHeight: height,
            byteCount: data.count,
            hasAlpha: hasAlpha,
            isPNG: isPNG,
            isJPEG: isJPEG,
            orientation: rawOrientation
        )
    }

    /// Decodes image data into an EXIF-normalized `.up` CGImage.
    /// Pass `maxPixelSize` for memory-efficient ImageIO thumbnail decoding on large 48MP images.
    static func normalizedOrientation(_ data: Data, maxPixelSize: Int? = nil) throws -> CGImage {
        try autoreleasepool {
            guard let source = CGImageSourceCreateWithData(data as CFData, nil) else {
                throw ChatImagePipelineError.unreadableImage
            }

            if let maxPixelSize, maxPixelSize > 0 {
                let info = inspect(data)
                let longEdge = max(info?.pixelWidth ?? 0, info?.pixelHeight ?? 0)
                if longEdge > maxPixelSize || (info?.orientation ?? .up) != .up {
                    let targetEdge = longEdge > 0 ? min(longEdge, maxPixelSize) : maxPixelSize
                    let options: [CFString: Any] = [
                        kCGImageSourceCreateThumbnailFromImageAlways: true,
                        kCGImageSourceCreateThumbnailWithTransform: true,
                        kCGImageSourceThumbnailMaxPixelSize: targetEdge,
                        kCGImageSourceShouldCacheImmediately: true
                    ]
                    if let thumb = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) {
                        return thumb
                    }
                }
            }

            let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
            let orientation = (props?[kCGImagePropertyOrientation] as? UInt32)
                .flatMap(CGImagePropertyOrientation.init(rawValue:)) ?? .up

            guard let cgImage = CGImageSourceCreateImageAtIndex(source, 0, [
                kCGImageSourceShouldCacheImmediately: false
            ] as CFDictionary) else {
                throw ChatImagePipelineError.unreadableImage
            }

            guard let normalized = normalizedOrientation(cgImage: cgImage, orientation: orientation) else {
                throw ChatImagePipelineError.renderFailed
            }
            return normalized
        }
    }

    /// Normalizes a raw `CGImage` according to an explicit EXIF `CGImagePropertyOrientation`.
    static func normalizedOrientation(cgImage: CGImage, orientation: CGImagePropertyOrientation) -> CGImage? {
        if orientation == .up { return cgImage }
        return autoreleasepool {
            let w = cgImage.width
            let h = cgImage.height
            let swapsAxes = [.left, .right, .leftMirrored, .rightMirrored].contains(orientation)
            let outW = swapsAxes ? h : w
            let outH = swapsAxes ? w : h
            let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
            guard let context = CGContext(
                data: nil,
                width: max(1, outW),
                height: max(1, outH),
                bitsPerComponent: 8,
                bytesPerRow: 0,
                space: colorSpace,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return nil }

            switch orientation {
            case .up:
                break
            case .upMirrored:
                context.translateBy(x: CGFloat(w), y: 0)
                context.scaleBy(x: -1, y: 1)
            case .down:
                context.translateBy(x: CGFloat(w), y: CGFloat(h))
                context.rotate(by: .pi)
            case .downMirrored:
                context.translateBy(x: 0, y: CGFloat(h))
                context.scaleBy(x: 1, y: -1)
            case .leftMirrored:
                context.translateBy(x: CGFloat(h), y: CGFloat(w))
                context.rotate(by: -.pi / 2)
                context.scaleBy(x: 1, y: -1)
            case .right:
                context.translateBy(x: 0, y: CGFloat(w))
                context.rotate(by: -.pi / 2)
            case .rightMirrored:
                context.rotate(by: .pi / 2)
                context.scaleBy(x: 1, y: -1)
            case .left:
                context.translateBy(x: CGFloat(h), y: 0)
                context.rotate(by: .pi / 2)
            }

            context.draw(cgImage, in: CGRect(x: 0, y: 0, width: w, height: h))
            return context.makeImage()
        }
    }

    /// Prepares an image for chat upload:
    /// - `.standard`: EXIF normalized, smart long-edge convergence (default 1920px), JPEG 0.82 (or PNG for transparent PNGs).
    /// - `.original`: Preserves full resolution (direct passthrough if unedited upright JPEG/PNG within limit; high-quality export if edited/HEIC).
    static func prepareForSend(
        sourceData: Data,
        edits: ChatImageEditState? = nil,
        options: ChatImageExportOptions = ChatImageExportOptions()
    ) throws -> ChatImageExportResult {
        try autoreleasepool {
            guard let info = inspect(sourceData) else {
                throw ChatImagePipelineError.unreadableImage
            }
            let effectiveEdits = edits ?? .identity
            let hasEdits = !effectiveEdits.isIdentity

            // Fast path: unedited original JPEG/PNG with upright EXIF orientation and within upload limit.
            if options.mode == .original && !hasEdits && info.orientation == .up && (info.isJPEG || info.isPNG) && sourceData.count <= options.maxBytes {
                let isPNG = info.isPNG
                return ChatImageExportResult(
                    data: sourceData,
                    pixelWidth: info.pixelWidth,
                    pixelHeight: info.pixelHeight,
                    mediaType: isPNG ? "image/png" : "image/jpeg",
                    fileExtension: isPNG ? "png" : "jpg",
                    isOriginal: true
                )
            }

            let sourceLongEdge = max(info.pixelWidth, info.pixelHeight)
            let preserveTransparency = info.isPNG

            let finalCGImage: CGImage
            if hasEdits {
                let minCropSide = min(effectiveEdits.cropRect.clamped().width, effectiveEdits.cropRect.clamped().height)
                let decodeEdge: Int?
                let outputEdgeLimit: Int?

                switch options.mode {
                case .standard:
                    // Decode just enough pixels so the cropped area remains razor-sharp at standardMaxLongEdge.
                    let needed = Int(ceil(CGFloat(options.standardMaxLongEdge) / max(minCropSide, 0.2)))
                    decodeEdge = min(sourceLongEdge, max(options.standardMaxLongEdge, min(needed, 4096)))
                    outputEdgeLimit = options.standardMaxLongEdge
                case .original:
                    // Preserve original resolution; guard 48MP composite memory peak safely (<= ~24MP / 6000px).
                    let totalPixels = info.pixelWidth * info.pixelHeight
                    decodeEdge = totalPixels > 24_000_000 ? 5400 : nil
                    outputEdgeLimit = nil
                }

                let base = try normalizedOrientation(sourceData, maxPixelSize: decodeEdge)
                guard let rendered = ChatImageRenderer.render(
                    baseImage: base,
                    state: effectiveEdits,
                    maxOutputLongEdge: outputEdgeLimit
                ) else {
                    throw ChatImagePipelineError.renderFailed
                }
                finalCGImage = rendered
            } else {
                switch options.mode {
                case .standard:
                    finalCGImage = try normalizedOrientation(sourceData, maxPixelSize: options.standardMaxLongEdge)
                case .original:
                    finalCGImage = try normalizedOrientation(sourceData, maxPixelSize: nil)
                }
            }

            let keepPNG = preserveTransparency && imageActuallyHasTransparency(finalCGImage)
            if keepPNG, let pngData = encodePNG(finalCGImage) {
                let pngLimit = options.mode == .original ? options.maxBytes : min(options.maxBytes, 6 * 1024 * 1024)
                if pngData.count <= pngLimit {
                    return ChatImageExportResult(
                        data: pngData,
                        pixelWidth: finalCGImage.width,
                        pixelHeight: finalCGImage.height,
                        mediaType: "image/png",
                        fileExtension: "png",
                        isOriginal: options.mode == .original
                    )
                }
            }

            let preferredQuality = options.mode == .original ? options.originalJPEGQuality : options.standardJPEGQuality
            var jpegData = try encodeJPEG(finalCGImage, quality: preferredQuality)

            // Standard mode: keep payloads brisk for chat while preserving sharpness.
            if options.mode == .standard && jpegData.count > 2_600_000 {
                if let lighter = try? encodeJPEG(finalCGImage, quality: min(preferredQuality, 0.74)),
                   lighter.count < jpegData.count {
                    jpegData = lighter
                }
            }

            // Respect server 20 MB hard cap by gently stepping down quality only if needed.
            if jpegData.count > options.maxBytes {
                for fallbackQuality in [0.88, 0.80, 0.72, 0.62] as [CGFloat] {
                    if fallbackQuality >= preferredQuality { continue }
                    if let candidate = try? encodeJPEG(finalCGImage, quality: fallbackQuality),
                       candidate.count <= options.maxBytes {
                        jpegData = candidate
                        break
                    }
                }
            }

            guard jpegData.count <= options.maxBytes else {
                throw ChatImagePipelineError.exceedsSizeLimit
            }

            return ChatImageExportResult(
                data: jpegData,
                pixelWidth: finalCGImage.width,
                pixelHeight: finalCGImage.height,
                mediaType: "image/jpeg",
                fileExtension: "jpg",
                isOriginal: options.mode == .original
            )
        }
    }

    static func encodeJPEG(_ image: CGImage, quality: CGFloat) throws -> Data {
        let output = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil) else {
            throw ChatImagePipelineError.encodeFailed
        }
        let clampedQ = min(max(quality, 0.1), 1.0)
        let properties: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: clampedQ
        ]
        CGImageDestinationAddImage(dest, image, properties as CFDictionary)
        guard CGImageDestinationFinalize(dest) else {
            throw ChatImagePipelineError.encodeFailed
        }
        return output as Data
    }

    static func encodePNG(_ image: CGImage) -> Data? {
        let output = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(output, UTType.png.identifier as CFString, 1, nil) else {
            return nil
        }
        CGImageDestinationAddImage(dest, image, nil)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return output as Data
    }

    /// Formats byte count cleanly for UI badges (e.g., `320 KB`, `3.6 MB`).
    static func formatByteSize(_ bytes: Int) -> String {
        let value = max(0, bytes)
        if value < 1024 {
            return "\(value) B"
        } else if value < 1024 * 1024 {
            let kb = Double(value) / 1024.0
            return kb >= 100 ? String(format: "%.0f KB", kb) : String(format: "%.1f KB", kb)
        } else {
            let mb = Double(value) / (1024.0 * 1024.0)
            return String(format: "%.1f MB", mb)
        }
    }

    /// Fast downsampled alpha check so opaque PNGs don't waste bandwidth as multi-MB PNGs.
    private static func imageActuallyHasTransparency(_ image: CGImage) -> Bool {
        switch image.alphaInfo {
        case .none, .noneSkipFirst, .noneSkipLast:
            return false
        default:
            break
        }
        let sampleW = min(image.width, 64)
        let sampleH = min(image.height, 64)
        var pixels = [UInt8](repeating: 0, count: sampleW * sampleH * 4)
        let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: &pixels,
            width: sampleW,
            height: sampleH,
            bitsPerComponent: 8,
            bytesPerRow: sampleW * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            return true
        }
        ctx.setBlendMode(.copy)
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: sampleW, height: sampleH))
        var idx = 3
        while idx < pixels.count {
            if pixels[idx] < 250 { return true }
            idx += 4
        }
        return false
    }
}
