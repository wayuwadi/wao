import SwiftUI
import AVFoundation
import PhotosUI
import CoreTransferable
import UniformTypeIdentifiers
import QuickLook

// The picker owns its URL only during the transfer callback.
final class ChatMovie: Transferable {
    let url: URL
    init(_ url: URL) { self.url = url }
    deinit { try? FileManager.default.removeItem(at: url) }

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie) { received in
            let destination = URL.temporaryDirectory.appending(path: String.requestID)
                .appendingPathExtension(received.file.pathExtension)
            let copy = ChatMovie(destination)
            try FileManager.default.copyItem(at: received.file, to: destination)
            return copy
        }
    }

    func prepare() async throws -> DraftMedia {
        let source = AVURLAsset(url: url)
        guard try await source.loadTracks(withMediaType: .video).first != nil else {
            throw APIError.server("视频没有可读取的画面")
        }
        let duration = try await source.load(.duration).seconds
        guard duration.isFinite, duration > 0 else { throw APIError.server("视频时长无效") }
        let output = URL.temporaryDirectory.appending(path: String.requestID + ".mp4")
        defer { try? FileManager.default.removeItem(at: output) }
        let preset = duration <= 25 ? AVAssetExportPreset1280x720 : AVAssetExportPresetMediumQuality
        guard let exporter = AVAssetExportSession(asset: source, presetName: preset),
              exporter.supportedFileTypes.contains(.mp4) else { throw APIError.server("暂不支持这种视频格式") }
        exporter.shouldOptimizeForNetworkUse = true
        exporter.fileLengthLimit = Int64(DraftMedia.maxBytes)
        try Task.checkCancellation()
        if #available(iOS 18, *) {
            do { try await exporter.export(to: output, as: .mp4) }
            catch { throw APIError.server("视频转换失败，请剪短到 20 MB 以内再试") }
        } else {
            exporter.outputURL = output
            exporter.outputFileType = .mp4
            await exporter.export()
            guard exporter.status == .completed else { throw APIError.server("视频转换失败，请剪短到 20 MB 以内再试") }
        }
        try Task.checkCancellation()
        let size = try output.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard size > 0, size <= DraftMedia.maxBytes else { throw APIError.server("视频超过 20 MB，请剪短后重试") }
        let converted = AVURLAsset(url: output)
        let length = try await converted.load(.duration).seconds
        guard length.isFinite, length > 0, length + 0.25 >= duration else {
            throw APIError.server("视频未能完整转换，请剪短后重试")
        }
        let generator = AVAssetImageGenerator(asset: converted)
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 480, height: 480)
        let frame = try await generator.image(at: .zero).image
        guard let poster = UIImage(cgImage: frame).jpegData(compressionQuality: 0.75) else {
            throw APIError.server("无法生成视频封面")
        }
        return DraftMedia(try Data(contentsOf: output, options: .mappedIfSafe),
                          video: .init(seconds: Int(ceil(length)), poster: poster))
    }
}

struct DraftVideo: View {
    @Environment(\.scenePhase) private var phase
    let item: DraftMedia
    let video: DraftMedia.Video
    @State private var preview: URL?
    @State private var previous: ChatMovie?
    @State private var failed = false

    var body: some View {
        Button {
            do {
                let movie = ChatMovie(URL.temporaryDirectory.appending(path: String.requestID + ".mp4"))
                try item.bytes.write(to: movie.url, options: [.atomic, .completeFileProtection])
                previous = movie
                preview = movie.url
            } catch { failed = true }
        } label: {
            DraftPhoto(bytes: video.poster)
                .overlay(alignment: .bottomLeading) {
                    Label(String(format: "%d:%02d", video.seconds / 60, video.seconds % 60), systemImage: "play.fill")
                        .font(.caption2.monospacedDigit()).foregroundStyle(.white).padding(4)
                        .background(.black.opacity(0.6), in: Capsule()).padding(3)
                }
        }
        .accessibilityLabel("预览视频，\(video.seconds) 秒")
        .quickLookPreview($preview)
        .onChange(of: phase) { if phase == .background { preview = nil } }
        .onChange(of: preview) { if preview == nil { previous = nil } }
        .alert("视频预览失败，请检查设备存储", isPresented: $failed) { Button("知道了") {} }
    }
}
