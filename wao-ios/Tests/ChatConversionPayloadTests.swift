#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

@Suite(.serialized) struct ChatConversionPayloadTests {
    private func message(
        seq: Int,
        author: String = "娃哥",
        body: String = "",
        createdAt: String = "2026-12-20T18:37:36",
        fileName: String? = nil,
        mediaType: String? = nil,
        recalled: Bool = false
    ) -> Message {
        Message(
            seq: seq,
            senderId: "wg",
            author: author,
            body: body,
            createdAt: createdAt,
            richBody: nil,
            quote: nil,
            quoteAuthor: nil,
            quoteFileName: nil,
            fileName: fileName,
            mediaType: mediaType,
            nonce: nil,
            recalled: recalled,
            revision: 0
        )
    }

    @Test func genericImageNamesAndAttachmentInference() {
        #expect(ChatConversionPayload.isGenericImageFileName("image.png"))
        #expect(ChatConversionPayload.isGenericImageFileName("photo-2.jpg"))
        #expect(ChatConversionPayload.isGenericImageFileName("IMG_1234.JPG"))
        #expect(ChatConversionPayload.isGenericImageFileName("Screenshot 2026-12-20.png"))
        #expect(ChatConversionPayload.isGenericImageFileName("截屏2026-12-20.png"))
        #expect(!ChatConversionPayload.isGenericImageFileName("design[v2].png"))
        #expect(!ChatConversionPayload.isGenericImageFileName("架构图.png"))
        #expect(!ChatConversionPayload.isGenericImageFileName("spec.pdf"))

        let octImage = WAO.Attachment(seq: 1, idx: 0, fileName: "shot.webp", mediaType: "application/octet-stream")
        #expect(octImage.isImage)
        let pdf = WAO.Attachment(seq: 1, idx: 1, fileName: "spec.pdf", mediaType: "application/pdf")
        #expect(!pdf.isImage)
    }

    @Test func singleMixedAndPureImagesBuildRealImageMarkdownAndParseInNoteBody() {
        let mixed = message(
            seq: 3658,
            body: "在聊天的时候，这一层我也是希望能够收起来的",
            fileName: "image.png",
            mediaType: "image/png"
        )
        let todo = ChatConversionPayload.buildTodo(
            messages: [mixed],
            room: "room1",
            roomTitle: "娃弟",
            imageUrls: ["3658:0": "/api/images/img3658/raw"]
        )
        #expect(todo.title == "在聊天的时候，这一层我也是希望能够收起来的")
        #expect(todo.desc.contains("![image.png](/api/images/img3658/raw)"))
        #expect(NoteBody(todo.desc).images.map(\.key) == ["img3658"])

        let pureSingle = message(seq: 3659, body: "", fileName: "image.png", mediaType: "image/png")
        let pureTodo = ChatConversionPayload.buildTodo(
            messages: [pureSingle],
            room: "room1",
            roomTitle: "娃弟",
            imageUrls: ["3659:0": "/api/images/img3659/raw"]
        )
        #expect(pureTodo.title == "娃弟 · 图片待办")
        #expect(NoteBody(pureTodo.desc).images.map(\.key) == ["img3659"])

        let pureNote = ChatConversionPayload.buildNote(
            messages: [pureSingle],
            room: "room1",
            roomTitle: "娃弟",
            imageUrls: ["3659:0": "/api/images/img3659/raw"]
        )
        #expect(pureNote.title == "娃弟 · 图片小记")
        #expect(pureNote.markdown == "![image.png](/api/images/img3659/raw)")
    }

