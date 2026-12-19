#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
import Testing
@testable import WAO

struct ChatImageEditorTests {

    // MARK: - Helpers

    private func makeTestContext(width: Int, height: Int) throws -> CGContext {
        let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        return try #require(CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
    }

    private func makeSolidImage(width: Int, height: Int, r: CGFloat, g: CGFloat, b: CGFloat, a: CGFloat = 1) throws -> CGImage {
        let ctx = try makeTestContext(width: width, height: height)
        ctx.setFillColor(red: r, green: g, blue: b, alpha: a)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        return try #require(ctx.makeImage())
    }

    /// Creates an image with distinct colored quadrants in top-left visual coordinates:
    /// Top-Left: Red, Top-Right: Blue, Bottom-Left: Green, Bottom-Right: Yellow.
    private func makeQuadrantImage(width: Int, height: Int) throws -> CGImage {
        let ctx = try makeTestContext(width: width, height: height)
        let halfW = width / 2
        let halfH = height / 2
        // Remember CGContext default origin is bottom-left!
        // Bottom-left -> Green
        ctx.setFillColor(red: 0, green: 1, blue: 0, alpha: 1)
        ctx.fill(CGRect(x: 0, y: 0, width: halfW, height: halfH))
        // Bottom-right -> Yellow
        ctx.setFillColor(red: 1, green: 1, blue: 0, alpha: 1)
        ctx.fill(CGRect(x: halfW, y: 0, width: width - halfW, height: halfH))
        // Top-left -> Red
        ctx.setFillColor(red: 1, green: 0, blue: 0, alpha: 1)
        ctx.fill(CGRect(x: 0, y: halfH, width: halfW, height: height - halfH))
        // Top-right -> Blue
        ctx.setFillColor(red: 0, green: 0, blue: 1, alpha: 1)
        ctx.fill(CGRect(x: halfW, y: halfH, width: width - halfW, height: height - halfH))
        return try #require(ctx.makeImage())
    }

    /// Creates a high-frequency colorful non-MCU-aligned image so JPEG compression reflects real photography.
    private func makeHighDetailImage(width: Int, height: Int) throws -> CGImage {
        let ctx = try makeTestContext(width: width, height: height)
        let step = 11
        for y in stride(from: 0, to: height, by: step) {
            for x in stride(from: 0, to: width, by: step) {
                let r = CGFloat((x * 13 + y * 7) % 251) / 250.0
                let g = CGFloat((x * 29 + y * 19) % 251) / 250.0
                let b = CGFloat((x * 43 + y * 31) % 251) / 250.0
                ctx.setFillColor(red: r, green: g, blue: b, alpha: 1)
                ctx.fill(CGRect(x: x, y: y, width: step, height: step))
            }
        }
        return try #require(ctx.makeImage())
    }

    /// Creates a sharp black/white checkerboard (great for testing mosaic pixelation).
    private func makeCheckerboardImage(width: Int, height: Int, cell: Int = 4) throws -> CGImage {
        let ctx = try makeTestContext(width: width, height: height)
        for y in stride(from: 0, to: height, by: cell) {
            for x in stride(from: 0, to: width, by: cell) {
                let isWhite = ((x / cell) + (y / cell)) % 2 == 0
                ctx.setFillColor(gray: isWhite ? 1.0 : 0.0, alpha: 1.0)
                ctx.fill(CGRect(x: x, y: y, width: cell, height: cell))
            }
        }
        return try #require(ctx.makeImage())
    }

