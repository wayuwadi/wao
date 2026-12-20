import SwiftUI
import ImageIO

// Decoded display images only. Workspace owns avatars; each open chat owns its thumbnails.
@MainActor
final class ChatPictures: ObservableObject {
    private let cache = NSCache<NSString, UIImage>()
    private let disk: MediaDiskCache?
    private let namespace: String
    private var pending: [String: Task<UIImage, Error>] = [:]

    init(megabytes: Int = 24, disk: MediaDiskCache? = nil, namespace: String = "") {
        self.disk = disk
        self.namespace = namespace
        cache.totalCostLimit = megabytes * 1024 * 1024
        cache.countLimit = 160
    }

    func cached(_ key: String) -> UIImage? { cache.object(forKey: key as NSString) }

    func clearMemory() { cache.removeAllObjects() }

    private func diskKey(_ key: String) -> String {
        namespace.isEmpty ? key : "\(namespace)/\(key)"
    }

    private func store(_ image: UIImage, key: String) {
        guard let pixels = image.cgImage else { return }
        cache.setObject(image, forKey: key as NSString, cost: pixels.bytesPerRow * pixels.height)
    }

    func load(_ key: String, edge: Int, fetch: @escaping () async throws -> Data) async throws -> UIImage {
        if let image = cached(key) { return image }
        if let task = pending[key] { return try await task.value }
        let disk = self.disk
        let fullDiskKey = diskKey(key)
        let task = Task {
            if let disk, let cachedBytes = await disk.read(fullDiskKey),
               let decoded = try? await Self.decode(cachedBytes, edge: edge) {
                return decoded
            }
            let data = try await fetch()
            try Task.checkCancellation()
            let decoded = try await Self.decode(data, edge: edge)
            if let disk {
                await disk.write(data, for: fullDiskKey)
            }
            return decoded
        }
        pending[key] = task
        defer { pending[key] = nil }
        let image = try await task.value
        store(image, key: key)
        return image
    }

    func cancelPending(prefix: String? = nil) {
        for (key, task) in pending where prefix == nil || key.hasPrefix(prefix!) {
            task.cancel()
        }
    }

    nonisolated static func decode(_ data: Data, edge: Int) async throws -> UIImage {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: edge,
            kCGImageSourceShouldCacheImmediately: true
        ]
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        else { throw APIError.invalidResponse }
        return UIImage(cgImage: image)
    }

    func prepareSent(_ media: [DraftMedia], nonce: String) async {
        for (idx, item) in media.enumerated() {
            let bytes = item.video?.poster ?? item.bytes
            guard !Task.isCancelled else { return }
            _ = try? await load("sent/\(nonce)/\(idx)", edge: 720) { bytes }
        }
    }
}

struct DraftPhoto: View {
    let bytes: Data
    var isEdited: Bool = false
    var isOriginal: Bool = false
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            if let image { Image(uiImage: image).resizable().scaledToFill() }
            else { ProgressView() }
        }
        .frame(width: 72, height: 72)
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .stroke(Color(.separator).opacity(0.35), lineWidth: 0.5)
        )
        .overlay(alignment: .bottomLeading) {
            if isEdited || isOriginal {
                HStack(spacing: 3) {
                    if isEdited {
                        Image(systemName: "pencil")
                            .font(.system(size: 8, weight: .bold))
                    }
                    Text(badgeLabel)
                        .font(.system(size: 9, weight: .semibold))
                }
                .foregroundStyle(.white)
                .padding(.horizontal, 5)
                .padding(.vertical, 2)
                .background(isOriginal ? Color.wao.opacity(0.92) : Color.black.opacity(0.68), in: Capsule())
                .padding(4)
            }
        }
        .task(id: bytes) {
            image = nil
            let result = try? await ChatPictures.decode(bytes, edge: 216)
            if !Task.isCancelled { image = result }
        }
    }

    private var badgeLabel: String {
        switch (isEdited, isOriginal) {
        case (true, true): return "原图"
        case (true, false): return "已编辑"
        case (false, true): return "原图"
        case (false, false): return ""
        }
    }
}

extension Attachment {
    func previewKey(room: String, nonce: String?) -> String {
        if let nonce { return "sent/\(nonce)/\(idx)" }
        return "received/\(room)/\(seq)/\(idx)"
    }
}

// Keep page order stable while the conversation refreshes. Attachment indices restart per message.
struct ChatGallery: Identifiable {
    enum Photo {
        case remote(Attachment, nonce: String?)
        case local(DraftMedia)
    }
    let id = UUID()
    let photos: [Photo]
    let start: Int

    init?(timeline: Timeline, opening file: Attachment) {
        var pages: [Photo] = []
        var initial: Int?
        for message in timeline.messages where !message.recalled {
            let files = timeline.files[message.seq] ?? []
            for item in files.sorted(by: { $0.idx < $1.idx }) where item.isImage {
                if item.seq == file.seq && item.idx == file.idx { initial = pages.count }
                pages.append(.remote(item, nonce: message.nonce))
            }
        }
        guard let initial else { return nil }
        photos = pages
        start = initial
    }

