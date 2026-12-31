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

    func cached(_ key: String) -> UIImage? {
        guard let image = cache.object(forKey: key as NSString) else { return nil }
        ChatImageSizeCache.shared.store(width: Double(image.size.width), height: Double(image.size.height), for: key)
        return image
    }

    func clearMemory() { cache.removeAllObjects() }

    private func diskKey(_ key: String) -> String {
        namespace.isEmpty ? key : "\(namespace)/\(key)"
    }

    private func store(_ image: UIImage, key: String) {
        ChatImageSizeCache.shared.store(width: Double(image.size.width), height: Double(image.size.height), for: key)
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

    func prefetch(_ key: String, edge: Int, fetch: @escaping () async throws -> Data) {
        guard cached(key) == nil, pending[key] == nil else { return }
        Task(priority: .utility) { [weak self] in
            guard let self else { return }
            _ = try? await self.load(key, edge: edge, fetch: fetch)
        }
    }

    func cancelPending(keys: [String]) {
        for key in keys {
            pending[key]?.cancel()
        }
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
              let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        else { throw APIError.invalidResponse }
        let image = UIImage(cgImage: cgImage)
        return image.preparingForDisplay() ?? image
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
    @State private var originalData: Data?
    @State private var failed = false
    @State private var attempt = 0
    @State private var savingPhoto = false
    @State private var showingForwardSheet = false
    @State private var feedback: String?

    private var thumbnail: UIImage? {
        if case .remote(let file, let nonce) = photo { return pictures.cached(file.previewKey(room: room, nonce: nonce)) }
        return draftThumbnail
    }

    private var forwardPayloadData: Data? {
        if let originalData, !originalData.isEmpty { return originalData }
        return original?.jpegData(compressionQuality: 0.92) ?? original?.pngData()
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
                        .foregroundStyle(.white)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(.black.opacity(0.68), in: Capsule())
                } else if let original {
                    VStack {
                        if let feedback {
                            Text(feedback)
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 8)
                                .background(Color.black.opacity(0.78), in: Capsule())
                                .overlay(Capsule().strokeBorder(.white.opacity(0.16), lineWidth: 0.75))
                                .padding(.top, 60)
                                .transition(.opacity)
                                .allowsHitTesting(false)
                                .accessibilityIdentifier("galleryFeedbackToast")
                        }
                        Spacer()
                        galleryBottomActionBar(original: original)
                    }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 14)
                } else {
                    ProgressView().tint(.white)
                }
            }
        }
        .sheet(isPresented: $showingForwardSheet) {
            if let data = forwardPayloadData {
                ChatImageForwardSheet(imageData: data, previewImage: original) { message in
                    showFeedback(message)
                }
                .environmentObject(space)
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
            originalData = nil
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
                originalData = bytes
                original = image
            } catch { if !Task.isCancelled { failed = true } }
        }
    }

    private func galleryBottomActionBar(original: UIImage) -> some View {
        HStack(spacing: 8) {
            // 1. 保存相册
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
                VStack(spacing: 4) {
                    if savingPhoto {
                        ProgressView().controlSize(.small).tint(.white)
                            .frame(height: 18)
                    } else {
                        Image(systemName: "square.and.arrow.down")
                            .font(.system(size: 16, weight: .semibold))
                            .frame(height: 18)
                    }
                    Text("保存相册")
                        .font(.caption2.weight(.semibold))
                        .lineLimit(1)
                }
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity)
                .frame(height: 48)
                .background(.white.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(savingPhoto)
            .accessibilityLabel("保存图片")
            .accessibilityIdentifier("saveGalleryPhoto")

            // 2. 转发
            Button {
                showingForwardSheet = true
            } label: {
                VStack(spacing: 4) {
                    Image(systemName: "arrowshape.turn.up.right.fill")
                        .font(.system(size: 15, weight: .semibold))
                        .frame(height: 18)
                    Text("转发")
                        .font(.caption2.weight(.semibold))
                        .lineLimit(1)
                }
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity)
                .frame(height: 48)
                .background(Color(red: 67/255, green: 88/255, blue: 214/255), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(forwardPayloadData == nil)
            .accessibilityLabel("转发图片")
            .accessibilityIdentifier("forwardGalleryPhoto")

            // 3. 复制
            Button {
                ChatMessageClipboard.copyImage(original)
                showFeedback("已复制图片")
            } label: {
                VStack(spacing: 4) {
                    Image(systemName: "doc.on.doc")
                        .font(.system(size: 15, weight: .semibold))
                        .frame(height: 18)
                    Text("复制")
                        .font(.caption2.weight(.semibold))
                        .lineLimit(1)
                }
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity)
                .frame(height: 48)
                .background(.white.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("复制图片")
            .accessibilityIdentifier("copyGalleryPhoto")

            // 4. 系统分享
            let image = Image(uiImage: original)
            ShareLink(item: image, preview: SharePreview("聊天图片", image: image)) {
                VStack(spacing: 4) {
                    Image(systemName: "square.and.arrow.up")
                        .font(.system(size: 15, weight: .semibold))
                        .frame(height: 18)
                    Text("分享")
                        .font(.caption2.weight(.semibold))
                        .lineLimit(1)
                }
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity)
                .frame(height: 48)
                .background(.white.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .accessibilityLabel("分享图片")
        }
        .padding(8)
        .background(.black.opacity(0.72), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(.white.opacity(0.16), lineWidth: 0.8)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("galleryBottomActionBar")
    }

    private func showFeedback(_ message: String) {
        withAnimation(.easeOut(duration: 0.2)) {
            feedback = message
        }
    }
}

/// 图片画廊转发面板：支持一键发到「我」或转发至任意已有聊天会话
struct ChatImageForwardSheet: View {
    @EnvironmentObject private var space: Workspace
    @Environment(\.dismiss) private var dismiss

    let imageData: Data
    let previewImage: UIImage?
    let onFinished: (String) -> Void

    @State private var query = ""
    @State private var sendingRoomId: String?
    @State private var errorMessage: String?

    private var rooms: [Room] {
        let term = query.trimmed
        return space.inbox.rooms.filter { room in
            !room.isLegacyTopic && !space.isSelfChatRoom(room)
                && (term.isEmpty || space.roomTitle(for: room).localizedCaseInsensitiveContains(term))
        }
    }

    var body: some View {
        NavigationStack {
            List {
                if let previewImage {
                    Section {
                        HStack(spacing: 12) {
                            Image(uiImage: previewImage)
                                .resizable()
                                .scaledToFill()
                                .frame(width: 56, height: 56)
                                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                            VStack(alignment: .leading, spacing: 3) {
                                Text("转发聊天图片")
                                    .font(.subheadline.weight(.semibold))
                                Text("将原图发送到所选会话")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .padding(.vertical, 2)
                    }
                }

                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .font(.footnote)
                            .foregroundStyle(.red)
                    }
                }

                Section("快捷转发") {
                    Button {
                        Task { await forwardToSelf() }
                    } label: {
                        HStack(spacing: 12) {
                            Image(systemName: "person.crop.circle.fill")
                                .font(.title2)
                                .foregroundStyle(Color.wao)
                                .frame(width: 36, height: 36)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("发到「我」")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.primary)
                                Text("保存到个人自我对话空间")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            if sendingRoomId == "__self__" {
                                ProgressView().controlSize(.small)
                            } else {
                                Image(systemName: "paperplane.fill")
                                    .font(.subheadline)
                                    .foregroundStyle(Color.wao)
                            }
                        }
                        .frame(minHeight: 44)
                    }
                    .buttonStyle(.plain)
                    .disabled(sendingRoomId != nil)
                    .accessibilityIdentifier("forwardImageToSelf")
                }

                Section("选择会话") {
                    if rooms.isEmpty {
                        Text(query.trimmed.isEmpty ? "暂无其他会话" : "没有匹配的会话")
                            .foregroundStyle(.secondary)
                    }
                    ForEach(rooms) { room in
                        let name = space.roomTitle(for: room)
                        let peer = space.peer(in: room.id)
                        Button {
                            Task { await forward(to: room.id, title: name) }
                        } label: {
                            HStack(spacing: 12) {
                                Avatar(
                                    name: name,
                                    group: !room.direct,
                                    size: 38,
                                    source: room.direct ? peer?.memberId : room.id,
                                    version: room.direct ? peer?.avatarVersion : room.avatarVersion
                                )
                                Text(name)
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                Spacer()
                                if sendingRoomId == room.id {
                                    ProgressView().controlSize(.small)
                                } else {
                                    Image(systemName: "chevron.right")
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(.secondary)
                                }
                            }
                            .frame(minHeight: 44)
                        }
                        .buttonStyle(.plain)
                        .disabled(sendingRoomId != nil)
                        .accessibilityIdentifier("forwardImageRoom-\(room.id)")
                    }
                }
            }
            .searchable(text: $query, prompt: "搜索会话")
            .navigationTitle("转发图片")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                        .disabled(sendingRoomId != nil)
                }
            }
        }
        .preferredColorScheme(.light)
        .task {
            if !space.loadedInbox {
                await space.refreshInbox()
            }
        }
    }

    private func forwardToSelf() async {
        guard sendingRoomId == nil else { return }
        guard space.network.isOnline else {
            errorMessage = "当前离线，联网后才能转发图片"
            return
        }
        sendingRoomId = "__self__"
        errorMessage = nil
        defer { sendingRoomId = nil }
        do {
            let roomId = try await space.api.ensureSelfChat()
            let draft = ChatDraft(media: [DraftMedia(imageData)])
            _ = try await space.api.post(draft, to: roomId)
            Task { await space.refreshInbox() }
            onFinished("已转发到「我」")
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func forward(to roomId: String, title: String) async {
        guard sendingRoomId == nil else { return }
        guard space.network.isOnline else {
            errorMessage = "当前离线，联网后才能转发图片"
            return
        }
        sendingRoomId = roomId
        errorMessage = nil
        defer { sendingRoomId = nil }
        do {
            let draft = ChatDraft(media: [DraftMedia(imageData)])
            _ = try await space.api.post(draft, to: roomId)
            Task { await space.refreshInbox() }
            onFinished("已转发给 \(title)")
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
