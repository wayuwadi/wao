#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
#if os(iOS)
import UIKit
#endif

// Isolated transport for simulator interaction tests. No pass-through to real accounts.
final class FixtureProtocol: URLProtocol {
    private typealias Object = [String: Any]
    private static let lock = NSLock()
    private static var notes: [Object] = [
        ["id":"sample", "title":"周末散步路线", "updated":"2026-11-19T10:30:00", "author":"demo",
         "kbId":"kb-notes", "rev":2, "tags":["生活","周末"], "blocks":[["p":"沿河走到老书店，顺路买一束花。"]]],
        ["id":"t2", "title":"读书会提纲", "updated":"2026-11-18T20:34:00", "author":"demo",
         "kbId":"kb-notes", "rev":1, "tags":["阅读"], "blocks":[["p":"从最近喜欢的一句话开始，聊聊它改变了什么。"]]],
        ["id":"other", "title":"其他人的记录", "author":"another", "kbId":"kb-notes"],
        ["id":"kb", "title":"知识库资料", "author":"demo", "kbId":"work"]
    ]
    private static let illustrated: Object = [
        "id":"illustrated", "title":"周末设计笔记", "updated":"2026-11-21T09:30:00", "author":"demo",
        "kbId":"kb-notes", "rev":1, "tags":["设计"],
        "content":["markdown":"![标志](/api/images/mark/raw \"wao-image-size:50%xauto\")\n\n把标志和配色放在一起，看看它们搭不搭。\n\n![配色](/api/images/colors/raw)"]]
    private static var messages: [Object] = [
        ["seq":1,"senderId":"peer","author":"小雨","body":"上次说的那家书店，这周末去吗？","quote":"",
         "createdAt":"2026-11-19T09:35:00","revision":1,"recalled":false],
        ["seq":2,"senderId":"demo","author":"阿林","body":"好呀，下午两点在河边见吧。",
         "replySeq":1,"quoteAuthor":"小雨","quote":"上次说的那家书店，这周末去吗？",
         "createdAt":"2026-11-19T09:37:00","revision":1,"recalled":false],
        ["seq":3,"senderId":"peer","author":"小雨","body":"没问题，我带上借你的书。","createdAt":"2026-11-19T09:38:00","revision":1,"recalled":false]
    ]
    private static let gallery = ProcessInfo.processInfo.arguments.contains("-gallery")
    private static let chatPhotos = ProcessInfo.processInfo.arguments.contains("-chatPhotos")
    private static var sentPhoto: ChatDraft?
    private static var todos: [Object] = [
        ["id":"tdemo","title":"整理阅读笔记","owner":"demo","project":"","status":"待办","editVersion":"initial",
         "due":WorkDate.day(),"comments":[["text":"保留备注"]]],
        ["id":"hidden","title":"隐藏清单","owner":"demo","project":"hidden","status":"待办"],
        ["id":"other","title":"他人任务","owner":"other","project":"shared","status":"待办"]
    ]
    private static var operations: [String: Object] = [:]
    private static var agenda: [Object] = []
    private static var orcaDispatches: [Object] = []
    private static var orcaConversions: [Object] = []
    private static var topicRooms: [Object] = []
    private static var topicMessagesByRoom: [String: [Object]] = [:]
    private static var inboxLoads = 0

    static func resetTopics() {
        lock.lock()
        defer { lock.unlock() }
        topicRooms = []
        topicMessagesByRoom = [:]
        orcaConversions.removeAll { ($0["kind"] as? String) == "topic" }
    }
    private static var simulatedReadAt: Date?
    static var lastRequest: URLRequest?
    private static var reactions: [Object] = [["memberId":"peer", "seq":2, "emoji":"👌"]]
    static var lastBody = Data()
    private static var lastBodiesByPath: [String: Data] = [:]

