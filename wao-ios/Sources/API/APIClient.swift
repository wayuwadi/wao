import Foundation

enum HTTPMethod: String {
    case get = "GET", post = "POST", patch = "PATCH", put = "PUT", delete = "DELETE"
}

enum APIError: LocalizedError, Equatable {
    case invalidConfiguration, invalidResponse, unauthorized, conflict, notFound
    case preferenceConflict(String)
    case autoEvolveConflict(String)
    case autoEvolveForbidden(String)
    case server(String)
    var errorDescription: String? {
        switch self {
        case .invalidConfiguration: return "请求地址无效"
        case .invalidResponse: return "无法读取返回内容，请刷新重试"
        case .unauthorized: return "登录已过期，请重新登录"
        case .conflict: return "小记已在别处更新。可保留草稿或另存为新小记。"
        case .notFound: return "当前服务端暂不支持此功能"
        case .preferenceConflict(let message): return message
        case .autoEvolveConflict(let message): return message
        case .autoEvolveForbidden(let message): return message
        case .server(let message): return message
        }
    }
}

extension Error {
    var isPreferenceConflictError: Bool {
        if case .preferenceConflict = self as? APIError { return true }
        return false
    }

    var isNotFoundError: Bool {
        if let apiError = self as? APIError {
            switch apiError {
            case .notFound: return true
            case .server(let message):
                return message.contains("接口不存在") || message.contains("功能已下线") || message.contains("HTTP 404")
            default:
                return false
            }
        }
        return false
    }
}

private struct Envelope<T: Decodable>: Decodable {
    let code: Int
    let message: String?
    let data: T?
}
struct EmptyResponse: Decodable {}

enum ConditionalGet<T> {
    case modified(T, etag: String?)
    case notModified(etag: String?)
}

// Never forward a login body or an attachment to a redirect destination.
final class NoRedirect: NSObject, URLSessionTaskDelegate {
    typealias Progress = @Sendable (Int) -> Void
    private let progress: Progress?

