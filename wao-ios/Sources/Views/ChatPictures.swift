import SwiftUI
import ImageIO

// Decoded display images only. Workspace owns avatars; each open chat owns its thumbnails.
@MainActor
final class ChatPictures: ObservableObject {
    private let cache = NSCache<NSString, UIImage>()
    private var pending: [String: Task<UIImage, Error>] = [:]

    init(megabytes: Int = 24) {
        cache.totalCostLimit = megabytes * 1024 * 1024
        cache.countLimit = 160
    }

    func cached(_ key: String) -> UIImage? { cache.object(forKey: key as NSString) }

    private func store(_ image: UIImage, key: String) {
        guard let pixels = image.cgImage else { return }
        cache.setObject(image, forKey: key as NSString, cost: pixels.bytesPerRow * pixels.height)
    }

    func load(_ key: String, edge: Int, fetch: @escaping () async throws -> Data) async throws -> UIImage {
        if let image = cached(key) { return image }
        if let task = pending[key] { return try await task.value }
        let task = Task {
            let data = try await fetch()
            try Task.checkCancellation()
            return try await Self.decode(data, edge: edge)
        }
        pending[key] = task
        defer { pending[key] = nil }
        let image = try await task.value
        store(image, key: key)
        return image
    }

    func cancelPending() {
        for task in pending.values { task.cancel() }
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

    func prepareSent(_ photos: [Data], nonce: String) async {
        for (idx, bytes) in photos.enumerated() {
            guard !Task.isCancelled else { return }
            _ = try? await load("sent/\(nonce)/\(idx)", edge: 720) { bytes }
        }
    }
}

struct DraftPhoto: View {
    let bytes: Data
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            if let image { Image(uiImage: image).resizable().scaledToFill() }
            else { ProgressView() }
        }
        .frame(width: 72, height: 72)
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .task(id: bytes) {
            image = nil
            let result = try? await ChatPictures.decode(bytes, edge: 216)
            if !Task.isCancelled { image = result }
        }
    }
}