    static func lastBody(for path: String) -> Data {
        lock.lock()
        defer { lock.unlock() }
        return lastBodiesByPath[path] ?? Data()
    }
    private static var failNextSend = ProcessInfo.processInfo.arguments.contains("-failSend")
    private static var failNextSave = ProcessInfo.processInfo.arguments.contains("-failFirstSave")
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        Self.lastRequest = request
        if ProcessInfo.processInfo.arguments.contains("-offlineAll") {
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        }
        if request.httpMethod == "GET", request.url?.path == "/api/conversations/chat/messages",
           ProcessInfo.processInfo.arguments.contains("-offlineMessages") {
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        }
        if request.httpMethod == "POST", request.url?.path == "/api/conversations/chat/messages", Self.failNextSend {
            Self.failNextSend = false
            DispatchQueue.global().asyncAfter(deadline: .now() + 3) { [self] in
                client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            }
            return
        }
        if request.url?.path == "/api/conversations/chat/files/4", ProcessInfo.processInfo.arguments.contains("-cards") {
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data("散步路线\n\n先去河边，最后到书店。".utf8))
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        if let url = request.url, url.lastPathComponent == "latest.json" {
            let item: Object = ["version":"0.9.2", "build":"90", "bundle":Bundle.main.bundleIdentifier ?? "test",
                                "notes":"优化聊天图片加载", "size":1654321, "expires":4102444800]
            let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                           headerFields: ["Content-Type":"application/json"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: item))
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        #if os(iOS)
        if let url = request.url, ["/api/conversations/chat/files/2", "/api/conversations/chat/files/3",
                                  "/api/conversations/chat/files/3/1", "/api/conversations/avatars/peer",
                                  "/api/images/mark/preview", "/api/images/mark/raw",
                                  "/api/images/colors/preview", "/api/images/colors/raw"].contains(url.path),
           let image = UIImage(named: "Mark") {
            let example = url.path.contains("/colors/") || url.path.hasSuffix("/files/3") ? image.withRenderingMode(.alwaysTemplate).withTintColor(.systemTeal, renderingMode: .alwaysOriginal) : image
            let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                           headerFields: ["Content-Type":"image/png"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: example.pngData()!)
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        #endif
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
        if !body.isEmpty {
            Self.lastBody = body
            if let path = request.url?.path {
                Self.lastBodiesByPath[path] = body
            }
        }
        let json = (try? JSONSerialization.jsonObject(with: body)) as? Object ?? [:]
        let (status, data) = Self.route(request.url!.path, request.httpMethod!, json)
        let envelope: Object = ["code":status == 200 ? 0 : status, "data":data, "message":status == 200 ? "success" : "操作失败"]
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil,
                                       headerFields: ["Content-Type":"application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: envelope))
        client?.urlProtocolDidFinishLoading(self)
    }

    private static func route(_ path: String, _ method: String, _ json: Object) -> (Int, Any) {
        let member: Object = ["id":"demo","name":"阿林","initial":"林","color":"#4358d6","role":"成员"]
        let account = ProcessInfo.processInfo.environment["WAO_FIXTURE_ACCOUNT"] ?? "fixture"
        let profile: Object = ["accountId":account, "member":member]
        var room: Object = ["id":"chat","title":"","updatedAt":"2026-11-19T09:38:00","lastSeq":messages.count,
                            "direct":true,"pinned":true,"muted":false,"readSeq":1,"unread":1,"preview":messages.last!["body"]!]
        let group: Object = ["id":"group","title":"周末读书会","updatedAt":"2026-11-18T20:35:00","lastSeq":3,
                             "direct":false,"pinned":false,"muted":false,"readSeq":3,"unread":0,"preview":"提纲已经整理好了。"]
        var person: Object = ["memberId":"peer","roomId":"chat","name":"小雨","joinedSeq":0,"readSeq":2]
        if chatPhotos { person["avatarVersion"] = 1 }
        switch (method, path) {
        case ("GET", "/api/auth/session"):
            #if os(iOS)
            if (chatPhotos || gallery), let jpeg = UIImage(named: "Mark")?.jpegData(compressionQuality: 0.8) {
                let fixture = AuthSession(accountId: account + "-photos", member: Member(id: "demo", name: "阿林", initial: "林", color: "", role: "成员"))
                let draft = ChatDraft(text: "照片测试", media: gallery ? [DraftMedia(jpeg), DraftMedia(jpeg)] : [DraftMedia(jpeg)])
                try! DraftStore(profile: fixture).store(draft, in: "chat")
                sentPhoto = draft
                return (200, ["accountId":fixture.accountId, "member":member] as Object)
            }
            #endif
            return ProcessInfo.processInfo.arguments.contains("-login") ? (401, NSNull()) : (200, profile)
        case ("POST", "/api/auth/email/login"): return (200, profile)
        case ("POST", "/api/auth/logout"): return (200, NSNull())
        case ("GET", "/api/conversations"):
            inboxLoads += 1
            let args = ProcessInfo.processInfo.arguments
            if (args.contains("-newMessage") && inboxLoads >= 2) ||
                (args.contains("-editingMessage") && inboxLoads >= 4) {
                room["preview"] = "明天见"
                room["latestUnreadSeq"] = 4
                room["lastSeq"] = 4
                if messages.count == 3 {
                    messages.append(["seq":4,"senderId":"peer","author":"小雨","body":"明天见",
                                     "createdAt":"2026-11-19T09:39:00","revision":1,"recalled":false])
                }
            }
            if let simulatedReadAt, Date.now >= simulatedReadAt { person["readSeq"] = messages.count }
            var allRooms: [Object] = [room, group]
            if args.contains("-topics") && topicRooms.isEmpty {
                let sampleTopicMeta: Object = [
                    "roomId": "topic-demo",
                    "parentRoomId": "chat",
                    "parentRoomTitle": "小雨",
                    "sourceSeqs": [1],
                    "status": "open",
                    "visibility": "shared",
                    "createdBy": "demo",
                    "orcaOwnerMemberId": "demo",
                    "orcaBotId": "bot_dev_1",
                    "orcaBotName": "研发负责人",
                    "orcaNodeId": "mac_home_1111",
                    "orcaChatId": "chat-uuid-1",
                    "orcaAutoDispatch": true,
                    "orcaTriggerPolicy": "owner_only",
                    "lastDispatchedSeq": 1,
                    "createdAt": "2026-12-19T10:00:00",
                    "updatedAt": "2026-12-19T10:05:00"
                ]
                let sampleTopicRoom: Object = [
                    "id": "topic-demo",
                    "title": "周末书店路线确认",
                    "updatedAt": "2026-12-19T10:05:00",
                    "lastSeq": 2,
                    "direct": false,
                    "pinned": false,
                    "muted": false,
                    "readSeq": 1,
                    "unread": 1,
                    "completed": false,
                    "preview": "研发负责人：已整理路线建议",
                    "roomKind": "topic",
                    "topic": sampleTopicMeta
                ]
                topicRooms.append(sampleTopicRoom)
                topicMessagesByRoom["topic-demo"] = [
                    ["seq": 1, "senderId": "demo", "author": "阿林", "body": "上次说的那家书店，这周末去吗？",
                     "createdAt": "2026-12-19T10:00:00", "revision": 0, "recalled": false],
                    ["seq": 2, "senderId": "bot:orca_dev_1", "author": "研发负责人", "body": "已整理路线建议，点击 https://example.test/map 查看。",
                     "createdAt": "2026-12-19T10:05:00", "revision": 0, "recalled": false]
                ]
            }
            allRooms.append(contentsOf: topicRooms)
            var result: Object = ["rooms": allRooms, "people": [person]]
            if !ProcessInfo.processInfo.arguments.contains("-legacyInbox") {
                result["onlineByMember"] = ["peer": !ProcessInfo.processInfo.arguments.contains("-peerOffline")]
            }
            return (200, result)
        case ("GET", "/api/conversations/filters/topics"):
            return (200, topicRooms.compactMap { $0["id"] as? String })
        case ("GET", "/api/conversations/topics"):
            let items: [Object] = topicRooms.map { item in
                [
                    "roomId": item["id"] ?? "",
                    "title": item["title"] ?? "",
                    "lastSeq": item["lastSeq"] ?? 1,
                    "unread": item["unread"] ?? 0,
                    "preview": item["preview"] ?? "",
                    "updatedAt": item["updatedAt"] ?? "2026-12-19T10:05:00",
                    "completed": item["completed"] as? Bool ?? false,
                    "topic": item["topic"] ?? [:] as Object
                ]
            }
            return (200, items)
        case ("POST", "/api/conversations/topics"):
            let topicId = "topic-\(topicRooms.count + 1)"
            let parentId = json["parentRoomId"] as? String
            let sourceSeqs = json["sourceSeqs"] as? [Int] ?? []
            let rawTitle = (json["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let title = rawTitle.isEmpty ? "新话题 \(topicRooms.count + 1)" : rawTitle
            let visibility = (json["visibility"] as? String) ?? (parentId != nil ? "shared" : "private")
            let botId = json["orcaBotId"] as? String
            let botName = json["orcaBotName"] as? String
            let hasBot = (botId?.isEmpty == false) || (botName?.isEmpty == false)
            let triggerPolicy = (json["orcaTriggerPolicy"] as? String) ?? "owner_only"
            let autoDispatch = (json["orcaAutoDispatch"] as? Bool) ?? true
            let parentTitle: Any = (parentId == "chat" ? "小雨" : (parentId == "group" ? "周末读书会" : nil)) ?? NSNull()
            let meta: Object = [
                "roomId": topicId,
                "parentRoomId": parentId ?? NSNull(),
                "parentRoomTitle": parentTitle,
                "sourceSeqs": sourceSeqs,
                "status": "open",
                "visibility": visibility,
                "createdBy": "demo",
                "orcaOwnerMemberId": hasBot ? "demo" : NSNull(),
                "orcaBotId": botId ?? NSNull(),
                "orcaBotName": botName ?? NSNull(),
                "orcaNodeId": json["orcaNodeId"] ?? NSNull(),
                "orcaChatId": NSNull(),
                "orcaAutoDispatch": autoDispatch,
                "orcaTriggerPolicy": triggerPolicy,
                "lastDispatchedSeq": hasBot ? 1 : 0,
                "createdAt": "2026-12-19T10:10:00",
                "updatedAt": "2026-12-19T10:10:00"
            ]
            let initialBody = (json["initialMessage"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let preview = (initialBody?.isEmpty == false) ? initialBody! : title
            let newRoom: Object = [
                "id": topicId,
                "title": title,
                "updatedAt": "2026-12-19T10:10:00",
                "lastSeq": 1,
                "direct": false,
                "pinned": false,
                "muted": false,
                "readSeq": 1,
                "unread": 0,
                "completed": false,
                "preview": preview,
                "roomKind": "topic",
                "topic": meta
            ]
            topicRooms.insert(newRoom, at: 0)
            topicMessagesByRoom[topicId] = [[
                "seq": 1, "senderId": "demo", "author": "阿林", "body": preview,
                "createdAt": "2026-12-19T10:10:00", "revision": 0, "recalled": false
            ]]
            var createdConversions: [Object] = []
            if let parentId, !parentId.isEmpty, !sourceSeqs.isEmpty {
                for seq in sourceSeqs {
                    var conv: Object = [
                        "id": "conv-topic-\(topicId)-\(seq)",
                        "seq": seq,
                        "kind": "topic",
                        "status": "active",
                        "creatorId": "demo",
                        "creatorName": "阿林",
                        "mine": true,
                        "accessible": true,
                        "targetId": topicId,
                        "targetTitle": title,
                        "targetStatus": "open",
                        "targetRoute": "/communication?room=\(topicId)",
                        "createdAt": "2026-12-19T10:10:00",
                        "updatedAt": "2026-12-19T10:10:00"
                    ]
                    if let botName, !botName.isEmpty {
                        conv["meta"] = ["label": botName]
                    }
                    createdConversions.append(conv)
                    orcaConversions.append(conv)
                }
            }
            var detail: Object = [
                "roomId": topicId,
                "title": title,
                "topic": meta,
                "anchorSeq": 1,
                "conversions": createdConversions
            ]
            if hasBot {
                let dispatch: Object = [
                    "id": "dispatch-topic-\(topicId)",
                    "targetNodeId": json["orcaNodeId"] ?? "mac_home_1111",
                    "claimedNodeId": NSNull(),
                    "botId": botId ?? "bot_dev_1",
                    "botName": botName ?? "研发负责人",
                    "mode": "new_chat",
                    "roomId": topicId,
                    "seqs": [1],
                    "includeQuotes": json["includeQuotes"] as? Bool ?? true,
                    "selectedAttachments": json["selectedAttachments"] ?? [],
                    "status": "queued",
                    "errorCode": NSNull(),
                    "errorMessage": NSNull(),
                    "createdAt": "2026-12-19T10:10:00",
                    "updatedAt": "2026-12-19T10:10:00",
                    "expiresAt": "2026-12-19T22:10:00",
                    "finishedAt": NSNull(),
                    "dispatchKind": "topic_turn"
                ]
                detail["dispatch"] = dispatch
            }
            return (200, detail)
        case ("GET", "/api/conversations/contacts"):
            return (200, [["id":"peer","name":"小雨","initial":"雨","color":"#4358d6","role":"成员"]])
        case ("POST", "/api/conversations"): return (200, "chat")
        case ("GET", "/api/tasks"): return (200, todos)
        case ("GET", "/api/projects"):
            return (200, [
                ["id":"p-read","name":"阅读计划","area":"成长","status":"进行中","progress":40] as Object,
                ["id":"hidden","name":"隐藏项目","area":"其他","status":"进行中","progress":0] as Object
            ])
        case ("GET", "/api/preferences/smart-list/items"): return (200, ["hidden":"0"])
        case ("GET", "/api/calendar/agenda"): return (200, agenda)
        case ("GET", "/api/calendar/agenda/feeds"):
            return (200, [[
                "id":"feed-feishu", "provider":"FEISHU", "sourceType":"ICS_URL",
                "name":"工作日历", "color":"#3370FF", "accountName":"Feishu",
                "enabled":true, "sortOrder":0, "hideTitle":false,
                "events":[["key":"demo", "title":"阅读分享","allDay":false,
                           "start":"2026-12-16T14:30:00","end":"2026-12-16T15:30:00"] as Object]
            ] as Object])
        case ("GET", "/api/calendar/agenda/feeds/FEISHU"):
            return (200, ["events":[["key":"demo", "title":"阅读分享","allDay":false,
                                     "start":"2026-12-16T14:30:00","end":"2026-12-16T15:30:00"] as Object]])
        case ("GET", "/api/calendar/agenda/feeds/WECOM"): return (200, NSNull())
        case ("GET", "/api/vault"):
            return (200, [["id":"demo", "group":"示例分组", "items":[
                ["id":"item1", "name":"图书馆", "user":"reader", "hasSecret":true] as Object
            ]] as Object])
        case ("POST", "/api/vault/items/item1/reveal"): return (200, ["secret":"fixture-only"])
        case ("POST", "/api/vault/items"):
            return (200, ["id":"item2", "name":json["name"] ?? "", "hasSecret":true] as Object)
        case ("POST", "/api/tasks"):
            guard json["project"] as? String == "", json["owner"] == nil, json["title"] is String else { return (400, NSNull()) }
            return (200, ["id":"new", "project":""])
        case ("GET", "/api/conversations/chat/conversions"), ("GET", "/api/conversations/group/conversions"):
            return (200, orcaConversions)
        case ("POST", "/api/conversations/chat/conversions/batch"):
            let seqs = json["seqs"] as? [Int] ?? []
            let kind = json["kind"] as? String ?? "todo"
            let targetId = json["targetId"] as? String ?? "t1"
            let status = json["status"] as? String ?? "active"
            let created: [Object] = seqs.map { seq in
                var item: Object = [
                    "id": "batch-\(seq)-\(kind)", "seq": seq, "kind": kind, "status": status,
                    "creatorId": "demo", "creatorName": "阿林", "mine": true,
                    "accessible": kind != "orca",
                    "targetId": kind == "orca" ? NSNull() : targetId,
                    "targetTitle": kind == "orca" ? NSNull() : (kind == "note" ? "小记" : "待办"),
                    "targetRoute": kind == "orca" ? NSNull() : (kind == "note" ? "/notes?note=\(targetId)" : "/todo?task=\(targetId)")
                ]
                if let meta = json["meta"] { item["meta"] = meta }
                return item
            }
            return (200, created)
        case ("GET", "/api/orca/nodes"):
            if ProcessInfo.processInfo.arguments.contains("-orcaNotFound") {
                return (404, NSNull())
            }
            if ProcessInfo.processInfo.arguments.contains("-orcaEmptyNodes") {
                return (200, ["serverNow": "2026-12-19T09:38:00", "nodes": [] as [Object]])
            }
            let offline = ProcessInfo.processInfo.arguments.contains("-orcaOffline")
            let node: Object = [
                "deviceId": "mac_home_1111",
                "deviceLabel": "家中 Mac",
                "platform": "macos",
                "appVersion": "1.1.10",
                "orcaInstalled": true,
                "orcaRunning": !offline,
                "onlineState": offline ? "offline" : "online",
                "lastSeenAt": "2026-12-19T09:38:00",
                "bots": [[
                    "id": "bot_dev_1", "name": "研发负责人", "agent": "antigravity",
                    "paused": false, "specialty": "负责开发", "hasHomeChat": true
                ] as Object]
            ]
            return (200, ["serverNow": "2026-12-19T09:38:00", "nodes": [node]])
        case ("GET", "/api/orca/dispatches"):
            return (200, orcaDispatches)
        case ("POST", "/api/orca/dispatches"):
            let reqId = json["clientRequestId"] as? String ?? ""
            if let existing = orcaDispatches.first(where: { ($0["clientRequestId"] as? String) == reqId && !reqId.isEmpty }) {
                return (200, ["dispatch": existing, "conversions": [] as [Object]])
            }
            let id = "0123456789abcdef0123456789abcde\(orcaDispatches.count)"
            let seqs = json["seqs"] as? [Int] ?? []
            let botName = json["botName"] as? String ?? "研发负责人"
            let dispatch: Object = [
                "id": id,
                "clientRequestId": reqId,
                "targetNodeId": json["targetNodeId"] ?? "mac_home_1111",
                "claimedNodeId": NSNull(),
                "botId": json["botId"] ?? "bot_dev_1",
                "botName": botName,
                "mode": json["mode"] ?? "home",
                "roomId": json["roomId"] ?? "chat",
                "seqs": seqs,
                "includeQuotes": json["includeQuotes"] as? Bool ?? true,
                "selectedAttachments": json["selectedAttachments"] ?? [],
                "status": "queued",
                "errorCode": NSNull(),
                "errorMessage": NSNull(),
                "createdAt": "2026-12-19T09:39:00",
                "updatedAt": "2026-12-19T09:39:00",
                "expiresAt": "2026-12-19T21:39:00",
                "finishedAt": NSNull()
            ]
            orcaDispatches.insert(dispatch, at: 0)
            let createdConvs: [Object] = seqs.map { seq in
                [
                    "id": "conv-orca-\(id)-\(seq)", "seq": seq, "kind": "orca", "status": "queued",
                    "creatorId": "demo", "creatorName": "阿林", "mine": true, "accessible": false,
                    "targetId": NSNull(), "targetTitle": NSNull(), "targetRoute": NSNull(),
                    "meta": ["label": botName],
                    "createdAt": "2026-12-19T09:39:00", "updatedAt": "2026-12-19T09:39:00"
                ]
            }
            orcaConversions.append(contentsOf: createdConvs)
            return (200, ["dispatch": dispatch, "conversions": createdConvs])
        case ("POST", "/api/conversations/chat/messages/1/conversions"),
             ("POST", "/api/conversations/chat/messages/2/conversions"),
             ("POST", "/api/conversations/chat/messages/3/conversions"):
            let kind = json["kind"] as? String ?? "todo"
            let targetId = json["targetId"] as? String ?? "t1"
            let seq = Int(path.split(separator: "/").dropLast().last ?? "1") ?? 1
            return (200, [[
                "id": "conv-\(seq)-\(kind)", "seq": seq, "kind": kind, "status": "active",
                "creatorId": "demo", "creatorName": "阿林", "mine": true, "accessible": true,
                "targetId": targetId, "targetTitle": kind == "note" ? "小记" : "待办",
                "targetRoute": kind == "note" ? "/notes?note=\(targetId)" : "/todo?task=\(targetId)"
            ] as Object])
        case ("PATCH", "/api/conversations/chat/messages/2"):
            if ProcessInfo.processInfo.arguments.contains("-editConflict"), messages[1]["revision"] as? Int == 1 {
                messages[1]["body"] = "电脑上的更新"
                messages[1]["revision"] = 2
                return (409, NSNull())
            }
            guard let rev = json["revision"] as? Int, rev == messages[1]["revision"] as? Int,
                  let recall = json["recall"] as? Bool else { return (409, NSNull()) }
            messages[1]["body"] = recall ? "" : json["body"]
            messages[1]["revision"] = rev + 1
            messages[1]["recalled"] = recall
            return (200, NSNull())
        case ("GET", "/api/conversations/chat/messages"), ("GET", "/api/conversations/group/messages"):
            if path.contains("/group/"), ProcessInfo.processInfo.arguments.contains("-groupNotice") {
                let notice: Object = ["seq":1,"senderId":"bot:demo","author":"读书助手","body":"新书推荐\n周末共读",
                    "richBody":#"<p><strong>新书推荐</strong></p><p>周末共读</p><p><a href="https://example.test/book">查看书单</a> </p>"#,
                    "createdAt":"2026-11-19T10:00:00","revision":0,"recalled":false]
                return (200, ["messages":[notice]])
            }
            if let url = lastRequest?.url,
               let query = URLComponents(url: url, resolvingAgainstBaseURL: true)?.queryItems,
               let term = query.first(where: { $0.name == "query" })?.value {
                let before = Int(query.first(where: { $0.name == "before" })?.value ?? "") ?? Int.max
                let results = messages.filter { ($0["body"] as? String)?.contains(term) == true && ($0["seq"] as? Int ?? 0) < before }
                return (200, ["messages": results])
            }
            if ProcessInfo.processInfo.arguments.contains("-cards") {
                func row(_ seq: Int, _ text: String) -> Object {
                    ["seq":seq, "senderId":"peer","author":"小雨","body":text,
                     "createdAt":"2026-11-19T09:38:00","revision":1,"recalled":false]
                }
                var note = row(4, "[小记] 散步路线\n周末一起去散步，路上买一束花。")
                note["fileName"] = "wao-note-v1-sample.txt"
                let task = row(5, "https://wao.wayuwa.cn/todo?task=t1")
                let doc = row(6, "https://wao.wayuwa.cn/kb/work?doc=t2")
                return (200, ["messages":[note,task,doc]])
            }
            if gallery {
                let pictures: [Object] = [
                    ["seq":2, "idx":0, "fileName":"first.png", "mediaType":"image/png"],
                    ["seq":3, "idx":0, "fileName":"second.png", "mediaType":"image/png"],
                    ["seq":3, "idx":1, "fileName":"third.png", "mediaType":"image/png"]
                ]
                return (200, ["messages":messages, "attachments":pictures, "reactions":reactions])
            }
            let attachments: [Object] = chatPhotos ? [["seq":3, "idx":1, "fileName":"sample.png", "mediaType":"image/png"]] : []
            return (200, ["messages":messages,"attachments":attachments, "reactions":reactions, "conversions":orcaConversions])
        case ("POST", "/api/conversations/chat/messages"):
            if let old = messages.first(where: { $0["nonce"] as? String == json["nonce"] as? String }) {
                return (200, old["seq"]!)
            }
            guard let text = json["body"] as? String, let nonce = json["nonce"] as? String else { return (400, NSNull()) }
            if ProcessInfo.processInfo.arguments.contains("-peerReads") {
                simulatedReadAt = Date.now.addingTimeInterval(4)
            }
            messages.append(["seq":messages.count + 1,"senderId":"demo","author":"阿林","body":text,"quote":"",
                             "createdAt":"2026-11-19T09:40:00","revision":1,"recalled":false,"nonce":nonce])
            return (200, messages.count)
        case ("POST", "/api/conversations/chat/files"):
            if chatPhotos, let draft = sentPhoto {
                // No GET fixture for this file. Its bubble must render from the local upload.
                messages.append(["seq":4,"senderId":"demo","author":"阿林","body":draft.text,"nonce":draft.nonce,
                                 "fileName":"photo.jpg","mediaType":"image/jpeg","createdAt":"2026-11-19T09:41:00",
                                 "revision":0,"recalled":false])
                return (200, 4)
            }
            return (200, 42)
        case ("GET", "/api/tasks/t1"):
            return (200, ["title":"准备读书会", "status":"进行中", "due":"2026-12-19", "desc":"请每人准备一本书。"])
        case ("GET", "/api/docs/catalog"):
            return (200, ProcessInfo.processInfo.arguments.contains("-illustratedNotes") ? [illustrated] + notes : notes)
        case ("GET", "/api/docs/illustrated"): return (200, illustrated)
        case (_, "/api/expired"): return (401, NSNull())
        default: break
        }
        if path.hasPrefix("/api/conversations/topics/") {
            let suffix = String(path.dropFirst("/api/conversations/topics/".count))
            if method == "POST", suffix.hasSuffix("/sync-orca") {
                let roomId = String(suffix.dropLast("/sync-orca".count))
                guard let idx = topicRooms.firstIndex(where: { ($0["id"] as? String) == roomId }),
                      var meta = topicRooms[idx]["topic"] as? Object else { return (404, NSNull()) }
                let lastSeq = topicRooms[idx]["lastSeq"] as? Int ?? 1
                meta["lastDispatchedSeq"] = lastSeq
                meta["updatedAt"] = "2026-12-19T10:15:00"
                topicRooms[idx]["topic"] = meta
                let dispatch: Object = [
                    "id": "dispatch-sync-\(roomId)-\(lastSeq)",
                    "targetNodeId": json["targetNodeId"] ?? (meta["orcaNodeId"] ?? "mac_home_1111"),
                    "claimedNodeId": NSNull(),
                    "botId": meta["orcaBotId"] ?? "bot_dev_1",
                    "botName": meta["orcaBotName"] ?? "研发负责人",
                    "mode": "new_chat",
                    "roomId": roomId,
                    "seqs": [lastSeq],
                    "includeQuotes": true,
                    "selectedAttachments": [],
                    "status": "queued",
                    "errorCode": NSNull(),
                    "errorMessage": NSNull(),
                    "createdAt": "2026-12-19T10:15:00",
                    "updatedAt": "2026-12-19T10:15:00",
                    "expiresAt": "2026-12-19T22:15:00",
                    "finishedAt": NSNull(),
                    "dispatchKind": "topic_turn"
                ]
                return (200, dispatch)
            }
            let roomId = suffix
            if method == "GET", let found = topicRooms.first(where: { ($0["id"] as? String) == roomId }),
               let meta = found["topic"] as? Object {
                return (200, meta)
            }
            if method == "PATCH", let idx = topicRooms.firstIndex(where: { ($0["id"] as? String) == roomId }),
               var meta = topicRooms[idx]["topic"] as? Object {
                if let title = json["title"] as? String, !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    topicRooms[idx]["title"] = title
                }
                if let status = json["status"] as? String {
                    meta["status"] = status
                    topicRooms[idx]["completed"] = (status == "resolved")
                    if status == "resolved" { meta["resolvedAt"] = "2026-12-19T10:20:00" }
                    else { meta["resolvedAt"] = NSNull() }
                }
                if let autoDispatch = json["orcaAutoDispatch"] as? Bool {
                    meta["orcaAutoDispatch"] = autoDispatch
                }
                if let policy = json["orcaTriggerPolicy"] as? String {
                    meta["orcaTriggerPolicy"] = policy
                }
                if let unbind = json["unbindOrca"] as? Bool, unbind {
                    meta["orcaBotId"] = NSNull()
                    meta["orcaBotName"] = NSNull()
                    meta["orcaNodeId"] = NSNull()
                    meta["orcaChatId"] = NSNull()
                }
                meta["updatedAt"] = "2026-12-19T10:20:00"
                topicRooms[idx]["topic"] = meta
                return (200, meta)
            }
        }
        if path.hasPrefix("/api/conversations/"),
           let topicRoom = topicRooms.first(where: { path.hasPrefix("/api/conversations/\($0["id"] as? String ?? "")/") }),
           let roomId = topicRoom["id"] as? String {
            if method == "GET", path == "/api/conversations/\(roomId)/messages" {
                return (200, ["messages": topicMessagesByRoom[roomId] ?? []])
            }
            if method == "POST", path == "/api/conversations/\(roomId)/messages" {
                let text = json["body"] as? String ?? ""
                var list = topicMessagesByRoom[roomId] ?? []
                let nextSeq = list.count + 1
                list.append(["seq": nextSeq, "senderId": "demo", "author": "阿林", "body": text,
                             "createdAt": "2026-12-19T10:12:00", "revision": 0, "recalled": false])
                topicMessagesByRoom[roomId] = list
                if let idx = topicRooms.firstIndex(where: { ($0["id"] as? String) == roomId }) {
                    topicRooms[idx]["lastSeq"] = nextSeq
                    topicRooms[idx]["preview"] = text
                }
                return (200, nextSeq)
            }
            if method == "GET", path == "/api/conversations/\(roomId)/bots" {
                return (200, [] as [Object])
            }
            if method == "GET", path == "/api/conversations/\(roomId)/conversions" {
                return (200, [] as [Object])
            }
        }
        if method == "POST", path.hasPrefix("/api/orca/dispatches/"), path.hasSuffix("/cancel") {
            let parts = path.split(separator: "/").map(String.init)
            guard parts.count == 5 else { return (404, NSNull()) }
            let id = parts[3]
            guard let idx = orcaDispatches.firstIndex(where: { ($0["id"] as? String) == id }) else {
                return (404, NSNull())
            }
            var job = orcaDispatches[idx]
            job["status"] = "cancelled"
            orcaDispatches[idx] = job
            let seqs = job["seqs"] as? [Int] ?? []
            orcaConversions.removeAll { conv in
                guard let cid = conv["id"] as? String, let cseq = conv["seq"] as? Int else { return false }
                return cid.hasPrefix("conv-orca-\(id)-") && seqs.contains(cseq)
            }
            return (200, job)
        }
        if path.hasPrefix("/api/tasks/") {
            if method == "DELETE" {
                let id = String(path.split(separator: "/").last ?? "")
                todos.removeAll { $0["id"] as? String == id }
                return (200, NSNull())
            }
            if method == "POST", path.hasSuffix("/comments"), let text = json["text"] as? String {
                let parts = path.split(separator: "/").map(String.init)
                if parts.count >= 3 {
                    let taskId = parts[2]
                    let comment: Object = [
                        "id": "c" + String.requestID,
                        "who": "demo",
                        "time": WorkDate.time(.now) + ":00",
                        "text": text
                    ]
                    if let idx = todos.firstIndex(where: { $0["id"] as? String == taskId }) {
                        var list = (todos[idx]["comments"] as? [Object]) ?? []
                        list.append(comment)
                        todos[idx]["comments"] = list
                        todos[idx]["editVersion"] = String.requestID
                    }
                    return (200, comment)
                }
            }
            if method == "GET", path.contains("/operations/") {
                if let task = operations[path] { return (200, ["status":"COMMITTED", "task":task]) }
                return (200, ["status":"UNCONFIRMED"])
            }
            if method == "GET", let todo = todos.first(where: { $0["id"] as? String == path.split(separator: "/").last.map(String.init) }) {
                return (200, todo)
            }
            if method == "PUT", path.contains("/operations/"), json["accountId"] as? String == account,
               var todo = json["task"] as? Object, let id = todo["id"] as? String {
                if let receipt = operations[path] { return (200, receipt) }
                if let previous = todos.first(where: { $0["id"] as? String == id }),
                   previous["editVersion"] as? String != todo["editVersion"] as? String { return (409, NSNull()) }
                todo["editVersion"] = String.requestID
                if todo["status"] as? String == "已完成" { todo["completedAt"] = WorkDate.time(.now) }
                todos.removeAll { $0["id"] as? String == id }
                todos.append(todo)
                operations[path] = todo
                return (200, todo)
            }
        }
        if method == "PUT", path.hasPrefix("/api/calendar/agenda/"), let id = path.split(separator: "/").last.map(String.init),
           let revision = json["revision"] as? Int, let change = json["changeId"] as? String {
            if let receipt = operations[change] { return (200, receipt) }
            let current = agenda.first { $0["id"] as? String == id }
            guard (current?["revision"] as? Int ?? 0) == revision else { return (409, NSNull()) }
            agenda.removeAll { $0["id"] as? String == id }
            let receipt: Object = ["id":id, "revision":revision + 1]
            if json["action"] as? String == "SAVE" { agenda.append(json.merging(receipt) { _, new in new }) }
            operations[change] = receipt
            return (200, receipt)
        }
        if method == "PUT" && path.contains("/read/") { return (200, NSNull()) }
        if method == "PUT", path.hasSuffix("/reaction"),
           let seq = Int(path.split(separator: "/").dropLast().last ?? ""),
           let url = lastRequest?.url,
           let query = URLComponents(url: url, resolvingAgainstBaseURL: true)?.queryItems,
           let emoji = query.first(where: { $0.name == "emoji" })?.value {
            reactions.removeAll { $0["seq"] as? Int == seq && $0["memberId"] as? String == "demo" && $0["emoji"] as? String == emoji }
            if query.first(where: { $0.name == "active" })?.value == "true" {
                reactions.append(["seq":seq, "memberId":"demo", "emoji":emoji])
            }
            return (200, NSNull())
        }
        if path.hasPrefix("/api/docs/"), let id = path.split(separator: "/").last.map(String.init) {
            let old = notes.first { $0["id"] as? String == id }
            if method == "GET", let old { return (200, old) }
            if failNextSave {
                failNextSave = false
                return (503, NSNull())
            }
            if method == "PUT", let old { return (200, old) }
            if method == "PATCH" && (old?["rev"] as? Int != json["expectedRev"] as? Int ||
                ProcessInfo.processInfo.arguments.contains("-conflict")) { return (409, NSNull()) }
            var saved = json
            saved["id"] = id
            saved["author"] = "demo"
            saved["kbId"] = "kb-notes"
            saved["rev"] = (old?["rev"] as? Int ?? 0) + 1
            saved["updated"] = "2026-11-20T10:45:00"
            notes.removeAll { $0["id"] as? String == id }
            notes.insert(saved, at: 0)
            return (200, saved)
        }
        return (404, NSNull())
    }
}
#endif
