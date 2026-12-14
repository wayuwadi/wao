import Foundation

struct CallRing: Decodable, Equatable {
    let roomId: String
    let video: Bool
    let count: Int
}

struct CallRequest: Identifiable {
    let id = UUID()
    let chat: Conversation
    let video: Bool
}

struct CallEndpoint: Decodable {
    struct Server: Decodable {
        let urls: String
        let username, credential: String?
    }
    let endpoint: String
    let servers: [Server]
}

struct CallPeer: Decodable {
    let endpoint, memberId: String
    let video: Bool
    let description: String?
}

struct CallSignal: Encodable {
    let recipient, description: String
}

extension APIClient {
    func joinCall(_ room: String, video: Bool) async throws -> CallEndpoint {
        try await send("/api/conversations/\(room)/call?video=\(video)", method: .post)
    }

    func pollCall(_ room: String, endpoint: String, signal: CallSignal? = nil) async throws -> [CallPeer] {
        try await send("/api/conversations/\(room)/call/\(endpoint)", method: .put, body: signal)
    }

    func leaveCall(_ room: String, endpoint: String) async {
        _ = try? await send("/api/conversations/\(room)/call/\(endpoint)", method: .delete, as: EmptyResponse.self)
    }
}