    init?(draft: ChatDraft, opening item: DraftMedia) {
        let images = draft.media.filter { $0.video == nil }
        guard let index = images.firstIndex(where: { $0.id == item.id }) else { return nil }
        photos = images.map(Photo.local)
        start = index
    }
}

struct ChatPhotoPage: View {
    let photo: ChatGallery.Photo
    let room: String
    let selected: Bool
    @EnvironmentObject private var space: Workspace
    @EnvironmentObject private var pictures: ChatPictures
    @State private var draftThumbnail: UIImage?
    @State private var original: UIImage?
    @State private var failed = false
    @State private var attempt = 0
    @State private var savingPhoto = false
    @State private var feedback: String?

    private var thumbnail: UIImage? {
        if case .remote(let file, let nonce) = photo { return pictures.cached(file.previewKey(room: room, nonce: nonce)) }
        return draftThumbnail
    }

    var body: some View {
        ZStack {
            if let image = original ?? thumbnail {
                ZoomImage(image: image)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("聊天图片")
                    .accessibilityIdentifier("chatPhoto")
                    .accessibilityHidden(!selected)
            }
            if selected {
                if failed {
                    Button("原图加载失败，点按重试") { attempt += 1 }
                        .foregroundStyle(.white).padding(12).background(.black.opacity(0.65), in: Capsule())
                } else if let original {
                    VStack {
                        if let feedback {
                            Text(feedback)
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 8)
                                .background(Color.black.opacity(0.75), in: Capsule())
                                .padding(.top, 56)
                                .transition(.opacity)
                                .allowsHitTesting(false)
                        }
                        Spacer()
                        HStack(spacing: 10) {
                            Spacer()
                            Button {
                                ChatMessageClipboard.copyImage(original)
                                showFeedback("已复制图片")
                            } label: {
                                Image(systemName: "doc.on.doc").frame(width: 44, height: 44)
                                    .background(.black.opacity(0.45), in: Circle())
                            }
                            .accessibilityLabel("复制图片")
                            .accessibilityIdentifier("copyGalleryPhoto")
                            .foregroundStyle(.white)

                            Button {
                                guard !savingPhoto else { return }
                                savingPhoto = true
                                Task {
                                    defer { savingPhoto = false }
                                    do {
                                        try await ChatMessageClipboard.saveImageToPhotos(original)
                                        showFeedback("已保存到相册")
                                    } catch {
                                        showFeedback(error.localizedDescription)
                                    }
                                }
                            } label: {
                                Group {
                                    if savingPhoto {
                                        ProgressView().tint(.white)
                                    } else {
                                        Image(systemName: "square.and.arrow.down")
                                    }
                                }
                                .frame(width: 44, height: 44)
                                .background(.black.opacity(0.45), in: Circle())
                            }
                            .disabled(savingPhoto)
                            .accessibilityLabel("保存图片")
                            .accessibilityIdentifier("saveGalleryPhoto")
                            .foregroundStyle(.white)

                            let image = Image(uiImage: original)
                            ShareLink(item: image, preview: SharePreview("聊天图片", image: image)) {
                                Image(systemName: "square.and.arrow.up").frame(width: 44, height: 44)
                                    .background(.black.opacity(0.45), in: Circle())
                            }.accessibilityLabel("分享图片").foregroundStyle(.white)
                        }
                    }.padding(16)
                } else { ProgressView().tint(.white) }
            }
        }
        .task(id: feedback) {
            guard feedback != nil else { return }
            do { try await Task.sleep(for: .milliseconds(2200)) } catch { return }
            withAnimation(.easeOut(duration: 0.2)) { feedback = nil }
        }
        .task {
            if case .local(let item) = photo {
                draftThumbnail = try? await ChatPictures.decode(item.bytes, edge: 720)
            }
        }
        .task(id: selected ? attempt : -1) {
            original = nil
            failed = false
            guard selected else { return }
            do {
                let bytes: Data
                switch photo {
                case .local(let item):
                    bytes = item.bytes
                case .remote(let file, _):
                    let cacheKey = "chat-orig/\(room)/\(file.seq)/\(file.idx)"
                    if let cached = await space.mediaCache.read(cacheKey) {
                        bytes = cached
                    } else {
                        let fetched = try await space.api.file(room, attachment: file)
                        bytes = fetched
                        await space.mediaCache.write(fetched, for: cacheKey)
                    }
                }
                try Task.checkCancellation()
                let image = try await ChatPictures.decode(bytes, edge: 4096)
                try Task.checkCancellation()
                original = image
            } catch { if !Task.isCancelled { failed = true } }
        }
    }

    private func showFeedback(_ message: String) {
        withAnimation(.easeOut(duration: 0.2)) {
            feedback = message
        }
    }
}
