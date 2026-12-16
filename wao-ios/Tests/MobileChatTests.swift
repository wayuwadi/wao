#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO
#if os(iOS)
import WebRTC
import CoreVideo

private final class FrameProbe: NSObject, RTCVideoRenderer {
    private let lock = NSLock()
    private var received = false
    var decoded: Bool { lock.withLock { received } }
    func setSize(_ size: CGSize) {}
    func renderFrame(_ frame: RTCVideoFrame?) {
        if let frame, frame.width > 0 { lock.withLock { received = true } }
    }
}
#endif

extension WorkspaceTests {
    @Test func callConsentIsPerSession() {
        let room = Conversation(id: "room", name: "示例", direct: true)
        var request = CallRequest(chat: room, video: true)
        let id = request.id
        #expect(!request.keepAudioOnBackground(connected: true))
        request.backgroundAudio = true
        request.muted = true
        request.minimized = true
        #expect(request.id == id && request.muted)
        #expect(request.keepAudioOnBackground(connected: true))
        #expect(!request.keepAudioOnBackground(connected: false))
        let retry = request.retry(cameraOff: true)
        #expect(retry.muted && !retry.video)
        #expect(request.retry(cameraOff: false).video)
        #expect(retry.id != id && !retry.backgroundAudio && !retry.minimized)
    }

