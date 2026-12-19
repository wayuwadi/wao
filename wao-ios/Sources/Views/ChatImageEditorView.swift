import SwiftUI

extension EditorColor {
    var swiftUIColor: Color {
        Color(.sRGB, red: Double(red), green: Double(green), blue: Double(blue), opacity: Double(alpha))
    }
}

private enum EditorTool: String, CaseIterable, Identifiable {
    case draw
    case mosaic
    case shape
    case text
    case crop

    var id: String { rawValue }

    var icon: String {
        switch self {
        case .draw: return "scribble.variable"
        case .mosaic: return "checkerboard.rectangle"
        case .shape: return "arrow.up.right.square"
        case .text: return "textformat"
        case .crop: return "crop.rotate"
        }
    }

    var label: String {
        switch self {
        case .draw: return "涂鸦"
        case .mosaic: return "马赛克"
        case .shape: return "图形"
        case .text: return "文字"
        case .crop: return "裁剪"
        }
    }
}

private enum StrokeWidthOption: Int, CaseIterable, Identifiable {
    case thin = 0
    case medium = 1
    case thick = 2

    var id: Int { rawValue }

    var brushNormalized: CGFloat {
        switch self {
        case .thin: return 0.0065
        case .medium: return 0.0125
        case .thick: return 0.022
        }
    }

    var mosaicNormalized: CGFloat {
        switch self {
        case .thin: return 0.036
        case .medium: return 0.056
        case .thick: return 0.085
        }
    }

    var dotDiameter: CGFloat {
        switch self {
        case .thin: return 7
        case .medium: return 11
        case .thick: return 15
        }
    }

    var accessibilityName: String {
        switch self {
        case .thin: return "细"
        case .medium: return "中"
        case .thick: return "粗"
        }
    }
}

// MARK: - Main Editor View

struct ChatImageEditorView: View {
    let sourceData: Data
    let initialState: ChatImageEditState
    let onCancel: () -> Void
    let onComplete: (ChatImageEditState, UIImage?, Int?) -> Void

    @State private var history: ChatImageEditorHistory
    @State private var activeTool: EditorTool = .draw
    @State private var selectedColor: EditorColor = .red
    @State private var strokeWidth: StrokeWidthOption = .medium
    @State private var shapeKind: AnnotationShapeKind = .arrow

    // Loaded base preview & rotated/pixelated caches (max 1600px for smooth 60fps & low RAM)
    @State private var baseImage: CGImage?
    @State private var rotatedCache: [Int: CGImage] = [:]
    @State private var pixelatedCache: [Int: CGImage] = [:]

    // Active drawing gestures
    @State private var activeBrushStroke: BrushStroke?
    @State private var activeMosaicStroke: MosaicStroke?
    @State private var activeShape: ShapeAnnotation?

    // Crop mode working state
    @State private var isCropping = false
    @State private var cropDraft: ChatImageEditState = .identity
    @State private var aspectPreset: CropAspectPreset = .free

    // Text editing & interactive dragging state
    @State private var selectedTextID: UUID?
    @State private var textComposerTarget: TextComposerPayload?
    @State private var draggingTextID: UUID?
    @State private var textDragTranslation: CGSize = .zero
    @State private var textPinchScale: CGFloat = 1.0
    @State private var textTwistAngle: Angle = .zero
    @State private var hoveringTrash = false
    @State private var trashFrame: CGRect = .zero

    @State private var finalizing = false

    init(
        sourceData: Data,
        initialState: ChatImageEditState,
        onCancel: @escaping () -> Void,
        onComplete: @escaping (ChatImageEditState, UIImage?, Int?) -> Void
    ) {
        self.sourceData = sourceData
        self.initialState = initialState
        self.onCancel = onCancel
        self.onComplete = onComplete
        _history = State(initialValue: ChatImageEditorHistory(initial: initialState))
    }

    private var displayedState: ChatImageEditState {
        isCropping ? cropDraft : history.current
    }

    private var currentTurns: Int {
        displayedState.normalizedQuarterTurns
    }

    private var activeRotatedImage: CGImage? {
        if let cached = rotatedCache[currentTurns] { return cached }
        return baseImage
    }

    private var activePixelatedImage: CGImage? {
        pixelatedCache[currentTurns]
    }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()

            VStack(spacing: 0) {
                if !isCropping {
                    topBar
                } else {
                    cropTopBar
                }

                // Main interactive canvas viewport
                canvasViewport
                    .frame(maxWidth: .infinity, maxHeight: .infinity)

                // Bottom tool controls
                if isCropping {
                    cropBottomBar
                } else {
                    editorBottomBar
                }
            }

