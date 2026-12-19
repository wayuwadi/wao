import SwiftUI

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
            ImageGallery(count: images.count, selection: index) { page, selected in
                if selected {
                    let item = images[page]
                    NotePicture(item: item, original: true) { image in
                        ZoomImage(image: image)
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel(item.alt.isEmpty ? "原图" : item.alt)
                            .accessibilityIdentifier("originalImage")
                    }
                    .overlay(alignment: .bottom) {
                        if !item.alt.isEmpty {
                            Text(item.alt).font(.subheadline).lineLimit(2).foregroundStyle(.white)
                                .padding(8).background(.black.opacity(0.6), in: RoundedRectangle(cornerRadius: 10))
                        }
                    }
                } else { Color.clear }
            }
        }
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
    private var previewKey: String { "note/\(item.key)/preview" }

    var body: some View {
        let display = image ?? space.thumbnails.cached(previewKey)
        Group {
            if let display {
                content(display).overlay {
                    if original && image == nil && !failed { ProgressView().tint(.white) }
                }
            } else if failed && original {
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
            if !original, let cached = space.thumbnails.cached(previewKey) {
                image = cached
                failed = false
                return
            }
            image = nil
            failed = false
            do {
                let api = space.api
                let result: UIImage
                if original {
                    let rawKey = "note/\(item.key)/raw"
                    let data: Data
                    if let cached = await space.mediaCache.read(rawKey) {
                        data = cached
                    } else {
                        let fetched = try await api.noteImage(item, original: true)
                        data = fetched
                        await space.mediaCache.write(fetched, for: rawKey)
                    }
                    try Task.checkCancellation()
                    result = try await ChatPictures.decode(data, edge: 4096)
                } else {
                    result = try await space.thumbnails.load(previewKey, edge: 1024) {
                        try await api.noteImage(item, original: false)
                    }
                }
                try Task.checkCancellation()
                image = result
            } catch { if !Task.isCancelled { failed = true } }
        }
    }
}