    @Test func multiSelectMixedAndPureMultiImagesPreserveNonImageAttachments() {
        let m1 = message(seq: 10, body: "")
        let m2 = message(seq: 11, author: "娃弟", body: "附上合同与说明")
        let files: [Int: [WAO.Attachment]] = [
            10: [
                WAO.Attachment(seq: 10, idx: 0, fileName: "image.png", mediaType: "image/png"),
                WAO.Attachment(seq: 10, idx: 1, fileName: "photo-1.jpg", mediaType: "image/jpeg"),
            ],
            11: [
                WAO.Attachment(seq: 11, idx: 0, fileName: "合同[终版].pdf", mediaType: "application/pdf"),
            ],
        ]
        let pureMulti = ChatConversionPayload.buildTodo(
            messages: [m1],
            room: "room1",
            roomTitle: "产品群",
            filesBySeq: files,
            imageUrls: [
                "10:0": "/api/images/a1/raw",
                "10:1": "/api/images/a2/raw",
            ]
        )
        #expect(pureMulti.title == "产品群 · 图片待办（2 张）")
        #expect(NoteBody(pureMulti.desc).images.map(\.key) == ["a1", "a2"])

        let multiNote = ChatConversionPayload.buildNote(
            messages: [m1, m2],
            room: "room1",
            roomTitle: "产品群",
            filesBySeq: files,
            imageUrls: [
                "10:0": "/api/images/a1/raw",
                "10:1": "/api/images/a2/raw",
            ]
        )
        #expect(multiNote.title == "产品群 · 讨论记录")
        #expect(multiNote.markdown.contains("[10] 娃哥\n\n![image.png](/api/images/a1/raw)"))
        #expect(multiNote.markdown.contains("[附件 · 合同\\[终版\\].pdf](/api/conversations/room1/files/11)"))
    }

    @Test func materializeChatImagesUsesPrimaryEndpointAndFallsBackOn404() async throws {
        final class MockProtocol: URLProtocol, @unchecked Sendable {
            static var handler: ((URLRequest) throws -> (HTTPURLResponse, Data))?
            override class func canInit(with request: URLRequest) -> Bool { true }
            override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
            override func startLoading() {
                guard let handler = Self.handler else {
                    client?.urlProtocol(self, didFailWithError: URLError(.badURL))
                    return
                }
                do {
                    let (response, data) = try handler(request)
                    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
                    client?.urlProtocol(self, didLoad: data)
                    client?.urlProtocolDidFinishLoading(self)
                } catch {
                    client?.urlProtocol(self, didFailWithError: error)
                }
            }
            override func stopLoading() {}
        }

        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MockProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))
        let att = WAO.Attachment(seq: 7, idx: 0, fileName: "image.png", mediaType: "image/png")

        // 1) Primary batch materialize endpoint
        MockProtocol.handler = { req in
            let url = req.url!
            if req.httpMethod == "POST", url.path == "/api/conversations/room1/images/materialize" {
                let body = Data(#"{"code":0,"data":[{"seq":7,"idx":0,"id":"img7","url":"/api/images/img7/raw"}]}"#.utf8)
                return (HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!, body)
            }
            throw URLError(.badServerResponse)
        }
        let primary = try await api.materializeChatImages(room: "room1", target: "todo", attachments: [att])
        #expect(primary == ["7:0": "/api/images/img7/raw"])

        // 2) Fallback on 404: GET chat file -> POST /api/images
        MockProtocol.handler = { req in
            let url = req.url!
            if url.path == "/api/conversations/room1/images/materialize" {
                return (HTTPURLResponse(url: url, statusCode: 404, httpVersion: nil, headerFields: nil)!, Data())
            }
            if req.httpMethod == "GET", url.path == "/api/conversations/room1/files/7" {
                let png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
                return (HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!, png)
            }
            if req.httpMethod == "POST", url.path == "/api/images" {
                let body = Data(#"{"code":0,"data":{"id":"imgfb","url":"/api/images/imgfb/raw"}}"#.utf8)
                return (HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!, body)
            }
            throw URLError(.badServerResponse)
        }
        let fallback = try await api.materializeChatImages(room: "room1", target: "note", attachments: [att])
        #expect(fallback == ["7:0": "/api/images/imgfb/raw"])
    }
}
#endif