            // Trash drop zone while dragging a text label
            if draggingTextID != nil {
                VStack {
                    Spacer()
                    trashDropZone
                        .padding(.bottom, 120)
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            if finalizing {
                ZStack {
                    Color.black.opacity(0.45).ignoresSafeArea()
                    VStack(spacing: 10) {
                        ProgressView().tint(.white)
                        Text("正在合成图片…").font(.footnote).foregroundStyle(.white)
                    }
                    .padding(20)
                    .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14))
                }
            }
        }
        .preferredColorScheme(.dark)
        .task {
            await loadEditorImages()
        }
        .onChange(of: currentTurns) {
            ensureRotationCache(for: currentTurns)
        }
        .fullScreenCover(item: $textComposerTarget) { payload in
            TextAnnotationComposerView(
                initialText: payload.initialText,
                initialColor: payload.initialColor,
                initialCapsule: payload.initialCapsule,
                onCancel: {
                    textComposerTarget = nil
                },
                onDone: { text, color, hasCapsule in
                    commitTextFromComposer(payload: payload, text: text, color: color, hasCapsule: hasCapsule)
                    textComposerTarget = nil
                }
            )
        }
    }

    // MARK: - Top Bars

    private var topBar: some View {
        HStack(spacing: 12) {
            Button("取消", action: onCancel)
                .font(.body)
                .foregroundStyle(.white)
                .padding(.vertical, 8)
                .padding(.horizontal, 4)
                .accessibilityIdentifier("editorCancel")

            Spacer()

            Button {
                selectedTextID = nil
                _ = history.undo()
            } label: {
                Image(systemName: "arrow.uturn.backward")
                    .font(.system(size: 17, weight: .medium))
                    .foregroundStyle(history.canUndo ? .white : .white.opacity(0.3))
                    .frame(width: 40, height: 40)
            }
            .disabled(!history.canUndo)
            .accessibilityLabel("撤销")
            .accessibilityIdentifier("editorUndo")

            Button("还原") {
                selectedTextID = nil
                history.reset()
            }
            .font(.subheadline.weight(.medium))
            .foregroundStyle(history.canReset ? .white : .white.opacity(0.32))
            .disabled(!history.canReset)
            .padding(.horizontal, 6)
            .padding(.vertical, 8)
            .accessibilityIdentifier("editorReset")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 6)
    }

    private var cropTopBar: some View {
        HStack {
            Text("裁剪与旋转")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.white)
        }
        .frame(height: 44)
    }

    // MARK: - Canvas Viewport

    private var canvasViewport: some View {
        GeometryReader { geo in
            ZStack {
                if let rotated = activeRotatedImage {
                    let visibleCrop: NormalizedRect = isCropping ? .full : displayedState.cropRect.clamped(minSide: 0.01)
                    let cropPx = visibleCrop.pixelRect(imageWidth: rotated.width, imageHeight: rotated.height)
                    let displayCG = isCropping ? rotated : (rotated.cropping(to: cropPx) ?? rotated)
                    let pixelAspect = CGFloat(displayCG.width) / max(CGFloat(displayCG.height), 1)

                    let pad: CGFloat = isCropping ? 24 : 10
                    let availW = max(1, geo.size.width - pad * 2)
                    let availH = max(1, geo.size.height - pad * 2)
                    let fitSize = fittedSize(aspect: pixelAspect, in: CGSize(width: availW, height: availH))

                    let baseMinEdge = CGFloat(min(rotated.width, rotated.height))
                    let displayScale = fitSize.width / max(visibleCrop.width * CGFloat(rotated.width), 1)

                    ZStack {
                        // 1. Base photo
                        Image(decorative: displayCG, scale: 1)
                            .resizable()
                            .frame(width: fitSize.width, height: fitSize.height)

                        // 2. Live Mosaic Layer (precomputed CIPixellate masked by stroke canvas)
                        if let pixFull = activePixelatedImage,
                           (!displayedState.mosaicStrokes.isEmpty || activeMosaicStroke != nil) {
                            let pixDisplay = isCropping ? pixFull : (pixFull.cropping(to: cropPx) ?? pixFull)
                            Image(decorative: pixDisplay, scale: 1)
                                .resizable()
                                .frame(width: fitSize.width, height: fitSize.height)
                                .mask {
                                    Canvas { ctx, size in
                                        let allMosaic = displayedState.mosaicStrokes + (activeMosaicStroke.map { [$0] } ?? [])
                                        for stroke in allMosaic where !stroke.points.isEmpty {
                                            let pts = stroke.points.map { canvasPoint($0, crop: visibleCrop, size: size) }
                                            let w = max(6, stroke.brushWidthNormalized * baseMinEdge * displayScale)
                                            drawCanvasStroke(in: ctx, points: pts, color: .white, lineWidth: w)
                                        }
                                    }
                                    .frame(width: fitSize.width, height: fitSize.height)
                                }
                        }

                        // 3. Brush Doodle & Shape Annotations Layer
                        Canvas { ctx, size in
                            let allBrush = displayedState.brushStrokes + (activeBrushStroke.map { [$0] } ?? [])
                            for stroke in allBrush where !stroke.points.isEmpty {
                                let pts = stroke.points.map { canvasPoint($0, crop: visibleCrop, size: size) }
                                let w = max(1.5, stroke.lineWidthNormalized * baseMinEdge * displayScale)
                                drawCanvasStroke(in: ctx, points: pts, color: stroke.color.swiftUIColor, lineWidth: w)
                            }

                            let allShapes = displayedState.shapes + (activeShape.map { [$0] } ?? [])
                            for shape in allShapes {
                                let start = canvasPoint(shape.start, crop: visibleCrop, size: size)
                                let end = canvasPoint(shape.end, crop: visibleCrop, size: size)
                                let w = max(1.5, shape.lineWidthNormalized * baseMinEdge * displayScale)
                                drawCanvasShape(
                                    in: ctx,
                                    kind: shape.kind,
                                    start: start,
                                    end: end,
                                    color: shape.color.swiftUIColor,
                                    lineWidth: w,
                                    minSide: min(size.width, size.height)
                                )
                            }
                        }
                        .frame(width: fitSize.width, height: fitSize.height)
                        .allowsHitTesting(false)

                        // 4. Drawing gesture capture surface (when draw / mosaic / shape active and not cropping)
                        if !isCropping && (activeTool == .draw || activeTool == .mosaic || activeTool == .shape) {
                            Color.clear
                                .contentShape(Rectangle())
                                .frame(width: fitSize.width, height: fitSize.height)
                                .gesture(drawingGesture(canvasSize: fitSize, visibleCrop: visibleCrop))
                        } else if !isCropping {
                            Color.clear
                                .contentShape(Rectangle())
                                .frame(width: fitSize.width, height: fitSize.height)
                                .onTapGesture {
                                    selectedTextID = nil
                                }
                        }

                        // 5. Interactive Text Annotations
                        ForEach(displayedState.texts) { item in
                            let pos = canvasPoint(item.center, crop: visibleCrop, size: fitSize)
                            let fontSize = max(10, item.fontSizeNormalized * item.scale * baseMinEdge * displayScale)
                            let isDraggingThis = draggingTextID == item.id
                            let isSelectedThis = !isCropping && selectedTextID == item.id

                            textBubbleView(item: item, fontSize: fontSize, selected: isSelectedThis)
                                .scaleEffect(isDraggingThis ? textPinchScale : 1.0)
                                .rotationEffect(Angle(radians: Double(item.rotationRadians)) + (isDraggingThis ? textTwistAngle : .zero))
                                .position(
                                    x: pos.x + (isDraggingThis ? textDragTranslation.width : 0),
                                    y: pos.y + (isDraggingThis ? textDragTranslation.height : 0)
                                )
                                .opacity(isDraggingThis && hoveringTrash ? 0.55 : 1.0)
                                .allowsHitTesting(!isCropping)
                                .onTapGesture {
                                    if selectedTextID == item.id {
                                        openTextEditor(for: item)
                                    } else {
                                        selectedTextID = item.id
                                    }
                                }
                                .gesture(textDragGesture(item: item, canvasSize: fitSize, visibleCrop: visibleCrop))
                                .simultaneousGesture(textTransformGesture(item: item))
                        }

                        // 6. Crop Interactive Overlay
                        if isCropping {
                            CropOverlayView(
                                cropRect: $cropDraft.cropRect,
                                lockedAspect: aspectPreset.ratio,
                                imageAspect: pixelAspect
                            )
                            .frame(width: fitSize.width, height: fitSize.height)
                        }
                    }
                    .frame(width: fitSize.width, height: fitSize.height)
                    .clipped()
                    .frame(width: geo.size.width, height: geo.size.height)
                } else {
                    ProgressView()
                        .tint(.white)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        }
    }

    // MARK: - Text Bubble View & Gestures

    private func textBubbleView(item: TextAnnotation, fontSize: CGFloat, selected: Bool) -> some View {
        let fgColor: Color = item.hasBackgroundCapsule
            ? (item.color.isLight ? .black : .white)
            : item.color.swiftUIColor

        return Text(item.text)
            .font(.system(size: fontSize, weight: .semibold))
            .multilineTextAlignment(.center)
            .foregroundStyle(fgColor)
            .padding(.horizontal, item.hasBackgroundCapsule ? fontSize * 0.45 : 4)
            .padding(.vertical, item.hasBackgroundCapsule ? fontSize * 0.28 : 2)
            .background {
                if item.hasBackgroundCapsule {
                    RoundedRectangle(cornerRadius: fontSize * 0.28, style: .continuous)
                        .fill(item.color.swiftUIColor)
                }
            }
            .shadow(color: item.hasBackgroundCapsule ? .clear : .black.opacity(0.75), radius: fontSize * 0.12, y: fontSize * 0.05)
            .overlay {
                if selected {
                    RoundedRectangle(cornerRadius: fontSize * 0.3, style: .continuous)
                        .stroke(Color.white.opacity(0.9), style: StrokeStyle(lineWidth: 1.4, dash: [5, 4]))
                        .padding(-4)
                }
            }
            .overlay(alignment: .topTrailing) {
                if selected {
                    Button {
                        deleteText(id: item.id)
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 20))
                            .symbolRenderingMode(.palette)
                            .foregroundStyle(.white, .red)
                    }
                    .offset(x: 12, y: -12)
                    .accessibilityLabel("删除文字标注")
                }
            }
    }

    private func textDragGesture(item: TextAnnotation, canvasSize: CGSize, visibleCrop: NormalizedRect) -> some Gesture {
        DragGesture(minimumDistance: 3, coordinateSpace: .global)
            .onChanged { value in
                if draggingTextID == nil {
                    draggingTextID = item.id
                    selectedTextID = item.id
                }
                guard draggingTextID == item.id else { return }
                textDragTranslation = value.translation
                hoveringTrash = trashFrame.insetBy(dx: -24, dy: -24).contains(value.location)
            }
            .onEnded { value in
                guard draggingTextID == item.id else { return }
                let droppedInTrash = trashFrame.insetBy(dx: -24, dy: -24).contains(value.location)
                draggingTextID = nil
                textDragTranslation = .zero
                hoveringTrash = false

                if droppedInTrash {
                    deleteText(id: item.id)
                } else {
                    let dxNorm = (value.translation.width / max(canvasSize.width, 1)) * visibleCrop.width
                    let dyNorm = (value.translation.height / max(canvasSize.height, 1)) * visibleCrop.height
                    var next = history.current
                    if let idx = next.texts.firstIndex(where: { $0.id == item.id }) {
                        next.texts[idx].center = NormalizedPoint(
                            x: min(max(next.texts[idx].center.x + dxNorm, 0.02), 0.98),
                            y: min(max(next.texts[idx].center.y + dyNorm, 0.02), 0.98)
                        )
                        history.commit(next)
                    }
                }
            }
    }

    private func textTransformGesture(item: TextAnnotation) -> some Gesture {
        SimultaneousGesture(
            MagnificationGesture()
                .onChanged { scale in
                    if draggingTextID == nil { draggingTextID = item.id }
                    guard draggingTextID == item.id else { return }
                    textPinchScale = scale
                }
                .onEnded { scale in
                    guard draggingTextID == item.id else { return }
                    textPinchScale = 1.0
                    draggingTextID = nil
                    var next = history.current
                    if let idx = next.texts.firstIndex(where: { $0.id == item.id }) {
                        next.texts[idx].scale = min(max(next.texts[idx].scale * scale, 0.35), 4.5)
                        history.commit(next)
                    }
                },
            RotationGesture()
                .onChanged { angle in
                    if draggingTextID == nil { draggingTextID = item.id }
                    guard draggingTextID == item.id else { return }
                    textTwistAngle = angle
                }
                .onEnded { angle in
                    guard draggingTextID == item.id else { return }
                    textTwistAngle = .zero
                    draggingTextID = nil
                    var next = history.current
                    if let idx = next.texts.firstIndex(where: { $0.id == item.id }) {
                        next.texts[idx].rotationRadians += CGFloat(angle.radians)
                        history.commit(next)
                    }
                }
        )
    }

    private var trashDropZone: some View {
        HStack(spacing: 6) {
            Image(systemName: hoveringTrash ? "trash.fill" : "trash")
                .font(.system(size: 16, weight: .semibold))
            Text(hoveringTrash ? "松手即可删除" : "拖到此处删除")
                .font(.footnote.weight(.medium))
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 18)
        .padding(.vertical, 11)
        .background(hoveringTrash ? Color.red : Color.black.opacity(0.75), in: Capsule())
        .overlay {
            Capsule().stroke(.white.opacity(hoveringTrash ? 0.9 : 0.35), lineWidth: 1)
        }
        .scaleEffect(hoveringTrash ? 1.08 : 1.0)
        .animation(.easeInOut(duration: 0.14), value: hoveringTrash)
        .background(
            GeometryReader { geo in
                Color.clear
                    .onAppear { trashFrame = geo.frame(in: .global) }
                    .onChange(of: geo.frame(in: .global)) { trashFrame = $1 }
            }
        )
    }

    // MARK: - Drawing Gestures (Brush, Mosaic, Shape)

    private func drawingGesture(canvasSize: CGSize, visibleCrop: NormalizedRect) -> some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .local)
            .onChanged { value in
                selectedTextID = nil
                let pt = normalizedPoint(from: value.location, size: canvasSize, crop: visibleCrop)
                switch activeTool {
                case .draw:
                    if activeBrushStroke == nil {
                        activeBrushStroke = BrushStroke(
                            points: [pt],
                            color: selectedColor,
                            lineWidthNormalized: strokeWidth.brushNormalized
                        )
                    } else {
                        if let last = activeBrushStroke?.points.last,
                           hypot(last.x - pt.x, last.y - pt.y) < 0.0025 {
                            return
                        }
                        activeBrushStroke?.points.append(pt)
                    }

                case .mosaic:
                    if activeMosaicStroke == nil {
                        activeMosaicStroke = MosaicStroke(
                            points: [pt],
                            brushWidthNormalized: strokeWidth.mosaicNormalized
                        )
                    } else {
                        if let last = activeMosaicStroke?.points.last,
                           hypot(last.x - pt.x, last.y - pt.y) < 0.003 {
                            return
                        }
                        activeMosaicStroke?.points.append(pt)
                    }

                case .shape:
                    if activeShape == nil {
                        activeShape = ShapeAnnotation(
                            kind: shapeKind,
                            start: pt,
                            end: pt,
                            color: selectedColor,
                            lineWidthNormalized: strokeWidth.brushNormalized
                        )
                    } else {
                        activeShape?.end = pt
                    }

                case .text, .crop:
                    break
                }
            }
            .onEnded { _ in
                switch activeTool {
                case .draw:
                    if let stroke = activeBrushStroke, !stroke.points.isEmpty {
                        var next = history.current
                        next.brushStrokes.append(stroke)
                        history.commit(next)
                    }
                    activeBrushStroke = nil

                case .mosaic:
                    if let stroke = activeMosaicStroke, !stroke.points.isEmpty {
                        var next = history.current
                        next.mosaicStrokes.append(stroke)
                        history.commit(next)
                    }
                    activeMosaicStroke = nil

                case .shape:
                    if let shape = activeShape,
                       hypot(shape.end.x - shape.start.x, shape.end.y - shape.start.y) >= 0.012 {
                        var next = history.current
                        next.shapes.append(shape)
                        history.commit(next)
                    }
                    activeShape = nil

                case .text, .crop:
                    break
                }
            }
    }

    // MARK: - Bottom Toolbars

    private var editorBottomBar: some View {
        VStack(spacing: 10) {
            // Contextual secondary tool options
            secondaryBar
                .frame(minHeight: 40)

            // Main tool dock + Done button
            HStack(spacing: 6) {
                ForEach(EditorTool.allCases) { tool in
                    Button {
                        handleToolTap(tool)
                    } label: {
                        VStack(spacing: 3) {
                            Image(systemName: tool.icon)
                                .font(.system(size: 19, weight: .medium))
                            Text(tool.label)
                                .font(.system(size: 10, weight: .medium))
                        }
                        .foregroundStyle(activeTool == tool ? Color.wao : .white.opacity(0.88))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                        .contentShape(Rectangle())
                    }
                    .accessibilityLabel(tool.label)
                    .accessibilityIdentifier("editorTool-\(tool.rawValue)")
                }

                Button(action: finalizeEdits) {
                    Text("完成")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 9)
                        .background(Color.wao, in: Capsule())
                }
                .disabled(finalizing)
                .accessibilityIdentifier("editorDone")
            }
            .padding(.horizontal, 12)
            .padding(.bottom, 8)
        }
        .padding(.top, 8)
        .background(Color.black.opacity(0.92).ignoresSafeArea(edges: .bottom))
    }

    @ViewBuilder
    private var secondaryBar: some View {
        switch activeTool {
        case .draw:
            HStack(spacing: 12) {
                colorSwatches
                Divider().frame(height: 18).overlay(.white.opacity(0.25))
                widthPicker
            }
            .padding(.horizontal, 14)

        case .mosaic:
            HStack(spacing: 14) {
                Text("涂抹打码")
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.75))
                widthPicker
            }
            .padding(.horizontal, 14)

        case .shape:
            HStack(spacing: 10) {
                HStack(spacing: 6) {
                    ForEach(AnnotationShapeKind.allCases, id: \.self) { kind in
                        Button {
                            shapeKind = kind
                        } label: {
                            Image(systemName: kind == .rectangle ? "rectangle" : "arrow.up.right")
                                .font(.system(size: 14, weight: .semibold))
                                .foregroundStyle(shapeKind == kind ? .black : .white)
                                .frame(width: 30, height: 28)
                                .background(
                                    shapeKind == kind ? Color.white : Color.white.opacity(0.16),
                                    in: RoundedRectangle(cornerRadius: 7)
                                )
                        }
                        .accessibilityLabel(kind.title)
                        .accessibilityIdentifier("editorShape-\(kind.rawValue)")
                    }
                }
                Divider().frame(height: 18).overlay(.white.opacity(0.25))
                colorSwatches
                Divider().frame(height: 18).overlay(.white.opacity(0.25))
                widthPicker
            }
            .padding(.horizontal, 12)

        case .text:
            HStack(spacing: 12) {
                Button {
                    openNewTextEditor()
                } label: {
                    Label("添加文字", systemImage: "plus")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 7)
                        .background(.white.opacity(0.18), in: Capsule())
                }
                .accessibilityIdentifier("editorAddText")

                if let selectedID = selectedTextID,
                   let selected = history.current.texts.first(where: { $0.id == selectedID }) {
                    Button("编辑选中") {
                        openTextEditor(for: selected)
                    }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 7)
                    .background(Color.wao, in: Capsule())
                } else {
                    Text("拖动定位 · 双指缩放旋转 · 点击再编辑")
                        .font(.caption2)
                        .foregroundStyle(.white.opacity(0.62))
                        .lineLimit(1)
                }
            }
            .padding(.horizontal, 14)

        case .crop:
            EmptyView()
        }
    }

    private var colorSwatches: some View {
        HStack(spacing: 10) {
            ForEach(EditorColor.palette, id: \.self) { color in
                let isSelected = selectedColor == color
                Button {
                    selectedColor = color
                } label: {
                    Circle()
                        .fill(color.swiftUIColor)
                        .frame(width: isSelected ? 24 : 20, height: isSelected ? 24 : 20)
                        .overlay {
                            Circle()
                                .stroke(.white, lineWidth: isSelected ? 2.5 : 1.2)
                        }
                        .frame(width: 28, height: 28)
                }
            }
        }
    }

    private var widthPicker: some View {
        HStack(spacing: 8) {
            ForEach(StrokeWidthOption.allCases) { option in
                let isSelected = strokeWidth == option
                Button {
                    strokeWidth = option
                } label: {
                    Circle()
                        .fill(isSelected ? Color.wao : .white.opacity(0.82))
                        .frame(width: option.dotDiameter, height: option.dotDiameter)
                        .frame(width: 26, height: 26)
                        .background(isSelected ? Color.white.opacity(0.18) : .clear, in: Circle())
                }
                .accessibilityLabel("线宽 " + option.accessibilityName)
            }
        }
    }

    // MARK: - Crop Mode Bottom Controls

    private var cropBottomBar: some View {
        VStack(spacing: 12) {
            // Rotate 90° + Aspect ratio presets
            HStack(spacing: 10) {
                Button {
                    cropDraft = cropDraft.rotated90Clockwise()
                    ensureRotationCache(for: cropDraft.normalizedQuarterTurns)
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "rotate.right")
                        Text("旋转 90°")
                    }
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .background(.white.opacity(0.18), in: Capsule())
                }
                .accessibilityIdentifier("editorRotate90")

                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(CropAspectPreset.allCases) { preset in
                            let selected = aspectPreset == preset
                            Button {
                                applyAspectPreset(preset)
                            } label: {
                                Text(preset.title)
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(selected ? .black : .white.opacity(0.88))
                                    .padding(.horizontal, 11)
                                    .padding(.vertical, 6)
                                    .background(selected ? Color.white : Color.white.opacity(0.14), in: Capsule())
                            }
                            .accessibilityIdentifier("editorAspect-\(preset.rawValue)")
                        }
                    }
                }
            }
            .padding(.horizontal, 14)

            // Crop cancel / reset / confirm bar
            HStack {
                Button {
                    isCropping = false
                    activeTool = .draw
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(width: 48, height: 44)
                }
                .accessibilityLabel("取消裁剪")
                .accessibilityIdentifier("editorCropCancel")

                Spacer()

                Button("重置裁剪") {
                    cropDraft.cropRect = .full
                    aspectPreset = .free
                }
                .font(.subheadline)
                .foregroundStyle(cropDraft.cropRect.isFull ? .white.opacity(0.35) : .white)
                .disabled(cropDraft.cropRect.isFull)
                .accessibilityIdentifier("editorCropReset")

                Spacer()

                Button {
                    history.commit(cropDraft)
                    isCropping = false
                    activeTool = .draw
                } label: {
                    Image(systemName: "checkmark")
                        .font(.system(size: 18, weight: .bold))
                        .foregroundStyle(.white)
                        .frame(width: 48, height: 44)
                        .background(Color.wao, in: Circle())
                }
                .accessibilityLabel("确认裁剪")
                .accessibilityIdentifier("editorCropConfirm")
            }
            .padding(.horizontal, 18)
            .padding(.bottom, 8)
        }
        .padding(.top, 10)
        .background(Color.black.opacity(0.92).ignoresSafeArea(edges: .bottom))
    }

    // MARK: - Actions & Helpers

    private func handleToolTap(_ tool: EditorTool) {
        selectedTextID = nil
        switch tool {
        case .crop:
            cropDraft = history.current
            aspectPreset = .free
            isCropping = true
            activeTool = .crop
        case .text:
            activeTool = .text
            openNewTextEditor()
        case .draw, .mosaic, .shape:
            activeTool = tool
        }
    }

    private func applyAspectPreset(_ preset: CropAspectPreset) {
        aspectPreset = preset
        guard let ratio = preset.ratio, let rotated = activeRotatedImage else { return }
        let imageAspect = CGFloat(rotated.width) / max(CGFloat(rotated.height), 1)
        cropDraft.cropRect = NormalizedRect.fitted(targetAspect: ratio, imageAspect: imageAspect, inside: .full)
    }

    private func openNewTextEditor() {
        textComposerTarget = TextComposerPayload(
            editingID: nil,
            initialText: "",
            initialColor: selectedColor,
            initialCapsule: true
        )
    }

    private func openTextEditor(for item: TextAnnotation) {
        textComposerTarget = TextComposerPayload(
            editingID: item.id,
            initialText: item.text,
            initialColor: item.color,
            initialCapsule: item.hasBackgroundCapsule
        )
    }

    private func commitTextFromComposer(payload: TextComposerPayload, text: String, color: EditorColor, hasCapsule: Bool) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        var next = history.current
        if let editingID = payload.editingID {
            if trimmed.isEmpty {
                next.texts.removeAll { $0.id == editingID }
                selectedTextID = nil
            } else if let idx = next.texts.firstIndex(where: { $0.id == editingID }) {
                next.texts[idx].text = trimmed
                next.texts[idx].color = color
                next.texts[idx].hasBackgroundCapsule = hasCapsule
                selectedTextID = editingID
            }
        } else if !trimmed.isEmpty {
            let center = NormalizedPoint(x: next.cropRect.midX, y: next.cropRect.midY)
            let created = TextAnnotation(
                text: trimmed,
                center: center,
                color: color,
                hasBackgroundCapsule: hasCapsule
            )
            next.texts.append(created)
            selectedTextID = created.id
        }
        history.commit(next)
    }

    private func deleteText(id: UUID) {
        var next = history.current
        next.texts.removeAll { $0.id == id }
        if selectedTextID == id { selectedTextID = nil }
        history.commit(next)
    }

    private func finalizeEdits() {
        guard !finalizing else { return }
        finalizing = true
        let finalState = history.current
        let raw = sourceData
        Task.detached(priority: .userInitiated) {
            let result: (UIImage?, Int?) = autoreleasepool {
                guard let base = try? ChatImageProcessor.normalizedOrientation(raw, maxPixelSize: 2048) else {
                    return (nil, nil)
                }
                let rendered = finalState.isIdentity
                    ? base
                    : (ChatImageRenderer.render(baseImage: base, state: finalState, maxOutputLongEdge: 2048) ?? base)
                let preview = UIImage(cgImage: rendered)
                let area = Double(finalState.cropRect.width * finalState.cropRect.height)
                let estimated = finalState.isIdentity
                    ? raw.count
                    : max(1024, Int(Double(raw.count) * max(area, 0.1)))
                return (preview, estimated)
            }
            await MainActor.run {
                finalizing = false
                onComplete(finalState, result.0, result.1)
            }
        }
    }

    private func loadEditorImages() async {
        let raw = sourceData
        let initialTurns = history.current.normalizedQuarterTurns
        let loaded: (CGImage, CGImage, CGImage?)? = await Task.detached(priority: .userInitiated) {
            autoreleasepool {
                guard let base = try? ChatImageProcessor.normalizedOrientation(raw, maxPixelSize: 1600) else {
                    return nil
                }
                let rotated = ChatImageRenderer.rotateCGImage(base, quarterTurns: initialTurns) ?? base
                let pix = ChatImageRenderer.makePixelatedImage(rotated)
                return (base, rotated, pix)
            }
        }.value
        guard !Task.isCancelled, let (base, rotated, pix) = loaded else { return }
        baseImage = base
        rotatedCache[0] = base
        rotatedCache[initialTurns] = rotated
        if let pix { pixelatedCache[initialTurns] = pix }
    }

    private func ensureRotationCache(for turns: Int) {
        let normalized = ((turns % 4) + 4) % 4
        guard let base = baseImage else { return }
        if rotatedCache[normalized] == nil,
           let rotated = ChatImageRenderer.rotateCGImage(base, quarterTurns: normalized) {
            rotatedCache[normalized] = rotated
        }
        if pixelatedCache[normalized] == nil, let rotated = rotatedCache[normalized] {
            Task.detached(priority: .userInitiated) {
                let pix = ChatImageRenderer.makePixelatedImage(rotated)
                await MainActor.run {
                    if let pix { pixelatedCache[normalized] = pix }
                }
            }
        }
    }

    // MARK: - Coordinate & Canvas Drawing Helpers

    private func fittedSize(aspect: CGFloat, in container: CGSize) -> CGSize {
        guard aspect > 0, container.width > 0, container.height > 0 else { return container }
        let containerAspect = container.width / container.height
        if containerAspect > aspect {
            let h = container.height
            return CGSize(width: h * aspect, height: h)
        } else {
            let w = container.width
            return CGSize(width: w, height: w / aspect)
        }
    }

    private func canvasPoint(_ fullPoint: NormalizedPoint, crop: NormalizedRect, size: CGSize) -> CGPoint {
        let c = crop.toCanvas(fullPoint)
        return CGPoint(x: c.x * size.width, y: c.y * size.height)
    }

    private func normalizedPoint(from localPoint: CGPoint, size: CGSize, crop: NormalizedRect) -> NormalizedPoint {
        let u = min(max(localPoint.x / max(size.width, 1), 0), 1)
        let v = min(max(localPoint.y / max(size.height, 1), 0), 1)
        return crop.toFullImage(NormalizedPoint(x: u, y: v))
    }

    private func drawCanvasStroke(in context: GraphicsContext, points: [CGPoint], color: Color, lineWidth: CGFloat) {
        guard let first = points.first else { return }
        if points.count == 1 {
            let r = lineWidth / 2
            context.fill(
                Path(ellipseIn: CGRect(x: first.x - r, y: first.y - r, width: lineWidth, height: lineWidth)),
                with: .color(color)
            )
            return
        }
        var path = Path()
        path.move(to: first)
        if points.count == 2 {
            path.addLine(to: points[1])
        } else {
            for idx in 1..<(points.count - 1) {
                let mid = CGPoint(
                    x: (points[idx].x + points[idx + 1].x) * 0.5,
                    y: (points[idx].y + points[idx + 1].y) * 0.5
                )
                path.addQuadCurve(to: mid, control: points[idx])
            }
            if let last = points.last {
                path.addLine(to: last)
            }
        }
        context.stroke(
            path,
            with: .color(color),
            style: StrokeStyle(lineWidth: lineWidth, lineCap: .round, lineJoin: .round)
        )
    }

    private func drawCanvasShape(
        in context: GraphicsContext,
        kind: AnnotationShapeKind,
        start: CGPoint,
        end: CGPoint,
        color: Color,
        lineWidth: CGFloat,
        minSide: CGFloat
    ) {
        switch kind {
        case .rectangle:
            let rect = CGRect(
                x: min(start.x, end.x),
                y: min(start.y, end.y),
                width: abs(end.x - start.x),
                height: abs(end.y - start.y)
            )
            guard rect.width >= 1 || rect.height >= 1 else { return }
            let radius = min(lineWidth * 0.9, min(rect.width, rect.height) * 0.25)
            let path = Path(roundedRect: rect, cornerRadius: radius)
            context.stroke(path, with: .color(color), style: StrokeStyle(lineWidth: lineWidth, lineCap: .round, lineJoin: .round))

        case .arrow:
            let dx = end.x - start.x
            let dy = end.y - start.y
            let length = hypot(dx, dy)
            guard length >= 2 else { return }
            let angle = atan2(dy, dx)
            let headLength = min(length * 0.55, max(lineWidth * 4.0, minSide * 0.032))
            let headAngle: CGFloat = 28 * .pi / 180

            let shaftEnd = CGPoint(
                x: end.x - cos(angle) * headLength * 0.68,
                y: end.y - sin(angle) * headLength * 0.68
            )
            var shaft = Path()
            shaft.move(to: start)
            shaft.addLine(to: shaftEnd)
            context.stroke(shaft, with: .color(color), style: StrokeStyle(lineWidth: lineWidth, lineCap: .round, lineJoin: .round))

            let wing1 = CGPoint(
                x: end.x - cos(angle - headAngle) * headLength,
                y: end.y - sin(angle - headAngle) * headLength
            )
            let wing2 = CGPoint(
                x: end.x - cos(angle + headAngle) * headLength,
                y: end.y - sin(angle + headAngle) * headLength
            )
            var head = Path()
            head.move(to: end)
            head.addLine(to: wing1)
            head.addLine(to: wing2)
            head.closeSubpath()
            context.fill(head, with: .color(color))
        }
    }
}

