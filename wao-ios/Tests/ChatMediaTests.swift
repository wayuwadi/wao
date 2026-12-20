#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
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