    @Test func callSignalingContract() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FixtureProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://example.test")!, session: URLSession(configuration: config))
        let endpoint = try await api.joinCall("chat", video: true)
        #expect(FixtureProtocol.lastRequest?.url?.query == "video=true")
        let signal = CallSignal(recipient: "peer", description: "v=0")
        _ = try await api.pollCall("chat", endpoint: endpoint.endpoint, signal: signal)
        #expect(FixtureProtocol.lastRequest?.httpMethod == "PUT")
        let fields = try JSONDecoder().decode([String: String].self, from: FixtureProtocol.lastBody)
        #expect(fields == ["recipient":"peer", "description":"v=0"])
        _ = try await api.pollCall("chat", endpoint: endpoint.endpoint)
        #expect(FixtureProtocol.lastBody.isEmpty)
        await api.leaveCall("chat", endpoint: endpoint.endpoint)
        #expect(FixtureProtocol.lastRequest?.httpMethod == "DELETE")
    }

    @Test func standaloneCardRecognition() throws {
        let origin = "https://wao.wayuwa.cn"
        let task = origin + "/todo?task=t1"
        func parse(_ value: String, _ rich: String? = nil) -> ChatCard? {
            ChatCard(body: value, rich: rich, files: [])
        }
        #expect(parse(task)?.kind == .task)
        #expect(parse("示例", "<p><a href=\"\(task)&amp;sub=a\">示例</a></p>")?.kind == .sub)
        #expect(parse("[计划](<\(origin)/s/t/demo>)")?.title == "计划")
        #expect(parse(origin + "/s/n/demo")?.kind == .document)
        #expect(parse(origin + "/api/share/notes/abc.md")?.kind == .document)
        #expect(parse(origin + "/kb/a?doc=b")?.kind == .document)
        #expect(parse(origin + "/notes?note=demo")?.kind == .note)
        #expect(parse(origin + "/s/drawing#abc")?.kind == .drawing)
        #expect(parse(origin + "/calendar?date=2026-12-19&importantDateId=e")?.kind == .event)
        for text in [task + " 附言", task + "，", task + "\n" + task, origin + "/todo?task=..%2Fa",
                     origin + ".example/todo?task=t1", origin + "@example.test/todo?task=t1",
                     "https://evil@wao.wayuwa.cn/todo?task=t1", origin + ":9000/todo?task=t1"] {
            #expect(parse(text) == nil)
        }
        #expect(parse(task, "<code>\(task)</code>") == nil)
        #expect(parse(task, "<p>继续<a href=\"\(task)\">查看</a></p>") == nil)
        for (name, label) in [("note","小记"), ("task","任务"), ("document","文档")] {
            let file = Attachment(seq: 1, idx: 0, fileName: "wao-\(name)-v1-demo.txt", mediaType: "text/plain")
            let text = "[\(label)] 周末\n一起去散步"
            let card = try #require(ChatCard(body: text, rich: nil, files: [file]))
            #expect(card.title == "周末" && card.excerpt == "一起去散步" && card.url == nil)
            #expect(ChatCard(body: text, rich: nil, files: [file, file]) == nil)
            #expect(ChatCard(body: task, rich: nil, files: [file]) == nil)
        }
    }

    @MainActor @Test func queuedMediaSurvivesReopeningAndLateReceipt() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FixtureProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://example.test")!, session: URLSession(configuration: config))
        let root = URL.temporaryDirectory.appending(path: String.requestID)
        defer { try? FileManager.default.removeItem(at: root) }
        let profile: AuthSession = try await api.get("/api/auth/session")
        let store = DraftStore(profile: profile, root: root)
        let photo = ChatDraft(text: "照片", reply: 2, media: [DraftMedia(Data([1,2,3]))])
        let audio = ChatDraft(voice: Data([1,2]), voiceSeconds: 5)
        for draft in [photo, audio] {
            try store.store(draft, in: "chat")
            try store.enqueue(draft, in: "chat")
            #expect(try store.chat("chat").isEmpty)
        }
        let next = ChatDraft(text: "下一条")
        try store.store(next, in: "chat")
        let workspace = Workspace(profile: profile, api: api, root: root)
        #expect(try workspace.restoreChat("chat") == next)
        let entries = try #require(workspace.outgoing["chat"])
        #expect(entries.count == 2 && entries.allSatisfy { $0.failure != nil })
        #expect(entries.contains { $0.draft == photo } && entries.contains { $0.draft == audio })
        #expect(try store.outbox("another").pending().isEmpty)
        let other = AuthSession(accountId: "other", member: profile.member)
        #expect(try DraftStore(profile: other, root: root).outbox("chat").pending().isEmpty)
        let receipt = try JSONDecoder().decode(Message.self, from: Data("""
        {"seq":7,"senderId":"demo","author":"测试","body":"","nonce":"\(photo.nonce)","createdAt":"","recalled":false,"revision":1}
        """.utf8))
        workspace.reconcile([receipt], in: "chat")
        #expect(try store.outbox("chat").pending() == [audio])
        try workspace.discardFailed(audio.nonce, in: "chat")
        #expect(try store.outbox("chat").pending().isEmpty)
        #expect(try store.chat("chat") == next)
    }

    #if os(iOS)
    @MainActor @Test func localPeerHandshake() async throws {
        let session = RTCAudioSession.sharedInstance()
        session.useManualAudio = true
        defer { session.useManualAudio = false }
        let factory = RoomCall.factory
        for withVideo in [false, true] {
            let source = factory.videoSource()
            let video = withVideo ? factory.videoTrack(with: source, trackId: "camera") : nil
            let a = try CallLink(factory: factory, servers: [], audio: factory.audioTrack(withTrackId: "a"),
                                 video: nil, receiveVideo: withVideo)
            let b = try CallLink(factory: factory, servers: [], audio: factory.audioTrack(withTrackId: "b"),
                                 video: video, receiveVideo: false)
            defer { a.connection.close(); b.connection.close() }
            var offer: CallSignal?
            var answer: CallSignal?
            try await a.sync(CallPeer(endpoint: "b", memberId: "b", video: withVideo, description: nil),
                             from: "a") { offer = $0 }
            #expect(offer?.recipient == "b" && offer?.description.contains("m=audio") == true)
            try await b.sync(CallPeer(endpoint: "a", memberId: "a", video: false, description: offer?.description),
                             from: "b") { answer = $0 }
            #expect(answer?.recipient == "a" && answer?.description.contains("m=video") == withVideo)
            try await a.sync(CallPeer(endpoint: "b", memberId: "b", video: withVideo, description: answer?.description),
                             from: "a") { _ in Issue.record("重复提交 offer") }
            for _ in 0..<60 {
                if a.connection.connectionState == .connected && b.connection.connectionState == .connected { break }
                try await Task.sleep(for: .milliseconds(100))
            }
            #expect(a.connection.connectionState == .connected)
            #expect(b.connection.connectionState == .connected)
            let incoming = a.connection.receivers.compactMap { $0.track as? RTCVideoTrack }.first
            #expect((incoming != nil) == withVideo)
            if let incoming {
                // Exercise encoding, transport, decoding and rendering without a camera.
                let probe = FrameProbe()
                incoming.add(probe)
                defer { incoming.remove(probe) }
                let capturer = RTCVideoCapturer(delegate: source)
                var buffer: CVPixelBuffer?
                try #require(CVPixelBufferCreate(nil, 320, 240, kCVPixelFormatType_32BGRA, nil, &buffer) == kCVReturnSuccess)
                let image = try #require(buffer)
                CVPixelBufferLockBaseAddress(image, [])
                memset(CVPixelBufferGetBaseAddress(image), 128, CVPixelBufferGetDataSize(image))
                CVPixelBufferUnlockBaseAddress(image, [])
                for _ in 0..<80 where !probe.decoded {
                    let frame = RTCVideoFrame(buffer: RTCCVPixelBuffer(pixelBuffer: image), rotation: ._0,
                                              timeStampNs: Int64(DispatchTime.now().uptimeNanoseconds))
                    source.capturer(capturer, didCapture: frame)
                    try await Task.sleep(for: .milliseconds(50))
                }
                #expect(probe.decoded)
            }
        }
    }
    #endif
}
#endif
