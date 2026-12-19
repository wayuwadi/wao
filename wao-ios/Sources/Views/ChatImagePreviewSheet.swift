import SwiftUI

// MARK: - Preview Session Models

enum ChatImagePreviewSource: Equatable {
    case picker(pendingVideos: [DraftMedia])
    case camera
    case draft
}

struct ChatPhotoQueueItem: Identifiable, Equatable {
    let id: UUID
    let rawBytes: Data
    var draftMediaID: UUID?
    var editState: ChatImageEditState
    var isSelected: Bool
    var revision: Int
    var estimatedOriginalBytes: Int?

    init(
        id: UUID = UUID(),
        rawBytes: Data,
        draftMediaID: UUID? = nil,
        editState: ChatImageEditState = .identity,
        isSelected: Bool = true,
        revision: Int = 0,
        estimatedOriginalBytes: Int? = nil
    ) {
        self.id = id
        self.rawBytes = rawBytes
        self.draftMediaID = draftMediaID
        self.editState = editState
        self.isSelected = isSelected
        self.revision = revision
        self.estimatedOriginalBytes = estimatedOriginalBytes
    }

    var isEdited: Bool { !editState.isIdentity }

    var cacheKey: String { "\(id.uuidString)-\(revision)" }

    var displayOriginalBytes: Int {
        if let estimatedOriginalBytes { return estimatedOriginalBytes }
        if !isEdited { return rawBytes.count }
        let area = Double(editState.cropRect.width * editState.cropRect.height)
        return max(1024, Int(Double(rawBytes.count) * max(area, 0.1)))
    }
}

struct ChatImagePreviewSession: Identifiable {
    let id = UUID()
    let source: ChatImagePreviewSource
    let items: [ChatPhotoQueueItem]
    let initialIndex: Int
    let initialUseOriginal: Bool
}

enum ChatImagePreviewOutcome {
    case send(items: [ChatPhotoQueueItem], useOriginal: Bool)
    case dismiss(items: [ChatPhotoQueueItem], useOriginal: Bool, hasChanges: Bool)
}

// MARK: - Full-Dark Immersive Preview Sheet

struct ChatImagePreviewSheet: View {
    let session: ChatImagePreviewSession
    let onFinish: (ChatImagePreviewOutcome) -> Void

    @State private var items: [ChatPhotoQueueItem]
    @State private var selection: Int
    @State private var useOriginal: Bool
    @State private var showChrome = true
    @State private var zoomed = false
    @State private var hasChanges = false
    @State private var editingIndex: Int?
    @State private var previewCache: [String: UIImage] = [:]
    @State private var thumbCache: [String: UIImage] = [:]
    @GestureState private var dragOffsetY: CGFloat = 0

    init(session: ChatImagePreviewSession, onFinish: @escaping (ChatImagePreviewOutcome) -> Void) {
        self.session = session
        self.onFinish = onFinish
        _items = State(initialValue: session.items)
        let safeIndex = min(max(0, session.initialIndex), max(0, session.items.count - 1))
        _selection = State(initialValue: safeIndex)
        _useOriginal = State(initialValue: session.initialUseOriginal)
    }

    private var currentItem: ChatPhotoQueueItem? {
        guard items.indices.contains(selection) else { return nil }
        return items[selection]
    }

    private var selectedItems: [ChatPhotoQueueItem] {
        items.filter(\.isSelected)
    }

    private func selectionOrder(for item: ChatPhotoQueueItem) -> Int? {
        guard item.isSelected else { return nil }
        var order = 0
        for candidate in items where candidate.isSelected {
            order += 1
            if candidate.id == item.id { return order }
        }
        return nil
    }

    private var originalSizeText: String {
        guard let current = currentItem else { return "" }
        return ChatImageProcessor.formatByteSize(current.displayOriginalBytes)
    }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()

