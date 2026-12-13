import SwiftUI
import ImageIO

struct NoteImageStrip: View {
    let images: [NoteImage]

    var body: some View {
        HStack(spacing: 6) {
            ForEach(0..<min(images.count, 3), id: \.self) { index in
                NoteImageButton(images: images, index: index, compact: true)
            }
        }
    }
}

struct NoteImageButton: View {
    let images: [NoteImage]
    let index: Int
    var compact = false
    @State private var preview = false

    var body: some View {
        let item = images[index]
        Button { preview = true } label: {
            NotePicture(item: item, original: false) { image in
                if compact && images.count > 1 {
                    Color.clear.aspectRatio(1, contentMode: .fit)
                        .overlay { Image(uiImage: image).resizable().scaledToFill() }
                } else {
                    Image(uiImage: image).resizable().scaledToFit()
                        .frame(maxWidth: .infinity, maxHeight: compact ? 200 : 420)
                }
            }
            .overlay {
                if compact && index == 2 && images.count > 3 {
                    ZStack {
                        Color.black.opacity(0.45)
                        Text("+\(images.count - 3)").font(.headline).foregroundStyle(.white)
                    }
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("预览图片 \(index + 1)，\(item.alt)")
        .accessibilityIdentifier("noteImage-\(index)")
        .fullScreenCover(isPresented: $preview) {
            NoteGallery(images: images, selection: index)
        }
    }
}

private struct NoteGallery: View {
    let images: [NoteImage]
    @State var selection: Int
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            TabView(selection: $selection) {
                ForEach(images.indices, id: \.self) { index in
                    Group {
                        if index == selection {
                            NotePicture(item: images[index], original: true) { image in
                                ZoomImage(image: image)
                                    .accessibilityElement(children: .ignore)
                                    .accessibilityLabel(images[index].alt.isEmpty ? "原图" : images[index].alt)
                                    .accessibilityIdentifier("originalImage")
                            }
                        } else { Color.clear }
                    }.tag(index)
                }
            }.tabViewStyle(.page(indexDisplayMode: .never))
            VStack {
                HStack {
                    Button { dismiss() } label: {
                        Image(systemName: "xmark").font(.headline).frame(width: 44, height: 44)
                            .background(.white.opacity(0.15), in: Circle())
                    }.accessibilityLabel("关闭预览").accessibilityIdentifier("closePreview")
                    Spacer()
                    Text("\(selection + 1) / \(images.count)").monospacedDigit()
                }
                Spacer()
                if !images[selection].alt.isEmpty {
                    Text(images[selection].alt).font(.subheadline).lineLimit(2)
                        .padding(8).background(.black.opacity(0.6), in: RoundedRectangle(cornerRadius: 10))
                }
            }.padding(.horizontal, 16).padding(.vertical, 8).foregroundStyle(.white)
        }.preferredColorScheme(.dark)
    }
}

private struct NotePicture<Content: View>: View {
    @EnvironmentObject private var space: Workspace
    let item: NoteImage
    let original: Bool
    @ViewBuilder let content: (UIImage) -> Content
    @State private var image: UIImage?
    @State private var failed = false
    @State private var attempt = 0

    var body: some View {
        Group {
            if let image { content(image) }
            else if failed && original {
                Button("原图加载失败，点按重试") { attempt += 1 }.foregroundStyle(.white)
            } else {
                ZStack {
                    Color.secondary.opacity(0.08)
                    if failed {
                        Label("查看原图", systemImage: "photo").font(.caption).foregroundStyle(.secondary)
                    } else { ProgressView() }
                }.frame(height: 100)
            }
        }
        .task(id: "\(item.key)-\(attempt)") {
            image = nil
            failed = false
            do {
                let data = try await space.api.noteImage(item, original: original)
                try Task.checkCancellation()
                let result = try await Self.decode(data, maxPixels: original ? 4096 : 1024)
                try Task.checkCancellation()
                image = result
            } catch { if !Task.isCancelled { failed = true } }
        }
    }

    // Decode off the main actor, bounding memory even when the server returns a large original.
    nonisolated private static func decode(_ data: Data, maxPixels: Int) async throws -> UIImage {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixels,
            kCGImageSourceShouldCacheImmediately: true
        ]
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        else { throw APIError.invalidResponse }
        return UIImage(cgImage: image)
    }
}

private struct ZoomImage: UIViewRepresentable {
    let image: UIImage

    func makeUIView(context: Context) -> Canvas { Canvas(image: image) }
    func updateUIView(_ view: Canvas, context: Context) {}

    final class Canvas: UIScrollView, UIScrollViewDelegate {
        let picture: UIImageView
        init(image: UIImage) {
            picture = UIImageView(image: image)
            super.init(frame: .zero)
            picture.contentMode = .scaleAspectFit
            addSubview(picture)
            delegate = self
            maximumZoomScale = 5
            showsVerticalScrollIndicator = false
            showsHorizontalScrollIndicator = false
            let tap = UITapGestureRecognizer(target: self, action: #selector(toggleZoom(_:)))
            tap.numberOfTapsRequired = 2
            addGestureRecognizer(tap)
        }
        required init?(coder: NSCoder) { nil }
        override func layoutSubviews() {
            super.layoutSubviews()
            if zoomScale == 1 && picture.frame.size != bounds.size {
                picture.frame = CGRect(origin: .zero, size: bounds.size)
                contentSize = bounds.size
            }
        }
        func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }
        @objc private func toggleZoom(_ tap: UITapGestureRecognizer) {
            guard zoomScale == 1 else { setZoomScale(1, animated: true); return }
            let point = tap.location(in: picture)
            let width = bounds.width / 3, height = bounds.height / 3
            zoom(to: CGRect(x: point.x - width / 2, y: point.y - height / 2, width: width, height: height), animated: true)
        }
    }
}
