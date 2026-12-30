import SwiftUI
import UIKit
import Photos

@MainActor
enum ChatMessageClipboard {
    static let orcaAppURL = URL(string: "orca://")!

    static var isOrcaAppInstalled: Bool {
        UIApplication.shared.canOpenURL(orcaAppURL)
    }

    @discardableResult
    static func openOrcaApp() async -> Bool {
        guard isOrcaAppInstalled else { return false }
        return await UIApplication.shared.open(orcaAppURL)
    }

    static func copyText(_ text: String) {
        UIPasteboard.general.string = text
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
    }

    @discardableResult
    static func copyPlainText(for message: Message) -> String {
        let stripped = ChatRichTextMarkdown.plainTextForCopy(for: message)
        copyText(stripped)
        return stripped
    }

    @discardableResult
    static func copyMarkdown(for message: Message) -> String {
        let markdown = ChatRichTextMarkdown.markdownForCopy(for: message)
        copyText(markdown)
        return markdown
    }

    static func copyImage(_ image: UIImage) {
        UIPasteboard.general.image = image
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
    }

    static func loadOriginalImageData(
        room: String,
        attachment: Attachment,
        space: Workspace
    ) async throws -> Data {
        let cacheKey = "chat-orig/\(room)/\(attachment.seq)/\(attachment.idx)"
        if let cached = await space.mediaCache.read(cacheKey) {
            return cached
        }
        let fetched = try await space.api.file(room, attachment: attachment, preview: false)
        await space.mediaCache.write(fetched, for: cacheKey)
        return fetched
    }

    static func loadOriginalImage(
        room: String,
        attachment: Attachment,
        space: Workspace
    ) async throws -> UIImage {
        let data = try await loadOriginalImageData(room: room, attachment: attachment, space: space)
        return try await ChatPictures.decode(data, edge: 4096)
    }

    static func saveImageDataToPhotos(_ dataList: [Data]) async throws {
        guard !dataList.isEmpty else { return }
        let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard status == .authorized || status == .limited else {
            throw APIError.server("未授予相册写入权限，请在系统「设置 > WAO > 照片」中允许「仅添加照片」")
        }
        let payload = dataList
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            PHPhotoLibrary.shared().performChanges({
                for data in payload {
                    let request = PHAssetCreationRequest.forAsset()
                    request.addResource(with: .photo, data: data, options: nil)
                }
            }, completionHandler: { success, error in
                if success {
                    continuation.resume()
                } else {
                    continuation.resume(throwing: error ?? APIError.server("保存到相册失败，请稍后重试"))
                }
            })
        }
    }

    static func saveImageToPhotos(_ image: UIImage) async throws {
        guard let data = image.pngData() ?? image.jpegData(compressionQuality: 0.95) else {
            throw APIError.server("无法编码图片数据")
        }
        try await saveImageDataToPhotos([data])
    }
}

struct ShareSession: Identifiable {
    let id = UUID()
    let items: [Any]
}

struct ActivityShareSheet: UIViewControllerRepresentable {
    let items: [Any]

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }

    func updateUIViewController(_ uiViewController: UIActivityViewController, context: Context) {}
}