            // Main swipeable, zoomable pager
            TabView(selection: $selection) {
                ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                    PreviewPhotoCanvas(
                        item: item,
                        cachedImage: previewCache[item.cacheKey],
                        selected: index == selection,
                        onLoaded: { image in
                            previewCache[item.cacheKey] = image
                        },
                        onSingleTap: {
                            withAnimation(.easeInOut(duration: 0.2)) {
                                showChrome.toggle()
                            }
                        }
                    )
                    .environment(\.galleryZoom, index == selection ? $zoomed : .constant(false))
                    .tag(index)
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .offset(y: dragOffsetY)
            .scaleEffect(1 - min(max(dragOffsetY, 0) / 1100, 0.22))
            .onChange(of: selection) { zoomed = false }
            .simultaneousGesture(
                DragGesture(minimumDistance: 12, coordinateSpace: .global)
                    .updating($dragOffsetY) { drag, offset, _ in
                        let delta = drag.translation
                        if !zoomed && delta.height > abs(delta.width) * 1.5 {
                            offset = delta.height
                        }
                    }
                    .onEnded { drag in
                        let delta = drag.translation
                        guard !zoomed, delta.height > abs(delta.width) * 1.5 else { return }
                        if delta.height > 72 || (delta.height > 30 && drag.predictedEndTranslation.height > 180) {
                            dismissPreview()
                        }
                    }
            )

            // Immersive overlays (top navigation + bottom strip & toolbar)
            if showChrome {
                VStack(spacing: 0) {
                    topBar
                    Spacer(minLength: 0)
                    bottomDock
                }
                .transition(.opacity)
            }
        }
        .preferredColorScheme(.dark)
        .statusBarHidden(!showChrome)
        .fullScreenCover(isPresented: Binding(
            get: { editingIndex != nil },
            set: { if !$0 { editingIndex = nil } }
        )) {
            if let idx = editingIndex, items.indices.contains(idx) {
                ChatImageEditorView(
                    sourceData: items[idx].rawBytes,
                    initialState: items[idx].editState,
                    onCancel: {
                        editingIndex = nil
                    },
                    onComplete: { newState, previewImage, estimatedBytes in
                        items[idx].editState = newState
                        items[idx].revision += 1
                        items[idx].estimatedOriginalBytes = estimatedBytes
                        if !items[idx].isSelected {
                            items[idx].isSelected = true
                        }
                        if let previewImage {
                            let key = items[idx].cacheKey
                            previewCache[key] = previewImage
                            thumbCache[key] = previewImage
                        }
                        hasChanges = true
                        editingIndex = nil
                    }
                )
            }
        }
    }

    // MARK: - Top Bar

    private var topBar: some View {
        HStack(spacing: 10) {
            Button(action: dismissPreview) {
                Image(systemName: "xmark")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 40, height: 40)
                    .background(.white.opacity(0.14), in: Circle())
            }
            .accessibilityLabel("关闭预览")
            .accessibilityIdentifier("closePreview")

            if session.source == .draft {
                Button(action: dismissPreview) {
                    Image(systemName: "chevron.down")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(width: 36, height: 36)
                        .background(.white.opacity(0.14), in: Circle())
                }
                .accessibilityLabel("收起图片")
                .accessibilityIdentifier("collapsePreview")
            }

            Spacer()

            Text("\(selection + 1) / \(max(1, items.count))")
                .font(.subheadline.weight(.medium))
                .monospacedDigit()
                .foregroundStyle(.white)

            Spacer()

            if let current = currentItem {
                Button {
                    toggleSelection(at: selection)
                } label: {
                    let order = selectionOrder(for: current)
                    ZStack {
                        if let order {
                            Circle()
                                .fill(Color.wao)
                                .frame(width: 28, height: 28)
                            Text("\(order)")
                                .font(.system(size: 14, weight: .bold))
                                .monospacedDigit()
                                .foregroundStyle(.white)
                        } else {
                            Circle()
                                .fill(.black.opacity(0.35))
                                .frame(width: 28, height: 28)
                            Circle()
                                .stroke(.white.opacity(0.9), lineWidth: 2)
                                .frame(width: 28, height: 28)
                        }
                    }
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
                }
                .accessibilityLabel(current.isSelected ? "取消选中当前图片" : "选中当前图片")
                .accessibilityIdentifier("previewSelectToggle")
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 8)
        .padding(.bottom, 12)
        .background(
            LinearGradient(
                colors: [.black.opacity(0.72), .black.opacity(0.0)],
                startPoint: .top,
                endPoint: .bottom
            )
            .ignoresSafeArea(edges: .top)
        )
    }

    // MARK: - Bottom Thumbnail Strip & Action Bar

    private var bottomDock: some View {
        VStack(spacing: 10) {
            if items.count > 1 {
                thumbnailStrip
            }

            HStack(spacing: 12) {
                // Left: Edit button
                Button {
                    guard items.indices.contains(selection) else { return }
                    editingIndex = selection
                } label: {
                    HStack(spacing: 5) {
                        Text("编辑")
                            .font(.subheadline.weight(.medium))
                        if currentItem?.isEdited == true {
                            Circle()
                                .fill(Color.wao)
                                .frame(width: 6, height: 6)
                        }
                    }
                    .foregroundStyle(.white)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .background(.white.opacity(0.14), in: Capsule())
                }
                .accessibilityLabel("编辑图片")
                .accessibilityIdentifier("editPhoto")

                Spacer(minLength: 4)

                // Center: Original image toggle with estimated size when enabled
                Button {
                    withAnimation(.easeInOut(duration: 0.16)) {
                        useOriginal.toggle()
                        hasChanges = true
                    }
                } label: {
                    HStack(spacing: 6) {
                        ZStack {
                            if useOriginal {
                                Circle()
                                    .fill(Color.wao)
                                    .frame(width: 18, height: 18)
                                Image(systemName: "checkmark")
                                    .font(.system(size: 10, weight: .bold))
                                    .foregroundStyle(.white)
                            } else {
                                Circle()
                                    .stroke(.white.opacity(0.8), lineWidth: 1.6)
                                    .frame(width: 18, height: 18)
                            }
                        }
                        if useOriginal {
                            Text("原图 (\(originalSizeText))")
                                .font(.footnote.weight(.medium))
                                .monospacedDigit()
                                .lineLimit(1)
                        } else {
                            Text("原图")
                                .font(.footnote.weight(.medium))
                        }
                    }
                    .foregroundStyle(.white)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 9)
                    .contentShape(Rectangle())
                }
                .accessibilityLabel(useOriginal ? "已开启原图，\(originalSizeText)" : "原图")
                .accessibilityIdentifier("originalToggle")

                Spacer(minLength: 4)

                // Right: Send (N) button
                let count = selectedItems.count
                Button {
                    guard count > 0 else { return }
                    onFinish(.send(items: selectedItems, useOriginal: useOriginal))
                } label: {
                    Text(count > 0 ? "发送 (\(count))" : "发送")
                        .font(.subheadline.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(count > 0 ? .white : .white.opacity(0.45))
                        .padding(.horizontal, 16)
                        .padding(.vertical, 9)
                        .background(
                            count > 0 ? Color.wao : Color.white.opacity(0.16),
                            in: Capsule()
                        )
                }
                .disabled(count == 0)
                .accessibilityLabel(count > 0 ? "发送 \(count) 张图片" : "发送")
                .accessibilityIdentifier("sendPreviewPhotos")
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 10)
        }
        .padding(.top, 12)
        .background(
            LinearGradient(
                colors: [.black.opacity(0.0), .black.opacity(0.78), .black.opacity(0.9)],
                startPoint: .top,
                endPoint: .bottom
            )
            .ignoresSafeArea(edges: .bottom)
        )
    }

    private var thumbnailStrip: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 10) {
                    ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                        PreviewStripThumb(
                            item: item,
                            cached: thumbCache[item.cacheKey],
                            active: index == selection,
                            order: selectionOrder(for: item),
                            onLoaded: { image in
                                thumbCache[item.cacheKey] = image
                            }
                        )
                        .id(index)
                        .onTapGesture {
                            withAnimation(.easeInOut(duration: 0.18)) {
                                selection = index
                            }
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 4)
            }
            .onChange(of: selection) {
                withAnimation(.easeInOut(duration: 0.2)) {
                    proxy.scrollTo(selection, anchor: .center)
                }
            }
        }
    }

    // MARK: - Actions

    private func toggleSelection(at index: Int) {
        guard items.indices.contains(index) else { return }
        items[index].isSelected.toggle()
        hasChanges = true
    }

    private func dismissPreview() {
        onFinish(.dismiss(items: items, useOriginal: useOriginal, hasChanges: hasChanges))
    }
}

