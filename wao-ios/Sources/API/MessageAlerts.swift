import Foundation

struct MessageAlert: Equatable {
    let room: String
    let seq: Int
    let title: String

    func detail(in inbox: Inbox, showPreview: Bool) -> String {
        // 仅使用与这条未读消息序号一致的预览，避免误显示后续消息或自己的回复。
        guard showPreview, let latest = inbox.rooms.first(where: { $0.id == room }),
              latest.lastSeq == seq, latest.latestUnreadSeq == seq,
              let preview = latest.preview, !preview.trimmed.isEmpty else { return "收到新消息" }
        return latest.previewText
    }
}

struct MessageAlerts {
    private var previous: [String: Int]?

    mutating func update(_ inbox: Inbox, me: String, visible: String?, directOnly: Bool = false) -> MessageAlert? {
        let before = previous
        previous = Dictionary(inbox.rooms.map { ($0.id, $0.lastSeq) }, uniquingKeysWith: max)
        guard let before else { return nil }
        // 服务端按最近活动排序。一次刷新最多显示一个横幅，其他会话仍计入角标。
        for room in inbox.rooms where room.id != visible && room.unread > 0 && !room.muted {
            if directOnly && !room.direct { continue }
            guard let seq = room.latestUnreadSeq, seq > room.readSeq,
                  seq > max(before[room.id] ?? 0, room.joinedSeq ?? 0) else { continue }
            return MessageAlert(room: room.id, seq: seq, title: inbox.title(for: room, me: me))
        }
        return nil
    }
}

extension Inbox {
    var badge: Int { rooms.filter { !$0.muted }.reduce(0) { $0 + $1.unread } }

    func destination(_ id: String, me: String) -> Conversation? {
        guard let room = rooms.first(where: { $0.id == id }) else { return nil }
        return Conversation(id: id, name: title(for: room, me: me), direct: room.direct, isTopic: room.isTopic)
    }
}

struct PushRegistration: Encodable {
    let token, binding, topic: String
}

struct PushDestination: Equatable {
    let room, binding: String

    init?(_ info: [AnyHashable: Any]) {
        guard let room = info["room"] as? String, let binding = info["binding"] as? String,
              !room.isEmpty, !binding.isEmpty else { return nil }
        self.room = room
        self.binding = binding
    }

    func resolve(in inbox: Inbox, me: String, binding: String) -> Conversation? {
        guard self.binding == binding else { return nil }
        return inbox.destination(room, me: me)
    }
}
