#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
import Testing
#if os(iOS)
import AVFoundation
import SwiftUI
import XCTest
#endif
@testable import WAO

extension WorkspaceTests {
    @Test func mixedDraftAndRetry() async throws {
        let root = URL.temporaryDirectory.appending(path: String.requestID)
        defer { try? FileManager.default.removeItem(at: root) }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FixtureProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://example.test")!, session: URLSession(configuration: config))
        let profile: AuthSession = try await api.get("/api/auth/session")
        let store = DraftStore(profile: profile, root: root)
        let video = DraftMedia(Data("example-mp4".utf8), video: .init(seconds: 9, poster: Data([1])))
        let photo = DraftMedia(Data("example-jpeg".utf8))
        var draft = ChatDraft(text: "旅行", reply: 2)
        try draft.appendMedia([video, photo])
        try store.store(draft, in: "room")
        let restored = try store.chat("room")
        #expect(restored == draft)
        _ = try await api.post(restored, to: "chat")
        let upload = String(decoding: FixtureProtocol.lastBody(for: "/api/conversations/chat/files"), as: UTF8.self)
        #expect(upload.contains("video-1.mp4") && upload.contains("video/mp4"))
        #expect(upload.contains("photo-2.jpg") && upload.contains("image/jpeg"))
        #expect(upload.contains(restored.nonce) && upload.contains("旅行"))
        #expect(try #require(upload.range(of: "example-mp4")).lowerBound < #require(upload.range(of: "example-jpeg")).lowerBound)
        let huge = DraftMedia(Data(count: DraftMedia.maxBytes + 1), video: video.video)
        #expect(throws: APIError.self) { try draft.appendMedia([huge]) }
        #expect(draft == restored)
        let full = DraftMedia(Data(count: DraftMedia.maxBytes), video: video.video)
        #expect(throws: APIError.self) { try draft.appendMedia([full, full, full]) }
        #expect(draft == restored)
        draft.media.removeFirst()
        draft.revise()
        try store.store(draft, in: "room")
        try store.acknowledge(restored.nonce, in: "room")
        #expect(try store.chat("room") == draft)
        try store.acknowledge(draft.nonce, in: "room")
        #expect(try store.chat("room").isEmpty)
        #expect(Attachment(seq: 1, idx: 0, fileName: "video-1.mp4", mediaType: "application/octet-stream").isVideo)
    }

    private func makeTestJPEG(width: Int, height: Int, quality: CGFloat = 0.94) throws -> Data {
        let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let ctx = try #require(CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        let step = max(8, min(width, height) / 16)
        for y in stride(from: 0, to: height, by: step) {
            for x in stride(from: 0, to: width, by: step) {
                let r = CGFloat((x * 13 + y * 7) % 251) / 250.0
                let g = CGFloat((x * 29 + y * 19) % 251) / 250.0
                let b = CGFloat((x * 43 + y * 31) % 251) / 250.0
                ctx.setFillColor(red: r, green: g, blue: b, alpha: 1)
                ctx.fill(CGRect(x: x, y: y, width: step, height: step))
            }
        }
        let cg = try #require(ctx.makeImage())
        return try ChatImageProcessor.encodeJPEG(cg, quality: quality)
    }

    private func makeTestTransparentPNG(width: Int, height: Int) throws -> Data {
        let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let ctx = try #require(CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        ctx.clear(CGRect(x: 0, y: 0, width: width, height: height))
        ctx.setFillColor(red: 0.15, green: 0.65, blue: 0.95, alpha: 1)
        ctx.fill(CGRect(x: width / 4, y: height / 4, width: width / 2, height: height / 2))
        let cg = try #require(ctx.makeImage())
        return try #require(ChatImageProcessor.encodePNG(cg))
    }

    private final class StagingMockProtocol: URLProtocol {
        struct RecordedRequest {
            let method: String
            let path: String
            let body: Data
        }
        private static let lock = NSLock()
        private static var handlerStorage: ((URLRequest, Data) throws -> (HTTPURLResponse, Data))?
        private static var recordedStorage: [RecordedRequest] = []