// MARK: - Supporting Preview Subviews

private struct PreviewPhotoCanvas: View {
    let item: ChatPhotoQueueItem
    let cachedImage: UIImage?
    let selected: Bool
    let onLoaded: (UIImage) -> Void
    let onSingleTap: () -> Void

    @State private var localImage: UIImage?

    var body: some View {
        ZStack {
            if let image = cachedImage ?? localImage {
                ZoomImage(image: image, onSingleTap: onSingleTap)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("待发送图片预览")
                    .accessibilityIdentifier("previewPhoto")
                    .accessibilityHidden(!selected)
            } else {
                ProgressView()
                    .tint(.white)
            }
        }
        .task(id: item.cacheKey) {
            if let cachedImage {
                localImage = cachedImage
                return
            }
            let raw = item.rawBytes
            let state = item.editState
            let rendered: UIImage? = await Task.detached(priority: .userInitiated) {
                autoreleasepool {
                    guard let base = try? ChatImageProcessor.normalizedOrientation(raw, maxPixelSize: 2048) else {
                        return nil
                    }
                    if state.isIdentity {
                        return UIImage(cgImage: base)
                    }
                    guard let composite = ChatImageRenderer.render(baseImage: base, state: state, maxOutputLongEdge: 2048) else {
                        return UIImage(cgImage: base)
                    }
                    return UIImage(cgImage: composite)
                }
            }.value
            guard !Task.isCancelled, let rendered else { return }
            localImage = rendered
            onLoaded(rendered)
        }
    }
}