// MARK: - Interactive Crop Overlay (4 Corners + 4 Edges + Interior Pan + 3x3 Grid)

private struct CropOverlayView: View {
    @Binding var cropRect: NormalizedRect
    let lockedAspect: CGFloat?
    let imageAspect: CGFloat

    private enum Handle {
        case topLeft, topRight, bottomLeft, bottomRight
        case top, bottom, left, right
        case move
    }

    @State private var activeHandle: Handle?
    @State private var startRect: NormalizedRect?

    var body: some View {
        GeometryReader { geo in
            let w = max(1, geo.size.width)
            let h = max(1, geo.size.height)
            let rect = CGRect(
                x: cropRect.x * w,
                y: cropRect.y * h,
                width: cropRect.width * w,
                height: cropRect.height * h
            )

            ZStack {
                // Dimmed outer mask using even-odd fill
                Path { path in
                    path.addRect(CGRect(origin: .zero, size: geo.size))
                    path.addRect(rect)
                }
                .fill(Color.black.opacity(0.62), style: FillStyle(eoFill: true))

                // Rule of thirds grid lines
                Path { path in
                    for i in 1...2 {
                        let gx = rect.minX + rect.width * CGFloat(i) / 3
                        path.move(to: CGPoint(x: gx, y: rect.minY))
                        path.addLine(to: CGPoint(x: gx, y: rect.maxY))

                        let gy = rect.minY + rect.height * CGFloat(i) / 3
                        path.move(to: CGPoint(x: rect.minX, y: gy))
                        path.addLine(to: CGPoint(x: rect.maxX, y: gy))
                    }
                }
                .stroke(Color.white.opacity(0.45), lineWidth: 0.75)

                // Crisp border
                Rectangle()
                    .stroke(Color.white, lineWidth: 1.5)
                    .frame(width: rect.width, height: rect.height)
                    .position(x: rect.midX, y: rect.midY)

                // L-shaped corner brackets & edge midpoint bars
                cornerBrackets(for: rect)
            }
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 0, coordinateSpace: .local)
                    .onChanged { value in
                        if activeHandle == nil {
                            startRect = cropRect
                            activeHandle = hitTestHandle(point: value.startLocation, rect: rect)
                        }
                        guard let handle = activeHandle, let initial = startRect else { return }
                        let dx = value.translation.width / w
                        let dy = value.translation.height / h
                        cropRect = updatedCrop(initial: initial, handle: handle, dx: dx, dy: dy)
                    }
                    .onEnded { _ in
                        activeHandle = nil
                        startRect = nil
                    }
            )
        }
    }

    private func cornerBrackets(for rect: CGRect) -> some View {
        let len: CGFloat = min(22, min(rect.width, rect.height) * 0.35)
        let thick: CGFloat = 3.5
        return Path { p in
            // Top-left
            p.move(to: CGPoint(x: rect.minX, y: rect.minY + len))
            p.addLine(to: CGPoint(x: rect.minX, y: rect.minY))
            p.addLine(to: CGPoint(x: rect.minX + len, y: rect.minY))
            // Top-right
            p.move(to: CGPoint(x: rect.maxX - len, y: rect.minY))
            p.addLine(to: CGPoint(x: rect.maxX, y: rect.minY))
            p.addLine(to: CGPoint(x: rect.maxX, y: rect.minY + len))
            // Bottom-left
            p.move(to: CGPoint(x: rect.minX, y: rect.maxY - len))
            p.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
            p.addLine(to: CGPoint(x: rect.minX + len, y: rect.maxY))
            // Bottom-right
            p.move(to: CGPoint(x: rect.maxX - len, y: rect.maxY))
            p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
            p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY - len))

            // Edge midpoint bars
            let bar: CGFloat = min(18, min(rect.width, rect.height) * 0.25)
            p.move(to: CGPoint(x: rect.midX - bar / 2, y: rect.minY))
            p.addLine(to: CGPoint(x: rect.midX + bar / 2, y: rect.minY))
            p.move(to: CGPoint(x: rect.midX - bar / 2, y: rect.maxY))
            p.addLine(to: CGPoint(x: rect.midX + bar / 2, y: rect.maxY))
            p.move(to: CGPoint(x: rect.minX, y: rect.midY - bar / 2))
            p.addLine(to: CGPoint(x: rect.minX, y: rect.midY + bar / 2))
            p.move(to: CGPoint(x: rect.maxX, y: rect.midY - bar / 2))
            p.addLine(to: CGPoint(x: rect.maxX, y: rect.midY + bar / 2))
        }
        .stroke(Color.white, style: StrokeStyle(lineWidth: thick, lineCap: .square, lineJoin: .miter))
    }

    private func hitTestHandle(point: CGPoint, rect: CGRect) -> Handle {
        let cornerHit: CGFloat = 28
        let edgeHit: CGFloat = 22

        if hypot(point.x - rect.minX, point.y - rect.minY) <= cornerHit { return .topLeft }
        if hypot(point.x - rect.maxX, point.y - rect.minY) <= cornerHit { return .topRight }
        if hypot(point.x - rect.minX, point.y - rect.maxY) <= cornerHit { return .bottomLeft }
        if hypot(point.x - rect.maxX, point.y - rect.maxY) <= cornerHit { return .bottomRight }

        if abs(point.y - rect.minY) <= edgeHit && point.x >= rect.minX - edgeHit && point.x <= rect.maxX + edgeHit {
            return .top
        }
        if abs(point.y - rect.maxY) <= edgeHit && point.x >= rect.minX - edgeHit && point.x <= rect.maxX + edgeHit {
            return .bottom
        }
        if abs(point.x - rect.minX) <= edgeHit && point.y >= rect.minY - edgeHit && point.y <= rect.maxY + edgeHit {
            return .left
        }
        if abs(point.x - rect.maxX) <= edgeHit && point.y >= rect.minY - edgeHit && point.y <= rect.maxY + edgeHit {
            return .right
        }
        return .move
    }

    private func updatedCrop(initial: NormalizedRect, handle: Handle, dx: CGFloat, dy: CGFloat) -> NormalizedRect {
        let minSide: CGFloat = 0.1
        var left = initial.x
        var top = initial.y
        var right = initial.maxX
        var bottom = initial.maxY

        if handle == .move {
            let nx = min(max(initial.x + dx, 0), 1 - initial.width)
            let ny = min(max(initial.y + dy, 0), 1 - initial.height)
            return NormalizedRect(x: nx, y: ny, width: initial.width, height: initial.height)
        }

        // Apply freeform delta first
        switch handle {
        case .topLeft:
            left = min(max(0, initial.x + dx), right - minSide)
            top = min(max(0, initial.y + dy), bottom - minSide)
        case .topRight:
            right = max(min(1, initial.maxX + dx), left + minSide)
            top = min(max(0, initial.y + dy), bottom - minSide)
        case .bottomLeft:
            left = min(max(0, initial.x + dx), right - minSide)
            bottom = max(min(1, initial.maxY + dy), top + minSide)
        case .bottomRight:
            right = max(min(1, initial.maxX + dx), left + minSide)
            bottom = max(min(1, initial.maxY + dy), top + minSide)
        case .top:
            top = min(max(0, initial.y + dy), bottom - minSide)
        case .bottom:
            bottom = max(min(1, initial.maxY + dy), top + minSide)
        case .left:
            left = min(max(0, initial.x + dx), right - minSide)
        case .right:
            right = max(min(1, initial.maxX + dx), left + minSide)
        case .move:
            break
        }

        guard let targetAspect = lockedAspect, imageAspect > 0 else {
            return NormalizedRect(x: left, y: top, width: right - left, height: bottom - top).clamped(minSide: minSide)
        }

        // Enforce locked normalized ratio: normRatio = width / height = targetAspect / imageAspect
        let normRatio = targetAspect / imageAspect
        var newW = right - left
        var newH = bottom - top

        switch handle {
        case .left, .right:
            newH = newW / normRatio
            let cy = initial.midY
            top = cy - newH / 2
            bottom = cy + newH / 2
        case .top, .bottom:
            newW = newH * normRatio
            let cx = initial.midX
            left = cx - newW / 2
            right = cx + newW / 2
        case .topLeft:
            let candH = newW / normRatio
            if candH <= bottom {
                top = bottom - candH
            } else {
                newH = bottom
                newW = newH * normRatio
                left = right - newW
                top = 0
            }
        case .topRight:
            let candH = newW / normRatio
            if candH <= bottom {
                top = bottom - candH
            } else {
                newH = bottom
                newW = newH * normRatio
                right = left + newW
                top = 0
            }
        case .bottomLeft:
            let candH = newW / normRatio
            if top + candH <= 1 {
                bottom = top + candH
            } else {
                newH = 1 - top
                newW = newH * normRatio
                left = right - newW
                bottom = 1
            }
        case .bottomRight:
            let candH = newW / normRatio
            if top + candH <= 1 {
                bottom = top + candH
            } else {
                newH = 1 - top
                newW = newH * normRatio
                right = left + newW
                bottom = 1
            }
        case .move:
            break
        }

        // Fit strictly within [0, 1] while maintaining exact locked ratio
        var fitted = NormalizedRect(x: left, y: top, width: right - left, height: bottom - top)
        if fitted.width > 1 {
            fitted.width = 1
            fitted.height = 1 / normRatio
        }
        if fitted.height > 1 {
            fitted.height = 1
            fitted.width = 1 * normRatio
        }
        if fitted.width < minSide {
            fitted.width = minSide
            fitted.height = minSide / normRatio
        }
        if fitted.height < minSide {
            fitted.height = minSide
            fitted.width = minSide * normRatio
        }
        fitted.x = min(max(fitted.x, 0), max(0, 1 - fitted.width))
        fitted.y = min(max(fitted.y, 0), max(0, 1 - fitted.height))
        return fitted.clamped(minSide: minSide)
    }
}