    private func encodeJPEG(_ image: CGImage, quality: CGFloat = 0.96, orientation: CGImagePropertyOrientation? = nil) throws -> Data {
        let out = NSMutableData()
        let dest = try #require(CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil))
        var props: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: quality]
        if let orientation {
            props[kCGImagePropertyOrientation] = orientation.rawValue
        }
        CGImageDestinationAddImage(dest, image, props as CFDictionary)
        #expect(CGImageDestinationFinalize(dest))
        return out as Data
    }

    /// Samples RGBA pixel at top-left image coordinate (x, y).
    private func sampleRGBA(_ image: CGImage, x: Int, y: Int) throws -> (r: UInt8, g: UInt8, b: UInt8, a: UInt8) {
        let w = image.width
        let h = image.height
        let px = max(0, min(w - 1, x))
        let py = max(0, min(h - 1, y))
        var pixels = [UInt8](repeating: 0, count: w * h * 4)
        let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let ctx = try #require(CGContext(
            data: &pixels,
            width: w,
            height: h,
            bitsPerComponent: 8,
            bytesPerRow: w * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        let offset = (py * w + px) * 4
        return (pixels[offset], pixels[offset + 1], pixels[offset + 2], pixels[offset + 3])
    }

    // MARK: - Compression vs Original Mode Tests

    @Test func standardCompressionReducesDimensionsAndSizeWhileOriginalPreservesResolution() throws {
        let big = try makeHighDetailImage(width: 3200, height: 2400)
        let rawJPEG = try encodeJPEG(big, quality: 0.96)

        let standard = try ChatImageProcessor.prepareForSend(
            sourceData: rawJPEG,
            edits: nil,
            options: ChatImageExportOptions(mode: .standard)
        )
        #expect(!standard.isOriginal)
        #expect(standard.mediaType == "image/jpeg")
        #expect(standard.pixelWidth == 1920)
        #expect(standard.pixelHeight == 1440)
        #expect(standard.data.count < rawJPEG.count)
        #expect(standard.data.starts(with: [0xFF, 0xD8]))

        let original = try ChatImageProcessor.prepareForSend(
            sourceData: rawJPEG,
            edits: nil,
            options: ChatImageExportOptions(mode: .original)
        )
        #expect(original.isOriginal)
        #expect(original.pixelWidth == 3200)
        #expect(original.pixelHeight == 2400)
        #expect(original.data == rawJPEG)
    }

    @Test func transparentPNGPreservesAlphaInStandardAndOriginalModes() throws {
        let ctx = try makeTestContext(width: 240, height: 180)
        ctx.clear(CGRect(x: 0, y: 0, width: 240, height: 180))
        ctx.setFillColor(red: 0.1, green: 0.6, blue: 0.9, alpha: 1)
        ctx.fill(CGRect(x: 60, y: 40, width: 120, height: 100))
        let cg = try #require(ctx.makeImage())
        let pngData = try #require(ChatImageProcessor.encodePNG(cg))

        let standard = try ChatImageProcessor.prepareForSend(
            sourceData: pngData,
            options: ChatImageExportOptions(mode: .standard)
        )
        #expect(standard.mediaType == "image/png")
        #expect(ChatImageProcessor.isPNGData(standard.data))
        let decoded = try ChatImageProcessor.normalizedOrientation(standard.data)
        let corner = try sampleRGBA(decoded, x: 5, y: 5)
        #expect(corner.a == 0)

        let original = try ChatImageProcessor.prepareForSend(
            sourceData: pngData,
            options: ChatImageExportOptions(mode: .original)
        )
        #expect(original.isOriginal)
        #expect(original.mediaType == "image/png")
        #expect(original.data == pngData)
    }

    // MARK: - EXIF Orientation Normalization Tests

    @Test func exifOrientationNormalizationFixesDimensionsAndPixelPlacement() throws {
        let raw = try makeQuadrantImage(width: 80, height: 40)
        // Encode with EXIF orientation .right (6): top-left Red should rotate 90° CW to top-right!
        let orientedJPEG = try encodeJPEG(raw, quality: 0.95, orientation: .right)

        let info = try #require(ChatImageProcessor.inspect(orientedJPEG))
        #expect(info.orientation == .right)
        #expect(info.pixelWidth == 40)
        #expect(info.pixelHeight == 80)

        let normalized = try ChatImageProcessor.normalizedOrientation(orientedJPEG)
        #expect(normalized.width == 40)
        #expect(normalized.height == 80)

        // Top-right should be Red (was top-left before 90° CW rotation)
        let topRight = try sampleRGBA(normalized, x: 32, y: 10)
        #expect(topRight.r > 200 && topRight.g < 60 && topRight.b < 60)

        // Top-left should be Green (was bottom-left before 90° CW rotation)
        let topLeft = try sampleRGBA(normalized, x: 8, y: 10)
        #expect(topLeft.g > 200 && topLeft.r < 60 && topLeft.b < 60)

        // Also test explicit .down (180°) and .left (270° CW)
        let down = try #require(ChatImageProcessor.normalizedOrientation(cgImage: raw, orientation: .down))
        #expect(down.width == 80 && down.height == 40)
        let downBottomRight = try sampleRGBA(down, x: 70, y: 32)
        #expect(downBottomRight.r > 200 && downBottomRight.g < 60 && downBottomRight.b < 60)

        let left = try #require(ChatImageProcessor.normalizedOrientation(cgImage: raw, orientation: .left))
        #expect(left.width == 40 && left.height == 80)
        let leftBottomLeft = try sampleRGBA(left, x: 8, y: 70)
        #expect(leftBottomLeft.r > 200 && leftBottomLeft.g < 60 && leftBottomLeft.b < 60)
    }

    // MARK: - Crop Clamping, Presets & Pixel Output Dimensions

    @Test func cropRectClampingAndAspectRatioPresetsProduceExactOutputDimensions() throws {
        let outOfBounds = NormalizedRect(x: -0.3, y: 0.95, width: 0.5, height: 0.4).clamped(minSide: 0.1)
        #expect(outOfBounds.x >= 0 && outOfBounds.y >= 0)
        #expect(outOfBounds.maxX <= 1.0001 && outOfBounds.maxY <= 1.0001)
        #expect(outOfBounds.width >= 0.1 && outOfBounds.height >= 0.1)

        let tiny = NormalizedRect(x: 0.5, y: 0.5, width: 0.001, height: -5).clamped(minSide: 0.08)
        #expect(tiny.width >= 0.08 && tiny.height >= 0.08)

        let nanRect = NormalizedRect(x: .nan, y: .infinity, width: .nan, height: .nan).clamped(minSide: 0.08)
        #expect(nanRect.x >= 0 && nanRect.y >= 0 && nanRect.width <= 1 && nanRect.height <= 1)

        // Check aspect ratio fitting on a 1600x900 landscape photo
        for preset in [CropAspectPreset.square, .fourByThree, .sixteenByNine, .threeByFour] {
            let target = try #require(preset.ratio)
            let fitted = NormalizedRect.fitted(targetAspect: target, imageAspect: 1600.0 / 900.0)
            let px = fitted.pixelRect(imageWidth: 1600, imageHeight: 900)
            let actualRatio = px.width / px.height
            #expect(abs(actualRatio - target) < 0.02)
            #expect(px.minX >= 0 && px.minY >= 0 && px.maxX <= 1600 && px.maxY <= 900)
        }

        // Verify actual rendered cropped pixel dimensions
        let base = try makeQuadrantImage(width: 400, height: 300)
        var state = ChatImageEditState()
        state.cropRect = NormalizedRect(x: 0.25, y: 0.2, width: 0.5, height: 0.6)
        let rendered = try #require(ChatImageRenderer.render(baseImage: base, state: state))
        #expect(rendered.width == 200)
        #expect(rendered.height == 180)
    }

    // MARK: - 90° Rotation Dimension Swap & Coordinate Roundtrip

    @Test func rotation90SwapsDimensionsAndTransformsAnnotationsConsistently() throws {
        let base = try makeQuadrantImage(width: 300, height: 180)

        var state = ChatImageEditState()
        state.cropRect = NormalizedRect(x: 0.1, y: 0.2, width: 0.4, height: 0.3)
        state.brushStrokes = [
            BrushStroke(points: [NormalizedPoint(x: 0.2, y: 0.3)], color: .red, lineWidthNormalized: 0.02)
        ]
        state.texts = [
            TextAnnotation(text: "标记", center: NormalizedPoint(x: 0.25, y: 0.35), color: .yellow)
        ]

        let rotatedOnce = state.rotated90Clockwise()
        #expect(rotatedOnce.normalizedQuarterTurns == 1)
        let dims = rotatedOnce.rotatedDimensions(width: 300, height: 180)
        #expect(dims.width == 180 && dims.height == 300)

        // Render full 90° rotated image without crop to verify pixel swap
        let fullRotState = ChatImageEditState(quarterTurns: 1)
        let rotatedCG = try #require(ChatImageRenderer.render(baseImage: base, state: fullRotState))
        #expect(rotatedCG.width == 180)
        #expect(rotatedCG.height == 300)
        // Top-left Red should now be at top-right!
        let tr = try sampleRGBA(rotatedCG, x: 150, y: 30)
        #expect(tr.r > 200 && tr.g < 40 && tr.b < 40)

        // Rotating 4 times returns to exact original crop rect and point coordinates
        let fullCircle = state.rotated90Clockwise().rotated90Clockwise().rotated90Clockwise().rotated90Clockwise()
        #expect(fullCircle.normalizedQuarterTurns == 0)
        #expect(abs(fullCircle.cropRect.x - state.cropRect.x) < 0.0001)
        #expect(abs(fullCircle.cropRect.y - state.cropRect.y) < 0.0001)
        #expect(abs(fullCircle.cropRect.width - state.cropRect.width) < 0.0001)
        #expect(abs(fullCircle.cropRect.height - state.cropRect.height) < 0.0001)
        #expect(abs(fullCircle.brushStrokes[0].points[0].x - 0.2) < 0.0001)
        #expect(abs(fullCircle.brushStrokes[0].points[0].y - 0.3) < 0.0001)
    }

    // MARK: - Composite Rendering: Doodle, Mosaic, Shapes, Text

    @Test func compositeRenderAppliesBrushMosaicShapesAndTextAccurately() throws {
        // 1. Brush doodle on white canvas
        let white = try makeSolidImage(width: 300, height: 300, r: 1, g: 1, b: 1)
        var brushState = ChatImageEditState()
        brushState.brushStrokes = [
            BrushStroke(
                points: [NormalizedPoint(x: 0.2, y: 0.5), NormalizedPoint(x: 0.8, y: 0.5)],
                color: .red,
                lineWidthNormalized: 0.05
            )
        ]
        let brushed = try #require(ChatImageRenderer.render(baseImage: white, state: brushState))
        let centerPixel = try sampleRGBA(brushed, x: 150, y: 150)
        let cornerPixel = try sampleRGBA(brushed, x: 10, y: 10)
        #expect(centerPixel.r > 200 && centerPixel.g < 110 && centerPixel.b < 110)
        #expect(cornerPixel.r > 240 && cornerPixel.g > 240 && cornerPixel.b > 240)

        // 2. Mosaic on fine checkerboard alters brushed region without altering untouched corner
        let checker = try makeCheckerboardImage(width: 240, height: 240, cell: 4)
        var mosaicState = ChatImageEditState()
        mosaicState.mosaicStrokes = [
            MosaicStroke(
                points: [NormalizedPoint(x: 0.35, y: 0.5), NormalizedPoint(x: 0.65, y: 0.5)],
                brushWidthNormalized: 0.14
            )
        ]
        let mosaiced = try #require(ChatImageRenderer.render(baseImage: checker, state: mosaicState))
        var changedCount = 0
        for x in stride(from: 96, to: 144, by: 2) {
            let origPx = try sampleRGBA(checker, x: x, y: 120)
            let newPx = try sampleRGBA(mosaiced, x: x, y: 120)
            if abs(Int(origPx.r) - Int(newPx.r)) > 15 { changedCount += 1 }
        }
        #expect(changedCount > 4)
        // Untouched top-left corner remains identical
        let origCorner = try sampleRGBA(checker, x: 2, y: 2)
        let mosCorner = try sampleRGBA(mosaiced, x: 2, y: 2)
        #expect(origCorner.r == mosCorner.r)

        // 3. Shapes (rectangle + arrow) + Text (capsule & plain)
        var combined = ChatImageEditState()
        combined.shapes = [
            ShapeAnnotation(
                kind: .rectangle,
                start: NormalizedPoint(x: 0.1, y: 0.1),
                end: NormalizedPoint(x: 0.9, y: 0.9),
                color: .blue,
                lineWidthNormalized: 0.03
            ),
            ShapeAnnotation(
                kind: .arrow,
                start: NormalizedPoint(x: 0.2, y: 0.8),
                end: NormalizedPoint(x: 0.8, y: 0.2),
                color: .green,
                lineWidthNormalized: 0.03
            )
        ]
        combined.texts = [
            TextAnnotation(
                text: "重点标注",
                center: NormalizedPoint(x: 0.5, y: 0.5),
                color: .red,
                hasBackgroundCapsule: true,
                fontSizeNormalized: 0.09,
                scale: 1.2
            ),
            TextAnnotation(
                text: "说明文字",
                center: NormalizedPoint(x: 0.5, y: 0.22),
                color: .black,
                hasBackgroundCapsule: false,
                fontSizeNormalized: 0.07
            )
        ]
        let annotated = try #require(ChatImageRenderer.render(baseImage: white, state: combined))
        #expect(annotated.width == 300 && annotated.height == 300)
        // Top border of rectangle (x: 150, y: 30) should be blue
        let rectEdge = try sampleRGBA(annotated, x: 150, y: 30)
        #expect(rectEdge.b > 200 && rectEdge.r < 80)
        // Center capsule should contain red or white text pixels (not pure background everywhere)
        var capsuleNonWhite = 0
        for x in stride(from: 110, to: 190, by: 4) {
            let p = try sampleRGBA(annotated, x: x, y: 150)
            if p.r > 200 && p.g < 120 { capsuleNonWhite += 1 }
        }
        #expect(capsuleNonWhite > 3)

        // 4. Full pipeline end-to-end export with rotation + crop + annotations in original mode
        var fullEdit = combined
        fullEdit.quarterTurns = 1
        fullEdit.cropRect = NormalizedRect(x: 0.1, y: 0.1, width: 0.8, height: 0.8)
        let sourceJPEG = try encodeJPEG(try makeHighDetailImage(width: 1000, height: 600), quality: 0.92)
        let exported = try ChatImageProcessor.prepareForSend(
            sourceData: sourceJPEG,
            edits: fullEdit,
            options: ChatImageExportOptions(mode: .original)
        )
        #expect(exported.isOriginal)
        #expect(!exported.data.isEmpty)
        // Rotated 1000x600 -> 600x1000, cropped 0.8x0.8 -> 480x800
        #expect(exported.pixelWidth == 480)
        #expect(exported.pixelHeight == 800)
    }

    // MARK: - Undo / Redo / Reset State Machine Tests

    @Test func historyStateMachineTracksUndoRedoResetAndDepthLimit() {
        var history = ChatImageEditorHistory(maxDepth: 3)
        #expect(!history.canUndo)
        #expect(!history.canRedo)
        #expect(!history.canReset)

        // Duplicate commit is ignored
        history.commit(.identity)
        #expect(!history.canUndo)

        var s1 = ChatImageEditState()
        s1.brushStrokes = [BrushStroke(points: [NormalizedPoint(x: 0.1, y: 0.1)], color: .red, lineWidthNormalized: 0.01)]
        history.commit(s1)
        #expect(history.canUndo && !history.canRedo && history.canReset)
        #expect(history.current == s1)

        var s2 = s1
        s2.shapes = [ShapeAnnotation(kind: .arrow, start: NormalizedPoint(x: 0.2, y: 0.2), end: NormalizedPoint(x: 0.6, y: 0.6), color: .green, lineWidthNormalized: 0.01)]
        history.commit(s2)

        var s3 = s2
        s3.texts = [TextAnnotation(text: "Hello", center: NormalizedPoint(x: 0.5, y: 0.5))]
        history.commit(s3)
        #expect(history.undoStack.count == 3)

        // Committing a 4th state respects maxDepth = 3
        var s4 = s3
        s4.quarterTurns = 1
        history.commit(s4)
        #expect(history.undoStack.count == 3)
        #expect(history.current.normalizedQuarterTurns == 1)

        // Undo steps backward properly
        let undo1 = history.undo()
        #expect(undo1)
        #expect(history.current == s3)
        #expect(history.canRedo)

        let undo2 = history.undo()
        #expect(undo2)
        #expect(history.current == s2)

        // Redo restores s3
        let redo1 = history.redo()
        #expect(redo1)
        #expect(history.current == s3)

        // New commit clears redo stack
        var sBranch = s3
        sBranch.cropRect = NormalizedRect(x: 0.1, y: 0.1, width: 0.8, height: 0.8)
        history.commit(sBranch)
        #expect(!history.canRedo)

        // Reset restores identity, and undo can even recover pre-reset state
        history.reset()
        #expect(history.current.isIdentity)
        #expect(!history.canReset)
        let undoReset = history.undo()
        #expect(undoReset)
        #expect(history.current == sBranch)

        // Reset with clearHistory empties everything
        history.reset(clearHistory: true)
        #expect(history.current.isIdentity)
        #expect(!history.canUndo && !history.canRedo && !history.canReset)
    }

    // MARK: - Utilities & DraftMedia Compatibility

    @Test func byteSizeFormattingAndDraftMediaCodableCompatibility() throws {
        #expect(ChatImageProcessor.formatByteSize(512) == "512 B")
        #expect(ChatImageProcessor.formatByteSize(49_664) == "48.5 KB")
        #expect(ChatImageProcessor.formatByteSize(327_680) == "320 KB")
        #expect(ChatImageProcessor.formatByteSize(Int(3.6 * 1024 * 1024)) == "3.6 MB")

        // Decode legacy DraftMedia JSON without isOriginal/isEdited keys
        let legacyID = UUID()
        let legacyJSON = """
        {"id":"\(legacyID.uuidString)","bytes":"AQID"}
        """
        let decodedLegacy = try JSONDecoder().decode(DraftMedia.self, from: Data(legacyJSON.utf8))
        #expect(decodedLegacy.id == legacyID)
        #expect(decodedLegacy.bytes == Data([1, 2, 3]))
        #expect(decodedLegacy.isOriginal == nil)
        #expect(decodedLegacy.isEdited == nil)

        // Round-trip new DraftMedia with flags
        let modern = DraftMedia(Data([4, 5, 6]), isOriginal: true, isEdited: true)
        let encoded = try JSONEncoder().encode(modern)
        let decodedModern = try JSONDecoder().decode(DraftMedia.self, from: encoded)
        #expect(decodedModern == modern)
        #expect(decodedModern.isOriginal == true)
        #expect(decodedModern.isEdited == true)
    }
}
#endif
