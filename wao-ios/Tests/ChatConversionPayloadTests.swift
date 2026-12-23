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
        final class MockProtocol: URLProtocol {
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

    @Test func payloadSortsDedupesFormatsMultilineClampsTitleAndChunksOver50Images() async throws {
        let longRoom = String(repeating: "项目讨论群", count: 25)
        let m30 = message(seq: 30, author: "娃弟", body: "# 结论\n第二行补充")
        let m10 = message(seq: 10, author: "娃哥", body: "首条记录")
        let m10Dup = message(seq: 10, author: "娃哥", body: "重复项")
        let m20 = message(seq: 20, author: "娃哥", body: "中间第一行\n中间第二行")

        let note = ChatConversionPayload.buildNote(
            messages: [m30, m10, m10Dup, m20],
            room: "room1",
            roomTitle: longRoom
        )
        #expect(note.title.count <= 80)
        #expect(note.markdown == "[10] 娃哥 · 首条记录\n\n[20] 娃哥\n\n中间第一行\n中间第二行\n\n[30] 娃弟\n\n# 结论\n第二行补充")

        let pureNote = ChatConversionPayload.buildNote(
            messages: [
                message(seq: 42, body: "", fileName: "photo-2.jpg", mediaType: "image/jpeg"),
                message(seq: 41, body: "", fileName: "image.png", mediaType: "image/png"),
            ],
            room: "room1",
            roomTitle: "娃弟",
            imageUrls: ["41:0": "/api/images/i41/raw", "42:0": "/api/images/i42/raw"]
        )
        #expect(pureNote.title == "娃弟 · 图片小记（2 张）")
        #expect(pureNote.markdown.range(of: "i41")!.lowerBound < pureNote.markdown.range(of: "i42")!.lowerBound)

        let todo = ChatConversionPayload.buildTodo(
            messages: [
                message(seq: 52, body: "", fileName: "image.png", mediaType: "image/png"),
                message(seq: 51, body: "", fileName: "image.png", mediaType: "image/png"),
            ],
            room: "room1",
            roomTitle: longRoom,
            imageUrls: ["51:0": "/api/images/i51/raw", "52:0": "/api/images/i52/raw"]
        )
        #expect(todo.title.count <= 80)
        #expect(todo.desc.range(of: "i51")!.lowerBound < todo.desc.range(of: "i52")!.lowerBound)

        // NoteDraft / TodoDraft backward-compatible decode without sourceSeqs
        let legacyNoteDraftJSON = Data(#"{"id":"n1","title":"旧草稿","text":"内容","labels":"","sourceRoom":"r1","sourceSeq":9}"#.utf8)
        let decodedNoteDraft = try JSONDecoder().decode(NoteDraft.self, from: legacyNoteDraftJSON)
        #expect(decodedNoteDraft.resolvedSourceSeqs == [9])
        #expect(!decodedNoteDraft.disableAutoAi)

        let legacyTodoDraftJSON = Data(#"{"id":"t1","title":"旧待办","sourceRoom":"r1","sourceSeq":7}"#.utf8)
        let decodedTodoDraft = try JSONDecoder().decode(TodoDraft.self, from: legacyTodoDraftJSON)
        #expect(decodedTodoDraft.resolvedSourceSeqs == [7])

        // NoteWrite includes sourceConversation, protects title/polish, and omits autoImage on chat creation
        let multiDraft = NoteDraft(
            id: "n-multi",
            title: "讨论记录",
            text: "合并正文",
            sourceRoom: "room1",
            sourceSeq: 10,
            sourceSeqs: [30, 10, 20, 10],
            disableAutoAi: true
        )
        let encodedWrite = try JSONEncoder().encode(NoteWrite(multiDraft))
        let json = try JSONSerialization.jsonObject(with: encodedWrite) as! [String: Any]
        let source = json["sourceConversation"] as! [String: Any]
        #expect(source["roomId"] as? String == "room1")
        #expect(source["seqs"] as? [Int] == [10, 20, 30])
        #expect(json["autoPolishDisabled"] as? Bool == true)
        #expect(json["autoTitle"] as? Bool == false)
        #expect(json["autoPolish"] as? Bool == false)
        #expect(json["autoImage"] == nil)

        // Single-message chat-to-note draft matches multi-select policy (protects original text, leaves autoImage to server)
        let singleDraft = NoteDraft(
            id: "n-single",
            title: "单条消息",
            text: "单条聊天正文",
            sourceRoom: "room1",
            sourceSeq: 12,
            disableAutoAi: true
        )
        let encodedSingle = try JSONEncoder().encode(NoteWrite(singleDraft))
        let singleJson = try JSONSerialization.jsonObject(with: encodedSingle) as! [String: Any]
        let singleSource = singleJson["sourceConversation"] as! [String: Any]
        #expect(singleSource["roomId"] as? String == "room1")
        #expect(singleSource["seqs"] as? [Int] == [12])
        #expect(singleJson["autoPolishDisabled"] as? Bool == true)
        #expect(singleJson["autoTitle"] as? Bool == false)
        #expect(singleJson["autoPolish"] as? Bool == false)
        #expect(singleJson["autoImage"] == nil)

        // 直接创建的重试键与 seq 顺序/重复无关，保证弱网重试沿用同一 noteId
        #expect(Workspace.chatNoteRetryKey(room: "room1", seqs: [30, 10, 20]) == "room1|10,20,30")
        #expect(Workspace.chatNoteRetryKey(room: "room1", seqs: [12]) == "room1|12")
        #expect(Workspace.chatNoteRetryKey(room: "room1", seqs: [12]) != Workspace.chatNoteRetryKey(room: "room2", seqs: [12]))

        // Over 50 images chunk into 50 + 5 requests
        final class ChunkMockProtocol: URLProtocol, @unchecked Sendable {
            static var batchSizes: [Int] = []
            override class func canInit(with request: URLRequest) -> Bool { true }
            override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
            override func startLoading() {
                var body = request.httpBody ?? Data()
                if body.isEmpty, let stream = request.httpBodyStream {
                    stream.open()
                    defer { stream.close() }
                    var buf = [UInt8](repeating: 0, count: 4096)
                    while stream.hasBytesAvailable {
                        let count = stream.read(&buf, maxLength: buf.count)
                        if count <= 0 { break }
                        body.append(buf, count: count)
                    }
                }
                let reqObj = (try? JSONSerialization.jsonObject(with: body) as? [String: Any]) ?? [:]
                let refs = (reqObj["attachments"] as? [[String: Any]]) ?? []
                Self.batchSizes.append(refs.count)
                let items = refs.map { ref -> [String: Any] in
                    let seq = ref["seq"] as! Int
                    let idx = ref["idx"] as! Int
                    return ["seq": seq, "idx": idx, "id": "img_\(seq)", "url": "/api/images/img_\(seq)/raw"]
                }
                let respData = try! JSONSerialization.data(withJSONObject: ["code": 0, "data": items])
                let resp = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
                client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: respData)
                client?.urlProtocolDidFinishLoading(self)
            }
            override func stopLoading() {}
        }
        ChunkMockProtocol.batchSizes = []
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ChunkMockProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: config))
        let atts = (1...55).map { WAO.Attachment(seq: $0, idx: 0, fileName: "image.png", mediaType: "image/png") }
        let chunked = try await api.materializeChatImages(room: "room1", target: "note", attachments: atts)
        #expect(ChunkMockProtocol.batchSizes == [50, 5])
        #expect(chunked.count == 55)
    }

    @Test func chatTodoDraftIncludesSourceConversationAndSharedTodoAllowsPeerAccess() async throws {
        // 1. 聊天转待办新建时携带 sourceConversation（单条与多选均透传 roomId 与去重排序后的 seqs）
        var chatDraft = TodoDraft(due: "")
        chatDraft.title = "群里讨论的待办"
        chatDraft.desc = "正文"
        chatDraft.sourceRoom = "grp1"
        chatDraft.sourceSeqs = [9, 5, 9]
        let createData = try chatDraft.payload(original: nil, account: "acc1", me: "wg")
        let createBody = try JSONSerialization.jsonObject(with: createData) as! [String: Any]
        let createTask = createBody["task"] as! [String: Any]
        let source = createTask["sourceConversation"] as! [String: Any]
        #expect(source["roomId"] as? String == "grp1")
        #expect(source["seqs"] as? [Int] == [5, 9])

        // 2. 普通个人待办不带 sourceConversation
        var personalDraft = TodoDraft(due: "")
        personalDraft.title = "个人待办"
        let personalData = try personalDraft.payload(original: nil, account: "acc1", me: "wg")
        let personalTask = (try JSONSerialization.jsonObject(with: personalData) as! [String: Any])["task"] as! [String: Any]
        #expect(personalTask["sourceConversation"] == nil)

        // 3. 会话另一方 wd 可以编辑/勾选由 wg 创建的共享聊天待办，非共享他人待办被拒
        let sharedTodo = PhoneTodo(
            id: "t-shared",
            title: "群里讨论的待办",
            status: "待办",
            owner: "wg",
            project: "",
            due: "",
            start: nil,
            startAt: nil,
            endAt: nil,
            desc: "正文",
            completedAt: nil,
            workItemType: "task",
            editVersion: "v1",
            sharedMembers: ["wg", "wd"]
        )
        #expect(sharedTodo.isSharedWith("wd"))
        #expect(!sharedTodo.isSharedWith("outsider"))

        var peerEdit = TodoDraft(sharedTodo)
        peerEdit.status = "已完成"
        let sharedOriginal: [String: Any] = [
            "id": "t-shared",
            "owner": "wg",
            "project": "",
            "editVersion": "v1",
            "sharedMembers": ["wg", "wd"],
        ]
        let peerPayload = try peerEdit.payload(original: sharedOriginal, account: "acc2", me: "wd")
        let peerTask = (try JSONSerialization.jsonObject(with: peerPayload) as! [String: Any])["task"] as! [String: Any]
        #expect(peerTask["status"] as? String == "已完成")
        #expect(peerTask["owner"] as? String == "wg")

        let unsharedOriginal: [String: Any] = [
            "id": "t-shared",
            "owner": "wg",
            "project": "",
            "editVersion": "v1",
        ]
        #expect(throws: Error.self) {
            _ = try peerEdit.payload(original: unsharedOriginal, account: "acc2", me: "wd")
        }

        // 4. APIClient.myTodos 为另一方保留共享聊天待办，过滤他人私密待办
        final class SharedTodoMockProtocol: URLProtocol, @unchecked Sendable {
            override class func canInit(with request: URLRequest) -> Bool { true }
            override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
            override func startLoading() {
                let path = request.url?.path ?? ""
                let payload: Any
                if path == "/api/tasks" {
                    payload = [
                        ["id": "t-shared", "title": "群待办", "status": "待办", "owner": "wg", "project": "", "sharedMembers": ["wg", "wd"]],
                        ["id": "t-private-wg", "title": "娃哥私密", "status": "待办", "owner": "wg", "project": ""],
                        ["id": "t-mine-wd", "title": "娃弟自己", "status": "待办", "owner": "wd", "project": ""],
                    ]
                } else {
                    payload = [String: String]()
                }
                let data = try! JSONSerialization.data(withJSONObject: ["code": 0, "data": payload])
                let resp = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
                client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: data)
                client?.urlProtocolDidFinishLoading(self)
            }
            override func stopLoading() {}
        }
        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [SharedTodoMockProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://wao.example")!, session: URLSession(configuration: cfg))
        let wdTodos = try await api.myTodos("wd")
        #expect(Set(wdTodos.map(\.id)) == Set(["t-shared", "t-mine-wd"]))
        let outsiderTodos = try await api.myTodos("outsider")
        #expect(outsiderTodos.isEmpty)
    }

    @Test func inlineMediaExportsInDocumentOrderWithoutPlaceholderDuplication() {
        let m = Message(
            seq: 66,
            senderId: "wg",
            author: "娃哥",
            body: "1. 登录页改版方案 [图片 #1] 请看顶栏留白\n2. 暗色对比 [图片 #2]",
            createdAt: "2026-12-23T10:15:00",
            richBody: #"<p>1. 登录页改版方案 <span data-chat-attachment="0" aria-label="a.png"></span> 请看顶栏留白</p><p>2. 暗色对比 <span data-chat-attachment="1" aria-label="b.png"></span></p>"#,
            quote: nil,
            quoteAuthor: nil,
            quoteFileName: nil,
            fileName: "a.png",
            mediaType: "image/png",
            nonce: nil,
            recalled: false,
            revision: 0
        )
        let files: [Int: [WAO.Attachment]] = [
            66: [
                WAO.Attachment(seq: 66, idx: 0, fileName: "a.png", mediaType: "image/png"),
                WAO.Attachment(seq: 66, idx: 1, fileName: "b.png", mediaType: "image/png")
            ]
        ]
        let urls = [
            "66:0": "/api/images/i66a/raw",
            "66:1": "/api/images/i66b/raw"
        ]

        let note = ChatConversionPayload.buildNote(
            messages: [m],
            room: "room1",
            roomTitle: "研发评审群",
            filesBySeq: files,
            imageUrls: urls
        )
        #expect(note.title == "1. 登录页改版方案 请看顶栏留白")
        #expect(!note.title.contains("[图片 #1]"))
        #expect(!note.markdown.contains("[图片 #1]"))
        #expect(!note.markdown.contains("[图片 #2]"))
        let img1Pos = note.markdown.range(of: "![a.png](/api/images/i66a/raw)")!.lowerBound
        let midPos = note.markdown.range(of: "请看顶栏留白")!.lowerBound
        let img2Pos = note.markdown.range(of: "![b.png](/api/images/i66b/raw)")!.lowerBound
        #expect(img1Pos < midPos)
        #expect(midPos < img2Pos)
        #expect(NoteBody(note.markdown).images.map(\.key) == ["i66a", "i66b"])

        let todo = ChatConversionPayload.buildTodo(
            messages: [m],
            room: "room1",
            roomTitle: "研发评审群",
            filesBySeq: files,
            imageUrls: urls
        )
        #expect(todo.title == "1. 登录页改版方案 请看顶栏留白")
        #expect(!todo.desc.contains("[图片 #1]"))
        #expect(!todo.desc.contains("[图片 #2]"))
        #expect(todo.desc.contains("![a.png](/api/images/i66a/raw)"))
        #expect(todo.desc.contains("![b.png](/api/images/i66b/raw)"))
    }
}
#endif