    init(progress: Progress? = nil) { self.progress = progress }

    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64,
                    totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        guard let progress, totalBytesExpectedToSend > 0 else { return }
        let percent = min(100, totalBytesSent * 100 / totalBytesExpectedToSend)
        if percent > (totalBytesSent - bytesSent) * 100 / totalBytesExpectedToSend {
            progress(Int(percent))
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

actor APIClient {
    static let shared = APIClient()
    let baseURL: URL
    let deviceId: String
    private let session: URLSession
    private let guardRedirect = NoRedirect()
    private var closed = false
    private var onExpired: (@MainActor () -> Void)?

    init(
        baseURL: URL = URL(string: "https://wao.wayuwa.cn")!,
        session: URLSession? = nil,
        deviceId: String? = nil
    ) {
        self.baseURL = baseURL
        if let deviceId, PresenceDeviceIdentity.isValid(deviceId) {
            self.deviceId = deviceId
        } else {
            self.deviceId = PresenceDeviceIdentity.current()
        }
        if let session { self.session = session; return }
        let config = URLSessionConfiguration.default
        config.urlCache = nil
        config.timeoutIntervalForRequest = 20
        config.timeoutIntervalForResource = 60
        #if DEBUG && targetEnvironment(simulator)
        if ProcessInfo.processInfo.arguments.contains("-fixture") {
            config.protocolClasses = [FixtureProtocol.self]
            config.httpCookieStorage = nil
        }
        #endif
        self.session = URLSession(configuration: config)
    }

    private func applyPresenceHeaders(to request: inout URLRequest, for path: String) {
        guard path.hasPrefix("/api/conversations") else { return }
        request.setValue(deviceId, forHTTPHeaderField: "X-WAO-Device-Id")
        request.setValue(PresenceConstants.clientPlatform, forHTTPHeaderField: "X-WAO-Client-Platform")
    }

    func whenExpired(_ callback: @escaping @MainActor () -> Void) { onExpired = callback }

    func invalidate() {
        guard !closed else { return }
        closed = true
        session.invalidateAndCancel()
        onExpired = nil
        let jar = session.configuration.httpCookieStorage
        jar?.cookies(for: baseURL)?.forEach { jar?.deleteCookie($0) }
    }

    private func load(_ path: String, method: HTTPMethod, payload: Data? = nil,
                      contentType: String = "application/json",
                      timeout: TimeInterval? = nil,
                      progress: NoRedirect.Progress? = nil) async throws -> Data {
        guard !closed else { throw CancellationError() }
        guard path.hasPrefix("/api/"), let url = URL(string: path, relativeTo: baseURL),
              url.host == baseURL.host, url.scheme == "https" else { throw APIError.invalidConfiguration }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.httpMethod = method.rawValue
        if let timeout { request.timeoutInterval = timeout }
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        applyPresenceHeaders(to: &request, for: path)
        if payload != nil { request.setValue(contentType, forHTTPHeaderField: "Content-Type") }
        let data: Data, response: URLResponse
        if let payload, let progress {
            (data, response) = try await session.upload(for: request, from: payload, delegate: NoRedirect(progress: progress))
        } else {
            request.httpBody = payload
            (data, response) = try await session.data(for: request, delegate: guardRedirect)
        }
        guard !closed else { throw CancellationError() }
        guard let http = response as? HTTPURLResponse else { throw APIError.invalidResponse }
        if http.statusCode == 401 && !path.hasPrefix("/api/auth/") {
            let callback = onExpired
            invalidate()
            await callback?()
            throw APIError.unauthorized
        }
        if http.statusCode == 409 && path.hasPrefix("/api/docs/") { throw APIError.conflict }
        if http.statusCode == 409 && path.hasPrefix("/api/preferences/") {
            let failure = try? JSONDecoder().decode(Envelope<EmptyResponse>.self, from: data)
            throw APIError.preferenceConflict(failure?.message ?? "账号配置已被其他设备修改，请保留草稿并核对最新配置")
        }
        if http.statusCode == 409 && path.hasPrefix("/api/auto-evolve/") {
            let failure = try? JSONDecoder().decode(Envelope<EmptyResponse>.self, from: data)
            throw APIError.autoEvolveConflict(failure?.message ?? "当前已有进行中的自进化会话，请先等待完成或点击一键紧急停止")
        }
        if http.statusCode == 403 && path.hasPrefix("/api/auto-evolve/") {
            let failure = try? JSONDecoder().decode(Envelope<EmptyResponse>.self, from: data)
            throw APIError.autoEvolveForbidden(failure?.message ?? "无权访问或操作他人的自进化会话")
        }
        if http.statusCode == 404 { throw APIError.notFound }
        guard (200..<300).contains(http.statusCode) else {
            if http.statusCode == 401 && path == "/api/auth/session" { throw APIError.unauthorized }
            let failure = try? JSONDecoder().decode(Envelope<EmptyResponse>.self, from: data)
            if failure?.code == 40400 { throw APIError.notFound }
            if (failure?.code == 40900 || failure?.code == 40901) && path.hasPrefix("/api/preferences/") {
                throw APIError.preferenceConflict(failure?.message ?? "账号配置已被其他设备修改，请保留草稿并核对最新配置")
            }
            throw APIError.server(failure?.message ?? "请求失败（HTTP \(http.statusCode)）")
        }
        return data
    }

    private func decode<Value: Decodable>(_ raw: Data, as type: Value.Type) throws -> Value {
        guard let result = try? JSONDecoder().decode(Envelope<Value>.self, from: raw) else {
            throw APIError.invalidResponse
        }
        if result.code == 40400 { throw APIError.notFound }
        if result.code == 40900 || result.code == 40901 {
            throw APIError.preferenceConflict(result.message ?? "账号配置已被其他设备修改，请保留草稿并核对最新配置")
        }
        guard result.code == 0 else { throw APIError.server(result.message ?? "操作失败") }
        if let value = result.data { return value }
        if let empty = EmptyResponse() as? Value { return empty }
        throw APIError.invalidResponse
    }

    private func loadConditional(_ path: String, etag: String?) async throws -> (status: Int, data: Data, etag: String?) {
        guard !closed else { throw CancellationError() }
        guard path.hasPrefix("/api/"), let url = URL(string: path, relativeTo: baseURL),
              url.host == baseURL.host, url.scheme == "https" else { throw APIError.invalidConfiguration }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.httpMethod = HTTPMethod.get.rawValue
        request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        applyPresenceHeaders(to: &request, for: path)
        if let etag, !etag.isEmpty {
            request.setValue(etag, forHTTPHeaderField: "If-None-Match")
        }
        let (data, response) = try await session.data(for: request, delegate: guardRedirect)
        guard !closed else { throw CancellationError() }
        guard let http = response as? HTTPURLResponse else { throw APIError.invalidResponse }
        if http.statusCode == 401 && !path.hasPrefix("/api/auth/") {
            let callback = onExpired
            invalidate()
            await callback?()
            throw APIError.unauthorized
        }
        let responseEtag = http.value(forHTTPHeaderField: "ETag")
        if http.statusCode == 304 {
            return (304, Data(), responseEtag ?? etag)
        }
        if http.statusCode == 404 { throw APIError.notFound }
        guard (200..<300).contains(http.statusCode) else {
            if http.statusCode == 401 && path == "/api/auth/session" { throw APIError.unauthorized }
            let failure = try? JSONDecoder().decode(Envelope<EmptyResponse>.self, from: data)
            if failure?.code == 40400 { throw APIError.notFound }
            throw APIError.server(failure?.message ?? "请求失败（HTTP \(http.statusCode)）")
        }
        return (http.statusCode, data, responseEtag)
    }

    func get<T: Decodable>(_ path: String, as type: T.Type = T.self) async throws -> T {
        try decode(await load(path, method: .get), as: type)
    }
    func getOptional<T: Decodable>(_ path: String, as type: T.Type = T.self) async throws -> T? {
        let raw = try await load(path, method: .get)
        guard let result = try? JSONDecoder().decode(Envelope<T>.self, from: raw) else {
            throw APIError.invalidResponse
        }
        if result.code == 40400 { throw APIError.notFound }
        if result.code == 40900 || result.code == 40901 {
            throw APIError.preferenceConflict(result.message ?? "账号配置已被其他设备修改，请保留草稿并核对最新配置")
        }
        guard result.code == 0 else { throw APIError.server(result.message ?? "操作失败") }
        return result.data
    }
    func getConditional<T: Decodable>(_ path: String, etag: String?, as type: T.Type = T.self) async throws -> ConditionalGet<T> {
        let result = try await loadConditional(path, etag: etag)
        if result.status == 304 {
            return .notModified(etag: result.etag)
        }
        return .modified(try decode(result.data, as: type), etag: result.etag)
    }
    func send<T: Decodable>(_ path: String, method: HTTPMethod, body: (any Encodable)? = nil,
                            timeout: TimeInterval? = nil,
                            as type: T.Type = T.self) async throws -> T {
        let data = try body.map { try JSONEncoder().encode($0) }
        return try decode(await load(path, method: method, payload: data, timeout: timeout), as: type)
    }

    func openChat(_ people: [String], title: String, nonce: String) async throws -> String {
        struct Start: Encodable {
            let members: [String]
            let title, nonce: String
            let group: Bool
        }
        return try await send("/api/conversations", method: .post,
                              body: Start(members: people, title: title, nonce: nonce, group: people.count > 1))
    }

    func ensureSelfChat() async throws -> String {
        try await send("/api/conversations/self", method: .post, as: String.self)
    }
    private func messagesPath(_ room: String, before: Int? = nil, query: String = "") throws -> String {
        var params = before.map { ["before=\($0)"] } ?? []
        if !query.trimmed.isEmpty {
            guard query.trimmed.utf16.count <= 120,
                  let value = query.trimmed.addingPercentEncoding(withAllowedCharacters: .alphanumerics)
            else { throw APIError.server("搜索内容请控制在 120 个字符以内") }
            params.append("query=" + value)
        }
        return "/api/conversations/\(room)/messages" + (params.isEmpty ? "" : "?" + params.joined(separator: "&"))
    }
    func messages(_ room: String, before: Int? = nil, query: String = "") async throws -> MessagePage {
        try await get(try messagesPath(room, before: before, query: query))
    }
    func messagesConditional(_ room: String, before: Int? = nil, query: String = "", etag: String? = nil) async throws -> ConditionalGet<MessagePage> {
        try await getConditional(try messagesPath(room, before: before, query: query), etag: etag, as: MessagePage.self)
    }

    // MARK: - chat-branch-v1 Thread APIs

    func threadMessages(
        roomId: String,
        rootSeq: Int,
        before: Int? = nil,
        limit: Int = 50
    ) async throws -> ThreadMessagesPage {
        let trimmedRoom = try Self.validatedRoomID(roomId)
        guard rootSeq > 0 else { throw APIError.invalidConfiguration }
        let clampedLimit = max(1, min(limit, 100))
        var params = ["limit=\(clampedLimit)"]
        if let before, before > 0 {
            params.insert("before=\(before)", at: 0)
        }
        let path = "/api/conversations/\(trimmedRoom)/threads/\(rootSeq)/messages?" + params.joined(separator: "&")
        return try await get(path, as: ThreadMessagesPage.self)
    }

    @discardableResult
    func sendThreadMessage(
        roomId: String,
        rootSeq: Int,
        body: String,
        autoContinueTarget: ThreadAutoContinueTarget,
        autoContinueTwinBotId: String? = nil,
        reply: Int? = nil,
        nonce: String = .requestID
    ) async throws -> Int {
        let trimmedRoom = try Self.validatedRoomID(roomId)
        guard rootSeq > 0 else { throw APIError.invalidConfiguration }
        let (text, markup) = ChatEmoji.outgoing(body)
        guard !text.trimmed.isEmpty else {
            throw APIError.server("请输入回复内容")
        }
        let requestBody = SendThreadMessageRequest(
            nonce: nonce,
            body: text,
            reply: reply,
            richBody: markup,
            threadRootSeq: rootSeq,
            autoContinueTarget: autoContinueTarget,
            autoContinueTwinBotId: autoContinueTwinBotId
        )
        let payload = try JSONEncoder().encode(requestBody)
        let raw = try await load("/api/conversations/\(trimmedRoom)/messages", method: .post, payload: payload)
        if let seq = try? decode(raw, as: Int.self) {
            return seq
        }
        struct SeqWrapper: Decodable { let seq: Int }
        if let wrapped = try? decode(raw, as: SeqWrapper.self) {
            return wrapped.seq
        }
        let message = try decode(raw, as: Message.self)
        return message.seq
    }
    func read(_ room: String, through seq: Int) async throws {
        _ = try await send("/api/conversations/\(room)/read/\(seq)", method: .put, as: EmptyResponse.self)
    }

    func deleteMessages(roomId: String, seqs: [Int]) async throws -> DeleteMessagesResult {
        let trimmedRoom = try Self.validatedRoomID(roomId)
        let valid = Array(Set(seqs.filter { $0 > 0 })).sorted()
        guard !valid.isEmpty else {
            throw APIError.server("请选择要删除的消息")
        }
        guard valid.count <= 100 else {
            throw APIError.server("单次最多删除 100 条消息")
        }
        return try await send(
            "/api/conversations/\(trimmedRoom)/messages/delete",
            method: .post,
            body: DeleteMessagesRequest(seqs: valid),
            as: DeleteMessagesResult.self
        )
    }

    func conversions(in room: String, seqs: [Int]) async throws -> [MessageConversionItem] {
        let valid = Array(Set(seqs.filter { $0 > 0 })).sorted()
        guard !valid.isEmpty else { return [] }
        var combined: [MessageConversionItem] = []
        for start in stride(from: 0, to: valid.count, by: 60) {
            let chunk = valid[start..<min(start + 60, valid.count)]
            let query = chunk.map(String.init).joined(separator: ",")
            let page: [MessageConversionItem] = try await get("/api/conversations/\(room)/conversions?seqs=\(query)")
            combined.append(contentsOf: page)
        }
        return combined
    }

    @discardableResult
    func recordConversion(room: String, seq: Int, kind: ConversionKind, targetId: String) async throws -> [MessageConversionItem] {
        struct Payload: Encodable { let kind, targetId: String }
        return try await send("/api/conversations/\(room)/messages/\(seq)/conversions",
                              method: .post,
                              body: Payload(kind: kind.rawValue, targetId: targetId))
    }

    func deleteConversion(
        roomId: String,
        seq: Int,
        conversionId: String,
        deleteTarget: Bool = true
    ) async throws {
        let trimmedRoom = try Self.validatedRoomID(roomId)
        let trimmedId = conversionId.trimmed
        guard seq > 0,
              trimmedId.wholeMatch(of: #/[A-Za-z0-9_.:-]{1,128}/#) != nil,
              trimmedId != ".",
              trimmedId != ".." else {
            throw APIError.invalidConfiguration
        }
        let encodedId = trimmedId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? trimmedId
        let query = deleteTarget ? "?deleteTarget=true" : ""
        let path = "/api/conversations/\(trimmedRoom)/messages/\(seq)/conversions/\(encodedId)\(query)"
        _ = try await send(path, method: .delete, as: EmptyResponse.self)
    }

    @discardableResult
    func recordConversionsBatch(room: String, seqs: [Int], kind: ConversionKind, targetId: String,
                                status: String? = nil, meta: [String: String]? = nil) async throws -> [MessageConversionItem] {
        let valid = Array(Set(seqs.filter { $0 > 0 })).sorted()
        guard !valid.isEmpty else { return [] }
        struct Payload: Encodable {
            let seqs: [Int]
            let kind, targetId: String
            let status: String?
            let meta: [String: String]?
        }
        return try await send("/api/conversations/\(room)/conversions/batch",
                              method: .post,
                              body: Payload(seqs: valid, kind: kind.rawValue, targetId: targetId, status: status, meta: meta))
    }

    struct ConversionReceiptResponse: Equatable {
        let items: [MessageConversionItem]
        let affectedSeqs: [Int]
    }

    @discardableResult
    func updateOrcaConversionReceipt(
        roomId: String,
        seq: Int,
        conversionId: String,
        status: String = "done"
    ) async throws -> ConversionReceiptResponse {
        let trimmedRoom = roomId.trimmed
        let trimmedId = conversionId.trimmed
        let trimmedStatus = status.trimmed
        guard trimmedRoom.wholeMatch(of: #/[A-Za-z0-9_-]{1,128}/#) != nil,
              seq > 0,
              trimmedId.wholeMatch(of: #/[A-Za-z0-9_.:-]{1,128}/#) != nil,
              trimmedId != ".",
              trimmedId != "..",
              !trimmedStatus.isEmpty else {
            throw APIError.invalidConfiguration
        }
        struct ReceiptPayload: Encodable {
            let status: String
        }
        struct WrappedReceiptData: Decodable {
            let conversions: [MessageConversionItem]?
            let conversion: MessageConversionItem?
            let item: MessageConversionItem?
            let seqs: [Int]?
        }
        let body = try JSONEncoder().encode(ReceiptPayload(status: trimmedStatus))
        let path = "/api/conversations/\(trimmedRoom)/messages/\(seq)/conversions/\(trimmedId)/receipt"
        let raw = try await load(path, method: .post, payload: body)
        let decoder = JSONDecoder()

        if let listEnvelope = try? decoder.decode(Envelope<[MessageConversionItem]>.self, from: raw) {
            if listEnvelope.code == 40400 { throw APIError.notFound }
            guard listEnvelope.code == 0 else { throw APIError.server(listEnvelope.message ?? "操作失败") }
            if let items = listEnvelope.data {
                let seqs = Array(Set(items.map(\.seq).filter { $0 > 0 } + [seq])).sorted()
                return ConversionReceiptResponse(items: items, affectedSeqs: seqs)
            }
        }
        if let singleEnvelope = try? decoder.decode(Envelope<MessageConversionItem>.self, from: raw) {
            if singleEnvelope.code == 40400 { throw APIError.notFound }
            guard singleEnvelope.code == 0 else { throw APIError.server(singleEnvelope.message ?? "操作失败") }
            if let item = singleEnvelope.data {
                let seqs = Array(Set([seq, item.seq].filter { $0 > 0 })).sorted()
                return ConversionReceiptResponse(items: [item], affectedSeqs: seqs)
            }
        }
        if let wrappedEnvelope = try? decoder.decode(Envelope<WrappedReceiptData>.self, from: raw) {
            if wrappedEnvelope.code == 40400 { throw APIError.notFound }
            guard wrappedEnvelope.code == 0 else { throw APIError.server(wrappedEnvelope.message ?? "操作失败") }
            if let wrapped = wrappedEnvelope.data {
                var items = wrapped.conversions ?? []
                if let single = wrapped.conversion ?? wrapped.item {
                    if !items.contains(where: { $0.id == single.id }) {
                        items.append(single)
                    }
                }
                let seqs = Array(Set((wrapped.seqs ?? []).filter { $0 > 0 } + items.map(\.seq).filter { $0 > 0 } + [seq])).sorted()
                return ConversionReceiptResponse(items: items, affectedSeqs: seqs)
            }
        }
        _ = try decode(raw, as: EmptyResponse.self)
        return ConversionReceiptResponse(items: [], affectedSeqs: [seq])
    }

    func orcaNodes() async throws -> OrcaNodesResponse {
        try await get("/api/orca/nodes")
    }

    /// 读取「转到 Orca」目标目录（自有执行节点 + 聊天内已授权的共享数字分身）。
    /// 旧服务端尚未部署 `/api/orca/targets` 返回 404 时，自动优雅降级回退到 `/api/orca/nodes`。
    func orcaTargets(roomId: String? = nil) async throws -> OrcaTargetsResponse {
        let queryAllowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
        var path = "/api/orca/targets"
        if let roomId, !roomId.trimmed.isEmpty,
           let encoded = roomId.trimmed.addingPercentEncoding(withAllowedCharacters: queryAllowed) {
            path += "?roomId=\(encoded)"
        }
        do {
            return try await get(path)
        } catch {
            guard error.isNotFoundError else { throw error }
            let legacy = try await orcaNodes()
            return OrcaTargetsResponse(serverNow: legacy.serverNow, nodes: legacy.nodes, sharedTargets: [])
        }
    }

    func createOrcaDispatch(_ request: CreateOrcaDispatchRequest) async throws -> CreateOrcaDispatchResponse {
        try await send("/api/orca/dispatches", method: .post, body: request)
    }

    func orcaDispatches(roomId: String? = nil, limit: Int = 20) async throws -> [OrcaDispatch] {
        var params = ["limit=\(max(1, min(limit, 50)))"]
        if let roomId, !roomId.trimmed.isEmpty,
           let encoded = roomId.trimmed.addingPercentEncoding(withAllowedCharacters: .alphanumerics) {
            params.append("roomId=\(encoded)")
        }
        return try await get("/api/orca/dispatches?\(params.joined(separator: "&"))")
    }

    func orcaDispatch(id: String) async throws -> OrcaDispatch {
        let trimmed = id.trimmed
        guard trimmed.wholeMatch(of: #/[A-Za-z0-9_-]{1,64}/#) != nil else {
            throw APIError.invalidConfiguration
        }
        return try await get("/api/orca/dispatches/\(trimmed)")
    }

    func cancelOrcaDispatch(id: String) async throws -> OrcaDispatch {
        let trimmed = id.trimmed
        guard trimmed.wholeMatch(of: #/[A-Za-z0-9_-]{1,64}/#) != nil else {
            throw APIError.invalidConfiguration
        }
        return try await send("/api/orca/dispatches/\(trimmed)/cancel", method: .post)
    }

    func groupBots(_ roomId: String) async throws -> [ChatBotProfile] {
        try await get("/api/conversations/\(roomId)/bots")
    }

    func addGroupBot(_ roomId: String, input: GroupBotUpsertRequest) async throws -> CreatedGroupBotResponse {
        try await send("/api/conversations/\(roomId)/bots", method: .post, body: input)
    }

    func updateGroupBot(_ roomId: String, botId: String, input: GroupBotUpsertRequest) async throws -> ChatBotProfile? {
        let trimmedBot = botId.trimmed
        guard trimmedBot.wholeMatch(of: #/[A-Za-z0-9_-]{1,64}/#) != nil else {
            throw APIError.invalidConfiguration
        }
        let payload = try JSONEncoder().encode(input)
        let raw = try await load("/api/conversations/\(roomId)/bots/\(trimmedBot)", method: .put, payload: payload)
        guard let envelope = try? JSONDecoder().decode(Envelope<ChatBotProfile>.self, from: raw) else {
            throw APIError.invalidResponse
        }
        if envelope.code == 40400 { throw APIError.notFound }
        guard envelope.code == 0 else { throw APIError.server(envelope.message ?? "操作失败") }
        return envelope.data
    }

    func removeGroupBot(_ roomId: String, botId: String) async throws {
        let trimmedBot = botId.trimmed
        guard trimmedBot.wholeMatch(of: #/[A-Za-z0-9_-]{1,64}/#) != nil else {
            throw APIError.invalidConfiguration
        }
        _ = try await send("/api/conversations/\(roomId)/bots/\(trimmedBot)", method: .delete, as: EmptyResponse.self)
    }

    func cancelGroupOrcaTwinDispatch(roomId: String, dispatchId: String) async throws -> OrcaDispatch {
        let trimmed = dispatchId.trimmed
        guard trimmed.wholeMatch(of: #/[A-Za-z0-9_-]{1,64}/#) != nil else {
            throw APIError.invalidConfiguration
        }
        return try await send("/api/conversations/\(roomId)/orca-twins/dispatches/\(trimmed)/cancel", method: .post)
    }

    func retryGroupOrcaTwinDispatch(roomId: String, dispatchId: String) async throws -> OrcaDispatch {
        let trimmed = dispatchId.trimmed
        guard trimmed.wholeMatch(of: #/[A-Za-z0-9_-]{1,64}/#) != nil else {
            throw APIError.invalidConfiguration
        }
        return try await send("/api/conversations/\(roomId)/orca-twins/dispatches/\(trimmed)/retry", method: .post)
    }

    func presencePolicy() async throws -> PresencePolicy {
        try await get("/api/conversations/presence")
    }

    func reportPresence(
        member: String,
        window: UUID,
        state: String,
        revision: String
    ) async throws -> PresencePolicy {
        struct HeartbeatPayload: Encodable {
            let member: String
            let window: String
            let state: String
            let revision: String
            let deviceId: String
            let platform: String
        }
        return try await send(
            "/api/conversations/presence",
            method: .post,
            body: HeartbeatPayload(
                member: member,
                window: window.uuidString.lowercased(),
                state: state,
                revision: revision,
                deviceId: deviceId,
                platform: PresenceConstants.clientPlatform
            )
        )
    }

    func reportPresenceOffline(reason: String) async throws {
        struct OfflinePayload: Encodable {
            let deviceId: String
            let platform: String
            let reason: String
        }
        _ = try await send(
            "/api/conversations/presence/offline",
            method: .post,
            body: OfflinePayload(
                deviceId: deviceId,
                platform: PresenceConstants.clientPlatform,
                reason: reason
            ),
            as: EmptyResponse.self
        )
    }

    func recordReady(in room: String, member: String) async throws -> Int64 {
        struct Payload: Encodable { let member: String }
        return try await send("/api/conversations/\(room)/ready", method: .post, body: Payload(member: member))
    }

    func recordOffline(in room: String, member: String) async throws -> Int64 {
        struct Payload: Encodable { let member: String }
        return try await send("/api/conversations/\(room)/offline", method: .post, body: Payload(member: member))
    }

    func recordWater(in room: String, member: String) async throws -> Int64 {
        struct Payload: Encodable { let member: String }
        return try await send("/api/conversations/\(room)/water", method: .post, body: Payload(member: member))
    }

    func recordMeditate(in room: String, member: String) async throws -> MeditateCheckInResult {
        struct Payload: Encodable { let member: String }
        return try await send("/api/conversations/\(room)/meditate", method: .post, body: Payload(member: member))
    }

    func sendPresetMessage(
        in room: String,
        body: String,
        richBody: String? = nil,
        nonce: String = .requestID
    ) async throws -> Int {
        struct Outgoing: Encodable {
            let nonce: String
            let body: String
            let reply: Int?
            let richBody: String?
        }
        return try await send(
            "/api/conversations/\(room)/messages",
            method: .post,
            body: Outgoing(nonce: nonce, body: body, reply: nil, richBody: richBody)
        )
    }

    private static func validatedRoomID(_ roomId: String) throws -> String {
        let trimmed = roomId.trimmed
        guard trimmed.wholeMatch(of: #/[A-Za-z0-9_.:-]{1,128}/#) != nil,
              trimmed != ".",
              trimmed != ".." else {
            throw APIError.invalidConfiguration
        }
        return trimmed
    }

    @discardableResult
    func setTyping(roomId: String, typing: Bool) async throws -> TypingUpdateResponse {
        let trimmedRoom = try Self.validatedRoomID(roomId)
        return try await send(
            "/api/conversations/\(trimmedRoom)/typing",
            method: .post,
            body: TypingUpdateRequest(typing: typing),
            timeout: 5,
            as: TypingUpdateResponse.self
        )
    }

    func roomTyping(roomId: String) async throws -> RoomTypingResponse {
        let trimmedRoom = try Self.validatedRoomID(roomId)
        return try await get("/api/conversations/\(trimmedRoom)/typing", as: RoomTypingResponse.self)
    }

    struct ConversationEvent: Equatable {
        enum Kind: Equatable {
            case conversionChanged
            case messageUpdated
            case presenceChanged
            case typing
            case threadMessage
            case threadSummary
            case directMedia
        }
        let kind: Kind
        let roomId: String
        let seqs: [Int]
        let action: String?
        let version: Int64?
        let revision: Int?
        let updatedBody: String?
        let updatedMeta: MessageMeta?
        let presenceEvent: PresenceChangedEvent?
        let typingEvent: TypingEvent?
        let threadMessageEvent: ThreadMessageEvent?
        let threadSummaryEvent: ThreadSummaryEvent?
        let directMediaEvent: DirectMediaSSEEvent?

        init(
            kind: Kind = .conversionChanged,
            roomId: String,
            seqs: [Int] = [],
            action: String? = nil,
            version: Int64? = nil,
            revision: Int? = nil,
            updatedBody: String? = nil,
            updatedMeta: MessageMeta? = nil,
            presenceEvent: PresenceChangedEvent? = nil,
            typingEvent: TypingEvent? = nil,
            threadMessageEvent: ThreadMessageEvent? = nil,
            threadSummaryEvent: ThreadSummaryEvent? = nil,
            directMediaEvent: DirectMediaSSEEvent? = nil
        ) {
            self.kind = kind
            self.roomId = roomId
            self.seqs = seqs
            self.action = action
            self.version = version
            self.revision = revision
            self.updatedBody = updatedBody
            self.updatedMeta = updatedMeta
            self.presenceEvent = presenceEvent
            self.typingEvent = typingEvent
            self.threadMessageEvent = threadMessageEvent
            self.threadSummaryEvent = threadSummaryEvent
            self.directMediaEvent = directMediaEvent
        }
    }

    static func parseSSEEvent(event: String, data: String) -> ConversationEvent? {
        if event == "direct-media" {
            guard let bytes = data.data(using: .utf8),
                  let root = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
                  let rawRoomId = root["roomId"] as? String else {
                return nil
            }
            let roomId = rawRoomId.trimmed
            guard !roomId.isEmpty,
                  let kindName = (root["event"] as? String)?.trimmed,
                  let innerDataObj = root["data"],
                  JSONSerialization.isValidJSONObject(innerDataObj),
                  let innerBytes = try? JSONSerialization.data(withJSONObject: innerDataObj) else {
                return nil
            }
            switch kindName {
            case "state":
                guard let decoded = try? JSONDecoder().decode(DirectMediaStateResponse.self, from: innerBytes) else {
                    return nil
                }
                let normalized = decoded.withRoomIdFallback(roomId)
                return ConversationEvent(
                    kind: .directMedia,
                    roomId: roomId,
                    directMediaEvent: .state(normalized)
                )
            case "takeover":
                guard let decoded = try? JSONDecoder().decode(DirectMediaTakeoverEvent.self, from: innerBytes) else {
                    return nil
                }
                let normalized = decoded.withRoomId(roomId)
                guard !normalized.oldSessionId.trimmed.isEmpty else { return nil }
                return ConversationEvent(
                    kind: .directMedia,
                    roomId: roomId,
                    directMediaEvent: .takeover(normalized)
                )
            default:
                return nil
            }
        }
        if event == "thread_message" {
            guard let bytes = data.data(using: .utf8),
                  let decoded = try? JSONDecoder().decode(ThreadMessageEvent.self, from: bytes),
                  !decoded.roomId.isEmpty,
                  decoded.rootSeq > 0,
                  decoded.message.seq > 0 else {
                return nil
            }
            return ConversationEvent(
                kind: .threadMessage,
                roomId: decoded.roomId,
                seqs: Array(Set([decoded.rootSeq, decoded.message.seq])).sorted(),
                threadMessageEvent: decoded
            )
        }
        if event == "thread_summary" {
            guard let bytes = data.data(using: .utf8),
                  let decoded = try? JSONDecoder().decode(ThreadSummaryEvent.self, from: bytes),
                  !decoded.roomId.isEmpty,
                  decoded.rootSeq > 0 else {
                return nil
            }
            return ConversationEvent(
                kind: .threadSummary,
                roomId: decoded.roomId,
                seqs: [decoded.rootSeq],
                threadSummaryEvent: decoded
            )
        }
        if event == "typing" {
            guard let bytes = data.data(using: .utf8),
                  let decoded = try? JSONDecoder().decode(TypingEvent.self, from: bytes),
                  !decoded.roomId.isEmpty,
                  !decoded.memberId.isEmpty else {
                return nil
            }
            return ConversationEvent(
                kind: .typing,
                roomId: decoded.roomId,
                seqs: [],
                action: nil,
                version: nil,
                presenceEvent: nil,
                typingEvent: decoded
            )
        }
        if event == "presence_changed" {
            guard let bytes = data.data(using: .utf8),
                  let decoded = try? JSONDecoder().decode(PresenceChangedEvent.self, from: bytes),
                  !decoded.memberId.trimmed.isEmpty else {
                return nil
            }
            return ConversationEvent(
                kind: .presenceChanged,
                roomId: "",
                seqs: [],
                action: nil,
                version: decoded.version,
                presenceEvent: decoded
            )
        }
        let kind: ConversationEvent.Kind
        switch event {
        case "conversion_changed": kind = .conversionChanged
        case "message_updated": kind = .messageUpdated
        default: return nil
        }
        struct RawPayload: Decodable {
            let roomId: String?
            let seq: Int?
            let seqs: [Int]?
            let action: String?
            let version: Int64?
            let revision: Int?
            let body: String?
            let meta: MessageMeta?

            private enum CodingKeys: String, CodingKey {
                case roomId, seq, seqs, action, version, revision, body, meta, metaJson, meta_json
            }

            init(from decoder: Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                roomId = (try? c.decodeIfPresent(String.self, forKey: .roomId)) ?? nil
                seq = (try? c.decodeIfPresent(Int.self, forKey: .seq)) ?? nil
                seqs = (try? c.decodeIfPresent([Int].self, forKey: .seqs)) ?? nil
                action = (try? c.decodeIfPresent(String.self, forKey: .action)) ?? nil
                version = (try? c.decodeIfPresent(Int64.self, forKey: .version)) ?? nil
                revision = (try? c.decodeIfPresent(Int.self, forKey: .revision)) ?? nil
                body = (try? c.decodeIfPresent(String.self, forKey: .body)) ?? nil
                var decodedMeta: MessageMeta? = nil
                for key in [CodingKeys.meta, CodingKeys.metaJson, CodingKeys.meta_json] {
                    if let obj = try? c.decodeIfPresent(MessageMeta.self, forKey: key) {
                        decodedMeta = obj
                        break
                    }
                    if let raw = try? c.decodeIfPresent(String.self, forKey: key),
                       let rawData = raw.trimmed.data(using: .utf8),
                       let obj = try? JSONDecoder().decode(MessageMeta.self, from: rawData) {
                        decodedMeta = obj
                        break
                    }
                }
                meta = decodedMeta
            }
        }
        guard let bytes = data.data(using: .utf8),
              let decoded = try? JSONDecoder().decode(RawPayload.self, from: bytes),
              let roomId = decoded.roomId?.trimmed, !roomId.isEmpty else {
            return nil
        }
        let combinedSeqs = (decoded.seqs ?? []) + (decoded.seq.map { [$0] } ?? [])
        let valid = Array(Set(combinedSeqs.filter { $0 > 0 })).sorted()
        guard !valid.isEmpty else { return nil }
        return ConversationEvent(
            kind: kind,
            roomId: roomId,
            seqs: valid,
            action: decoded.action,
            version: decoded.version,
            revision: decoded.revision,
            updatedBody: decoded.body,
            updatedMeta: decoded.meta
        )
    }

    func conversationEvents() -> AsyncStream<ConversationEvent> {
        AsyncStream { continuation in
            let task = Task {
                let encodedDeviceId = deviceId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? deviceId
                let path = "/api/conversations/events?client=\(PresenceConstants.clientPlatform)&platform=\(PresenceConstants.clientPlatform)&deviceId=\(encodedDeviceId)"
                guard !closed, let url = URL(string: path, relativeTo: baseURL),
                      url.host == baseURL.host, url.scheme == "https" else {
                    continuation.finish()
                    return
                }
                var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
                request.httpMethod = HTTPMethod.get.rawValue
                request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
                applyPresenceHeaders(to: &request, for: "/api/conversations/events")
                do {
                    let (bytes, response) = try await session.bytes(for: request, delegate: guardRedirect)
                    guard let http = response as? HTTPURLResponse else {
                        continuation.finish()
                        return
                    }
                    if http.statusCode == 401 {
                        let callback = onExpired
                        invalidate()
                        await callback?()
                        continuation.finish()
                        return
                    }
                    guard (200..<300).contains(http.statusCode) else {
                        continuation.finish()
                        return
                    }
                    var currentEvent = ""
                    var currentData = ""
                    for try await line in bytes.lines {
                        if Task.isCancelled || closed { break }
                        if line.isEmpty {
                            if let parsed = Self.parseSSEEvent(event: currentEvent, data: currentData) {
                                continuation.yield(parsed)
                            }
                            currentEvent = ""
                            currentData = ""
                        } else if line.hasPrefix("event:") {
                            currentEvent = line.dropFirst(6).trimmingCharacters(in: .whitespaces)
                        } else if line.hasPrefix("data:") {
                            currentData += line.dropFirst(5).trimmingCharacters(in: .whitespaces)
                        }
                    }
                } catch {
                    // Disconnect falls back to polling and reconnect loop in RootView.
                }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
    func react(_ room: String, seq: Int, emoji: String, active: Bool) async throws {
        guard let encoded = emoji.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else {
            throw APIError.invalidConfiguration
        }
        _ = try await send("/api/conversations/\(room)/messages/\(seq)/reaction?emoji=\(encoded)&active=\(active)",
                           method: .put, as: EmptyResponse.self)
    }
    func avatar(_ id: String, group: Bool, version: Int, botRoom: String? = nil) async throws -> Data {
        guard let key = id.addingPercentEncoding(withAllowedCharacters: .alphanumerics), id != ".", id != ".."
        else { throw APIError.invalidConfiguration }
        let path = botRoom.map { "\($0)/bots/\(key)/avatar" } ?? (group ? "\(key)/profile/avatar" : "avatars/\(key)")
        return try await load("/api/conversations/\(path)?v=\(version)", method: .get)
    }
    func noteImage(_ image: NoteImage, original: Bool) async throws -> Data {
        try await load("/api/images/\(image.key)/" + (original ? "raw" : "preview"), method: .get)
    }

    func file(_ room: String, attachment: Attachment, preview: Bool = false) async throws -> Data {
        let suffix = attachment.idx == 0 ? "" : "/\(attachment.idx)"
        return try await load("/api/conversations/\(room)/files/\(attachment.seq)" + suffix + (preview ? "?preview=true" : ""), method: .get)
    }

    struct MaterializeChatImageRef: Encodable {
        let seq: Int
        let idx: Int
    }

    struct MaterializedChatImage: Decodable {
        let seq: Int
        let idx: Int
        let id: String
        let url: String
    }

    private struct UploadedImageResponse: Decodable {
        let id: String
        let url: String
    }

    private static let materializedImageURLPattern = #/^\/api\/images\/[A-Za-z0-9_-]+\/raw$/#

    func uploadImage(_ bytes: Data, fileName: String, contentType: String, source: String) async throws -> String {
        let boundary = UUID().uuidString
        var payload = Data()
        payload.reserveCapacity(bytes.count + 512)
        func append(_ string: String) { payload.append(contentsOf: string.utf8) }
        append("--\(boundary)\r\nContent-Disposition: form-data; name=\"source\"\r\n\r\n\(source)\r\n")
        let safeName = fileName.replacingOccurrences(of: "\"", with: "_").trimmed
        let resolvedName = safeName.isEmpty ? "image.png" : safeName
        append("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(resolvedName)\"\r\nContent-Type: \(contentType)\r\n\r\n")
        payload.append(bytes)
        append("\r\n--\(boundary)--\r\n")
        let raw = try await load("/api/images", method: .post, payload: payload,
                                 contentType: "multipart/form-data; boundary=\(boundary)")
        let uploaded = try decode(raw, as: UploadedImageResponse.self)
        guard uploaded.url.wholeMatch(of: Self.materializedImageURLPattern) != nil else {
            throw APIError.invalidResponse
        }
        return uploaded.url
    }

    private static func sniffImageMime(_ data: Data, fallbackName: String, declared: String?) -> String {
        if let declared, declared.lowercased().hasPrefix("image/") {
            return declared.components(separatedBy: ";")[0].trimmed.lowercased()
        }
        let bytes = [UInt8](data.prefix(12))
        if bytes.count >= 8 && bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47 {
            return "image/png"
        }
        if bytes.count >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
            return "image/jpeg"
        }
        if bytes.count >= 4 && bytes[0] == 0x47 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x38 {
            return "image/gif"
        }
        if bytes.count >= 12 && bytes[0] == 0x52 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x46
            && bytes[8] == 0x57 && bytes[9] == 0x45 && bytes[10] == 0x42 && bytes[11] == 0x50 {
            return "image/webp"
        }
        switch (fallbackName as NSString).pathExtension.lowercased() {
        case "jpg", "jpeg": return "image/jpeg"
        case "gif": return "image/gif"
        case "webp": return "image/webp"
        default: return "image/png"
        }
    }

    func materializeChatImages(room: String, target: String, attachments: [Attachment]) async throws -> [String: String] {
        var seen = Set<String>()
        var unique: [Attachment] = []
        for att in attachments where att.isImage && att.seq > 0 && att.idx >= 0 {
            let key = ChatConversionPayload.attachmentKey(seq: att.seq, idx: att.idx)
            if seen.insert(key).inserted { unique.append(att) }
        }
        guard !unique.isEmpty else { return [:] }

        struct RequestBody: Encodable {
            let target: String
            let attachments: [MaterializeChatImageRef]
        }
        let batchLimit = 50
        var result: [String: String] = [:]
        var fallbackNeeded = false
        for start in stride(from: 0, to: unique.count, by: batchLimit) {
            let chunk = Array(unique[start..<min(start + batchLimit, unique.count)])
            let body = RequestBody(target: target, attachments: chunk.map { MaterializeChatImageRef(seq: $0.seq, idx: $0.idx) })
            do {
                let items: [MaterializedChatImage] = try await send(
                    "/api/conversations/\(room)/images/materialize",
                    method: .post,
                    body: body
                )
                for item in items where item.url.wholeMatch(of: Self.materializedImageURLPattern) != nil {
                    result[ChatConversionPayload.attachmentKey(seq: item.seq, idx: item.idx)] = item.url
                }
                for att in chunk where result[ChatConversionPayload.attachmentKey(seq: att.seq, idx: att.idx)] == nil {
                    throw APIError.server("部分聊天图片转存失败，请重试")
                }
            } catch let error as APIError {
                let isUnsupported: Bool
                switch error {
                case .notFound: isUnsupported = true
                case .server(let msg): isUnsupported = msg.contains("HTTP 405")
                default: isUnsupported = false
                }
                guard isUnsupported else { throw error }
                fallbackNeeded = true
                break
            }
        }
        if !fallbackNeeded { return result }

        let source = target == "note" ? "小记 · 聊天转存" : "任务 · 聊天转存"
        for att in unique {
            let key = ChatConversionPayload.attachmentKey(seq: att.seq, idx: att.idx)
            if result[key] != nil { continue }
            let bytes = try await file(room, attachment: att, preview: false)
            let mime = Self.sniffImageMime(bytes, fallbackName: att.fileName, declared: att.mediaType)
            let url = try await uploadImage(bytes, fileName: att.fileName, contentType: mime, source: source)
            result[key] = url
        }
        return result
    }

    func post(_ draft: ChatDraft, to room: String, progress: (@Sendable (Int) -> Void)? = nil) async throws -> Int {
        struct Outgoing: Encodable { let nonce, body: String; let reply: Int?; let richBody: String? }
        let (text, markup) = ChatEmoji.outgoing(draft.text)
        let path = "/api/conversations/\(room)"
        guard !draft.media.isEmpty || draft.voice != nil else {
            return try await send(path + "/messages", method: .post,
                                  body: Outgoing(nonce: draft.nonce, body: text, reply: draft.reply, richBody: markup))
        }
        let boundary = UUID().uuidString
        var data = Data()
        if !draft.media.isEmpty { try draft.validateMedia([]) }
        data.reserveCapacity(draft.media.reduce(draft.voice?.count ?? 0) { $0 + $1.bytes.count } + 4096)
        func add(_ string: String) { data.append(contentsOf: string.utf8) }
        func field(_ name: String, _ value: String) {
            add("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n")
        }
        field("nonce", draft.nonce)
        field("body", text)
        if let markup { field("richBody", markup) }
        if let reply = draft.reply { field("reply", String(reply)) }
        func file(_ bytes: Data, name: String, mime: String) {
            add("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(name)\"\r\nContent-Type: \(mime)\r\n\r\n")
            data.append(bytes)
            add("\r\n")
        }
        for (index, item) in draft.media.enumerated() {
            if item.video != nil {
                file(item.bytes, name: "video-\(index + 1).mp4", mime: "video/mp4")
            } else if ChatImageProcessor.isPNGData(item.bytes) {
                file(item.bytes, name: index == 0 ? "photo.png" : "photo-\(index + 1).png", mime: "image/png")
            } else {
                file(item.bytes, name: index == 0 ? "photo.jpg" : "photo-\(index + 1).jpg", mime: "image/jpeg")
            }
        }
        if let voice = draft.voice {
            file(voice, name: "voice-\(draft.voiceSeconds ?? 0)s.m4a", mime: "audio/mp4")
        }
        add("--\(boundary)--\r\n")
        return try decode(await load(path + "/files", method: .post, payload: data,
                                     contentType: "multipart/form-data; boundary=\(boundary)", progress: progress), as: Int.self)
    }

    /// 把小记的文字副本作为卡片消息发到会话，与网页「分享到聊天」使用同一接口和消息格式。
    func post(_ snapshot: NoteChatSnapshot, nonce: String, to room: String) async throws -> Int {
        let boundary = UUID().uuidString
        let payload = snapshot.multipart(nonce: nonce, boundary: boundary)
        return try decode(await load("/api/conversations/\(room)/files", method: .post, payload: payload,
                                     contentType: "multipart/form-data; boundary=\(boundary)"), as: Int.self)
    }

    func notes(member: String) async throws -> [Note] {
        let catalog: [Note] = try await get("/api/docs/catalog")
        return catalog.filter { $0.kbId == "kb-notes" && $0.author == member }
            .sorted { ($0.updated ?? "") > ($1.updated ?? "") }
    }

    func deleteNote(id: String) async throws {
        let trimmed = id.trimmed
        guard trimmed.wholeMatch(of: #/[A-Za-z0-9_-]{1,128}/#) != nil else {
            throw APIError.invalidConfiguration
        }
        _ = try await send("/api/docs/" + trimmed, method: .delete, as: EmptyResponse.self)
    }

    func save(_ draft: NoteDraft) async throws -> Note {
        let write = NoteWrite(draft)
        let create = draft.revision == nil
        let path = create ? "/api/docs/notes/" : "/api/docs/"
        let saved: Note
        do {
            saved = try await send(path + draft.id, method: create ? .put : .patch, body: write)
        } catch APIError.conflict {
            // The previous PATCH may have committed before its reply was lost.
            guard !create, let remote = try? await get("/api/docs/" + draft.id, as: Note.self),
                  remote.text == draft.text,
                  (remote.title == write.title || write.title.isEmpty),
                  remote.tags ?? [] == write.tags else { throw APIError.conflict }
            saved = remote
        } catch APIError.server(let message) where create && message.contains("id 已被占用") {
            throw APIError.conflict
        }
        guard saved.id == draft.id, saved.kbId == "kb-notes", saved.rev != nil else { throw APIError.invalidResponse }
        if create && saved.text != draft.text { throw APIError.conflict }
        return saved
    }
}

extension APIClient {
    static let lookupTimeout: TimeInterval = 60

    func lookup(_ query: LookupQuery) async throws -> LookupResult {
        guard !query.text.isEmpty, query.text.count <= LookupQuery.maxTextLength else {
            throw APIError.server("查询内容请控制在 1～4000 字以内")
        }
        let result: LookupResult = try await send(
            "/api/lookup",
            method: .post,
            body: query,
            timeout: Self.lookupTimeout
        )
        guard !result.answer.trimmed.isEmpty else {
            throw APIError.server("查词服务暂不可用，请稍后重试")
        }
        return result
    }

    func retryLookup(requestId: String) async throws -> LookupResult {
        let trimmed = requestId.trimmed
        guard trimmed.wholeMatch(of: #/[A-Za-z0-9-]{8,64}/#) != nil else {
            throw APIError.invalidConfiguration
        }
        return try await send(
            "/api/lookup/\(trimmed)/retry",
            method: .post,
            timeout: Self.lookupTimeout
        )
    }

    func bookmarkWord(requestId: String, text: String, answer: String) async throws -> WordbookEntry {
        struct Payload: Encodable {
            let requestId: String
            let text: String
            let answer: String
        }
        let cleanText = text.trimmed
        let cleanAnswer = answer.trimmed
        guard !cleanText.isEmpty, !cleanAnswer.isEmpty else {
            throw APIError.invalidConfiguration
        }
        return try await send(
            "/api/lookup/bookmark",
            method: .post,
            body: Payload(requestId: requestId, text: cleanText, answer: cleanAnswer)
        )
    }

    func searchWordbook(
        search: String = "",
        frequent: Bool = false,
        mastered: Bool? = nil,
        page: Int = 0
    ) async throws -> [WordbookEntry] {
        struct Filter: Encodable {
            let search: String
            let frequent: Bool
            let mastered: Bool?
            let page: Int
        }
        return try await send(
            "/api/wordbook/search",
            method: .post,
            body: Filter(search: search.trimmed, frequent: frequent, mastered: mastered, page: max(0, page))
        )
    }

    @discardableResult
    func updateWordbook(id: String, revision: Int64, mastered: Bool) async throws -> Bool {
        let trimmed = id.trimmed
        guard trimmed.wholeMatch(of: #/[A-Za-z0-9-]{8,64}/#) != nil else {
            throw APIError.invalidConfiguration
        }
        struct Payload: Encodable {
            let mastered: Bool
            let revision: Int64
        }
        return try await send(
            "/api/wordbook/\(trimmed)",
            method: .patch,
            body: Payload(mastered: mastered, revision: revision)
        )
    }

    @discardableResult
    func deleteWordbook(id: String, revision: Int64) async throws -> Bool {
        let trimmed = id.trimmed
        guard trimmed.wholeMatch(of: #/[A-Za-z0-9-]{8,64}/#) != nil else {
            throw APIError.invalidConfiguration
        }
        return try await send(
            "/api/wordbook/\(trimmed)?revision=\(revision)",
            method: .delete
        )
    }
}

extension APIClient {
    func saveTodo(_ draft: TodoDraft, account: String, me: String) async throws -> PhoneTodo {
        guard draft.id.wholeMatch(of: #/[A-Za-z0-9_-]{1,32}/#) != nil,
              !draft.title.trimmed.isEmpty else { throw APIError.invalidConfiguration }
        let path = "/api/tasks/" + draft.id
        let operation = path + "/operations/" + draft.operation
        var original: [String: Any]?
        if let version = draft.version {
            let raw = try await load(path, method: .get)
            let current = try decode(raw, as: PhoneTodo.self)
            guard current.id == draft.id, current.owner == me || current.isSharedWith(me) else {
                throw APIError.server("这项待办已不归你负责，请刷新清单")
            }
            if current.editVersion != version {
                struct Receipt: Decodable { let status: String; let task: PhoneTodo? }
                let receipt: Receipt = try await get(operation)
                if receipt.status == "COMMITTED", let committed = receipt.task,
                   committed.id == draft.id, committed.owner == me || committed.isSharedWith(me) { return current }
                throw APIError.server("待办已更新。关闭后重新打开本机草稿，可对照最新内容。")
            }
            original = (try JSONSerialization.jsonObject(with: raw) as? [String: Any])?["data"] as? [String: Any]
        }
        let payload = try draft.payload(original: original, account: account, me: me)
        let saved = try decode(await load(operation, method: .put, payload: payload), as: PhoneTodo.self)
        guard saved.id == draft.id, saved.owner == me || saved.isSharedWith(me) else { throw APIError.invalidResponse }
        return saved
    }
}

extension APIClient {
    // A null feed means this member has not connected the selected provider.
    func agendaFeed(_ source: CalendarSource, day: String) async throws -> CalendarFeed? {
        try await agendaFeed(source, from: day, to: day)
    }

    func agendaFeed(_ source: CalendarSource, from: String, to: String) async throws -> CalendarFeed? {
        let path = "/api/calendar/agenda/feeds/" + source.rawValue + "?from=\(from)&to=\(to)"
        let raw = try await load(path, method: .get)
        let envelope = try JSONDecoder().decode(Envelope<CalendarFeed>.self, from: raw)
        if envelope.code == 40400 { throw APIError.notFound }
        guard envelope.code == 0 else { throw APIError.invalidResponse }
        return envelope.data
    }

    /// Multi-source external calendar feeds endpoint (`GET /api/calendar/agenda/feeds?from=...&to=...`),
    /// with graceful fallback to legacy `/feeds/{provider}` endpoints and silent 404 degradation.
    func agendaFeeds(from: String, to: String) async throws -> [ExternalCalendarFeed] {
        do {
            let feeds: [ExternalCalendarFeed] = try await get("/api/calendar/agenda/feeds?from=\(from)&to=\(to)")
            return feeds
        } catch {
            guard error.isNotFoundError else { throw error }
            var fallback: [ExternalCalendarFeed] = []
            for (index, source) in CalendarSource.allCases.enumerated() {
                do {
                    if let legacy = try await agendaFeed(source, from: from, to: to) {
                        fallback.append(ExternalCalendarFeed.fromLegacy(source: source, feed: legacy, order: index))
                    }
                } catch {
                    if error.isNotFoundError { continue }
                    continue
                }
            }
            return fallback
        }
    }
}

// MARK: - WeRead (weread-v1) API

extension APIClient {
    func weReadBinding() async throws -> WeReadBindingStatus {
        try await get("/api/weread/binding")
    }

    func updateWeReadBinding(_ request: WeReadBindingUpdateRequest) async throws -> WeReadBindingStatus {
        if let apiKey = request.apiKey, apiKey.trimmed.isEmpty {
            throw APIError.server("请输入微信读书 API Key")
        }
        guard request.apiKey != nil || request.shareReadingEnabled != nil else {
            throw APIError.invalidConfiguration
        }
        return try await send("/api/weread/binding", method: .put, body: request)
    }

    func unbindWeRead() async throws {
        _ = try await send("/api/weread/binding", method: .delete, as: EmptyResponse.self)
    }

    func weReadOverview(refresh: Bool = false) async throws -> WeReadOverview {
        let flag = refresh ? "true" : "false"
        return try await get("/api/weread/overview?refresh=\(flag)")
    }

    func weReadBookNotes(bookId: String, refresh: Bool = false) async throws -> WeReadBookNotes {
        let trimmed = bookId.trimmed
        guard !trimmed.isEmpty, trimmed != ".", trimmed != "..",
              !trimmed.contains("/"), !trimmed.contains("?"), !trimmed.contains("#"),
              let encoded = trimmed.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/?#"))) else {
            throw APIError.invalidConfiguration
        }
        let flag = refresh ? "true" : "false"
        return try await get("/api/weread/books/\(encoded)/notes?refresh=\(flag)")
    }

    func importToWeRead(sourceType: WeReadImportSourceType, sourceId: String) async throws -> WeReadImportFileResponse {
        let trimmed = sourceId.trimmed
        guard !trimmed.isEmpty else {
            throw APIError.invalidConfiguration
        }
        let request = WeReadImportFileRequest(sourceType: sourceType, sourceId: trimmed)
        return try await send("/api/weread/import-file", method: .post, body: request)
    }

    func weReadPeerReading(memberId: String) async throws -> WeReadPeerReading {
        let trimmed = memberId.trimmed
        guard trimmed.wholeMatch(of: #/[A-Za-z0-9_-]{1,64}/#) != nil else {
            throw APIError.invalidConfiguration
        }
        return try await get("/api/weread/peer/\(trimmed)/reading")
    }

    @discardableResult
    func shareWeReadQuote(_ request: WeReadShareQuoteRequest) async throws -> WeReadShareQuoteResponse {
        guard !request.roomId.trimmed.isEmpty,
              !request.bookId.trimmed.isEmpty,
              !request.bookTitle.trimmed.isEmpty,
              !request.quote.trimmed.isEmpty else {
            throw APIError.invalidConfiguration
        }
        let payload = try JSONEncoder().encode(request)
        let raw = try await load("/api/weread/share-quote", method: .post, payload: payload)
        if let envelope = try? JSONDecoder().decode(Envelope<WeReadShareQuoteResponse>.self, from: raw) {
            if envelope.code == 40400 { throw APIError.notFound }
            guard envelope.code == 0 else { throw APIError.server(envelope.message ?? "分享金句失败") }
            if let data = envelope.data { return data }
        }
        if let seqEnvelope = try? JSONDecoder().decode(Envelope<Int>.self, from: raw) {
            if seqEnvelope.code == 40400 { throw APIError.notFound }
            guard seqEnvelope.code == 0 else { throw APIError.server(seqEnvelope.message ?? "分享金句失败") }
            if let seq = seqEnvelope.data {
                return WeReadShareQuoteResponse(ok: true, seq: seq, roomId: request.roomId)
            }
        }
        _ = try decode(raw, as: EmptyResponse.self)
        return WeReadShareQuoteResponse(ok: true, seq: nil, roomId: request.roomId)
    }
}

// MARK: - Voice Recordings (Read-Only List & Detail)

extension APIClient {
    func voiceRecordings(keyword: String? = nil) async throws -> [VoiceRecordingSummary] {
        var path = "/api/voice-recordings"
        if let keyword = keyword?.trimmed, !keyword.isEmpty,
           let encoded = keyword.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) {
            path += "?keyword=\(encoded)"
        }
        return try await get(path)
    }

    func voiceRecordingDetail(id: String) async throws -> VoiceRecordingDetail {
        let trimmed = id.trimmed
        guard !trimmed.isEmpty, trimmed != ".", trimmed != "..",
              !trimmed.contains("/"), !trimmed.contains("?"), !trimmed.contains("#"),
              let encoded = trimmed.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/?#"))) else {
            throw APIError.invalidConfiguration
        }
        return try await get("/api/voice-recordings/\(encoded)")
    }
}

// MARK: - Auto-Evolve Console (auto-evolve-v1)

extension APIClient {
    func autoEvolveCurrent() async throws -> AutoEvolveCurrentResponse {
        try await get("/api/auto-evolve/current", as: AutoEvolveCurrentResponse.self)
    }

    func startAutoEvolve(_ request: StartAutoEvolveRequest) async throws -> AutoEvolveRun {
        try AutoEvolvePresentation.validateStartRequest(request)
        return try await send("/api/auto-evolve/runs", method: .post, body: request, as: AutoEvolveRun.self)
    }

    func stopAutoEvolve(runId: String) async throws -> AutoEvolveRun {
        let trimmed = runId.trimmed
        guard !trimmed.isEmpty, trimmed != ".", trimmed != "..",
              !trimmed.contains("/"), !trimmed.contains("?"), !trimmed.contains("#"),
              let encoded = trimmed.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/?#"))) else {
            throw APIError.invalidConfiguration
        }
        return try await send("/api/auto-evolve/runs/\(encoded)/stop", method: .post, as: AutoEvolveRun.self)
    }
}

// MARK: - Knowledge Base Read-Only API

extension APIClient {
    func knowledgeBases() async throws -> [KnowledgeBase] {
        try await get("/api/kbs")
    }

    func docCatalog() async throws -> [KnowledgeDoc] {
        try await get("/api/docs/catalog")
    }

    func knowledgeDoc(id: String) async throws -> KnowledgeDoc {
        let trimmed = id.trimmed
        guard trimmed.wholeMatch(of: #/[A-Za-z0-9_-]{1,128}/#) != nil else {
            throw APIError.invalidConfiguration
        }
        return try await get("/api/docs/\(trimmed)")
    }
}