// MARK: - Full-Screen Translucent Text Composer Modal

private struct TextComposerPayload: Identifiable {
    let id = UUID()
    let editingID: UUID?
    let initialText: String
    let initialColor: EditorColor
    let initialCapsule: Bool
}

private struct TextAnnotationComposerView: View {
    @State private var text: String
    @State private var color: EditorColor
    @State private var hasCapsule: Bool
    @FocusState private var focused: Bool

    let onCancel: () -> Void
    let onDone: (String, EditorColor, Bool) -> Void

    init(
        initialText: String,
        initialColor: EditorColor,
        initialCapsule: Bool,
        onCancel: @escaping () -> Void,
        onDone: @escaping (String, EditorColor, Bool) -> Void
    ) {
        _text = State(initialValue: initialText)
        _color = State(initialValue: initialColor)
        _hasCapsule = State(initialValue: initialCapsule)
        self.onCancel = onCancel
        self.onDone = onDone
    }

    private var foregroundColor: Color {
        hasCapsule ? (color.isLight ? .black : .white) : color.swiftUIColor
    }

    var body: some View {
        ZStack {
            Color.black.opacity(0.84).ignoresSafeArea()

            VStack(spacing: 0) {
                HStack {
                    Button("取消", action: onCancel)
                        .font(.body)
                        .foregroundStyle(.white)
                    Spacer()
                    Button("完成") {
                        onDone(text, color, hasCapsule)
                    }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
                    .background(Color.wao, in: Capsule())
                    .accessibilityIdentifier("textComposerDone")
                }
                .padding(.horizontal, 16)
                .padding(.top, 12)

                Spacer()

                // Live styled text input
                ZStack {
                    if text.isEmpty {
                        Text("输入文字标注")
                            .font(.system(size: 24, weight: .semibold))
                            .foregroundStyle(.white.opacity(0.35))
                    }
                    TextField("", text: $text, axis: .vertical)
                        .focused($focused)
                        .font(.system(size: 24, weight: .semibold))
                        .multilineTextAlignment(.center)
                        .foregroundStyle(foregroundColor)
                        .tint(foregroundColor)
                        .padding(.horizontal, hasCapsule ? 16 : 8)
                        .padding(.vertical, hasCapsule ? 10 : 6)
                        .background {
                            if hasCapsule && !text.isEmpty {
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .fill(color.swiftUIColor)
                            }
                        }
                        .frame(maxWidth: 320)
                        .accessibilityIdentifier("textComposerField")
                }
                .padding(.horizontal, 24)

                Spacer()

                // Capsule background toggle + color palette
                HStack(spacing: 14) {
                    Button {
                        hasCapsule.toggle()
                    } label: {
                        Image(systemName: hasCapsule ? "a.square.fill" : "a.square")
                            .font(.system(size: 24))
                            .foregroundStyle(hasCapsule ? Color.wao : .white)
                            .frame(width: 36, height: 36)
                    }
                    .accessibilityLabel(hasCapsule ? "关闭底色胶囊" : "开启底色胶囊")
                    .accessibilityIdentifier("textComposerCapsule")

                    Divider().frame(height: 20).overlay(.white.opacity(0.25))

                    HStack(spacing: 12) {
                        ForEach(EditorColor.palette, id: \.self) { swatch in
                            let selected = color == swatch
                            Button {
                                color = swatch
                            } label: {
                                Circle()
                                    .fill(swatch.swiftUIColor)
                                    .frame(width: selected ? 26 : 22, height: selected ? 26 : 22)
                                    .overlay {
                                        Circle().stroke(.white, lineWidth: selected ? 2.5 : 1.2)
                                    }
                            }
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .background(.black.opacity(0.45))
            }
        }
        .preferredColorScheme(.dark)
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                focused = true
            }
        }
    }
}
