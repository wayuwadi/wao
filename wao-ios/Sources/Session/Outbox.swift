import Foundation

struct OutgoingMessage: Identifiable {
    enum State: Equatable {
        case waiting, uploading(Int), failed(String), accepted(Int)
    }
    let draft: ChatDraft
    var state: State
    var beforeSequence: Int?
    var retryableOnReconnect = false
    var id: String { draft.nonce }
    var failure: String? {
        if case .failed(let reason) = state { return reason }
        return nil
    }
}

extension Workspace {
    func restoreChat(_ room: String) throws -> ChatDraft {
        if outgoing[room] == nil {
            outgoing[room] = try drafts.outbox(room).pending().map {
                OutgoingMessage(draft: $0, state: .failed("上次发送未确认"))
            }
        }
        let current = try drafts.chat(room)
        // Recovery if the app stopped between publishing the entry and clearing the draft.
        if outgoing[room]?.contains(where: { $0.id == current.nonce }) == true {
            try drafts.discardChat(room)
            return ChatDraft()
        }
        return current
    }

    func enqueue(_ draft: ChatDraft, in room: String) throws {
        guard draft.canSend, outgoing[room]?.contains(where: { $0.id == draft.nonce }) != true else { return }
        try drafts.enqueue(draft, in: room)
        outgoing[room, default: []].append(OutgoingMessage(draft: draft, state: .waiting))
        startSending(room)
    }

    func retry(_ nonce: String, in room: String) {
        guard let i = outgoing[room]?.firstIndex(where: { $0.id == nonce && $0.failure != nil }) else { return }
        guard var item = outgoing[room]?.remove(at: i) else { return }
        item.state = .waiting
        item.retryableOnReconnect = false
        outgoing[room]?.append(item)
        startSending(room)
    }

    func retryNetworkFailedOnReconnect() {
        for (room, entries) in outgoing {
            var changed = false
            var updated = entries
            for index in updated.indices where updated[index].failure != nil && updated[index].retryableOnReconnect {
                updated[index].state = .waiting
                updated[index].retryableOnReconnect = false
                changed = true
            }
            if changed {
                outgoing[room] = updated
                startSending(room)
            }
        }
    }

    func discardFailed(_ nonce: String, in room: String) throws {
        guard outgoing[room]?.contains(where: { $0.id == nonce && $0.failure != nil }) == true else { return }
        try drafts.outbox(room).discardChat(nonce)
        outgoing[room]?.removeAll { $0.id == nonce }
    }

    // Independent of the view lifetime. Keep the order of successive taps within a room.
    private func startSending(_ room: String) {
        guard sendingRooms.insert(room).inserted else { return }
        Task { [weak self] in
            defer { self?.sendingRooms.remove(room) }
            while let self, let next = self.outgoing[room]?.first(where: { $0.state == .waiting }) {
                self.update(next.id, in: room, state: .uploading(0))
                do {
                    let seq = try await self.api.post(next.draft, to: room) { [weak self] percent in
                        Task { @MainActor in self?.progress(next.id, in: room, percent: percent) }
                    }
                    self.update(next.id, in: room, state: .accepted(seq))
                    if self.activeChat != room { self.outgoing[room]?.removeAll { $0.id == next.id } }
                    self.clearPending(next.id, in: room)
                    if self.inbox.rooms.first(where: { $0.id == room })?.isTopic == true,
                       (next.draft.text.contains("@") || next.draft.text.contains("＠")) {
                        Task { [weak self] in
                            _ = try? await self?.loadTopicMeta(roomId: room)
                        }
                    }
                } catch {
                    self.update(next.id, in: room, state: .failed(error.localizedDescription),
                                retryableOnReconnect: error.isNetworkError)
                }
            }
        }
    }

    private func progress(_ id: String, in room: String, percent: Int) {
        guard let message = outgoing[room]?.first(where: { $0.id == id }),
              case .uploading(let previous) = message.state, percent > previous else { return }
        update(id, in: room, state: .uploading(percent))
    }

    private func update(_ id: String, in room: String, state: OutgoingMessage.State,
                        retryableOnReconnect: Bool? = nil) {
        guard let i = outgoing[room]?.firstIndex(where: { $0.id == id }) else { return }
        outgoing[room]?[i].state = state
        if let retryableOnReconnect {
            outgoing[room]?[i].retryableOnReconnect = retryableOnReconnect
        }
    }

    private func clearPending(_ id: String, in room: String) {
        do { try drafts.outbox(room).discardChat(id) }
        catch { outboxError[room] = "消息已发送，本机副本清理失败" }
    }

    func leaveChat(_ room: String) {
        if activeChat == room { activeChat = nil }
        outgoing[room]?.removeAll { if case .accepted = $0.state { return true }; return false }
    }

    func reconcile(_ messages: [Message], in room: String) {
        guard let items = outgoing[room], !items.isEmpty else { return }
        var mine: [String: Int] = [:]
        for message in messages where message.senderId == me {
            if let id = message.nonce { mine[id] = message.seq }
        }
        let latest = messages.last?.seq ?? 0
        // Preserve the original position of a failure when a later send succeeds.
        var next: Int?
        for (i, entry) in items.enumerated().reversed() {
            if let seq = mine[entry.id] { next = seq }
            else if case .accepted(let seq) = entry.state, seq <= latest { next = seq }
            else if entry.failure != nil, entry.beforeSequence == nil, let next {
                outgoing[room]?[i].beforeSequence = next
            }
        }
        for entry in items {
            if case .accepted(let seq) = entry.state, seq <= latest {
                outgoing[room]?.removeAll { $0.id == entry.id }
            } else if mine[entry.id] != nil {
                clearPending(entry.id, in: room)
                outgoing[room]?.removeAll { $0.id == entry.id }
            }
        }
    }
}