private struct PreviewStripThumb: View {
    let item: ChatPhotoQueueItem
    let cached: UIImage?
    let active: Bool
    let order: Int?
    let onLoaded: (UIImage) -> Void

    @State private var image: UIImage?

    var body: some View {
        ZStack {
            if let display = cached ?? image {
                Image(uiImage: display)
                    .resizable()
                    .scaledToFill()
            } else {
                Color.white.opacity(0.12)
            }
        }
        .frame(width: 56, height: 56)
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .overlay {
            if !item.isSelected {
                RoundedRectangle(cornerRadius: 8)
                    .fill(.black.opacity(0.55))
            }
        }
        .overlay {
            RoundedRectangle(cornerRadius: 8)
                .stroke(active ? Color.wao : Color.white.opacity(0.2), lineWidth: active ? 2.5 : 1)
        }
        .overlay(alignment: .bottomLeading) {
            if item.isEdited {
                Image(systemName: "pencil")
                    .font(.system(size: 8, weight: .bold))
                    .foregroundStyle(.white)
                    .padding(3)
                    .background(Color.wao, in: Circle())
                    .padding(3)
            }
        }
        .overlay(alignment: .topTrailing) {
            if let order {
                Text("\(order)")
                    .font(.system(size: 9, weight: .bold))
                    .monospacedDigit()
                    .foregroundStyle(.white)
                    .frame(width: 16, height: 16)
                    .background(Color.wao, in: Circle())
                    .padding(3)
            }
        }
        .task(id: item.cacheKey) {
            if let cached {
                image = cached
                return
            }
            let raw = item.rawBytes
            let state = item.editState
            let decoded: UIImage? = await Task.detached(priority: .utility) {
                autoreleasepool {
                    guard let base = try? ChatImageProcessor.normalizedOrientation(raw, maxPixelSize: 240) else {
                        return nil
                    }
                    if state.isIdentity {
                        return UIImage(cgImage: base)
                    }
                    guard let out = ChatImageRenderer.render(baseImage: base, state: state, maxOutputLongEdge: 240) else {
                        return UIImage(cgImage: base)
                    }
                    return UIImage(cgImage: out)
                }
            }.value
            guard !Task.isCancelled, let decoded else { return }
            image = decoded
            onLoaded(decoded)
        }
    }
}