        static func configure(_ handler: @escaping (URLRequest, Data) throws -> (HTTPURLResponse, Data)) {
            lock.lock()
            defer { lock.unlock() }
            recordedStorage = []
            handlerStorage = handler
        }

        static func reset() {
            lock.lock()
            defer { lock.unlock() }
            recordedStorage = []
            handlerStorage = nil
        }

        static var recorded: [RecordedRequest] {
            lock.lock()
            defer { lock.unlock() }
            return recordedStorage
        }

        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func stopLoading() {}

        override func startLoading() {
            var body = request.httpBody ?? Data()
            if let stream = request.httpBodyStream {
                stream.open()
                defer { stream.close() }
                var buffer = [UInt8](repeating: 0, count: 4096)
                while true {
                    let count = stream.read(&buffer, maxLength: buffer.count)
                    if count <= 0 { break }
                    body.append(buffer, count: count)
                }
            }
            let handler: ((URLRequest, Data) throws -> (HTTPURLResponse, Data))?
            Self.lock.lock()
            Self.recordedStorage.append(RecordedRequest(
                method: request.httpMethod ?? "GET",
                path: request.url?.path ?? "",
                body: body
            ))
            handler = Self.handlerStorage
            Self.lock.unlock()

            guard let handler else {
                client?.urlProtocol(self, didFailWithError: URLError(.badURL))
                return
            }
            do {
                let (response, data) = try handler(request, body)
                client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: data)
                client?.urlProtocolDidFinishLoading(self)
            } catch {
                client?.urlProtocol(self, didFailWithError: error)
            }
        }
    }

    @Test func albumAndCameraPhotosStageIntoDraftWithoutAutoSending() throws {
        let root = URL.temporaryDirectory.appending(path: String.requestID)
        defer { try? FileManager.default.removeItem(at: root) }
        let profile = AuthSession(
            accountId: "stage-test",
            member: Member(id: "demo", name: "阿林", initial: "林", color: "#4358d6", role: "成员")
        )
        let store = DraftStore(profile: profile, root: root)

        // Button titles and enablement must guide staging instead of immediate send.
        #expect(ChatMediaStaging.confirmButtonTitle(for: .picker(pendingVideos: []), selectedCount: 2) == "添加 (2)")
        #expect(ChatMediaStaging.confirmButtonTitle(for: .camera, selectedCount: 1) == "添加 (1)")
        #expect(ChatMediaStaging.confirmButtonTitle(for: .draft, selectedCount: 2) == "完成 (2)")
        #expect(ChatMediaStaging.confirmButtonTitle(for: .draft, selectedCount: 0) == "完成")
        #expect(!ChatMediaStaging.confirmButtonTitle(for: .picker(pendingVideos: []), selectedCount: 1).contains("发送"))
        #expect(!ChatMediaStaging.confirmButtonTitle(for: .camera, selectedCount: 1).contains("发送"))
        #expect(!ChatMediaStaging.confirmButtonTitle(for: .draft, selectedCount: 1).contains("发送"))
        #expect(!ChatMediaStaging.canConfirm(for: .picker(pendingVideos: []), selectedCount: 0))
        #expect(!ChatMediaStaging.canConfirm(for: .camera, selectedCount: 0))
        #expect(ChatMediaStaging.canConfirm(for: .draft, selectedCount: 0))
        #expect(ChatMediaStaging.confirmButtonAccessibilityLabel(for: .draft, selectedCount: 0) == "完成，移除全部图片")

        let rawA = try makeTestJPEG(width: 240, height: 180)
        let rawB = try makeTestJPEG(width: 200, height: 200)
        let rawCam = try makeTestJPEG(width: 160, height: 120)
        let video = DraftMedia(Data("clip-mp4".utf8), video: .init(seconds: 4, poster: Data([0xFF, 0xD8])))

        var draft = ChatDraft()
        var origins: [UUID: DraftPhotoOrigin] = [:]

        // Dismissing incoming picker or camera preview leaves draft untouched.
        let pickerSession = try ChatMediaStaging.makeIncomingPreviewSession(
            source: .picker(pendingVideos: [video]),
            rawPhotos: [rawA],
            existingDraft: draft
        )
        let dismissedPicker = try ChatMediaStaging.applyPreviewOutcome(
            .dismiss(items: pickerSession.items, useOriginal: false, hasChanges: true),
            session: pickerSession,
            to: &draft,
            origins: &origins
        )
        #expect(!dismissedPicker && draft.media.isEmpty && origins.isEmpty)

        let cameraSession = try ChatMediaStaging.makeIncomingPreviewSession(
            source: .camera,
            rawPhotos: [rawCam],
            existingDraft: draft
        )
        let dismissedCamera = try ChatMediaStaging.applyPreviewOutcome(
            .dismiss(items: cameraSession.items, useOriginal: false, hasChanges: true),
            session: cameraSession,
            to: &draft,
            origins: &origins
        )
        #expect(!dismissedCamera && draft.media.isEmpty)

        // Confirm picker with an edited original photo plus a pending video -> stages without sending.
        var editedItem = pickerSession.items[0]
        editedItem.editState = ChatImageEditState(quarterTurns: 1, cropRect: NormalizedRect(x: 0.1, y: 0.1, width: 0.8, height: 0.8))
        editedItem.useOriginal = true
        let appliedPicker = try ChatMediaStaging.applyPreviewOutcome(
            .confirm(items: [editedItem], useOriginal: true, hasChanges: true),
            session: pickerSession,
            to: &draft,
            origins: &origins
        )
        #expect(appliedPicker)
        #expect(draft.media.count == 2)
        #expect(draft.media[0].isEdited == true && draft.media[0].isOriginal == true)
        #expect(draft.media[1].video == video.video)
        try store.store(draft, in: "chat")
        #expect(try store.chat("chat") == draft)
        #expect(try store.outbox("chat").pending().isEmpty)

        // Confirm camera photo -> appends after existing staged items.
        let appliedCamera = try ChatMediaStaging.applyPreviewOutcome(
            .confirm(items: cameraSession.items, useOriginal: false, hasChanges: false),
            session: cameraSession,
            to: &draft,
            origins: &origins
        )
        #expect(appliedCamera)
        #expect(draft.media.count == 3)
        #expect(draft.media[1].video == video.video)

        // Reopen draft preview and edit photo 1 -> video stays in slot index 1.
        let draftSession = try #require(ChatMediaStaging.makeDraftPreviewSession(draft: draft, opening: draft.media[0], origins: origins))
        var reeditedItems = draftSession.items
        reeditedItems[0].editState = ChatImageEditState(quarterTurns: 2)
        let appliedDraft = try ChatMediaStaging.applyPreviewOutcome(
            .confirm(items: reeditedItems, useOriginal: false, hasChanges: true),
            session: draftSession,
            to: &draft,
            origins: &origins
        )
        #expect(appliedDraft)
        #expect(draft.media.count == 3)
        #expect(draft.media[1].video == video.video)
        #expect(draft.media[0].isEdited == true)

        // Adding another photo preserves draft order and stores cleanly.
        let moreSession = try ChatMediaStaging.makeIncomingPreviewSession(
            source: .picker(pendingVideos: []),
            rawPhotos: [rawB],
            existingDraft: draft
        )
        try ChatMediaStaging.applyPreviewOutcome(
            .confirm(items: moreSession.items, useOriginal: false, hasChanges: false),
            session: moreSession,
            to: &draft,
            origins: &origins
        )
        #expect(draft.media.count == 4)
        #expect(draft.media[1].video == video.video)
    }

    @Test func appendRemoveReeditAndToggleOriginalRespectLimits() throws {
        let root = URL.temporaryDirectory.appending(path: String.requestID)
        defer { try? FileManager.default.removeItem(at: root) }
        let profile = AuthSession(
            accountId: "limit-test",
            member: Member(id: "demo", name: "阿林", initial: "林", color: "#4358d6", role: "成员")
        )
        let store = DraftStore(profile: profile, root: root)

        let bigRaw = try makeTestJPEG(width: 2400, height: 1800, quality: 0.94)
        let smallRaw = try makeTestJPEG(width: 120, height: 90)

        // Draft with voice rejects incoming photos.
        let voiceDraft = ChatDraft(voice: Data([1, 2, 3]), voiceSeconds: 3)
        #expect(throws: APIError.server("请先移除语音")) {
            _ = try ChatMediaStaging.makeIncomingPreviewSession(source: .camera, rawPhotos: [smallRaw], existingDraft: voiceDraft)
        }

        // Fill up to 9 photos; 10th throws.
        var draft = ChatDraft()
        var origins: [UUID: DraftPhotoOrigin] = [:]
        let nineSession = try ChatMediaStaging.makeIncomingPreviewSession(
            source: .picker(pendingVideos: []),
            rawPhotos: Array(repeating: smallRaw, count: 9),
            existingDraft: draft
        )
        try ChatMediaStaging.applyPreviewOutcome(
            .confirm(items: nineSession.items, useOriginal: false, hasChanges: false),
            session: nineSession,
            to: &draft,
            origins: &origins
        )
        #expect(draft.media.count == 9)
        #expect(ChatMediaStaging.remainingCapacity(for: draft) == 0)
        #expect(throws: APIError.server("每条消息最多添加 9 个图片或视频")) {
            _ = try ChatMediaStaging.makeIncomingPreviewSession(source: .camera, rawPhotos: [smallRaw], existingDraft: draft)
        }

        // Remove single photo clears origin and frees capacity.
        let removedID = draft.media[0].id
        ChatMediaStaging.removeMedia(id: removedID, from: &draft, origins: &origins)
        #expect(draft.media.count == 8)
        #expect(origins[removedID] == nil)
        #expect(ChatMediaStaging.remainingCapacity(for: draft) == 1)

        // Start clean with 1 large photo to verify edit/reset + original toggle persistence with new UUIDs.
        draft = ChatDraft()
        origins = [:]
        let bigSession = try ChatMediaStaging.makeIncomingPreviewSession(
            source: .picker(pendingVideos: []),
            rawPhotos: [bigRaw],
            existingDraft: draft
        )
        try ChatMediaStaging.applyPreviewOutcome(
            .confirm(items: bigSession.items, useOriginal: false, hasChanges: false),
            session: bigSession,
            to: &draft,
            origins: &origins
        )
        let standardID = draft.media[0].id
        let standardInfo = try #require(ChatImageProcessor.inspect(draft.media[0].bytes))
        #expect(standardInfo.pixelWidth == 1920)
        try store.store(draft, in: "room")

        // Toggle all to original -> creates new DraftMedia.id and restores full 2400x1800 bytes in DraftStore.
        #expect(try ChatMediaStaging.toggleAllOriginal(true, in: &draft, origins: &origins))
        let originalID = draft.media[0].id
        #expect(originalID != standardID)
        #expect(draft.media[0].isOriginal == true)
        let origInfo = try #require(ChatImageProcessor.inspect(draft.media[0].bytes))
        #expect(origInfo.pixelWidth == 2400 && origInfo.pixelHeight == 1800)
        try store.store(draft, in: "room")
        let restoredOriginal = try store.chat("room")
        #expect(restoredOriginal.media[0].id == originalID)
        #expect(restoredOriginal.media[0].bytes == bigRaw)

        // Toggle back to standard -> new UUID and compressed again.
        #expect(try ChatMediaStaging.toggleAllOriginal(false, in: &draft, origins: &origins))
        let recompressedID = draft.media[0].id
        #expect(recompressedID != originalID)
        #expect(draft.media[0].isOriginal == nil)
        let recompressedInfo = try #require(ChatImageProcessor.inspect(draft.media[0].bytes))
        #expect(recompressedInfo.pixelWidth == 1920)

        // Edit photo -> isEdited becomes true; then reset editState to identity -> isEdited clears.
        let editSession = try #require(ChatMediaStaging.makeDraftPreviewSession(draft: draft, opening: draft.media[0], origins: origins))
        var edited = editSession.items
        edited[0].editState = ChatImageEditState(quarterTurns: 1)
        try ChatMediaStaging.applyPreviewOutcome(
            .confirm(items: edited, useOriginal: false, hasChanges: true),
            session: editSession,
            to: &draft,
            origins: &origins
        )
        #expect(draft.media[0].isEdited == true)

        let resetSession = try #require(ChatMediaStaging.makeDraftPreviewSession(draft: draft, opening: draft.media[0], origins: origins))
        var resetItems = resetSession.items
        resetItems[0].editState = .identity
        try ChatMediaStaging.applyPreviewOutcome(
            .confirm(items: resetItems, useOriginal: false, hasChanges: true),
            session: resetSession,
            to: &draft,
            origins: &origins
        )
        #expect(draft.media[0].isEdited == nil)

        // Add a second photo, then uncheck first in draft preview -> only second remains.
        let secondSession = try ChatMediaStaging.makeIncomingPreviewSession(
            source: .picker(pendingVideos: []),
            rawPhotos: [smallRaw],
            existingDraft: draft
        )
        try ChatMediaStaging.applyPreviewOutcome(
            .confirm(items: secondSession.items, useOriginal: false, hasChanges: false),
            session: secondSession,
            to: &draft,
            origins: &origins
        )
        let survivingID = draft.media[1].id
        let uncheckSession = try #require(ChatMediaStaging.makeDraftPreviewSession(draft: draft, opening: draft.media[0], origins: origins))
        var unchecked = uncheckSession.items
        unchecked[0].isSelected = false
        try ChatMediaStaging.applyPreviewOutcome(
            .confirm(items: unchecked, useOriginal: false, hasChanges: true),
            session: uncheckSession,
            to: &draft,
            origins: &origins
        )
        #expect(draft.media.count == 1 && draft.media[0].id == survivingID)
        #expect(origins.count == 1 && origins[survivingID] != nil)
    }

    @Test func sendPureImagesOnlyAsSingleMessage() async throws {
        defer { StagingMockProtocol.reset() }
        StagingMockProtocol.configure { req, _ in
            let url = req.url!
            if req.httpMethod == "POST", url.path == "/api/conversations/chat/files" {
                let body = Data(#"{"code":0,"data":77}"#.utf8)
                return (HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!, body)
            }
            throw URLError(.badServerResponse)
        }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StagingMockProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))

        let raw1 = try makeTestJPEG(width: 120, height: 90)
        let raw2 = try makeTestJPEG(width: 100, height: 100)
        var draft = ChatDraft()
        var origins: [UUID: DraftPhotoOrigin] = [:]
        let session = try ChatMediaStaging.makeIncomingPreviewSession(
            source: .picker(pendingVideos: []),
            rawPhotos: [raw1, raw2],
            existingDraft: draft
        )
        try ChatMediaStaging.applyPreviewOutcome(
            .confirm(items: session.items, useOriginal: false, hasChanges: false),
            session: session,
            to: &draft,
            origins: &origins
        )
        #expect(draft.text.isEmpty && draft.canSend)
        #expect(StagingMockProtocol.recorded.isEmpty)

        let seq = try await api.post(draft, to: "chat")
        #expect(seq == 77)
        #expect(StagingMockProtocol.recorded.count == 1)
        let upload = StagingMockProtocol.recorded[0]
        #expect(upload.method == "POST" && upload.path == "/api/conversations/chat/files")
        let text = String(decoding: upload.body, as: UTF8.self)
        #expect(text.contains("name=\"nonce\"\r\n\r\n\(draft.nonce)"))
        #expect(text.contains("name=\"body\"\r\n\r\n\r\n"))
        #expect(text.contains("filename=\"photo.jpg\""))
        #expect(text.contains("filename=\"photo-2.jpg\""))
    }

    @Test func sendStagedImagesAndTextMergedIntoSingleMessageWithReply() async throws {
        defer { StagingMockProtocol.reset() }
        StagingMockProtocol.configure { req, _ in
            let url = req.url!
            if req.httpMethod == "POST", url.path == "/api/conversations/chat/files" {
                let body = Data(#"{"code":0,"data":78}"#.utf8)
                return (HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!, body)
            }
            throw URLError(.badServerResponse)
        }
        let root = URL.temporaryDirectory.appending(path: String.requestID)
        defer { try? FileManager.default.removeItem(at: root) }
        let profile = AuthSession(
            accountId: "merged-test",
            member: Member(id: "demo", name: "阿林", initial: "林", color: "#4358d6", role: "成员")
        )
        let store = DraftStore(profile: profile, root: root)
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StagingMockProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))

        let jpeg = try makeTestJPEG(width: 140, height: 100)
        let png = try makeTestTransparentPNG(width: 120, height: 120)
        var draft = ChatDraft()
        var origins: [UUID: DraftPhotoOrigin] = [:]
        let session = try ChatMediaStaging.makeIncomingPreviewSession(
            source: .picker(pendingVideos: []),
            rawPhotos: [jpeg, png],
            existingDraft: draft
        )
        try ChatMediaStaging.applyPreviewOutcome(
            .confirm(items: session.items, useOriginal: false, hasChanges: false),
            session: session,
            to: &draft,
            origins: &origins
        )
        // User types text and sets reply AFTER staging photos.
        draft.text = "一起看图 [OK]"
        draft.reply = 3
        draft.quote = "上一条"
        draft.revise()
        try store.store(draft, in: "chat")
        let restored = try store.chat("chat")
        #expect(restored == draft)
        #expect(StagingMockProtocol.recorded.isEmpty)

        let seq = try await api.post(restored, to: "chat")
        #expect(seq == 78)
        #expect(StagingMockProtocol.recorded.count == 1)
        let upload = StagingMockProtocol.recorded[0]
        #expect(upload.method == "POST" && upload.path == "/api/conversations/chat/files")
        let payload = String(decoding: upload.body, as: UTF8.self)
        #expect(payload.contains("name=\"nonce\"\r\n\r\n\(restored.nonce)"))
        #expect(payload.contains("name=\"body\"\r\n\r\n一起看图 [OK]"))
        #expect(payload.contains("name=\"reply\"\r\n\r\n3"))
        #expect(payload.contains("filename=\"photo.jpg\"") && payload.contains("image/jpeg"))
        #expect(payload.contains("filename=\"photo-2.png\"") && payload.contains("image/png"))
    }

    @MainActor @Test func stagedImageMessagePreservesAllPhotosAndTextAcrossFailureAndRetry() async throws {
        defer { StagingMockProtocol.reset() }
        var attempt = 0
        StagingMockProtocol.configure { req, _ in
            let url = req.url!
            if req.httpMethod == "POST", url.path == "/api/conversations/chat/files" {
                attempt += 1
                if attempt == 1 {
                    let body = Data(#"{"code":503,"message":"临时网络故障"}"#.utf8)
                    return (HTTPURLResponse(url: url, statusCode: 503, httpVersion: nil, headerFields: nil)!, body)
                }
                let body = Data(#"{"code":0,"data":88}"#.utf8)
                return (HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!, body)
            }
            throw URLError(.badServerResponse)
        }
        let root = URL.temporaryDirectory.appending(path: String.requestID)
        defer { try? FileManager.default.removeItem(at: root) }
        let profile = AuthSession(
            accountId: "retry-stage-test",
            member: Member(id: "demo", name: "阿林", initial: "林", color: "#4358d6", role: "成员")
        )
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StagingMockProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))
        let workspace = Workspace(profile: profile, api: api, root: root)
        workspace.activeChat = "chat"
        let store = DraftStore(profile: profile, root: root)

        let raw1 = try makeTestJPEG(width: 160, height: 120)
        let raw2 = try makeTestJPEG(width: 180, height: 120)
        var draft = ChatDraft()
        var origins: [UUID: DraftPhotoOrigin] = [:]
        let session = try ChatMediaStaging.makeIncomingPreviewSession(
            source: .picker(pendingVideos: []),
            rawPhotos: [raw1, raw2],
            existingDraft: draft
        )
        var items = session.items
        items[0].useOriginal = true
        items[1].editState = ChatImageEditState(quarterTurns: 1)
        try ChatMediaStaging.applyPreviewOutcome(
            .confirm(items: items, useOriginal: false, hasChanges: true),
            session: session,
            to: &draft,
            origins: &origins
        )
        draft.text = "图文失败重试"
        draft.revise()
        let expectedNonce = draft.nonce
        try store.store(draft, in: "chat")

        try workspace.enqueue(draft, in: "chat")
        for _ in 0..<80 {
            if workspace.outgoing["chat"]?.first?.failure != nil { break }
            try await Task.sleep(for: .milliseconds(25))
        }
        let failedEntry = try #require(workspace.outgoing["chat"]?.first)
        #expect(failedEntry.failure != nil)
        #expect(failedEntry.draft.nonce == expectedNonce)
        #expect(failedEntry.draft.text == "图文失败重试")
        #expect(failedEntry.draft.media.count == 2)
        #expect(failedEntry.draft.media[0].isOriginal == true)
        #expect(failedEntry.draft.media[1].isEdited == true)

        let pendingDisk = try store.outbox("chat").pending()
        #expect(pendingDisk.count == 1 && pendingDisk[0] == draft)

        workspace.retry(expectedNonce, in: "chat")
        for _ in 0..<80 {
            if case .accepted(88) = workspace.outgoing["chat"]?.first?.state { break }
            try await Task.sleep(for: .milliseconds(25))
        }
        #expect(workspace.outgoing["chat"]?.first?.state == .accepted(88))
        #expect(try store.outbox("chat").pending().isEmpty)
        #expect(StagingMockProtocol.recorded.count == 2)
        for req in StagingMockProtocol.recorded {
            let text = String(decoding: req.body, as: UTF8.self)
            #expect(text.contains("name=\"nonce\"\r\n\r\n\(expectedNonce)"))
            #expect(text.contains("name=\"body\"\r\n\r\n图文失败重试"))
            #expect(text.contains("filename=\"photo.jpg\""))
            #expect(text.contains("filename=\"photo-2.jpg\""))
        }
    }

    #if os(iOS)
    @MainActor @Test func markedTextIsNotReplacedByDraftUpdates() {
        var text = ""
        var composing = false
        let input = ChatTextInput(text: Binding(get: { text }, set: { text = $0 }),
                                  focused: .constant(true),
                                  composing: Binding(get: { composing }, set: { composing = $0 }), locked: false)
        let delegate = input.makeCoordinator()
        let field = UITextView()
        field.delegate = delegate
        for (initial, committed) in [("ni", "你"), ("hao", "好")] {
            field.setMarkedText(initial, selectedRange: NSRange(location: initial.utf16.count, length: 0))
            delegate.textViewDidChange(field)
            #expect(composing && text.isEmpty)
            field.insertText(committed)
            field.unmarkText()
            delegate.textViewDidChange(field)
            #expect(!composing && text == committed)
            field.text = ""
            text = ""
        }
    }

    @MainActor @Test func suspensionFinishesPendingComposition() {
        var text = ""
        var focused = true
        var composing = false
        let input = ChatTextInput(text: Binding(get: { text }, set: { text = $0 }),
                                  focused: Binding(get: { focused }, set: { focused = $0 }),
                                  composing: Binding(get: { composing }, set: { composing = $0 }), locked: false)
        let delegate = input.makeCoordinator()
        let editor = UITextView()
        delegate.editor = editor
        editor.delegate = delegate
        editor.setMarkedText("ni", selectedRange: NSRange(location: 2, length: 0))
        delegate.textViewDidChange(editor)
        #expect(composing)
        delegate.suspendEditing()
        #expect(!focused && !composing && editor.markedTextRange == nil)
        #expect(text == "ni")
        editor.insertText("好")
        #expect(text == "ni好")
    }

    @Test func exportsPlayableVideoAndPoster() async throws {
        let movie = ChatMovie(URL.temporaryDirectory.appending(path: String.requestID + ".mov"))
        let writer = try AVAssetWriter(outputURL: movie.url, fileType: .mov)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 160, AVVideoHeightKey: 120
        ])
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: nil)
        writer.add(input)
        try #require(writer.startWriting())
        writer.startSession(atSourceTime: .zero)
        var pixel: CVPixelBuffer?
        try #require(CVPixelBufferCreate(nil, 160, 120, kCVPixelFormatType_32BGRA, nil, &pixel) == kCVReturnSuccess)
        let frame = try #require(pixel)
        CVPixelBufferLockBaseAddress(frame, [])
        memset(CVPixelBufferGetBaseAddress(frame), 120, CVPixelBufferGetDataSize(frame))
        CVPixelBufferUnlockBaseAddress(frame, [])
        try #require(adaptor.append(frame, withPresentationTime: .zero))
        try #require(adaptor.append(frame, withPresentationTime: CMTime(seconds: 0.5, preferredTimescale: 30)))
        writer.endSession(atSourceTime: CMTime(seconds: 1, preferredTimescale: 30))
        input.markAsFinished()
        await writer.finishWriting()
        try #require(writer.status == .completed)
        let item = try await movie.prepare()
        #expect(item.video?.poster.starts(with: [0xff, 0xd8]) == true)
        #expect(item.video?.seconds == 1)
        let copy = ChatMovie(URL.temporaryDirectory.appending(path: String.requestID + ".mp4"))
        try item.bytes.write(to: copy.url)
        let output = AVURLAsset(url: copy.url)
        #expect(try await output.load(.isPlayable))
        #expect(try await output.loadTracks(withMediaType: .video).count == 1)
    }
    #endif
}
#if os(iOS)
final class ChatKeyboardTests: XCTestCase {
    @MainActor func testSendingDoesNotEndKeyboardSession() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let previous = scene.keyWindow
        let window = UIWindow(windowScene: scene)
        defer { window.isHidden = true; previous?.makeKey() }
        func input(_ text: String, locked: Bool) -> ChatTextInput {
            ChatTextInput(text: .constant(text), focused: .constant(true), composing: .constant(false), locked: locked)
        }
        let host = UIHostingController(rootView: input("发送", locked: false))
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.layoutIfNeeded()
        func editor(in view: UIView) -> UITextView? {
            if let field = view as? UITextView { return field }
            return view.subviews.lazy.compactMap { editor(in: $0) }.first
        }
        let field = try XCTUnwrap(editor(in: host.view))
        XCTAssertTrue(field.becomeFirstResponder())
        // Let the initial change of key window finish before observing the send.
        try await Task.sleep(for: .milliseconds(450))
        XCTAssertTrue(field.isFirstResponder)
        let hidden = expectation(forNotification: UIResponder.keyboardWillHideNotification, object: nil)
        let ended = expectation(forNotification: UITextView.textDidEndEditingNotification, object: field)
        hidden.isInverted = true
        ended.isInverted = true
        for next in [input("发送", locked: true), input("", locked: false)] {
            host.rootView = next
            host.view.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(100))
            XCTAssertTrue(field.isFirstResponder)
        }
        XCTAssertEqual(field.text, "")
        await fulfillment(of: [hidden, ended], timeout: 0.25)
    }
}
#endif
#endif
